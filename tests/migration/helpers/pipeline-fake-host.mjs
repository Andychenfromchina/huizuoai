// Chat C, C11 tests: the real agent-host plugin (pipelines.mjs, task-record.mjs, task-settings.mjs, index.mjs) on a
// small stand-in for the harness context, with fake Host step tools and services. No model, no provider, no network,
// no App, no member data. Everything a test changes lives in `world`.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

let legacyLayoutHooksInstalled = false;
function installLegacyLayoutHooks() {
  if (legacyLayoutHooksInstalled) return;
  legacyLayoutHooksInstalled = true;
  registerHooks({ resolve(specifier, context, next) {
    // The R71 source tree has core/packages and core/vendor beside app; the
    // candidate source tree flattens those two roots without changing the App layout.
    const mapped = specifier.replace('core/packages/', 'packages/').replace('core/vendor/', 'vendor/');
    return next(mapped, context);
  } });
}

export const SID = 'a1b2c3d4e5f60718';          // session handle (task-record file name)
export const SESSION = 'session-c11';
export const OWNER = Object.freeze({ memberId: 'member-1', platformOrigin: 'https://member.invalid' });
const sha = v => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex');

export async function loadHost(entry) {
  installLegacyLayoutHooks();
  const lib = join(entry, 'app/agent-host/lib');
  const imp = f => import(pathToFileURL(join(lib, f)).href);
  return { pipelines: await imp('pipelines.mjs'), records: await imp('task-record.mjs'), settings: await imp('task-settings.mjs'), index: await imp('index.mjs'),
    views: await imp('tool-views.mjs').catch(() => null) };
}

export function defaultRoles() {
  return [
    { id: 'role-dachen', name: '大陈', description: '大陈是爽朗的门店老板，说话直接。', personalityTags: ['爽朗'], usageNotes: '口播开场', personConfigured: true, voiceConfigured: true,
      arkHumanVoiceConfigured: true, doubaoVoiceConfigured: false, builtinAssets: { avatar: { assetId: 'avatar-1' }, voice: { assetId: 'voice-1' } }, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
    { id: 'role-xiaomei', name: '小美', description: '小美是新来的店员，只写了人设。', personalityTags: ['细心'], usageNotes: '', personConfigured: false, voiceConfigured: false,
      arkHumanVoiceConfigured: false, doubaoVoiceConfigured: false, createdAt: '2026-10-02T00:00:00Z', updatedAt: '2026-10-02T00:00:00Z' },
  ];
}

export function createWorld(overrides = {}) {
  const world = {
    styles: { subtitle: { fontSizePx: 64, fontId: 'font-1' }, subtitleRatios: { '16:9': { fontSizePx: 40 } },
      covers: Object.fromEntries(['douyin', 'wechat_channels', 'kuaishou'].map(platform => [platform,
        { vertical: { title: { fontId: 'font-1' } }, horizontal: { title: { fontId: 'font-1' } } }])),
      editing: { pace: 'natural', pause: 'moderate', targetDuration: { mode: 'smart' }, color: { mode: 'original' }, audio: { originalEnabled: true, originalVolume: 1 } },
      generation: { provider: { configId: 'cfg-1', credentialRef: 'cred-ref-1' }, ratio: '9:16', duration: 5, presentation: {} } },
    fonts: [{ fontId: 'font-1', family: 'Noto Sans CJK SC', available: true }],
    roles: defaultRoles(),
    materialsRoot: '/materials',
    folders: { '/materials/2026-10-18': ['A.MP4', 'A.LRF', 'notes.txt'] },
    task: null,                 // engine current task
    baseline: null,             // engine task baseline {status, revision}
    pages: 2,                   // transcript pages of a selection preparation
    renderFails: 0,             // produce render failures to give
    postprocess: { fail: 0, presentation: { localSubtitles: true, localCover: true }, readPreparation: 'NOT_FOUND' },
    calls: [],
    onPrepare: null,
    readiness: null,            // baishangReadiness.check implementation (READINESS-CONTRACT v1), or null (service absent)
    nextVersion: 1,
    // The legacy in-memory manifest has no video pin. Real-file identity and failure cases
    // are covered by subtitle-publish-gate.test.mjs with the incident render evidence.
    readFile: path => String(path).endsWith('editing/subtitle-coverage-report.v1.json')
      ? JSON.stringify({ schema: 'subtitle-coverage-report.v1', verdict: 'OK', coverageRatio: 1, uncoveredRegions: [], scriptInferred: { count: 0 } }) : '{}',
    ...overrides,
  };
  world.revision = () => sha(world.styles);
  return world;
}

const ok = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }], value });
const err = (code, message = code) => ({ isError: true, content: [{ type: 'text', text: `Error: ${code}: ${message}` }], error: { info: { code } } });

