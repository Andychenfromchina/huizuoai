import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ingestVerificationRequest } from '../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs';
import { validateIngestBinding } from '../../app/input/packages/dsh-local-media-drawing/ingest-closure.mjs';
import { readHuizuoIngestBinding } from '../../apps/desktop/scripts/verify-huizuo-ingest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const json = name => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
const roles = json('signed-passthrough-roles-65f4');
const expectedRoles = new Map(roles.map(row => [row.role, row]));
const binding = validateIngestBinding(await readHuizuoIngestBinding(
  root, root + '/apps/desktop/resources/profile-templates/profile-cordis.patch.yml'));

function fixture(version = 3) {
  const value = structuredClone(json(`signed-passthrough-v${version}`));
  const request = structuredClone({ implementation: binding.implementation, runtime: binding.runtime });
  const relocated = '/tmp/汇作AI.app/Contents/Resources/baishang-entry/app/input/';
  for (const file of request.implementation.files) {
    const marker = '/app/input/';
    file.path = relocated + file.path.slice(file.path.indexOf(marker) + marker.length);
  }
  return { ...value, request };
}

for (const version of [1, 3]) test(`signed passthrough V${version}: all 138 recorded roles replay exactly`, () => {
  const f = fixture(version), before = structuredClone(f.request);
  const currentRenderer = f.request.implementation.files.find(row => row.role === 'cover-renderer-python');
  const oldRenderer = f.producer.rendererIdentity.files.find(row => row.path === 'video-ip-cover-packaging/assets/render_covers.py');
  assert.equal(currentRenderer.sha256, oldRenderer.sha256, 'the original has no cover-renderer change to repair');
  const result = ingestVerificationRequest(f.ingest, f.request, f.producer);
  assert.equal(result.implementation.sha256, '97d0d14064aac750940b80214268ab2764920ef0e800dc590a0513145472d91a');
  assert.equal(result.implementation.files.length, 138);
  for (const file of result.implementation.files) {
    assert.equal(file.sha256, expectedRoles.get(file.role)?.sha256, file.role);
  }
  assert.deepEqual(f.request, before, 'historical reconstruction must not alter current pins');
});

for (const mutation of [
  'foreign-current-path', 'foreign-historical-path', 'changed-historical-runtime',
  'changed-recorded-code', 'missing-recorded-code', 'changed-implementation-identity',
]) test(`signed passthrough rejects ${mutation}`, () => {
  const f = fixture();
  if (mutation === 'foreign-current-path') f.request.implementation.files.find(row => row.role === 'ffmpeg').path = '/opt/ffmpeg';
  if (mutation === 'foreign-historical-path') f.producer.runtime.ffmpeg.path = '/opt/ffmpeg';
  if (mutation === 'changed-historical-runtime') f.producer.runtime.ffmpeg.sha256 = '0'.repeat(64);
  if (mutation === 'changed-recorded-code') f.producer.rendererIdentity.files.find(row => row.path === 'render_ingest.py').sha256 = '1'.repeat(64);
  if (mutation === 'missing-recorded-code') f.producer.rendererIdentity.files = f.producer.rendererIdentity.files.filter(row => row.path !== 'render_ingest.py');
  if (mutation === 'changed-implementation-identity') f.ingest.normalization.implementationSha256 = '2'.repeat(64);
  assert.throws(() => ingestVerificationRequest(f.ingest, f.request, f.producer), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
});
