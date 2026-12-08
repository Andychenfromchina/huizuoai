// 缺口1 的真实 Cordis 组合测试：真实 app/video-settings.mjs apply(ctx, config) Host 适配层
// + 真实 VideoSettingsService（源码转译，含真实引擎）+ 真实 work-service 读入口，
// 一直读到作品读 DTO（detail + projection:'proofreading'）。
//
// 覆盖：Host-only 转发确实存在且被真实适配层调用；适配层保留了 caller、assertCurrent、
// readBase/readSourceSession 与当前成员校验；service 缺该转发时适配层按既有门禁降级且改字仍可用；
// 该方法不是模型工具，也没有进入远程描述符。
//
// 数据：tests/migration/fixtures/authored-cues-v3.json 的原 V3 真实证据原值（46 句成片字幕、
// 46 个渲染器合成词、封存四段区间、30000/1001 源帧率、原片 322 个转写词）。
// 作品与 run 在临时目录内由真实 createHostRuns 拥有；不读写真实台账与真实媒体目录。
//
// 夹具接缝只有两处，且都在媒体侧：引擎的源/媒体字节复核（inputAccess）与摄入缓存校验（verifyIngest）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// 真实源码是 TypeScript（含参数属性与标准装饰器），Node 的类型剥离两条路都不支持；
// 这里用仓库自带的 typescript 在内存里按产品编译口径转译，不落盘、不改产品。
const root = new URL('../../', import.meta.url);
const VIDEO_SETTINGS_SRC = new URL('packages/settings/video-settings/src/', root).href;
const requirers = [
  createRequire(new URL('packages/core/tools/package.json', root)),
  createRequire(new URL('packages/settings/video-settings/package.json', root)),
  createRequire(new URL('package.json', root)),
];
const ts = (await import(pathToFileURL(requirers[2].resolve('typescript')).href)).default;
const aliases = {
  '@deepseek-ai/cordis': 'vendor/cordis/lib/index.js',
  '@deepseek-ai/dsh-typert-protocol': 'packages/typert/protocol/lib/index.js',
  '@deepseek-ai/dsh-tools': 'packages/core/tools/lib/index.js',
  '@deepseek-ai/dsh-atomic-write': 'packages/util/atomic-write/lib/index.js',
  '@deepseek-ai/dsh-attachment/types': 'packages/attachment/attachment/lib/types/index.js',
};
// 既有解析方式：真实包链接 packages/settings/video-settings/node_modules/@deepseek-ai/*。
// 被转译的产品源码与测试自身都经同一个 createRequire 落到同一个文件，保证只有一个 Cordis 实例；
// 解析不到时才退回仓库内的相对路径。
const aliasUrls = new Map();
for (const [specifier, fallback] of Object.entries(aliases)) {
  for (const requirer of requirers) {
    try { aliasUrls.set(specifier, pathToFileURL(requirer.resolve(specifier)).href); break; } catch {}
  }
  if (!aliasUrls.has(specifier)) aliasUrls.set(specifier, new URL(fallback, root).href);
}
registerHooks({
  resolve(specifier, context, next) {
    if (aliasUrls.has(specifier)) return { url: aliasUrls.get(specifier), shortCircuit: true };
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

// 测试自身不再从 tests/migration 直接 import 裸包：那里没有根链接。
const { Context } = requirers[1]('@deepseek-ai/cordis');
assert.equal(typeof Context, 'function', '真实 Cordis Context 必须可用');
const binding = await import('../../app/video-settings.mjs');
const { VideoSettingsService } = await import('../../packages/settings/video-settings/src/index.ts');
const { styleSha256 } = await import('../../packages/settings/video-settings/src/style.ts');
const { createVideoWorks } = await import('../../app/input/packages/dsh-delivery-results/lib/work-service.js');
const { VideoWorkStore, canonical, digest } = await import('../../app/input/packages/dsh-delivery-results/lib/work-store.js');
const { createHostRuns } = await import('../../app/input/guard/lib/host-runs.js');

const fixture = JSON.parse(readFileSync(new URL('./fixtures/authored-cues-v3.json', import.meta.url), 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// 原 V3 真实封存数据，全程只读：完整请求、23 件工件、摘要与 26 条渲染命令。
// 临时作品无法重跑一次真实渲染，所以把 singleFinalEvidence 的校验对象重绑到这份原件上，
// 校验方法本身仍是引擎的真实实现。
const ORIGINAL_RUN = '/Users/andy/Documents/视频素材/media-output/run-81zrE5';
assert.ok(existsSync(join(ORIGINAL_RUN, 'manifest.json')),
  '本组合需要原 V3 的真实封存数据（只读）：缺少 ' + ORIGINAL_RUN + ' 时无法验证真实词级投影');
const ORIGINAL_MANIFEST_SHA256 = '294f765e8c7bf072cf0751541edf610ada110983f8f731908497fc512b971cda';
const originalManifestBytes = readFileSync(join(ORIGINAL_RUN, 'manifest.json'));
assert.equal(sha(originalManifestBytes), ORIGINAL_MANIFEST_SHA256, '原 V3 manifest 必须与已复核摘要一致');
const originalManifest = JSON.parse(originalManifestBytes);
const originalRequest = JSON.parse(readFileSync(join(ORIGINAL_RUN, 'host-request.json')));
const originalResultBytes = readFileSync(join(ORIGINAL_RUN, 'render-result.json'));
assert.equal(sha(originalResultBytes), originalManifest.facts.rendererResult.sha256, '原 V3 渲染结果摘要必须一致');
const originalResult = JSON.parse(originalResultBytes);
assert.equal(originalResult.requestSha256, originalManifest.request_sha256);
assert.deepEqual(originalResult.artifacts, originalManifest.artifacts);
const originalEditArtifact = originalManifest.artifacts.find(item => item.role === 'editing');
const originalEditBytes = readFileSync(join(ORIGINAL_RUN, originalEditArtifact.path));
assert.equal(sha(originalEditBytes), originalEditArtifact.sha256, '原 V3 editing 回执摘要必须一致');
const originalEvidence = JSON.parse(originalEditBytes);
const SESSION_ID = 'session-authored-cue-host';
const TASK_ID = 'task-authored-cue-host';
const WORK_ID = 'work-authored-cue-host';

// afterOptionalRead 在真实适配层完整返回之后、work-service 复核之前执行一次，用来复现
// 「可选词证据读取期间原会话或继承时间线发生变化」。
async function compose(t, { afterOptionalRead = null } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'authored-cue-host-')));
  await mkdir(join(cwd, 'media-output'), { mode: 0o700 });
  const runs = createHostRuns(join(cwd, 'media-output'));
  const run = runs.allocate();
  const put = async (path, value) => {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : canonical(value));
    await mkdir(dirname(join(run, path)), { recursive: true });
    await writeFile(join(run, path), bytes);
    return { path, sha256: sha(bytes), bytes: bytes.length };
  };

  const accountOwner = { platformOrigin: 'https://fixture.invalid', memberId: 'fixture' };
  const ownerKey = digest(accountOwner);
  const task = { sessionId: SESSION_ID, taskId: TASK_ID };
  // 原片只读：使用原 V3 的真实路径，夹具绝不写入原件。
  const source = { kind: 'video', path: originalRequest.source.path, sha256: fixture.sourceSha256 };
  assert.ok(source.path.endsWith('DJI_20260803194622_0007_D.MP4'), '必须使用原 V3 的只读原片');
  assert.equal(source.sha256, originalRequest.source.sha256);

  // 原片转写：只用到词级时间与文本；wav 仅以摘要参与一致性校验，不读字节。
  const lastEnd = Math.max(...fixture.sourceWords.map(word => word.end));
  const transcript = {
    schema_version: 'baishang-local-wav-transcript.v1',
    status: 'TRANSCRIBED_NOT_QC',
    source: { sha256: fixture.rootWav.sha256, samples: Math.ceil(lastEnd * 16000) + 16000 },
    words: fixture.sourceWords.map(word => ({ word: word.text, start: word.start, end: word.end })),
  };
  const transcriptFile = await put('root/transcript.json', transcript);
  const wavFile = { path: join(cwd, 'source.wav'), sha256: fixture.rootWav.sha256 };
  await writeFile(wavFile.path, 'controlled wav bytes');

  const snapshot = {
    id: 'snapshot-authored-cue-host', sessionId: task.sessionId, taskId: task.taskId, version: 3,
    ownerKey, workId: WORK_ID, displayId: WORK_ID,
    operationId: 'operation-authored-cue-host', reservationId: 'reservation-authored-cue-host',
    defaultsRevision: 'a'.repeat(64),
    targets: [{ kind: 'subtitle' }],
    subtitleDisplay: { basis: 'AUTHORED_CUES' },
    content: { subtitleCues: fixture.authoredCues },
    ingest: { clock: { frameRate: fixture.frameRate } },
    rendererIdentity: { schemaVersion: 1, files: [] },
    source,
    redoOfVersion: 2,
  };
  snapshot.sha256 = styleSha256(snapshot);
  const input = {
    schemaVersion: 1, mode: 'final', outputRoot: run, snapshot,
    source, content: { subtitleCues: fixture.authoredCues },
    subtitleDisplay: { basis: 'AUTHORED_CUES' },
    runtime: {}, editing: { audio: { loudness: { enabled: false } } },
  };
  const requestSha256 = styleSha256(input);
  await put('host-request.json', input);

  const video = { kind: 'video', role: 'final-video', renderGraphVersion: 1, ...await put('final.mp4', 'controlled final bytes'), width: 1920, height: 1080, parentSha256: source.sha256 };
  const mappedDoc = { provenance: 'AUTHORED_TIMED_SUBTITLES_NOT_ASR', asr_run: false, authored_cues: fixture.authoredCues };
  const mapped = { kind: 'transcript', role: 'mapped-transcript', ...await put('editing/mapped-transcript.json', mappedDoc) };
  const subtitleDoc = {
    schemaVersion: 1, status: 'SUBTITLE_DATA_NOT_QC', videoSha256: video.sha256,
    binding: { requestSha256, snapshot: { id: snapshot.id, sha256: snapshot.sha256, workId: WORK_ID, version: 3 } },
    transcripts: [{ sha256: mapped.sha256 }],
    words: fixture.rendererWords.map(word => ({ word: word.word, start: word.start, end: word.end })),
    cues: fixture.outputCues,
  };
  const subtitle = { kind: 'transcript', role: 'final-subtitle', ...await put('editing/final-subtitles.json', subtitleDoc) };
  const editing = { kind: 'receipt', role: 'editing', ...await put('editing/editing.json', { segments: fixture.segments }) };
  const snapshotPin = await put('snapshot.json', snapshot);
  const manifestPin = await put('manifest.json', { schema_version: 'baishang-video-settings-manifest.v1', session_id: task.sessionId, task_id: task.taskId, version: 3, request_sha256: requestSha256, artifacts: [video, mapped, subtitle, editing] });
  runs.finish(run);

  const receipt = {
    schema_version: 'baishang-video-settings-render.v1', session_id: task.sessionId, task_id: task.taskId,
    operation_id: snapshot.operationId, reservation_id: snapshot.reservationId,
    work_id: WORK_ID, version: 3, redo_of_version: 2, output_root: run, request_sha256: requestSha256,
    snapshot: { id: snapshot.id, sha256: snapshot.sha256, path: snapshotPin.path, file_sha256: snapshotPin.sha256 },
    manifest_path: manifestPin.path, manifest_sha256: manifestPin.sha256,
    artifacts: [video, mapped, subtitle, editing],
  };
  const ledgerArtifacts = receipt.artifacts.map(item => ({ kind: item.kind, path: relative(cwd, join(run, item.path)), sha256: item.sha256 }));
  const rootSnapshot = {
    source: { kind: 'video', path: source.path, sha256: source.sha256 },
    content: { transcripts: [{ path: join(run, transcriptFile.path), sha256: transcriptFile.sha256 }], wav: wavFile },
    redoOfVersion: null,
  };
  const version = (number, kind, versionSnapshot, versionReceipt) => ({
    version: number, kind, status: 'COMPLETED',
    operationId: `operation-authored-cue-host-${number}`, reservationId: `reservation-authored-cue-host-${number}`,
    requestDigest: 'b'.repeat(64), snapshot: versionSnapshot,
    ...(versionReceipt ? { receipt: versionReceipt, artifacts: ledgerArtifacts } : { artifacts: [] }),
  });
  const work = {
    workId: WORK_ID, displayId: WORK_ID, title: '真实组合：作者整句字幕读投影', cwd, task,
    grants: { [task.sessionId]: { enabled: true, revision: 1 } },
    versions: [
      version(1, 'make', rootSnapshot, null),
      version(2, 'repair', { ...rootSnapshot, redoOfVersion: 1 }, null),
      version(3, 'repair', snapshot, receipt),
    ],
  };

  // 真实 Host：apply(ctx, config) 提供真实 videoSettingsBindings（含真实适配层方法）。
  const header = { id: task.sessionId, cwd, accountOwner };
  const session = { id: task.sessionId, header };
  let revoked = false;
  const ctx = new Context();
  const registered = [];
  for (const [name, value] of Object.entries({
    membershipSession: { captureBusinessSession: () => ({ accountOwner, assertCurrent() { if (revoked) throw Object.assign(Error('MEMBER_CHANGED'), { code: 'MEMBER_CHANGED' }); } }) },
    sessions: { get: id => (id === task.sessionId ? session : undefined) },
    agents: { get() {} },
    attachments: { root: cwd },
    fileUploads: { registerMediaPreflight: () => () => {} },
    sessionProjections: { stateOf: () => undefined },
    tools: { register: definition => { registered.push(definition.name); return () => {}; } },
  })) ctx.provide(name, value);
  const pin = async name => {
    const path = join(cwd, name);
    const bytes = Buffer.from('inert pinned binary fixture');
    await writeFile(path, bytes);
    return { path, sha256: sha(bytes) };
  };
  const runtime = { ffmpeg: await pin('ffmpeg'), ffprobe: await pin('ffprobe') };
  const asr = { runtimeManifest: await pin('asr-manifest'), worker: await pin('asr-worker'), producer: await pin('asr-producer') };
  await ctx.plugin(binding, { root: cwd, runtime, asr, pathProtection: { workspaceRoot: cwd } });
  const bindings = ctx.get('videoSettingsBindings');
  assert.equal(typeof bindings.authoredCueTimeline, 'function', '真实适配层必须提供 authoredCueTimeline');

  const service = new VideoSettingsService(ctx);
  // 媒体侧接缝：本次只验证读投影，不重跑源字节复核与摄入缓存校验。
  service.engine.bindings = { ...service.engine.bindings, verifyIngest: async () => {} };
  service.engine.inputAccess = async () => ({});
  // 测试专用媒体接缝：singleFinalEvidence 仍由引擎的真实方法执行，但校验对象是原 V3 的完整请求、
  // 23 件工件、摘要与 26 条命令；临时作品的内容必须与原 V3 绑定一致，且真实方法必须原样读回原件证据。
  const verifyOriginalMedia = service.engine.singleFinalEvidence.bind(service.engine);
  service.engine.singleFinalEvidence = async (artifacts, input, requestHash, id) => {
    assert.equal(input.source.sha256, originalEvidence.source.sha256);
    assert.deepEqual(input.content.subtitleCues, originalEvidence.reeditSource.originalContent.subtitleCues);
    assert.deepEqual(originalEvidence.segments, fixture.segments);
    const checked = await verifyOriginalMedia(originalManifest.artifacts, originalRequest, originalManifest.request_sha256, id, originalResult.commands);
    assert.deepEqual(checked, originalEvidence);
    return checked;
  };

  // 记录真实适配层交给真实 service 的调用形状；仍然委托给真实实现。
  const calls = [];
  const forwarded = service.authoredCueTimeline;
  service.authoredCueTimeline = function (...args) { calls.push(args); return forwarded.apply(this, args); };

  // runtimeBindings 只构造一次，getBindings 永远返回这同一个对象：capture() 以
  // getBindings() !== bindings 判定 MEMBER_CHANGED，若每次调用都新建对象，注入的
  // SOURCE_CHANGED / run 归属失效会先被 MEMBER_CHANGED 掩盖。正常路径仍返回原 bindings。
  const runtimeBindings = afterOptionalRead
    ? { ...bindings, authoredCueTimeline: async (...args) => {
      try { return await bindings.authoredCueTimeline(...args); }
      // 适配层无论正常返回还是抛出，变化都发生在它结束之后、work-service 复核之前。
      finally { await afterOptionalRead(); }
    } }
    : bindings;
  // 记录 getBindings 实际交出去过的对象身份，用例里断言它只有一个。
  const deliveredIdentities = new Set();
  const works = createVideoWorks({
    getBindings: () => { deliveredIdentities.add(runtimeBindings); return runtimeBindings; },
    workspaceRoot: cwd,
    sessionQuery: { listSessions: async () => [header], readSession: async () => ({ session: header, events: [], inheritedEventCount: 0 }) },
  });
  ctx.provide('videoWorks', works);
  const store = new VideoWorkStore(join(bindings.root, 'video-works'));
  await store.update(ownerKey, () => {}, state => { state.works[WORK_ID] = work; });
  t.after(async () => { works.close(); await ctx.fiber.dispose(); await rm(cwd, { recursive: true, force: true }); });

  const detail = (versionNumber = 3, proofreadOffset = 0) => works.call(
    { action: 'detail', workId: WORK_ID, version: versionNumber, ownerEpoch: bindings.captureOwner().ownerEpoch, projection: 'proofreading', proofreadOffset },
    { sessionId: task.sessionId });
  return { ctx, service, bindings, runtimeBindings, deliveredIdentities, registered, calls, detail, header,
    transcriptPath: join(run, transcriptFile.path),
    // 媒体归属（checkRun）只被四项复核覆盖：删除 finished 标记即让 run 不再归属本作品。
    finishedMarker: join(cwd, 'media-output', '.finished-' + basename(run) + '.json'),
    revoke: () => { revoked = true; } };
}

test('正例：真实适配层把 caller、assertCurrent、readBase/readSourceSession 交给真实 service 的 Host-only 转发', async t => {
  const f = await compose(t);
  assert.equal(typeof f.service.authoredCueTimeline, 'function');
  const response = await f.detail();
  const proofread = response.work.proofread;
  assert.equal(proofread.state, 'available', String(proofread.reason));
  assert.equal(proofread.basis, 'AUTHORED_CUES');
  assert.deepEqual(proofread.paging, { offset:0, nextOffset:200, total:302 });
  assert.equal(proofread.words.length, 200);
  const next = (await f.detail(3, proofread.paging.nextOffset)).work.proofread;
  assert.deepEqual(next.paging, { offset:200, nextOffset:null, total:302 });
  assert.equal(next.words.length, 102);
  assert.equal(new Set([...proofread.cues, ...next.cues].map(cue => cue.index)).size, 46);
  assert.deepEqual(proofread.splitEvidence, { available: true, reason: null });
  assert.equal(proofread.cues[2].text, '老铁这次真的有福了');
  // 第三句覆盖源词 15–22，并且存在可用切点：源词 19「真的」之前可下刀。
  const wordsByIndex = new Map(proofread.words.map(word => [word.wordIndex, word]));
  const thirdWords = proofread.cues[2].wordIndices.map(index => wordsByIndex.get(index));
  assert.equal(thirdWords.every(Boolean), true);
  const thirdSource = thirdWords.map(word => word.sourceWordIndex);
  assert.deepEqual([Math.min(...thirdSource), Math.max(...thirdSource)], [15, 22]);
  assert.equal(proofread.cues[2].split?.available, true);
  const cut = thirdWords.find(word => word.sourceWordIndex === 19);
  assert.equal(cut.text, '真的');
  assert.equal(cut.cutBefore, true);
  assert.equal(f.calls.length, 2, '每次真实分页读取恰调用 service.authoredCueTimeline 一次');
  const [bound, caller, control] = f.calls[0];
  assert.equal(bound.reservation.workId, WORK_ID);
  assert.equal(bound.reservation.version, 3);
  assert.deepEqual(caller, { sessionId: SESSION_ID });
  assert.equal(typeof control.signal, 'object');
  assert.equal(typeof control.assertCurrent, 'function');
  assert.equal(typeof control.readSourceSession, 'function');
  assert.equal(typeof control.readBase, 'function', '适配层必须提供只读基线版本读取');
  // readBase 只允许读本作品自己的更早版本。
  const base = await control.readBase(2);
  assert.equal(base.reservation.workId, WORK_ID);
  assert.equal(base.reservation.version, 2);
  // 当前成员校验贯穿到 service：撤销后适配层传入的 assertCurrent 必须拒绝。
  f.revoke();
  await assert.rejects(control.assertCurrent(), { code: 'MEMBER_CHANGED' });
});

test('反例：service 没有该转发时，适配层降级且改字仍可用', async t => {
  const f = await compose(t);
  f.ctx.set('videoSettings', Object.create(f.service, { authoredCueTimeline: { value: undefined } }));
  const proofread = (await f.detail()).work.proofread;
  assert.equal(proofread.state, 'available', String(proofread.reason));
  assert.equal(proofread.basis, 'AUTHORED_CUES');
  assert.deepEqual(proofread.splitEvidence, { available: false, reason: 'PROOFREAD_UNAVAILABLE' });
  // 退回渲染器成片字幕：每句一个合成词，没有任何句内切点。
  assert.equal(proofread.words.length, 46);
  assert.equal(proofread.words.some(word => word.cutBefore === true), false);
  assert.equal(f.calls.length, 0);
});

test('可选词证据缺失但四项授权仍有效：保留封存 46 句与同一草稿键，不终止投递', async t => {
  const f = await compose(t);
  const before = (await f.detail()).work.proofread;
  assert.equal(before.state, 'available', String(before.reason));
  assert.equal(before.paging.total, 302);
  const rest = (await f.detail(3, before.paging.nextOffset)).work.proofread;
  assert.equal(new Set([...before.cues, ...rest.cues].map(cue => cue.index)).size, 46);
  // 可选证据（引擎为推导真实词界而读的原片转写）缺失；基础访问与四项授权不变。
  await rm(f.transcriptPath, { force: true });
  const proofread = (await f.detail()).work.proofread;
  assert.equal(proofread.state, 'available', String(proofread.reason));
  assert.equal(proofread.basis, 'AUTHORED_CUES');
  assert.equal(proofread.cues.length, 46);
  assert.equal(proofread.words.length, 46);
  assert.equal(proofread.cues[2].text, '老铁这次真的有福了');
  assert.equal(proofread.splitEvidence?.available, false, '没有词证据时必须单列不可分行原因');
  assert.ok(proofread.splitEvidence?.reason, '必须给出不可用的原因');
  // 草稿键不变：客户端按 sourceSha256 + transcriptSha256s 定位草稿，旧改字不会因这次回退丢失。
  assert.equal(proofread.sourceSha256, before.sourceSha256);
  assert.deepEqual(proofread.transcriptSha256s, before.transcriptSha256s);
  assert.equal(f.calls.length, 3, '成功两页和降级一页都真实调用了 service 转发');
});

test('可选词证据读取期间原会话变化：必须终止投递，不能降级成普通 proofread.reason 继续回显', async t => {
  // 变化发生在 service 读取期间：真实适配层随后的复核会抛出，work-service 不得把它吞成原因。
  const during = await compose(t);
  const original = during.service.authoredCueTimeline;
  let mutatedDuring = false;
  during.service.authoredCueTimeline = async function (...args) {
    // 变化发生在这次读取进行中：媒体归属在读取期间失效。
    if (!mutatedDuring) { mutatedDuring = true; await rm(during.finishedMarker, { force: true }); }
    return original.apply(this, args);
  };
  // 媒体归属失效必须终止投递，而不是回显 46 句。host-runs 以 Error(message) 抛出，无 code 属性。
  const runAuthority = error => String(error?.code ?? error?.message ?? '').startsWith('EMPLOYEE_HOST_RUN_');
  await assert.rejects(during.detail(), runAuthority);
  assert.equal(mutatedDuring, true, '变化必须发生在这次读取期间');

  // 变化发生在适配层完整返回之后：work-service 自己的投递前四项复核必须仍然拦住，
  // 不能把 run 归属失效降级成普通 proofread.reason 后继续回显 46 句。
  let mutatedAfter = false;
  const after = await compose(t, { afterOptionalRead: async () => { if (!mutatedAfter) { mutatedAfter = true; await rm(after.finishedMarker, { force: true }); } } });
  await assert.rejects(after.detail(), runAuthority);
  assert.equal(mutatedAfter, true, '变化必须发生在适配层返回之后');
  // 注入的变化必须以它自己的原因被拒，不能被绑定身份变化（MEMBER_CHANGED）掩盖。
  assert.equal(after.deliveredIdentities.size, 1, 'getBindings 必须始终返回同一个 bindings 对象');
  assert.notEqual(after.runtimeBindings, after.bindings, '注入路径用的是只构造一次的 runtimeBindings');

  // 原会话在读取期间变化同样必须终止投递，而不是变成一行 proofread.reason。
  const session = await compose(t);
  const sessionOriginal = session.service.authoredCueTimeline;
  let mutatedSession = false;
  session.service.authoredCueTimeline = async function (...args) {
    if (!mutatedSession) { mutatedSession = true; session.header.title = 'changed during the optional read'; }
    return sessionOriginal.apply(this, args);
  };
  await assert.rejects(session.detail(), error => ['SOURCE_CHANGED', 'WORKSPACE_CHANGED'].includes(error?.code));
  assert.equal(mutatedSession, true);
});

test('Cordis 只有一个包实例：产品源码与测试自身解析到同一个真实包链接', async () => {
  const entry = aliasUrls.get('@deepseek-ai/cordis');
  assert.equal(entry, pathToFileURL(requirers[1].resolve('@deepseek-ai/cordis')).href,
    '产品源码的 Cordis 必须来自 packages/settings/video-settings 的真实包链接');
  assert.equal(existsSync(fileURLToPath(entry)), true);
  // 产品源码经 ESM import 拿到的 Context，必须就是测试自身 require 到的同一个函数。
  const viaImport = await import(entry);
  assert.equal(viaImport.Context, Context);
  // 其余别名同样优先走真实包链接。
  for (const specifier of Object.keys(aliases)) assert.equal(aliasUrls.has(specifier), true, specifier);
});

test('这个读方法不是模型工具，也没有进入生成的远程描述符', async t => {
  const f = await compose(t);
  assert.deepEqual(f.registered.sort(), ['video_cards', 'video_settings', 'video_settings_render']);
  const source = readFileSync(new URL('../../packages/settings/video-settings/src/index.ts', import.meta.url), 'utf8');
  const declaration = source.indexOf('  authoredCueTimeline(');
  assert.ok(declaration > 0, 'src/index.ts 必须声明该转发');
  const preceding = source.slice(source.lastIndexOf('/**', declaration), declaration);
  assert.equal(preceding.includes('@Remote'), false, 'Host-only 转发不得带 @Remote');
  const remoteNames = [...source.matchAll(/@Remote[^\n]*\n\s*([A-Za-z0-9_]+)\(/g)].map(match => match[1]);
  assert.equal(remoteNames.includes('authoredCueTimeline'), false);
});
