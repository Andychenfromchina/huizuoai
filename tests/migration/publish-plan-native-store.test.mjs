import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
let temporary;
let executable;
before(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'huizuo-publish-plan-native-'));
  executable = join(temporary, 'publish-plan-store');
  const source = join(root, 'apps/desktop/resources/native-membership');
  execFileSync('xcrun', ['swiftc', '-D', 'MEMBERSHIP_STORE_TESTS',
    '-module-cache-path', join(temporary, 'cache'),
    join(source, 'MembershipStore.swift'), join(source, 'CredentialStore.swift'),
    join(root, 'tests/migration/fixtures/publish-plan-store/main.swift'), '-o', executable],
  { timeout: 120_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
});
after(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }); });

for (const scenario of ['create-and-reuse', 'revoke-across-instances', 'wrong-owner',
  'wrong-key-pin', 'invalid-requests', 'missing-status', 'corrupt-records', 'locked',
  'read-failed', 'write-failed', 'write-then-failed', 'readback-mismatch',
  'revocation-readback-mismatch', 'bad-random', 'legacy-membership-credential']) {
  test(`native PLAN store: ${scenario}`, () => {
    const output = execFileSync(executable, [scenario], { timeout: 10_000, encoding: 'utf8' });
    const result = JSON.parse(output);
    assert.equal(result.ok, true);
    assert.equal(result.scenario, scenario);
    assert.ok(result.checks >= 2);
    assert.deepEqual(Object.keys(result).sort(), ['checks', 'locks', 'ok', 'randomCalls', 'reads', 'scenario', 'writes']);
    assert.doesNotMatch(output, /keyBase64|accessToken|synthetic-fixture-only/);
  });
}
