import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AntigravityActivityReader } from './activity.js';

async function writeSessionTranscript(brainRoot: string, sessionId: string, lines: string[]): Promise<string> {
  const dir = path.join(brainRoot, sessionId, '.system_generated', 'logs');
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, 'transcript.jsonl');
  await fs.writeFile(filePath, `${lines.join('\n')}\n`, 'utf8');
  return filePath;
}

test('AntigravityActivityReader aggregates local transcript tokens, zero-fills window, and computes streaks', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ag-activity-'));
  try {
    const primaryBrain = path.join(tmpDir, 'primary-brain');
    const secondaryBrain = path.join(tmpDir, 'secondary-brain');

    await writeSessionTranscript(primaryBrain, 'session-1', [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-12-06T09:00:00Z',
        content: 'should never be exposed',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-06T09:00:05Z',
        input_tokens: 1000,
        cache_read_tokens: 500,
        output_tokens: 200,
      }),
      'not-valid-json-line',
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-07T10:00:00Z',
        input_tokens: 2000,
        cache_read_tokens: 3000,
        output_tokens: 500,
      }),
    ]);

    await writeSessionTranscript(primaryBrain, 'session-2', [
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T08:30:00Z',
        input_tokens: 4000,
        cache_read_tokens: 6000,
        output_tokens: 1000,
      }),
    ]);

    // Duplicate session-2 in secondary root should be ignored (no double count).
    await writeSessionTranscript(secondaryBrain, 'session-2', [
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-08T08:30:00Z',
        input_tokens: 999999,
        cache_read_tokens: 0,
        output_tokens: 0,
      }),
    ]);

    // Session with only token_usage.json fallback.
    const fallbackDir = path.join(primaryBrain, 'session-fallback');
    await fs.mkdir(fallbackDir, { recursive: true });
    const fallbackPath = path.join(fallbackDir, 'token_usage.json');
    await fs.writeFile(
      fallbackPath,
      JSON.stringify({
        used: 300,
        cumulative: { used: 1200, inputTokens: 800, outputTokens: 100 },
      }),
      'utf8',
    );
    const oldDate = new Date('2026-11-01T12:00:00Z');
    await fs.utimes(fallbackPath, oldDate, oldDate);

    const reader = new AntigravityActivityReader({
      brainRoots: [primaryBrain, secondaryBrain],
      now: () => Date.parse('2026-12-08T12:00:00Z'),
    });

    const activity = await reader.getActivity(5);
    assert.equal(activity.days, 5);
    assert.deepEqual(
      activity.daily.map((d) => ({ date: d.date, tokens: d.tokens })),
      [
        { date: '2026-12-04', tokens: 0 },
        { date: '2026-12-05', tokens: 0 },
        { date: '2026-12-06', tokens: 1700 },
        { date: '2026-12-07', tokens: 5500 },
        { date: '2026-12-08', tokens: 11000 },
      ],
    );
    assert.equal(activity.totalTokens, 18200);
    assert.equal(activity.totalInputTokens, 7000);
    assert.equal(activity.totalCacheReadTokens, 9500);
    assert.equal(activity.totalOutputTokens, 1700);
    assert.equal(activity.summary.lifetimeTokens, 19400);
    assert.equal(activity.summary.peakDailyTokens, 11000);
    assert.equal(activity.summary.peakDate, '2026-12-08');
    assert.equal(activity.summary.currentStreakDays, 3);
    assert.equal(activity.summary.longestStreakDays, 3);
    assert.equal(activity.summary.sessionCount, 3);
    assert.equal(activity.summary.recentSessionCount, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('AntigravityActivityReader returns clean zero-filled series when brain directories are missing', async () => {
  const reader = new AntigravityActivityReader({
    brainRoots: ['/nonexistent/antigravity-brain-test-dir'],
    now: () => Date.parse('2026-12-08T12:00:00Z'),
  });
  const activity = await reader.getActivity(7);
  assert.equal(activity.days, 7);
  assert.equal(activity.totalTokens, 0);
  assert.equal(activity.daily.length, 7);
  assert.equal(activity.summary.sessionCount, 0);
  assert.equal(activity.summary.peakDate, null);
});
