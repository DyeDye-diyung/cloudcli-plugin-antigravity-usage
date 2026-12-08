/**
 * Read-only local Antigravity session token activity aggregator.
 *
 * Scans Antigravity brain transcript files (`transcript.jsonl`) and optional
 * fallback `token_usage.json` snapshots across the standard Antigravity data
 * roots, aggregating zero-filled daily token totals and streak summaries similar
 * to `cloudcli-plugin-codex-usage`.
 *
 * Never reads or returns prompt/message text or credentials — only numeric token
 * counters and step dates.
 */

import fs from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import type { ActivityData, DailyTokenActivity } from './types.js';

type JsonRecord = Record<string, unknown>;

type DayBucketAccumulator = {
  tokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  turns: number;
};

type ParsedSessionStats = {
  days: Map<string, DayBucketAccumulator>;
  totalTokens: number;
};

type CachedSessionFile = {
  size: number;
  mtimeMs: number;
  stats: ParsedSessionStats;
};

export type ActivityReaderOptions = {
  brainRoots?: string[];
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  now?: () => number;
};

function readRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function readNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function toUtcDateKey(timestamp: unknown, fallbackMs: number): string {
  if (typeof timestamp === 'string' && timestamp.trim().length > 0) {
    const parsed = Date.parse(timestamp);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString().slice(0, 10);
    }
  }
  return new Date(fallbackMs).toISOString().slice(0, 10);
}

/**
 * Resolves the Antigravity brain directories containing per-session logs.
 * Mirrors CloudCLI fork's `antigravity-data-root.js` candidate order.
 */
export function resolveAntigravityBrainRoots(options: {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
} = {}): string[] {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const explicitDataDir = env.CLOUDCLI_ANTIGRAVITY_DATA_DIR?.trim();
  if (explicitDataDir) {
    return [path.join(explicitDataDir, 'brain')];
  }
  return [
    path.join(homeDir, '.gemini', 'antigravity-cli', 'brain'),
    path.join(homeDir, '.gemini', 'cloudcli-acp', 'brain'),
    path.join(homeDir, '.gemini', 'antigravity', 'brain'),
  ];
}

function extractStepTokenUsage(entry: JsonRecord): {
  tokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
} | null {
  // 1. Native `agy` PLANNER_RESPONSE format: top-level `input_tokens`,
  //    `cache_read_tokens`, `output_tokens`, optional `thinking_tokens` / `total_tokens`.
  const directInput = readNonNegativeNumber(entry.input_tokens ?? entry.prompt_tokens);
  const directCache = readNonNegativeNumber(entry.cache_read_tokens);
  const directOutput = readNonNegativeNumber(entry.output_tokens ?? entry.completion_tokens);
  const directTotal = readNonNegativeNumber(entry.total_tokens ?? entry.tokens);

  if (directInput !== null || directCache !== null || directOutput !== null || directTotal !== null) {
    const inputTokens = directInput ?? 0;
    const cacheReadTokens = directCache ?? 0;
    const outputTokens = directOutput ?? 0;
    const sum = inputTokens + cacheReadTokens + outputTokens;
    const tokens = directTotal !== null ? Math.max(directTotal, sum) : sum;
    if (tokens > 0) {
      return { tokens, inputTokens, cacheReadTokens, outputTokens };
    }
  }

  // 2. Nested `usage` object format (`entry.usage` or `entry.payload.usage`).
  //    Skip `event === 'result'` cumulative summaries when per-step rows exist
  //    by handling nested usage conservatively.
  const nestedUsage =
    readRecord(entry.usage) ??
    readRecord(readRecord(entry.payload)?.usage);
  if (nestedUsage) {
    const inputTokens =
      readNonNegativeNumber(nestedUsage.input_tokens ?? nestedUsage.inputTokens ?? nestedUsage.prompt_tokens) ?? 0;
    const cacheReadTokens =
      readNonNegativeNumber(nestedUsage.cache_read_tokens ?? nestedUsage.cacheReadTokens) ?? 0;
    const outputTokens =
      readNonNegativeNumber(
        nestedUsage.output_tokens ??
          nestedUsage.outputTokens ??
          nestedUsage.completion_tokens ??
          nestedUsage.candidates_tokens,
      ) ?? 0;
    const explicitTotal = readNonNegativeNumber(nestedUsage.total_tokens ?? nestedUsage.totalTokens);
    const sum = inputTokens + cacheReadTokens + outputTokens;
    const tokens = explicitTotal !== null ? Math.max(explicitTotal, sum) : sum;
    if (tokens > 0) {
      return { tokens, inputTokens, cacheReadTokens, outputTokens };
    }
  }

  return null;
}

