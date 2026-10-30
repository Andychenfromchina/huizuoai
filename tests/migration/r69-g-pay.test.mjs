// G-PAY (UR-02, paid half): a lost response after acceptance, a timeout, a 429 or a 5xx at Ark create, status or
// download is recovered automatically. Exactly one Ark task and one charge per job; the job keeps the original task ID.
// Source tier, offline (static: the r6 snapshot lacks executor.js and the durable Ark service, so the paid path cannot
// be called here). The behavioural gate is the harness tier: gates-r69.mjs G-PAY drives the 12 PAY_CASES through the
// mock Ark (lib/mock-server.mjs faults.arkPlan) and judges arkLedger() with judgePay (r69/lib/judges.mjs).
//
// Depends on (R68 hot files): app/agent-host/lib/{pipelines,error-catalog}.mjs; core/packages/settings/video-settings/
//   src/{engine,types}; the paid path module is chat C's (R69-PAID-PATH-CONTRACT.md; executor.js, missing from r6).
//
// RED today (r6): an UNCERTAIN or UNKNOWN code stops the job with retryable:false (pipelines.mjs:2449-2475 attention());
//   a failed status read stops collection at once (pipelines.mjs:1831); the provider error contract has no retryable
//   class, only 400/401/403/422 (types.ts:1265-1270).
// These source checks are necessary, not sufficient: code can be moved past them. The proof is the harness tier.
// GREEN after R69: transient faults are retried on the original task after check-the-original; the task ID is kept.
// Kept (GREEN today and after): an uncertain create is only queried, never re-POSTed blindly; resume reads the original.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceGiven, read, exists, SOURCE } from './helpers/r69-gates-source.mjs';
import { R69_KEPT, matchLines, codeLines, mustBody, codeOnly, lineAt } from './helpers/r69-gates-invariants.mjs';

test('the source tree is present', () => assert.ok(sourceGiven, `no source at ${SOURCE}; set R69_SOURCE_ROOT`));
const PIPE = 'app/agent-host/lib/pipelines.mjs';
const TYPES = 'core/packages/settings/video-settings/src/types.ts';
// Read lazily inside each test: with no source root (or a moved file) read() throws, so no check passes vacuously.
let cached; const P = () => (cached ??= read(PIPE));

test('an UNCERTAIN or UNKNOWN paid outcome is checked against the original and continued, not a final stop', () => {
  const pipe = P();
  const body = mustBody(pipe, 'attention', PIPE); // renamed or moved: the test fails, it never passes by absence
  const m = /UNCERTAIN\|UNKNOWN[\s\S]{0,400}?retryable:\s*[\w$]+\s*\?\s*false/.exec(codeOnly(body));
  assert.ok(!m, `${PIPE}:${m ? lineAt(pipe, pipe.indexOf(body) + m.index) : '?'}: an UNCERTAIN/UNKNOWN code is a must-stop with retryable:false; `
    + 'R69 checks the original task and then continues it (status, download) or resubmits only when the original is confirmed absent');
});
test('a 429, 5xx or timeout while reading the original task is retried, not the end of collection', () => {
  const pipe = P();
  const body = mustBody(pipe, 'collect', PIPE);
  const m = /if\s*\(\s*!\s*[\w$]+\.ok\s*\)\s*return\s+attention\([^)]*retryable:\s*false/.exec(codeOnly(body));
  assert.ok(!m, `${PIPE}:${m ? lineAt(pipe, pipe.indexOf(body) + m.index) : '?'}: any failed status read ends the job in NEEDS_ATTENTION (retryable:false)`);
});
test('provider final rejection and retryable submission facts match the actual producer and validator', () => {
  const types = read(TYPES), at = types.indexOf('providerError?:');
  assert.ok(at >= 0);
  const block = types.slice(at, types.indexOf('} | null;', at));
  assert.match(block, /retryable:\s*false/);
  assert.doesNotMatch(block, /retryable:\s*(boolean|true)|429|500|502|503|504/);
  const submission = types.slice(types.indexOf('export interface GenerationSubmission'), types.indexOf('export interface GenerationCostJob'));
  assert.match(submission, /RATE_LIMITED/); assert.match(submission, /httpStatus:\s*number/);
  const validator = read('app/input/packages/dsh-delivery-results/lib/generation-status.js');
  assert.match(validator, /SUBMISSION_OUTCOMES[\s\S]*RATE_LIMITED/);
  assert.match(validator, /rejected\.retryable!==false/);
  const producer = read('app/input/packages/dsh-ark-generation/lib/durable-generation.mjs');
  assert.match(producer, /sd_provider_outcome==='REJECTED'\?\{providerError\}/);
  assert.match(producer, /submissionView\(r\)/);
});
// The job keeping the original task ID is behavioural (the durable ledger's task_id after a lost create): the harness
// tier's G-PAY judges it on the mock Ark ledger.
for (const inv of R69_KEPT.filter((x) => ['check-the-original', 'resume-reads-original'].includes(x.id))) {
  test(`kept: ${inv.why} (${inv.id})`, () => {
    assert.ok(inv.files.filter(exists).some((f) => codeLines(read(f), inv.re, f).length), `${inv.ur}: gone from ${inv.files.join(', ')} (comments do not count)`);
  });
}
test('kept: a provider rejection (CREATE_REJECTED) is not resubmitted blindly by the Host', () => {
  const pipe = P();
  // UR-15 hands a rejection to UR-02: after check-the-original the plan may be fitted again and submitted once, under the
  // same job. What must never return is an unconditional second Create on the same failure path.
  const body = mustBody(pipe, 'collect', PIPE);
  assert.doesNotMatch(body, /CREATE_REJECTED[^\n]*ark_generation_(submit|create)/);
});
