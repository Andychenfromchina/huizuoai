import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inspectFile } from '../../tools/repository-check.mjs';
test('blocks private-key material without reporting its content', () => {
  const secret = '-----BEGIN ' + 'PRIVATE KEY-----\nprivate-fixture-body';
  const findings = inspectFile('app/example.js', Buffer.from(secret));
  assert(findings.some(x => x.rule === 'private-key'));
  assert(!JSON.stringify(findings).includes('private-fixture-body'));
});
test('blocks token-shaped values', () => {
  assert(inspectFile('app/example.js', Buffer.from('ghp_' + 'A'.repeat(36))).some(x => x.rule === 'github-token'));
});
test('blocks credential and account-data filenames', () => {
  for (const name of ['.env.local', 'data/session.sqlite', 'keys/signing.p12'])
    assert(inspectFile(name, Buffer.from('{}')).some(x => x.rule === 'forbidden-file'));
});
test('reports developer-home dependencies separately from secrets', () => {
  const text = 'const source = "' + '/' + 'Users/fixture/project/input.mp4";';
  assert(inspectFile('app/example.js', Buffer.from(text)).some(x => x.rule === 'developer-home'));
});
test('ordinary runtime code remains eligible', () => {
  assert.deepEqual(inspectFile('app/credential-os-store.mjs', Buffer.from('export const value = process.env.API_KEY;')), []);
});


test('only an exact classified image can pass the binary check', () => {
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const asset = { path: 'core/icon.png', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), format: 'png' };
  assert.deepEqual(inspectFile(asset.path, bytes, asset), []);
  for (const [name, body, pin] of [
    ['core/other.png', bytes, asset],
    [asset.path, Buffer.concat([bytes, Buffer.from([0])]), asset],
    [asset.path, bytes, { ...asset, sha256: '0'.repeat(64) }],
    [asset.path, bytes, { ...asset, format: 'exe' }],
  ]) assert.ok(inspectFile(name, body, pin).some(row => row.rule === 'unclassified-binary'));
});

test('font classification requires exact bytes, path and WOFF2 signature', () => {
  const bytes = Buffer.from([119, 79, 70, 50, 0]);
  const asset = { path: 'core/font.woff2', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), format: 'woff2' };
  assert.deepEqual(inspectFile(asset.path, bytes, asset), []);
  assert.ok(inspectFile('core/other.woff2', bytes, asset).some(row => row.rule === 'unclassified-binary'));
  const invalid = Buffer.from([0, 0, 0, 0, 0]);
  assert.ok(inspectFile(asset.path, invalid, { ...asset, sha256: createHash('sha256').update(invalid).digest('hex') }).some(row => row.rule === 'unclassified-binary'));
});

test('ICO classification requires the exact pin and an icon header with at least one image', () => {
  const bytes = Buffer.from([0, 0, 1, 0, 1, 0]);
  const asset = { path: 'core/icon.ico', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), format: 'ico' };
  assert.deepEqual(inspectFile(asset.path, bytes, asset), []);
  const empty = Buffer.from([0, 0, 1, 0, 0, 0]);
  assert.ok(inspectFile(asset.path, empty, { ...asset, sha256: createHash('sha256').update(empty).digest('hex') })
    .some(row => row.rule === 'unclassified-binary'));
  assert.ok(inspectFile('core/other.ico', bytes, asset).some(row => row.rule === 'unclassified-binary'));
});
