import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createCdpSession } from '../../app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js';
import { createCdpPlatformAdapter } from '../../app/input/packages/dsh-platform-publish/lib/adapters/index.js';
import { createPublishPreflight, loginCardPlatform, preflightMessage } from '../../app/input/packages/dsh-platform-publish/lib/publish-preflight.js';

import { preflightGate } from '../../app/input/packages/dsh-platform-publish/lib/tools.js';

const { JSDOM } = createRequire(new URL('../../packages/client/ui-model-selection/package.json', import.meta.url))('jsdom');
const origin = 'https://channels.weixin.qq.com';
const home = `${origin}/platform`;
// The normal 2026-11-14 21:50:06Z failure bundle retained this exact landing URL,
// but no HTML. The DOM below exercises the existing registered login selectors.
const login = `${origin}/login.html`;
const loginHtml = '<main><h1>微信扫码登录</h1></main>';

function browserFixture(t, { landing = login, html = loginHtml, managed } = {}) {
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
    async goto(url) { navigations.push(url); this.setDocument(typeof landing === 'function' ? landing() : landing, typeof html === 'function' ? html() : html); }
    url() { return this.currentUrl; }
    isClosed() { return this.closed; }
    async evaluate(fn, arg) { return this.dom.window.eval(`(${String(fn)})`)(arg); }
    async bringToFront() { fronts++; }
    async close() { this.closed = true; this.emit('close'); this.dom?.window.close(); }
  }
  const context = Object.assign(new EventEmitter(), { pages: () => pages.filter(p => !p.closed), async newPage() { const page = new Page(); pages.push(page); return page; } });
  const browser = Object.assign(new EventEmitter(), { contexts: () => [context], isConnected: () => connected });
  const chromium = {
    async connectOverCDP(endpoint) {
      assert.equal(endpoint, 'http://127.0.0.1:9333'); return browser;
    },
    async launchPersistentContext(directory) {
      assert.equal(directory, managed.directory);
      managed.opens.push(directory);
      return Object.assign(context, {
        browser: () => browser, close: async () => { connected = false; context.emit('close'); },
      });
    },
  };
  const session = createCdpSession({ chromiumProvider: async () => chromium,
    ...(managed && {endpoint: managed.endpoint, managedProfileDirectory: managed.directory}) });
  const adapter = createCdpPlatformAdapter({ session });
  const preflight = createPublishPreflight({ adapter,
    ...(managed && {cdpEndpoint: managed.endpoint, managedProfileKnown: () => managed.opens.length > 0}),
    fetchImpl: async () => {
      if (managed) managed.probes++;
      return { ok: true, json: async () => ({ webSocketDebuggerUrl: managed ? '' : 'ws://127.0.0.1/controlled-test-port' }) };
    },
  });
  t.after(async () => { await adapter.close(); for (const page of pages) if (!page.closed) await page.close(); connected = false; });
  return { session, adapter, preflight, pages, context, navigations, fronts: () => fronts };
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

test('waiting on the same QR after navigation never opens or focuses another tab', async t => {
  const f = browserFixture(t);
  await f.preflight.openLogin(['wechat_channels']);
  f.pages[0].setDocument(home, loginHtml);
  await f.preflight.openLogin(['wechat_channels']);
  await f.preflight.run(['wechat_channels']);
  assert.equal(f.fronts(), 1);
  assert.equal(f.pages.length, 1);
  assert.equal(f.pages[0].closed, false);
});

test('loginBrowser leaves a manually navigated tab open and reads a new original login page', async t => {
  const f = browserFixture(t);
  await f.preflight.openLogin(['wechat_channels']);
  f.pages[0].setDocument(origin + '/platform/post/list', '<main>作品管理</main>');
  const result = await f.preflight.browserAction({ action: 'loginBrowser', platform: 'wechat_channels' });
  assert.equal(result.status, 'LOGIN_REQUIRED');
  assert.equal(result.loginOpened, true);
  assert.equal(f.pages[0].closed, false);
  assert.equal(f.pages[0].url(), origin + '/platform/post/list');
  assert.equal(f.pages.length, 2);
  assert.equal(f.pages[1].url(), login);
});

test('concurrent retained preflight checks leave one registered login tab', async t => {
  const f = browserFixture(t);
  const results = await Promise.all([1, 2].map(() => f.preflight.run(['wechat_channels'], { keepLoginPage: true })));
  assert.ok(results.every(result => result.platforms.wechat_channels.status === 'LOGIN_REQUIRED'));
  assert.equal(f.pages.filter(page => !page.closed).length, 1);
  const held = f.pages.find(page => !page.closed);
  await f.preflight.openLogin(['wechat_channels']);
  assert.deepEqual(f.pages.filter(page => !page.closed), [held]);
});

