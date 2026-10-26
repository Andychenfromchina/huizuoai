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
const baseSha = 'a35478cbf68004dde0b2dd87679941de1d5f6c4660faf12631954c4a74ff271d';
const finalSha = '34a8fb81e64b1da479e421a67ea6cd4b568830462a918020273413b4a737070f';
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
  // H: the prior reviewed delta is retained byte-for-byte; only edit 0's bounded directory-code enum changed.
  const media = delta.mediaReadinessDirectoryCodesRebase, prior = media.previousDelta;
  assert.equal(sha(JSON.stringify(prior, null, 2) + '\n'), media.previousDeltaSha256);
  assert.equal(media.previousDeltaSha256, 'f186b7c455424b1ad019527d4d491a9745786bfff514b9ea567ece4586356579');
  assert.equal(prior.finalBodySha256, '043f95a6b1667bce93b7178c871f4dedd793e20c7dc215ef06a1df883ced257c');
  assert.deepEqual(prior.edits.map(edit => edit.replacement), prior.normalProducerRebase.previousDelta.edits.map(edit => edit.replacement));
  assert.deepEqual(media.replacementChange, { index: 0,
    before: "code:z.enum(['MEDIA_DIRECTORY_CHANGED','MEDIA_DIRECTORY_UNAVAILABLE'])",
    after: "code:z.enum(['MEDIA_DIRECTORY_CHANGED','MEDIA_DIRECTORY_UNAVAILABLE','MEDIA_DIRECTORY_PERMISSION_DENIED','SOURCE_NOT_FOUND'])" });
  assert.equal(prior.edits[0].replacement.split(media.replacementChange.before).length, 2);
  assert.deepEqual(delta.edits.map(edit => edit.replacement), prior.edits.map((edit, index) =>
    index === 0 ? edit.replacement.replace(media.replacementChange.before, media.replacementChange.after) : edit.replacement));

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

