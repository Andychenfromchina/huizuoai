import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const skill = new URL('../../app/input/preset/skills/', import.meta.url);
const registry = JSON.parse(readFileSync(new URL('video-ip-growth-loop/references/tool-registry.json', skill)));
const external = ['scene_reference.validate', 'seedream.scene.generate', 'seedance.video.generate', 'audio.voice.generate'];

test('unbundled external adapters cannot advertise a developer-machine implementation', () => {
  for (const id of external) {
    const tool = registry.tools.find(item => item.id === id);
    assert.ok(tool, id);
    assert.equal(tool.implementation, null, id);
    assert.equal(tool.status, 'quarantined', id);
    assert.equal(tool.direct_execution_exposed, false, id);
    assert.ok(tool.required_gates.length > 0, id);
    if (id !== external[0]) {
      assert.ok(tool.required_gates.includes('single_use_approval'), id);
      assert.ok(tool.required_gates.includes('max_cost'), id);
    }
  }
});

test('portable renderer record binds shipped source rather than an external checkout', () => {
  const base = new URL('video-ip-cover-packaging/', skill);
  const manifest = JSON.parse(readFileSync(new URL('references/portable-dependencies.json', base)));
  const renderer = manifest.dependencies.find(item => item.id === 'canonical_renderer');
  assert.equal(renderer.source, 'R67 classic-fit outlined text bounds; previous renderer lineage retained in source history');
  assert.equal(renderer.included, true);
  assert.equal(createHash('sha256').update(readFileSync(new URL(renderer.installed_path, base))).digest('hex'), renderer.sha256);
  assert.equal(manifest.automatic_font_fallback, false);
});