function receipt(world, request, extra = {}) {
  const work = String(request.operationId ?? '').startsWith('generation-postprocess') ? 'work-gen' : 'work-1';
  // A post-process render of a delivered generation (V1) is a new version after it, as the real engine numbers it.
  if (work === 'work-gen' && world.nextVersion < 2) world.nextVersion = 2;
  const version = world.nextVersion++;
  (world.workSnapshots ??= new Map()).set(work+':'+version, structuredClone({ task: request.task ?? world.task,
    styles: world.styles, targets: request.targets ?? [{kind:'cover',platform:'douyin',orientation:'vertical'}] }));
  return { schema_version: 'baishang-video-settings-render.v1', operation_id: request.operationId, version, work_id: work, task_id: request.task?.taskId,
    output_root: '/out/work-1', artifacts: [{ kind: 'video', role: 'final', path: `v${version}.mp4` }, { kind: 'cover', path: `v${version}-cover.png` },
      { kind: 'publish-manifest', note: 'publish-manifest', path: `v${version}-manifest.json` },
      ...(world.subtitleCoverageText ? [{ kind: 'receipt', role: 'subtitle-coverage', path: 'editing/subtitle-coverage-report.v1.json', sha256: sha(world.subtitleCoverageText) }] : [])], checks: [{ name: 'qc', status: 'PASS' }], ...extra };
}

