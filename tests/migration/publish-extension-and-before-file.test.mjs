import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = process.env.HOTPATCH_SOURCE_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const lib = join(root, 'app/input/packages/dsh-platform-publish/lib');
const load = name => import(pathToFileURL(join(lib, name)).href);
const state = await load('publish-task-state.js');
const wechat = await load('adapters/wechat-channels.js');
const executor = await load('executor.js');
const publisher = await load('direct-human-publisher.js');
const preflight = await load('publish-preflight.js');
const tools = await load('tools.js');
const adapters = await load('adapters/index.js');
const preflightPages = await load('adapters/preflight.js');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function sealedWechatAssets(dir) {
  const assets = {};
  for (const [name, content] of [
    ['video', Buffer.from('fixture video bytes')],
    ['copy', Buffer.from('短标题：测试发布流程\n描述：这是一段用于本地回归的发布文案。')],
    ['cover', Buffer.from('fixture cover bytes')],
  ]) {
    const path = join(dir, `${name}.bin`);
    await writeFile(path, content);
    assets[name] = { path, sha256: digest(content), byteSize: content.length };
  }
  return assets;
}
function freshWechatRequest(assets, idempotencyKey) {
  return { platform: 'wechat_channels', origin: wechat.WECHAT_CHANNELS_ORIGIN,
    idempotencyKey, accountClaimKey: 'fixture_account', identityCheckMode: 'SKIPPED_BY_DEFAULT',
    sealedAssets: { video: assets.video, copy: assets.copy, covers: { portrait_3_4: assets.cover } },
    plan: { account: 'fixture_account', schedule: 'IMMEDIATE', publish_intent: 'NEW', replace_target: '',
      aigc_disclosure: 'PLATFORM_UI_REQUIRED', work_match: { mode: 'title_contains', text: '测试' } } };
}

test('a definitive WeChat refusal before file selection closes the claim and permits a new authorized task', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'huizuo-hotpatch-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = state.createPublishTaskStateStore({ hostStateRoot: dir });
  const taskId = 'a'.repeat(64), intentId = 'b'.repeat(64);
  const work = { package_id: 'fixture-package', video_sha256: 'c'.repeat(64) };
  const task = { taskId, intentId, platform: 'wechat_channels', work, authorization: { kind: 'TEST' } };
  const driver = wechat.createWechatChannelsDriver({ session: {} });
  const guarded = state.guardAdapterWithTaskState(driver, store, async () => task);
  let error;
  try {
    await guarded.upload({ platform: 'wechat_channels', origin: wechat.WECHAT_CHANNELS_ORIGIN,
      idempotencyKey: 'fixture-upload', plan: { account: 'fixture_account', schedule: 'IMMEDIATE',
        publish_intent: 'NEW', replace_target: '' } });
  } catch (caught) { error = caught; }
  assert.ok(error, 'the missing sealed asset must stop before any browser action');
  assert.equal(error.code, 'WECHAT_SEALED_ASSETS_REQUIRED');
  assert.equal((await store.get(taskId, 'wechat_channels')).state, 'FAILED_NO_WRITE');
  assert.equal(error.receiptDiagnostic?.schema_version, 'wechat-before-file-diagnostic.v1');
  assert.equal(error.receiptDiagnostic.file_selection_attempted, false);
  assert.equal(error.receiptDiagnostic.upload_started, false);
  const next = await store.open('d'.repeat(64), 'wechat_channels', {
    work, authorization: { kind: 'TEST' }, intentId: 'e'.repeat(64) });
  assert.equal(next.state, 'PREFLIGHT');
  assert.equal(next.file_selections, 0);
});

test('a failed Host list-page read after opening the page never selects video and closes the claim', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'huizuo-hotpatch-page-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assets = await sealedWechatAssets(dir);
  let listOpened = 0, listClosed = 0, fileSelections = 0;
  const session = {
    async newInspectionPage() { listOpened++; return { page: {}, createdForInspection: true }; },
    async closeInspectionPage() { listClosed++; },
    async origin() { throw new Error('simulated Host read failure before file selection'); },
    async setFileInputFiles() { fileSelections++; },
  };
  const store = state.createPublishTaskStateStore({ hostStateRoot: join(dir, 'host') });
  const task = { taskId: '3'.repeat(64), intentId: '4'.repeat(64), platform: 'wechat_channels',
    work: { package_id: 'fixture-package', video_sha256: assets.video.sha256 }, authorization: { kind: 'TEST' } };
  const guarded = state.guardAdapterWithTaskState(wechat.createWechatChannelsDriver({ session }), store, async () => task);
  const request = freshWechatRequest(assets, 'fixture-page-upload');
  const error = await guarded.upload(request).catch(caught => caught);
  assert.equal(error.code, 'WECHAT_UPLOAD_NOT_APPLIED');
  assert.equal(listOpened, 1);
  assert.equal(listClosed, 1);
  assert.equal(fileSelections, 0);
  assert.equal((await store.get(task.taskId, task.platform)).state, 'FAILED_NO_WRITE');
  await assert.rejects(guarded.upload(request), { code: 'PUBLISH_TASK_ACTION_REFUSED' });
  assert.equal(listOpened, 1, 'the original task never retries its page read automatically');
});

