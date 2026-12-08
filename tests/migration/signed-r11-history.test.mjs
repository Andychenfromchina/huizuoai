import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ingestVerificationRequest } from '../../app/input/packages/dsh-local-media-drawing/media-ingest.mjs';
import { validateIngestBinding } from '../../app/input/packages/dsh-local-media-drawing/ingest-closure.mjs';
import { readHuizuoIngestBinding } from '../../apps/desktop/scripts/verify-huizuo-ingest.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const json = name => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
const roles = json('signed-r11-roles');
const expectedRoles = new Map(roles.map(row => [row.role, row]));
const binding = validateIngestBinding(await readHuizuoIngestBinding(
  root, root + '/apps/desktop/resources/profile-templates/profile-cordis.patch.yml'));

function fixture() {
  const value = structuredClone(json('signed-r11-v1'));
  const request = structuredClone({ implementation: binding.implementation, runtime: binding.runtime });
  const relocate = (path, root) => root + '/Contents/Resources/baishang-entry/app/input/' + path.slice(path.indexOf('/app/input/') + '/app/input/'.length);
  for (const file of request.implementation.files) file.path = relocate(file.path, '/tmp/current/汇作AI.app');
  for (const pin of Object.values(request.runtime)) pin.path = relocate(pin.path, '/tmp/current/汇作AI.app');
  for (const pin of Object.values(value.producer.runtime)) pin.path = relocate(pin.path, '/tmp/archived/汇作AI.app');
  return { ...value, request };
}

test('signed R11 original V1: all 138 recorded roles replay exactly from a relocated App', () => {
  const f = fixture(), before = structuredClone(f.request);
  const result = ingestVerificationRequest(f.ingest, f.request, f.producer);
  assert.equal(result.implementation.sha256, 'edcdb841674d438bd4a3221d675627acae1131351323d49d252fa8021546d044');
  assert.equal(result.implementation.files.length, 138);
  for (const file of result.implementation.files) assert.equal(file.sha256, expectedRoles.get(file.role)?.sha256, file.role);
  assert.deepEqual(f.request, before, 'historical reconstruction must not alter current pins');
});

for (const mutation of [
  'foreign-current-path', 'foreign-historical-path', 'changed-historical-runtime',
  'changed-recorded-code', 'missing-recorded-code', 'changed-implementation-identity',
]) test(`signed R11 rejects ${mutation}`, () => {
  const f = fixture();
  if (mutation === 'foreign-current-path') f.request.implementation.files.find(row => row.role === 'ffmpeg').path = '/opt/ffmpeg';
  if (mutation === 'foreign-historical-path') f.producer.runtime.ffmpeg.path = '/opt/ffmpeg';
  if (mutation === 'changed-historical-runtime') f.producer.runtime.ffmpeg.sha256 = '0'.repeat(64);
  if (mutation === 'changed-recorded-code') f.producer.rendererIdentity.files.find(row => row.path === 'render_ingest.py').sha256 = '1'.repeat(64);
  if (mutation === 'missing-recorded-code') f.producer.rendererIdentity.files = f.producer.rendererIdentity.files.filter(row => row.path !== 'render_ingest.py');
  if (mutation === 'changed-implementation-identity') f.ingest.normalization.implementationSha256 = '2'.repeat(64);
  assert.throws(() => ingestVerificationRequest(f.ingest, f.request, f.producer), { code: 'EDIT_INGEST_CONTRACT_INVALID' });
});