/** Host step tools (what the pipelines call through ctx.tools.execute with parent set). */
export function stepTools(world) {
  const engineSelection = (request, offset) => { const pages = world.engine.pages?.[request.source.path] ?? world.pages;
    if (world.engine.dropNextOffset) return { operationId: request.operationId, attemptId: 'attempt-' + request.operationId.split('-').pop(), task: request.task, transcriptSha256: sha('t:' + request.source.path), offset, segments: [] };
    return { operationId: request.operationId, attemptId: 'attempt-' + request.operationId.split('-').pop(), task: request.task, transcriptSha256: sha('t:' + request.source.path),
      offset, nextOffset: offset + 1 < pages ? offset + 1 : null, segments: [{ start: offset, end: offset + 1, text: request.source.path.split('/').pop() + ' 段' + offset }] }; };
  const selection = (request, offset = 0) => {
    const {selectionGoal, ...originalRequest}=request;
    return { operationId: request.operationId, attemptId: 'attempt-1', task: request.task, request: originalRequest,
      transcriptSha256: 'f'.repeat(64), offset, nextOffset: offset + 1 < world.pages ? offset + 1 : null, segments: [{ start: offset, end: offset + 1, text: '段' + offset }] };
  };
  return {
    video_settings(args) {
      const r = args.request ?? {};
      // Older tests seed an existing vertical-cover task directly. Preserve that
      // fixture's initial task styles; subsequent default changes cannot rewrite it.
      if (r.action === 'read' && world.task && !world.seededTaskSnapshot) world.seededTaskSnapshot = structuredClone({
        task: world.task, styles: world.styles, targets: [{kind:'cover',platform:'douyin',orientation:'vertical'}] });
      if (r.action === 'read') return ok({ ok: true, action: 'read', ownerEpoch: 'epoch-1', styles: structuredClone(world.styles), defaultsRevision: world.revision(), fonts: structuredClone(world.fonts),
        currentTask: world.task, currentWork: null, ...(world.task ? { taskBaseline: structuredClone(world.baseline) } : {}), ...(world.engine ? { features: { perSourceSelection: 1 } } : {}) });
      // C14-3 test double of chat E's per-source engine: each source's own preparation and pages.
      if (r.action === 'readPreparation' && world.engine?.preps?.has(r.operationId)) {
        const prep = world.engine.preps.get(r.operationId);
        if (world.engine.pageFails > 0 && r.selectionOffset > 0) { world.engine.pageFails--; return err('PREPARATION_BUSY', '转写读取暂时不可用'); }
        return ok({ ok: true, action: 'readPreparation', preparation: { operationId: r.operationId, task: r.task, status: 'TRANSCRIBED_NOT_QC' }, selection: engineSelection(prep, r.selectionOffset ?? 0) });
      }
      if (r.action === 'ensureTask') {
        world.task ??= { sessionId: SESSION, taskId: 'local-task-1' };
        world.baseline ??= { status: 'creation', revision: world.revision() };          // the engine freezes createdDefaults here
        return ok({ ok: true, action: 'ensureTask', currentTask: world.task });
      }
      if (r.action === 'readPreparation') {
        if (r.selectionOffset !== undefined || world.selectionOps?.has(r.operationId)) return ok({ ok: true, action: 'readPreparation', preparation: { operationId: r.operationId, task: r.task, status: 'TRANSCRIBED_NOT_QC' }, selection: selection({ ...world.lastSelectionRequest, operationId: r.operationId, task: r.task }, r.selectionOffset ?? 0) });
        const mode = world.postprocess.readPreparation;
        if (mode === 'NOT_FOUND') return err('PREPARATION_NOT_FOUND');
        return ok({ ok: true, action: 'readPreparation', preparation: { operationId: r.operationId, task: r.task, ...mode } });
      }
      if (r.action === 'retryPreparation') {
        if (world.postprocess.fail > 0) { world.postprocess.fail--; return err('RENDER_TIMEOUT'); }
        return ok({ ok: true, action: 'retryPreparation', render: receipt(world, { ...r }) });
      }
      // The engine adopts the member defaults lazily on a task without a frozen baseline (review E1).
      if (r.action === 'openDraft' && world.adoptOnDraft && world.baseline?.status === 'migration-required') world.baseline = { status: 'adoption', revision: 'adopted-' + world.revision().slice(0, 8) };
      if (r.action === 'openDraft') return ok({ ok: true, draft: { draftId: 'draft-' + r.target.kind, version: 1 } });
      if (r.action === 'patchDraft') return ok({ ok: true, draft: { draftId: r.ref.draftId, version: r.ref.version + 1 } });
      return err('INVALID_ACTION');
    },
    video_settings_render(args) {
      const r = args.request;
      if (String(r.operationId).startsWith('generation-postprocess')) {
        if (world.postprocess.hang) return new Promise(() => {});
        if (world.postprocess.fail > 0) { world.postprocess.fail--; return err('RENDER_TIMEOUT', '本地后期超时'); }
        return ok(receipt(world, r));
      }
      if (world.engine && r.selectionSources) {
        world.engine.composed = structuredClone(r); world.lastRender = structuredClone(r);
        if(world.engine.compositeSelection&&!r.selectionPlan){
          (world.engine.preps??=new Map()).set(r.operationId,structuredClone(r));
          return ok({action:'selectionPrepared',selection:{...engineSelection(r,0),request:structuredClone(r)}});
        }
        return ok(receipt(world, r));
      }
      if (world.engine && r.selectionGoal && !r.selectionPlan) {
        if (world.engine.crashOn === r.operationId) { world.engine.crashOn = null; (world.engine.preps ??= new Map()).set(r.operationId, structuredClone(r)); throw new Error('host crashed mid-call'); }
        (world.engine.preps ??= new Map()).set(r.operationId, structuredClone(r)); (world.engine.prepared ??= []).push(r.operationId);
        return ok({ action: 'selectionPrepared', selection: engineSelection(r, 0) });
      }
      if (r.selectionGoal && !r.selectionPlan) {
        (world.selectionOps ??= new Set()).add(r.operationId); world.lastSelectionRequest = r; world.lastSelectionGoal = r.selectionGoal;
        return ok({ action: 'selectionPrepared', selection: selection(r, 0) });
      }
      if (world.adoptOnRender && world.baseline?.status === 'migration-required') world.baseline = { status: 'adoption', revision: 'adopted-' + world.revision().slice(0, 8) };
      if (world.renderFails > 0) { world.renderFails--; return err('RENDER_FAILED'); }
      world.lastRender = structuredClone(r);
      return ok(receipt(world, r));
    },
    video_cards(args) {
      const r=args.request;
      if(r?.action==='detail'&&r.projection==='basic'){
        const snapshot=world.workSnapshots?.get(r.workId+':'+r.version)??world.seededTaskSnapshot;
        return ok({ok:true,work:{workId:r.workId,selectedVersion:r.version,sourceSessionId:snapshot?.task?.sessionId,snapshot:structuredClone(snapshot??null)}});
      }
      // world.cardPostprocess: a build-80 card that carries its own post-process record (T5 Step 0).
      if (args.request?.action === 'detail' && world.cardPostprocess) return ok({ ok: true, work: { workId: args.request.workId, version: args.request.version, postprocess: world.cardPostprocess } });
      return ok({ ok: true, items: [], cards: [] });
    },
    baishang_local_exec(args) {
      // ffprobe through the command branch: world.durations[path] seconds (missing → ffprobe fails).
      if (args.command) {
        const m = /format=duration .* '([^']+)'$/.exec(args.command);
        const seconds = m ? world.durations?.[m[1]] : undefined;
        return ok({ schema_version: 'baishang-local-exec.v1', status: 'COMPLETED', exit_code: seconds ? 0 : 1, stdout: seconds ? String(seconds) + '\n' : '' });
      }
      const path = args.source_hash?.path ?? '';
      const digest = world.postprocess.sourcePath === path ? createHash('sha256').update(readFileSync(path)).digest('hex') : sha(path);
      return ok({ status: 'COMPLETED', exit_code: 0, stdout: digest + '  ' + path });
    },
    // As the harness glob answers: {root, paths}; paths are absolute, or relative to the session workspace (/ws) when
    // the folder is inside it. world.globText = true answers with text lines only (the render, no value).
    glob(args) {
      const files = world.folders[args.path] ?? [];
      const inWs = args.path.startsWith('/ws/'), rel = p => (inWs ? p.slice('/ws/'.length) : p);
      const value = { root: rel(args.path), paths: files.map(f => rel(join(args.path, f))) };
      if(world.globPages){
        const listingSha256=sha(JSON.stringify(value)),offset=args.cursor==='start'?0:Number(args.cursor?.split(':')[1]??0);
        return ok({...value,paths:value.paths.slice(offset,offset+100),listingSha256,total:value.paths.length,
          nextCursor:offset+100<value.paths.length?`${listingSha256}:${offset+100}`:null});
      }
      if (world.globText) return { content: [{ type: 'text', text: value.paths.length ? value.paths.join('\n') : 'No files found' }] };
      return ok(value);
    },
    async ark_generation_prepare(args) {
      world.prepareArgs = args;
      world.prepareBound = globalThis[Symbol.for('huizuo.task-settings.scope.v1')]?.current?.() ?? null;
      if (world.onPrepare) await world.onPrepare(world);
      // A later preparation in the same session is the next version of the same work (a new durable job each time).
      const n = world.prepares = (world.prepares ?? 0) + 1;
      (world.prepareLog ??= []).push(structuredClone(args));
      world.lastJobId = n === 1 ? 'job-1' : 'job-' + n;
      return ok({ status: 'PREPARED_OFFLINE', durable_job_id: world.lastJobId, durable_revision: 1, task_id: 'generation-1', version: 'V' + n,
        preparation_path: n === 1 ? 'ark/prep.json' : `ark/prep-${n}.json`, job_path: n === 1 ? 'ark/job.json' : `ark/job-${n}.json`, quote_card: null });
    },
    ark_generation_execute(args) {
      if (world.executeFails?.length) { const code = world.executeFails.shift(); (world.refusedJobs ??= []).push(args.jobPath); return err(code, '执行未接受'); }
      world.executed = (world.executed ?? 0) + 1; (world.executedJobs ??= []).push(args.jobPath); return ok({ ok: true }); },
    ark_generation_complete() { return ok(world.completeReceipt ?? { phase: 'DELIVERED', durableJobId: world.lastJobId ?? 'job-1', revision: 3, video: { path: '/ws/ark/out/source.mp4' }, qc: { duration_seconds: 5 } }); },
    ark_generation_status() { return ok(world.status ?? { durableJobId: world.lastJobId ?? 'job-1', revision: 3, phase: 'DELIVERED', providerBill: 'UNKNOWN', memberCharge: 'UNKNOWN' }); },
    ark_generation_character_status() {
      return ok({ schema_version: 'baishang-character-directory.v1', catalog_revision: 'c'.repeat(64), characters: world.roles.map(r => ({ character_id: r.id, character_name: r.name,
        person_configured: !!r.personConfigured, ark_human_voice_configured: !!r.arkHumanVoiceConfigured, assets_ready: !!r.personConfigured, video_ready: null, credential_configured: null,
        readiness: { state: 'unknown', code: 'GENERATION_READINESS_NOT_CHECKED' }, persona: r.description })) });
    },
    platform_publish_direct() { world.published = (world.published ?? 0) + 1; return ok({ status: 'NEEDS_CONFIRMATION' }); },
  };
}

