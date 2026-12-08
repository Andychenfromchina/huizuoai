// Build 110 clip/publish fixes: error-code passthrough and contract-field invariants.
// Run with: node --test tests/migration/b110-clipfix-tool-errors.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseThrownText, toolError, familyOf } from '../../app/agent-host/lib/tool-errors.mjs';

test('a coded thrown tool error keeps its specific code instead of the family fallback', () => {
  // pipelines.mjs now emits "Error: <CODE>: <message>"; the old space form could not be parsed.
  const colon = parseThrownText('Error: DIRECT_PUBLISH_MANIFEST_PATH_INVALID: manifestPath必须是工作区内相对路径', 'publish');
  assert.equal(colon.code, 'DIRECT_PUBLISH_MANIFEST_PATH_INVALID');
  assert.equal(colon.detail, 'manifestPath必须是工作区内相对路径');
  const space = parseThrownText('Error: DIRECT_PUBLISH_MANIFEST_PATH_INVALID manifestPath必须是工作区内相对路径', 'publish');
  assert.equal(space.code, null);
});

test('an uncoded thrown tool error keeps its original text', () => {
  const parsed = parseThrownText('Error: something went wrong', 'publish');
  assert.equal(parsed.code, null);
  assert.equal(parsed.detail, 'something went wrong');
});

test('a catalog entry supplies expected when the caller does not', () => {
  const error = toolError({ tool: 'baishang_local_exec', code: 'EMPLOYEE_HOST_RUN_PATH_INVALID', message: 'x' });
  assert.equal(error.expected, 'baishang_local_exec 返回的 output_root 原值');
  assert.equal(error.field, null);
});

test('a catalog retryable value is honoured instead of the permissive default', () => {
  // The anti-replay guard must never read as retryable.
  const consumed = toolError({ tool: 'platform_publish_status_read', code: 'DIRECT_PUBLISH_MESSAGE_ALREADY_CONSUMED', message: 'x' });
  assert.equal(consumed.retryable, false);
  assert.match(consumed.hint, /不要再次提交/u);
  // A family rule still governs a code with no catalog entry.
  const uncertain = toolError({ tool: 'platform_publish_status_read', code: 'DIRECT_PUBLISH_TASK_IN_PROGRESS', message: 'x' });
  assert.equal(uncertain.retryable, true);
});

test('an explicit caller value still wins over the catalog', () => {
  const error = toolError({ tool: 'baishang_local_exec', code: 'EMPLOYEE_HOST_RUN_PATH_INVALID', message: 'x', expected: 'caller', field: 'outputDirectory', retryable: true });
  assert.equal(error.expected, 'caller');
  assert.equal(error.field, 'outputDirectory');
  assert.equal(error.retryable, true);
});

test('an unknown publish code still falls back to PUBLISH_FAILED', () => {
  const error = toolError({ tool: 'platform_publish_status_read', code: undefined, message: 'x' });
  assert.equal(error.code, 'PUBLISH_FAILED');
  assert.equal(familyOf('platform_publish_status_read'), 'publish');
});