function addToAccumulator(
  days: Map<string, DayBucketAccumulator>,
  dateKey: string,
  usage: { tokens: number; inputTokens: number; cacheReadTokens: number; outputTokens: number },
): void {
  const existing = days.get(dateKey) ?? {
    tokens: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    turns: 0,
  };
  existing.tokens += usage.tokens;
  existing.inputTokens += usage.inputTokens;
  existing.cacheReadTokens += usage.cacheReadTokens;
  existing.outputTokens += usage.outputTokens;
  existing.turns += 1;
  days.set(dateKey, existing);
}

async function parseTranscriptFile(filePath: string, fallbackMs: number): Promise<ParsedSessionStats> {
  const days = new Map<string, DayBucketAccumulator>();
  let totalTokens = 0;

  let resultFallback: {
    dateKey: string;
    usage: { tokens: number; inputTokens: number; cacheReadTokens: number; outputTokens: number };
  } | null = null;

  const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      // Fast pre-check avoids JSON.parse on massive tool-output lines without token fields.
      if (!/token|"usage"/i.test(line)) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = readRecord(parsed);
      if (!entry) continue;

      if (entry.event === 'result') {
        const resultUsage = readRecord(readRecord(entry.result)?.usage);
        if (resultUsage) {
          const inputTokens = readNonNegativeNumber(resultUsage.input_tokens ?? resultUsage.inputTokens) ?? 0;
          const cacheReadTokens = readNonNegativeNumber(resultUsage.cache_read_tokens ?? resultUsage.cacheReadTokens) ?? 0;
          const outputTokens = readNonNegativeNumber(resultUsage.output_tokens ?? resultUsage.outputTokens) ?? 0;
          const explicitTotal = readNonNegativeNumber(resultUsage.total_tokens ?? resultUsage.totalTokens);
          const sum = inputTokens + cacheReadTokens + outputTokens;
          const tokens = explicitTotal !== null ? Math.max(explicitTotal, sum) : sum;
          if (tokens > 0) {
            resultFallback = {
              dateKey: toUtcDateKey(entry.created_at ?? entry.timestamp, fallbackMs),
              usage: { tokens, inputTokens, cacheReadTokens, outputTokens },
            };
          }
        }
        continue;
      }

      const usage = extractStepTokenUsage(entry);
      if (!usage) continue;
      const dateKey = toUtcDateKey(entry.created_at ?? entry.timestamp, fallbackMs);
      addToAccumulator(days, dateKey, usage);
      totalTokens += usage.tokens;
    }
  } finally {
    lines.close();
    stream.destroy();
  }

  if (totalTokens === 0 && resultFallback) {
    addToAccumulator(days, resultFallback.dateKey, resultFallback.usage);
    totalTokens = resultFallback.usage.tokens;
  }

  return { days, totalTokens };
}

async function parseTokenUsageFallback(filePath: string, fallbackMs: number): Promise<ParsedSessionStats | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = readRecord(JSON.parse(raw));
    if (!parsed) return null;

    const cumulative = readRecord(parsed.cumulative);
    const source = cumulative ?? parsed;
    const inputTokens = readNonNegativeNumber(source.inputTokens ?? source.input_tokens) ?? 0;
    const outputTokens = readNonNegativeNumber(source.outputTokens ?? source.output_tokens) ?? 0;
    const used = readNonNegativeNumber(source.used) ?? inputTokens + outputTokens;
    const cacheReadTokens = Math.max(0, used - inputTokens - outputTokens);
    if (used <= 0) return null;

    const days = new Map<string, DayBucketAccumulator>();
    const dateKey = toUtcDateKey(undefined, fallbackMs);
    addToAccumulator(days, dateKey, {
      tokens: used,
      inputTokens,
      cacheReadTokens,
      outputTokens,
    });
    return { days, totalTokens: used };
  } catch {
    return null;
  }
}

