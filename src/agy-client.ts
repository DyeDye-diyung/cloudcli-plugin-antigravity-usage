/**
 * Read-only `agy /usage` client with Linux D-Bus environment restoration,
 * SSH variable stripping, 2-minute TTL caching, and concurrent request coalescing.
 *
 * Strictly read-only: only executes `agy --output-format json --print /usage`.
 * Never runs model inference, never reads raw token files, and never calls
 * quota-reset endpoints.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { classifyAgyError, normalizeQuotaPayload } from './quota.js';
import type { AntigravityQuotaData, QuotaResponse } from './types.js';

const execFileAsync = promisify(execFile);

/** Matches CloudCLI fork's antigravity-quota.provider.js timeout ceiling. */
export const ANTIGRAVITY_QUOTA_COMMAND_TIMEOUT_MS = 30_000;

/** Matches CloudCLI fork's 2-minute quota cache TTL. */
export const DEFAULT_QUOTA_CACHE_TTL_MS = 120_000;

export const AGY_USAGE_ARGS = ['--output-format', 'json', '--print', '/usage'] as const;

export type CommandResult = {
  stdout: string;
  stderr: string;
};

export type CommandRunner = (
  executablePath: string,
  args: readonly string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv },
) => Promise<CommandResult>;

export type EnvBuilderOptions = {
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  getuid?: () => number;
  existsSync?: (filePath: string) => boolean;
};

export type BinaryResolverOptions = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  existsSync?: (filePath: string) => boolean;
};

export type AntigravityQuotaClientOptions = {
  cacheTtlMs?: number;
  timeoutMs?: number;
  resolveBinary?: () => string | null;
  buildEnv?: () => NodeJS.ProcessEnv;
  runCommand?: CommandRunner;
  now?: () => number;
};

/**
 * Builds the environment passed to `agy` child processes:
 * 1. Strips `SSH_TTY`, `SSH_CONNECTION`, and `SSH_CLIENT` so `agy` does not fall
 *    back from the OS keyring to a stale/missing file token store (matching fork's
 *    `antigravity-subprocess-env.js`).
 * 2. On Linux, restores `DBUS_SESSION_BUS_ADDRESS` (and `XDG_RUNTIME_DIR`) from
 *    the user's standard `/run/user/<uid>/bus` socket when the CloudCLI plugin
 *    host's minimal `buildPluginEnv()` omits D-Bus variables.
 */
