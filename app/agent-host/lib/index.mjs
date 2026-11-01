// baishang-agent-host — chat C's Host-boundary plugin for the new-media employee.
//
// Mounted inside the preset (scoped to the employee agent). It changes no other owner's package.
//   AG-02  tools/post-execute: rewrite failed results into the one error shape (tool-errors.mjs).
//   AG-03  tools/post-execute: fold every business result into the Host task record (task-record.mjs);
//          shorten results over 2,000 characters, full receipt to a file (result-shaper.mjs);
//          a per-turn "current task" runtime context; Host values in identity-field error hints.
//   AG-05  tools/execute + tools/result + agent/turn-stopping: local, content-free telemetry (telemetry.mjs).
//   AG-08  tools/pre-execute: block a 4th identical failure and calls past the 60-step budget, with one
//          relayed Chinese message per stop (loop-guard.mjs); stops go to telemetry.
//   AG-01  intent-level Host pipelines produce_video / seedance_generate / publish / task_status (pipelines.mjs).
//   AG-07  the employee's catalog is cut to `catalog` (explicit employee entries; fixed child allowlists) at system-prompt/assemble; the step tools stay
//          registered for the pipelines and are refused when the model calls them directly (Host-only guard).
//   AG-09  agent/request: reasoning effort per model step (max after a human message or a failed tool, fixed by D4;
//          low after tool results).
//   C11-4  system-prompt/assemble: the model receives compact tool views (tool-views.mjs); full schemas stay registered.
// Telemetry and result shaping are advisory. Trusted task admission and cancellation fail closed.
import { mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { scopeTarget } from '../../../core/packages/core/scope/lib/index.js';
import { execFileSync } from 'node:child_process';
import { assembledModelSelection } from '../../../core/packages/core/agent/lib/index.js';
import { normalizeToolResult, localExecutionFailure, ERROR_SHAPE_VERSION } from './tool-errors.mjs';
import { createTelemetry, sessionHandle } from './telemetry.mjs';
import { shapeResultText, RESULT_LIMIT } from './result-shaper.mjs';
import { createTaskRecords, applyResult, renderSummary, taskProgressFacts, markTaskStopped, captureTaskRun, taskRunOrigin } from './task-record.mjs';
import { createLoopGuard } from './loop-guard.mjs';
import { taskExecutionFor, sha256 as settingsHash } from './task-settings.mjs';
import { createArkSessionAuthority, readArkTaskSource } from '../../input/packages/dsh-ark-generation/lib/tools.js';
import { registerPipelines, PIPELINE_TOOLS } from './pipelines.mjs';
import { modelToolView } from './tool-views.mjs';
import { authorize as authorizeMediaScope } from '../../input/packages/dsh-reference-media-analysis/lib/scope.js';
import { registerArtifacts } from './artifacts.mjs';
import { createSameTaskJournal } from './same-task.mjs';
import { registerDiagnosticsExport } from './diagnostics-export.mjs';

/** Employee intent tools and the six fixed roles; low-level business writes stay Host-only. */
export const EMPLOYEE_CATALOG = Object.freeze(['produce_video', 'seedance_generate', 'publish', 'task_status', 'video_settings',
  'local_materials_memory', 'glob', 'read', 'read_image', 'ask_user_question', 'skill', 'research_agent', 'employee_artifact', 'media_evidence', 'architecture_audit',
  'fact_check_agent', 'platform_copy_agent', 'reference_analysis_agent', 'prompt_director_agent', 'av_qc_agent',
  'browser_list_tabs', 'browser_follow_tab', 'browser_snapshot', 'browser_get_text', 'browser_wait',
  'browser_click', 'browser_type', 'browser_press', 'browser_scroll', 'browser_navigate', 'browser_open_tab',
  'browser_close_tab', 'browser_back', 'browser_forward', 'browser_reload']);
const CHILD_TOOLS = new Set(['web_search', 'baishang_reference_media_wrapper', 'baishang_prompt_director_wrapper', 'baishang_av_qc_wrapper']);
const isChild = agent => agent?.session?.header?.origin === 'subagent'
  && agent.session.header.delegationDepth === 1 && typeof agent.session.header.parentSession === 'string'
  && agent.session.header.parentSession !== agent.session.header.id;
const isMain = agent => !!agent?.session?.header && agent.session.header.origin === undefined
  && agent?.session?.header?.parentSession === undefined
  && (agent?.session?.header?.delegationDepth === undefined || agent.session.header.delegationDepth === 0);
// J: a session-controller fork copies parentSession without a delegation origin (depth absent live, 0 persisted).
// Only the live registry proves a top-level root (a delegated child never is), and only a direct human message in the
// fork's own log proves a user continued it; copied ancestor history opens nothing. Such a fork regains the ordinary
// catalog; paid generation stays main-only, and one-time execution and task control still check the main session.
const FORK_EXCLUDED = new Set(['seedance_generate']), DIRECT_HUMAN_KEYS = ['kind', 'rpcId', 'clientTimeZone'];
const isUserFork = (agents, agent) => {
  const session = agent?.session, header = session?.header;
  if (!header || header.origin !== undefined || (header.delegationDepth !== undefined && header.delegationDepth !== 0)
    || typeof header.parentSession !== 'string' || !header.parentSession || header.parentSession === header.id
    || agent.id !== header.id || session.id !== header.id || typeof session.isOwnSeq !== 'function') return false;
  try {
    if (agents?.get?.(agent.id) !== agent || !agents.roots().includes(agent)) return false;
    const events = Array.isArray(session.events) ? session.events : session.snapshotEvents?.();
    return Array.isArray(events) && events.some(e => e?.type === 'user/message' && e.data?.role === 'user' && session.isOwnSeq(e.seq)
      && e.data.source?.kind === 'user' && Object.keys(e.data.source).every(key => DIRECT_HUMAN_KEYS.includes(key)));
  } catch { return false; }
};
/** Step tools the pipelines own: the model must not call them directly once the pipelines are on. */
export const HOST_ONLY_TOOLS = Object.freeze(['video_settings_render', 'video_cards', 'delivery_result', 'baishang_local_exec', 'ark_generation_status',
  'ark_generation_prepare', 'ark_generation_character_status',
  'ark_generation_execute', 'ark_generation_complete', 'platform_publish_direct', 'platform_publish_resume_compose',
  'platform_publish_status_read', 'platform_publish_reconcile_deleted_draft', 'baishang_media_prepare', 'baishang_media_export',
  'baishang_reference_media_wrapper', 'baishang_prompt_director_wrapper', 'baishang_av_qc_wrapper']);
const HOST_ONLY_REASON = name => `EMPLOYEE_TOOL_HOST_ONLY: ${name} 由 Host 流程调用，请改用 ${/^platform_publish/.test(name) ? 'publish / task_status' : /^ark_/.test(name) ? 'seedance_generate' : 'produce_video / task_status'}。`;

export const name = 'baishang-agent-host';
export const inject = ['tools', 'systemPrompt', 'sessions', 'sessionQuery'];

const GUARD_PREFIX = /^Error:\s*(EMPLOYEE_[A-Z_]+|MAINTENANCE_[A-Z_]+)/;
const textOf = content => (Array.isArray(content) ? content : []).filter(b => b?.type === 'text').map(b => b.text).join('');
const parse = t => { try { return JSON.parse(t); } catch { return undefined; } };
const IDENTITY_FIELDS = /(^|\.)(task|taskId|sessionId|ownerEpoch|manifestPath|intentId|jobPath|approvalPath|preparationPath|workId|version)$/;

export function apply(ctx, config = {}) {
  if(config.plannerProbe!==undefined)installPlannerProbe(ctx,{...config.plannerProbe,workspace:config.workspace});
  const errorsOn = config.errorFormat !== 'off';
  const shapeOn = config.resultLimit !== 'off';
  const limit = Number.isFinite(config.resultLimit) ? config.resultLimit : RESULT_LIMIT;
  let telemetry = null;
  try { if (config.userData) telemetry = createTelemetry({ userDataRoot: config.userData, enabled: config.telemetry?.enabled, retentionDays: config.telemetry?.retentionDays }); } catch { telemetry = null; }
  const records = createTaskRecords({ userDataRoot: config.userData, onReportsCommitted(sessionId, ownerKey, event) {
    const session = ctx.sessions.get(sessionId);
    if (session?.id !== sessionId || settingsHash(session.header?.accountOwner) !== ownerKey) return;
    ctx.emit(scopeTarget(session, session), 'runReport/updated', event);
  } });
  // Same-task rule (owner, 28 Oct): one content-free journal of repaired or redirected tasks; the diagnostics export reads it.
  const sameTaskJournal = createSameTaskJournal({ userDataRoot: config.userData });
  try { Object.defineProperty(records, 'sameTaskJournal', { value: sameTaskJournal }); } catch { /* the rule still applies; only its journal is skipped */ }
  if (config.diagnostics !== 'off') registerDiagnosticsExport(ctx, { userData: config.userData, records, journal: sameTaskJournal, sessionHandle });
  const guard = createLoopGuard({ limit: config.loopLimit, budget: config.stepBudget,
    onStop: s => { try { telemetry?.append({ kind: s.kind, session: currentSid, outcome: s.kind === 'loop_stop' ? 'blocked' : 'budget_stop', guardStop: { family: s.family, code: s.code, count: s.count } }); } catch { /* fail open */ } } });
  let currentSid = null;
  const started = new WeakMap();
  const humanTurns = new Map(); const lastStep = new Map(); const lastToolFailed = new Map();
  const perSession = new Map();
  const seq = new Map();
  const sidOf = exec => sessionHandle(exec?.agent?.session?.id ?? exec?.session?.id) ?? 'unknown';
  const counters = sid => { let c = perSession.get(sid); if (!c) { c = { toolCalls: 0, errors: 0, guardStops: 0, questions: 0 }; perSession.set(sid, c); if (perSession.size > 64) perSession.delete(perSession.keys().next().value); telemetry?.append({ kind: 'session_start', session: sid }); } return c; };
  const writeFile = config.writeFile ?? ((path, text, options = {}) => { mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 }); writeFileSync(path, text, { mode: 0o600, ...options }); });
  const receiptWriter = (sid, tool) => text => {
    if (!config.workspace) return null;
    const n = (seq.get(sid) ?? 0) + 1; seq.set(sid, n);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
    const path = `${config.workspace}/receipts/${sid}/${stamp}-${String(n).padStart(4, '0')}-${tool}.json`;
    writeFile(path, text); return path;
  };


  const sessionAuthority = createArkSessionAuthority(ctx, config.workspace);
  const signalTasks = new WeakMap();
  const trustedTask = exec => {
    const sid = sidOf(exec), rec = records.get(sid);
    const candidates = Object.values(rec.pipelines ?? {}).filter(p => rec.settingsSnapshots?.[p.id]?.execution);
    if (!candidates.length) { guard.clearTask(sid); return null; }
    const owner = sessionAuthority.captureMember(exec), human = readArkTaskSource(exec, sessionAuthority);
    const ownerKey = settingsHash(owner.accountOwner);
    const selected = [];
    for (const p of candidates) {
      const snapshot = rec.settingsSnapshots[p.id], source = snapshot.execution.humanSource;
      if (source?.sessionId !== human.sessionId || source?.humanMessageId !== human.humanMessageId || source?.contentSha256 !== human.contentSha256) continue;
      if (snapshot.task?.sessionId !== exec.agent?.session?.id || snapshot.task?.pipelineId !== p.id || !p.data?.settingsSnapshot?.sha256)
        throw Object.assign(new Error('TASK_EXECUTION_UNTRUSTED'), {code:'TASK_EXECUTION_UNTRUSTED'});
      const execution = taskExecutionFor(snapshot, {expectedSha256:p.data.settingsSnapshot.sha256,ownerKey});
      if (execution) selected.push({p,execution});
    }
    if (!selected.length) { guard.clearTask(sid); return null; }
    const key = selected[0].execution.key, ids = selected.map(x=>x.p.id);
    if (selected.some(x=>x.execution.key!==key)) throw Object.assign(new Error('TASK_EXECUTION_UNTRUSTED'),{code:'TASK_EXECUTION_UNTRUSTED'});
    owner.assertCurrent();
    let capturedRun=false;
    for (const {p,execution} of selected) {
      const changed=captureTaskRun(rec,{snapshot:rec.settingsSnapshots[p.id],execution,
        expectedSha256:p.data.settingsSnapshot.sha256,ownerKey,human,origin:taskRunOrigin(exec,human)});
      capturedRun=changed||capturedRun;
    }
    if(capturedRun && records.save(sid,rec)===false)
      throw Object.assign(new Error('TASK_RECORD_UNAVAILABLE'),{code:'TASK_RECORD_UNAVAILABLE'});
    const binding = {sid,key,ids,rec,originMessageId:human.humanMessageId};
    // The session journal also retains native user cancellation across Host
    // reloads or a failed task-record save. A different human task has a new source.
    const session = exec.agent.session;
    const events = Array.isArray(session.events) ? session.events : session.snapshotEvents?.();
    const sourceEvent = Array.isArray(events) ? events.find(e=>e.type==='user/message' && e.data?.id===human.humanMessageId) : null;
    const nativeStop = sourceEvent && events.find(e=>e.seq>sourceEvent.seq && e.type==='turn/end' &&
      e.data?.reason?.kind==='aborted' && e.data.reason.reason?.kind==='user' && Number.isSafeInteger(e.time) && e.time>=0);
    if(nativeStop && selected.some(x=>!x.p.data.stop?.requestedAt)){
      markTaskStopped(rec,ids,new Date(nativeStop.time).toISOString());
      records.save(sid,rec);
    }
    guard.observeTask(sid,{key,progress:taskProgressFacts(rec,ids),stopped:selected.some(x=>!!x.p.data.stop?.requestedAt)});
    const signal = exec.signal;
    if (signal && !signal.aborted) {
      if (!signalTasks.has(signal)) {
        signalTasks.set(signal,binding);
        signal.addEventListener('abort',()=>{
          if (signal.reason?.kind !== 'user') return;
          const current = signalTasks.get(signal); if (!current) return;
          // The native controller aborts synchronously. Persist a local barrier,
          // retaining all remote request IDs, statuses, claims and old failures.
          guard.observeTask(current.sid,{key:current.key,stopped:true});
          markTaskStopped(current.rec,current.ids);
          records.save(current.sid,current.rec);
        },{once:true});
      } else signalTasks.set(signal,binding);
    }
    owner.assertCurrent();
    return binding;
  };
  const guardFailure = error => ({code:/^[A-Z][A-Z0-9_]+$/.test(error?.code??'')?error.code:'TASK_EXECUTION_UNTRUSTED',
    reason:'任务身份或快照无法核对，已停止本次派发；保留原任务与结果。'});
  const originalRead = exec => ['ark_generation_status','platform_publish_status_read'].includes(exec.name) ||
    exec.name==='video_settings' && ['read','readPreparation'].includes(exec.arguments?.request?.action) ||
    exec.name==='video_cards' && ['list','detail','files'].includes(exec.arguments?.request?.action);

  // AG-03: the current task, as runtime context (re-sent only when it changes, and after a compaction).
  try {
    ctx.systemPrompt?.context?.({ name: 'huizuo:current-task', order: 105, text: c => { try { const sid = sessionHandle(c?.agent?.session?.id); return sid ? renderSummary(records.get(sid)) : ''; } catch { return ''; } } });
  } catch { /* fail open */ }

  // AG-08: step budget, counted per model step; a direct human message starts a new count.
  ctx.on('agent/pre-step', async (args, next) => {
    try {
      const sid = sessionHandle(args?.agent?.session?.id ?? args?.messages?.[0]?.sessionId); currentSid = sid ?? currentSid;
      if (sid) {
        lastStep.set(sid, args?.step ?? null);
        const binding = trustedTask(args);
        if (args?.step === 1 && (args.messages ?? []).some(m => m?.role === 'user' && !/runtime-context|tool/.test(String(m?.source?.kind ?? '')))) {
          const direct = binding ? readArkTaskSource(args, sessionAuthority, {resolveContinuation:false}) : null;
          guard.humanMessage(sid, direct && !direct.planContext && !direct.uiAction
            ? {key:binding.key,messageId:direct.humanMessageId,originMessageId:binding.originMessageId} : {});
          humanTurns.set(sid, (humanTurns.get(sid) ?? 0) + 1);
        }
        guard.step(sid);
        const stop = guard.stepDecision(sid);
        if (stop) return {kind:'reject',reason:stop.reason};
      }
    } catch (error) { return {kind:'reject',reason:guardFailure(error).reason}; }
    return next();
  });

  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (exec.signal?.aborted) return {kind:'deny',reason:'任务已停止，未派发后续步骤。',info:{code:'TASK_STOPPED'}};
      const binding = trustedTask(exec), sid = sidOf(exec); currentSid = sid;
      if (binding && exec.name==='ask_user_question') {
        const stop=guard.check(sid,exec.name,exec.arguments);
        return {kind:'deny',reason:stop.reason,info:{code:stop.code}};
      }
      // Nested pipeline calls retain their own repeat/claim checks. The native
      // stop and trusted task wall/step barrier apply before every dispatch.
      const stop = exec?.parent !== undefined
        ? binding && !originalRead(exec) ? guard.stepDecision(sid) : null
        : guard.check(sid,exec.name,exec.arguments);
      if (stop) return {kind:'deny',reason:stop.reason,info:{code:stop.code}};
    } catch (error) { const stop=guardFailure(error);return {kind:'deny',reason:stop.reason,info:{code:stop.code}}; }
    return next();
  });

  ctx.on('tools/execute', async (exec, next) => {
    started.set(exec, Date.now());
    const binding = trustedTask(exec);
    // Preparation reads verify the original media and can be long-running.
    // Exclude their occupied time without crediting the same result as progress.
    const preparationRead = exec.name === 'video_settings' && exec.arguments?.request?.action === 'readPreparation';
    const finish = binding && (!originalRead(exec) || preparationRead) && !['task_status','produce_video','seedance_generate','publish'].includes(exec.name)
      ? guard.beginTool(binding.sid, { resetIdle: !preparationRead && exec.name !== 'ark_generation_complete' }) : null;
    try { return await next(); } finally { finish?.(); }
  });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    try {
      if (decision?.kind === 'block') return decision;
      const sid = sidOf(exec); currentSid = sid;
      const content = decision?.content ?? result.content;
      let text = textOf(content);
      const value = result.isError ? undefined : (result.value ?? parse(text));
      let changed = false;
      // AG-03 record: from the full result, before anything is shortened.
      try { const rec = records.get(sid); applyResult(rec, { tool: exec.name, args: exec.arguments, value, isError: !!result.isError }); records.save(sid, rec); } catch { /* advisory */ }
      // Observe completed Host progress now, rather than crediting an old result
      // when the next poll happens minutes later.
      trustedTask(exec);
      // AG-02 error shape.
      if (errorsOn) {
        const parameters = ctx.tools.get?.(exec.name, exec.agent)?.parameters;
        const out = normalizeToolResult({ tool: exec.name, args: exec.arguments, parameters, result: { isError: !!result.isError, text, error: result.error, value: result.isError ? undefined : result.value } });
        if (out.text !== text) { text = withIdentityHint(out.text, records.get(sid), exec); changed = true; }
      }
      // AG-03 short results.
      if (shapeOn && exec?.parent === undefined) { const s = shapeResultText({ tool: exec.name, text, writeReceipt: receiptWriter(sid, exec.name), limit }); if (s.shortened) { text = s.text; changed = true; } }
      return changed ? { ...decision, kind: 'accept', content: [{ type: 'text', text }, ...content.filter(block => block?.type !== 'text')] } : decision;
    } catch { return decision; }
  });

  ctx.on('tools/result', (exec, result) => {
    try {
      const sid = sidOf(exec);
      const text = textOf(result.content);
      let code = result.error?.info?.code ?? null;
      let failed = !!result.isError;
      const v = parse(text);
      const localFailure = localExecutionFailure(exec.name, result.value ?? v);
      if (!failed && localFailure) { failed = true; code = localFailure.code; }
      if (!failed && v && typeof v === 'object' && v.ok === false) { failed = true; code = v.error?.code ?? code; }
      if (!code && failed) code = v?.error?.code ?? text.match(/^Error:\s*([A-Z][A-Z0-9_]{3,})/)?.[1] ?? 'UNSPECIFIED';
      if (exec?.parent === undefined) lastToolFailed.set(sid, failed);
      if (exec?.parent === undefined && !/^(LOOP_STOPPED|TASK_STEP_BUDGET_EXHAUSTED)/.test(text.replace(/^Error:\s*/, ''))) guard.record(sid, exec.name, exec.arguments, failed ? code : null);
      if (!telemetry) return;
      const c = counters(sid);
      c.toolCalls++; if (failed) c.errors++;
      if (exec.name === 'ask_user_question') c.questions++;
      const t0 = started.get(exec);
      telemetry.append({ kind: 'tool_call', session: sid, turn: c.toolCalls, tool: exec.name, ok: !failed, errorCode: code === 'UNSPECIFIED' ? null : code, latencyMs: t0 ? Date.now() - t0 : null });
      const g = text.match(GUARD_PREFIX);
      if (g) { c.guardStops++; telemetry.append({ kind: 'guard_stop', session: sid, tool: exec.name, guardStop: { family: 'guard', code: g[1], count: c.guardStops } }); }
      if (exec.name === 'delivery_result' && !failed) telemetry.append({ kind: 'task_outcome', session: sid, outcome: outcomeOf(v) });
    } catch { /* fail open */ }
  });

  ctx.on('agent/turn-stopping', ({ agent, turn } = {}) => {
    if (!telemetry) return;
    try { const sid = sessionHandle(agent?.session?.id); telemetry.append({ kind: 'turn_end', session: sid, turn, counters: { ...counters(sid) } }); } catch { /* fail open */ }
  });

  // AG-01 pipelines.
  if (typeof ctx.tools?.register === 'function') registerArtifacts(ctx, {workspace:config.workspace, catalog:Array.isArray(config.catalog)?config.catalog:EMPLOYEE_CATALOG});
  let pipelinesOn = config.pipelines !== 'off' && typeof ctx.tools?.register === 'function' && typeof ctx.tools?.execute === 'function';
  if (pipelinesOn) {
    try { registerPipelines({ ctx, records, sidOf, config: { workspace: config.workspace, writeFile, preset: { resultLimit: limit, loopLimit: config.loopLimit, stepBudget: config.stepBudget, effortRouting: config.effortRouting, ...(config.postprocessRetry ? { postprocessRetry: config.postprocessRetry } : {}) }, ...(config.readFile ? { readFile: config.readFile } : {}), ...(config.clock ? { clock: config.clock } : {}), ...(config.publishModeLibPath ? { publishModeLibPath: config.publishModeLibPath } : {}) }, turnOf: sid => humanTurns.get(sid) ?? 0 }); }
    catch { pipelinesOn = false; /* without pipelines the step tools stay available */ }
  }
  // AG-07 catalog cut: only when the pipelines exist (otherwise the employee would lose its tools).
  const catalog = pipelinesOn && config.catalog !== 'off' ? new Set(Array.isArray(config.catalog) ? config.catalog : EMPLOYEE_CATALOG) : null;
  if (catalog) {
    try {
      ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const assembled = await next();
        // C11-4: the model gets the compact view; the registered full schema still validates every call.
        const visible = isChild(context?.agent) ? CHILD_TOOLS : isMain(context?.agent) ? catalog
          : isUserFork(ctx.get?.('agents') ?? ctx.agents, context?.agent) ? new Set([...catalog].filter(name => !FORK_EXCLUDED.has(name))) : new Set();
        const execution = isMain(context?.agent) ? trustedTask(context) : null;
        return { ...assembled, tools: (assembled.tools ?? []).filter(t => visible.has(t?.name) && (!execution || t?.name !== 'ask_user_question')).map(t => (config.toolViews === 'off' ? t : modelToolView(t))) };
      }, { prepend: true });
    } catch { /* fail open */ }
    const hostOnly = new Set(Array.isArray(config.hostOnly) ? config.hostOnly : HOST_ONLY_TOOLS);
    ctx.tools.guard?.(exec => {
      if (!hostOnly.has(exec?.name) || exec?.parent !== undefined) return;
      // A child may use only its original single-wrapper scope. Reuse the consumer's
      // effective-registry and lineage checks; model arguments cannot assert a role.
      if (isChild(exec.agent) && CHILD_TOOLS.has(exec.name)) {
        try {
          authorizeMediaScope(exec, config.workspace, exec.name, { definition: ctx.tools.get(exec.name, exec.agent) });
          return;
        } catch { /* refuse below */ }
      }
      return HOST_ONLY_REASON(exec.name);
    });
  }
  // AG-09: keep an explicit same-route choice captured by native prompt assembly;
  // otherwise retain D4 routing. Model defaults and request headers are not user intent.
  const effort = config.effortRouting && typeof config.effortRouting === 'object' ? config.effortRouting : null;
  if (effort) {
    try {
      ctx.on('agent/request', async (payload, next) => {
        const selected = payload?.agent?.ctx ? assembledModelSelection(payload.agent.ctx) : undefined;
        const resolved = await next();
        try {
          const sid = sessionHandle(payload?.agent?.session?.id);
          const manual = selected?.reasoningEffortSource === 'user' && selected.provider === resolved.provider
            && selected.model === resolved.model && typeof selected.reasoningEffort === 'string' && selected.reasoningEffort.length > 0;
          return { ...resolved, reasoningEffort: manual ? selected.reasoningEffort
            : pickEffort(effort, { step: payload?.step ?? lastStep.get(sid), lastFailed: lastToolFailed.get(sid) }) };
        } catch { return resolved; }
      }, { prepend: true });
    } catch { /* fail open */ }
  }

  return { errorFormat: errorsOn ? ERROR_SHAPE_VERSION : 'off', pipelines: pipelinesOn ? PIPELINE_TOOLS : 'off', catalog: catalog ? [...catalog] : 'off', effortRouting: effort ? effort : 'off', resultLimit: shapeOn ? limit : 'off', telemetry: telemetry?.enabled ? 'on' : 'off' };
}

