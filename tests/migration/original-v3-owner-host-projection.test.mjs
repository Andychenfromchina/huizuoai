// T6-ORIGINAL-OWNER-R1：原 V3 只读组合（真实 accountOwner）。
//
// 与 tests/migration/authored-cue-host-service.test.mjs 的区别：这里不造夹具，直接读原 V3 台账记录
// 与原 run 的真实工件，走真实 work-service 读入口 + 真实 app/video-settings.mjs Host 适配层
// （assertReportSource / proofreadWork / authoredCueTimeline 三个方法原样截取）+ 真实 Cordis 服务
// 与真实引擎方法，一路读到作品读 DTO（detail + projection:'proofreading'）。
//
// 归属：使用既有原证据给出的真实 accountOwner
//   { platformOrigin:'https://bot8.ssslemon.com', memberId:'ff931491-c19c-4658-81d0-cfbe64f098e1' }
// 其 work-store canonical SHA-256 必须恰为原作品 ownerKey 63316e02…da09。
// 原 artifactPublication.ownerKey 与 recordId 不改；原台账与原 run 全程只读（用例内前后摘要比对）。
// 作品记录只克隆进临时目录的临时台账，不写回真实台账。
//
// 媒体侧接缝只有三处，且都在媒体侧：引擎的源/媒体字节复核（inputAccess）、剪辑文档读取（editing）、
// 摄入缓存校验（verifyIngest，只复核请求自洽并保持当前权威）。本次只验证读投影，不重跑源授权与探测。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = new URL('../../', import.meta.url);
const VIDEO_SETTINGS_SRC = new URL('packages/settings/video-settings/src/', root).href;
const requirers = [
  createRequire(new URL('packages/core/tools/package.json', root)),
  createRequire(new URL('packages/settings/video-settings/package.json', root)),
  createRequire(new URL('package.json', root)),
];
// 真实源码是 TypeScript（含参数属性与标准装饰器），Node 的类型剥离两条路都不支持；
// 这里用仓库自带的 typescript 在内存里按产品编译口径转译，不落盘、不改产品。
const ts = (await import(pathToFileURL(requirers[2].resolve('typescript')).href)).default;
const aliases = {
  '@deepseek-ai/cordis': 'vendor/cordis/lib/index.js',
  '@deepseek-ai/dsh-typert-protocol': 'packages/typert/protocol/lib/index.js',
  '@deepseek-ai/dsh-tools': 'packages/core/tools/lib/index.js',
  '@deepseek-ai/dsh-atomic-write': 'packages/util/atomic-write/lib/index.js',
  '@deepseek-ai/dsh-attachment/types': 'packages/attachment/attachment/lib/types/index.js',
};
registerHooks({
  resolve(specifier, context, next) {
    if (aliases[specifier]) return { url: new URL(aliases[specifier], root).href, shortCircuit: true };
    // src 里若干 .js 说明符指向同目录的 .ts 源文件。
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(VIDEO_SETTINGS_SRC)) {
      const candidate = new URL(specifier, context.parentURL).href;
      if (!existsSync(fileURLToPath(candidate))) {
        const source = candidate.slice(0, -3) + '.ts';
        if (existsSync(fileURLToPath(source))) return { url: source, shortCircuit: true };
      }
    }
    try { return next(specifier, context); }
    catch (error) {
      for (const requirer of requirers) {
        try { return { url: pathToFileURL(requirer.resolve(specifier)).href, shortCircuit: true }; } catch {}
      }
      throw error;
    }
  },
  load(url, context, next) {
    if (url.startsWith(VIDEO_SETTINGS_SRC) && url.endsWith('.ts')) {
      const file = fileURLToPath(url);
      const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, experimentalDecorators: false,
          useDefineForClassFields: true, isolatedModules: true, verbatimModuleSyntax: false, importHelpers: false,
        },
      });
      return { format: 'module', source: outputText, shortCircuit: true };
    }
    return next(url, context);
  },
});

