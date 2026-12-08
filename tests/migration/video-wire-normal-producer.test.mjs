import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceTypertGenerator } from '../../packages/typert/generator/lib/types/workspace.js';
import { stripR71VideoWire as stripR71 } from '../../tools/r71-video-wire.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const archiveDirectory = 'provenance';
const history = process.env.VIDEO_WIRE_HISTORY_ROOT || resolve(root, archiveDirectory);
const names = ['typert.host.js', 'typert.remote-client.js'];
const marker = "import { z } from 'zod'\n";
const sha = value => createHash('sha256').update(value).digest('hex');
const baseSha = 'e7b68d77ad6146e4e0699c6c873a8e463c29a20ad246a3544793b34e8daa2a82';
const finalSha = '9a073b25d23d70082716c4fcd384d02260e8411092788b3961a3020ea3129f9b';
const currentBaseSha = '8467a974b2cc0c7b61310af01553109a469dee20fd2c6829c01c4a8d2e8bf29b';
const currentFinalSha = '8b13592477183a3cf6a906926e0db4589ce26a61c9892c4e51fefdde8132ca85';
const currentR71FinalSha = '3863ba1741ba78e0920d47134d0fc577c274b8701660a30d507d81e3b0cf3333';
const split = text => {
  assert.equal(text.split(marker).length, 2);
  const start = text.indexOf(marker) + marker.length;
  const end = /^export /m.exec(text)?.index;
  assert.ok(end > start);
  return { prefix: text.slice(0, start), body: text.slice(start, end), suffix: text.slice(end) };
};