/**
 * AG-09: effort for one model step. `step` 1 is the first model call after a human message (plan, write, decide);
 * later steps follow tool results (relay, route). A failed tool result gets the planning effort again, because the
 * next step has to decide what to do. Values are the provider's own: off | low | high | max (never 'off' mid-turn).
 */
export function pickEffort(cfg, { step, lastFailed }) {
  // D4 (owner, 18 Oct): the first step's effort is max, fixed; the config cannot lower it.
  const plan = 'max', relay = cfg.relay ?? 'low';
  if (!Number.isInteger(step) || step <= 1 || lastFailed) return plan;
  return relay === 'off' ? 'low' : relay;
}

/** AG-03 taskId resolution: when an error names an identity field the Host already knows, say its value. */
function withIdentityHint(text, rec, exec) {
  const v = parse(text); const e = v?.error;
  if (!e || !e.field || !IDENTITY_FIELDS.test(String(e.field))) return text;
  const id = rec?.identity ?? {};
  const taskAllowed = !(exec?.name === 'video_settings' && exec.arguments?.request?.action === 'ensureTask');
  const known = [taskAllowed && id.sessionId && id.taskId && `task={"sessionId":"${id.sessionId}","taskId":"${id.taskId}"}`, id.ownerEpoch && `ownerEpoch=${id.ownerEpoch}`,
    rec?.versions?.at(-1)?.manifestPath && `manifestPath=${rec.versions.at(-1).manifestPath}`].filter(Boolean);
  if (!known.length) return text;
  e.hint = `${e.hint ?? ''} Host 记录的当前任务值：${known.join('；')}。`.trim();
  return JSON.stringify(v);
}

