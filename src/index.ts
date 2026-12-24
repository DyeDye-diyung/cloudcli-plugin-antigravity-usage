/**
 * Antigravity Usage CloudCLI tab plugin frontend.
 *
 * IMPORTANT: CloudCLI loads module plugins via `URL.createObjectURL(new Blob(...))`,
 * so this file MUST NOT emit runtime relative ES module imports — only `import type`.
 *
 * Portions of the tab plugin structure and daily token activity chart are adapted from
 * cloudcli-plugin-codex-usage (MIT License, Copyright (c) 2026 Dongwook Chan).
 */

import type {
  ActivityData,
  ActivityResponse,
  AntigravityQuotaData,
  DailyTokenActivity,
  PluginAPI,
  PluginContext,
  QuotaBucket,
  QuotaErrorCode,
  QuotaGroup,
  QuotaResponse,
  ResetCredit,
} from './types.js';

type ThemePalette = {
  bg: string;
  card: string;
  cardSubtle: string;
  innerCard: string;
  border: string;
  borderSoft: string;
  text: string;
  muted: string;
  primary: string;
  primarySoft: string;
  primaryBorder: string;
  emerald: string;
  emeraldTrack: string;
  amber: string;
  amberSoft: string;
  amberBorder: string;
  amberTrack: string;
  rose: string;
  roseSoft: string;
  roseBorder: string;
  roseTrack: string;
  missingTrack: string;
  missingStripe: string;
  barAccent: string;
  barHover: string;
  gridLine: string;
  hoverBg: string;
};

type LocaleCopy = {
  isZh: boolean;
  title: string;
  subtitle: string;
  refresh: string;
  refreshing: string;
  refreshTitle: string;
  retry: string;
  updatedAt: (time: string) => string;
  neverUpdated: string;
  cachedBadge: string;
  quotaSectionTitle: string;
  fetchingQuota: string;
  syncingWithAgy: string;
  refreshFailedBanner: (reason: string) => string;
  noBucketsInGroup: string;
  groupWindowsCount: (count: number) => string;
  groupDepletedBadge: string;
  groupPartialMissingBadge: string;
  collapse: string;
  expand: string;
  fiveHourWindow: string;
  weeklyWindow: string;
  weeklyWindowAllModels: string;
  weeklyWindowScoped: (scope: string) => string;
  cycleWindow: string;
  remainingPercent: (percentText: string) => string;
  dataMissing: string;
  invalidValue: string;
  missingFractionHint: string;
  invalidFractionHint: string;
  resetSoon: string;
  resetUnknown: string;
  fullUntimed: string;
  windowDisabled: string;
  resetDaysHours: (days: number, hours: number) => string;
  resetHoursMinutes: (hours: number, minutes: number) => string;
  resetMinutes: (minutes: number) => string;
  resetCardTitle: string;
  resetCardHintReadOnly: string;
  resetCardAvailable: (count: number) => string;
  resetCardUnavailable: string;
  resetCardExpires: (date: string) => string;
  activitySectionTitle: string;
  activityLoading: string;
  activityEmpty: string;
  activityRangeTokens: (days: number) => string;
  activityLifetimeTokens: string;
  activityPeakDay: string;
  activityStreak: string;
  activityDailyTitle: (days: number) => string;
  activitySessionsTurns: (sessions: number, turns: number) => string;
  activityBreakdownShort: (input: string, cache: string, output: string) => string;
  activityActiveDays: (days: number) => string;
  activityDayUnits: (days: number) => string;
  activityHoverHint: string;
  activityInspector: (
    date: string,
    total: string,
    input: string,
    cache: string,
    output: string,
    sessions: number,
  ) => string;
  rangeLabel: (days: number) => string;
  footnote: string;
  errorTitle: (code: QuotaErrorCode | string) => string;
  errorHint: (code: QuotaErrorCode | string) => string;
};

export type PluginViewState = {
  quota: AntigravityQuotaData | null;
  quotaCached: boolean;
  quotaError: { code: QuotaErrorCode | string; message: string } | null;
  quotaLoading: boolean;
  quotaRefreshing: boolean;
  lastCheckedAt: string | null;
  activity: ActivityData | null;
  activityError: string | null;
  activityLoading: boolean;
  activityDays: 7 | 14 | 30;
  selectedDate: string | null;
  collapsedGroups: Set<string>;
};

const SANS = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif";
const MONO = "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace";

const AUTO_REFRESH_INTERVAL_MS = 120_000;
const COUNTDOWN_TICK_MS = 30_000;

const ICON_GAUGE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 14l4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>';

const ICON_CLOCK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

const ICON_CALENDAR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';

const ICON_REFRESH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>';

const ICON_CHEVRON_DOWN =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

const ICON_CHEVRON_RIGHT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

const ICON_ALERT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

const ICON_SPARK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/></svg>';

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character] as string));
}

