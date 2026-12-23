import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  formatResetCountdown,
  getLocaleCopy,
  renderPluginView,
  type PluginViewState,
} from './index.js';
import type { PluginContext } from './types.js';
import { normalizeQuotaPayload } from './quota.js';

const NOW = Date.parse('2026-12-08T12:00:00Z');

function baseState(overrides: Partial<PluginViewState> = {}): PluginViewState {
  return {
    quota: null,
    quotaCached: false,
    quotaError: null,
    quotaLoading: false,
    quotaRefreshing: false,
    lastCheckedAt: '2026-12-08T12:00:00.000Z',
    activity: null,
    activityError: null,
    activityLoading: false,
    activityDays: 30,
    selectedDate: null,
    collapsedGroups: new Set<string>(),
    ...overrides,
  };
}

function baseContext(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    theme: 'dark',
    locale: 'zh-CN',
    project: null,
    session: null,
    ...overrides,
  };
}

test('compiled dist/index.js has zero runtime imports for CloudCLI Blob URL loading', async () => {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const entryPath = path.join(currentDir, 'index.js');
  const source = await fs.readFile(entryPath, 'utf8');
  assert.equal(/^\s*import\s+/m.test(source), false, 'dist/index.js must not contain runtime import statements');
  assert.match(source, /export function mount\(/);
  assert.match(source, /export function unmount\(/);
});

test('renderPluginView displays normal quota, 0% quota, and missing fields distinctly without faking 0%', () => {
  const html = renderPluginView(
    baseState({
      quota: {
        updatedAt: '2026-12-08T12:00:00.000Z',
        partitioning: 'model-family',
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
            missingFields: [],
            buckets: [
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                description: 'You have used some of your 5-hour limit.',
                window: '5h',
                remainingFraction: 0.99,
                remainingPercent: 99,
                resetTime: '2026-12-08T16:42:00Z',
                missingFields: [],
              },
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remainingFraction: 0,
                remainingPercent: 0,
                resetTime: '2026-12-14T12:00:00Z',
                missingFields: [],
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
            missingFields: [],
            buckets: [
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remainingFraction: null,
                remainingPercent: null,
                resetTime: null,
                missingFields: ['remaining_fraction', 'reset_time'],
              },
            ],
          },
        ],
      },
    }),
    baseContext({ theme: 'dark', locale: 'zh-CN', project: null, session: null }),
    NOW,
  );

  assert.match(html, /Gemini Models/);
  assert.match(html, /Claude and GPT models/);
  assert.match(html, /5 小时滑动窗口限额/);
  assert.match(html, /周配额/);
  assert.match(html, /剩余 99%/);
  assert.match(html, /4 小时 42 分钟后重置/);
  assert.match(html, /剩余 0%/);
  assert.match(html, /6 天 0 小时后重置/);

  // Missing field bucket MUST render "数据缺失" + missing track, NOT "剩余 0%".
  const missingBucketSlice = html.slice(html.indexOf('data-bucket-id="3p-5h"'));
  assert.match(missingBucketSlice, /数据缺失/);
  assert.match(missingBucketSlice, /ag-track-missing/);
  assert.match(missingBucketSlice, /重置时间缺失/);
  assert.equal(/剩余 0%/.test(missingBucketSlice), false);
});

test('renderPluginView renders clear error states for NOT_LOGGED_IN and TIMEOUT without showing 0%', () => {
  const notLoggedInHtml = renderPluginView(
    baseState({
      quotaError: { code: 'NOT_LOGGED_IN', message: 'Antigravity CLI is not logged in.' },
    }),
    baseContext({ theme: 'light', locale: 'zh-CN' }),
    NOW,
  );
  assert.match(notLoggedInHtml, /data-error-code="NOT_LOGGED_IN"/);
  assert.match(notLoggedInHtml, /Antigravity 账号未登录或会话已过期/);
  assert.equal(/剩余 0%/.test(notLoggedInHtml), false);

  const timeoutHtml = renderPluginView(
    baseState({
      quotaError: { code: 'TIMEOUT', message: 'Quota query timed out.' },
    }),
    baseContext({ theme: 'light', locale: 'en-US' }),
    NOW,
  );
  assert.match(timeoutHtml, /data-error-code="TIMEOUT"/);
  assert.match(timeoutHtml, /Quota query timed out/);
  assert.equal(/0% left/.test(timeoutHtml), false);
});