test('a retained preflight check and a pending login open leave the requested QR tab in front', async t => {
  const f = browserFixture(t);
  const focusing = Promise.withResolvers(), release = Promise.withResolvers();
  const createPage = f.context.newPage.bind(f.context);
  f.context.newPage = async () => {
    const page = await createPage();
    if (f.pages.length === 1) page.bringToFront = async () => { focusing.resolve(); await release.promise; };
    return page;
  };
  const open = f.preflight.openLogin(['wechat_channels']);
  await focusing.promise;
  const result = await f.preflight.run(['wechat_channels'], { keepLoginPage: true });
  release.resolve();
  assert.equal((await open).wechat_channels, true);
  assert.equal(result.platforms.wechat_channels.status, 'LOGIN_REQUIRED');
  assert.deepEqual(f.pages.filter(page => !page.closed).map(page => f.pages.indexOf(page)), [0]);
  await f.preflight.openLogin(['wechat_channels']);
  assert.equal(f.pages.length, 2);
});

for (const [platform, landing] of [['douyin','https://creator.douyin.com/creator-micro/home'],
  ['kuaishou','https://cp.kuaishou.com/article/manage/video'],['wechat_channels',login]]) {
  test(platform+' keeps its first logged-out composer preflight tab throughout the scan', async t => {
    const f=browserFixture(t,{landing,html:platform==='wechat_channels'?loginHtml:'<button>扫码登录</button>'});
    const result=await f.preflight.run([platform],{keepLoginPage:true});
    assert.equal(result.platforms[platform].status,'LOGIN_REQUIRED');
    await f.preflight.openLogin([platform]);
    await f.preflight.run([platform]);
    await f.preflight.openLogin([platform]);
    assert.equal(f.pages.length,1);
    assert.equal(f.pages[0].closed,false);
    assert.equal(f.fronts(),0);
  });
}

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

for (const [name, debuggerUrl, code] of [
  ['empty', '', 'CDP_RESPONSE_INVALID'],
  ['absent', undefined, 'CDP_RESPONSE_INVALID'],
  ['invalid URL', 'configured-test', 'CDP_RESPONSE_INVALID'],
  ['HTTP', 'http://localhost:9333/device', 'CDP_RESPONSE_INVALID'],
  ['nonlocal', 'ws://example.invalid/device', 'CDP_RESPONSE_INVALID'],
  ['fragment', 'ws://localhost:9333/devtools/browser/fixture#tab', 'CDP_RESPONSE_INVALID'],
  ['no authority delimiter', 'ws:localhost/devtools/browser/fixture', 'CDP_RESPONSE_INVALID'],
  ['port zero', 'ws://localhost:0/devtools/browser/fixture', 'CDP_RESPONSE_INVALID'],
  ['userinfo', 'ws://operator@localhost/device', 'CDP_RESPONSE_INVALID'],
  ['v4 loopback', 'ws://127.0.0.1:9333/devtools/browser/fixture', null],
  ['localhost', 'ws://localhost:9333/devtools/browser/fixture', null],
  ['v6 loopback', 'wss://[::1]:9333/devtools/browser/fixture', null],
]) test('TC-051 reports the configured browser response: ' + name, async t => {
  let inspections = 0;
  const gate = createPublishPreflight({
    fetchImpl: async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: debuggerUrl }) }),
    adapter: { preflight: async () => { inspections++; return { loggedIn: false }; } },
  });
  t.after(() => gate.close());
  const result = await gate.run(['kuaishou']);
  assert.equal(result.chrome.error_code, code);
  assert.equal(result.platforms.kuaishou.status, code ? 'CHROME_UNREACHABLE' : 'LOGIN_REQUIRED');
  assert.equal(inspections, code ? 0 : 1);
  assert.match(preflightMessage(result), code ? /调试地址/ : /扫码登录快手/);
});

