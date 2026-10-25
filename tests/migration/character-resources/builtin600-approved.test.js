import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { characterFixture } from './fixture-helpers.mjs';
const fixture = await characterFixture();
const { listBuiltinAssets, readBuiltinPreview, validateBuiltinSelection, LEGACY_BUILTIN_CATALOG_SHA256 } = fixture.api;

const root = fixture.assets, auth = { assertCurrent() {} };
const sha = value => createHash('sha256').update(value).digest('hex');
const bytes = await readFile(new URL('catalog.json', root)), catalog = JSON.parse(bytes), version = sha(bytes);
const legacyBytes = await readFile(new URL(`history/${LEGACY_BUILTIN_CATALOG_SHA256}.json`, root));
const legacy = JSON.parse(legacyBytes);
const permission = JSON.parse(await readFile(new URL('authorization-new400.json', root)));

test('actual600 pages expose each unique group once while original ordered200 and voices stay exact', async () => {
  assert.equal(catalog.avatars.length, 600); assert.equal(catalog.audio.length, 80);
  assert.deepEqual(catalog.avatars.slice(0, 200), legacy.avatars); assert.deepEqual(catalog.audio, legacy.audio);
  assert.equal(sha(legacyBytes), LEGACY_BUILTIN_CATALOG_SHA256);
  const ids = []; let cursor = null;
  do {
    const page = await listBuiltinAssets({ kind: 'avatar', pageSize: 24, cursor }, auth);
    assert.equal(page.total, 600); assert.equal(page.catalogVersion, version); assert.equal(page.verification.generation, 'UNVERIFIED');
    ids.push(...page.items.map(item => item.images[0].assetId)); cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(ids, catalog.avatars.map(item => item.assetId)); assert.equal(new Set(ids).size, 600);
});

test('all760 bundled media references return their exact pinned bytes, with no provider call', async () => {
  let count = 0;
  for (const [kind, items] of [['avatar', catalog.avatars], ['audio', catalog.audio]]) {
    for (const item of items) for (const usage of kind === 'avatar' ? ['image'] : ['image', 'audio']) {
      const response = await readBuiltinPreview({ kind, assetId: item.assetId, usage, catalogVersion: version }, auth);
      assert.equal(response.sha256, item[usage].sha256); assert.equal(response.bytes, item[usage].bytes);
      assert.equal(sha(Buffer.from(response.base64, 'base64')), item[usage].sha256); count++;
    }
  }
  assert.equal(count, 760);
});

test('all new400 validate under current catalogue but never borrow legacy authorization identity', async () => {
  for (const item of catalog.avatars.slice(200)) {
    const selection = { source: 'BUNDLED_ARK_PUBLIC', catalogVersion: version,
      avatar: { assetId: item.assetId, groupId: item.groupId }, voice: { assetId: catalog.audio[0].assetId } };
    assert.equal((await validateBuiltinSelection(selection, auth)).avatar.name, item.name);
    await assert.rejects(validateBuiltinSelection({ ...selection, catalogVersion: LEGACY_BUILTIN_CATALOG_SHA256 }, auth), { code: 'BUILTIN_ASSET_NOT_FOUND' });
  }
});

test('user permission pins exactly the400 hashes, does not fabricate independent review or authorize other resources', () => {
  assert.equal(permission.quote, '授权新400图质分发许可');
  assert.equal(permission.catalogSha256, version); assert.equal(permission.approvedCount, 400);
  assert.equal(permission.selectionSha256, 'ba7b331331558f45ad2c31abd5dd28f05e0d954d520dd8523cefe6b62163881e');
  assert.equal(permission.independentVisualReview, 'NOT_RUN'); assert.equal(permission.thirdPartyLicenseVerification, 'NOT_RUN');
  assert.equal(permission.generationCapability, 'NOT_REVALIDATED');
  assert.deepEqual(permission.media.map(item => [item.groupId, item.assetId, item.sha256]),
    catalog.avatars.slice(200).map(item => [item.groupId, item.assetId, item.image.sha256]));
  const oldPermission = JSON.parse(legacyBytes); assert.equal(oldPermission.avatars.length, 200);
});