export function getLocaleCopy(locale?: string): LocaleCopy {
  const isZh = !locale || locale.toLowerCase().startsWith('zh');
  if (isZh) {
    return {
      isZh: true,
      title: 'Antigravity Usage',
      subtitle: '账号模型组配额与近期本地会话 Token 统计',
      refresh: '刷新',
      refreshing: '刷新中…',
      refreshTitle: '手动刷新最新配额与本地会话统计',
      retry: '重试',
      updatedAt: (time) => `更新于 ${time}`,
      neverUpdated: '尚未更新',
      cachedBadge: '缓存',
      quotaSectionTitle: '账号配额与速率限额',
      fetchingQuota: '正在获取最新配额...',
      syncingWithAgy: '正在从 Antigravity CLI (agy) 同步 5 小时限额与周配额',
      refreshFailedBanner: (reason) => `刷新失败（${reason}），当前显示的是上次成功获取的配额数据`,
      noBucketsInGroup: '该模型组未返回可用的配额窗口字段',
      groupWindowsCount: (count) => `${count} 个配额窗口`,
      groupDepletedBadge: '额度已耗尽',
      groupPartialMissingBadge: '字段不完整',
      collapse: '收起',
      expand: '展开查看',
      fiveHourWindow: '5 小时滑动窗口限额',
      weeklyWindow: '周配额',
      weeklyWindowAllModels: '周配额（所有模型）',
      weeklyWindowScoped: (scope) => `周配额（${scope}）`,
      cycleWindow: '周期调用限额',
      remainingPercent: (percentText) => `剩余 ${percentText}`,
      dataMissing: '数据缺失',
      invalidValue: '数值无效',
      missingFractionHint: '响应缺少剩余额度字段',
      invalidFractionHint: '响应中的剩余额度数值无效',
      resetSoon: '即将重置',
      resetUnknown: '重置时间缺失',
      fullUntimed: '满额（未开始计时）',
      windowDisabled: '暂不适用',
      resetDaysHours: (days, hours) => `${days} 天 ${hours} 小时后重置`,
      resetHoursMinutes: (hours, minutes) => `${hours} 小时 ${minutes} 分钟后重置`,
      resetMinutes: (minutes) => `${minutes} 分钟后重置`,
      resetCardTitle: '用量重置卡（只读）',
      resetCardHintReadOnly: '仅展示账号剩余重置卡信息，本插件不会调用重置接口或消耗重置卡',
      resetCardAvailable: (count) => `${count} 张可用`,
      resetCardUnavailable: 'Antigravity CLI 未返回重置卡数量',
      resetCardExpires: (date) => `有效期至 ${date}`,
      activitySectionTitle: '近期会话 Token 统计',
      activityLoading: '正在读取本地 Antigravity 会话日志…',
      activityEmpty: '暂无本地 Antigravity 会话 Token 记录。发起对话后将自动汇总每日用量。',
      activityRangeTokens: (days) => `近 ${days} 天 Token`,
      activityLifetimeTokens: '本地累计 Token',
      activityPeakDay: '单日峰值',
      activityStreak: '连续活跃',
      activityDailyTitle: (days) => `每日 Token 用量（近 ${days} 天 · UTC）`,
      activitySessionsTurns: (sessions, turns) => `${sessions} 个会话 · ${turns} 次模型步`,
      activityBreakdownShort: (input, cache, output) => `入 ${input} · 缓 ${cache} · 出 ${output}`,
      activityActiveDays: (days) => `累计 ${days} 个活跃日`,
      activityDayUnits: (days) => `${days} 天`,
      activityHoverHint: '悬停或点击柱状条查看单日明细',
      activityInspector: (date, total, input, cache, output, sessions) =>
        `${date}：总计 ${total}（输入 ${input} · 缓存读取 ${cache} · 输出 ${output} · ${sessions} 个会话）`,
      rangeLabel: (days) => `${days} 天`,
      footnote:
        '配额通过官方 agy /usage 只读查询（带 2 分钟缓存与并发合并），不发起推理也不消耗重置卡；Token 图表仅统计本地 Antigravity 会话日志中的数值字段，不读取或暴露任何凭据。',
      errorTitle: (code) => {
        switch (code) {
          case 'CLI_NOT_FOUND':
            return '未找到 Antigravity CLI (agy)';
          case 'NOT_LOGGED_IN':
            return 'Antigravity 账号未登录或会话已过期';
          case 'TIMEOUT':
            return '配额查询超时';
          case 'EMPTY_QUOTA':
            return '未返回可显示的配额模型组';
          case 'INVALID_RESPONSE':
            return '配额响应格式异常';
          default:
            return '配额读取失败';
        }
      },
      errorHint: (code) => {
        switch (code) {
          case 'CLI_NOT_FOUND':
            return '请确认宿主已安装 agy CLI 并位于 PATH 或 ~/.local/bin/agy。';
          case 'NOT_LOGGED_IN':
            return '请先在宿主机终端运行 agy 完成登录，随后点击“刷新”。';
          case 'TIMEOUT':
            return 'agy /usage 响应超过 30 秒超时阈值，请稍后重试。';
          case 'EMPTY_QUOTA':
            return '上游响应不包含模型组或额度字段，无法展示百分比（未按 0% 处理）。';
          case 'INVALID_RESPONSE':
            return '上游输出无法解析为有效 JSON，请检查 agy CLI 状态后重试。';
          default:
            return '请稍后点击“刷新”重试，或在宿主机检查 agy 状态。';
        }
      },
    };
  }

  return {
    isZh: false,
    title: 'Antigravity Usage',
    subtitle: 'Account model-group quotas and recent local session token activity',
    refresh: 'Refresh',
    refreshing: 'Refreshing…',
    refreshTitle: 'Refresh latest quota and local session token activity',
    retry: 'Retry',
    updatedAt: (time) => `Updated ${time}`,
    neverUpdated: 'Not updated yet',
    cachedBadge: 'Cached',
    quotaSectionTitle: 'Account Quota & Rate Limits',
    fetchingQuota: 'Fetching latest quota...',
    syncingWithAgy: 'Syncing 5-hour and weekly limits from Antigravity CLI (agy)',
    refreshFailedBanner: (reason) =>
      `Refresh failed (${reason}). Showing the last successful quota snapshot.`,
    noBucketsInGroup: 'No quota windows were returned for this model group.',
    groupWindowsCount: (count) => `${count} window${count === 1 ? '' : 's'}`,
    groupDepletedBadge: 'Depleted',
    groupPartialMissingBadge: 'Partial data',
    collapse: 'Collapse',
    expand: 'Expand',
    fiveHourWindow: '5-Hour Rolling Window',
    weeklyWindow: 'Weekly Quota',
    weeklyWindowAllModels: 'Weekly Quota (All Models)',
    weeklyWindowScoped: (scope) => `Weekly Quota (${scope})`,
    cycleWindow: 'Cycle Call Quota',
    remainingPercent: (percentText) => `${percentText} left`,
    dataMissing: 'Unavailable',
    invalidValue: 'Invalid value',
    missingFractionHint: 'Remaining quota field missing in response',
    invalidFractionHint: 'Invalid remaining quota value in response',
    resetSoon: 'Resetting soon',
    resetUnknown: 'Reset time missing',
    fullUntimed: 'Full (timer not started)',
    windowDisabled: 'Currently inactive',
    resetDaysHours: (days, hours) => `Resets in ${days}d ${hours}h`,
    resetHoursMinutes: (hours, minutes) => `Resets in ${hours}h ${minutes}m`,
    resetMinutes: (minutes) => `Resets in ${minutes}m`,
    resetCardTitle: 'Banked Reset Credits (Read-Only)',
    resetCardHintReadOnly: 'Displayed read-only. This plugin never spends or triggers quota resets.',
    resetCardAvailable: (count) => `${count} available`,
    resetCardUnavailable: 'Antigravity CLI did not report a reset credit count',
    resetCardExpires: (date) => `Expires ${date}`,
    activitySectionTitle: 'Recent Session Token Activity',
    activityLoading: 'Reading local Antigravity session transcripts…',
    activityEmpty: 'No local Antigravity session token records found yet.',
    activityRangeTokens: (days) => `${days}-Day Tokens`,
    activityLifetimeTokens: 'Local Lifetime Tokens',
    activityPeakDay: 'Peak Day',
    activityStreak: 'Current Streak',
    activityDailyTitle: (days) => `Daily Tokens (${days} Days · UTC)`,
    activitySessionsTurns: (sessions, turns) =>
      `${sessions} session${sessions === 1 ? '' : 's'} · ${turns} step${turns === 1 ? '' : 's'}`,
    activityBreakdownShort: (input, cache, output) => `in ${input} · cache ${cache} · out ${output}`,
    activityActiveDays: (days) => `${days} active day${days === 1 ? '' : 's'}`,
    activityDayUnits: (days) => `${days}d`,
    activityHoverHint: 'Hover or click a bar to inspect daily breakdown',
    activityInspector: (date, total, input, cache, output, sessions) =>
      `${date}: ${total} total (in ${input} · cache ${cache} · out ${output} · ${sessions} session${sessions === 1 ? '' : 's'})`,
    rangeLabel: (days) => `${days}D`,
    footnote:
      'Quotas are read via the official read-only `agy /usage` command (2-minute cache with concurrent coalescing); token charts aggregate numeric counters from local Antigravity transcripts without touching credentials.',
    errorTitle: (code) => {
      switch (code) {
        case 'CLI_NOT_FOUND':
          return 'Antigravity CLI (agy) not found';
        case 'NOT_LOGGED_IN':
          return 'Antigravity account not signed in';
        case 'TIMEOUT':
          return 'Quota query timed out';
        case 'EMPTY_QUOTA':
          return 'No quota model groups returned';
        case 'INVALID_RESPONSE':
          return 'Invalid quota response';
        default:
          return 'Unable to load Antigravity quota';
      }
    },
    errorHint: (code) => {
      switch (code) {
        case 'CLI_NOT_FOUND':
          return 'Ensure `agy` is installed on the host and available in PATH or ~/.local/bin/agy.';
        case 'NOT_LOGGED_IN':
          return 'Sign in by running `agy` in the host terminal, then click Refresh.';
        case 'TIMEOUT':
          return '`agy /usage` exceeded the 30-second timeout. Please try refreshing again.';
        case 'EMPTY_QUOTA':
          return 'The upstream response contained no quota groups (not shown as 0%).';
        case 'INVALID_RESPONSE':
          return 'The CLI output could not be parsed as JSON.';
        default:
          return 'Click Refresh to try again or inspect host `agy` status.';
      }
    },
  };
}