test('TC-051 a manual check reports the invalid version response and directs the user to the browser', async t => {
  const gate = createPublishPreflight({
    fetchImpl: async () => ({ok:true, json:async () => ({webSocketDebuggerUrl:''})}),
    adapter: { preflight:assert.fail, openLoginPage:assert.fail },
  });
  t.after(() => gate.close());
  let watches = 0;
  const {blocked} = await preflightGate({preflight:gate, platforms:['kuaishou'], autoResume:false, exec:{agent:{session:{header:{id:'tc051-original-session'}}}},
    loginWatcher:{watch() { watches++; return 'watch'; }}});
  assert.equal(blocked.status, 'CHROME_REQUIRED');
  assert.equal(blocked.code, 'CDP_RESPONSE_INVALID');
  assert.equal(blocked.next_action, 'TELL_USER_TO_CHECK_PUBLISH_BROWSER_BEFORE_THE_NEXT_RUN');
  assert.equal(watches, 0);
  assert.equal(blocked.upload_attempted, false);
  assert.equal(blocked.submit_attempted, false);
});

test('FR24 work browser check and sign-in only open an official login after fresh account inspection', async () => {
  let signedIn = true, opened = 0;
  const adapter = {
    preflight: async () => ({ loggedIn: signedIn, canPublish: signedIn, accountId: signedIn ? 'wx-approved' : null, accountName: signedIn ? '原视频号' : null }),
    openLoginPage: async ({ platform, origin }) => { assert.equal(platform, 'wechat_channels'); assert.equal(origin, 'https://channels.weixin.qq.com'); opened++; },
  };
  const gate = createPublishPreflight({ adapter, fetchImpl: async () => ({ ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://localhost/devtools/browser/local-test' }) }) });
  const read = action => gate.browserAction({ action, platform: 'wechat_channels' });
  assert.equal((await read('checkBrowser')).status, 'READY');
  assert.equal((await read('loginBrowser')).status, 'READY');
  assert.equal(opened, 0);
  signedIn = false;
  assert.equal((await read('checkBrowser')).status, 'LOGIN_REQUIRED');
  assert.equal(opened, 0);
  assert.equal((await read('loginBrowser')).loginOpened, true);
  assert.equal(opened, 1);
  await gate.close();
});

test('FR24 a disconnected connection is distinct from login expiry and opens only on the explicit open action', async () => {
  let managed = false, opens = 0, reads = 0;
  const adapter = {
    managedBrowserConnected: () => managed,
    openManagedBrowser: async () => { opens++; managed = true; },
    preflight: async () => { reads++; return { loggedIn: true, canPublish: true, accountName: '测试视频号' }; },
  };
  const gate = createPublishPreflight({ adapter, fetchImpl: async () => { throw new Error('offline'); } });
  const read = action => gate.browserAction({ action, platform: 'wechat_channels' });
  assert.equal((await read('checkBrowser')).status, 'CHROME_UNREACHABLE');
  assert.equal((await read('loginBrowser')).status, 'CHROME_UNREACHABLE');
  assert.deepEqual([opens, reads], [0, 0]);
  assert.equal((await read('openBrowser')).status, 'READY');
  assert.equal((await read('openBrowser')).status, 'READY');
  assert.deepEqual([opens, reads], [1, 2]);
  await gate.close();
});

test('FR24 blank Channels header without an official sign-in landmark is unknown, not an expired account', async t => {
  const { interpretPreflight } = await import('../../app/input/packages/dsh-platform-publish/lib/adapters/preflight.js');
  let opened = 0;
  const raw = interpretPreflight('wechat_channels',{ url:home, names:[], login_prompt_count:0, account_id_present:false });
  const gate = createPublishPreflight({adapter:{preflight:async()=>raw,openLoginPage:async()=>{opened++;}},
    fetchImpl:async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://localhost/devtools/browser/configured-test'})})});
  const status = await gate.browserAction({action:'loginBrowser',platform:'wechat_channels'});
  assert.equal(status.status, 'UNKNOWN');
  assert.equal(status.loginOpened, false);
  assert.equal(opened, 0);
  await gate.close();
});

test('FR24 reattaches the configured browser after it returns without creating a second profile', async () => {
  let connected = true, openCalls = 0;
  const gate = createPublishPreflight({adapter:{
    openManagedBrowser:async()=>{openCalls++;},
    preflight:async()=>({loggedIn:true, accountId:'channel-original'}),
  },fetchImpl:async()=>({ok:true,json:async()=>connected ? {webSocketDebuggerUrl:'ws://localhost/devtools/browser/configured-test'} : {}})});
  const read = action => gate.browserAction({action,platform:'wechat_channels'});
  assert.equal((await read('checkBrowser')).accountId,'channel-original');
  connected = false;
  const lost = await read('openBrowser');
  assert.equal(lost.status,'CHROME_UNREACHABLE'); assert.equal(lost.reconnect,true);
  connected = true;
  assert.equal((await read('checkBrowser')).accountId,'channel-original');
  assert.equal(openCalls,0);
  await gate.close();
});

test('FR24 a cold Host reopens the same managed profile for a bound task and preserves configured-browser precedence', async () => {
  for (const configured of [true,false]) {
    let connected = false, opens = 0;
    const gate = createPublishPreflight({adapter:{
      managedBrowserConnected:()=>connected,
      openManagedBrowser:async()=>{connected=true;opens++;},
      preflight:async()=>({loggedIn:true,accountId:'same-managed-account'}),
    },configuredBrowserKnown:()=>configured,managedProfileKnown:()=>true,fetchImpl:async()=>({ok:false,json:async()=>({})})});
    const response = await gate.browserAction({action:'openBrowser',platform:'wechat_channels',boundBrowser:true});
    assert.equal(opens,configured?0:1);
    assert.equal(response.status,configured?'CHROME_UNREACHABLE':'READY');
    if (configured) assert.equal(response.reconnect,true); else assert.equal(response.accountId,'same-managed-account');
    await gate.close();
  }
});

test('the desktop profile keeps member browser actions on the managed browser across a disconnect', async t => {
  const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
  const { load } = require('js-yaml');
  const template = readFileSync(new URL('../../apps/desktop/resources/profile-templates/profile-cordis.patch.yml', import.meta.url), 'utf8');
  const publish = load(template).flatMap(row => row.insert ?? []).find(row => row.id === 'baishang-platform-publish');
  assert.equal(publish.config.cdpEndpoint ?? null, null);
  let connected = false, opens = 0, probes = 0;
  const gate = createPublishPreflight({
    cdpEndpoint: null, configuredBrowserKnown: () => true,
    fetchImpl: async () => { probes++; return { ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://localhost/devtools/browser/ops' }) }; },
    adapter: {
      managedBrowserConnected: () => connected,
      openManagedBrowser: async () => { opens++; connected = true; },
      preflight: async () => ({ loggedIn: true, accountId: 'member-channel' }),
    },
  });
  t.after(() => gate.close());
  const action = name => gate.browserAction({ platform: 'wechat_channels', action: name, boundBrowser: true });
  for (let i = 0; i < 2; i++) {
    const cold = await action('checkBrowser');
    assert.equal(cold.status, 'CHROME_UNREACHABLE');
    assert.equal(cold.reconnect, false);
    assert.equal((await action('openBrowser')).accountId, 'member-channel');
    assert.equal((await action('checkBrowser')).accountId, 'member-channel');
    connected = false;
  }
  assert.deepEqual({ opens, probes }, { opens: 2, probes: 0 });
});

test('a disconnected member adapter cannot attach subsequent platform reads to an independent browser', async () => {
  let attachments = 0;
  const session = createCdpSession({ endpoint: null, chromiumProvider: async () => ({
    connectOverCDP: async () => { attachments++; throw new Error('independent endpoint'); },
  }) });
  await assert.rejects(session.newInspectionPage({ origin, url: home, purpose: 'wechat-channels-preflight' }),
    { code: 'CDP_CONNECT_FAILED' });
  assert.equal(attachments, 0);
});

test('a desktop login card for another publishing platform can open its own managed sign-in page', async t => {
  const receipt = { schema_version: 'publish-preflight-result.v1', status: 'CHROME_REQUIRED',
    preflight: { platforms: { douyin: { status: 'CHROME_UNREACHABLE' }, kuaishou: { status: 'CHROME_UNREACHABLE' } } } };
  assert.equal(loginCardPlatform(receipt), 'douyin');
  assert.equal(loginCardPlatform(receipt, 'wechat_channels'), null);
  for (const platform of ['douyin', 'kuaishou']) {
    assert.equal(loginCardPlatform(receipt, platform), platform);
    let connected = false;
    const opened = [];
    const gate = createPublishPreflight({ cdpEndpoint: null, adapter: {
      managedBrowserConnected: () => connected,
      openManagedBrowser: async () => { connected = true; },
      preflight: async () => ({ loggedIn: false }),
      openLoginPage: async input => { opened.push(input.platform); },
    } });
    t.after(() => gate.close());
    const read = action => gate.browserAction({ action, platform, boundBrowser: true });
    assert.equal((await read('openBrowser')).status, 'LOGIN_REQUIRED');
    assert.equal((await read('loginBrowser')).loginOpened, true);
    assert.deepEqual(opened, [platform]);
  }
});

for (const stage of ['create','read','close']) test('FR24 work card releases a nonresponding '+stage+' and rereads the actual account with no late page action',async t=>{
  let name='原视频号';
  const f=browserFixture(t,{landing:home,html:()=>'<div class="finder-nickname">'+name+'</div><button>发表视频</button>'});
  const check=()=>f.preflight.browserAction({action:'checkBrowser',platform:'wechat_channels'});
  assert.equal((await check()).accountName,name);
  const operator=await f.context.newPage();operator.setDocument(origin+'/platform/post/create','<main>原页面</main>');
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const originalPage=f.context.newPage.bind(f.context),nativeTimer=globalThis.setTimeout,nativeClear=globalThis.clearTimeout;
  let first=true,latePage=null,expire=null,watched=null;
  t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer=nativeTimer(fn,ms,...args);
    if (first && ms===(stage==='read'?20_000:30_000)) {watched=timer;expire=fn;}
    return timer;
  });
  t.mock.method(globalThis,'clearTimeout',timer=>{ if(timer===watched)expire=null; return nativeClear(timer); });
  t.mock.method(f.context,'newPage',async()=>{
    const page=await originalPage();
    if(!first)return page;
    latePage=page;
    if(stage==='create'){entered.resolve();await release.promise;}
    else {
      const method=stage==='read'?'evaluate':'close',original=page[method].bind(page);
      page[method]=async(...args)=>{entered.resolve();await release.promise;return original(...args);};
    }
    return page;
  });
  const pending=check();await entered.promise;first=false;
  expire?.();
  let timer;
  try {
    const r=await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('work card remains busy after its read window')),200);})]);
    assert.equal(r.status,'BROWSER_UNRESPONSIVE');assert.equal(r.accountName,null);assert.equal(r.accountId,null);assert.equal(r.loginOpened,false);assert.equal(r.reconnect,true);
    name='当前视频号';
    const fresh=await check();assert.equal(fresh.status,'READY');assert.equal(fresh.accountName,name);
    const navigated=f.navigations.length;release.resolve();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(fresh.accountName,name);assert.equal(f.navigations.length,navigated);
    assert.equal(latePage.closed,true);assert.equal(operator.closed,false);assert.equal(operator.url(),origin+'/platform/post/create');
    assert.equal(f.navigations.includes(login),false);assert.equal(f.fronts(),0);
  } finally {clearTimeout(timer);release.resolve();await pending.catch(()=>{});}
});

