import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizePublicationRows } from '../../app/input/packages/dsh-delivery-results/lib/publication-status.js';

const row = (over) => ({ platform: 'kuaishou', account: 'acct-1', rootIntentId: 'root-a', intentId: 'intent-a',
  videoSha256: 'sha-a', status: 'NOT_SUBMITTED', at: '2026-12-05T10:00:00.000Z', ...over });

test('§05/T11: a submission of one work never reaches another work', () => {
  const rows = summarizePublicationRows([
    row({ status: 'SUBMITTED' }),
    row({ rootIntentId: 'root-b', intentId: 'intent-b', videoSha256: 'sha-b' })
  ]);
  assert.equal(rows[0].submissionState, 'SUBMITTED');
  assert.equal(rows[1].submissionState, 'NOT_SUBMITTED');
});

test('§05/T11: the same work under another member account stays its own group', () => {
  const rows = summarizePublicationRows([row({ status: 'SUBMITTED' }), row({ account: 'acct-2' })]);
  assert.equal(rows[0].submissionState, 'SUBMITTED');
  assert.equal(rows[1].submissionState, 'NOT_SUBMITTED', 'another account must not inherit the submission');
});

test('§05: a row without a pinned video digest is never grouped into another submission', () => {
  const rows = summarizePublicationRows([row({ status: 'SUBMITTED' }), row({ videoSha256: undefined })]);
  assert.equal(rows[0].submissionState, 'SUBMITTED');
  assert.equal(rows[1].submissionState, 'UNKNOWN');
});

test('§05: one group keeps its own chronological facts', () => {
  const rows = summarizePublicationRows([
    row({ status: 'NOT_SUBMITTED', at: '2026-12-05T11:00:00.000Z' }),
    row({ status: 'SUBMITTED', at: '2026-12-05T09:00:00.000Z' })
  ]);
  assert.equal(rows[0].submissionState, 'SUBMITTED');
  assert.equal(rows[1].submissionState, 'SUBMITTED');
});
