import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as schema from '../../core/packages/settings/video-settings/lib/types/tool-schema.js';

const referencePath = new URL('../../core/packages/settings/video-settings/src/tool-schema.js', import.meta.url);
const referenceSource = readFileSync(referencePath, 'utf8');
assert.equal(createHash('sha256').update(referenceSource).digest('hex'),
  'a3962c4382d8ed7fe0a4d66e52f7cede1bb2e5a4821dd982f5b3a8f8ba76eb12');
// Only schema definitions are evaluated; the frozen JS reference imports this constant.
const types = new URL('../../core/packages/settings/video-settings/src/types.ts', import.meta.url).href;
assert.equal(referenceSource.split('"./types.js"').length, 2);
const reference = await import('data:text/javascript;base64,' + Buffer.from(
  referenceSource.replace('"./types.js"', JSON.stringify(types))).toString('base64'));

test('built video schema retains every frozen B84 model, UI and card contract', () => {
  assert.deepEqual(Object.keys(schema).sort(), Object.keys(reference).sort());
  for (const name of Object.keys(reference)) assert.deepEqual(schema[name], reference[name], name);
});

test('UI actions remain outside the model tool schema and closed to extra fields', () => {
  const model = schema.videoSettingsParameters.properties.request.oneOf;
  const ui = schema.videoSettingsUiParameters;
  for (const branch of ui) {
    const action = branch.properties.action.const;
    assert.ok(!model.some(item => item.properties.action.const === action), action);
    assert.equal(branch.additionalProperties, false);
    assert.ok(branch.required.includes('ownerEpoch'));
  }
  assert.equal(schema.videoSettingsRenderParameters.properties.request.additionalProperties, false);
});