for (const hasId of [false, true]) {
  test('FR24 responsive page preserves '+(hasId ? 'unique account ID while its name stays empty' : 'missing landmark status'),async t=>{
    const html=hasId ? '<span class="finder-nickname"></span><span class="finder-uniq-id">wx-test-id</span><button>发表视频</button>' : '<main>加载中</main>';
    const f=browserFixture(t,{landing:home,html});
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    const result=f.preflight.browserAction({action:'checkBrowser',platform:'wechat_channels'});
    for(let elapsed=0;elapsed<=20_500;elapsed+=250) {
      await new Promise(resolve=>setImmediate(resolve));
      t.mock.timers.tick(250);
    }
    const response=await result;
    assert.equal(response.status,hasId?'READY':'UNKNOWN');
    assert.equal(response.accountId,hasId?'wx-test-id':null);
    assert.equal(response.accountName,null);
    assert.equal(response.loginOpened,false);
    assert.deepEqual(f.navigations,[home]);
    assert.equal(f.pages[0].closed,true);
  });
}

test('5923 foreground Kuaishou continuation restores its saved member browser before reading the account', async t=>{
  let connected=false,opens=0;
  const gate=createPublishPreflight({cdpEndpoint:null,managedProfileKnown:()=>true,adapter:{
    managedBrowserConnected:()=>connected,openManagedBrowser:async()=>{opens++; connected=true;},
    preflight:async({platform})=>{assert.equal(platform,'kuaishou');return {loggedIn:true,canPublish:true,accountName:'智者大陈'};},
  }});
  t.after(()=>gate.close());
  assert.equal((await gate.run(['kuaishou'])).chrome.reachable,false);
  for(let i=0;i<2;i++){
    const read=await gate.run(['kuaishou'],{restoreManaged:true});
    assert.equal(read.platforms.kuaishou.account_name,'智者大陈');assert.equal(read.ready,true);
  }
  assert.equal(opens,1);
});

