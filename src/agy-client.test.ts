import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AGY_USAGE_ARGS,
  AntigravityQuotaClient,
  buildAgySubprocessEnv,
  resolveAgyBinaryPath,
} from './agy-client.js';

function makeValidStdout(fraction = 0.85): string {
  return JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon',
            buckets: [
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: fraction,
                reset_time: '2026-12-08T16:42:18Z',
              },
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.99,
                reset_time: '2026-12-14T12:15:25Z',
              },
            ],
          },
        ],
      },
    },
  });
}

test('buildAgySubprocessEnv strips SSH variables and restores Linux D-Bus socket when plugin env omits it', () => {
  const env = buildAgySubprocessEnv({
    baseEnv: {
      PATH: '/usr/bin:/home/user/.local/bin',
      HOME: '/home/user',
      NODE_ENV: 'production',
      PLUGIN_NAME: 'antigravity-usage',
      SSH_TTY: '/dev/pts/0',
      SSH_CONNECTION: '1.2.3.4 12345 5.6.7.8 22',
      SSH_CLIENT: '1.2.3.4 12345 22',
    },
    platform: 'linux',
    getuid: () => 1000,
    existsSync: (filePath) => filePath === '/run/user/1000/bus',
  });

  assert.equal(env.SSH_TTY, undefined);
  assert.equal(env.SSH_CONNECTION, undefined);
  assert.equal(env.SSH_CLIENT, undefined);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/user/1000/bus');
  assert.equal(env.XDG_RUNTIME_DIR, '/run/user/1000');

  const noBusEnv = buildAgySubprocessEnv({
    baseEnv: { PATH: '/usr/bin', HOME: '/home/user' },
    platform: 'linux',
    getuid: () => 1000,
    existsSync: () => false,
  });
  assert.equal(noBusEnv.DBUS_SESSION_BUS_ADDRESS, undefined);
});

test('resolveAgyBinaryPath prefers override, then PATH, then fallback directories', () => {
  assert.equal(
    resolveAgyBinaryPath({
      env: { CLOUDCLI_ANTIGRAVITY_PATH: '/custom/agy', PATH: '/usr/bin' },
      platform: 'linux',
      homeDir: '/home/user',
      existsSync: (p) => p === '/custom/agy',
    }),
    '/custom/agy',
  );

  assert.equal(
    resolveAgyBinaryPath({
      env: { PATH: '/usr/bin:/home/user/.local/bin' },
      platform: 'linux',
      homeDir: '/home/user',
      existsSync: (p) => p === '/home/user/.local/bin/agy',
    }),
    '/home/user/.local/bin/agy',
  );

  assert.equal(
    resolveAgyBinaryPath({
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      homeDir: '/home/user',
      existsSync: (p) => p === '/home/user/.local/bin/agy',
    }),
    '/home/user/.local/bin/agy',
  );
});

test('AntigravityQuotaClient caches for 2 minutes, bypasses cache on forceRefresh, and uses read-only args', async () => {
  let currentTime = Date.parse('2026-12-08T12:00:00Z');
  let callCount = 0;
  let capturedArgs: readonly string[] = [];

  const client = new AntigravityQuotaClient({
    cacheTtlMs: 120_000,
    resolveBinary: () => '/home/user/.local/bin/agy',
    buildEnv: () => ({ HOME: '/home/user' }),
    now: () => currentTime,
    runCommand: async (_bin, args) => {
      callCount += 1;
      capturedArgs = args;
      return { stdout: makeValidStdout(callCount === 1 ? 0.9 : 0.75), stderr: '' };
    },
  });

  const first = await client.getQuota();
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.deepEqual(capturedArgs, AGY_USAGE_ARGS);
  assert.equal(first.quota.groups[0]?.buckets[0]?.remainingPercent, 90);

  // Within 2-minute TTL -> served from cache without calling agy again.
  currentTime += 60_000;
  const cached = await client.getQuota();
  assert.equal(cached.ok, true);
  assert.equal(cached.cached, true);
  assert.equal(callCount, 1);

  // Explicit manual refresh bypasses TTL.
  const forced = await client.getQuota({ forceRefresh: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.cached, false);
  assert.equal(callCount, 2);
  assert.equal(forced.quota.groups[0]?.buckets[0]?.remainingPercent, 75);

  // After TTL expires, normal request fetches again.
  currentTime += 121_000;
  const expired = await client.getQuota();
  assert.equal(expired.ok, true);
  assert.equal(expired.cached, false);
  assert.equal(callCount, 3);
});

test('AntigravityQuotaClient coalesces rapid concurrent refresh bursts into one agy invocation', async () => {
  let callCount = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const client = new AntigravityQuotaClient({
    resolveBinary: () => '/home/user/.local/bin/agy',
    buildEnv: () => ({ HOME: '/home/user' }),
    now: () => Date.parse('2026-12-08T12:00:00Z'),
    runCommand: async () => {
      callCount += 1;
      await gate;
      return { stdout: makeValidStdout(0.62), stderr: '' };
    },
  });

  const burst = Promise.all([
    client.getQuota({ forceRefresh: true }),
    client.getQuota({ forceRefresh: true }),
    client.getQuota({ forceRefresh: false }),
    client.getQuota({ forceRefresh: true }),
    client.getQuota({ forceRefresh: true }),
  ]);

  // Allow microtasks to enter getQuota concurrently before releasing the single command.
  await Promise.resolve();
  release();

  const results = await burst;
  assert.equal(callCount, 1);
  for (const result of results) {
    assert.equal(result.ok, true);
    assert.equal(result.quota.groups[0]?.buckets[0]?.remainingPercent, 62);
  }
});

test('AntigravityQuotaClient preserves staleQuota on failed refresh and surfaces NOT_LOGGED_IN / TIMEOUT / CLI_NOT_FOUND', async () => {
  const missingClient = new AntigravityQuotaClient({
    resolveBinary: () => null,
    now: () => Date.parse('2026-12-08T12:00:00Z'),
  });
  const missingResult = await missingClient.getQuota();
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.errorCode, 'CLI_NOT_FOUND');
  assert.equal(missingResult.staleQuota, null);

  let mode: 'ok' | 'timeout' | 'not_logged_in' = 'ok';
  const client = new AntigravityQuotaClient({
    resolveBinary: () => '/home/user/.local/bin/agy',
    buildEnv: () => ({ HOME: '/home/user' }),
    now: () => Date.parse('2026-12-08T12:00:00Z'),
    runCommand: async () => {
      if (mode === 'ok') return { stdout: makeValidStdout(0.88), stderr: '' };
      if (mode === 'timeout') {
        throw Object.assign(new Error('Command timed out'), { killed: true, signal: 'SIGTERM' });
      }
      throw Object.assign(new Error('exit 1'), { stderr: 'Not logged in. Please run agy to sign in.' });
    },
  });

  const initial = await client.getQuota();
  assert.equal(initial.ok, true);

  mode = 'timeout';
  const timedOut = await client.getQuota({ forceRefresh: true });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.errorCode, 'TIMEOUT');
  assert.ok(timedOut.staleQuota);
  assert.equal(timedOut.staleQuota.groups[0]?.buckets[0]?.remainingPercent, 88);

  mode = 'not_logged_in';
  const unauth = await client.getQuota({ forceRefresh: true });
  assert.equal(unauth.ok, false);
  assert.equal(unauth.errorCode, 'NOT_LOGGED_IN');
  assert.ok(unauth.staleQuota);
});
