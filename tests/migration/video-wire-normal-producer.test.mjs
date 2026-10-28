import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceTypertGenerator } from '../../core/packages/typert/generator/lib/types/workspace.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const names = ['typert.host.js', 'typert.remote-client.js'];
const marker = "import { z } from 'zod'\n";
const sha = value => createHash('sha256').update(value).digest('hex');
const baseSha = 'ad003651fe3ac52fc2016db979883554238029d89fa22d97805f6c8e86a649f6';
const finalSha = '9ae4b19d06f136ac6195fd1a856a18ac0d41ac4f65a9fd2f8cc6eb2688e95c7b';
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
  const core = resolve(root, 'core');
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
  assert.deepEqual(generated.map(text => sha(split(text).body)), [baseSha, baseSha]);
  const script = await readFile(resolve(root, 'tools/finalize-video-wire.mjs'));
  const delta = JSON.parse(await readFile(resolve(root, 'provenance/video-wire-delta.json'), 'utf8'));
  assert.equal(delta.baseBodySha256, baseSha);
  assert.equal(delta.finalBodySha256, finalSha);
  assert.equal(delta.edits.length, 410);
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
  const priorRecoveryEdits=delta.edits.map((edit,index)=>index===17?{...edit,replacement:correction.previousReplacement}:edit);
  assert.deepEqual(priorRecoveryEdits.flatMap((edit,index)=>edit.replacement===recovery.previousEdits[index].replacement?[]:[index]),[17]);
  assert.equal(priorRecoveryEdits[17].replacement.replace(recovery.addedField,''),recovery.previousEdits[17].replacement);
  assert.equal(delta.edits[17].replacement,correction.previousReplacement.replace(recovery.addedField,''));
  assert.equal(sha(delta.edits[17].replacement),correction.replacementSha256);
  assert.deepEqual(delta.edits.flatMap((edit,index)=>edit.replacement===priorRecoveryEdits[index].replacement?[]:[index]),[17]);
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
  assert.doesNotMatch(delta.edits.map(edit => edit.replacement).join(''), /TaskDefaults|TaskSetupOptions|readTaskDefaults|saveTaskDefaults|revokeTaskDefaults/);

  async function fixture(name, mutate, expectedError) {
    const parent = process.env.VIDEO_WIRE_FIXTURE_ROOT || tmpdir();
    await mkdir(parent, { recursive: true });
    const dir = await mkdtemp(join(parent, 'video-wire-' + name + '-'));
    const lib = join(dir, 'core/packages/settings/video-settings/lib');
    await mkdir(lib, { recursive: true });
    await mkdir(join(dir, 'tools'));
    await mkdir(join(dir, 'provenance'));
    const state = { files: [...generated], delta: structuredClone(delta) };
    mutate?.(state);
    for (let i = 0; i < names.length; i++) await writeFile(join(lib, names[i]), state.files[i]);
    await writeFile(join(dir, 'tools/finalize-video-wire.mjs'), script);
    await writeFile(join(dir, 'provenance/video-wire-delta.json'), JSON.stringify(state.delta));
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
          assert.equal(sha(finalized.body), finalSha);
        }
        const reentry = spawnSync(process.execPath, [join(dir, 'tools/finalize-video-wire.mjs')], { encoding: 'utf8' });
        assert.equal(reentry.error, undefined);assert.notEqual(reentry.status, 0);
        assert.match(reentry.stderr, /fresh generated video wire base required/);
        assert.deepEqual(await Promise.all(names.map(name => readFile(join(lib, name), 'utf8'))), after, 'reentry cannot rewrite either finalized face');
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

