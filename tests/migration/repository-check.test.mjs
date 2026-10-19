import test from 'node:test';
import assert from 'node:assert/strict';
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
