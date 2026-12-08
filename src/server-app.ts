/**
 * Read-only loopback HTTP server for the Antigravity Usage CloudCLI plugin.
 *
 * CloudCLI proxies authenticated requests from `/api/plugins/antigravity-usage/rpc/*`
 * to this loopback process. Because the host frontend `api.rpc()` discards JSON bodies
 * on non-2xx responses, `/quota` and `/activity` return structured `{ ok, ... }`
 * payloads with HTTP 200 so typed errors (`NOT_LOGGED_IN`, `TIMEOUT`, etc.) and
 * `staleQuota` snapshots reach the UI cleanly.
 */

import http from 'node:http';

import { AntigravityActivityReader } from './activity.js';
import { AntigravityQuotaClient } from './agy-client.js';
import { sanitizeErrorMessage } from './quota.js';
import type { ActivityData, ActivityResponse, QuotaResponse } from './types.js';

export type QuotaService = {
  getQuota(options?: { forceRefresh?: boolean }): Promise<QuotaResponse>;
  close(): void;
};

export type ActivityService = {
  getActivity(days?: number): Promise<ActivityData>;
};

export type UsageServerDependencies = {
  quotaService?: QuotaService;
  activityService?: ActivityService;
  now?: () => number;
};

function parseRefreshParam(value: string | null): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1';
}

function parseDaysParam(value: string | null): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 30;
  return Math.min(Math.max(Math.trunc(parsed), 1), 365);
}

/** Creates the plugin HTTP server; exported so routing can be tested independently. */
export function createUsageServer(dependencies: UsageServerDependencies = {}): http.Server {
  const quotaService = dependencies.quotaService ?? new AntigravityQuotaClient();
  const activityService = dependencies.activityService ?? new AntigravityActivityReader();
  const now = dependencies.now ?? Date.now;

  const server = http.createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');

    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');

      if (request.method !== 'GET') {
        response.writeHead(405);
        response.end(JSON.stringify({ error: 'Method not allowed. This plugin is read-only.' }));
        return;
      }

      if (url.pathname === '/health') {
        response.writeHead(200);
        response.end(JSON.stringify({ ok: true, plugin: 'antigravity-usage', readOnly: true }));
        return;
      }

      if (url.pathname === '/quota') {
        const forceRefresh = parseRefreshParam(url.searchParams.get('refresh'));
        const payload = await quotaService.getQuota({ forceRefresh });
        response.writeHead(200);
        response.end(JSON.stringify(payload));
        return;
      }

      if (url.pathname === '/activity') {
        const days = parseDaysParam(url.searchParams.get('days'));
        try {
          const activity = await activityService.getActivity(days);
          const payload: ActivityResponse = { ok: true, activity };
          response.writeHead(200);
          response.end(JSON.stringify(payload));
        } catch (error) {
          const message =
            error instanceof Error ? sanitizeErrorMessage(error.message) : 'Token activity is unavailable.';
          const payload: ActivityResponse = {
            ok: false,
            errorCode: 'ACTIVITY_READ_FAILED',
            error: message,
            checkedAt: new Date(now()).toISOString(),
          };
          response.writeHead(200);
          response.end(JSON.stringify(payload));
        }
        return;
      }

      response.writeHead(404);
      response.end(JSON.stringify({ error: 'Not found' }));
    } catch (error) {
      const message =
        error instanceof Error ? sanitizeErrorMessage(error.message) : 'Antigravity usage is unavailable.';
      response.writeHead(500);
      response.end(JSON.stringify({ error: message }));
    }
  });

  server.on('close', () => {
    quotaService.close();
  });

  return server;
}