function getPalette(dark: boolean): ThemePalette {
  if (dark) {
    return {
      bg: 'hsl(var(--background, 0 0% 8%))',
      card: 'hsl(var(--card, 0 0% 11%))',
      cardSubtle: 'rgba(255, 255, 255, 0.025)',
      innerCard: 'rgba(20, 20, 20, 0.85)',
      border: 'hsl(var(--border, 0 0% 18%))',
      borderSoft: 'rgba(255, 255, 255, 0.09)',
      text: 'hsl(var(--foreground, 40 8% 93%))',
      muted: 'hsl(var(--muted-foreground, 0 0% 62%))',
      primary: '#60a5fa',
      primarySoft: 'rgba(59, 130, 246, 0.14)',
      primaryBorder: 'rgba(59, 130, 246, 0.30)',
      emerald: '#34d399',
      emeraldTrack: 'rgba(16, 185, 129, 0.16)',
      amber: '#fbbf24',
      amberSoft: 'rgba(245, 158, 11, 0.12)',
      amberBorder: 'rgba(245, 158, 11, 0.28)',
      amberTrack: 'rgba(245, 158, 11, 0.16)',
      rose: '#fb7185',
      roseSoft: 'rgba(244, 63, 94, 0.12)',
      roseBorder: 'rgba(244, 63, 94, 0.30)',
      roseTrack: 'rgba(244, 63, 94, 0.16)',
      missingTrack: 'rgba(148, 163, 184, 0.14)',
      missingStripe: 'rgba(148, 163, 184, 0.28)',
      barAccent: '#34d399',
      barHover: '#60a5fa',
      gridLine: 'rgba(255, 255, 255, 0.06)',
      hoverBg: 'rgba(255, 255, 255, 0.04)',
    };
  }

  return {
    bg: 'hsl(var(--background, 44 22% 96%))',
    card: 'hsl(var(--card, 0 0% 100%))',
    cardSubtle: 'rgba(15, 23, 42, 0.025)',
    innerCard: 'rgba(255, 255, 255, 0.92)',
    border: 'hsl(var(--border, 44 14% 87%))',
    borderSoft: 'rgba(15, 23, 42, 0.09)',
    text: 'hsl(var(--foreground, 36 25% 4%))',
    muted: 'hsl(var(--muted-foreground, 40 5% 44%))',
    primary: '#2563eb',
    primarySoft: 'rgba(37, 99, 235, 0.10)',
    primaryBorder: 'rgba(37, 99, 235, 0.22)',
    emerald: '#059669',
    emeraldTrack: 'rgba(16, 185, 129, 0.16)',
    amber: '#d97706',
    amberSoft: 'rgba(245, 158, 11, 0.10)',
    amberBorder: 'rgba(245, 158, 11, 0.26)',
    amberTrack: 'rgba(245, 158, 11, 0.16)',
    rose: '#e11d48',
    roseSoft: 'rgba(244, 63, 94, 0.09)',
    roseBorder: 'rgba(244, 63, 94, 0.25)',
    roseTrack: 'rgba(244, 63, 94, 0.15)',
    missingTrack: 'rgba(100, 116, 139, 0.12)',
    missingStripe: 'rgba(100, 116, 139, 0.24)',
    barAccent: '#059669',
    barHover: '#2563eb',
    gridLine: 'rgba(15, 23, 42, 0.07)',
    hoverBg: 'rgba(15, 23, 42, 0.035)',
  };
}

function normalizeDisplayFraction(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    return null;
  }
  return value === 0 ? 0 : value;
}

/**
 * Rounds a fraction strictly in (0, 1) to millionths (1e-6, i.e., 0.0001%) using
 * exact decimal half-up rounding on ECMAScript's shortest decimal representation,
 * avoiding IEEE-754 binary rounding drift at half-way midpoints such as 0.00005%
 * or 99.99995%.
 */
function roundFractionHalfUpToMicros(fraction: number): number {
  const [mantissa, expPart] = fraction.toExponential().split('e');
  const exp = Number(expPart);
  const digits = mantissa.replace('.', '');
  const intLen = 1 + exp + 6;
  if (intLen < 0) return 0;
  if (intLen === 0) {
    return digits[0] >= '5' ? 1 : 0;
  }
  const padded = digits.padEnd(intLen + 1, '0');
  let intVal = Number(padded.slice(0, intLen));
  if (padded[intLen] >= '5') {
    intVal += 1;
  }
  return intVal;
}

/**
 * Formats a raw `remainingFraction` in [0, 1] into a 4-decimal percentage string
 * (`0.0000%` – `100.0000%`), preserving boundary semantics:
 * - exact `0` -> `0.0000%`
 * - exact `1` -> `100.0000%`
 * - `0 < fraction < 0.00005%` -> `<0.0001%`
 * - `fraction < 1` rounding to `100.0000%` -> `>99.9999%`
 * - missing / invalid / out-of-range -> `null`
 */
export function formatRemainingPercent(fraction: number | null | undefined): string | null {
  const valid = normalizeDisplayFraction(fraction);
  if (valid === null) return null;
  if (valid === 0) return '0.0000%';
  if (valid === 1) return '100.0000%';

  const micros = roundFractionHalfUpToMicros(valid);
  if (micros <= 0) return '<0.0001%';
  if (micros >= 1_000_000) return '>99.9999%';

  const whole = Math.floor(micros / 10_000);
  const frac = String(micros % 10_000).padStart(4, '0');
  return `${whole}.${frac}%`;
}

/**
 * Converts a validated raw `remainingFraction` in [0, 1] into a CSS percentage
 * width using exact base-10 scaling (`fraction * 100`) without fixed-decimal
 * rounding or scientific notation:
 * - exact `0` (or invalid / out-of-range inputs) -> `0%`
 * - exact `1` -> `100%`
 * - any `0 < fraction < 1` -> strictly between `0%` and `100%`, preserving the true ratio
 */
export function formatProgressBarWidth(fraction: number): string {
  const valid = normalizeDisplayFraction(fraction);
  if (valid === null || valid === 0) return '0%';
  if (valid === 1) return '100%';
  const [mantissa, expPart] = valid.toExponential().split('e');
  const digits = mantissa.replace('.', '');
  const pctExp = Number(expPart) + 2;
  if (pctExp < 0) {
    return `0.${'0'.repeat(-pctExp - 1)}${digits}%`;
  }
  const intLen = pctExp + 1;
  if (intLen >= digits.length) {
    return `${digits}${'0'.repeat(intLen - digits.length)}%`;
  }
  return `${digits.slice(0, intLen)}.${digits.slice(intLen)}%`;
}

export function formatTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  if (value < 1_000) return String(Math.round(value));
  if (value < 1_000_000) return `${(value / 1_000).toFixed(1)}K`;
  if (value < 1_000_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  return `${(value / 1_000_000_000).toFixed(2)}B`;
}

