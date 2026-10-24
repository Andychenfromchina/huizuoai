import test from 'node:test';
import assert from 'node:assert/strict';
test('normal adapter links against the built SDK and native LLM packages', async () => {
  const adapter = await import('../../core/packages/dsh-horizon-membership-rc2/dist/index.js');
  assert.equal(typeof adapter.createMembershipDeepSeekAdapter, 'function');
  assert.equal(typeof adapter.createMembershipHost, 'function');
});
