import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  formatProgressBarWidth,
  formatRemainingPercent,
  formatResetCountdown,
  getBucketTone,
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
  assert.match(html, /剩余 99\.0000%/);
  assert.match(html, /4 小时 42 分钟后重置/);
  assert.match(html, /剩余 0\.0000%/);
  assert.match(html, /6 天 0 小时后重置/);

  // Missing field bucket MUST render "数据缺失" + missing track, NOT "剩余 0.0000%".
  const missingBucketSlice = html.slice(html.indexOf('data-bucket-id="3p-5h"'));
  assert.match(missingBucketSlice, /数据缺失/);
  assert.match(missingBucketSlice, /ag-track-missing/);
  assert.match(missingBucketSlice, /重置时间缺失/);
  assert.equal(/剩余 0(?:\.0000)?%/.test(missingBucketSlice), false);
});

test('formatRemainingPercent and formatProgressBarWidth satisfy 4-decimal precision and boundary rules', () => {
  // Specification examples
  assert.equal(formatRemainingPercent(1), '100.0000%');
  assert.equal(formatRemainingPercent(0.87654321), '87.6543%');
  assert.equal(formatRemainingPercent(0.12345678), '12.3457%');
  assert.equal(formatRemainingPercent(0.006505088414996862), '0.6505%');
  assert.equal(formatRemainingPercent(0.000001), '0.0001%');
  assert.equal(formatRemainingPercent(0), '0.0000%');

  // Real CLI sample precision
  assert.equal(formatRemainingPercent(0.9469022154808044), '94.6902%');
  assert.equal(formatRemainingPercent(0.7966328263282776), '79.6633%');

  // Exact decimal half-up rounding midpoints and integer-digit carry boundaries
  assert.equal(formatRemainingPercent(0.1234565), '12.3457%');
  assert.equal(formatRemainingPercent(0.0000005), '0.0001%');
  assert.equal(formatRemainingPercent(0.0099995), '1.0000%');
  assert.equal(formatRemainingPercent(0.0999995), '10.0000%');
  assert.equal(formatRemainingPercent(0.99999949), '99.9999%');

  // Tiny positive (< 0.00005%) must show <0.0001%, never 0.0000%
  assert.equal(formatRemainingPercent(0.00000049), '<0.0001%');
  assert.equal(formatRemainingPercent(0.0000004999999), '<0.0001%');
  assert.equal(formatRemainingPercent(1e-9), '<0.0001%');
  assert.equal(formatRemainingPercent(Number.MIN_VALUE), '<0.0001%');

  // Below 100% but rounding to 100.0000% must show >99.9999%, never 100.0000%
  assert.equal(formatRemainingPercent(0.9999995), '>99.9999%');
  assert.equal(formatRemainingPercent(0.9999999), '>99.9999%');
  assert.equal(formatRemainingPercent(0.9999999999), '>99.9999%');

  // Missing / invalid values return null
  assert.equal(formatRemainingPercent(null), null);
  assert.equal(formatRemainingPercent(undefined), null);
  assert.equal(formatRemainingPercent(Number.NaN), null);
  assert.equal(formatRemainingPercent(Number.POSITIVE_INFINITY), null);
  assert.equal(formatRemainingPercent(-0.0001), null);
  assert.equal(formatRemainingPercent(1.0001), null);

  // Progress bar width uses exact unrounded ratio without fixed-decimal collapse or scientific notation
  assert.equal(formatProgressBarWidth(0), '0%');
  assert.equal(formatProgressBarWidth(-0), '0%');
  assert.equal(formatProgressBarWidth(1), '100%');
  assert.equal(formatProgressBarWidth(0.5), '50%');
  assert.equal(formatProgressBarWidth(0.14), '14%');
  assert.equal(formatProgressBarWidth(0.29), '29%');
  assert.equal(formatProgressBarWidth(0.9469022154808044), '94.69022154808044%');
  assert.equal(formatProgressBarWidth(0.006505088414996862), '0.6505088414996862%');
  assert.equal(formatProgressBarWidth(0.000001), '0.0001%');
  assert.equal(formatProgressBarWidth(1e-11), '0.000000001%');
  assert.equal(formatProgressBarWidth(0.99999999999), '99.999999999%');
  assert.equal(formatProgressBarWidth(1 - Number.EPSILON / 2), '99.99999999999999%');
  for (const strictFraction of [Number.MIN_VALUE, 1e-11, 1e-9, 0.00000049, 0.9999995, 0.99999999999, 1 - Number.EPSILON / 2]) {
    const width = formatProgressBarWidth(strictFraction);
    assert.equal(width.endsWith('%'), true);
    assert.equal(/e/i.test(width), false, `width should not use scientific notation: ${width}`);
    assert.notEqual(width, '0%');
    assert.notEqual(width, '100%');
    const numericPct = Number(width.slice(0, -1));
    assert.ok(numericPct > 0 && numericPct < 100, `expected strict (0, 100) for ${strictFraction}, got ${width}`);
  }
  // Defensive handling for direct callers passing non-finite or out-of-range values
  assert.equal(formatProgressBarWidth(Number.NaN), '0%');
  assert.equal(formatProgressBarWidth(Number.POSITIVE_INFINITY), '0%');
  assert.equal(formatProgressBarWidth(Number.NEGATIVE_INFINITY), '0%');
  assert.equal(formatProgressBarWidth(-0.5), '0%');
  assert.equal(formatProgressBarWidth(1.5), '0%');
});