test('normal workspace video wire finalization retains strict two-face failure atomicity', async t => {
  // Use the existing normal host plugin selection and real generator in memory.
  // No repository output is generated or replaced by this test.
  const core = root;
  const generator = new WorkspaceTypertGenerator(core, { checkDiagnostics: false });
  const packages = [];
  for (const row of generator.discover(['host'])) {
    const exports = JSON.parse(await readFile(resolve(core, row.root, 'package.json'), 'utf8')).exports;
    if (exports && typeof exports === 'object' && !Array.isArray(exports)
      && ['./typert', './client/typert', './remote'].some(key => Object.hasOwn(exports, key))) packages.push(row.package);
  }
  const artifact = generator.generate(packages, ['host']).find(row => row.package === '@deepseek-ai/dsh-video-settings' && row.face === 'host');
  assert.ok(artifact?.remote);
  const generated = [artifact.js, artifact.remote.js];
  for (const text of generated) assert.match(text, /videoWorks(?:Request|Result)/u);
  const finalizationInput = await Promise.all(names.map(name => readFile(resolve(history, 'r71-wire-base', name), 'utf8')));
  assert.deepEqual(finalizationInput.map(sha), [
    'cfcf5c0d743561d5a6b3fd1e21cbb04f79f37e6823cdce062f5fbd7ea4a19cee',
    '7edf40b1eb5b3332a17a68441402370a28f631b1c2eba8d05c4168887751b2b6',
  ]);
  assert.deepEqual(finalizationInput.map(text => sha(split(text).body)), [currentBaseSha, currentBaseSha]);
  const script = await readFile(resolve(root, 'tools/finalize-video-wire.mjs'));

  // Bind both already-committed R69 rebases, then retain every older history check below.
  const deltaBytes = await readFile(resolve(history, 'video-wire-delta.json'));
  assert.equal(sha(deltaBytes), '95c7571cd75c3b73d0140e1a6a9338fab7ccfc6194474dcd71fdf9b243bbb0fd');
  const currentDelta = JSON.parse(deltaBytes);
  assert.equal(currentDelta.baseBodySha256, currentBaseSha);
  assert.equal(currentDelta.finalBodySha256, currentFinalSha);
  assert.equal(currentDelta.edits.length, 408);
  const continuationRebase=currentDelta.build90ContinuationRebase;
  assert.equal(continuationRebase.previousRef.path,'provenance/build90-wire-continuation-previous.json');
  const previousBytes=await readFile(resolve(history, 'build90-wire-continuation-previous.json'));
  assert.equal(previousBytes.length,continuationRebase.previousRef.bytes);
  assert.equal(sha(previousBytes),continuationRebase.previousRef.sha256);
  const copyDelta={...currentDelta,...JSON.parse(previousBytes)};delete copyDelta.build90ContinuationRebase;
  assert.equal(sha(JSON.stringify(copyDelta)+'\n'),continuationRebase.previousDeltaSha256);
  assert.equal(continuationRebase.previousDeltaSha256,'bb9f3775030521c9ff1acd33aefdc84382bd85adb4227ee6080b6bc9a2736ef6');
  assert.equal(copyDelta.baseBodySha256,'50b25309e708dda70863615936491b17a925b430de1f3d67d391b3c212fbeca9');
  assert.equal(copyDelta.finalBodySha256,'369027b70dc7a421283ffd7a0641182896f62d8246f3241d5fd1d91774820b17');
  assert.equal(continuationRebase.rawChanges.length,5);assert.equal(continuationRebase.finalChanges.length,4);
  const copyRebase=copyDelta.build90CopyRebase;
  const prdDelta={...copyDelta,...copyRebase.previous};delete prdDelta.build90CopyRebase;
  assert.equal(sha(JSON.stringify(prdDelta)+'\n'),copyRebase.previousDeltaSha256);
  assert.equal(copyRebase.previousDeltaSha256,'5d15afae9ef79dbb844671ea95cc5b534639f78c76f04849ad0f9aa09e9441a3');
  assert.equal(prdDelta.baseBodySha256,'17868fccfee9f986230949120b6e6af42c4e324699761927079d10b3deea8704');
  assert.equal(prdDelta.finalBodySha256,'3fbacb3235066bb07d6aefb26744b2eced6bef1e510467644a09537566219c51');
  assert.equal(prdDelta.edits.length,406);
  assert.equal(copyRebase.rawChanges.length,4);assert.equal(copyRebase.finalChanges.length,3);
  const prdRebase=prdDelta.oneSentencePRDRebase;
  const coverDelta={...prdDelta,...prdRebase.previous};delete coverDelta.oneSentencePRDRebase;
  assert.equal(coverDelta.baseBodySha256,'b3bf4fd9081f13817a7362520230401c257fd7660fb4e6e07af4f491728256e5');
  assert.equal(coverDelta.finalBodySha256,'ad4c3c6f13b6583264950b7707b525cca1b466efc7c4116336fce94acfdba8e7');
  assert.equal(coverDelta.edits.length,411);
  const coverRebase = prdDelta.r69ThreeToolCoverRebase;
  const integrated = coverRebase.previousDelta;
  assert.equal(sha(JSON.stringify(integrated, null, 2) + '\n'), '6f92982c3fb423000ee647f3ac665d2a0c61c61d09c962e4c897a22fa6f2ceeb');
  assert.equal(integrated.baseBodySha256, '5aceaf5b04c377f5896bcb8bc899b7e5af18605e88243d12ebbbf2869f746f65');
  assert.equal(integrated.finalBodySha256, '6523dd1d307adf09170ab69b77f6598b1584c13f15813f4b58e6583f057ba680');
  const carriedEdits = coverDelta.edits.filter((_, index) => index !== 383);
  assert.equal(carriedEdits.length, 410);
  assert.deepEqual(carriedEdits.flatMap((edit, index) => edit.replacement === integrated.edits[index].replacement ? [] : [index]), [365, 366]);
  assert.equal(coverRebase.retainedReplacementStrings, 408);
  assert.deepEqual(coverRebase.changedReplacementIndexes, [365, 366]);
  assert.equal(coverRebase.newStrictCoverSourcesEdit, 1);
  for (const [index, digest] of Object.entries({
    365: '433204fc7d752c175b662d190e10cfc3732e646cfd1ea84589a60ed2208f7244',
    366: 'a0e6cc848e8f7533e67031a60d308019a235124481cd9e7a42ae77ffa9b437af',
    383: '3aba709f499aaaef8d7a10d445b0110c5b118d60f3e8be8b935fbfdae47f302c',
  })) assert.equal(sha(coverDelta.edits[index].replacement), digest);
  // Recover the actual earlier raw body by reversing only the two recorded source insertions.
  let previousRaw = split(finalizationInput[0]).body;
  for(const change of [...continuationRebase.rawChanges].reverse()){
    assert.equal(change.tag,'insert');assert.equal(previousRaw.slice(change.newStart,change.newEnd),change.after);
    previousRaw=previousRaw.slice(0,change.newStart)+change.before+previousRaw.slice(change.newEnd);
  }
  assert.equal(sha(previousRaw),copyDelta.baseBodySha256);
  for(const change of [...copyRebase.rawChanges].reverse()){
    assert.equal(change.tag,'insert');assert.equal(previousRaw.slice(change.newStart,change.newEnd),change.after);
    previousRaw=previousRaw.slice(0,change.newStart)+change.before+previousRaw.slice(change.newEnd);
  }
  assert.equal(sha(previousRaw),prdDelta.baseBodySha256);
  for(const change of [...prdRebase.rawChanges].reverse()){
    assert.equal(previousRaw.slice(change.newStart,change.newEnd),change.after);
    previousRaw=previousRaw.slice(0,change.newStart)+change.before+previousRaw.slice(change.newEnd);
  }
  assert.equal(sha(previousRaw),coverDelta.baseBodySha256);
  for (const change of [...coverRebase.rawChanges].reverse()) {
    assert.equal(change.tag, 'insert');
    assert.equal(previousRaw.slice(change.newStart, change.newEnd), change.after);
    previousRaw = previousRaw.slice(0, change.newStart) + change.before + previousRaw.slice(change.newEnd);
  }
  assert.equal(sha(previousRaw), integrated.baseBodySha256);
  const integratedRebase = integrated.r69IntegratedDProviderARebase;
  const delta = Object.fromEntries(Object.entries(integrated)
    .filter(([key]) => key !== 'r69IntegratedDProviderARebase')
    .map(([key, value]) => [key, Object.hasOwn(integratedRebase.previous, key) ? integratedRebase.previous[key] : value]));
  assert.equal(sha(JSON.stringify(delta, null, 2) + '\n'), integratedRebase.previousDeltaSha256);
  assert.equal(integratedRebase.previousDeltaSha256, 'e903099691d54d8ca455c5f081470886e9a5d8ec96efaa42688bec6406877d13');
  assert.deepEqual(integrated.edits.flatMap((edit, index) => edit.replacement === delta.edits[index].replacement ? [] : [index]), [1]);
  assert.ok(integrated.edits[1].replacement.endsWith(delta.edits[1].replacement));
  assert.equal(sha(integrated.edits[1].replacement), '69017f967dc9bc6dd7e92c3b42d7f9fc66abaf8432a815c11c492d3059e30d40');
  const declarations = {
    'typert.host.d.ts': artifact.dts,
    'typert.remote-client.d.ts': artifact.remote.dts,
    'typert.remote-client.d.ts.map': artifact.remote.dtsMap,
  };
  for (const [name, content] of Object.entries(declarations))
    assert.equal(content, await readFile(resolve(core, 'packages/settings/video-settings/lib', name), 'utf8'), name);
  assert.equal(delta.baseBodySha256, baseSha);
  assert.equal(delta.finalBodySha256, finalSha);
  assert.equal(delta.edits.length, 410);
  // R69 paid-path rebase (Build 89): the B88 delta is rebuilt from the record and bound by its exact bytes; every earlier
  // history check below runs on it unchanged.
  const r69 = delta.r69PaidPathRebase;
  assert.equal(r69.previousDeltaSha256, 'eee8f03cd514502481556b803badd92741799bee0619850ffc52353859d6faeb');
  assert.equal(r69.previousBase, 'ad003651fe3ac52fc2016db979883554238029d89fa22d97805f6c8e86a649f6');
  assert.equal(r69.previousFinal, '9ae4b19d06f136ac6195fd1a856a18ac0d41ac4f65a9fd2f8cc6eb2688e95c7b');
  assert.equal(r69.newBase, baseSha);
  assert.equal(r69.newFinal, finalSha);
  assert.equal(r69.retainedEditCount, 410);
  assert.equal(r69.previousRanges.length, 410);
  assert.deepEqual(r69.rebasedPreimageIndices, [2, 23, 323, 363, 384, 403, 404]);
  assert.deepEqual(r69.replacementChangeIndices, [0, 2, 23, 323, 363, 377, 404]);
  const b88 = {};
  for (const [key, value] of Object.entries(delta)) {
    if (key === 'r69PaidPathRebase') continue;
    b88[key] = key === 'baseBodySha256' ? r69.previousBase : key === 'finalBodySha256' ? r69.previousFinal
      : key === 'files' ? r69.previousFiles
      : key === 'edits' ? r69.previousRanges.map(([start, end, beforeSha256], index) => ({ start, end, beforeSha256,
        replacement: Object.hasOwn(r69.previousReplacements, String(index)) ? r69.previousReplacements[index] : value[index].replacement }))
      : value;
  }
  assert.equal(sha(JSON.stringify(b88, null, 2) + '\n'), r69.previousDeltaSha256);
  assert.deepEqual(Object.keys(r69.previousReplacements).map(Number), r69.replacementChangeIndices);
  assert.deepEqual(delta.edits.flatMap((edit, index) => edit.replacement === b88.edits[index].replacement ? [] : [index]), r69.replacementChangeIndices);
  const r69ReplacementPins = {
    0: '6ccbe9df2e1aee3cd1eb51ff6583a6449870ade99477b73e36e052ffa7151fef',
    2: '77c95a0a7f5145eca7909751080a4d60c209c4179b67c0317c0b1534c1c4d9f7',
    23: 'ba96a6cb07e57fc247ad545e588c4bea36410743a77aee986073565eef06c3f1',
    323: '57fecaf20467f3ef56088ed836f6c4217ce4d60049b458739975cf8bf8cc81ce',
    363: 'ad8f916bc7b9befeb863d8715dd801f545bc31bbe4403fa9650db6d9e2528d26',
    377: '79cbca75c7fdcb674a89d2414c2ba12326a4c5aa0ff2fe4f3b6ae732dabdedf4',
    404: '27ff86f04973a43deb646829f83090cb936dfadde410ac5ccaf3ae0461c28cab',
  };
  for (const index of r69.replacementChangeIndices) assert.equal(sha(delta.edits[index].replacement), r69ReplacementPins[index]);
  assert.doesNotMatch(delta.edits.map(edit => edit.replacement).join(''), /readCostPolicy|saveCostPolicy|costPolicy|confirmGeneration|WAITING_FOR_RIGHTS|NEEDS_CONFIRMATION/);
  assert.match(b88.edits[0].replacement, /WAITING_FOR_RIGHTS/, 'the B88 history still holds the retired phases');
  // Historical H rebase: the original reviewed delta and directory-code change remain bound.
  const media = delta.mediaReadinessDirectoryCodesRebase, prior = media.previousDelta;
  assert.equal(sha(JSON.stringify(prior, null, 2) + '\n'), media.previousDeltaSha256);
  assert.equal(media.previousDeltaSha256, 'f186b7c455424b1ad019527d4d491a9745786bfff514b9ea567ece4586356579');
  assert.equal(prior.finalBodySha256, '043f95a6b1667bce93b7178c871f4dedd793e20c7dc215ef06a1df883ced257c');
  assert.deepEqual(prior.edits.map(edit => edit.replacement), prior.normalProducerRebase.previousDelta.edits.map(edit => edit.replacement));
  assert.deepEqual(media.replacementChange, { index: 0,
    before: "code:z.enum(['MEDIA_DIRECTORY_CHANGED','MEDIA_DIRECTORY_UNAVAILABLE'])",
    after: "code:z.enum(['MEDIA_DIRECTORY_CHANGED','MEDIA_DIRECTORY_UNAVAILABLE','MEDIA_DIRECTORY_PERMISSION_DENIED','SOURCE_NOT_FOUND'])" });
  assert.equal(prior.edits[0].replacement.split(media.replacementChange.before).length, 2);
  assert.equal(media.newBase, 'a35478cbf68004dde0b2dd87679941de1d5f6c4660faf12631954c4a74ff271d');
  assert.equal(media.newFinal, '34a8fb81e64b1da479e421a67ea6cd4b568830462a918020273413b4a737070f');
  const previousReplacements = prior.edits.map((edit, index) =>
    index === 0 ? edit.replacement.replace(media.replacementChange.before, media.replacementChange.after) : edit.replacement);
  // Current Owner withdrawal changes exactly five replacements, retaining all other 405 replacement strings.
  const recovery = delta.build88RecoveryOnlyRebase;
  assert.equal(recovery.previousBase, 'efc1f0fb60aad91a9ce5d70bf7be4766db441d2de8256174fe3aaef768b78e51');
  assert.equal(recovery.previousFinal, 'ef1674eea605573649558938929b5f50737e44c9792fa5fd3ab0e0702ca8ce24');
  // Preserve the prior recovery rebase as history; GEN2-F01 removes only its unsupported nested insertion.
  const correction=delta.build88NestedRecoveryCorrection;
  assert.equal(correction.finding,'GEN2-F01');assert.equal(correction.editIndex,17);
  assert.equal(correction.previousFinalBodySha256,'29a81183179d342823cfce7c342015f9078ec84459ffb4b1311fc4cb65294a73');
  const priorRecoveryEdits=b88.edits.map((edit,index)=>index===17?{...edit,replacement:correction.previousReplacement}:edit);
  assert.deepEqual(priorRecoveryEdits.flatMap((edit,index)=>edit.replacement===recovery.previousEdits[index].replacement?[]:[index]),[17]);
  assert.equal(priorRecoveryEdits[17].replacement.replace(recovery.addedField,''),recovery.previousEdits[17].replacement);
  assert.equal(b88.edits[17].replacement,correction.previousReplacement.replace(recovery.addedField,''));
  assert.equal(sha(b88.edits[17].replacement),correction.replacementSha256);
  assert.deepEqual(b88.edits.flatMap((edit,index)=>edit.replacement===priorRecoveryEdits[index].replacement?[]:[index]),[17]);
  assert.equal(correction.retainedEditCount,410);
  const historicalEdits = recovery.previousEdits;
  const removal = delta.onceSettingsRemoval;
  assert.equal(removal.previousDeltaSha256, 'e815ee18c0e0f9744168603f4ea53b89ceda002c1fb9f7d6c43842df2e44f7f8');
  assert.equal(removal.retainedEditCount, 410);
  assert.deepEqual(removal.replacementChangeIndices, [0, 2, 23, 50, 323]);
  assert.deepEqual(historicalEdits.flatMap((edit, index) => edit.replacement === previousReplacements[index] ? [] : [index]), removal.replacementChangeIndices);
  const retiredReplacementPins = {
    0: '56de2a7ab8b2b5e59fc3f5a2d8751ffbc20ec1dc210253f7f4405fdae04d297a',
    2: '4d70d9f31e23a2cc0aec6b594ef1d57d1f91d8902eaa9e7c3289642603d011a7',
    23: '6a5a61b6ecd8bc6593f1021d666f82609f0fff65dd02606ec2e5f40cab7033ef',
    50: 'f8513858f0cfe22a7a4e45a29edc0fe20bbd6bd39b4cefae3197e37228a08038',
    323: 'c8189b1294ccfaadf040368cc337010491f4909d55e4e998bfe9f0c1b317dcc0',
  };
  for (const index of removal.replacementChangeIndices) assert.equal(sha(historicalEdits[index].replacement), retiredReplacementPins[index]);
  assert.doesNotMatch(b88.edits.map(edit => edit.replacement).join(''), /TaskDefaults|TaskSetupOptions|readTaskDefaults|saveTaskDefaults|revokeTaskDefaults/);

  async function fixture(name, mutate, expectedError) {
    const parent = process.env.VIDEO_WIRE_FIXTURE_ROOT || tmpdir();
    await mkdir(parent, { recursive: true });
    const dir = await mkdtemp(join(parent, 'video-wire-' + name + '-'));
    const lib = join(dir, 'packages/settings/video-settings/lib');
    await mkdir(lib, { recursive: true });
    await mkdir(join(dir, 'tools'));
    const fixtureHistory = join(dir, archiveDirectory);
    await mkdir(join(fixtureHistory, 'r71-wire-base'), { recursive: true });
    const state = { files: finalizationInput.map(value => structuredClone(value)), delta: structuredClone(currentDelta) };
    mutate?.(state);
    for (let i = 0; i < names.length; i++) {
      await writeFile(join(lib, names[i]), state.files[i]);
      await writeFile(join(fixtureHistory, 'r71-wire-base', names[i]), state.files[i]);
    }
    await writeFile(join(dir, 'tools/finalize-video-wire.mjs'), script);
    await writeFile(join(dir, 'tools/r71-video-wire.mjs'), await readFile(resolve(root, 'tools/r71-video-wire.mjs')));
    await writeFile(join(fixtureHistory, 'video-wire-delta.json'), JSON.stringify(state.delta));
    const run = spawnSync(process.execPath, [join(dir, 'tools/finalize-video-wire.mjs')], { encoding: 'utf8' });
    const after = await Promise.all(names.map(name => readFile(join(lib, name), 'utf8')));
    try {
      assert.equal(run.error, undefined);
      if (expectedError) {
        assert.notEqual(run.status, 0);
        assert.match(run.stderr, expectedError);
        assert.deepEqual(after, state.files, 'neither face may change after a rejected pair');
      } else {
        assert.equal(run.status, 0, run.stderr);
        for (let i = 0; i < names.length; i++) {
          const original = split(state.files[i]), finalized = split(after[i]);
          assert.equal(finalized.prefix, original.prefix);
          assert.equal(finalized.suffix, original.suffix);
          assert.equal(sha(finalized.body), currentR71FinalSha);
          let priorFinal=stripR71(finalized.body);
          assert.equal(sha(priorFinal), currentFinalSha, 'R71 is appended after the complete historical wire');
          for(const change of [...continuationRebase.finalChanges].reverse()){
            assert.equal(priorFinal.slice(change.newStart,change.newEnd),change.after);
            priorFinal=priorFinal.slice(0,change.newStart)+change.before+priorFinal.slice(change.newEnd);
          }
          assert.equal(sha(priorFinal),copyDelta.finalBodySha256,'all prior copy contracts retained outside exact continuation fields');
          for(const change of [...copyRebase.finalChanges].reverse()){
            assert.equal(priorFinal.slice(change.newStart,change.newEnd),change.after);
            priorFinal=priorFinal.slice(0,change.newStart)+change.before+priorFinal.slice(change.newEnd);
          }
          assert.equal(sha(priorFinal),prdDelta.finalBodySha256,'all prior PRD contracts retained outside exact copy fields');
          for(const change of [...prdRebase.finalChanges].reverse()){
            assert.equal(priorFinal.slice(change.newStart,change.newEnd),change.after);
            priorFinal=priorFinal.slice(0,change.newStart)+change.before+priorFinal.slice(change.newEnd);
          }
          assert.equal(sha(priorFinal),coverDelta.finalBodySha256,'all prior wire bytes outside the exact PRD changes remain');
          assert.doesNotMatch(after[i], /@deepseek-ai\/dsh-video-settings\/remote-codecs/u, 'the historical finalizer does not synthesize source-owned codec imports');
        }
        const reentry = spawnSync(process.execPath, [join(dir, 'tools/finalize-video-wire.mjs')], { encoding: 'utf8' });
        assert.equal(reentry.error, undefined);assert.equal(reentry.status, 0, reentry.stderr);
        assert.deepEqual(await Promise.all(names.map(name => readFile(join(lib, name), 'utf8'))), after, 'reentry is idempotent and preserves both finalized faces');
      }
      if (process.env.VIDEO_WIRE_FIXTURE_ROOT) await writeFile(join(dir, 'execution.json'), JSON.stringify({ status: run.status, signal: run.signal, stdout: run.stdout, stderr: run.stderr }, null, 2));
    } finally {
      if (!process.env.VIDEO_WIRE_FIXTURE_ROOT) await rm(dir, { recursive: true, force: true });
    }
  }

  await t.test('actual normal two-face bodies finalize and retain producer wrappers', () => fixture('valid'));
  await t.test('unknown first-face body refuses both writes', () => fixture('unknown', state => {
    state.files[0] = state.files[0].replace(marker, marker + '// unknown producer body\n');
  }, /fresh generated video wire base required/));
  await t.test('tampered second-face body leaves the valid first face untouched', () => fixture('second', state => {
    state.files[1] = state.files[1].replace('z.string()', 'z.number()');
  }, /fresh generated video wire base required: typert.remote-client.js/));
  await t.test('bad edit preimage refuses both writes', () => fixture('preimage', state => {
    state.delta.edits[1].beforeSha256 = '0'.repeat(64);
  }, /video wire delta range mismatch/));
  await t.test('overlapping ranges refuse both writes', () => fixture('range', state => {
    state.delta.edits[2].start = state.delta.edits[1].start;
  }, /video wire delta range mismatch/));
  await t.test('altered replacement fails the pinned final digest', () => fixture('replacement', state => {
    state.delta.edits[0].replacement += '// unauthorized replacement\n';
  }, /video wire final digest mismatch/));
  await t.test('unreviewed final digest refuses both writes', () => fixture('digest', state => {
    state.delta.finalBodySha256 = '0'.repeat(64);
  }, /unreviewed cumulative video wire contract/));
  await t.test('wrong face inventory refuses both writes', () => fixture('faces', state => {
    delete state.delta.files[names[1]];
  }, /invalid video wire delta/));
  await t.test('second-face duplicate marker leaves the first face untouched', () => fixture('marker', state => {
    state.files[1] += marker;
  }, /video wire import marker changed/));
  await t.test('second-face missing export boundary leaves the first face untouched', () => fixture('export', state => {
    state.files[1] = state.files[1].replace(/^export /gm, '// export ');
  }, /video wire export boundary changed/));
});

