import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { resolveRevisionBase } from '../../app/agent-host/lib/work-identity.mjs';

// The production statements are extracted from pipelines.mjs and executed. This is an auxiliary
// check: it proves the expressions, not a produce run. The behaviour evidence is
// work-identity-produce.test.mjs.
const source = readFileSync(new URL('../../app/agent-host/lib/pipelines.mjs', import.meta.url), 'utf8');
const start = source.indexOf('const sessionCwd =');
const revisionAt = source.indexOf('const revision = resolveRevisionBase(');
const identityBlock = source.slice(start, source.indexOf('\n', revisionAt));
const plainLines = source.split('\n').filter(row => row.includes('const plain =') && row.includes("revision.reason === 'no_revision_pointer'"));
assert.equal(plainLines.length, 1, 'exactly one production plain branch must use the revision reason');
const plainLine = plainLines[0];
assert.ok(start > 0 && revisionAt > start && plainLine, 'the production statements must stay extractable');

const versions = rec => (rec.versions ?? []).filter(row => !row.taskId || row.taskId === rec.identity?.taskId);
const run = new Function('exec', 'p', 'a', 'titleChanged', 'baseline', 'resolveRevisionBase', 'isAbsolute', 'resolve', 'rec', 'versions',
  identityBlock + '\n' + plainLine + '\nreturn { revision, plain, sameMaterial };');

const host = { agent: { session: { header: { cwd: '/ws' } } } };
const pipeline = { data: { source: '/ws/a.mp4', args: { sourceFolder: '2026-10-18' } } };
const record = { versions: [{ version: 1, source: '/ws/a.mp4' }], pipelines: {} };
const baseline = 7;
const call = (args, titleChanged = false, exec = host) => run(exec, pipeline, args, titleChanged, baseline, resolveRevisionBase, isAbsolute, resolve, record, versions);

test('§04: an absolute path of the same material still inherits', () => {
  const { revision, sameMaterial, plain } = call({ source: '/ws/a.mp4', subtitleOnly: true });
  assert.equal(sameMaterial, true);
  assert.equal(revision.base, baseline);
  assert.equal(plain, false, 'an explicit revision of the same material is not a plain request');
});

test('§04: a relative path of the same material resolves through the session cwd and still inherits', () => {
  const { revision, sameMaterial } = call({ source: 'a.mp4', subtitleOnly: true });
  assert.equal(sameMaterial, true);
  assert.equal(revision.base, baseline);
});

test('§04/§15: a new file never inherits and is not a plain request', () => {
  for (const args of [{ source: '/ws/b.mp4', subtitleOnly: true }, { source: 'b.mp4' }]) {
    const { revision, sameMaterial, plain } = call(args, true);
    assert.equal(sameMaterial, false, JSON.stringify(args));
    assert.equal(revision.base, null);
    assert.equal(revision.reason, 'new_material');
    assert.equal(plain, false, 'a new material must not fall into the read-only plain reuse');
  }
});

test('§04/§15: a folder that is not the previous material never inherits', () => {
  const { revision, sameMaterial, plain } = call({ sourceFolder: '2026-10-19', subtitleOnly: true });
  assert.equal(sameMaterial, false);
  assert.equal(revision.base, null);
  assert.equal(plain, false);
});

test('§04/§15: an unknown identity never defaults to the same material', () => {
  const { revision, sameMaterial, plain } = call({ subtitleOnly: true });
  assert.equal(sameMaterial, false);
  assert.equal(revision.base, null);
  assert.equal(plain, false);
});

test('§04: a relative path without a usable session cwd is unknown and never inherits', () => {
  const { sameMaterial, revision } = call({ source: 'a.mp4', subtitleOnly: true }, false, { agent: { session: { header: {} } } });
  assert.equal(sameMaterial, false);
  assert.equal(revision.base, null);
});

test('§04: only a request without any revision pointer is plain', () => {
  const { revision, plain } = call({ source: '/ws/a.mp4' });
  assert.equal(revision.reason, 'no_revision_pointer');
  assert.equal(plain, true);
});

test('§04: an explicit redoOfVersion keeps its own version regardless of the material', () => {
  const { revision, plain } = call({ source: '/ws/b.mp4', redoOfVersion: 3 });
  assert.equal(revision.base, 3);
  assert.equal(plain, false);
});

test('the production call no longer hard-codes the material identity and no longer references a deleted name', () => {
  assert.doesNotMatch(identityBlock, /sameMaterial: true/);
  assert.doesNotMatch(source, /!explicitChange/);
});
