import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateVisibleManagementEvidence } from '../../app/input/packages/dsh-platform-publish/lib/direct-human-publisher.js';
import { getPlatformRegistration } from '../../app/input/packages/dsh-platform-publish/lib/platform-registry.js';

const now = Date.parse('2026-11-01T07:00:00Z');
const workMatchText = '固定原作品描述';
function proof(platform) {
  const registration = getPlatformRegistration(platform), rowText = `处理中 ${workMatchText}`;
  return { schema_version: 'baishang-visible-management-evidence.v1', platform,
    proof_scope: 'SUBMITTED_PROCESSING_ROW', row_identity: null, match_count: 1, thumbnail_present: true,
    management_status: 'UNDER_REVIEW', source: 'POST_SUBMIT', row_text: rowText,
    row_text_sha256: createHash('sha256').update(rowText).digest('hex'), work_match_text: workMatchText,
    published_at_text: null, published_at_candidate_count: 0, observed_at: new Date(now).toISOString(),
    page_url: registration.origin + registration.managementPath,
    submission_correlation: { submitted_at: new Date(now - 1000).toISOString(), baseline_match_count: 0,
      baseline_negative_proof: true, timestamp_matches_submission: false, click_confirmed: true,
      baseline_inspection_complete: true, post_submit_inspection_complete: true } };
}
const validate = value => validateVisibleManagementEvidence(value,
  { platform: value.platform, workMatchText, source: value.source, now });
for (const platform of ['douyin', 'wechat_channels']) test(`${platform}: same-click processing proof is separate from publication or a fabricated timestamp`, () => {
  const result = validate(proof(platform));
  assert.ok(result); assert.equal(result.proof_scope, 'SUBMITTED_PROCESSING_ROW');
  assert.equal(result.management_status, 'UNDER_REVIEW'); assert.equal(result.published_at_text, null);
  assert.equal(result.row_identity, null);
});
for (const [name, change] of [
  ['published claim', p => { p.management_status = 'PUBLISHED'; }],
  ['status-only observation', p => { p.source = 'STATUS_READ'; }],
  ['preexisting match', p => { p.submission_correlation.baseline_match_count = 1; }],
  ['missing negative baseline', p => { p.submission_correlation.baseline_negative_proof = false; }],
  ['uncertain click', p => { p.submission_correlation.click_confirmed = false; }],
  ['incomplete baseline', p => { p.submission_correlation.baseline_inspection_complete = false; }],
  ['incomplete postcheck', p => { p.submission_correlation.post_submit_inspection_complete = false; }],
  ['date candidate present', p => { p.published_at_candidate_count = 1; }],
  ['multiple matches', p => { p.match_count = 2; }],
  ['missing thumbnail', p => { p.thumbnail_present = false; }],
  ['different work', p => { p.work_match_text = '其他作品'; }],
  ['changed row text', p => { p.row_text += ' changed'; }],
  ['old submit', p => { p.submission_correlation.submitted_at = new Date(now - 120001).toISOString(); }],
]) test(`processing proof rejects ${name}`, () => {
  const value = proof('wechat_channels'); change(value); assert.equal(validate(value), null);
});