export function createHost(mod, world, { userData = mkdtempSync(join(tmpdir(), 'c11-')), text = '帮我剪辑一下这个视频', withServices = true, extraServices = {}, workspace = '/ws' } = {}) {
  const registered = new Map(), guards = [], services = new Map(), tools = stepTools(world);
  const events = [{ type: 'turn/start', seq: 1, time: 1_000, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 1_000, data: { id: 'human-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } }];
  const session = { id: SESSION, header: { id: SESSION, cwd: workspace, accountOwner: { ...OWNER } }, snapshotEvents: () => events, isOwnSeq: () => true };
  const agent = { id: 'employee', session };
  let seq = 0;
  const execute = async input => {
    const batch = input.calls !== undefined;
    const calls = batch ? input.calls : [{ id: input.callId, name: input.name, arguments: JSON.stringify(input.arguments) }];
    const results = [];
    for (const block of calls) {
      const current = { ...input, name: block.name, callId: block.id,
        arguments: typeof block.arguments === 'string' ? JSON.parse(block.arguments) : block.arguments };
      world.calls.push({ name: current.name, args: structuredClone(current.arguments), host: current.parent !== undefined, bound: globalThis[Symbol.for('huizuo.task-settings.scope.v1')]?.current?.()?.sha256 ?? null });
      let result;
      for (const g of guards) { const reason = g({ ...current, agent }); if (reason) { result = err('GUARD', reason); break; } }
      if (result === undefined && registered.has(current.name) && current.parent === undefined) result = ok(await registered.get(current.name).execute(current.arguments, { ...current, agent }));
      if (result === undefined) {
        const tool = tools[current.name];
        result = tool ? await tool(current.arguments ?? {}) : err('TOOL_NOT_FOUND', current.name);
      }
      results.push({ callId: block.id, result });
    }
    return batch ? { results, additionalContexts: [], concluded: false } : results[0].result;
  };
  const ctx = {
    tools: { register(def) { registered.set(def.name, def); return () => {}; }, guard(fn) { guards.push(fn); return () => {}; }, get: n => registered.get(n), execute },
    // The real preset registry refuses a root service published from inside the employee preset (C12-1): record any.
    get: n => services.get(n), provide(n, v) { (world.provided ??= []).push(n); services.set(n, v); },
    sessions: { get: id => (id === SESSION ? session : undefined) },
    on(ev, fn) { ((world.handlers ??= {})[ev] ??= []).push(fn); return () => {}; }, systemPrompt: { context() { return () => {}; } },
  };
  world.ctx = ctx;
  if (withServices) {
    services.set('videoSettingsBindings', {
      captureGenerationOwner: () => ({ accountOwner: { ...OWNER }, ownerEpoch: 'epoch-1', assertCurrent() { if (world.memberChanged) throw Object.assign(new Error('changed'), { code: 'MEMBER_CHANGED' }); } }),
      assertContentReadPath() {},
      async prepareGenerationPostprocess(durableJobId) {
        world.postprocessPrepared = (world.postprocessPrepared ?? 0) + 1;
        if (world.postprocess.prepareThrows) throw Object.assign(new Error('本地后期入口暂不可用'), { code: world.postprocess.prepareThrows });
        const p = world.postprocess.presentation, targets = [...(p.localSubtitles ? [{ kind: 'subtitle', ratio: '9:16' }] : []), ...(p.localCover ? [{ kind: 'cover', platform: 'douyin', orientation: 'vertical' }] : [])];
        return { status: targets.length ? 'PENDING' : 'NOT_REQUESTED', presentation: p, subtitle: p.localSubtitles ? 'REQUESTED' : 'DISABLED', sourceVideo: world.postprocess.sourcePath ?? '/ws/ark/out/source.mp4', workId: 'work-gen', sourceVersion: 1,
          ...(targets.length ? { request: { action: 'render', ownerEpoch: 'epoch-1', task: { sessionId: SESSION, taskId: 'generation-1' }, operationId: 'generation-postprocess-' + sha(durableJobId).slice(0, 16), targets,
            source: { path: world.postprocess.sourcePath ?? '/ws/ark/out/source.mp4', sha256: world.postprocess.sourceSha256 ?? 'e'.repeat(64) }, content: { title: '新作品' } } } : {}) };
      },
    });
    services.set('characterSettings', { async readDirectory(owner) { owner.assertCurrent(); if (world.dirFails > 0) { world.dirFails--; throw Object.assign(new Error('x'), { code: 'STORAGE_INVALID' }); } return { revision: sha(world.roles), config: { schemaVersion: 1, characters: structuredClone(world.roles) } }; } });
    services.set('baishangLocalMaterials', { get: ns => (ns === 'baishang-local-materials' && world.materialsRoot ? { root: world.materialsRoot } : undefined) });
    if (world.readiness) services.set('baishangReadiness', { check: world.readiness });
    // Chat D's videoWorks (D-8 / D-10): the pre-submit plan check and the card plan for a task (test double).
    if (world.works) {
      const w = world.works; Object.assign(w, { registered: [], unregistered: 0, checks: [], snapshots: [] });
      services.set('videoWorks', {
        registerPreSubmitPlanCheck(name) { w.registered.push(name); return () => { w.unregistered++; }; },
        async assertPreparationPlanCurrent(target, caller, signal) { w.checks.push({ target: structuredClone(target), caller: structuredClone(caller) });
          const stale = typeof w.stale === 'function' ? w.stale(target) : w.stale;
          if (w.checkThrows) throw Object.assign(new Error('check'), { code: w.checkThrows });
          if (stale) throw Object.assign(new Error('WORK_PLAN_CHANGED'), { code: 'WORK_PLAN_CHANGED', status: 409, workId: 'work-gen', version: 1 });
          return { workId: 'work-gen', version: 1, matched: true, current: true, cardRevision: 1 }; },
        async workPlanSnapshot(workId, caller) { w.snapshots.push({ workId, caller: structuredClone(caller) }); return w.ref === undefined ? null : structuredClone(w.ref); },
      });
    }
  }
  for (const [name, value] of Object.entries(extraServices)) services.set(name, value);
  const records = mod.records.createTaskRecords({ userDataRoot: userData });
  const config = { workspace, writeFile: async (path, text) => { (world.written ??= []).push({ path, text }); },
    readFile: path => world.subtitleCoverageText && String(path).endsWith('editing/subtitle-coverage-report.v1.json') ? world.subtitleCoverageText : (world.readFile ?? (() => '{}'))(path),
    ...(world.preset ? { preset: world.preset } : { preset: { resultLimit: 2000, loopLimit: 3, stepBudget: 60, effortRouting: { plan: 'max', relay: 'low' },
    // R69 UR-13: the post-process retry knobs, with short backoff (200 ms) and no card wait, so the fake Host's runs stay fast.
    postprocessRetry: { maxAttempts: 3, backoffMs: [200, 200], readyWaitMs: 0 } } }) };
  mod.pipelines.registerPipelines({ ctx, records, sidOf: () => SID, config });
  const call = async (name, args = {}, {signal} = {}) => {
    const def = registered.get(name);
    world.calls.push({ name, args: structuredClone(args), host: false });
    return def.execute(args, { callId: 'call-' + (++seq), agent, token: { call: seq }, ...(signal?{signal}:{}) });
  };
  const human = t => { const n = events.length + 1; events.push({ type: 'turn/start', seq: n, time: 2_000 + n, data: { turn: n } }, { type: 'user/message', seq: n + 1, time: 2_000 + n, data: { id: 'human-' + n, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: t }] } }); };
  const recordFile = join(userData, 'agent-host/task-records', SID + '.json');
  // Build 83+ (T5 r118, the owner's 台词纠错/分句): a subtitled edit first prepares a selection; the model reads every
  // page and sends one selectionPlan. produce() follows that flow to the end, so a test works on 82 and on 84 alike.
  const produce = async args => {
    let r = await call('produce_video', args);
    for (let i = 0; i < 50 && r?.action === 'selectionPrepared'; i++) {
      const s = r.selection;
      r = await call('produce_video', s.nextOffset !== null && s.nextOffset !== undefined ? { selectionPage: { operationId: s.operationId, offset: s.nextOffset } }
        : { selectionPlan: { attemptId: s.attemptId, transcriptSha256: s.transcriptSha256, ranges: [{ startSeconds: 0, endSeconds: 1 }], reason: '保留开场', operationId: s.operationId } });
    }
    return r;
  };
  return { ctx, agent, call, produce, records, userData, recordFile, readRecord: () => JSON.parse(readFileSync(recordFile, 'utf8')), writeRecord: v => writeFileSync(recordFile, JSON.stringify(v)), services, human,
    hostCalls: name => world.calls.filter(c => c.host && (!name || c.name === name)) };
}