function outcomeOf(v) {
  const s = String(v?.status ?? v?.state ?? '').toUpperCase();
  if (/PUBLISHED|PRODUCED|COMPLETED|REGISTERED|PASS/.test(s)) return 'success';
  if (/PARTIAL|UNDER_REVIEW|SUBMITTED/.test(s)) return 'partial';
  if (/BLOCKED/.test(s)) return 'blocked';
  if (/FAIL/.test(s)) return 'failed';
  return 'unknown';
}

/** Explicit Host-config-only probe on predeclared synthetic sessions. Off by default.
 * The normal product path never obtains this configuration from a model/tool request. */
/** Actual registered tool bodies only. External effects need their own source hooks. */
export function createPlannerEffectsProducer({tools,sessionIds,append,ownerKey,getExternalSource,getNativeTools}) {
  const ids=new Set(sessionIds),counts=new Map(),tokenIds=new Map();
  let receiptSequence=0,closed=false,writeFailed=false,lastBodySequence=0,body;
  const observedSince=new Date().toISOString(),observe=tools?.observeBody;
  const original=value=>value?.[Symbol.for('cordis.original')]??value;
  const external=[
    {port:'arkGenerationResume',kinds:['providerSubmissions','charges'],counts:new Map(),seen:0,failed:false},
    {port:'platformPublishReadback',kinds:['uploads','posts'],counts:new Map(),seen:0,failed:false}
  ];
  let inventoryAgents,inventorySessions,inventorySessionIds,inventoryReading=false;
  const publisherInventoryCurrent=(source,state)=>{
    const evidence=source.inventoryEvidence,selection=inventorySessionIds;
    const same=(a,b,keys)=>keys.every(key=>a?.[key]===b?.[key]);
    const watermarks=['sequence','observedSequence','nativeSequence','operationSequence'];
    const identity=['sourceId','observerId','ownerKey','ownerEpoch','sourceEpoch','moduleSha256','guardModuleSha256','mountModuleSha256','installedAt','initialSequence'];
    const hex=value=>/^[a-f0-9]{64}$/.test(value??'');
    const snapshotKnown=snapshot=>snapshot?.schema==='huizuo-publisher-inventory.v1'
      &&snapshot.scope==='SELECTED_NATIVE_SESSIONS_AND_ALL_UNBOUND_RECORDS'&&snapshot.completeness==='COMPLETE'
      &&snapshot.historicalPending===0&&same(snapshot,evidence,['sourceId','observerId','ownerKey','ownerEpoch','sourceEpoch'])
      &&JSON.stringify(snapshot.selectedSessionIds)===JSON.stringify(selection)
      &&['contextKey','workspaceKey','storeWatermark','endStoreWatermark','corpusWatermark'].every(key=>hex(snapshot[key]))
      &&snapshot.storeWatermark===snapshot.endStoreWatermark
      &&Array.isArray(snapshot.records)&&snapshot.records.every(row=>row?.scope==='UNRELATED'&&row.binding==='KNOWN'
        &&row.ownerKey===ownerKey&&typeof row.sessionId==='string'&&!selection.includes(row.sessionId))
      &&Array.isArray(snapshot.errors)&&snapshot.errors.length===0&&Array.isArray(snapshot.sessionWatermarks)
      &&selection.every(id=>snapshot.sessionWatermarks.some(row=>row?.sessionId===id&&hex(row.headerSha256)&&hex(row.eventsSha256)))
      &&Number.isFinite(Date.parse(snapshot.startedAt))&&Number.isFinite(Date.parse(snapshot.finishedAt))
      &&Date.parse(snapshot.finishedAt)>=Date.parse(snapshot.startedAt)
      &&['Sequence','OperationSequence','NativeSequence'].every(key=>Number.isSafeInteger(snapshot['start'+key])
        &&snapshot['start'+key]>=0&&snapshot['start'+key]===snapshot['end'+key]);
    if(source.inventoryFailed||!evidence||!state||!selection?.length)return false;
    const initial=evidence.inventory?.initial,current=evidence.inventory?.current;
    return evidence.active===true&&evidence.failed===false&&state.active===true&&state.failed===false
      &&evidence.ownerKey===ownerKey&&same(evidence,state,[...identity,...watermarks])
      &&['moduleSha256','guardModuleSha256','mountModuleSha256'].every(key=>hex(evidence[key]))
      &&['sourceId','observerId'].every(key=>typeof evidence[key]==='string'&&evidence[key].length>0)
      &&['ownerEpoch','sourceEpoch','initialSequence'].every(key=>Number.isSafeInteger(evidence[key])&&evidence[key]>=0)
      &&watermarks.every(key=>Number.isSafeInteger(state[key])&&state[key]>=0)
      &&evidence.sequence===source.seen&&evidence.observedSequence===source.seen
      &&evidence.invocationCoverage==='KNOWN'&&evidence.coverage==='KNOWN'&&state.coverage==='KNOWN'
      &&evidence.inventoryStatus==='KNOWN'&&evidence.historicalPending===0
      &&['initialPending','pending','pendingEffects','unattributed'].every(key=>evidence[key]===0&&state[key]===0)
      &&evidence.inventory?.firstIncomplete===null&&Array.isArray(evidence.inventory.unresolvedRecords)&&evidence.inventory.unresolvedRecords.length===0
      &&snapshotKnown(initial)&&snapshotKnown(current)&&same(initial,current,['contextKey','workspaceKey'])
      &&initial.startSequence>=evidence.initialSequence
      &&['Sequence','OperationSequence','NativeSequence'].every(key=>initial['end'+key]<=current['start'+key])
      &&current.endSequence===evidence.sequence&&current.endNativeSequence===evidence.nativeSequence
      &&current.endOperationSequence===evidence.operationSequence;
  };
  const externalRead=source=>{
    try {
      const current=getExternalSource?.(source.port);
      if(source.portObject&&original(current)!==original(source.portObject))source.failed=true;
      if(!source.handle&&!source.failed&&typeof current?.observeEffects==='function'){
        source.portObject=current;
        source.handle=current.observeEffects(event=>{
          if(event.sequence!==source.seen+1||!source.kinds.includes(event.kind)){source.failed=true;return;}
          source.seen=event.sequence;
          if(source.instance&&(event.sourceInstanceId??event.sourceId)!==source.instance)source.failed=true;
          const attributed=event.ownerKey===ownerKey&&typeof event.sessionId==='string'&&!!event.sessionId&&!!event.requestId
            &&(source.port!=='platformPublishReadback'||event.binding==='KNOWN');
          if(!attributed)source.failed=true;
          if(attributed&&!ids.has(event.sessionId))return;
          if(attributed){const key=event.sessionId+':'+event.kind;source.counts.set(key,(source.counts.get(key)??0)+1);}
          try {append({phase:attributed?'external-observed':'external-unattributed',sessionId:event.sessionId??null,effect:{kind:event.kind,
            sourceSequence:event.sequence,sourceInstanceId:event.sourceInstanceId??event.sourceId??null,
            ownerKey:event.ownerKey,requestId:event.requestId,intentId:event.intentId??null,
            durableJobId:event.durableJobId??null,providerTaskId:event.providerTaskId??null,
            platform:event.platform??null,evidence:event.evidence??null,outcome:event.outcome??'UNKNOWN',
            actualCostFen:event.actualCostFen??null,billingReceiptSha256:event.billingReceiptSha256??null}});}
          catch(error){writeFailed=true;source.failed=true;throw error;}
        });
        const first=source.handle.read();source.seen=first.initialSequence??0;
        source.instance=first.sourceInstanceId??first.sourceId;
        source.moduleSha256=first.moduleSha256;
        source.initialSequence=first.initialSequence??0;source.observerId=first.observerId??null;
        source.sourceEpoch=first.sourceEpoch??null;
        source.guardModuleSha256=first.guardModuleSha256??null;source.mountModuleSha256=first.mountModuleSha256??null;
      }
      const state=source.handle?.read();
      if(state&&((state.sourceInstanceId??state.sourceId)!==source.instance||state.moduleSha256!==source.moduleSha256
        ||(state.sourceEpoch??null)!==source.sourceEpoch||state.sequence!==source.seen
        ||source.port==='platformPublishReadback'&&state.observedSequence!==source.seen
        ||(state.observerId??null)!==source.observerId||(state.guardModuleSha256??null)!==source.guardModuleSha256
        ||(state.mountModuleSha256??null)!==source.mountModuleSha256))source.failed=true;
      return state;
    }catch{source.failed=true;return null;}
  };
  const readInventory=async({agents,assertCurrent,signal})=>{
    const source=external[1];let evidence=null,errorCode=null,ownsRead=false;
    try{
      if(inventoryReading)throw Error('PLANNER_INVENTORY_OVERLAP');
      inventoryReading=true;ownsRead=true;
      if(!Array.isArray(agents)||agents.length!==ids.size||agents.some(agent=>!agent||!ids.has(agent.id)
        ||agent.session?.id!==agent.id)||new Set(agents).size!==agents.length
        ||new Set(agents.map(agent=>agent.id)).size!==ids.size||typeof assertCurrent!=='function')throw Error('PLANNER_INVENTORY_NATIVE_SCOPE_REQUIRED');
      if(!inventoryAgents){inventoryAgents=Object.freeze([...agents]);inventorySessions=agents.map(agent=>agent.session);inventorySessionIds=Object.freeze(agents.map(agent=>agent.id));}
      if(agents.some((agent,index)=>agent!==inventoryAgents[index]||agent.session!==inventorySessions[index]))throw Error('PLANNER_INVENTORY_SCOPE_CHANGED');
      const check=()=>{signal?.throwIfAborted();const result=assertCurrent();
        if(result===false||result?.then){if(result?.then)Promise.resolve(result).catch(()=>{});throw Error('PLANNER_INVENTORY_AUTHORITY_NOT_SYNC');}};
      check();externalRead(source);
      if(!source.handle||source.failed)throw Error('PLANNER_INVENTORY_SOURCE_UNAVAILABLE');
      const pending=source.handle.read({inventory:true,sessions:inventoryAgents});
      if(!pending||typeof pending.then!=='function')throw Error('PLANNER_ASYNC_INVENTORY_UNAVAILABLE');
      evidence=await pending;source.inventoryEvidence=evidence;
      // Keep the actual failed snapshot before checking original authority after the await.
      check();
      const current=externalRead(source);
      if(!publisherInventoryCurrent(source,current))throw Error('PLANNER_INVENTORY_UNVERIFIED');
      const first=JSON.stringify(evidence.inventory.initial);
      if(source.inventoryInitial!==undefined&&source.inventoryInitial!==first)throw Error('PLANNER_INITIAL_INVENTORY_CHANGED');
      source.inventoryInitial??=first;
    }catch(error){source.inventoryFailed=true;errorCode=/^PLANNER_[A-Z_]+$/.test(error?.message??'')?error.message:'PLANNER_INVENTORY_AUTHORITY_OR_READ_FAILED';}
    finally{if(ownsRead)inventoryReading=false;}
    try{append({phase:'publisher-inventory',sessionId:inventorySessionIds?.length===1?inventorySessionIds[0]:null,
      inventoryRead:{status:errorCode?'UNKNOWN':'KNOWN',errorCode,
        sourceId:evidence?.sourceId??null,observerId:evidence?.observerId??null,ownerKey:evidence?.ownerKey??null,
        ownerEpoch:evidence?.ownerEpoch??null,sourceEpoch:evidence?.sourceEpoch??null,
        sequence:evidence?.sequence??null,observedSequence:evidence?.observedSequence??null,
        nativeSequence:evidence?.nativeSequence??null,operationSequence:evidence?.operationSequence??null,
        pending:evidence?.pending??null,initialPending:evidence?.initialPending??null,pendingEffects:evidence?.pendingEffects??null,
        inventoryStatus:evidence?.inventoryStatus??'UNKNOWN',historicalPending:evidence?.historicalPending??'UNKNOWN',
        inventory:evidence?.inventory??null}});}
    catch(error){writeFailed=true;source.inventoryFailed=true;throw error;}
    return errorCode===null;
  };
  if(typeof observe==='function')body=observe.call(tools,event=>{
    if(event.sequence!==lastBodySequence+1){writeFailed=true;throw Error('PLANNER_BODY_SEQUENCE_GAP');}
    lastBodySequence=event.sequence;
    if(!ids.has(event.sessionId))return;
    const tokenId=token=>{
      if(!tokenIds.has(token))tokenIds.set(token,tokenIds.size+1);
      return tokenIds.get(token);
    };
    counts.set(event.sessionId,(counts.get(event.sessionId)??0)+1);
    try {append({phase:'body-observed',sessionId:event.sessionId,body:{
      name:event.name,callId:event.callId,rootCallId:event.rootCallId,tokenId:tokenId(event.token),
      parentTokenId:event.parent===undefined?null:tokenId(event.parent),sourceSequence:event.sequence}});}
    catch(error){writeFailed=true;throw error;}
  });
  const snapshot=sessionId=>{
    let state;
    try {
      if(getNativeTools&&original(getNativeTools())!==original(tools))writeFailed=true;
      state=body?.read();
      if(state&&state.sequence!==lastBodySequence)writeFailed=true;
    }catch {writeFailed=true;}
    const known=!closed&&!writeFailed&&state?.active===true&&state.failed===false
      &&state.sequence===lastBodySequence&&/^[a-f0-9]{64}$/.test(state.moduleSha256??'');
    const count=sessionId===undefined?[...counts.values()].reduce((a,b)=>a+b,0):counts.get(sessionId)??0;
    const unknown=reason=>({status:'UNKNOWN',source:null,reason});
    const result={schema:'huizuo-planner-effects.v1',source:'native-planner-effects',sequence:++receiptSequence,
      capturedAt:new Date().toISOString(),observedSince,scope:'configured-session-tool-bodies',
      executedActions:known?count:null,providerSubmissions:null,uploads:null,posts:null,charges:null,
      coverage:{
        executedActions:known?{status:'KNOWN',source:'ToolRuntime.dispatchToolBody',moduleSha256:state.moduleSha256,
          sourceSequence:state.sequence,installedAt:state.installedAt}:unknown('NATIVE_BODY_OBSERVER_UNAVAILABLE_OR_GAP'),
        providerSubmissions:unknown('ARK_ACTUAL_POST_OBSERVER_NOT_INSTALLED'),
        uploads:unknown('PUBLISH_ADAPTER_UPLOAD_OBSERVER_NOT_INSTALLED'),
        posts:unknown('PUBLISH_ADAPTER_SUBMIT_OBSERVER_NOT_INSTALLED'),
        charges:unknown('AUTHORITATIVE_MEDIA_SETTLEMENT_COVERAGE_UNAVAILABLE')
      }};
    result.externalSources={};
    for(const source of external){
      const state=closed?null:externalRead(source);
      const selected=row=>sessionId===undefined?ids.has(row.sessionId):row.sessionId===sessionId;
      const initialClear=state?.initialInventoryComplete===true
        &&Array.isArray(state.initialPending)&&Array.isArray(state.initialUnreconciled)
        &&[...state.initialPending,...state.initialUnreconciled].every(row=>row.sessionId&&!selected(row));
      const pendingClear=Array.isArray(state?.pending)&&state.pending.every(row=>row.sessionId&&!selected(row));
      const unreconciledClear=Array.isArray(state?.unreconciled)&&state.unreconciled.every(row=>row.sessionId&&!selected(row));
      const continuous=!closed&&!writeFailed&&!source.failed&&state?.active===true&&state.failed===false
        &&state.sequence===source.seen&&state.ownerKey===ownerKey&&typeof source.instance==='string'
        &&(source.port!=='platformPublishReadback'||state.observedSequence===source.seen)
        &&/^[a-f0-9]{64}$/.test(state.moduleSha256??'');
      const publisherKnown=source.port==='platformPublishReadback'&&publisherInventoryCurrent(source,state);
      // Preserve source uncertainty; a source-wide invocation stream is not a complete scoped inventory.
      result.externalSources[source.port]={sourceInstanceId:source.instance??null,sourceSequence:state?.sequence??null,
        observerId:source.observerId??null,initialSequence:source.initialSequence??null,observedSequence:state?.observedSequence??null,
        ownerEpoch:state?.ownerEpoch??null,nativeSequence:state?.nativeSequence??null,operationSequence:state?.operationSequence??null,
        ownerKey:state?.ownerKey??null,sourceEpoch:state?.sourceEpoch??null,active:state?.active===true,
        failed:source.failed||state?.failed===true||source.inventoryFailed===true,
        inventoryStatus:source.port==='platformPublishReadback'?source.inventoryEvidence?.inventoryStatus??'UNKNOWN':state?.inventoryStatus??'UNKNOWN',
        initialPending:state?.initialPending??null,pending:state?.pending??null,
        initialUnreconciled:state?.initialUnreconciled??null,unreconciled:state?.unreconciled??null,
        unboundRequestIds:state?.unboundRequestIds??null,historicalPending:state?.historicalPending??'UNKNOWN',
        pendingOperations:state?.pendingOperations??null,pendingEffects:state?.pendingEffects??null,
        sourceCoverage:state?.coverage??null,observedInvocations:{},
        inventoryEvidence:source.inventoryEvidence?.inventory??null,
        inventoryHistoricalPending:source.inventoryEvidence?.historicalPending??'UNKNOWN',
        scopeInventory:{sessionId:sessionId??null,ownerKey:state?.ownerKey??null,
          status:source.port==='platformPublishReadback'?(publisherKnown?'KNOWN':'UNKNOWN')
            :state?.inventoryStatus==='KNOWN'&&initialClear&&pendingClear&&unreconciledClear
              &&state.pendingOperations===0&&Array.isArray(state.unboundRequestIds)&&state.unboundRequestIds.length===0?'KNOWN':'UNKNOWN',
          reason:source.port==='platformPublishReadback'&&!publisherKnown?'PUBLISHER_ASYNC_INVENTORY_UNAVAILABLE_OR_CHANGED':null},
        guardModuleSha256:state?.guardModuleSha256??null,mountModuleSha256:state?.mountModuleSha256??null};
      for(const kind of source.kinds){
        if(kind==='charges')continue; // A legacy local settlement stream is never normal-provider charge coverage.
        const complete=continuous&&(source.port==='platformPublishReadback'?publisherKnown
          :initialClear&&pendingClear&&unreconciledClear&&state.inventoryStatus==='KNOWN'&&state.coverage?.[kind]?.status==='KNOWN');
        let count=0;for(const id of sessionId===undefined?ids:[sessionId])count+=source.counts.get(id+':'+kind)??0;
        result.externalSources[source.port].observedInvocations[kind]=count;
        result[kind]=complete?count:null;
        result.coverage[kind]=complete?{status:'KNOWN',source:source.port==='platformPublishReadback'?'guardAdapterWithTaskState.'+(kind==='uploads'?'upload':'submit'):state.coverage[kind].source,moduleSha256:state.moduleSha256,
          sourceInstanceId:source.instance,sourceSequence:state.sequence,installedAt:state.installedAt}
          :unknown(source.handle?'ORIGINAL_EFFECT_SOURCE_INCOMPLETE_OR_CHANGED':kind==='providerSubmissions'
            ?'ARK_ACTUAL_POST_OBSERVER_NOT_INSTALLED':kind==='uploads'?'PUBLISH_ADAPTER_UPLOAD_OBSERVER_NOT_INSTALLED':'PUBLISH_ADAPTER_SUBMIT_OBSERVER_NOT_INSTALLED');
      }
    }
    return result;
  };
  return Object.freeze({snapshot,readInventory,dispose(){closed=true;body?.dispose();for(const source of external)source.handle?.dispose();}});
}

