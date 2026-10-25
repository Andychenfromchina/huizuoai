import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCdpSession } from '../../app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js';
const root = fileURLToPath(new URL('../../', import.meta.url));
const dependency = createRequire(resolve(root, 'app/input/packages/dsh-bridge-browser/package.json'));
const ts = createRequire(resolve(root, 'core/packages/client/ui-chat/package.json'))('typescript'), cache = new Map();
function sourceModule(path) {
  if (cache.has(path)) return cache.get(path);
  const exports = {}; cache.set(path, exports);
  const source = readFileSync(path, 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  new Function('require', 'exports', output)(id => {
    if (id === 'ws') return { WebSocket: { OPEN: 1 }, WebSocketServer: class {} };
    if (id === '@deepseek-ai/dsh-home-paths') return sourceModule(resolve(root, 'core/packages/util/home-paths/src/index.ts'));
    if (id.startsWith('.')) return sourceModule(resolve(dirname(path), id));
    return dependency(id);
  }, exports);
  return exports;
}
const { BridgeServer } = sourceModule(resolve(root, 'app/input/packages/dsh-bridge-browser/src/server.ts'));

async function fixture(name, scenario) {
  let pageUrl = 'https://ordinary.invalid/article', frames = [], connected = true, writes = 0;
  const owner = new AbortController(), signal = new AbortController().signal;
  const page = { url: () => pageUrl, frames: () => frames, isClosed: () => false, context: () => context };
  const context = { pages: () => [page], newCDPSession: async () => ({ send: async command => {
    assert.equal(command, 'Target.getTargetInfo'); return { targetInfo: { targetId: 'native-target', type: 'page', url: pageUrl } };
  }, detach: async () => {} }) };
  let contexts = [context];
  const browser = { isConnected: () => connected, contexts: () => contexts };
  const native = createCdpSession({ identityOwnerSignal: owner.signal,
    chromiumProvider: () => ({ connectOverCDP: async endpoint => { assert.equal(endpoint, 'http://127.0.0.1:9333'); return browser; } }) });
  if (scenario === 'creator') pageUrl = 'https://creator.douyin.com/creator-micro/content/post/video';
  if (scenario === 'creator-frame') frames = [{ url: () => 'https://creator.douyin.com/' }];
  if (scenario === 'ordinary-frame') frames = [{ url: () => 'http://ordinary.invalid/frame' }];
  const messages = [], errors = [];
  const bridge = new BridgeServer({ browserTargetIdentity: { async verifyPageTarget(input) {
    const binding = await native.verifyPageTarget(input);
    if (scenario === 'page-changed') pageUrl = 'https://creator.douyin.com/';
    if (scenario === 'frame-changed') frames = [{ url: () => 'https://creator.douyin.com/' }];
    if (scenario === 'context-changed') contexts = [{}];
    if (scenario === 'owner-expired') owner.abort();
    if (scenario === 'unreadable-frame') frames = [{ url() { throw Error('unreadable'); } }];
    if (scenario === 'missing-native-check') return { targetId: binding.targetId, signal: binding.signal, isCurrent: binding.isCurrent };
    return binding;
  } } });
  const connection = { abort: new AbortController(), ws: { readyState: 1, send(text) {
    const message = JSON.parse(text); messages.push(message);
    // Inert extension collaborator: only an accepted preflight can reach a write.
    if (message.t === 'rpc.result' && message.ok && ['browser_click', 'browser_type', 'browser_press'].includes(name)) writes++;
  } } };
  bridge.current = connection;
  const envelope = { schema: 'dsh.browser-provenance.v1', version: 1, sessionId: 'original-session', tabId: 1, windowId: 2, frameId: 0, topLevel: true, documentId: 'original-document', cdpTargetId: 'native-target', claimId: 'original-claim', capturedAt: 1 };
  bridge.provenance.accept(envelope.sessionId, envelope);
  const reference = bridge.provenance.ref(envelope.sessionId);
  const pending = { name, connection, signal, expiresAt: Date.now() + 10000, sessionId: envelope.sessionId,
    identityRequired: true, requiresProvenance: true, expectedProvenance: reference, requestedFrameId: 0,
    cancelLocal(error) { errors.push(error); bridge.pendingTools.delete('call'); }, rejectLocal(error) { errors.push(error); bridge.pendingTools.delete('call'); } };
  bridge.pendingTools.set('call', pending);
  try {
    await bridge.verifyBrowserTarget({ t: 'rpc', id: 'preflight', payload: { callId: 'call', provenance: reference } }, connection);
    return { writes, messages, errors };
  } finally { bridge.pendingTools.clear(); owner.abort(); connected = false; }
}

test('F07 actual bridge and CDP refuse ordinary writes on creator pages and frames before dispatch', async t => {
  for (const name of ['browser_click', 'browser_type', 'browser_press']) await t.test(name, async () => {
    for (const scenario of ['creator', 'creator-frame', 'page-changed', 'frame-changed', 'unreadable-frame', 'missing-native-check']) {
      const result = await fixture(name, scenario);
      assert.equal(result.writes, 0, scenario);
      assert.equal(result.messages.at(-1)?.ok, false, scenario);
      assert.match(result.errors[0]?.message ?? '', /EMPLOYEE_BROWSER_HOST_PUBLISH_REQUIRED/, scenario);
    }
  });
});

test('F07 actual bridge retains ordinary-page interactions, creator reads, and native lifetime guards', async () => {
  for (const name of ['browser_click', 'browser_type', 'browser_press']) {
    const ordinary = await fixture(name, 'ordinary-frame');
    assert.equal(ordinary.writes, 1, name); assert.equal(ordinary.messages.at(-1)?.ok, true);
    for (const scenario of ['context-changed', 'owner-expired']) {
      const expired = await fixture(name, scenario);
      assert.equal(expired.writes, 0); assert.equal(expired.messages.at(-1)?.ok, false);
    }
  }
  const read = await fixture('browser_get_text', 'creator');
  assert.equal(read.messages.at(-1)?.ok, true); assert.equal(read.writes, 0);
});