test('a Host-owned create page with drifting origin closes before any file selection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'huizuo-hotpatch-create-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const assets = await sealedWechatAssets(dir);
  let now = 0, listOpened = 0, listClosed = 0, actionOpened = 0, actionClosed = 0, fileSelections = 0;
  const listPage = { url: 'https://channels.weixin.qq.com/platform/post/list', kind: 'inspection' };
  const actionPage = { url: 'https://channels.weixin.qq.com/platform/post/create', kind: 'action' };
  const listSnapshot = { listRootVerified: true, rowsScopedToList: true, emptyScopedToList: true,
    rowDomMounted: false, emptyStateVisible: true, loadingOrErrorVisible: false, listReady: true,
    publishEntryVisible: true, publishEntryCandidateCount: 1, publishEntryDisabled: false,
    publishEntryScope: 'SAME_ORIGIN_EXACT_CREATE_PATH', publishEntryPath: '/platform/post/create',
    raw_visible_row_count: 0, rows_truncated: false, rows: [] };
  const session = {
    async newInspectionPage() { listOpened++; return { page: listPage, createdForInspection: true }; },
    async closeInspectionPage() { listClosed++; },
    async newActionPage() { actionOpened++; return { page: actionPage, createdForAction: true }; },
    ownsActionPage(page) { return page === actionPage; },
    async closeActionPage(page) { assert.equal(page, actionPage); actionClosed++; },
    async origin({ page }) { return page === actionPage ? 'https://wrong.example' : wechat.WECHAT_CHANNELS_ORIGIN; },
    async currentUrl(page) { return page.url; },
    async visibleText() { return ''; },
    async getDefaultFrameContext() { return { isDefault: true, name: 'content',
      url: 'https://channels.weixin.qq.com/micro/content/post/list' }; },
    async evaluateDefaultFrame({ label }) { assert.equal(label, 'wechat.list.snapshot'); return listSnapshot; },
    async setFileInputFiles() { fileSelections++; },
  };
  const store = state.createPublishTaskStateStore({ hostStateRoot: join(dir, 'host') });
  const task = { taskId: '8'.repeat(64), intentId: '9'.repeat(64), platform: 'wechat_channels',
    work: { package_id: 'fixture-package', video_sha256: assets.video.sha256 }, authorization: { kind: 'TEST' } };
  const driver = wechat.createWechatChannelsDriver({ session, clock: { now: () => now,
    sleep: async ms => { now += ms; }, pollMs: 1000 } });
  const guarded = state.guardAdapterWithTaskState(driver, store, async () => task);
  const error = await guarded.upload(freshWechatRequest(assets, 'fixture-create-upload')).catch(caught => caught);
  assert.equal(error.code, 'WECHAT_PAGE_ORIGIN_DRIFT');
  assert.equal(listOpened, 1);
  assert.equal(listClosed, 1);
  assert.equal(actionOpened, 1);
  assert.equal(actionClosed, 1, 'the Host-owned action page must not remain open after origin drift');
  assert.equal(fileSelections, 0);
  assert.equal((await store.get(task.taskId, task.platform)).state, 'FAILED_NO_WRITE');
});

test('an uncertain upload failure keeps FILE_SELECTED and refuses a second file selection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'huizuo-hotpatch-uncertain-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = state.createPublishTaskStateStore({ hostStateRoot: dir });
  const task = { taskId: 'f'.repeat(64), intentId: '1'.repeat(64), platform: 'wechat_channels',
    work: { package_id: 'fixture-package', video_sha256: '2'.repeat(64) }, authorization: { kind: 'TEST' } };
  let calls = 0;
  const guarded = state.guardAdapterWithTaskState({ upload: async () => {
    calls++;
    throw new executor.AdapterOperationError('selection may have started', {
      code: 'WECHAT_UPLOAD_CALL_UNCERTAIN', outcome: 'UNCERTAIN' });
  } }, store, async () => task);
  await assert.rejects(guarded.upload({}), { code: 'WECHAT_UPLOAD_CALL_UNCERTAIN' });
  assert.equal((await store.get(task.taskId, task.platform)).state, 'FILE_SELECTED');
  await assert.rejects(guarded.upload({}), { code: 'PUBLISH_TASK_ACTION_REFUSED' });
  assert.equal(calls, 1, 'the adapter may not select the file twice');
});