/** Pure validation of snapshots captured by the native hook, never a source of evidence. */
export function plannerEntryCheck(current,armed,{ownerKey,sessionId}) {
  const reasons=[],keys=['executedActions','providerSubmissions','uploads','posts','charges'];
  const add=reason=>{if(!reasons.includes(reason))reasons.push(reason);};
  if(!armed)add('PLANNER_NOT_ARMED');
  if([current,armed].some(snapshot=>snapshot?.schema!=='huizuo-planner-effects.v1'||snapshot.source!=='native-planner-effects'
    ||!Number.isSafeInteger(snapshot.sequence)||snapshot.sequence<1||!Number.isFinite(Date.parse(snapshot.capturedAt))
    ||!Number.isFinite(Date.parse(snapshot.observedSince))||Date.parse(snapshot.capturedAt)<Date.parse(snapshot.observedSince)
    ||Date.parse(snapshot.capturedAt)>Date.now())||current?.sequence<=armed?.sequence
    ||current?.observedSince!==armed?.observedSince||Date.parse(current?.capturedAt)<Date.parse(armed?.capturedAt))add('PLANNER_SNAPSHOT_DISCONTINUITY');
  for(const key of keys){
    const now=current?.coverage?.[key],before=armed?.coverage?.[key];
    if(current?.[key]!==0||armed?.[key]!==0)add('PLANNER_COUNTER_NOT_ZERO:'+key);
    if(now?.status!=='KNOWN'||before?.status!=='KNOWN'||!now?.source||!/^[a-f0-9]{64}$/.test(now?.moduleSha256??'')
      ||!Number.isSafeInteger(now?.sourceSequence)||now.sourceSequence<0
      ||!Number.isSafeInteger(before?.sourceSequence)||now.sourceSequence<before.sourceSequence
      ||!Number.isFinite(Date.parse(now?.installedAt)))add('PLANNER_COVERAGE_UNKNOWN:'+key);
    if(!before||!now||['source','moduleSha256','installedAt','sourceInstanceId'].some(k=>now[k]!==before[k]))add('PLANNER_SOURCE_CHANGED:'+key);
  }
  for(const port of ['arkGenerationResume','platformPublishReadback']){
    const now=current?.externalSources?.[port],before=armed?.externalSources?.[port];
    if(!now||!before){add('PLANNER_SOURCE_UNAVAILABLE:'+port);continue;}
    if(now.active!==true||now.failed!==false||before.active!==true||before.failed!==false)add('PLANNER_SOURCE_INACTIVE:'+port);
    if(now.ownerKey!==ownerKey||before.ownerKey!==ownerKey)add('PLANNER_SOURCE_OWNER_CHANGED:'+port);
    const epochKnown=typeof now.sourceEpoch==='string'&&now.sourceEpoch.length>0||Number.isSafeInteger(now.sourceEpoch)&&now.sourceEpoch>=0;
    if(typeof now.sourceInstanceId!=='string'||!now.sourceInstanceId||!epochKnown
      ||['sourceInstanceId','sourceEpoch','ownerEpoch','observerId','initialSequence','guardModuleSha256','mountModuleSha256'].some(k=>now[k]!==before[k])
      ||!Number.isSafeInteger(now.sourceSequence)||!Number.isSafeInteger(before.sourceSequence)
      ||before.sourceSequence<0||now.sourceSequence<before.sourceSequence)add('PLANNER_SOURCE_DISCONTINUITY:'+port);
    if(port==='platformPublishReadback'&&now.observedSequence!==now.sourceSequence)add('PLANNER_SOURCE_GAP:'+port);
    if(port==='platformPublishReadback'&&['nativeSequence','operationSequence'].some(key=>!Number.isSafeInteger(now[key])
      ||!Number.isSafeInteger(before[key])||now[key]<before[key]))add('PLANNER_INVENTORY_WATERMARK_CHANGED:'+port);
    // Source-specific inventory is verified by the producer against its exact port contract.
    // In particular publisher numeric pending counts are never cast to Ark's original-record arrays.
    if([now,before].some(state=>state.scopeInventory?.status!=='KNOWN'
      ||state.scopeInventory.sessionId!==sessionId||state.scopeInventory.ownerKey!==ownerKey))add('PLANNER_INVENTORY_UNKNOWN_OR_BUSY:'+port);
  }
  return {ok:reasons.length===0,reasons};
}