const { default: VideoSettingsService } = await import(new URL('packages/settings/video-settings/src/index.ts', root).href);
const { createVideoWorks } = await import(new URL('app/input/packages/dsh-delivery-results/lib/work-service.js', root).href);
const { VideoWorkStore, digest } = await import(new URL('app/input/packages/dsh-delivery-results/lib/work-store.js', root).href);
const { styleSha256 } = await import(new URL('packages/settings/video-settings/src/style.ts', root).href);
const { createVerifiedIngestPins, verifyArchivedReportCache } =
  await import(new URL('app/input/packages/dsh-local-media-drawing/media-ingest.mjs', root).href);
// Cordis 走真实包链接，而不是手写别名路径。
const cordisUrl = pathToFileURL(requirers[1].resolve('@deepseek-ai/cordis')).href;
const { Context, symbols } = await import(cordisUrl);
const vm = await import('node:vm');

// app/video-settings.mjs 模块作用域里被这三个方法用到的原样实现。
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const appDigest = value => createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
const appHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const appFail = code => { throw Object.assign(new Error(code), { code }); };
const serviceIdentity = value => value?.[symbols.original] ?? value;

const VIDEO_SETTINGS_ROOT = '/Users/andy/Library/Application Support/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/baishang-ai/video-settings';
const LEDGER = process.env.T6_AUTHORED_LEDGER
  ?? join(VIDEO_SETTINGS_ROOT, 'video-works/members/63316e0279d195b67308f227918dbaa3ee1c0138ce4727b47384af37b562da09/ledger.json');
const WORK_ID = '8cc2255a-1dbb-4b01-9950-7c79298ba165';
const ACCOUNT_OWNER = { platformOrigin: 'https://bot8.ssslemon.com', memberId: 'ff931491-c19c-4658-81d0-cfbe64f098e1' };
const OWNER_KEY = '63316e0279d195b67308f227918dbaa3ee1c0138ce4727b47384af37b562da09';
const ORIGINAL_RUN = '/Users/andy/Documents/视频素材/media-output/run-81zrE5';
const sha256File = path => createHash('sha256').update(readFileSync(path)).digest('hex');