test('a WeChat text diagnostic cannot prove that video selection never happened', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'huizuo-hotpatch-text-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = state.createPublishTaskStateStore({ hostStateRoot: dir });
  const task = { taskId: '5'.repeat(64), intentId: '6'.repeat(64), platform: 'wechat_channels',
    work: { package_id: 'fixture-package', video_sha256: '7'.repeat(64) }, authorization: { kind: 'TEST' } };
  const diagnostic = { schema_version: 'wechat-text-binding-diagnostic.v1', file_selection_attempted: false,
    upload_started: false };
  const guarded = state.guardAdapterWithTaskState({ upload: async () => {
    const error = new executor.AdapterOperationError('text field failed after video', {
      code: 'WECHAT_TEXT_INPUT_NOT_READY', outcome: 'DEFINITIVE_NOT_APPLIED' });
    error.receiptDiagnostic = diagnostic;
    throw error;
  } }, store, async () => task);
  await assert.rejects(guarded.upload({}), { code: 'WECHAT_TEXT_INPUT_NOT_READY' });
  assert.equal((await store.get(task.taskId, task.platform)).state, 'FILE_SELECTED');
});

test('a verified WeChat before-file diagnostic reaches the receipt without claiming upload', () => {
  const error = new executor.AdapterOperationError('before file', {
    code: 'WECHAT_UPLOAD_NOT_APPLIED', outcome: 'DEFINITIVE_NOT_APPLIED' });
  error.receiptDiagnostic = { schema_version: 'wechat-before-file-diagnostic.v1', stage: 'BEFORE_FILE_SELECTION',
    resuming_bound: false, file_selection_attempted: false, upload_started: false, submit_attempted: false };
  const result = publisher.operationFailure(error, { platform: 'wechat_channels' });
  assert.equal(result.external_effect, 'NOT_APPLIED');
  assert.equal(result.file_selection_attempted, false);
  assert.equal(result.upload_started, false);
  assert.equal(result.diagnostic_snapshot?.schema_version, 'wechat-before-file-diagnostic.v1');
  error.receiptDiagnostic.extra = true;
  const malformed = publisher.operationFailure(error, { platform: 'wechat_channels' });
  assert.equal(malformed.diagnostic_snapshot, undefined);
  assert.equal(malformed.file_selection_attempted, undefined);
});