function computeStreaks(activeDates: Set<string>, todayUtcStartMs: number): {
  currentStreakDays: number;
  longestStreakDays: number;
} {
  let currentStreakDays = 0;
  let cursorMs = todayUtcStartMs;
  while (activeDates.has(new Date(cursorMs).toISOString().slice(0, 10))) {
    currentStreakDays += 1;
    cursorMs -= 86_400_000;
  }

  const sortedDates = [...activeDates].sort();
  let longestStreakDays = 0;
  let run = 0;
  let prevMs: number | null = null;

  for (const dateKey of sortedDates) {
    const ms = Date.parse(`${dateKey}T00:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    if (prevMs !== null && ms - prevMs === 86_400_000) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreakDays) {
      longestStreakDays = run;
    }
    prevMs = ms;
  }

  return { currentStreakDays, longestStreakDays };
}

export class AntigravityActivityReader {
  private readonly brainRoots: string[];
  private readonly now: () => number;
  private readonly fileCache = new Map<string, CachedSessionFile>();

  constructor(options: ActivityReaderOptions = {}) {
    this.brainRoots =
      options.brainRoots ??
      resolveAntigravityBrainRoots({ env: options.env, homeDir: options.homeDir });
    this.now = options.now ?? Date.now;
  }

  async getActivity(requestedDays = 30): Promise<ActivityData> {
    const safeDays = Math.min(Math.max(Math.trunc(requestedDays || 30), 1), 365);
    const nowMs = this.now();
    const today = new Date(nowMs);
    const todayStartMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());

    const dailyTotals = new Map<
      string,
      {
        tokens: number;
        inputTokens: number;
        cacheReadTokens: number;
        outputTokens: number;
        sessions: Set<string>;
        turns: number;
      }
    >();

    const seenSessionIds = new Set<string>();
    const activeFiles = new Set<string>();
    let countedSessions = 0;

    for (const root of this.brainRoots) {
      let entries: fs.Dirent[];
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const sessionId = entry.name;
        if (seenSessionIds.has(sessionId)) continue;

        const sessionDir = path.join(root, sessionId);
        const transcriptPath = path.join(sessionDir, '.system_generated', 'logs', 'transcript.jsonl');
        const tokenUsagePath = path.join(sessionDir, 'token_usage.json');

        let stats: ParsedSessionStats | null = null;
        try {
          const fileStat = await stat(transcriptPath);
          activeFiles.add(transcriptPath);
          stats = await this.readCachedTranscript(transcriptPath, fileStat.size, fileStat.mtimeMs);
        } catch {
          // No transcript.jsonl in this root; try token_usage.json fallback below.
        }

        if (!stats || stats.totalTokens === 0) {
          try {
            const fallbackStat = await stat(tokenUsagePath);
            activeFiles.add(tokenUsagePath);
            const fallback = await this.readCachedFallback(
              tokenUsagePath,
              fallbackStat.size,
              fallbackStat.mtimeMs,
            );
            if (fallback && fallback.totalTokens > 0) {
              stats = fallback;
            }
          } catch {
            // No token_usage.json either.
          }
        }

        if (!stats || stats.totalTokens === 0) {
          continue;
        }

        seenSessionIds.add(sessionId);
        countedSessions += 1;

        for (const [dateKey, dayStats] of stats.days) {
          const aggregate = dailyTotals.get(dateKey) ?? {
            tokens: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            sessions: new Set<string>(),
            turns: 0,
          };
          aggregate.tokens += dayStats.tokens;
          aggregate.inputTokens += dayStats.inputTokens;
          aggregate.cacheReadTokens += dayStats.cacheReadTokens;
          aggregate.outputTokens += dayStats.outputTokens;
          aggregate.sessions.add(sessionId);
          aggregate.turns += dayStats.turns;
          dailyTotals.set(dateKey, aggregate);
        }
      }
    }

    // Evict removed files from the mtime cache so memory stays bounded.
    for (const cachedPath of this.fileCache.keys()) {
      if (!activeFiles.has(cachedPath)) {
        this.fileCache.delete(cachedPath);
      }
    }

    const daily: DailyTokenActivity[] = [];
    const recentSessionIds = new Set<string>();
    let totalTokens = 0;
    let totalInputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalOutputTokens = 0;
    let recentTurns = 0;

    for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
      const dateKey = new Date(todayStartMs - offset * 86_400_000).toISOString().slice(0, 10);
      const bucket = dailyTotals.get(dateKey);
      const tokens = bucket?.tokens ?? 0;
      const inputTokens = bucket?.inputTokens ?? 0;
      const cacheReadTokens = bucket?.cacheReadTokens ?? 0;
      const outputTokens = bucket?.outputTokens ?? 0;
      const turns = bucket?.turns ?? 0;

      if (bucket) {
        for (const id of bucket.sessions) recentSessionIds.add(id);
      }

      totalTokens += tokens;
      totalInputTokens += inputTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalOutputTokens += outputTokens;
      recentTurns += turns;

      daily.push({
        date: dateKey,
        tokens,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        sessions: bucket?.sessions.size ?? 0,
        turns,
      });
    }

    let lifetimeTokens = 0;
    let lifetimeInputTokens = 0;
    let lifetimeCacheReadTokens = 0;
    let lifetimeOutputTokens = 0;
    let peakDailyTokens = 0;
    let peakDate: string | null = null;
    const activeDates = new Set<string>();

    for (const [dateKey, bucket] of dailyTotals) {
      lifetimeTokens += bucket.tokens;
      lifetimeInputTokens += bucket.inputTokens;
      lifetimeCacheReadTokens += bucket.cacheReadTokens;
      lifetimeOutputTokens += bucket.outputTokens;
      if (bucket.tokens > 0) {
        activeDates.add(dateKey);
      }
      if (bucket.tokens > peakDailyTokens || (bucket.tokens === peakDailyTokens && bucket.tokens > 0 && (!peakDate || dateKey > peakDate))) {
        peakDailyTokens = bucket.tokens;
        peakDate = dateKey;
      }
    }

    const { currentStreakDays, longestStreakDays } = computeStreaks(activeDates, todayStartMs);

    return {
      days: safeDays,
      updatedAt: new Date(nowMs).toISOString(),
      totalTokens,
      totalInputTokens,
      totalCacheReadTokens,
      totalOutputTokens,
      daily,
      summary: {
        lifetimeTokens,
        lifetimeInputTokens,
        lifetimeCacheReadTokens,
        lifetimeOutputTokens,
        peakDailyTokens,
        peakDate,
        currentStreakDays,
        longestStreakDays,
        activeDays: activeDates.size,
        sessionCount: countedSessions,
        recentSessionCount: recentSessionIds.size,
        recentTurns,
      },
    };
  }

  private async readCachedTranscript(
    filePath: string,
    size: number,
    mtimeMs: number,
  ): Promise<ParsedSessionStats> {
    const cached = this.fileCache.get(filePath);
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
      return cached.stats;
    }
    const stats = await parseTranscriptFile(filePath, mtimeMs);
    this.fileCache.set(filePath, { size, mtimeMs, stats });
    return stats;
  }

  private async readCachedFallback(
    filePath: string,
    size: number,
    mtimeMs: number,
  ): Promise<ParsedSessionStats | null> {
    const cached = this.fileCache.get(filePath);
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
      return cached.stats;
    }
    const stats = await parseTokenUsageFallback(filePath, mtimeMs);
    if (stats) {
      this.fileCache.set(filePath, { size, mtimeMs, stats });
    }
    return stats;
  }
}