test('renderPluginView renders 30-day session token activity KPIs and bars without an active session', () => {
  const html = renderPluginView(
    baseState({
      activity: {
        days: 30,
        updatedAt: '2026-12-08T12:00:00.000Z',
        totalTokens: 2_903_151,
        totalInputTokens: 474_925,
        totalCacheReadTokens: 2_380_402,
        totalOutputTokens: 47_824,
        daily: [
          { date: '2026-12-07', tokens: 622_059, inputTokens: 190_989, cacheReadTokens: 408_278, outputTokens: 22_792, sessions: 1, turns: 20 },
          { date: '2026-12-08', tokens: 2_281_092, inputTokens: 283_936, cacheReadTokens: 1_972_124, outputTokens: 25_032, sessions: 2, turns: 29 },
        ],
        summary: {
          lifetimeTokens: 2_903_151,
          lifetimeInputTokens: 474_925,
          lifetimeCacheReadTokens: 2_380_402,
          lifetimeOutputTokens: 47_824,
          peakDailyTokens: 2_281_092,
          peakDate: '2026-12-08',
          currentStreakDays: 2,
          longestStreakDays: 2,
          activeDays: 2,
          sessionCount: 3,
          recentSessionCount: 3,
          recentTurns: 49,
        },
      },
    }),
    baseContext({ theme: 'dark', locale: 'zh-CN', project: null, session: null }),
    NOW,
  );

  assert.match(html, /近期会话 Token 统计/);
  assert.match(html, /2\.9M/);
  assert.match(html, /2\.3M/);
  assert.match(html, /2 天/);
  assert.match(html, /data-day-date="2026-12-07"/);
  assert.match(html, /data-day-date="2026-12-08"/);
});

test('renderPluginView displays full 100% untimed buckets cleanly without partial-data warning', () => {
  const html = renderPluginView(
    baseState({
      quota: {
        updatedAt: '2026-12-09T19:35:00.000Z',
        partitioning: 'model-family',
        groups: [
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
            missingFields: [],
            buckets: [
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remainingFraction: 1,
                remainingPercent: 100,
                resetTime: null,
                missingFields: [],
              },
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remainingFraction: 1,
                remainingPercent: 100,
                resetTime: null,
                missingFields: [],
              },
            ],
          },
        ],
      },
    }),
    baseContext({ theme: 'dark', locale: 'zh-CN' }),
    NOW,
  );

  assert.match(html, /Claude and GPT models/);
  assert.match(html, /剩余 100%/);
  assert.match(html, /满额（未开始计时）/);
  assert.match(html, /ag-reset-untimed/);
  assert.equal(/字段不完整/.test(html), false);
  assert.equal(/重置时间缺失/.test(html), false);
});