export function formatTimeClock(isoTimestamp: string | null, isZh: boolean): string {
  if (!isoTimestamp) return '';
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return '';
  try {
    return new Date(ms).toLocaleTimeString(isZh ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date(ms).toISOString().slice(11, 19);
  }
}

export function formatResetCountdown(
  resetTime: string | null,
  copy: LocaleCopy,
  nowMs: number = Date.now(),
  options?: { remainingFraction?: number | null; isResetTimeMissing?: boolean },
): { label: string; isMissing: boolean; isUntimed: boolean; title: string } {
  const allowUntimedFull = options?.remainingFraction === 1 && !options?.isResetTimeMissing;
  if (!resetTime) {
    if (allowUntimedFull) {
      return { label: copy.fullUntimed, isMissing: false, isUntimed: true, title: '' };
    }
    return { label: copy.resetUnknown, isMissing: true, isUntimed: false, title: '' };
  }
  const targetMs = Date.parse(resetTime);
  if (!Number.isFinite(targetMs)) {
    return { label: copy.resetUnknown, isMissing: true, isUntimed: false, title: '' };
  }
  if (targetMs <= 0) {
    if (allowUntimedFull) {
      return { label: copy.fullUntimed, isMissing: false, isUntimed: true, title: '' };
    }
    return { label: copy.resetUnknown, isMissing: true, isUntimed: false, title: '' };
  }
  const remainingMs = targetMs - nowMs;
  if (remainingMs <= 0) {
    return { label: copy.resetSoon, isMissing: false, isUntimed: false, title: new Date(targetMs).toLocaleString() };
  }
  const totalMinutes = Math.floor(remainingMs / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  const title = new Date(targetMs).toLocaleString();
  if (days > 0) {
    return { label: copy.resetDaysHours(days, hours), isMissing: false, isUntimed: false, title };
  }
  if (hours > 0) {
    return { label: copy.resetHoursMinutes(hours, minutes), isMissing: false, isUntimed: false, title };
  }
  return { label: copy.resetMinutes(Math.max(1, minutes)), isMissing: false, isUntimed: false, title };
}

export function getBucketTone(
  fraction: number | null,
  palette: ThemePalette,
): { bar: string; text: string; track: string; missing: boolean } {
  const validFraction = normalizeDisplayFraction(fraction);
  if (validFraction === null) {
    return {
      bar: 'transparent',
      text: palette.muted,
      track: palette.missingTrack,
      missing: true,
    };
  }
  if (validFraction <= 0.15) {
    return {
      bar: palette.rose,
      text: palette.rose,
      track: palette.roseTrack,
      missing: false,
    };
  }
  if (validFraction <= 0.4) {
    return {
      bar: palette.amber,
      text: palette.amber,
      track: palette.amberTrack,
      missing: false,
    };
  }
  return {
    bar: palette.emerald,
    text: palette.emerald,
    track: palette.emeraldTrack,
    missing: false,
  };
}

function isFiveHourBucket(bucket: QuotaBucket): boolean {
  return bucket.window?.trim().toLowerCase() === '5h' || bucket.id.toLowerCase().includes('5h');
}

function isWeeklyBucket(bucket: QuotaBucket): boolean {
  return bucket.window?.trim().toLowerCase() === 'weekly' || bucket.id.toLowerCase().includes('weekly');
}

function isCycleBucket(bucket: QuotaBucket): boolean {
  return bucket.window?.trim().toLowerCase() === 'cycle' || bucket.id.toLowerCase().includes('calls');
}

export function resolveBucketLabel(
  bucket: QuotaBucket,
  copy: LocaleCopy,
  hasScopedWeekly: boolean,
): string {
  if (isFiveHourBucket(bucket)) return copy.fiveHourWindow;
  if (isWeeklyBucket(bucket)) {
    if (bucket.modelScope) return copy.weeklyWindowScoped(bucket.modelScope);
    return hasScopedWeekly ? copy.weeklyWindowAllModels : copy.weeklyWindow;
  }
  if (isCycleBucket(bucket)) return copy.cycleWindow;
  const trimmedName = bucket.name?.trim();
  if (trimmedName) return trimmedName;
  if (isDerivableWindow(bucket.window)) return bucket.window!.trim();
  return bucket.id;
}

function sortBuckets(buckets: QuotaBucket[]): QuotaBucket[] {
  return [...buckets].sort((left, right) => {
    const leftPriority = isFiveHourBucket(left) ? 0 : isWeeklyBucket(left) ? 1 : 2;
    const rightPriority = isFiveHourBucket(right) ? 0 : isWeeklyBucket(right) ? 1 : 2;
    return leftPriority - rightPriority;
  });
}

function isDerivableWindow(windowValue: string | null): boolean {
  return (
    typeof windowValue === 'string' &&
    windowValue.trim().length > 0 &&
    windowValue.trim().toLowerCase() !== 'unknown'
  );
}

function isResetTimeFlaggedMissing(bucket: QuotaBucket): boolean {
  return (
    bucket.missingFields.includes('reset_time') ||
    Boolean(bucket.invalidFields?.includes('reset_time'))
  );
}

function bucketHasUnresolvedIssue(bucket: QuotaBucket, copy: LocaleCopy, nowMs: number): boolean {
  const ignoredFields = bucket.disabled
    ? new Set<string>(
        isDerivableWindow(bucket.window)
          ? ['name', 'description', 'remaining_fraction', 'reset_time']
          : ['description', 'remaining_fraction', 'reset_time'],
      )
    : null;

  const relevantMissing = ignoredFields
    ? bucket.missingFields.filter((field) => !ignoredFields.has(field))
    : bucket.missingFields;
  const relevantInvalid = ignoredFields
    ? (bucket.invalidFields ?? []).filter((field) => !ignoredFields.has(field))
    : (bucket.invalidFields ?? []);

  if (relevantMissing.length > 0 || relevantInvalid.length > 0) {
    return true;
  }

  const hasId = Boolean(bucket.id?.trim());
  const hasWindow = Boolean(bucket.window?.trim());
  const hasName = Boolean(bucket.name?.trim());
  if (!hasId || !hasWindow) {
    return true;
  }

  if (bucket.disabled) {
    return !hasName && !isDerivableWindow(bucket.window);
  }

  if (!hasName) {
    return true;
  }

  const validFraction = normalizeDisplayFraction(bucket.remainingFraction);
  if (validFraction === null) return true;
  return formatResetCountdown(bucket.resetTime, copy, nowMs, {
    remainingFraction: validFraction,
    isResetTimeMissing: isResetTimeFlaggedMissing(bucket),
  }).isMissing;
}

function renderBucketCard(
  bucket: QuotaBucket,
  palette: ThemePalette,
  copy: LocaleCopy,
  hasScopedWeekly: boolean,
  nowMs: number,
): string {
  const validFraction = normalizeDisplayFraction(bucket.remainingFraction);
  const isInvalidFraction =
    validFraction === null &&
    (Boolean(bucket.invalidFields?.includes('remaining_fraction')) ||
      (bucket.remainingFraction !== null && bucket.remainingFraction !== undefined));
  const formattedPercent = formatRemainingPercent(validFraction);
  const tone = getBucketTone(validFraction, palette);
  const icon = isFiveHourBucket(bucket)
    ? ICON_CLOCK
    : isWeeklyBucket(bucket)
      ? ICON_CALENDAR
      : ICON_GAUGE;
  const label = resolveBucketLabel(bucket, copy, hasScopedWeekly);
  const countdown = formatResetCountdown(bucket.resetTime, copy, nowMs, {
    remainingFraction: validFraction,
    isResetTimeMissing: isResetTimeFlaggedMissing(bucket),
  });
  const missingStatusLabel = isInvalidFraction ? copy.invalidValue : copy.dataMissing;
  const description =
    bucket.description ??
    bucket.name ??
    (!bucket.disabled && validFraction === null
      ? (isInvalidFraction ? copy.invalidFractionHint : copy.missingFractionHint)
      : '');

  const rightMetric =
    bucket.disabled
      ? `<span class="ag-pill ag-pill-neutral">${escapeHtml(copy.windowDisabled)}</span>`
      : formattedPercent !== null
      ? `<span class="ag-percent" style="color:${tone.text}">${escapeHtml(copy.remainingPercent(formattedPercent))}</span>`
      : `<span class="ag-missing-pill" data-fraction-state="${isInvalidFraction ? 'invalid' : 'missing'}">${escapeHtml(missingStatusLabel)}</span>`;

  const progressBar =
    bucket.disabled
      ? ''
      : validFraction !== null
      ? `<div class="ag-track" style="background:${tone.track}"><div class="ag-fill" style="width:${formatProgressBarWidth(validFraction)};background:${tone.bar}"></div></div>`
      : `<div class="ag-track ag-track-missing" aria-label="${escapeHtml(missingStatusLabel)}"></div>`;

  const resetClass = countdown.isMissing
    ? 'ag-reset ag-reset-missing'
    : countdown.isUntimed
      ? 'ag-reset ag-reset-untimed'
      : 'ag-reset';
  const resetTitleAttr = countdown.title ? ` title="${escapeHtml(countdown.title)}"` : '';
  const resetLabel = bucket.disabled && (countdown.isMissing || countdown.isUntimed)
    ? ''
    : `<span class="${resetClass}"${resetTitleAttr}>${escapeHtml(countdown.label)}</span>`;

  const descHtml = description
    ? `<span class="ag-bucket-desc" title="${escapeHtml(description)}">${escapeHtml(description)}</span>`
    : '';
  const bottomHtml =
    descHtml || resetLabel
      ? `<div class="ag-bucket-bottom">${descHtml}${resetLabel}</div>`
      : '';

  return `
    <div class="ag-bucket" data-bucket-id="${escapeHtml(bucket.id)}">
      <div class="ag-bucket-top">
        <div class="ag-bucket-title-wrap">
          <span class="ag-bucket-icon">${icon}</span>
          <span class="ag-bucket-title" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
        </div>
        ${rightMetric}
      </div>
      ${progressBar}
      ${bottomHtml}
    </div>`;
}

function renderGroupCard(
  group: QuotaGroup,
  collapsed: boolean,
  palette: ThemePalette,
  copy: LocaleCopy,
  nowMs: number,
): string {
  const sortedBuckets = sortBuckets(group.buckets);
  const hasScopedWeekly = sortedBuckets.some((bucket) => isWeeklyBucket(bucket) && Boolean(bucket.modelScope));
  const hasMissing =
    group.missingFields.length > 0 ||
    sortedBuckets.some((bucket) => bucketHasUnresolvedIssue(bucket, copy, nowMs));
  const hasDepleted = sortedBuckets.some(
    (bucket) => !bucket.disabled && normalizeDisplayFraction(bucket.remainingFraction) === 0,
  );

  let badgeHtml = `<span class="ag-pill ag-pill-neutral">${escapeHtml(copy.groupWindowsCount(sortedBuckets.length))}</span>`;
  if (hasMissing) {
    badgeHtml = `<span class="ag-pill ag-pill-warn">${escapeHtml(copy.groupPartialMissingBadge)}</span>`;
  } else if (hasDepleted) {
    badgeHtml = `<span class="ag-pill ag-pill-rose">${escapeHtml(copy.groupDepletedBadge)}</span>`;
  }

  const bodyHtml = collapsed
    ? ''
    : `<div class="ag-group-body">${
        sortedBuckets.length > 0
          ? sortedBuckets
              .map((bucket) => renderBucketCard(bucket, palette, copy, hasScopedWeekly, nowMs))
              .join('')
          : `<div class="ag-group-empty">${escapeHtml(copy.noBucketsInGroup)}</div>`
      }</div>`;

  return `
    <section class="ag-group" data-group-name="${escapeHtml(group.name)}">
      <button type="button" class="ag-group-header" data-toggle-group="${escapeHtml(group.name)}" aria-expanded="${collapsed ? 'false' : 'true'}">
        <div class="ag-group-left">
          <span class="ag-group-icon">${ICON_GAUGE}</span>
          <div class="ag-group-meta">
            <div class="ag-group-title-row">
              <span class="ag-group-name">${escapeHtml(group.name)}</span>
              ${badgeHtml}
            </div>
            ${group.description ? `<p class="ag-group-desc">${escapeHtml(group.description)}</p>` : ''}
          </div>
        </div>
        <div class="ag-group-toggle">
          <span>${escapeHtml(collapsed ? copy.expand : copy.collapse)}</span>
          <span class="ag-chevron">${collapsed ? ICON_CHEVRON_RIGHT : ICON_CHEVRON_DOWN}</span>
        </div>
      </button>
      ${bodyHtml}
    </section>`;
}

function renderResetCredits(credits: ResetCredit[] | undefined, copy: LocaleCopy, nowMs: number): string {
  const grouped = new Map<string, { count: number; expiresAt?: number; expiryLabel?: string }>();
  for (const credit of credits ?? []) {
    if (!credit.available) continue;
    const expiry = credit.expireTime ? new Date(credit.expireTime) : undefined;
    // The printed CLI table can supply an expiry date without a time of day.
    const expiresAt = expiry ? expiry.getTime() + (credit.expiryDateOnly ? 86_400_000 : 0) : undefined;
    if (expiresAt !== undefined && expiresAt <= nowMs) continue;
    const existing = grouped.get(credit.resetType) ?? { count: 0 };
    existing.count += credit.remaining ?? 1;
    if (expiry && expiresAt !== undefined && (existing.expiresAt === undefined || expiresAt < existing.expiresAt)) {
      existing.expiresAt = expiresAt;
      existing.expiryLabel = expiry.toLocaleDateString(undefined, credit.expiryDateOnly ? { timeZone: 'UTC' } : undefined);
    }
    grouped.set(credit.resetType, existing);
  }

  const rows = [...grouped.entries()]
    .map(([scope, info]) => {
      const expireStr = info.expiryLabel
        ? ` · ${copy.resetCardExpires(info.expiryLabel)}`
        : '';
      return `
        <div class="ag-credit-row">
          <span class="ag-credit-scope">${escapeHtml(scope)}</span>
          <span class="ag-credit-meta">${escapeHtml(copy.resetCardAvailable(info.count))}${escapeHtml(expireStr)}</span>
        </div>`;
    })
    .join('');

  return `
    <section class="ag-credits-card">
      <div class="ag-credits-head">
        <span class="ag-credits-icon">${ICON_SPARK}</span>
        <div>
          <div class="ag-credits-title">${escapeHtml(copy.resetCardTitle)}</div>
          <div class="ag-credits-sub">${escapeHtml(copy.resetCardHintReadOnly)}</div>
        </div>
      </div>
      <div class="ag-credits-list">${rows || `<div class="ag-credit-meta">${escapeHtml(
        credits === undefined ? copy.resetCardUnavailable : copy.resetCardAvailable(0),
      )}</div>`}</div>
    </section>`;
}

export function renderQuotaSection(
  state: PluginViewState,
  palette: ThemePalette,
  copy: LocaleCopy,
  nowMs: number = Date.now(),
): string {
  if (state.quotaLoading && !state.quota) {
    return `
      <div class="ag-section-head">
        <h2 class="ag-eyebrow">${escapeHtml(copy.quotaSectionTitle)}</h2>
      </div>
      <div class="ag-loading-card">
        <span class="ag-spinner" aria-hidden="true"></span>
        <div>
          <div class="ag-loading-title">${escapeHtml(copy.fetchingQuota)}</div>
          <div class="ag-loading-sub">${escapeHtml(copy.syncingWithAgy)}</div>
        </div>
      </div>`;
  }

  if (!state.quota && state.quotaError) {
    return `
      <div class="ag-section-head">
        <h2 class="ag-eyebrow">${escapeHtml(copy.quotaSectionTitle)}</h2>
      </div>
      <div class="ag-error-card" role="alert" data-error-code="${escapeHtml(state.quotaError.code)}">
        <div class="ag-error-head">
          <span class="ag-error-icon">${ICON_ALERT}</span>
          <div>
            <div class="ag-error-title">${escapeHtml(copy.errorTitle(state.quotaError.code))}</div>
            <div class="ag-error-hint">${escapeHtml(copy.errorHint(state.quotaError.code))}</div>
          </div>
        </div>
        <div class="ag-error-detail">${escapeHtml(state.quotaError.message)}</div>
        <div class="ag-error-actions">
          <button type="button" class="ag-btn" data-action="refresh">${escapeHtml(copy.retry)}</button>
        </div>
      </div>`;
  }

  if (!state.quota || state.quota.groups.length === 0) {
    return `
      <div class="ag-section-head">
        <h2 class="ag-eyebrow">${escapeHtml(copy.quotaSectionTitle)}</h2>
      </div>
      <div class="ag-empty-card">
        <div class="ag-empty-title">${escapeHtml(copy.errorTitle('EMPTY_QUOTA'))}</div>
        <div class="ag-empty-sub">${escapeHtml(copy.errorHint('EMPTY_QUOTA'))}</div>
      </div>`;
  }

  const staleBanner = state.quotaError
    ? `<div class="ag-stale-banner" role="status">${escapeHtml(copy.refreshFailedBanner(state.quotaError.message))}</div>`
    : '';

  const groupsHtml = state.quota.groups
    .map((group) => renderGroupCard(group, state.collapsedGroups.has(group.name), palette, copy, nowMs))
    .join('');

  const creditsHtml = renderResetCredits(state.quota.resetCredits?.credits, copy, nowMs);

  return `
    <div class="ag-section-head">
      <h2 class="ag-eyebrow">${escapeHtml(copy.quotaSectionTitle)}</h2>
    </div>
    ${staleBanner}
    <div class="ag-groups">${groupsHtml}</div>
    ${creditsHtml}`;
}

function findInspectedDay(activity: ActivityData, selectedDate: string | null): DailyTokenActivity | null {
  if (selectedDate) {
    const match = activity.daily.find((day) => day.date === selectedDate);
    if (match) return match;
  }
  for (let i = activity.daily.length - 1; i >= 0; i -= 1) {
    if (activity.daily[i].tokens > 0) return activity.daily[i];
  }
  return activity.daily.at(-1) ?? null;
}

export function renderActivitySection(
  state: PluginViewState,
  copy: LocaleCopy,
): string {
  const ranges: (7 | 14 | 30)[] = [7, 14, 30];
  const rangeButtons = ranges
    .map((days) => {
      const active = state.activityDays === days;
      return `<button type="button" class="ag-range-btn${active ? ' ag-range-btn-active' : ''}" data-activity-days="${days}">${escapeHtml(copy.rangeLabel(days))}</button>`;
    })
    .join('');

  const header = `
    <div class="ag-section-head ag-section-head-activity">
      <h2 class="ag-eyebrow">${escapeHtml(copy.activitySectionTitle)}</h2>
      <div class="ag-range-group" role="group" aria-label="Activity range">${rangeButtons}</div>
    </div>`;

  if (state.activityLoading && !state.activity) {
    return `${header}<div class="ag-empty-card"><div class="ag-empty-sub">${escapeHtml(copy.activityLoading)}</div></div>`;
  }

  if (state.activityError && !state.activity) {
    return `${header}<div class="ag-stale-banner" role="alert">${escapeHtml(state.activityError)}</div>`;
  }

  const data = state.activity;
  if (!data) {
    return `${header}<div class="ag-empty-card"><div class="ag-empty-sub">${escapeHtml(copy.activityEmpty)}</div></div>`;
  }

  const kpis = [
    {
      label: copy.activityRangeTokens(data.days),
      value: formatTokens(data.totalTokens),
      sub: copy.activitySessionsTurns(data.summary.recentSessionCount, data.summary.recentTurns),
    },
    {
      label: copy.activityLifetimeTokens,
      value: formatTokens(data.summary.lifetimeTokens),
      sub: copy.activityBreakdownShort(
        formatTokens(data.summary.lifetimeInputTokens),
        formatTokens(data.summary.lifetimeCacheReadTokens),
        formatTokens(data.summary.lifetimeOutputTokens),
      ),
    },
    {
      label: copy.activityPeakDay,
      value: formatTokens(data.summary.peakDailyTokens),
      sub: data.summary.peakDate ?? '—',
    },
    {
      label: copy.activityStreak,
      value: copy.activityDayUnits(data.summary.currentStreakDays),
      sub: copy.activityActiveDays(data.summary.activeDays),
    },
  ];

  const kpiHtml = `
    <div class="ag-kpi-grid">
      ${kpis
        .map(
          (kpi) => `
        <div class="ag-kpi-card">
          <div class="ag-kpi-label">${escapeHtml(kpi.label)}</div>
          <div class="ag-kpi-value">${escapeHtml(kpi.value)}</div>
          <div class="ag-kpi-sub" title="${escapeHtml(kpi.sub)}">${escapeHtml(kpi.sub)}</div>
        </div>`,
        )
        .join('')}
    </div>`;

  if (data.summary.sessionCount === 0 && data.totalTokens === 0) {
    return `${header}${kpiHtml}<div class="ag-chart-card"><div class="ag-empty-sub">${escapeHtml(copy.activityEmpty)}</div></div>`;
  }

  const maximum = Math.max(1, ...data.daily.map((day) => day.tokens));
  const inspected = findInspectedDay(data, state.selectedDate);
  const inspectorText = inspected
    ? copy.activityInspector(
        inspected.date,
        formatTokens(inspected.tokens),
        formatTokens(inspected.inputTokens),
        formatTokens(inspected.cacheReadTokens),
        formatTokens(inspected.outputTokens),
        inspected.sessions,
      )
    : copy.activityHoverHint;

  const barsHtml = data.daily
    .map((day, index) => {
      const heightPct = day.tokens > 0 ? Math.max(4, Math.round((day.tokens / maximum) * 100)) : 0;
      const opacity = (0.42 + (0.58 * index) / Math.max(data.daily.length - 1, 1)).toFixed(2);
      const isSelected = inspected?.date === day.date;
      const title = `${day.date}: ${formatTokens(day.tokens)} (in ${formatTokens(day.inputTokens)} / cache ${formatTokens(day.cacheReadTokens)} / out ${formatTokens(day.outputTokens)})`;
      return `
        <button
          type="button"
          class="ag-bar-slot${isSelected ? ' ag-bar-slot-active' : ''}"
          data-day-date="${escapeHtml(day.date)}"
          title="${escapeHtml(title)}"
          aria-label="${escapeHtml(title)}"
        >
          <span class="ag-bar" style="height:${heightPct}%;opacity:${isSelected ? '1' : opacity}"></span>
        </button>`;
    })
    .join('');

  const startDate = data.daily[0]?.date ?? '';
  const midDate = data.daily[Math.floor(data.daily.length / 2)]?.date ?? '';
  const endDate = data.daily.at(-1)?.date ?? '';

  return `
    ${header}
    ${kpiHtml}
    <section class="ag-chart-card">
      <div class="ag-chart-head">
        <div class="ag-chart-title">${escapeHtml(copy.activityDailyTitle(data.days))}</div>
        <div class="ag-chart-inspector">${escapeHtml(inspectorText)}</div>
      </div>
      <div class="ag-chart-wrap">
        <div class="ag-chart">${barsHtml}</div>
      </div>
      <div class="ag-axis">
        <span>${escapeHtml(startDate)}</span>
        <span class="ag-axis-mid">${escapeHtml(midDate)}</span>
        <span>${escapeHtml(endDate)}</span>
      </div>
    </section>`;
}

function buildStylesheet(p: ThemePalette): string {
  return `<style>
    .ag-root{min-height:100%;box-sizing:border-box;padding:20px 24px 28px;background:${p.bg};color:${p.text};font-family:${SANS};-webkit-font-smoothing:antialiased}
    .ag-shell{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:18px}
    .ag-header{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;padding-bottom:14px;border-bottom:1px solid ${p.border}}
    .ag-brand{display:flex;align-items:center;gap:12px;min-width:0}
    .ag-brand-icon{width:38px;height:38px;border-radius:12px;display:grid;place-items:center;flex-shrink:0;background:${p.primarySoft};border:1px solid ${p.primaryBorder};color:${p.primary}}
    .ag-brand-icon svg{width:19px;height:19px}
    .ag-title{margin:0;font-size:1.15rem;font-weight:700;letter-spacing:-.02em;line-height:1.25}
    .ag-subtitle{margin:2px 0 0;font-size:.78rem;color:${p.muted};line-height:1.4}
    .ag-header-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
    .ag-updated{display:inline-flex;align-items:center;gap:6px;font-size:.74rem;color:${p.muted};font-family:${MONO};font-variant-numeric:tabular-nums}
    .ag-cache-tag{font-family:${SANS};font-size:.66rem;padding:1px 6px;border-radius:999px;border:1px solid ${p.border};background:${p.card};color:${p.muted}}
    .ag-btn{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:9px;border:1px solid ${p.border};background:${p.card};color:${p.text};font:inherit;font-size:.78rem;font-weight:500;cursor:pointer;transition:background .15s ease,border-color .15s ease,opacity .15s ease}
    .ag-btn:hover:not(:disabled){background:${p.hoverBg};border-color:${p.muted}}
    .ag-btn:disabled{opacity:.55;cursor:wait}
    .ag-btn-icon{width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center}
    .ag-btn-icon svg{width:14px;height:14px}
    .ag-spin{animation:ag-rotate .85s linear infinite}
    @keyframes ag-rotate{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}

    .ag-section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:0 2px}
    .ag-eyebrow{margin:0;font-size:.72rem;font-weight:650;letter-spacing:.12em;text-transform:uppercase;color:${p.muted}}

    .ag-groups{display:flex;flex-direction:column;gap:12px}
    .ag-group{border:1px solid ${p.border};background:${p.card};border-radius:16px;overflow:hidden}
    .ag-group-header{width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:15px 16px;background:transparent;border:0;color:inherit;text-align:left;cursor:pointer;font:inherit;transition:background .15s ease}
    .ag-group-header:hover{background:${p.hoverBg}}
    .ag-group-left{display:flex;align-items:flex-start;gap:12px;min-width:0;flex:1}
    .ag-group-icon{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;flex-shrink:0;background:${p.primarySoft};border:1px solid ${p.primaryBorder};color:${p.primary};margin-top:1px}
    .ag-group-icon svg{width:16px;height:16px}
    .ag-group-meta{min-width:0;flex:1}
    .ag-group-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .ag-group-name{font-size:.9rem;font-weight:650;color:${p.text};line-height:1.3}
    .ag-group-desc{margin:3px 0 0;font-size:.75rem;color:${p.muted};line-height:1.45;word-break:break-word}
    .ag-pill{display:inline-flex;align-items:center;padding:2px 7px;border-radius:6px;font-size:.66rem;font-weight:600;line-height:1.3;white-space:nowrap}
    .ag-pill-neutral{background:${p.cardSubtle};border:1px solid ${p.border};color:${p.muted}}
    .ag-pill-warn{background:${p.amberSoft};border:1px solid ${p.amberBorder};color:${p.amber}}
    .ag-pill-rose{background:${p.roseSoft};border:1px solid ${p.roseBorder};color:${p.rose}}
    .ag-group-toggle{display:inline-flex;align-items:center;gap:4px;flex-shrink:0;font-size:.75rem;color:${p.muted}}
    .ag-chevron{width:16px;height:16px;display:inline-flex;align-items:center;justify-content:center}
    .ag-chevron svg{width:15px;height:15px}

    .ag-group-body{display:flex;flex-direction:column;gap:10px;padding:14px 16px 16px;border-top:1px solid ${p.borderSoft};background:${p.cardSubtle}}
    .ag-group-empty{font-size:.78rem;color:${p.muted};padding:6px 2px}
    .ag-bucket{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-radius:12px;border:1px solid ${p.borderSoft};background:${p.innerCard}}
    .ag-bucket-top{display:flex;align-items:center;justify-content:space-between;gap:10px}
    .ag-bucket-title-wrap{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}
    .ag-bucket-icon{width:15px;height:15px;color:${p.muted};flex-shrink:0;display:inline-flex}
    .ag-bucket-icon svg{width:15px;height:15px}
    .ag-bucket-title{font-size:.8rem;font-weight:600;color:${p.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ag-percent{font-family:${MONO};font-variant-numeric:tabular-nums;font-size:.8rem;font-weight:700;flex-shrink:0;white-space:nowrap;text-align:right;min-width:14ch}
    .ag-missing-pill{font-family:${MONO};font-size:.72rem;font-weight:650;padding:2px 8px;border-radius:999px;background:${p.amberSoft};border:1px solid ${p.amberBorder};color:${p.amber};flex-shrink:0;white-space:nowrap}
    .ag-track{height:8px;width:100%;border-radius:999px;overflow:hidden}
    .ag-fill{height:100%;border-radius:999px;transition:width .4s ease}
    .ag-track-missing{background:repeating-linear-gradient(-45deg,${p.missingTrack},${p.missingTrack} 6px,${p.missingStripe} 6px,${p.missingStripe} 12px);border:1px dashed ${p.border}}
    .ag-bucket-bottom{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:.72rem;color:${p.muted}}
    .ag-bucket-desc{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .ag-reset{flex-shrink:0;margin-left:auto;font-weight:550;color:${p.text};opacity:.88;font-variant-numeric:tabular-nums;white-space:nowrap}
    .ag-reset-missing{color:${p.amber};opacity:1}
    .ag-reset-untimed{color:${p.muted};font-weight:500;opacity:1}

    .ag-loading-card,.ag-error-card,.ag-empty-card{border-radius:16px;border:1px solid ${p.border};background:${p.card};padding:18px}
    .ag-loading-card{display:flex;align-items:center;gap:12px}
    .ag-spinner{width:18px;height:18px;border-radius:50%;border:2px solid ${p.primaryBorder};border-top-color:${p.primary};animation:ag-rotate .8s linear infinite;flex-shrink:0}
    .ag-loading-title,.ag-empty-title{font-size:.84rem;font-weight:600;color:${p.text}}
    .ag-loading-sub,.ag-empty-sub{font-size:.75rem;color:${p.muted};margin-top:3px;line-height:1.5}
    .ag-empty-card{border-style:dashed;text-align:center;padding:22px 18px}
    .ag-error-card{border-color:${p.amberBorder};background:${p.amberSoft};display:flex;flex-direction:column;gap:10px}
    .ag-error-head{display:flex;align-items:flex-start;gap:10px}
    .ag-error-icon{width:18px;height:18px;color:${p.amber};flex-shrink:0;margin-top:1px}
    .ag-error-icon svg{width:18px;height:18px}
    .ag-error-title{font-size:.86rem;font-weight:650;color:${p.text}}
    .ag-error-hint{font-size:.76rem;color:${p.muted};margin-top:2px;line-height:1.45}
    .ag-error-detail{font-family:${MONO};font-size:.72rem;color:${p.text};opacity:.85;background:${p.innerCard};border:1px solid ${p.borderSoft};border-radius:10px;padding:8px 10px;word-break:break-word}
    .ag-error-actions{display:flex;justify-content:flex-start}
    .ag-stale-banner{border-radius:12px;border:1px solid ${p.amberBorder};background:${p.amberSoft};color:${p.amber};font-size:.75rem;line-height:1.5;padding:9px 12px}

    .ag-credits-card{border-radius:16px;border:1px solid ${p.amberBorder};background:${p.amberSoft};padding:14px 16px;display:flex;flex-direction:column;gap:10px}
    .ag-credits-head{display:flex;align-items:center;gap:10px}
    .ag-credits-icon{width:30px;height:30px;border-radius:10px;display:grid;place-items:center;background:${p.card};border:1px solid ${p.amberBorder};color:${p.amber};flex-shrink:0}
    .ag-credits-icon svg{width:15px;height:15px}
    .ag-credits-title{font-size:.82rem;font-weight:650;color:${p.text}}
    .ag-credits-sub{font-size:.72rem;color:${p.muted};margin-top:1px}
    .ag-credits-list{display:flex;flex-direction:column;gap:6px}
    .ag-credit-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:8px 11px;border-radius:10px;border:1px solid ${p.borderSoft};background:${p.innerCard};font-size:.76rem}
    .ag-credit-scope{font-weight:600;color:${p.text}}
    .ag-credit-meta{color:${p.muted};font-family:${MONO};font-size:.72rem}

    .ag-section-head-activity{margin-top:4px}
    .ag-range-group{display:inline-flex;border:1px solid ${p.border};border-radius:9px;overflow:hidden;background:${p.card}}
    .ag-range-btn{border:0;background:transparent;color:${p.muted};padding:4px 10px;font:inherit;font-size:.72rem;font-weight:550;cursor:pointer;transition:background .15s ease,color .15s ease}
    .ag-range-btn:hover{color:${p.text};background:${p.hoverBg}}
    .ag-range-btn-active{background:${p.primarySoft};color:${p.primary}}

    .ag-kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
    .ag-kpi-card{border:1px solid ${p.border};background:${p.card};border-radius:14px;padding:13px 14px;min-width:0}
    .ag-kpi-label{font-size:.69rem;color:${p.muted};letter-spacing:.04em;text-transform:uppercase;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ag-kpi-value{font-family:${MONO};font-size:1.25rem;font-weight:750;letter-spacing:-.03em;color:${p.text};line-height:1.15}
    .ag-kpi-sub{margin-top:5px;font-size:.7rem;color:${p.muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

    .ag-chart-card{border:1px solid ${p.border};background:${p.card};border-radius:16px;padding:16px}
    .ag-chart-head{display:flex;justify-content:space-between;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:14px}
    .ag-chart-title{font-size:.8rem;font-weight:650;color:${p.text}}
    .ag-chart-inspector{font-family:${MONO};font-size:.71rem;color:${p.muted}}
    .ag-chart-wrap{background:linear-gradient(to bottom,${p.gridLine} 1px,transparent 1px);background-size:100% 31px;border-bottom:1px solid ${p.border};padding-top:4px}
    .ag-chart{height:124px;display:flex;align-items:flex-end;gap:3px}
    .ag-bar-slot{height:100%;flex:1;min-width:0;padding:0;border:0;background:transparent;display:flex;align-items:flex-end;cursor:pointer}
    .ag-bar{width:100%;border-radius:3px 3px 0 0;background:${p.barAccent};transition:background .15s ease,opacity .15s ease,height .25s ease}
    .ag-bar-slot:hover .ag-bar,.ag-bar-slot-active .ag-bar{background:${p.barHover};opacity:1 !important}
    .ag-axis{display:flex;justify-content:space-between;gap:8px;margin-top:8px;font-family:${MONO};font-size:.68rem;color:${p.muted}}

    .ag-footnote{font-size:.7rem;color:${p.muted};line-height:1.55;padding:2px 2px 0}

    @media(max-width:720px){
      .ag-root{padding:14px 12px 22px}
      .ag-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
      .ag-bucket-bottom{flex-direction:column;align-items:flex-start;gap:4px}
      .ag-bucket-desc{white-space:normal}
      .ag-reset{margin-left:0}
      .ag-group-header{padding:13px 13px}
      .ag-group-body{padding:12px}
      .ag-chart{height:108px;gap:2px}
      .ag-axis-mid{display:none}
    }
    @media(max-width:420px){
      .ag-header{flex-direction:column;align-items:stretch}
      .ag-header-controls{justify-content:space-between}
      .ag-group-toggle span:first-child{display:none}
      .ag-bucket{padding:11px 12px}
      .ag-bucket-top{flex-wrap:wrap;row-gap:4px}
      .ag-bucket-title-wrap{flex:0 1 auto;max-width:100%}
      .ag-bucket-title{min-width:0;white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
      .ag-percent,.ag-missing-pill,.ag-bucket-top .ag-pill{margin-left:auto;min-width:0}
      .ag-reset{white-space:normal}
    }
  </style>`;
}

export function renderPluginView(
  state: PluginViewState,
  context: PluginContext,
  nowMs: number = Date.now(),
): string {
  const palette = getPalette(context.theme === 'dark');
  const copy = getLocaleCopy(context.locale);
  const updatedSource = state.quota?.updatedAt ?? state.lastCheckedAt;
  const updatedClock = formatTimeClock(updatedSource, copy.isZh);
  const updatedText = updatedClock ? copy.updatedAt(updatedClock) : copy.neverUpdated;
  const busy = state.quotaLoading || state.quotaRefreshing;

  return `${buildStylesheet(palette)}
    <div class="ag-shell">
      <header class="ag-header">
        <div class="ag-brand">
          <span class="ag-brand-icon">${ICON_GAUGE}</span>
          <div>
            <h1 class="ag-title">${escapeHtml(copy.title)}</h1>
            <p class="ag-subtitle">${escapeHtml(copy.subtitle)}</p>
          </div>
        </div>
        <div class="ag-header-controls">
          <span class="ag-updated">
            <span>${escapeHtml(updatedText)}</span>
            ${state.quota && state.quotaCached ? `<span class="ag-cache-tag">${escapeHtml(copy.cachedBadge)}</span>` : ''}
          </span>
          <button
            type="button"
            class="ag-btn"
            data-action="refresh"
            title="${escapeHtml(copy.refreshTitle)}"
            ${busy ? 'disabled' : ''}
          >
            <span class="ag-btn-icon${busy ? ' ag-spin' : ''}">${ICON_REFRESH}</span>
            <span>${escapeHtml(busy ? copy.refreshing : copy.refresh)}</span>
          </button>
        </div>
      </header>
      ${renderQuotaSection(state, palette, copy, nowMs)}
      ${renderActivitySection(state, copy)}
      <footer class="ag-footnote">${escapeHtml(copy.footnote)}</footer>
    </div>`;
}

export function mount(container: HTMLElement, api: PluginAPI): void {
  const root = document.createElement('div');
  root.className = 'ag-root';
  container.appendChild(root);

  const state: PluginViewState = {
    quota: null,
    quotaCached: false,
    quotaError: null,
    quotaLoading: true,
    quotaRefreshing: false,
    lastCheckedAt: null,
    activity: null,
    activityError: null,
    activityLoading: true,
    activityDays: 30,
    selectedDate: null,
    collapsedGroups: new Set<string>(),
  };

  let disposed = false;

  function render(context: PluginContext): void {
    if (disposed) return;
    root.innerHTML = renderPluginView(state, context);
    bindInteractions();
  }

  function bindInteractions(): void {
    root.querySelectorAll<HTMLButtonElement>('[data-action="refresh"]').forEach((button) => {
      button.addEventListener('click', () => {
        void loadAll({ forceRefreshQuota: true, includeActivity: true });
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-toggle-group]').forEach((button) => {
      button.addEventListener('click', () => {
        const groupName = button.getAttribute('data-toggle-group');
        if (!groupName) return;
        if (state.collapsedGroups.has(groupName)) {
          state.collapsedGroups.delete(groupName);
        } else {
          state.collapsedGroups.add(groupName);
        }
        render(api.context);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-activity-days]').forEach((button) => {
      button.addEventListener('click', () => {
        const days = Number(button.getAttribute('data-activity-days'));
        if (days !== 7 && days !== 14 && days !== 30) return;
        if (state.activityDays === days) return;
        state.activityDays = days;
        state.selectedDate = null;
        void loadActivity();
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-day-date]').forEach((slot) => {
      const updateSelection = () => {
        const date = slot.getAttribute('data-day-date');
        if (!date || state.selectedDate === date) return;
        state.selectedDate = date;
        if (!state.activity) return;
        const copy = getLocaleCopy(api.context.locale);
        const day = state.activity.daily.find((item) => item.date === date);
        const inspectorEl = root.querySelector('.ag-chart-inspector');
        if (day && inspectorEl) {
          inspectorEl.textContent = copy.activityInspector(
            day.date,
            formatTokens(day.tokens),
            formatTokens(day.inputTokens),
            formatTokens(day.cacheReadTokens),
            formatTokens(day.outputTokens),
            day.sessions,
          );
        }
        root.querySelectorAll('.ag-bar-slot-active').forEach((el) => el.classList.remove('ag-bar-slot-active'));
        slot.classList.add('ag-bar-slot-active');
      };
      slot.addEventListener('mouseenter', updateSelection);
      slot.addEventListener('focus', updateSelection);
      slot.addEventListener('click', updateSelection);
    });
  }

  async function loadQuota(forceRefresh: boolean): Promise<void> {
    if (disposed) return;
    if (state.quota) {
      state.quotaRefreshing = true;
    } else {
      state.quotaLoading = true;
    }
    render(api.context);

    try {
      const path = forceRefresh ? 'quota?refresh=true' : 'quota';
      const response = (await api.rpc('GET', path)) as QuotaResponse;
      if (disposed) return;

      state.lastCheckedAt = response?.checkedAt ?? new Date().toISOString();
      if (response && response.ok === true && response.quota) {
        state.quota = response.quota;
        state.quotaCached = response.cached === true;
        state.quotaError = null;
      } else {
        const errResp = response as Extract<QuotaResponse, { ok: false }> | undefined;
        if (errResp?.staleQuota && !state.quota) {
          state.quota = errResp.staleQuota;
        }
        state.quotaCached = false;
        state.quotaError = {
          code: errResp?.errorCode ?? 'EXECUTION_FAILED',
          message: errResp?.error ?? 'Unable to load Antigravity quota.',
        };
      }
    } catch (error) {
      if (disposed) return;
      state.quotaCached = false;
      state.quotaError = {
        code: 'EXECUTION_FAILED',
        message: error instanceof Error ? error.message : 'Unable to reach Antigravity Usage plugin backend.',
      };
    } finally {
      state.quotaLoading = false;
      state.quotaRefreshing = false;
      render(api.context);
    }
  }

  async function loadActivity(): Promise<void> {
    if (disposed) return;
    state.activityLoading = true;
    render(api.context);

    try {
      const response = (await api.rpc('GET', `activity?days=${state.activityDays}`)) as ActivityResponse;
      if (disposed) return;
      if (response && response.ok === true && response.activity) {
        state.activity = response.activity;
        state.activityError = null;
      } else {
        const errResp = response as Extract<ActivityResponse, { ok: false }> | undefined;
        state.activityError = errResp?.error ?? 'Unable to read local token activity.';
      }
    } catch (error) {
      if (disposed) return;
      state.activityError =
        error instanceof Error ? error.message : 'Unable to read local token activity.';
    } finally {
      state.activityLoading = false;
      render(api.context);
    }
  }

  let activeLoad: Promise<void> | null = null;

  async function loadAll(options: { forceRefreshQuota: boolean; includeActivity: boolean }): Promise<void> {
    if (disposed) return;
    if (activeLoad) return activeLoad;

    const run = (async () => {
      const tasks: Promise<void>[] = [loadQuota(options.forceRefreshQuota)];
      if (options.includeActivity || !state.activity) {
        tasks.push(loadActivity());
      }
      await Promise.all(tasks);
    })().finally(() => {
      if (activeLoad === run) activeLoad = null;
    });

    activeLoad = run;
    return run;
  }

  render(api.context);
  void loadAll({ forceRefreshQuota: false, includeActivity: true });

  const refreshTimer = window.setInterval(() => {
    void loadAll({ forceRefreshQuota: false, includeActivity: false });
  }, AUTO_REFRESH_INTERVAL_MS);

  const countdownTimer = window.setInterval(() => {
    if (state.quota && !state.quotaLoading && !state.quotaRefreshing) {
      render(api.context);
    }
  }, COUNTDOWN_TICK_MS);

  const unsubscribe = api.onContextChange((nextContext) => {
    render(nextContext);
  });

  (container as HTMLElement & { _antigravityUsageCleanup?: () => void })._antigravityUsageCleanup = () => {
    disposed = true;
    window.clearInterval(refreshTimer);
    window.clearInterval(countdownTimer);
    unsubscribe();
  };
}

export function unmount(container: HTMLElement): void {
  const target = container as HTMLElement & { _antigravityUsageCleanup?: () => void };
  target._antigravityUsageCleanup?.();
  delete target._antigravityUsageCleanup;
  container.innerHTML = '';
}