for (const [platform, landing] of [['wechat_channels',login], ['douyin','https://creator.douyin.com/creator-micro/home'],
  ['kuaishou','https://cp.kuaishou.com/article/manage/video']]) {
  test(platform+' login card retains its inspection tab from the first open', async t => {
    const f=browserFixture(t,{landing,html:platform==='wechat_channels'?loginHtml:'<button>扫码登录</button>'});
    const result=await f.preflight.browserAction({action:'loginBrowser',platform});
    assert.equal(result.loginOpened,true);
    await f.preflight.browserAction({action:'checkBrowser',platform});
    assert.equal(f.pages.length,1);
    assert.equal(f.pages[0].closed,false);
  });
}

for (const endpoint of [null, 'http://127.0.0.1:9333']) {
  test('TC-051 cold card reopens the original browser before it opens the login page: ' + endpoint, async t => {
    const managed = {endpoint, directory: '/tc051-fixture/publishing-browser', opens: [], probes: 0};
    const first = browserFixture(t, {managed});
    const firstResult = await first.preflight.browserAction({action:'openBrowser', platform:'wechat_channels'});
    assert.equal(firstResult.status, 'LOGIN_REQUIRED');
    assert.equal(firstResult.loginOpened, false);
    await first.preflight.close();
    await first.adapter.close();

    let signedIn = false;
    const signedInPage = '<div class="finder-nickname">原视频号</div><button>发表视频</button>';
    const cold = browserFixture(t, {managed, landing: () => signedIn ? home : login, html: () => signedIn ? signedInPage : loginHtml});
    const read = action => cold.preflight.browserAction({action, platform:'wechat_channels', boundBrowser:true});
    const before = await read('checkBrowser');
    assert.equal(before.status, 'CHROME_UNREACHABLE');
    assert.deepEqual(managed.opens, [managed.directory]);
    const premature = await read('loginBrowser');
    assert.equal(premature.status, 'CHROME_UNREACHABLE');
    assert.equal(premature.loginOpened, false);
    assert.deepEqual(managed.opens, [managed.directory]);
    const reopened = await read('openBrowser');
    assert.equal(reopened.status, 'LOGIN_REQUIRED');
    assert.equal(reopened.loginOpened, false);
    const signedOut = await read('loginBrowser');
    assert.equal(signedOut.status, 'LOGIN_REQUIRED');
    assert.equal(signedOut.loginOpened, true);
    assert.deepEqual(managed.opens, [managed.directory, managed.directory]);
    assert.equal(cold.context.pages().length, 1);
    assert.equal(cold.context.pages()[0].url(), login);

    signedIn = true;
    cold.context.pages()[0].setDocument(home, signedInPage);
    const verified = await read('checkBrowser');
    // A fresh read visits the creator home. The old login page alone cannot prove sign-in.
    assert.equal(verified.status, 'READY');
    assert.equal(verified.accountName, '原视频号');
    assert.equal(verified.loginOpened, false);
    assert.equal(managed.opens.length, 2);
    assert.equal(endpoint === null ? managed.probes === 0 : managed.probes > 0, true);
  });
}

