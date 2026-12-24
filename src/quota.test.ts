import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyAgyError,
  normalizeQuotaPayload,
  parseRemainingFraction,
  sanitizeErrorMessage,
} from './quota.js';

const NOW = Date.parse('2026-12-08T12:00:00Z');

test('normalizeQuotaPayload parses normal Gemini and Claude/GPT model groups and windows', () => {
  const result = normalizeQuotaPayload(
    {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          description: 'Group quota rules',
          groups: [
            {
              name: 'Gemini Models',
              description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  description: 'You have used some of your weekly limit.',
                  window: 'weekly',
                  remaining_fraction: 0.995,
                  reset_time: '2026-12-14T12:15:25Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  description: 'You have used some of your 5-hour limit.',
                  window: '5h',
                  remaining_fraction: 0.982,
                  reset_time: '2026-12-08T16:42:18Z',
                },
              ],
            },
            {
              name: 'Claude and GPT models',
              description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(result.ok, true);
  assert.equal(result.quota.groups.length, 2);
  assert.equal(result.quota.groups[0]?.name, 'Gemini Models');
  assert.equal(result.quota.groups[0]?.buckets[0]?.remainingFraction, 0.995);
  assert.equal(result.quota.groups[0]?.buckets[0]?.remainingPercent, 99.5);
  assert.equal(result.quota.groups[0]?.buckets[1]?.remainingFraction, 0.982);
  assert.equal(result.quota.groups[0]?.buckets[1]?.remainingPercent, 98.2);
  assert.deepEqual(result.quota.groups[0]?.buckets[1]?.missingFields, []);
  assert.equal(result.quota.groups[1]?.name, 'Claude and GPT models');
  // Epoch-0 placeholder on an untouched 100% bucket normalizes to null without missing_fields.
  assert.equal(result.quota.groups[1]?.buckets[0]?.resetTime, null);
  assert.deepEqual(result.quota.groups[1]?.buckets[0]?.missingFields, []);
  assert.equal(result.quota.updatedAt, '2026-12-08T12:00:00.000Z');
});

test('normalizeQuotaPayload preserves raw remaining_fraction precision without premature rounding', () => {
  const result = normalizeQuotaPayload(
    {
      status: 'SUCCESS',
      response: 'Gemini Models\tWeekly Limit Remaining\t95%\t2026-12-31T15:11:34Z\nGemini Models\tFive Hour Limit Remaining\t1%\t2026-12-24T20:34:07Z',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.9469022154808044,
                  reset_time: '2026-12-31T15:11:34Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.006505088414996862,
                  reset_time: '2026-12-24T20:34:07Z',
                },
                {
                  id: 'gemini-tiny',
                  name: 'Tiny Limit Remaining',
                  window: 'custom',
                  remaining_fraction: 0.0000004,
                  reset_time: '2026-12-24T20:34:07Z',
                },
                {
                  id: 'gemini-near-full',
                  name: 'Near Full Remaining',
                  window: 'custom2',
                  remaining_fraction: 0.9999999,
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(result.ok, true);
  const buckets = result.quota.groups[0]?.buckets ?? [];
  assert.equal(buckets[0]?.remainingFraction, 0.9469022154808044);
  assert.equal(buckets[1]?.remainingFraction, 0.006505088414996862);
  assert.equal(buckets[2]?.remainingFraction, 0.0000004);
  assert.equal(buckets[3]?.remainingFraction, 0.9999999);
  // Near-full (< 1) without reset_time is NOT treated as an untouched 100% bucket.
  assert.ok(buckets[3]?.missingFields.includes('reset_time'));
});

test('normalizeQuotaPayload treats omitted or epoch-0 reset_time on 100% buckets as untimed, not missing', () => {
  const result = normalizeQuotaPayload(
    {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                },
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1,
                  reset_time: '1970-01-01T00:00:00Z',
                },
              ],
            },
            {
              name: 'Consumed Missing Reset Group',
              buckets: [
                {
                  id: 'consumed-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.95,
                },
                {
                  id: 'full-malformed',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 1,
                  reset_time: 'not-a-date',
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(result.ok, true);
  const fullGroup = result.quota.groups[0];
  assert.equal(fullGroup?.buckets[0]?.remainingFraction, 1);
  assert.equal(fullGroup?.buckets[0]?.resetTime, null);
  assert.deepEqual(fullGroup?.buckets[0]?.missingFields, []);
  assert.equal(fullGroup?.buckets[1]?.remainingFraction, 1);
  assert.equal(fullGroup?.buckets[1]?.resetTime, null);
  assert.deepEqual(fullGroup?.buckets[1]?.missingFields, []);

  const warnGroup = result.quota.groups[1];
  assert.ok(warnGroup?.buckets[0]?.missingFields.includes('reset_time'));
  assert.ok(warnGroup?.buckets[1]?.missingFields.includes('reset_time'));
});

test('normalizeQuotaPayload preserves genuine 0% without marking remaining_fraction missing', () => {
  const result = normalizeQuotaPayload(
    {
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
                  remaining_fraction: 0,
                  reset_time: '2026-12-08T16:00:00Z',
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(result.ok, true);
  const bucket = result.quota.groups[0]?.buckets[0];
  assert.equal(bucket?.remainingFraction, 0);
  assert.equal(bucket?.remainingPercent, 0);
  assert.deepEqual(bucket?.missingFields, []);
});

test('normalizeQuotaPayload keeps missing or invalid numeric fields as null instead of coercing to 0% or 100%', () => {
  assert.equal(parseRemainingFraction(undefined), null);
  assert.equal(parseRemainingFraction(null), null);
  assert.equal(parseRemainingFraction(''), null);
  assert.equal(parseRemainingFraction('   '), null);
  assert.equal(parseRemainingFraction('not-a-number'), null);
  assert.equal(parseRemainingFraction(false), null);
  assert.equal(parseRemainingFraction(true), null);
  assert.equal(parseRemainingFraction(Number.NaN), null);
  assert.equal(parseRemainingFraction(Number.POSITIVE_INFINITY), null);
  assert.equal(parseRemainingFraction(Number.NEGATIVE_INFINITY), null);
  assert.equal(parseRemainingFraction(-0.0001), null);
  assert.equal(parseRemainingFraction(-1), null);
  assert.equal(parseRemainingFraction(1.0001), null);
  assert.equal(parseRemainingFraction(100), null);
  assert.equal(parseRemainingFraction(0), 0);
  assert.equal(Object.is(parseRemainingFraction(-0), 0), true);
  assert.equal(parseRemainingFraction('0'), 0);
  assert.equal(parseRemainingFraction('0.006505088414996862'), 0.006505088414996862);
  assert.equal(parseRemainingFraction(1), 1);

  const result = normalizeQuotaPayload(
    {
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
                  window: '5h',
                  remaining_fraction: null,
                  reset_time: 'not-a-date',
                },
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                },
                {
                  id: 'gemini-invalid-neg',
                  name: 'Invalid Negative',
                  window: 'custom',
                  remaining_fraction: -0.25,
                  reset_time: '2026-12-08T16:00:00Z',
                },
                {
                  id: 'gemini-invalid-over',
                  name: 'Invalid Over One',
                  window: 'custom',
                  remaining_fraction: 1.5,
                  reset_time: '2026-12-08T16:00:00Z',
                },
                {
                  id: 'gemini-invalid-str',
                  name: 'Invalid String',
                  window: 'custom',
                  remaining_fraction: 'oops',
                  reset_time: '2026-12-08T16:00:00Z',
                },
              ],
            },
            {
              name: 'Empty Group',
              buckets: [],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(result.ok, true);
  const firstBucket = result.quota.groups[0]?.buckets[0];
  assert.equal(firstBucket?.remainingFraction, null);
  assert.equal(firstBucket?.remainingPercent, null);
  assert.equal(firstBucket?.resetTime, null);
  assert.ok(firstBucket?.missingFields.includes('remaining_fraction'));
  assert.ok(firstBucket?.missingFields.includes('reset_time'));
  assert.ok(firstBucket?.missingFields.includes('name'));
  assert.equal(firstBucket?.invalidFields?.includes('remaining_fraction') ?? false, false);
  assert.ok(firstBucket?.invalidFields?.includes('reset_time'));

  const secondBucket = result.quota.groups[0]?.buckets[1];
  assert.equal(secondBucket?.remainingFraction, null);
  assert.equal(secondBucket?.remainingPercent, null);
  assert.equal(secondBucket?.resetTime, null);
  assert.equal(secondBucket?.invalidFields, undefined);

  const invalidBuckets = (result.quota.groups[0]?.buckets ?? []).slice(2, 5);
  assert.equal(invalidBuckets.length, 3);
  for (const invalidBucket of invalidBuckets) {
    assert.equal(invalidBucket.remainingFraction, null);
    assert.equal(invalidBucket.remainingPercent, null);
    assert.equal(invalidBucket.missingFields.includes('remaining_fraction'), true);
    assert.equal(invalidBucket.invalidFields?.includes('remaining_fraction'), true);
  }

  assert.equal(result.quota.groups[1]?.name, 'Empty Group');
  assert.deepEqual(result.quota.groups[1]?.buckets, []);
  assert.ok(result.quota.groups[1]?.missingFields.includes('buckets'));
});

test('normalizeQuotaPayload omits name from missingFields only for disabled buckets with derivable window', () => {
  const result = normalizeQuotaPayload(
    {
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
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-5h',
                  window: '5h',
                  disabled: true,
                  reset_time: '2030-01-01T00:00:00Z',
                },
                {
                  id: 'gemini-weekly-enabled-nameless',
                  window: 'weekly',
                  remaining_fraction: 0.75,
                  reset_time: '2030-01-01T00:00:00Z',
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
                  id: 'future-unrecognizable-no-window',
                  disabled: true,
                },
                {
                  id: 'future-unrecognizable-unknown-window',
                  window: 'unknown',
                  disabled: true,
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );

  assert.equal(result.ok, true);

  // Claude/GPT disabled 5h bucket without name/description/remaining_fraction/reset_time
  const claude5h = result.quota.groups[0]?.buckets[1];
  assert.equal(claude5h?.disabled, true);
  assert.equal(claude5h?.name, null);
  assert.equal(claude5h?.remainingFraction, null);
  assert.equal(claude5h?.resetTime, null);
  assert.deepEqual(claude5h?.missingFields, []);

  // Gemini disabled 5h keeps valid reset_time and has no missingFields; enabled nameless weekly flags missing name
  const gemini5h = result.quota.groups[1]?.buckets[0];
  assert.equal(gemini5h?.disabled, true);
  assert.equal(gemini5h?.resetTime, '2030-01-01T00:00:00Z');
  assert.deepEqual(gemini5h?.missingFields, []);
  const geminiWeeklyEnabled = result.quota.groups[1]?.buckets[1];
  assert.ok(geminiWeeklyEnabled?.missingFields.includes('name'));

  // Future dynamic derivable window is clean; missing or 'unknown' window without name flags missingFields
  const futureBuckets = result.quota.groups[2]?.buckets ?? [];
  assert.deepEqual(futureBuckets[0]?.missingFields, []);
  assert.ok(futureBuckets[1]?.missingFields.includes('window'));
  assert.ok(futureBuckets[1]?.missingFields.includes('name'));
  assert.ok(futureBuckets[2]?.missingFields.includes('name'));
});

test('normalizeQuotaPayload returns EMPTY_QUOTA when groups are absent or empty', () => {
  const empty = normalizeQuotaPayload({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }, NOW);
  assert.equal(empty.ok, false);
  assert.equal(empty.errorCode, 'EMPTY_QUOTA');

  const missingData = normalizeQuotaPayload({ status: 'SUCCESS' }, NOW);
  assert.equal(missingData.ok, false);
  assert.equal(missingData.errorCode, 'EMPTY_QUOTA');
});

test('normalizeQuotaPayload detects NOT_LOGGED_IN error status or text', () => {
  const unauthStatus = normalizeQuotaPayload(
    { status: 'ERROR', error: 'Authentication required: please log in using agy' },
    NOW,
  );
  assert.equal(unauthStatus.ok, false);
  assert.equal(unauthStatus.errorCode, 'NOT_LOGGED_IN');

  const unauthText = normalizeQuotaPayload(
    { status: 'SUCCESS', response: 'Not logged in. Run `agy` to log in.' },
    NOW,
  );
  assert.equal(unauthText.ok, false);
  assert.equal(unauthText.errorCode, 'NOT_LOGGED_IN');
});

test('normalizeQuotaPayload parses read-only banked resets from structured payload and text fallback', () => {
  const structured = normalizeQuotaPayload(
    {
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
                  remaining_fraction: 0.2,
                  reset_time: '2026-12-08T15:00:00Z',
                },
              ],
            },
          ],
          banked_resets: [
            { reset_id: 'r1', provider: 'Gemini Models', expires_at: '2026-12-30T00:00:00Z' },
            { reset_id: 'r2', provider: 'Gemini Models', is_claimed: true },
          ],
        },
      },
    },
    NOW,
  );
  assert.equal(structured.ok, true);
  assert.equal(structured.quota.resetCredits?.credits.length, 2);
  assert.equal(structured.quota.resetCredits?.credits[0]?.available, true);
  assert.equal(structured.quota.resetCredits?.credits[1]?.available, false);

  const fallbackText = normalizeQuotaPayload(
    {
      status: 'SUCCESS',
      response: '2 banked Gemini Models available (expires Dec 20, 2026)',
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
                  remaining_fraction: 0.4,
                  reset_time: '2026-12-08T15:00:00Z',
                },
              ],
            },
          ],
        },
      },
    },
    NOW,
  );
  assert.equal(fallbackText.ok, true);
  assert.equal(fallbackText.quota.resetCredits?.credits[0]?.remaining, 2);
});

test('classifyAgyError classifies timeout, missing CLI, not logged in, and redacts credentials', () => {
  const timeoutErr = classifyAgyError({ killed: true, signal: 'SIGTERM', message: 'Command failed' });
  assert.equal(timeoutErr.errorCode, 'TIMEOUT');

  const missingCli = classifyAgyError({ code: 'ENOENT', message: 'spawn agy ENOENT' });
  assert.equal(missingCli.errorCode, 'CLI_NOT_FOUND');

  const notLoggedIn = classifyAgyError({ stderr: 'Error: no valid credentials found, OAuth login required' });
  assert.equal(notLoggedIn.errorCode, 'NOT_LOGGED_IN');

  const leaked = sanitizeErrorMessage(
    'Failed with Authorization: Bearer secret-abc-123 ya29.a0AfH6SM_token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456 refresh_token=supersecret',
  );
  assert.equal(leaked.includes('secret-abc-123'), false);
  assert.equal(leaked.includes('ya29.'), false);
  assert.equal(leaked.includes('eyJhbGci'), false);
  assert.equal(leaked.includes('supersecret'), false);
});
