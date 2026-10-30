// Chat E, R69 UR-15: the generation duration is fitted at plan time to whole seconds inside the model's range
// (seedanceModelCapabilities, so the catalog's current range wins over any hard-coded value), never refused, and listed.
// Code under test (r6): dsh-ark-generation/lib/prepare.js compileGenerationSettings :57-87 (duration :67, validateSeedanceSpec
//   :71), prepare :245-249, assertHumanGenerationRequirements :163-165 (TASK_DURATION_MISMATCH); seedance-catalog.js
//   validateSeedanceSpec :167 (whole seconds, min..max). Interface agreed with chat C (R69-PAID-PATH-CONTRACT.md):
//   compileGenerationSettings(...).adaptations and the receipt's adaptations carry {subject:'duration', requested, fitted, reasons}.
// R68 files depended on: none. RED on r6: API_PARAMETER_UNSUPPORTED (settings.duration_seconds). GREEN: fitted and listed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCE_SKIP, lib } from './helpers/r69-media-source.mjs';
import { makePreparer, providerBinding, MODEL_20, MODEL_25 } from './helpers/r69-media-preparer.mjs';
const skip = SOURCE_SKIP;

async function planned(seconds, model = MODEL_20) {
  const { compileGenerationSettings } = await import(lib('prepare.js'));
  return compileGenerationSettings({ taskId: 'task-1', version: 'V1', providerBinding: providerBinding(model),
    generation: { duration: { mode: 'fixed', seconds }, roles: [], references: [], shots: [] } });
}
const durationOf = list => (list ?? []).find(a => a.subject === 'duration');
for (const [seconds, model, fitted, reason] of [[12.5, MODEL_20, 13, 'DURATION_NOT_WHOLE_SECONDS'], [20, MODEL_20, 15, 'DURATION_ABOVE_MODEL_MAX'],
  [2, MODEL_20, 4, 'DURATION_BELOW_MODEL_MIN'], [31, MODEL_25, 30, 'DURATION_ABOVE_MODEL_MAX'], [15.4, MODEL_20, 15, 'DURATION_NOT_WHOLE_SECONDS']]) {
  test(`UR-15 plan: ${seconds} s on Seedance ${model === MODEL_20 ? "2.0" : "2.5"} becomes ${fitted} s and is listed`, { skip }, async () => {
    const b = await planned(seconds, model);                                   // r6: throws API_PARAMETER_UNSUPPORTED
    assert.equal(b.args.settings.duration_seconds, fitted);
    const a = durationOf(b.adaptations);
    assert.ok(a, 'no duration adaptation for the report');
    assert.deepEqual([a.requested, a.fitted, a.reasons.includes(reason)], [seconds, fitted, true]);
  });
}
test('UR-15 prepare: the member said 「12.5秒」; the job is 13 s, the stated duration is not a mismatch, and it is listed', { skip }, async () => {
  const p = await makePreparer(), prep = await p.prepare({ duration: 12.5, text: '用大陈生成12.5秒视频' });   // r6: API_PARAMETER_UNSUPPORTED
  assert.equal(prep.job.settings.duration_seconds, 13);
  const a = durationOf(prep.result.adaptations);
  assert.ok(a && a.requested === 12.5 && a.fitted === 13, JSON.stringify(prep.result.adaptations));
  assert.deepEqual(prep.job.media_fit?.duration, { requested: 12.5, fitted: 13, reasons: ['DURATION_NOT_WHOLE_SECONDS'] });
});
test('GUARD (GREEN on r6, must stay): 15 s on 2.0 (the UR-27 sentence) is used as said, with nothing listed', { skip }, async () => {
  const b = await planned(15);
  assert.equal(b.args.settings.duration_seconds, 15);
  assert.equal(durationOf(b.adaptations), undefined);
  const p = await makePreparer(), prep = await p.prepare({ duration: 15, text: '用大陈生成一段15秒的视频' });
  assert.equal(prep.job.settings.duration_seconds, 15);
});
test('GUARD (GREEN on r6, must stay): a different explicit duration than the plan is still TASK_DURATION_MISMATCH', { skip }, async () => {
  const p = await makePreparer();
  await assert.rejects(p.prepare({ duration: 10, text: '用大陈生成15秒视频' }), e => e.code === 'TASK_DURATION_MISMATCH');
});