test('TC-051 original card distinguishes invalid CDP, disconnected extension, and signed-out account', async t => {
  for (const [kind, status, code] of [
    ['invalid', 'CHROME_UNREACHABLE', 'CDP_RESPONSE_INVALID'],
    ['extension', 'UNKNOWN', 'PUBLISH_EXTENSION_DISCONNECTED'],
    ['account', 'LOGIN_REQUIRED', undefined],
  ]) {
    const gate = createPublishPreflight({
      configuredBrowserKnown: () => true,
      managedProfileKnown: () => true,
      fetchImpl: async () => ({ok:true,json:async () => ({webSocketDebuggerUrl:
        kind === 'invalid' ? '' : 'ws://localhost:9333/devtools/browser/original'})}),
      adapter: {openManagedBrowser:assert.fail, openLoginPage:assert.fail,
        preflight: async () => {
          assert.notEqual(kind,'invalid');
          if (kind === 'extension') throw Object.assign(Error('bridge disconnected'), {code:'bridge-closed'});
          return {loggedIn:false};
        }},
    });
    t.after(() => gate.close());
    const result = await gate.browserAction({action:kind === 'invalid' ? 'loginBrowser' : 'checkBrowser',platform:'kuaishou',boundBrowser:true});
    assert.equal(result.status,status);
    assert.equal(result.error_code,code);
    assert.equal(result.loginOpened,false);
  }
});
