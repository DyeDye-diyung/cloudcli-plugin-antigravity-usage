/**
 * Read-only normalization and error classification for `agy --output-format json --print /usage`.
 *
 * Follows the CloudCLI Antigravity fork quota data model while explicitly preserving
 * missing or malformed fields as `null` instead of coercing them into `0%`.
 */

import type {
  AntigravityQuotaData,
  QuotaBucket,
  QuotaErrorCode,
  QuotaGroup,
  ResetCredit,
} from './types.js';

type JsonRecord = Record<string, unknown>;

export type NormalizedQuotaResult =
  | { ok: true; quota: AntigravityQuotaData }
  | { ok: false; errorCode: QuotaErrorCode; error: string };

const BANKED_RESET_LINE_PATTERN = /(\d+)\s+banked\s+(.+?)\s+available\s+\((.+?)\)/;

const NOT_LOGGED_IN_PATTERN =
  /not\s+logged\s+in|login\s+required|please\s+log\s*in|sign\s*in\s+required|unauthenticated|authentication\s+required|re-?authenticate|no\s+(?:valid\s+)?credentials|oauth\s+(?:login|token|flow|required)|token\s+expired|run\s+[`'"]?agy[`'"]?\s+to\s+log\s*in|interactive\s+login/i;

const TIMEOUT_PATTERN = /timed?\s*out|ETIMEDOUT/i;

function readRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

type ParsedRemainingFraction =
  | { value: number; kind: 'valid' }
  | { value: null; kind: 'missing' | 'invalid' };

/**
 * Classifies and parses `remaining_fraction` strictly in [0, 1], distinguishing
 * omitted/blank values (`missing`) from malformed or out-of-range values (`invalid`)
 * without ever turning them into `0` or clamping invalid values into valid percentages.
 */
function parseRemainingFractionDetailed(value: unknown): ParsedRemainingFraction {
  if (value === undefined || value === null) {
    return { value: null, kind: 'missing' };
  }
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return { value: null, kind: 'missing' };
    }
    parsed = Number(trimmed);
  } else {
    return { value: null, kind: 'invalid' };
  }

  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return { value: null, kind: 'invalid' };
  }
  return { value: parsed === 0 ? 0 : parsed, kind: 'valid' };
}

/**
 * Parses `remaining_fraction` strictly in [0, 1] without turning `null`, `undefined`,
 * `""`, booleans, non-numeric strings, or out-of-range numbers into `0` or `1`.
 */
export function parseRemainingFraction(value: unknown): number | null {
  return parseRemainingFractionDetailed(value).value;
}

type ParsedResetTime =
  | { resetTime: string; kind: 'valid' }
  | { resetTime: null; kind: 'omitted' | 'epoch0' | 'invalid' };

function parseResetTime(value: unknown): ParsedResetTime {
  if (value === undefined || value === null) {
    return { resetTime: null, kind: 'omitted' };
  }
  if (typeof value !== 'string') {
    return { resetTime: null, kind: 'invalid' };
  }
  const raw = value.trim();
  if (!raw) {
    return { resetTime: null, kind: 'omitted' };
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) {
    return { resetTime: null, kind: 'invalid' };
  }
  if (parsed <= 0) {
    return { resetTime: null, kind: 'epoch0' };
  }
  return { resetTime: raw, kind: 'valid' };
}