export function buildAgySubprocessEnv(options: EnvBuilderOptions = {}): NodeJS.ProcessEnv {
  const sourceEnv = options.baseEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const existsSync = options.existsSync ?? fs.existsSync;

  const {
    SSH_TTY: _sshTty,
    SSH_CONNECTION: _sshConnection,
    SSH_CLIENT: _sshClient,
    ...env
  } = sourceEnv;

  if (platform === 'linux' && !env.DBUS_SESSION_BUS_ADDRESS) {
    let runtimeDir = env.XDG_RUNTIME_DIR;
    if (!runtimeDir) {
      const uid =
        options.getuid?.() ??
        (typeof process.getuid === 'function' ? process.getuid() : undefined);
      if (typeof uid === 'number' && Number.isFinite(uid)) {
        runtimeDir = `/run/user/${uid}`;
      }
    }

    if (runtimeDir) {
      const busPath = path.posix.join(runtimeDir, 'bus');
      if (existsSync(busPath)) {
        env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`;
        if (!env.XDG_RUNTIME_DIR) {
          env.XDG_RUNTIME_DIR = runtimeDir;
        }
      }
    }
  }

  return env;
}

function commonAgyPaths(platform: NodeJS.Platform, homeDir: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    return [
      path.join(homeDir, '.local', 'bin', 'agy'),
      path.join(homeDir, '.gemini', 'antigravity', 'bin', 'agy'),
      '/usr/local/bin/agy',
      '/opt/homebrew/bin/agy',
    ];
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(homeDir, 'AppData', 'Local');
    return [
      path.join(localAppData, 'agy', 'bin', 'agy.exe'),
      path.join(localAppData, 'Programs', 'Antigravity', 'agy.exe'),
      path.join(homeDir, '.gemini', 'antigravity', 'bin', 'agy.exe'),
    ];
  }
  return [
    path.join(homeDir, '.local', 'bin', 'agy'),
    path.join(homeDir, '.gemini', 'antigravity', 'bin', 'agy'),
    '/usr/local/bin/agy',
    '/usr/bin/agy',
  ];
}

/**
 * Resolves the `agy` executable path without assuming host-only env overrides
 * survived `plugin-process.service.js`'s `buildPluginEnv()`.
 */
export function resolveAgyBinaryPath(options: BinaryResolverOptions = {}): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const existsSync = options.existsSync ?? fs.existsSync;

  for (const key of ['CLOUDCLI_ANTIGRAVITY_PATH', 'CLOUDCLI_AGY_PATH'] as const) {
    const override = env[key]?.trim();
    if (override && existsSync(override)) {
      return override;
    }
  }

  const binaryName = platform === 'win32' ? 'agy.exe' : 'agy';
  const pathValue = env.PATH ?? '';
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  for (const dir of pathValue.split(pathDelimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = path.join(trimmed, binaryName);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  for (const candidate of commonAgyPaths(platform, homeDir, env)) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

const defaultRunCommand: CommandRunner = async (executablePath, args, options) => {
  const result = await execFileAsync(executablePath, [...args], {
    timeout: options.timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8',
    env: options.env,
    windowsHide: true,
  });
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

export class AntigravityQuotaClient {
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly resolveBinary: () => string | null;
  private readonly buildEnv: () => NodeJS.ProcessEnv;
  private readonly runCommand: CommandRunner;
  private readonly now: () => number;

  private cachedQuota: AntigravityQuotaData | null = null;
  private cachedAt = 0;
  private inFlightPromise: Promise<QuotaResponse> | null = null;
  private closed = false;

  constructor(options: AntigravityQuotaClientOptions = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_QUOTA_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? ANTIGRAVITY_QUOTA_COMMAND_TIMEOUT_MS;
    this.resolveBinary = options.resolveBinary ?? (() => resolveAgyBinaryPath());
    this.buildEnv = options.buildEnv ?? (() => buildAgySubprocessEnv());
    this.runCommand = options.runCommand ?? defaultRunCommand;
    this.now = options.now ?? Date.now;
  }

  /**
   * Returns current Antigravity quota.
   *
   * - Within `cacheTtlMs` (default 2 min), non-forced requests return the cached
   *   successful payload immediately.
   * - Concurrent requests (including rapid manual refreshes while a query is in
   *   flight) coalesce onto the same single in-flight `agy /usage` call.
   * - Failed refreshes preserve the last successful snapshot as `staleQuota`
   *   rather than overwriting valid data or faking `0%`.
   */
  async getQuota(options: { forceRefresh?: boolean } = {}): Promise<QuotaResponse> {
    const forceRefresh = options.forceRefresh === true;
    const currentTime = this.now();

    if (
      !forceRefresh &&
      this.cachedQuota !== null &&
      this.cachedAt > 0 &&
      currentTime - this.cachedAt < this.cacheTtlMs
    ) {
      return {
        ok: true,
        cached: true,
        cacheTtlMs: this.cacheTtlMs,
        checkedAt: new Date(currentTime).toISOString(),
        quota: this.cachedQuota,
      };
    }

    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    const requestPromise = this.fetchFreshQuota().finally(() => {
      if (this.inFlightPromise === requestPromise) {
        this.inFlightPromise = null;
      }
    });

    this.inFlightPromise = requestPromise;
    return requestPromise;
  }

  resetCache(): void {
    this.cachedQuota = null;
    this.cachedAt = 0;
  }

  close(): void {
    this.closed = true;
    this.inFlightPromise = null;
  }

  private async fetchFreshQuota(): Promise<QuotaResponse> {
    const checkedAtMs = this.now();
    const checkedAt = new Date(checkedAtMs).toISOString();

    if (this.closed) {
      return {
        ok: false,
        errorCode: 'EXECUTION_FAILED',
        error: 'Antigravity usage service is shutting down.',
        checkedAt,
        staleQuota: this.cachedQuota,
      };
    }

    const binaryPath = this.resolveBinary();
    if (!binaryPath) {
      return {
        ok: false,
        errorCode: 'CLI_NOT_FOUND',
        error: 'Antigravity CLI (`agy`) was not found on this host.',
        checkedAt,
        staleQuota: this.cachedQuota,
      };
    }

    try {
      const { stdout, stderr } = await this.runCommand(binaryPath, AGY_USAGE_ARGS, {
        timeoutMs: this.timeoutMs,
        env: this.buildEnv(),
      });

      const trimmedStdout = stdout.trim();
      if (!trimmedStdout) {
        if (stderr.trim()) {
          const classified = classifyAgyError({ stderr });
          return {
            ok: false,
            errorCode: classified.errorCode,
            error: classified.error,
            checkedAt: new Date(this.now()).toISOString(),
            staleQuota: this.cachedQuota,
          };
        }
        return {
          ok: false,
          errorCode: 'EMPTY_QUOTA',
          error: 'Antigravity CLI returned empty output for `/usage`.',
          checkedAt: new Date(this.now()).toISOString(),
          staleQuota: this.cachedQuota,
        };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmedStdout);
      } catch {
        const classified = classifyAgyError({
          stdout: trimmedStdout,
          stderr,
          message: 'Antigravity CLI returned non-JSON output for `/usage`.',
        });
        return {
          ok: false,
          errorCode: classified.errorCode === 'NOT_LOGGED_IN' ? 'NOT_LOGGED_IN' : 'INVALID_RESPONSE',
          error:
            classified.errorCode === 'NOT_LOGGED_IN'
              ? classified.error
              : 'Antigravity CLI returned malformed JSON for `/usage`.',
          checkedAt: new Date(this.now()).toISOString(),
          staleQuota: this.cachedQuota,
        };
      }

      const completedAtMs = this.now();
      const normalized = normalizeQuotaPayload(parsed, completedAtMs);
      if (!normalized.ok) {
        return {
          ok: false,
          errorCode: normalized.errorCode,
          error: normalized.error,
          checkedAt: new Date(completedAtMs).toISOString(),
          staleQuota: this.cachedQuota,
        };
      }

      this.cachedQuota = normalized.quota;
      this.cachedAt = completedAtMs;

      return {
        ok: true,
        cached: false,
        cacheTtlMs: this.cacheTtlMs,
        checkedAt: new Date(completedAtMs).toISOString(),
        quota: normalized.quota,
      };
    } catch (error) {
      const classified = classifyAgyError(error);
      return {
        ok: false,
        errorCode: classified.errorCode,
        error: classified.error,
        checkedAt: new Date(this.now()).toISOString(),
        staleQuota: this.cachedQuota,
      };
    }
  }
}