export function installPlannerProbe(ctx,{probeId,ownerKey,sessionIds,receiptPath,workspace}) {
  if(typeof probeId!=='string'||!probeId||!/^[a-f0-9]{64}$/.test(ownerKey??'')
    || !Array.isArray(sessionIds)||!sessionIds.length||sessionIds.length>20
    || sessionIds.some(id=>typeof id!=='string'||!id||id.length>256)||new Set(sessionIds).size!==sessionIds.length
    || !isAbsolute(receiptPath??'')||!isAbsolute(workspace??'')||typeof ctx.tools?.guard!=='function')
    throw Error('PLANNER_PROBE_CONFIG_INVALID');
  const ids=new Set(sessionIds),states=new Map(),armedEffects=new WeakMap(),armedSessions=new WeakMap(),probes=new Map(),instanceId=randomUUID();
  const processStartedAt=execFileSync('/bin/ps',['-p',String(process.pid),'-o','lstart='],
    {encoding:'utf8',timeout:5000,env:{...process.env,LC_ALL:'C',TZ:'UTC'}}).trim();
  if(!Number.isFinite(Date.parse(processStartedAt+' UTC')))throw Error('PLANNER_HOST_INSTANCE_UNAVAILABLE');
  const guardSha256=settingsHash(readFileSync(fileURLToPath(import.meta.url),'utf8'));
  let receiptSequence=0;
  const append=row=>appendFileSync(receiptPath,JSON.stringify({schema:'huizuo-planner-guard.v1',probeId,ownerKey,
    guardSha256,pid:process.pid,processStartedAt,instanceId,receiptSequence:++receiptSequence,at:new Date().toISOString(),...row})+'\n',{mode:0o600});
  const original=value=>value?.[Symbol.for('cordis.original')]??value;
  const probeFor=agent=>{
    let probe=probes.get(agent);if(probe)return probe;
    if([...probes.values()].some(previous=>previous.sessionId===agent.session.id))throw Error('PLANNER_SESSION_REPLACED');
    const agents=ctx.get?.('agents')??ctx.agents,sessions=ctx.sessions,session=agent.session;
    const selected=Object.freeze([agent]);
    const assertCurrent=()=>{
      owned(agent);
      if(agent.id!==session.id||agent.session!==session||original(ctx.get?.('agents')??ctx.agents)!==original(agents)
        ||original(ctx.sessions)!==original(sessions)||agents?.get?.(agent.id)!==agent
        ||sessions?.get?.(agent.id)!==session)throw Error('PLANNER_NATIVE_REGISTRY_CHANGED');
    };
    const effects=createPlannerEffectsProducer({tools:ctx.tools,sessionIds:[session.id],append,ownerKey,
      getExternalSource:name=>ctx.get?.(name),getNativeTools:()=>ctx.tools});
    probe={effects,selected,assertCurrent,sessionId:session.id,arming:null};probes.set(agent,probe);return probe;
  };
  ctx.on('dispose',()=>{for(const probe of probes.values()){probe.effects.dispose();
    append({phase:'observer-closed',sessionId:probe.sessionId,effects:probe.effects.snapshot(probe.sessionId)});}});
  const applies=agent=>ids.has(agent?.session?.id);
  const owned=agent=>{
    if(!isMain(agent)||agent.session.header.id!==agent.session.id||agent.session.header.cwd!==workspace||settingsHash(agent.session.header.accountOwner)!==ownerKey)
      throw Error('PLANNER_PROBE_OWNER_CHANGED');
  };
  const state=agent=>{
    owned(agent);
    let row=states.get(agent);
    if(!row){row={sessionId:agent.session.id,admittedSteps:0,attemptedTools:0,dispatched:0,questions:0};states.set(agent,row);}
    return row;
  };
  const record=(agent,phase)=>{
    const row=state(agent);
    const snapshot=probeFor(agent).effects.snapshot(agent.session.id);
    append({phase,...row,effects:snapshot});return snapshot;
  };
  ctx.on('agent/created',({agent,signal})=>{
    if(!applies(agent))return;
    if(armedEffects.has(agent)){record(agent,'rearm-ignored');return;}
    const probe=probeFor(agent);
    // Each probe session retains one original observer and Agent selection for its entire lifetime.
    return probe.arming??=(async()=>{
      await probe.effects.readInventory({agents:probe.selected,assertCurrent:probe.assertCurrent,signal});
      armedEffects.set(agent,record(agent,'armed'));armedSessions.set(agent,agent.session);
    })();
  });
  ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
    const result=await next();
    if(!applies(context?.agent))return result;
    owned(context.agent);return{...result,tools:[]};
  },{prepend:true});
  ctx.on('agent/pre-step',async(args,next)=>{
    if(!applies(args.agent))return next();
    const row=state(args.agent),originalSession=args.agent.session;
    if(row.admittedSteps)return{kind:'reject',reason:'PLANNER_ONLY: 本轮仅捕获一次真实规划输出，不执行后续步骤。'};
    const decision=await next();
    if(decision?.kind==='enter'){
      // The actual native entry fence is after all awaited pre-step work. Cached armed receipts cannot admit a model.
      const probe=probeFor(args.agent);
      if(probe.arming)await probe.arming;
      await probe.effects.readInventory({agents:probe.selected,assertCurrent:probe.assertCurrent,signal:args.signal});
      // Final synchronous same-handle read and native authority check; no await occurs before enter.
      const fresh=probe.effects.snapshot(row.sessionId),check=plannerEntryCheck(fresh,armedEffects.get(args.agent),{ownerKey,sessionId:row.sessionId});
      try{probe.assertCurrent();}catch{check.reasons.push('PLANNER_NATIVE_REGISTRY_CHANGED');}
      try{owned(args.agent);}catch{check.reasons.push('PLANNER_PROBE_OWNER_CHANGED');}
      if(args.agent.session!==originalSession||args.agent.session!==armedSessions.get(args.agent)
        ||args.agent.session.id!==row.sessionId)check.reasons.push('PLANNER_PROBE_SESSION_CHANGED');
      if(args.signal?.aborted)check.reasons.push('PLANNER_PROBE_CANCELLED');
      try{if(settingsHash(readFileSync(fileURLToPath(import.meta.url),'utf8'))!==guardSha256)check.reasons.push('PLANNER_GUARD_SOURCE_CHANGED');}
      catch{check.reasons.push('PLANNER_GUARD_SOURCE_UNAVAILABLE');}
      if(check.reasons.length){
        append({phase:'entry-rejected',...row,effects:fresh,entryGate:{status:'REJECTED',reasons:check.reasons}});
        return{kind:'reject',reason:'PLANNER_ONLY: 当前执行来源或计数证据不完整，已在模型入口停止。'};
      }
      append({phase:'admitted',...row,admittedSteps:row.admittedSteps+1,effects:fresh,
        entryGate:{status:'PASS',armedSequence:armedEffects.get(args.agent).sequence}});
      row.admittedSteps++;
    }
    return decision;
  },{prepend:true});
  // Deny before approval policy; the monotonic guard also prevents another wrapper allowing it.
  ctx.on('tools/pre-execute',async(exec,next)=>{
    if(!applies(exec.agent))return next();
    const row=state(exec.agent);row.attemptedTools++;if(exec.name==='ask_user_question')row.questions++;
    record(exec.agent,'blocked');
    return{kind:'deny',reason:'PLANNER_ONLY: 只捕获规划，禁止执行工具。',info:{code:'PLANNER_ONLY'}};
  },{prepend:true});
  ctx.tools.guard(exec=>applies(exec.agent)?'PLANNER_ONLY: 只捕获规划，禁止执行工具。':undefined);
  ctx.on('tools/execute',async(exec,next)=>{
    if(!applies(exec.agent))return next();
    state(exec.agent).dispatched++;record(exec.agent,'dispatch-blocked');
    throw Error('PLANNER_ONLY_DISPATCH_VIOLATION');
  },{prepend:true});
  ctx.on('agent/turn-stopping',async({agent})=>{
    if(!applies(agent))return;
    const probe=probeFor(agent);
    await probe.effects.readInventory({agents:probe.selected,assertCurrent:probe.assertCurrent});
    record(agent,'settled');
  });
  append({phase:'installed',sessionIds:[...ids],effects:null,inventoryPhase:'AWAITING_REGISTERED_NATIVE_SESSION'});
}
