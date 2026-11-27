import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { createCdpSession } from '../../app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js';
import { createCdpPlatformAdapter } from '../../app/input/packages/dsh-platform-publish/lib/adapters/index.js';
import { createPublishPreflight } from '../../app/input/packages/dsh-platform-publish/lib/publish-preflight.js';

const { JSDOM } = createRequire(new URL('../../packages/client/ui-model-selection/package.json', import.meta.url))('jsdom');
const origin = 'https://channels.weixin.qq.com';
const home = `${origin}/platform`;
// The normal 2026-11-14 21:50:06Z failure bundle retained this exact landing URL,
// but no HTML. The DOM below exercises the existing registered login selectors.
const login = `${origin}/login.html`;
const loginHtml = '<main><h1>微信扫码登录</h1></main>';

function browserFixture(t, { landing = login, html = loginHtml } = {}) {
  const pages = [], navigations = [];
  let connected = true, fronts = 0;
  class Page extends EventEmitter {
    closed = false;
    currentUrl = 'about:blank';
    setDocument(url, text) {
      this.dom?.window.close();
      this.currentUrl = url;
      this.dom = new JSDOM(text, { url, runScripts: 'outside-only', pretendToBeVisual: true });
      this.dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 24, x: 0, y: 0 });
    }
    async goto(url) { navigations.push(url); this.setDocument(landing, typeof html === 'function' ? html() : html); }
    url() { return this.currentUrl; }
    isClosed() { return this.closed; }
    async evaluate(fn, arg) { return this.dom.window.eval(`(${String(fn)})`)(arg); }
    async bringToFront() { fronts++; }
    async close() { this.closed = true; this.emit('close'); this.dom?.window.close(); }
  }
  const context = { pages: () => pages.filter(p => !p.closed), async newPage() { const page = new Page(); pages.push(page); return page; } };
  const browser = Object.assign(new EventEmitter(), { contexts: () => [context], isConnected: () => connected });
  const session = createCdpSession({ chromiumProvider: async () => ({ async connectOverCDP(endpoint) {
    assert.equal(endpoint, 'http://127.0.0.1:9333'); return browser;
  } }) });
  const adapter = createCdpPlatformAdapter({ session });
  const preflight = createPublishPreflight({ adapter, fetchImpl: async () => ({ ok: true,
    json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1/controlled-test-port' }) }) });
  t.after(async () => { await adapter.close(); for (const page of pages) if (!page.closed) await page.close(); connected = false; });
  return { session, adapter, preflight, pages, navigations, fronts: () => fronts };
}

test('registered WeChat home redirect reaches the real preflight reader and reports the login DOM', async t => {
  const f = browserFixture(t);
  const result = await f.preflight.run(['wechat_channels']);
  assert.equal(result.platforms.wechat_channels.status, 'LOGIN_REQUIRED');
  assert.equal(result.platforms.wechat_channels.account_name, null);
  assert.equal(result.platforms.wechat_channels.can_publish, null);
  assert.equal(result.platforms.wechat_channels.evidence.url, login);
  assert.equal(result.ready, false);
  assert.deepEqual(f.navigations, [home]);
  assert.equal(f.pages[0].closed, true);
});

test('a stale Douyin QR tab does not mask a fresh signed-in creator home', async t => {
  const douyinHome = 'https://creator.douyin.com/creator-micro/home';
  let html = '<button>扫码登录</button>';
  const f = browserFixture(t, { landing: douyinHome, html: () => html });
  await f.preflight.openLogin(['douyin']);
  const qrTab = f.pages[0];
  html = '<div class="account-trigger-x"><span class="name-y">测试账号</span></div><div>抖音号：12345678</div><button>发布视频</button>';
  const otherTab = await f.session.newInspectionPage({ origin: new URL(douyinHome).origin, url: douyinHome, purpose: 'douyin-preflight' });
  const result = await f.preflight.run(['douyin']);
  assert.equal(result.platforms.douyin.status, 'READY');
  assert.equal(result.platforms.douyin.account_id, '12345678');
  assert.equal(qrTab.closed, false);
  assert.equal(otherTab.page.closed, false);
  assert.equal(f.pages.filter(page => !page.closed).length, 2);
});

test('registered login page stays open and only actual account DOM makes the next preflight ready', async t => {
  const f = browserFixture(t);
  const opened = await f.preflight.openLogin(['wechat_channels']);
  assert.equal(opened.wechat_channels, true);
  assert.deepEqual(f.navigations, [login]);
  assert.equal(f.pages.length, 1);
  assert.equal(f.pages[0].closed, false);
  assert.equal(f.fronts(), 1);
  const waiting = await f.preflight.run(['wechat_channels']);
  assert.equal(waiting.platforms.wechat_channels.status, 'LOGIN_REQUIRED');
  assert.equal(f.pages.length, 1);
  f.pages[0].setDocument(home, '<div class="finder-nickname">测试账号</div><button>发表视频</button>');
  const ready = await f.preflight.run(['wechat_channels']);
  assert.equal(ready.platforms.wechat_channels.status, 'READY');
  assert.equal(ready.platforms.wechat_channels.account_name, '测试账号');
  assert.equal(ready.platforms.wechat_channels.can_publish, true);
  assert.equal(f.pages.length, 1);
  assert.equal(f.pages[0].closed, false);
});

test('a login URL without registered page landmarks does not become authenticated or a login result', async t => {
  const f = browserFixture(t, { html: '<main>页面加载中</main>' });
  await assert.rejects(f.adapter.preflight({ platform: 'wechat_channels', origin, signal: AbortSignal.timeout(50) }),
    error => error.name === 'TimeoutError' || error.code === 'CDP_NAVIGATION_ROUTE_DRIFT');
  assert.equal(f.pages.every(page => page.closed), true);
});

for (const landing of [`${origin}/unknown-login`, `${login}?next=platform`, `${login}#login`,
  'https://example.invalid/login.html', 'https://user@channels.weixin.qq.com/login.html']) {
  test(`preflight rejects unregistered landing ${landing}`, async t => {
    const f = browserFixture(t, { landing });
    await assert.rejects(f.session.newInspectionPage({ origin, url: home, purpose: 'wechat-channels-preflight' }),
      error => ['CDP_NAVIGATION_ORIGIN_DRIFT', 'CDP_NAVIGATION_ROUTE_DRIFT'].includes(error.code));
    assert.equal(f.pages[0].closed, true);
  });
}

for (const purpose of ['wechat-channels-management', 'wechat-channels-upload', 'wechat-channels-submit', 'douyin-preflight']) {
  test(`${purpose} does not acquire a login-redirect exception`, async t => {
    const f = browserFixture(t);
    await assert.rejects(f.session.newInspectionPage({ origin, url: home, purpose }),
      { code: 'CDP_NAVIGATION_ROUTE_DRIFT' });
    assert.equal(f.pages[0].closed, true);
  });
}

test('preflight purpose cannot authorize an unregistered starting route', async t => {
  const f = browserFixture(t);
  await assert.rejects(f.session.newInspectionPage({ origin, url: `${origin}/platform/post/create`, purpose: 'wechat-channels-preflight' }),
    { code: 'CDP_NAVIGATION_ROUTE_DRIFT' });
});

test('ordinary exact inspection navigation still works', async t => {
  const f = browserFixture(t, { landing: home });
  const opened = await f.session.newInspectionPage({ origin, url: home, purpose: 'wechat-channels-management' });
  assert.equal(opened.page.url(), home);
  assert.equal(opened.page.isClosed(), false);
  await f.session.closeInspectionPage(opened.page);
});

// Normal failure capture: upload had started and only an image input remained.
// Exercise the actual transport with a synchronously removed original node;
// the CDP port is controlled and never connects to a browser or network.
async function detachedFileFixture(t, options = {}) {
  const { mkdtemp, writeFile, realpath, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash, webcrypto } = await import('node:crypto');
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'huizuo-file-binding-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('controlled original sealed video bytes');
  const path = join(dir, 'video.mp4'); await writeFile(path, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const dom = new JSDOM('<input type="file" accept="video/*">', {
    url: 'https://creator.douyin.com/creator-micro/content/upload', runScripts: 'outside-only'
  });
  t.after(() => dom.window.close());
  Object.defineProperty(dom.window.crypto, 'subtle', { value: webcrypto.subtle });
  const node = dom.window.document.querySelector('input');
  const selections = new WeakMap([[node, []]]);
  Object.defineProperty(node, 'files', { get: () => selections.get(node) });
  const evaluate = (fn, value, arg) => dom.window.eval(`(${String(fn)})`)(value, arg);
  let sends = 0, detached = 0, handlesCreated = 0, handlesDisposed = 0;
  const files = options.wrongBytes ? Buffer.from('different selected bytes') : bytes;
  const file = Object.freeze({ name: 'video.mp4', size: files.length, type: 'video/mp4',
    async arrayBuffer() { return files.buffer.slice(files.byteOffset, files.byteOffset + files.byteLength); } });
  const candidates = () => [...dom.window.document.querySelectorAll('input[accept="video/*"]')];
  const locator = {
    async count() { return candidates().length; },
    async evaluateAll(fn, arg) { return evaluate(fn, candidates(), arg); },
    async elementHandles() { return candidates().map(element => {
      handlesCreated++;
      return { async evaluate(fn, arg) { if (options.handleReadFails && sends) throw Error('controlled handle read'); return evaluate(fn, element, arg); },
        async dispose() { handlesDisposed++; } };
    }); }
  };
  const cdp = {
    async send(method, args) {
      if (method === 'DOM.enable') return {};
      if (method === 'DOM.getFlattenedDocument') return { nodes: candidates().map(n => ({ backendNodeId: n === node ? 41 : 42,
        attributes: [...n.attributes].flatMap(a => [a.name, a.value]) })) };
      assert.equal(method, 'DOM.setFileInputFiles');
      assert.equal(args.backendNodeId, 41); assert.deepEqual(args.files, [path]);
      sends++; selections.set(node, [file]);
      if (options.detach !== false) node.remove();
      if (options.clear) selections.set(node, []);
      for (let i = 0; i < (options.replacements ?? 0); i++) {
        const replacement = dom.window.document.createElement('input'); replacement.type = 'file'; replacement.accept = 'video/*';
        if (options.replacementSelected) Object.defineProperty(replacement, 'files', { value: [file] });
        dom.window.document.body.append(replacement);
      }
      if (options.commandFails) throw Error('controlled lost acknowledgement');
      return {};
    }, async detach() { detached++; }
  };
  const page = { locator: () => locator, context: () => ({ newCDPSession: async () => cdp }) };
  const session = createCdpSession({ chromiumProvider: async () => { throw Error('network is forbidden'); } });
  return { node, dom, digest, path, count: () => ({ sends, detached, handlesCreated, handlesDisposed }),
    run: hooks => session.uploadFile(page, 'input[accept="video/*"]', path,
      { requireUnique: true, requireEmpty: true, captureBinding: true, ...hooks }) };
}
for (const replacements of [0, 1]) test(`exact selected video remains byte-bound after synchronous SPA input removal (${replacements} empty replacement)`, async t => {
  const f = await detachedFileFixture(t, { replacements }); const r = await f.run();
  assert.equal(r.accepted, true); assert.equal(r.fileBinding.captured, true);
  assert.equal(r.fileBinding.proof_scope, 'EXACT_MARKED_NODE_POST_DOM_SET');
  assert.equal(r.fileBinding.selected_file_count, 1); assert.equal(r.fileBinding.observed_sha256, f.digest);
  assert.equal(r.fileBinding.observed_name, 'video.mp4'); assert.equal(r.fileBinding.read_error_code, null);
  assert.equal(f.count().sends, 1); assert.equal(f.count().detached, 1);
  assert.equal(f.node.hasAttribute('data-baishang-cdp-upload'), false);
  assert.equal(f.count().handlesCreated, f.count().handlesDisposed);
});
test('connected exact FileList keeps the original transport proof', async t => {
  const f = await detachedFileFixture(t, { detach: false }); const r = await f.run();
  assert.equal(r.fileBinding.observed_sha256, f.digest); assert.equal(r.fileBinding.captured, true); assert.equal(f.count().sends, 1);
});
test('an emptied original FileList cannot become byte proof after detach', async t => {
  const f = await detachedFileFixture(t, { clear: true }); const r = await f.run();
  assert.equal(r.fileBinding.observed_sha256, null); assert.equal(r.fileBinding.selected_file_count, 0); assert.equal(f.count().sends, 1);
});
test('wrong original selected bytes never become the sealed video digest', async t => {
  const f = await detachedFileFixture(t, { wrongBytes: true }); const r = await f.run();
  assert.notEqual(r.fileBinding.observed_sha256, f.digest); assert.equal(f.count().sends, 1);
});
test('ambiguous replacement candidates retain the ambiguous refusal', async t => {
  const f = await detachedFileFixture(t, { replacements: 2 }); const r = await f.run();
  assert.equal(r.fileBinding.captured, false); assert.equal(r.fileBinding.read_error_code, 'CDP_FILE_BINDING_AMBIGUOUS'); assert.equal(f.count().sends, 1);
});
test('lost original reference remains unproven with no second command', async t => {
  const f = await detachedFileFixture(t, { handleReadFails: true }); const r = await f.run();
  assert.equal(r.fileBinding.captured, false); assert.equal(r.fileBinding.observed_sha256, null); assert.equal(f.count().sends, 1);
});
test('owner revocation before mutation sends no file command and releases the original handle', async t => {
  const f = await detachedFileFixture(t);
  await assert.rejects(f.run({ onBeforeMutation() { throw Object.assign(Error('revoked'), { code: 'OWNER_REVOKED' }); } }), { code: 'OWNER_REVOKED' });
  assert.equal(f.count().sends, 0); assert.equal(f.node.hasAttribute('data-baishang-cdp-upload'), false); assert.equal(f.count().handlesCreated, f.count().handlesDisposed);
});
test('a pre-command node replacement remains rejected without selecting another input', async t => {
  const f = await detachedFileFixture(t);
  await assert.rejects(f.run({ onBeforeMutation() { f.node.replaceWith(f.node.cloneNode()); } }), { code: 'CDP_FILE_INPUT_BINDING_DRIFT' });
  assert.equal(f.count().sends, 0); assert.equal(f.count().handlesCreated, f.count().handlesDisposed);
});
test('a lost set-file acknowledgement remains uncertain and is never retried', async t => {
  const f = await detachedFileFixture(t, { commandFails: true });
  await assert.rejects(f.run(), { code: 'CDP_FILE_INPUT_SET_UNCONFIRMED' });
  assert.equal(f.count().sends, 1); assert.equal(f.count().handlesCreated, f.count().handlesDisposed);
});


test('a nonempty replacement input cannot be hidden by proof from the removed original', async t => {
  const f = await detachedFileFixture(t, { replacements: 1, replacementSelected: true }); const r = await f.run();
  assert.equal(r.fileBinding.captured, false); assert.equal(r.fileBinding.observed_sha256, null); assert.equal(f.count().sends, 1);
});

async function actualVideoBindingConsumer() {
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const { basename } = await import('node:path');
  const { isRecord } = await import('../../app/input/packages/dsh-platform-publish/lib/contracts.js');
  const src = await readFile(new URL('../../app/input/packages/dsh-platform-publish/lib/adapters/douyin.js', import.meta.url), 'utf8');
  const digest = src.slice(src.indexOf('function bindingDigest('), src.indexOf('function fileBindingDiagnostic('));
  const consume = src.slice(src.indexOf('function transportVideoBindingSnapshot('), src.indexOf('export async function composeCoverPreviewSnapshot('));
  assert.ok(digest && consume);
  // Actual unchanged pure adapter consumer; no driver/tool or execution port.
  return Function('createHash', 'basename', 'isRecord', 'HEX64', `${digest}
${consume}
return transportVideoBindingSnapshot;`)(createHash, basename, isRecord, /^[a-f0-9]{64}$/);
}

test('the unchanged Douyin byte-binding consumer accepts only the original complete retained File', async t => {
  const consume = await actualVideoBindingConsumer();
  for (const options of [{}, { detach: false }, { clear: true }, { wrongBytes: true }, { replacements: 2 }, { replacements: 1, replacementSelected: true }, { handleReadFails: true }]) {
    const f = await detachedFileFixture(t, options); const r = await f.run();
    const proof = consume(r, { path: f.path, byteSize: Buffer.byteLength('controlled original sealed video bytes'), sha256: f.digest });
    assert.equal(proof.verified, Object.keys(options).length === 0 || options.detach === false, JSON.stringify(options));
    if (proof.verified) assert.match(proof.digest, /^[a-f0-9]{64}$/);
    else assert.equal(proof.digest, null);
    assert.equal(f.count().sends, 1);
  }
});
