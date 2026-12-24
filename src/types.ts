/** Current application context provided by the CloudCLI plugin host. */
export type PluginContext = {
  theme: 'dark' | 'light';
  locale?: string;
  project: { name: string; path: string } | null;
  session: { id: string; title: string } | null;
};

/** Host API passed to a CloudCLI tab plugin when it mounts. */
export type PluginAPI = {
  readonly context: PluginContext;
  onContextChange(callback: (context: PluginContext) => void): () => void;
  rpc(method: string, path: string, body?: unknown): Promise<unknown>;
};

export type QuotaBucket = {
  id: string;
  name: string | null;
  description?: string;
  window: string | null;
  modelScope?: string;
  /** The upstream usage response says this limit does not currently apply. */
  disabled?: true;
  /** Remaining fraction in [0, 1], or null when missing/invalid in the upstream payload. */
  remainingFraction: number | null;
  /** Unrounded percentage in [0, 100] derived from remainingFraction, or null when missing/invalid. */
  remainingPercent?: number | null;
  /** ISO-8601 reset timestamp, or null when missing/invalid. */
  resetTime: string | null;
  /** Names of expected upstream fields that were missing or malformed. */
  missingFields: string[];
  /** Subset of fields that were present in the upstream payload but contained invalid values. */
  invalidFields?: string[];
};

export type QuotaGroup = {
  name: string;
  description?: string;
  buckets: QuotaBucket[];
  missingFields: string[];
};

export type ResetCredit = {
  id: string;
  resetType: string;
  available: boolean;
  remaining?: number;
  expireTime?: string;
  expiryDateOnly?: boolean;
};

export type AntigravityQuotaData = {
  description?: string;
  groups: QuotaGroup[];
  updatedAt: string;
  partitioning: 'model-family';
  resetCredits?: {
    credits: ResetCredit[];
  };
};

export type QuotaErrorCode =
  | 'CLI_NOT_FOUND'
  | 'NOT_LOGGED_IN'
  | 'TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'EMPTY_QUOTA'
  | 'EXECUTION_FAILED';

export type QuotaSuccessResponse = {
  ok: true;
  cached: boolean;
  cacheTtlMs: number;
  checkedAt: string;
  quota: AntigravityQuotaData;
};

export type QuotaErrorResponse = {
  ok: false;
  errorCode: QuotaErrorCode;
  error: string;
  checkedAt: string;
  staleQuota: AntigravityQuotaData | null;
};

export type QuotaResponse = QuotaSuccessResponse | QuotaErrorResponse;

export type DailyTokenActivity = {
  date: string;
  tokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  sessions: number;
  turns: number;
};

export type ActivitySummary = {
  lifetimeTokens: number;
  lifetimeInputTokens: number;
  lifetimeCacheReadTokens: number;
  lifetimeOutputTokens: number;
  peakDailyTokens: number;
  peakDate: string | null;
  currentStreakDays: number;
  longestStreakDays: number;
  activeDays: number;
  sessionCount: number;
  recentSessionCount: number;
  recentTurns: number;
};

export type ActivityData = {
  days: number;
  updatedAt: string;
  totalTokens: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  daily: DailyTokenActivity[];
  summary: ActivitySummary;
};

export type ActivityResponse =
  | {
      ok: true;
      activity: ActivityData;
    }
  | {
      ok: false;
      errorCode: string;
      error: string;
      checkedAt: string;
    };
