import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRevisionBase } from '../../app/agent-host/lib/work-identity.mjs';

const baseline = 7;

test('§04: a new material without an explicit pointer starts an independent work', () => {
  const revision = resolveRevisionBase({ args: { source: { path: '/m/b.mp4', sha256: 'bbb' } }, baseline, sameMaterial: false });
  assert.equal(revision.base, null);
  assert.equal(revision.inherits, false);
  assert.equal(revision.reason, 'new_material');
});

test('§04: only an explicit newVersion or redoOfVersion inherits a version', () => {
  const redo = resolveRevisionBase({ args: { redoOfVersion: 3 }, baseline, sameMaterial: true });
  assert.deepEqual([redo.base, redo.inherits, redo.reason], [3, true, 'explicit_redo_of_version']);
  const fresh = resolveRevisionBase({ args: { newVersion: true }, baseline, sameMaterial: true });
  assert.deepEqual([fresh.base, fresh.inherits, fresh.reason], [baseline, true, 'explicit_new_version']);
});

test('§04: editing settings or an output directory alone never inherit', () => {
  for (const args of [{ editing: { pause: 'preserve' } }, { outputDirectory: '/out/2' }, { editing: {}, outputDirectory: '/out/2' }]) {
    const revision = resolveRevisionBase({ args, baseline, sameMaterial: true });
    assert.equal(revision.base, null, JSON.stringify(args));
    assert.equal(revision.inherits, false);
    assert.equal(revision.reason, 'no_revision_pointer');
  }
});

test('§04: an explicit revision of the same material inherits the baseline', () => {
  const subtitle = resolveRevisionBase({ args: { subtitleOnly: true }, baseline, sameMaterial: true });
  assert.deepEqual([subtitle.base, subtitle.inherits, subtitle.reason], [baseline, true, 'explicit_revision']);
  const titled = resolveRevisionBase({ args: {}, titleChanged: true, baseline, sameMaterial: true });
  assert.equal(titled.base, baseline);
});

test('§04/§15: an inherited version across materials isolates authorization and state', () => {
  const revision = resolveRevisionBase({ args: { newVersion: true }, baseline, sameMaterial: false });
  assert.equal(revision.base, baseline);
  assert.equal(revision.isolatesCrossMaterial, true);
  const independent = resolveRevisionBase({ args: { editing: { pause: 'preserve' } }, baseline, sameMaterial: false });
  assert.equal(independent.base, null);
  assert.equal(independent.isolatesCrossMaterial, true);
});