async function compose(t) {
  const ledgerBefore = sha256File(LEDGER);
  const manifestBefore = sha256File(join(ORIGINAL_RUN, 'manifest.json'));
  const ledger = JSON.parse(readFileSync(LEDGER, 'utf8'));
  const work = structuredClone(ledger.works[WORK_ID]);
  assert.ok(work, '原作品台账记录必须存在');
  const root = await mkdtemp(join(tmpdir(), 'original-v3-owner-'));
  const accountOwner = ACCOUNT_OWNER;
  const header = { id: work.task.sessionId, cwd: work.cwd, accountOwner };
  const transcriptPath = work.versions[0].snapshot.content.transcripts[0].path;
  const allowedRoots = [work.cwd, dirname(transcriptPath)];
  const registered = [];
  const bindings = {
    root,
    captureOwner: () => ({ accountOwner, ownerEpoch: 'epoch', assertCurrent() {} }),
    session: id => (id === header.id ? header : null),
    requestSha256: value => styleSha256(JSON.parse(JSON.stringify(value))),
    assertContentReadPath: path => {
      if (!allowedRoots.some(base => path === base || path.startsWith(base + '/'))) throw Error('CONTENT_PATH_NOT_AUTHORIZED');
    },
    capabilities: async () => ({ rendererIdentity: { schemaVersion: 1, files: [] }, samples: [], fonts: [] }),
    // 摄入缓存校验是媒体侧接缝；这里只复核请求自洽并保持当前权威。
    verifyIngest: async (ingest, context) => {
      assert.equal(typeof ingest, 'object');
      await context?.assertCurrent?.();
    },
    workActionCapabilities: () => [{ action: 'reviseSubtitle', enabled: true }],
    executeWorkAction: async () => { throw Error('READ_MUST_NOT_EXECUTE'); },
  };
  const host = new Context();
  host.provide('videoSettingsBindings', bindings);
  host.provide('tools', { register: definition => { registered.push(definition.name); return () => {}; } });
  const service = new VideoSettingsService(host);
  const videoSettings = host.get('videoSettings') ?? service;
  assert.equal(typeof videoSettings.authoredCueTimeline, 'function', '真实 Cordis 服务代理必须提供 authoredCueTimeline');
  // 源/媒体访问是夹具接缝：本次只验证读投影，不重跑源授权与探测。
  service.engine.inputAccess = async () => ({});
  service.engine.editing = async () => undefined;

  const app = readFileSync(new URL('app/video-settings.mjs', root2()), 'utf8');
  const start = app.indexOf('    async assertReportSource(input, {');
  const end = app.indexOf('    workActionCapabilities(bound,', start);
  assert.ok(start >= 0 && end > start, '适配层读方法必须仍在原位置');
  const controller = new AbortController();
  const works = createVideoWorks({
    getBindings: () => bindings, workspaceRoot: work.cwd,
    sessionQuery: { listSessions: async () => [header], readSession: async () => ({ session: header, events: [], inheritedEventCount: 0 }) },
  });
  const ctx = { get: name => (name === 'videoSettings' ? videoSettings : name === 'videoWorks' ? works : undefined) };
  const adapter = vm.runInNewContext('({' + app.slice(start, end) + '})', {
    ctx, controller, AbortSignal, fail: appFail, serviceIdentity, digest: appDigest, hash: appHash, join,
    config: { root: VIDEO_SETTINGS_ROOT }, reportCachePins: new Map(),
    createVerifiedIngestPins, verifyArchivedReportCache,
  });
  bindings.assertReportSource = (input, options) => adapter.assertReportSource(input, options);
  bindings.proofreadWork = (bound, options) => adapter.proofreadWork(bound, options);
  bindings.authoredCueTimeline = (bound, options) => adapter.authoredCueTimeline(bound, options);

  const store = new VideoWorkStore(join(root, 'video-works'));
  const ownerKey = digest(accountOwner);
  assert.equal(ownerKey, OWNER_KEY, '真实 accountOwner 的 canonical 摘要必须是原作品 ownerKey');
  await store.update(ownerKey, () => {}, state => { state.works[WORK_ID] = work; });
  t.after(async () => {
    works.close(); await host.fiber.dispose(); await rm(root, { recursive: true, force: true });
    // 原台账与原 run 必须全程只读。
    assert.equal(sha256File(LEDGER), ledgerBefore, '原台账必须未被写入');
    assert.equal(sha256File(join(ORIGINAL_RUN, 'manifest.json')), manifestBefore, '原 run 工件必须未被写入');
  });
  const detail = (version = 3, proofreadOffset = 0) => works.call(
    { action: 'detail', workId: WORK_ID, version, ownerEpoch: 'epoch', projection: 'proofreading', proofreadOffset },
    { sessionId: header.id });
  return { service, videoSettings, bindings, registered, detail, work };
}
function root2() { return new URL('../../', import.meta.url); }

test('Cordis 只有一个包实例（真实包链接与别名路径同源）', async () => {
  const viaAlias = await import('@deepseek-ai/cordis');
  assert.equal(viaAlias.Context, Context);
});