test('Claude/GPT weekly exhaustion keeps the weekly countdown and marks the disabled 5-hour window inactive', () => {
  const fiveHour = { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', disabled: true };
  const weekly = {
    id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly',
    remaining_fraction: 0, reset_time: '2026-12-14T12:15:25Z',
  };
  for (const bucket of [
    { ...fiveHour, remaining_fraction: 1 },
    { ...fiveHour, remaining_fraction: 0 },
    fiveHour,
    { ...fiveHour, remaining_fraction: 0, reset_time: '2026-12-08T16:42:00Z' },
    { ...fiveHour, disabled: false, remaining_fraction: 0, reset_time: '2026-12-08T16:42:00Z' },
  ]) {
    const result = normalizeQuotaPayload({
      command: { data: { groups: [{ name: 'Claude and GPT models', buckets: [weekly, bucket] }] } },
    }, NOW);
    assert.equal(result.ok, true);
    const html = renderPluginView(baseState({ quota: result.quota }), baseContext(), NOW);
    assert.match(html, /额度已耗尽/);
    assert.match(html, /6 天 0 小时后重置/);
    assert.equal(html.includes('暂不适用'), bucket.disabled);
    assert.equal(html.includes('4 小时 42 分钟后重置'), 'reset_time' in bucket);
    assert.doesNotMatch(html, /字段不完整|重置时间缺失|剩余 100%/);
  }
});

test('reset credit display distinguishes a missing count, zero, and available credits', () => {
  const groups = [{ name: 'Gemini Models', buckets: [] }];
  const cases = [
    { data: { groups }, label: 'Antigravity CLI 未返回重置卡数量' },
    { data: { groups, banked_resets: [] }, label: '0 张可用' },
    { data: { groups, banked_resets: [null] }, label: 'Antigravity CLI 未返回重置卡数量' },
    { data: { groups, banked_resets: [{}] }, label: 'Antigravity CLI 未返回重置卡数量' },
    {
      data: { groups, banked_resets: [{ reset_id: 'claimed', is_claimed: true }, null] },
      label: 'Antigravity CLI 未返回重置卡数量',
    },
    { data: { groups }, response: '0 banked Gemini Models available (no expiration)', label: '0 张可用' },
    { data: { groups }, response: '2 banked Gemini Models available (expires Dec 7, 2026)', label: '0 张可用' },
    { data: { groups }, response: '2 banked Gemini Models available (expires Dec 8, 2026)', label: '2 张可用' },
    {
      data: {
        groups: [{ ...groups[0], banked_resets: [{ reset_id: 'same' }] }],
        banked_resets: [{ reset_id: 'same', provider: 'Gemini Models' }],
      },
      label: '1 张可用',
    },
    {
      data: { groups, banked_resets: [
        { reset_id: 'claimed', is_claimed: true },
        { reset_id: 'expired', expires_at: '2026-12-07T12:00:00Z' },
        { reset_id: 'available', provider: 'Gemini Models', expires_at: '2026-12-09T12:00:00Z' },
      ] },
      label: '1 张可用',
    },
  ];
  for (const { data, response, label } of cases) {
    const result = normalizeQuotaPayload({ command: { data }, response }, NOW);
    assert.equal(result.ok, true);
    const html = renderPluginView(baseState({ quota: result.quota }), baseContext(), NOW);
    assert.ok(html.includes(label), label);
  }
});

test('formatResetCountdown handles future times, past times, untimed 100% buckets, and missing reset times', () => {
  const zh = getLocaleCopy('zh-CN');
  const en = getLocaleCopy('en-US');

  assert.equal(formatResetCountdown('2026-12-08T16:42:00Z', zh, NOW).label, '4 小时 42 分钟后重置');
  assert.equal(formatResetCountdown('2026-12-14T12:15:25Z', zh, NOW).label, '6 天 0 小时后重置');
  assert.equal(formatResetCountdown('2026-12-08T11:55:00Z', zh, NOW).label, '即将重置');

  // Untouched 100% bucket with omitted or epoch-0 reset time.
  const untimedNull = formatResetCountdown(null, zh, NOW, { remainingFraction: 1 });
  assert.equal(untimedNull.isMissing, false);
  assert.equal(untimedNull.isUntimed, true);
  assert.equal(untimedNull.label, '满额（未开始计时）');

  const untimedEpoch = formatResetCountdown('1970-01-01T00:00:00Z', en, NOW, { remainingFraction: 1 });
  assert.equal(untimedEpoch.isMissing, false);
  assert.equal(untimedEpoch.isUntimed, true);
  assert.equal(untimedEpoch.label, 'Full (timer not started)');

  // Consumed bucket or explicitly malformed reset time stays missing.
  const missingConsumed = formatResetCountdown(null, zh, NOW, { remainingFraction: 0.95 });
  assert.equal(missingConsumed.isMissing, true);
  assert.equal(missingConsumed.label, '重置时间缺失');

  const missingMalformed = formatResetCountdown(null, zh, NOW, {
    remainingFraction: 1,
    isResetTimeMissing: true,
  });
  assert.equal(missingMalformed.isMissing, true);
  assert.equal(missingMalformed.label, '重置时间缺失');

  assert.equal(formatResetCountdown(null, zh, NOW).isMissing, true);
  assert.equal(formatResetCountdown(null, zh, NOW).label, '重置时间缺失');
});