test('full pipeline normalizeQuotaPayload -> renderPluginView handles nameless disabled 5h bucket without false group error', () => {
  const rawPayload = {
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          {
            name: 'Claude and GPT models',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0,
                reset_time: '2030-01-01T00:00:00Z',
              },
              {
                id: '3p-5h',
                window: '5h',
                disabled: true,
              },
            ],
          },
        ],
      },
    },
  };

  const normalized = normalizeQuotaPayload(rawPayload, NOW);
  assert.equal(normalized.ok, true);
  assert.deepEqual(normalized.quota.groups[0]?.buckets[1]?.missingFields, []);

  // Chinese locale
  const zhHtml = renderPluginView(baseState({ quota: normalized.quota }), baseContext({ locale: 'zh-CN' }), NOW);
  assert.match(zhHtml, /额度已耗尽/);
  assert.match(zhHtml, /剩余 0\.0000%/);
  assert.match(zhHtml, /后重置/);
  assert.match(zhHtml, /5 小时滑动窗口限额/);
  assert.match(zhHtml, /暂不适用/);
  assert.doesNotMatch(zhHtml, /字段不完整|数据缺失|数值无效|重置时间缺失|响应缺少剩余额度字段/);
  // Nameless disabled bucket with no description/reset_time omits empty footer DOM.
  const disabledBucketSlice = zhHtml.slice(
    zhHtml.indexOf('data-bucket-id="3p-5h"'),
    zhHtml.indexOf('data-bucket-id="3p-weekly"'),
  );
  assert.equal(disabledBucketSlice.includes('ag-bucket-bottom'), false);
  assert.equal(disabledBucketSlice.includes('ag-bucket-desc'), false);

  // English locale
  const enHtml = renderPluginView(baseState({ quota: normalized.quota }), baseContext({ locale: 'en-US' }), NOW);
  assert.match(enHtml, /Depleted/);
  assert.match(enHtml, /0\.0000% left/);
  assert.match(enHtml, /Resets in/);
  assert.match(enHtml, /5-Hour Rolling Window/);
  assert.match(enHtml, /Currently inactive/);
  assert.doesNotMatch(enHtml, /Partial data|Unavailable|Invalid value|Reset time missing/);
});