test('正例：真实归属下，原 V3 只读组合的作品读 DTO 拿到真实词级切点', async t => {
  const f = await compose(t);
  // 只有既有三个模型工具被注册；这个读方法不是模型工具。
  assert.deepEqual(f.registered.sort(), ['video_cards', 'video_settings', 'video_settings_render']);
  const response = await f.detail();
  const proofread = response.work.proofread;
  assert.equal(proofread.state, 'available', String(proofread.reason));
  assert.equal(proofread.basis, 'AUTHORED_CUES');
  assert.deepEqual(proofread.splitEvidence, { available: true, reason: null });
  assert.deepEqual(proofread.paging, { offset:0, nextOffset:200, total:302 });
  assert.equal(proofread.words.length, 200);
  const next = (await f.detail(3, proofread.paging.nextOffset)).work.proofread;
  assert.deepEqual(next.paging, { offset:200, nextOffset:null, total:302 });
  assert.equal(next.words.length, 102);
  assert.equal(new Set([...proofread.cues, ...next.cues].map(cue => cue.index)).size, 46);
  const cue3 = proofread.cues[2], cue11 = proofread.cues[10];
  assert.equal(cue3.text, '老铁这次真的有福了');
  assert.deepEqual(cue3.wordIndices, [12, 13, 14, 15, 16, 17, 18, 19]);
  const words = cue3.wordIndices.map(index => proofread.words[index]);
  assert.deepEqual(words.map(word => word.text), ['老', '铁', '这', '次', '真的', '有', '福', '了']);
  assert.deepEqual(words.map(word => word.sourceWordIndex), [15, 16, 17, 18, 19, 20, 21, 22]);
  assert.deepEqual(words.map(word => word.cutBefore), [false, true, true, true, true, true, true, true]);
  // 父版句号与显示词索引是两套编号，读 DTO 必须分清。
  assert.equal(cue11.index, 10);
  assert.deepEqual(cue11.wordIndices, [68, 69, 70, 71, 72, 73, 74, 75]);
  assert.equal(cue11.text, '自己先被这些宠物的');
  // 第 2 句删改的跨度保留原文，尾部“做起来”给出可核的原词号。
  assert.deepEqual(proofread.cues[1].split, { available:true, reason:null });
  assert.deepEqual(proofread.cues[1].wordIndices.map(i => proofread.words[i].sourceWordIndex), [4,5,6,9,11,12,13,14]);
});

test('反例：service 没有该转发时，适配层降级且改字仍可用', async t => {
  const f = await compose(t);
  f.videoSettings.authoredCueTimeline = undefined;
  const proofread = (await f.detail()).work.proofread;
  assert.equal(proofread.state, 'available', String(proofread.reason));
  assert.equal(proofread.basis, 'AUTHORED_CUES');
  assert.deepEqual(proofread.splitEvidence, { available: false, reason: 'PROOFREAD_UNAVAILABLE' });
  // 退回渲染器成片字幕：每句一个合成词，没有任何句内切点。
  assert.equal(proofread.words.length, 46);
  assert.equal(proofread.words.some(word => word.cutBefore === true), false);
});

test('这个读方法不是远程方法，也没有进入生成的远程调用面', async t => {
  const f = await compose(t);
  assert.equal(typeof f.videoSettings.authoredCueTimeline, 'function');
  const sourceRoot = new URL('../../', import.meta.url);
  const lib = new URL('packages/settings/video-settings/lib/', sourceRoot);
  const { TYPERT } = await import(new URL('typert.host.js', lib).href);
  // TYPERT 是 host 侧类型面描述符：Host-only 方法会作为 kind:'method' 出现在 model 的服务成员里，
  // 这不是远程暴露（既有的 assertReportSource / proofreadWork 同样如此）。真正的远程面是 invocations。
  assert.equal(TYPERT.face, 'host');
  const invocations = JSON.stringify(TYPERT.invocations);
  assert.equal(invocations.includes('authoredCueTimeline'), false, '不得进入远程调用面');
  assert.equal(invocations.includes('assertReportSource'), false);
  assert.equal(invocations.includes('proofreadWork'), false);
  // 与既有 Host-only 方法同一待遇：只在类型面里被描述。
  assert.equal(JSON.stringify(TYPERT.model).includes('authoredCueTimeline'), true);
  // 生成的远程客户端与客户端产物里都不得出现。
  assert.equal(readFileSync(new URL('typert.remote-client.js', lib), 'utf8').includes('authoredCueTimeline'), false,
    '不得进入生成的远程客户端');
  assert.equal(readFileSync(new URL('client.js', lib), 'utf8').includes('authoredCueTimeline'), false);
  // 源码侧：没有 @Remote。
  const source = readFileSync(new URL('packages/settings/video-settings/src/index.ts', sourceRoot), 'utf8');
  const declaration = source.indexOf('  authoredCueTimeline(');
  assert.ok(declaration > 0, 'src/index.ts 必须声明该转发');
  const preceding = source.slice(source.lastIndexOf('/**', declaration), declaration);
  assert.equal(preceding.includes('@Remote'), false, 'Host-only 转发不得带 @Remote');
  // 它也不是模型工具：只有既有三个被注册。
  assert.deepEqual(f.registered.sort(), ['video_cards', 'video_settings', 'video_settings_render']);
});
