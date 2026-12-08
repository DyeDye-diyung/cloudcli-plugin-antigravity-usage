import assert from 'node:assert/strict';
import test from 'node:test';

import { AntigravityQuotaClient } from './agy-client.js';
import { createUsageServer } from './server-app.js';
import type { ActivityData, ActivityResponse, QuotaResponse } from './types.js';

async function listen(server: ReturnType<typeof createUsageServer>): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

function fakeActivity(days = 30): ActivityData {
  return {
    days,
    updatedAt: '2026-12-08T12:00:00.000Z',
    totalTokens: 5000,
    totalInputTokens: 2000,
    totalCacheReadTokens: 2500,
    totalOutputTokens: 500,
    daily: [{ date: '2026-12-08', tokens: 5000, inputTokens: 2000, cacheReadTokens: 2500, outputTokens: 500, sessions: 1, turns: 3 }],
    summary: {
      lifetimeTokens: 5000,
      lifetimeInputTokens: 2000,
      lifetimeCacheReadTokens: 2500,
      lifetimeOutputTokens: 500,
      peakDailyTokens: 5000,
      peakDate: '2026-12-08',
      currentStreakDays: 1,
      longestStreakDays: 1,
      activeDays: 1,
      sessionCount: 1,
      recentSessionCount: 1,
      recentTurns: 3,
    },
  };
}

test('HTTP server serves read-only /health, /quota, /activity and rejects write methods', async () => {
  const calls: { forceRefresh?: boolean }[] = [];
  let requestedDays = 0;
  let closed = false;

  const server = createUsageServer({
    quotaService: {
      async getQuota(options) {
        calls.push(options ?? {});
        return {
          ok: true,
          cached: false,
          cacheTtlMs: 120_000,
          checkedAt: '2026-12-08T12:00:00.000Z',
          quota: {
            groups: [],
            updatedAt: '2026-12-08T12:00:00.000Z',
            partitioning: 'model-family',
          },
        };
      },
      close() {
        closed = true;
      },
    },
    activityService: {
      async getActivity(days = 30) {
        requestedDays = days;
        return fakeActivity(days);
      },
    },
  });

  const baseUrl = await listen(server);
  try {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('cache-control'), 'no-store');

    const quota = await fetch(`${baseUrl}/quota`);
    assert.equal(quota.status, 200);
    const quotaRefresh = await fetch(`${baseUrl}/quota?refresh=true`);
    assert.equal(quotaRefresh.status, 200);
    assert.deepEqual(calls, [{ forceRefresh: false }, { forceRefresh: true }]);

    const activity = await fetch(`${baseUrl}/activity?days=14`);
    assert.equal(activity.status, 200);
    const activityJson = (await activity.json()) as ActivityResponse;
    assert.equal(activityJson.ok, true);
    assert.equal(requestedDays, 14);

    // Strictly read-only: POST/DELETE must be rejected with 405.
    const postRes = await fetch(`${baseUrl}/quota`, { method: 'POST' });
    assert.equal(postRes.status, 405);

    const notFound = await fetch(`${baseUrl}/unknown`);
    assert.equal(notFound.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  assert.equal(closed, true);
});

test('HTTP /quota coalesces rapid concurrent refresh requests end-to-end and preserves typed errors', async () => {
  let commandCalls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  let shouldFail = false;
  const quotaClient = new AntigravityQuotaClient({
    resolveBinary: () => '/home/user/.local/bin/agy',
    buildEnv: () => ({ HOME: '/home/user' }),
    now: () => Date.parse('2026-12-08T12:00:00Z'),
    runCommand: async () => {
      commandCalls += 1;
      if (shouldFail) {
        throw Object.assign(new Error('not logged in'), { stderr: 'Please sign in via agy' });
      }
      await gate;
      return {
        stdout: JSON.stringify({
          status: 'SUCCESS',
          command: {
            name: 'usage',
            data: {
              groups: [
                {
                  name: 'Gemini Models',
                  buckets: [
                    {
                      id: 'gemini-5h',
                      name: 'Five Hour Limit Remaining',
                      window: '5h',
                      remaining_fraction: 0.5,
                      reset_time: '2026-12-08T16:00:00Z',
                    },
                  ],
                },
              ],
            },
          },
        }),
        stderr: '',
      };
    },
  });

  const server = createUsageServer({
    quotaService: quotaClient,
    activityService: { async getActivity(days = 30) { return fakeActivity(days); } },
  });

  const baseUrl = await listen(server);
  try {
    const burstPromises = Array.from({ length: 5 }, () =>
      fetch(`${baseUrl}/quota?refresh=true`).then((res) => res.json() as Promise<QuotaResponse>),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    release();
    const responses = await Promise.all(burstPromises);

    assert.equal(commandCalls, 1);
    for (const resp of responses) {
      assert.equal(resp.ok, true);
      assert.equal(resp.quota.groups[0]?.buckets[0]?.remainingPercent, 50);
    }

    // Subsequent failure returns structured HTTP 200 payload with staleQuota for api.rpc().
    shouldFail = true;
    const failedRes = await fetch(`${baseUrl}/quota?refresh=true`);
    assert.equal(failedRes.status, 200);
    const failedJson = (await failedRes.json()) as QuotaResponse;
    assert.equal(failedJson.ok, false);
    assert.equal(failedJson.errorCode, 'NOT_LOGGED_IN');
    assert.ok(failedJson.staleQuota);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