test('full pipeline handles Gemini, dynamic future groups, disabled with countdown, unrecognizable disabled, and mixed anomaly groups', () => {
  const normalized = normalizeQuotaPayload(
    {
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.87654321,
                  reset_time: '2026-12-14T12:00:00Z',
                },
                {
                  id: 'gemini-5h',
                  window: '5h',
                  disabled: true,
                  reset_time: '2026-12-08T16:42:00Z',
                },
              ],
            },
            {
              name: 'Dynamic Future Models',
              buckets: [
                {
                  id: 'future-daily',
                  window: 'daily',
                  disabled: true,
                },
                {
                  id: 'future-extreme-tiny',
                  name: 'Extreme Tiny',
                  window: 'weekly',
                  remaining_fraction: 1e-11,
                  reset_time: '2026-12-14T12:00:00Z',
                },
                {
                  id: 'future-extreme-near-full',
                  name: 'Extreme Near Full',
                  window: 'custom',
                  remaining_fraction: 0.99999999999,
                  reset_time: '2026-12-14T12:00:00Z',
                },
              ],
            },
            {
              name: 'Mixed Anomaly Group',
              buckets: [
                {
                  id: 'mixed-5h-disabled',
                  window: '5h',
                  disabled: true,
                },
                {
                  id: 'mixed-weekly-enabled-missing',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  reset_time: '2026-12-14T12:00:00Z',
                },
              ],
            },
            {
              name: 'Unrecognizable Disabled Group',
              buckets: [
                {
                  id: 'broken-disabled',
                  disabled: true,
                },
              ],
            },
            {
              name: 'Disabled Ignored Reset Group',
              buckets: [
                {
                  id: 'disabled-bad-reset',
                  window: '5h',
                  disabled: true,
                  reset_time: 'not-a-date',
                },
                {
                  id: 'disabled-epoch0-reset',
                  window: 'weekly',
                  disabled: true,
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
              ],
            },
            {
              name: 'Disabled Missing ID Group',
              buckets: [
                {
                  window: '5h',
                  disabled: true,
                },
              ],
            },
            {
              name: 'Unknown Window Group',
              buckets: [
                {
                  id: 'future-custom-id',
                  window: 'unknown',
                  disabled: true,
                },
              ],
            },
            {
              name: 'Enabled Nameless Group',
              buckets: [
                {
                  id: 'enabled-nameless-5h',
                  window: '5h',
                  remaining_fraction: 0.5,
                  reset_time: '2026-12-14T12:00:00Z',
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );
  assert.equal(normalized.ok, true);

  const html = renderPluginView(baseState({ quota: normalized.quota }), baseContext({ locale: 'zh-CN' }), NOW);

  const geminiSlice = html.slice(
    html.indexOf('data-group-name="Gemini Models"'),
    html.indexOf('data-group-name="Dynamic Future Models"'),
  );
  assert.match(geminiSlice, /剩余 87\.6543%/);
  assert.match(geminiSlice, /暂不适用/);
  assert.match(geminiSlice, /4 小时 42 分钟后重置/);
  assert.doesNotMatch(geminiSlice, /字段不完整|数据缺失|重置时间缺失/);

  const dynamicSlice = html.slice(
    html.indexOf('data-group-name="Dynamic Future Models"'),
    html.indexOf('data-group-name="Mixed Anomaly Group"'),
  );
  assert.match(dynamicSlice, /daily/);
  assert.match(dynamicSlice, /暂不适用/);
  assert.match(dynamicSlice, /剩余 &lt;0\.0001%/);
  assert.match(dynamicSlice, /width:0\.000000001%/);
  assert.match(dynamicSlice, /剩余 &gt;99\.9999%/);
  assert.match(dynamicSlice, /width:99\.999999999%/);
  assert.doesNotMatch(dynamicSlice, /字段不完整|额度已耗尽/);

  const mixedSlice = html.slice(
    html.indexOf('data-group-name="Mixed Anomaly Group"'),
    html.indexOf('data-group-name="Unrecognizable Disabled Group"'),
  );
  assert.match(mixedSlice, /字段不完整/);
  assert.match(mixedSlice, /暂不适用/);
  assert.match(mixedSlice, /数据缺失/);

  const brokenDisabledSlice = html.slice(
    html.indexOf('data-group-name="Unrecognizable Disabled Group"'),
    html.indexOf('data-group-name="Disabled Ignored Reset Group"'),
  );
  assert.match(brokenDisabledSlice, /字段不完整/);

  const ignoredResetSlice = html.slice(
    html.indexOf('data-group-name="Disabled Ignored Reset Group"'),
    html.indexOf('data-group-name="Disabled Missing ID Group"'),
  );
  assert.match(ignoredResetSlice, /暂不适用/);
  assert.doesNotMatch(ignoredResetSlice, /字段不完整|重置时间缺失|满额（未开始计时）/);

  const missingIdSlice = html.slice(
    html.indexOf('data-group-name="Disabled Missing ID Group"'),
    html.indexOf('data-group-name="Unknown Window Group"'),
  );
  assert.match(missingIdSlice, /字段不完整/);

  const unknownWindowSlice = html.slice(
    html.indexOf('data-group-name="Unknown Window Group"'),
    html.indexOf('data-group-name="Enabled Nameless Group"'),
  );
  assert.match(unknownWindowSlice, /字段不完整/);
  // Fallback label should use bucket.id instead of literal 'unknown'.
  assert.match(unknownWindowSlice, /future-custom-id/);

  const enabledNamelessSlice = html.slice(html.indexOf('data-group-name="Enabled Nameless Group"'));
  assert.match(enabledNamelessSlice, /字段不完整/);
  assert.match(enabledNamelessSlice, /剩余 50\.0000%/);
});

test('renderPluginView handles nameless disabled buckets and direct malformed QuotaBucket inputs consistently', () => {
  // Disabled bucket missing name, description, and remainingFraction must not show missing-fraction hint.
  const disabledHtml = renderPluginView(
    baseState({
      quota: {
        updatedAt: '2026-12-24T18:00:00.000Z',
        partitioning: 'model-family',
        groups: [
          {
            name: 'Claude and GPT models',
            missingFields: [],
            buckets: [
              {
                id: '3p-5h',
                name: null,
                window: '5h',
                disabled: true,
                remainingFraction: null,
                resetTime: null,
                missingFields: [],
              },
            ],
          },
        ],
      },
    }),
    baseContext({ locale: 'zh-CN' }),
    NOW,
  );
  assert.match(disabledHtml, /暂不适用/);
  assert.doesNotMatch(disabledHtml, /响应缺少剩余额度字段|响应中的剩余额度数值无效|字段不完整/);

  // Direct QuotaBucket with malformed resetTime or invalidFields['reset_time'] keeps group badge & bucket consistent.
  const malformedCases = [
    { remainingFraction: 0.5, resetTime: 'not-a-date', missingFields: [] as string[] },
    { remainingFraction: 0.5, resetTime: '1970-01-01T00:00:00Z', missingFields: [] as string[] },
    { remainingFraction: 1, resetTime: 'not-a-date', missingFields: [] as string[] },
    { remainingFraction: 1, resetTime: null, missingFields: [] as string[], invalidFields: ['reset_time'] },
  ];
  for (const bucketOverrides of malformedCases) {
    const html = renderPluginView(
      baseState({
        quota: {
          updatedAt: '2026-12-24T18:00:00.000Z',
          partitioning: 'model-family',
          groups: [
            {
              name: 'Direct Group',
              missingFields: [],
              buckets: [
                {
                  id: 'direct-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  ...bucketOverrides,
                },
              ],
            },
          ],
        },
      }),
      baseContext({ locale: 'zh-CN' }),
      NOW,
    );
    assert.match(html, /重置时间缺失/);
    assert.match(html, /字段不完整/);
    assert.equal(html.includes('满额（未开始计时）'), false);
  }
});

test('renderPluginView renders 4-decimal percentages, boundary guards, exact bar widths, and invalid vs missing states across locales', () => {
  const normalized = normalizeQuotaPayload(
    {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              description: 'Models within this group: Gemini Neon',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.9469022154808044,
                  reset_time: '2026-12-14T12:15:25Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.0000004,
                  reset_time: '2026-12-08T16:42:00Z',
                },
              ],
            },
            {
              name: 'Dynamic Future Models',
              description: 'Future group',
              buckets: [
                {
                  id: 'future-near-full',
                  name: 'Near Full Window',
                  window: 'daily',
                  remaining_fraction: 0.9999998,
                  reset_time: '2026-12-09T12:00:00Z',
                },
                {
                  id: 'future-invalid',
                  name: 'Invalid Fraction Window',
                  window: 'custom',
                  remaining_fraction: -0.5,
                  reset_time: '2026-12-09T12:00:00Z',
                },
                {
                  id: 'future-missing',
                  name: 'Missing Fraction Window',
                  window: 'custom2',
                  reset_time: '2026-12-09T12:00:00Z',
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(normalized.ok, true);

  const zhHtml = renderPluginView(baseState({ quota: normalized.quota }), baseContext({ locale: 'zh-CN' }), NOW);
  assert.match(zhHtml, /剩余 94\.6902%/);
  assert.match(zhHtml, /width:94\.69022154808044%/);
  assert.match(zhHtml, /剩余 &lt;0\.0001%/);
  assert.match(zhHtml, /剩余 &gt;99\.9999%/);
  // Tiny positive remaining must NOT trigger the depleted badge on Gemini Models.
  const geminiSection = zhHtml.slice(
    zhHtml.indexOf('data-group-name="Gemini Models"'),
    zhHtml.indexOf('data-group-name="Dynamic Future Models"'),
  );
  assert.equal(/额度已耗尽/.test(geminiSection), false);
  // Invalid numeric value vs omitted field must be explicitly distinguished.
  const invalidSlice = zhHtml.slice(
    zhHtml.indexOf('data-bucket-id="future-invalid"'),
    zhHtml.indexOf('data-bucket-id="future-missing"'),
  );
  assert.match(invalidSlice, /data-fraction-state="invalid"/);
  assert.match(invalidSlice, /数值无效/);
  const missingSlice = zhHtml.slice(zhHtml.indexOf('data-bucket-id="future-missing"'));
  assert.match(missingSlice, /data-fraction-state="missing"/);
  assert.match(missingSlice, /数据缺失/);

  const enHtml = renderPluginView(baseState({ quota: normalized.quota }), baseContext({ locale: 'en-US' }), NOW);
  assert.match(enHtml, /94\.6902% left/);
  assert.match(enHtml, /&lt;0\.0001% left/);
  assert.match(enHtml, /&gt;99\.9999% left/);
  assert.match(enHtml, /Invalid value/);
  assert.match(enHtml, /Unavailable/);

  // Color thresholds must use raw remainingFraction (not rounded integer).
  const palette = {
    bg: '', card: '', cardSubtle: '', innerCard: '', border: '', borderSoft: '', text: '',
    muted: '#muted', primary: '', primarySoft: '', primaryBorder: '',
    emerald: '#emerald', emeraldTrack: '', amber: '#amber', amberSoft: '', amberBorder: '', amberTrack: '',
    rose: '#rose', roseSoft: '', roseBorder: '', roseTrack: '',
    missingTrack: '#missing', missingStripe: '', barAccent: '', barHover: '', gridLine: '', hoverBg: '',
  };
  assert.equal(getBucketTone(0.15, palette).bar, '#rose');
  assert.equal(getBucketTone(0.150001, palette).bar, '#amber');
  assert.equal(getBucketTone(0.4, palette).bar, '#amber');
  assert.equal(getBucketTone(0.400001, palette).bar, '#emerald');
  assert.equal(getBucketTone(0.0000001, palette).bar, '#rose');
  assert.equal(getBucketTone(-0.1, palette).missing, true);
  assert.equal(getBucketTone(1.1, palette).missing, true);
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
  assert.equal(/剩余 0(?:\.0000)?%/.test(notLoggedInHtml), false);

  const timeoutHtml = renderPluginView(
    baseState({
      quotaError: { code: 'TIMEOUT', message: 'Quota query timed out.' },
    }),
    baseContext({ theme: 'light', locale: 'en-US' }),
    NOW,
  );
  assert.match(timeoutHtml, /data-error-code="TIMEOUT"/);
  assert.match(timeoutHtml, /Quota query timed out/);
  assert.equal(/0(?:\.0000)?% left/.test(timeoutHtml), false);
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
  assert.match(html, /剩余 100\.0000%/);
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
    assert.match(html, /剩余 0\.0000%/);
    assert.match(html, /6 天 0 小时后重置/);
    assert.equal(html.includes('暂不适用'), bucket.disabled);
    assert.equal(html.includes('4 小时 42 分钟后重置'), 'reset_time' in bucket);
    assert.doesNotMatch(html, /字段不完整|重置时间缺失|剩余 100(?:\.0000)?%/);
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