function readResetExpiryTime(text: string | undefined, dateOnly = false): string | undefined {
  if (!text) return undefined;
  const normalized = text.trim().replace(/^expires?\s+/i, '');
  if (!normalized || /^no expiration$/i.test(normalized)) return undefined;
  const parsed = Date.parse(dateOnly ? `${normalized} UTC` : normalized);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function normalizeBankedResetEntry(
  entry: unknown,
  index: number,
  fallbackScope: string | undefined,
  nowMs: number,
): ResetCredit | null {
  const record = readRecord(entry);
  if (!record) return null;
  const id = readOptionalString(record.reset_id);
  const scope =
    readOptionalString(record.provider) ??
    readOptionalString(record.group) ??
    readOptionalString(record.kind);
  const expiry = readOptionalString(record.expires_at) ?? readOptionalString(record.expire_time);
  if (!id && !scope && !expiry && typeof record.is_claimed !== 'boolean') return null;
  const resetType = scope ?? fallbackScope ?? 'all';
  const expireTime = readResetExpiryTime(expiry);
  const expired = expireTime ? Date.parse(expireTime) <= nowMs : false;
  return {
    id: id ?? `banked-${resetType}-${index}`,
    resetType,
    available: record.is_claimed !== true && !expired,
    ...(expireTime ? { expireTime } : {}),
  };
}

function extractBankedResetsFromPayload(data: JsonRecord, nowMs: number): ResetCredit[] | undefined {
  const credits: ResetCredit[] = [];
  const seenIds = new Set<string>();
  const groups = Array.isArray(data.groups) ? data.groups : [];
  let hasExplicitEmptyList = false;
  let hasUnreadableEntries = false;
  for (const container of [data, ...groups.map(readRecord)]) {
    if (!container || !('banked_resets' in container)) continue;
    const resets = container.banked_resets;
    if (!Array.isArray(resets)) {
      hasUnreadableEntries = true;
      continue;
    }
    hasExplicitEmptyList ||= resets.length === 0;
    const scope = container === data ? undefined : readOptionalString(container.name);
    for (const entry of resets) {
      const credit = normalizeBankedResetEntry(entry, credits.length, scope, nowMs);
      if (!credit) {
        hasUnreadableEntries = true;
        continue;
      }
      const id = readOptionalString(readRecord(entry)?.reset_id);
      if (id && seenIds.has(id)) continue;
      if (id) seenIds.add(id);
      credits.push(credit);
    }
  }
  return !hasUnreadableEntries && (credits.length > 0 || hasExplicitEmptyList) ? credits : undefined;
}

function extractBankedResetsFromText(response: string | undefined): ResetCredit[] {
  if (!response) return [];
  const credits: ResetCredit[] = [];
  for (const line of response.split(/\r?\n/)) {
    const match = BANKED_RESET_LINE_PATTERN.exec(line);
    if (!match) continue;
    const count = Number(match[1]);
    if (!Number.isSafeInteger(count)) continue;
    const scope = match[2].trim();
    if (!scope) continue;
    const expiryDateOnly = !/\d:\d{2}/.test(match[3]);
    const expireTime = readResetExpiryTime(match[3], expiryDateOnly);
    credits.push({
      id: `banked-${scope}-${credits.length}`,
      resetType: scope,
      available: count > 0,
      remaining: count,
      ...(expireTime ? { expireTime, expiryDateOnly } : {}),
    });
  }
  return credits;
}

/**
 * Strips potential bearer tokens, JWTs, OAuth tokens, and secret key-value pairs
 * before any error message is returned to the UI or written to logs.
 */
export function sanitizeErrorMessage(message: string): string {
  const cleaned = message
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bya29\.[A-Za-z0-9._-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(
      /(access_token|refresh_token|id_token|api_key|authorization|secret|password)\s*[:=]\s*["']?[^\s"',}]+["']?/gi,
      '$1=[REDACTED]',
    )
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 260 ? `${cleaned.slice(0, 257)}...` : cleaned;
}

/**
 * Whether `window` is a usable window identifier from which the UI can derive a
 * display label when an inactive (`disabled`) bucket omits `name`.
 */
function isDerivableWindow(windowValue: string | null): boolean {
  return windowValue !== null && windowValue.toLowerCase() !== 'unknown';
}

function normalizeBucket(bucketValue: unknown, groupIndex: number, bucketIndex: number): QuotaBucket | null {
  const bucket = readRecord(bucketValue);
  if (!bucket) return null;

  const disabled = bucket.disabled === true;
  const missingFields: string[] = [];
  const rawId = readOptionalString(bucket.id);
  const id = rawId ?? `group-${groupIndex}-bucket-${bucketIndex}`;
  if (!rawId) missingFields.push('id');

  const windowValue = readOptionalString(bucket.window) ?? null;
  if (!windowValue) missingFields.push('window');

  const name = readOptionalString(bucket.name) ?? null;
  // An inactive (`disabled`) window may omit `name` when its display label can be
  // derived from a valid `window` identifier; active windows and unrecognizable
  // windows without `window` still require `name`.
  if (!name && !(disabled && isDerivableWindow(windowValue))) {
    missingFields.push('name');
  }

  const parsedFraction = parseRemainingFractionDetailed(bucket.remaining_fraction);
  const remainingFraction = parsedFraction.value;
  const invalidFields: string[] = [];
  if (parsedFraction.kind === 'missing' && !disabled) {
    missingFields.push('remaining_fraction');
  } else if (parsedFraction.kind === 'invalid' && !disabled) {
    missingFields.push('remaining_fraction');
    invalidFields.push('remaining_fraction');
  }

  const parsedReset = parseResetTime(bucket.reset_time);
  // agy 1.5.27+ omits `reset_time` (and <=1.5.26 sent `1970-01-01T00:00:00Z`)
  // when a bucket is at 100% with no active rolling reset window. Treat that
  // untouched full-bucket state as normal rather than a missing-field error.
  const isUntimedFullBucket =
    remainingFraction === 1 && (parsedReset.kind === 'omitted' || parsedReset.kind === 'epoch0');
  const resetTime = parsedReset.kind === 'valid' ? parsedReset.resetTime : null;
  if (parsedReset.kind !== 'valid' && !isUntimedFullBucket && !disabled) {
    missingFields.push('reset_time');
    if (parsedReset.kind === 'invalid') {
      invalidFields.push('reset_time');
    }
  }

  const description = readOptionalString(bucket.description);
  const modelScope = readOptionalString(bucket.model_scope ?? bucket.modelScope);

  return {
    id,
    name,
    ...(description ? { description } : {}),
    window: windowValue,
    ...(disabled ? { disabled: true } : {}),
    ...(modelScope ? { modelScope } : {}),
    remainingFraction,
    remainingPercent: remainingFraction === null ? null : remainingFraction * 100,
    resetTime,
    missingFields,
    ...(invalidFields.length > 0 ? { invalidFields } : {}),
  };
}

function normalizeGroup(groupValue: unknown, groupIndex: number): QuotaGroup | null {
  const group = readRecord(groupValue);
  if (!group) return null;

  const missingFields: string[] = [];
  const rawName = readOptionalString(group.name);
  if (!rawName) missingFields.push('name');

  const description = readOptionalString(group.description);
  const rawBuckets = Array.isArray(group.buckets) ? group.buckets : null;
  if (!rawBuckets) {
    missingFields.push('buckets');
  }

  const buckets = (rawBuckets ?? [])
    .map((bucketValue, bucketIndex) => normalizeBucket(bucketValue, groupIndex, bucketIndex))
    .filter((bucket): bucket is QuotaBucket => bucket !== null);

  if (rawBuckets && buckets.length === 0) {
    missingFields.push('buckets');
  }

  return {
    name: rawName ?? `Model Group ${groupIndex + 1}`,
    ...(description ? { description } : {}),
    buckets,
    missingFields,
  };
}

/**
 * Normalizes the parsed JSON output of `agy --output-format json --print /usage`.
 */
export function normalizeQuotaPayload(rawValue: unknown, nowMs: number): NormalizedQuotaResult {
  const raw = readRecord(rawValue);
  if (!raw) {
    return {
      ok: false,
      errorCode: 'INVALID_RESPONSE',
      error: 'Antigravity CLI returned an unexpected non-object response.',
    };
  }

  const status = readOptionalString(raw.status);
  const rawError = readOptionalString(raw.error) ?? readOptionalString(raw.response);
  if (status && status.toUpperCase() !== 'SUCCESS') {
    const combined = rawError ?? `Antigravity CLI returned status ${status}.`;
    if (NOT_LOGGED_IN_PATTERN.test(combined)) {
      return {
        ok: false,
        errorCode: 'NOT_LOGGED_IN',
        error: 'Antigravity CLI is not logged in. Run `agy` in your terminal to sign in.',
      };
    }
    return {
      ok: false,
      errorCode: 'EXECUTION_FAILED',
      error: sanitizeErrorMessage(combined),
    };
  }

  const command = readRecord(raw.command);
  const data = readRecord(command?.data);
  const groupsRaw = data?.groups;

  if (!Array.isArray(groupsRaw) || groupsRaw.length === 0) {
    const responseText = readOptionalString(raw.response);
    if (responseText && NOT_LOGGED_IN_PATTERN.test(responseText)) {
      return {
        ok: false,
        errorCode: 'NOT_LOGGED_IN',
        error: 'Antigravity CLI is not logged in. Run `agy` in your terminal to sign in.',
      };
    }
    return {
      ok: false,
      errorCode: 'EMPTY_QUOTA',
      error: 'Antigravity CLI did not return any quota model groups.',
    };
  }

  const groups = groupsRaw
    .map((groupValue, index) => normalizeGroup(groupValue, index))
    .filter((group): group is QuotaGroup => group !== null);

  if (groups.length === 0) {
    return {
      ok: false,
      errorCode: 'EMPTY_QUOTA',
      error: 'Antigravity CLI returned no readable quota model groups.',
    };
  }

  const description = readOptionalString(data?.description);
  const structuredCredits = extractBankedResetsFromPayload(data ?? {}, nowMs);
  const textCredits = structuredCredits?.length
    ? []
    : extractBankedResetsFromText(readOptionalString(raw.response));
  const resetCredits = textCredits.length ? textCredits : structuredCredits;

  return {
    ok: true,
    quota: {
      ...(description ? { description } : {}),
      groups,
      updatedAt: new Date(nowMs).toISOString(),
      partitioning: 'model-family',
      ...(resetCredits ? { resetCredits: { credits: resetCredits } } : {}),
    },
  };
}

/**
 * Classifies a subprocess or JSON parse error into a stable, sanitized error code.
 */
export function classifyAgyError(error: unknown): { errorCode: QuotaErrorCode; error: string } {
  const err = (error && typeof error === 'object' ? error : null) as
    | {
        code?: string | number;
        killed?: boolean;
        signal?: string | null;
        stderr?: string | Buffer;
        stdout?: string | Buffer;
        message?: string;
      }
    | null;

  const stderrText =
    typeof err?.stderr === 'string'
      ? err.stderr
      : Buffer.isBuffer(err?.stderr)
        ? err.stderr.toString('utf8')
        : '';
  const stdoutText =
    typeof err?.stdout === 'string'
      ? err.stdout
      : Buffer.isBuffer(err?.stdout)
        ? err.stdout.toString('utf8')
        : '';
  const messageText = typeof err?.message === 'string' ? err.message : String(error ?? '');
  const combined = `${stderrText}\n${stdoutText}\n${messageText}`;

  if (err?.code === 'ENOENT') {
    return {
      errorCode: 'CLI_NOT_FOUND',
      error: 'Antigravity CLI (`agy`) was not found on this host.',
    };
  }

  if (
    err?.killed === true ||
    err?.signal === 'SIGTERM' ||
    err?.signal === 'SIGKILL' ||
    err?.code === 'ETIMEDOUT' ||
    TIMEOUT_PATTERN.test(combined)
  ) {
    return {
      errorCode: 'TIMEOUT',
      error: 'Antigravity quota query timed out. Please try refreshing again.',
    };
  }

  if (NOT_LOGGED_IN_PATTERN.test(combined)) {
    return {
      errorCode: 'NOT_LOGGED_IN',
      error: 'Antigravity CLI is not logged in or the session expired. Run `agy` to sign in.',
    };
  }

  const detailSource = stderrText.trim() || messageText.trim() || 'Unable to query Antigravity quota.';
  return {
    errorCode: 'EXECUTION_FAILED',
    error: sanitizeErrorMessage(detailSource),
  };
}