test('CDP reachable with a closed extension bridge reports connection, not login', async () => {
  const gate = preflight.createPublishPreflight({
    adapter: { async preflight() { throw Object.assign(new Error('bridge closed'), { code: 'bridge-closed' }); } },
    fetchImpl: async () => ({ ok: true, async json() { return { webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/browser/fixture' }; } }),
  });
  const checked = await gate.run(['wechat_channels']);
  assert.equal(checked.chrome.reachable, true);
  assert.equal(checked.platforms.wechat_channels.error_code, preflight.EXTENSION_DISCONNECTED_CODE);
  assert.match(preflight.preflightMessage(checked), /扩展桥未连接/);
  let loginOpens = 0, loginWatches = 0;
  const result = await tools.preflightGate({ preflight: { run: async () => checked,
    openLogin: async () => { loginOpens++; return {}; } }, loginWatcher: { watch: () => { loginWatches++; return 'fixture-watch'; } },
    exec: {}, platforms: ['wechat_channels'], autoResume: true });
  assert.equal(result.blocked.status, 'EXTENSION_REQUIRED');
  assert.equal(result.blocked.code, preflight.EXTENSION_DISCONNECTED_CODE);
  assert.equal(loginOpens, 0);
  assert.equal(loginWatches, 0);
  assert.equal(result.blocked.login.resumes_automatically, false);
  assert.equal(result.blocked.next_action, 'RECONNECT_EXTENSION_THEN_RETRY');
  assert.equal(result.blocked.upload_attempted, false);
});

test('a real login refusal opens a login page; unreachable CDP does not', async () => {
  const reachable = async () => ({ ok: true, async json() {
    return { webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/browser/fixture' };
  } });
  const loggedOut = preflight.createPublishPreflight({
    adapter: { async preflight() { return { loggedIn: false, canPublish: null }; } }, fetchImpl: reachable,
  });
  let opened = 0;
  const checked = await loggedOut.run(['wechat_channels']);
  const login = await tools.preflightGate({ preflight: { run: async () => checked,
    openLogin: async () => { opened++; return { wechat_channels: true }; } }, exec: {},
    platforms: ['wechat_channels'], autoResume: false });
  assert.equal(login.blocked.status, 'LOGIN_REQUIRED');
  assert.equal(login.blocked.login.opened_login_pages.wechat_channels, true);
  assert.equal(opened, 1);
  const offline = preflight.createPublishPreflight({ adapter: { async preflight() { throw Error('must not run'); } },
    fetchImpl: async () => { throw Error('CDP unavailable'); } });
  const unavailable = await offline.run(['wechat_channels']);
  const chrome = await tools.preflightGate({ preflight: { run: async () => unavailable,
    openLogin: async () => { opened++; return {}; } }, exec: {}, platforms: ['wechat_channels'], autoResume: false });
  assert.equal(chrome.blocked.status, 'CHROME_REQUIRED');
  assert.equal(opened, 1);
  assert.equal(chrome.blocked.upload_attempted, false);
});

test('repeated and concurrent login checks reuse one Host-owned login page', async () => {
  const page = preflightPages.PREFLIGHT_PAGES.wechat_channels;
  let opened = 0, fronted = 0, closedByHost = 0;
  const pages = [];
  const session = { newInspectionPage: async () => {
    opened++;
    const controlled = { currentUrl: page.loginUrl, closed: false,
      isClosed() { return this.closed; }, url() { return this.currentUrl; },
      bringToFront: async () => { fronted++; } };
    pages.push(controlled);
    await Promise.resolve();
    return { page: controlled };
  }, closeInspectionPage: async () => { closedByHost++; } };
  const adapter = adapters.createCdpPlatformAdapter({ session });
  const input = { platform: 'wechat_channels', origin: page.origin };
  const [first, second] = await Promise.all([adapter.openLoginPage(input), adapter.openLoginPage(input)]);
  assert.equal(first.opened, true);
  assert.equal(second.opened, true);
  await adapter.openLoginPage(input);
  assert.equal(opened, 1, 'the same live login page must not create another tab');
  assert.ok(fronted >= 1);
  pages[0].currentUrl = 'https://channels.weixin.qq.com/platform/post/list';
  await adapter.openLoginPage(input);
  assert.equal(opened, 2, 'a page that moved away from login is not reused');
  assert.equal(closedByHost, 0, 'a page the user may have navigated remains untouched');
  pages[1].closed = true;
  await adapter.openLoginPage(input);
  assert.equal(opened, 3, 'a closed login page is replaced');
});

test('an extension failure from the adapter provider is reported for the original platform', async () => {
  const service = preflight.createPublishPreflight({
    managedBrowserConnected: () => true,
    adapter: () => { throw Object.assign(new Error('disconnected'), { code: 'BRIDGE_CONNECTION' }); },
  });
  const result = await service.run(['wechat_channels']);
  assert.equal(result.platforms.wechat_channels.error_code, 'PUBLISH_EXTENSION_DISCONNECTED');
  assert.doesNotMatch(preflight.preflightMessage(result), /会自动继续/);
});

test('a mixed preflight receipt retains the other platform’s confirmed login action', () => {
  const receipt = { schema_version: 'publish-preflight-result.v1', status: 'EXTENSION_REQUIRED', preflight: {
    platforms: { wechat_channels: { status: 'UNKNOWN', error_code: 'PUBLISH_EXTENSION_DISCONNECTED' },
      douyin: { status: 'LOGIN_REQUIRED' } },
  } };
  assert.equal(preflight.loginCardPlatform(receipt, 'wechat_channels'), null);
  assert.equal(preflight.loginCardPlatform(receipt, 'douyin'), 'douyin');
  assert.equal(preflight.loginCardPlatform(receipt), 'douyin');
});

test('a still-active login caller can open its page after the original opener cancels', async () => {
  const first = new AbortController(), other = new AbortController();
  let release, opens = 0, closes = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const actual = preflightPages.PREFLIGHT_PAGES.wechat_channels;
  const adapter = adapters.createCdpPlatformAdapter({session:{
    async newInspectionPage() {
      if (++opens === 1) await pending;
      return {page:{url:() => actual.loginUrl}};
    },
    async closeInspectionPage() { closes++; },
  }});
  const open = signal => adapter.openLoginPage({platform:'wechat_channels', origin:actual.origin, signal});
  const a = open(first.signal), b = open(other.signal);
  first.abort();
  release();
  await assert.rejects(a, {name:'AbortError'});
  assert.equal((await b).opened, true);
  assert.deepEqual({opens, closes}, {opens:2, closes:1});
});
