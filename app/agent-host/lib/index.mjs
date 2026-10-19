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
//   AG-07  the employee's catalog is cut to `catalog` (≤ 12 tools) at system-prompt/assemble; the step tools stay
//          registered for the pipelines and are refused when the model calls them directly (Host-only guard).
//   AG-09  agent/request: reasoning effort per model step (high after a human message, low after tool results).
// Every listener is fail-open: an exception here never changes a tool outcome or blocks a call.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeToolResult, localExecutionFailure, ERROR_SHAPE_VERSION } from './tool-errors.mjs';
import { createTelemetry, sessionHandle } from './telemetry.mjs';
import { shapeResultText, RESULT_LIMIT } from './result-shaper.mjs';
import { createTaskRecords, applyResult, renderSummary } from './task-record.mjs';
import { createLoopGuard } from './loop-guard.mjs';
import { registerPipelines, PIPELINE_TOOLS } from './pipelines.mjs';

/** AG-07: the employee catalog (PRD list, 12). Everything else stays executable for Host pipelines only. */
export const EMPLOYEE_CATALOG = Object.freeze(['produce_video', 'seedance_generate', 'publish', 'task_status', 'video_settings',
  'local_materials_memory', 'glob', 'read', 'read_image', 'ask_user_question', 'skill', 'research_agent']);
/** Step tools the pipelines own: the model must not call them directly once the pipelines are on. */
export const HOST_ONLY_TOOLS = Object.freeze(['video_settings_render', 'video_cards', 'delivery_result', 'baishang_local_exec', 'ark_generation_status',
  'ark_generation_prepare', 'ark_generation_character_status', 'ark_generation_rights_confirm', 'ark_generation_paid_authorize',
  'ark_generation_execute', 'ark_generation_complete', 'platform_publish_direct', 'platform_publish_resume_compose',
  'platform_publish_status_read', 'platform_publish_reconcile_deleted_draft', 'baishang_media_prepare', 'baishang_media_export',
  'baishang_reference_media_wrapper', 'baishang_prompt_director_wrapper', 'baishang_av_qc_wrapper']);
const HOST_ONLY_REASON = name => `EMPLOYEE_TOOL_HOST_ONLY: ${name} 由 Host 流程调用，请改用 ${/^platform_publish/.test(name) ? 'publish / task_status' : /^ark_/.test(name) ? 'seedance_generate' : 'produce_video / task_status'}。`;

export const name = 'baishang-agent-host';
export const inject = ['tools', 'systemPrompt', 'sessions'];

const GUARD_PREFIX = /^Error:\s*(EMPLOYEE_[A-Z_]+|MAINTENANCE_[A-Z_]+)/;
const textOf = content => (Array.isArray(content) ? content : []).filter(b => b?.type === 'text').map(b => b.text).join('');
const parse = t => { try { return JSON.parse(t); } catch { return undefined; } };
const IDENTITY_FIELDS = /(^|\.)(task|taskId|sessionId|ownerEpoch|manifestPath|intentId|jobPath|approvalPath|preparationPath|workId|version)$/;

export function apply(ctx, config = {}) {
  const errorsOn = config.errorFormat !== 'off';
  const shapeOn = config.resultLimit !== 'off';
  const limit = Number.isFinite(config.resultLimit) ? config.resultLimit : RESULT_LIMIT;
  let telemetry = null;
  try { if (config.userData) telemetry = createTelemetry({ userDataRoot: config.userData, enabled: config.telemetry?.enabled, retentionDays: config.telemetry?.retentionDays }); } catch { telemetry = null; }
  const records = createTaskRecords({ userDataRoot: config.userData });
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

  // AG-03: the current task, as runtime context (re-sent only when it changes, and after a compaction).
  try {
    ctx.systemPrompt?.context?.({ name: 'huizuo:current-task', order: 105, text: c => { try { const sid = sessionHandle(c?.agent?.session?.id); return sid ? renderSummary(records.get(sid)) : ''; } catch { return ''; } } });
  } catch { /* fail open */ }

  // AG-08: step budget, counted per model step; a direct human message starts a new count.
  ctx.on('agent/pre-step', async (args, next) => {
    try {
      const sid = sessionHandle(args?.agent?.session?.id ?? args?.messages?.[0]?.sessionId); currentSid = sid ?? currentSid;
      if (sid) {
        if (args?.step === 1 && (args.messages ?? []).some(m => m?.role === 'user' && !/runtime-context|tool/.test(String(m?.source?.kind ?? '')))) { guard.humanMessage(sid); humanTurns.set(sid, (humanTurns.get(sid) ?? 0) + 1); }
        lastStep.set(sid, args?.step ?? null);
        guard.step(sid);
        if (guard.steps(sid) > (config.stepBudget ?? 60) + 3) return { kind: 'reject', reason: 'TASK_STEP_BUDGET_EXHAUSTED' };
      }
    } catch { /* fail open */ }
    return next();
  });

  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (exec?.parent !== undefined) return next(); // Host pipeline sub-call: the pipeline journals and limits itself
      const sid = sidOf(exec); currentSid = sid;
      const stop = guard.check(sid, exec.name, exec.arguments);
      if (stop) return { kind: 'deny', reason: stop.reason, info: { code: stop.code } };
    } catch { /* fail open */ }
    return next();
  });

  ctx.on('tools/execute', async (exec, next) => {
    started.set(exec, Date.now());
    return next();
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
      // AG-02 error shape.
      if (errorsOn) {
        const parameters = ctx.tools.get?.(exec.name, exec.agent)?.parameters;
        const out = normalizeToolResult({ tool: exec.name, args: exec.arguments, parameters, result: { isError: !!result.isError, text, error: result.error, value: result.isError ? undefined : result.value } });
        if (out.text !== text) { text = withIdentityHint(out.text, records.get(sid)); changed = true; }
      }
      // AG-03 short results.
      if (shapeOn && exec?.parent === undefined) { const s = shapeResultText({ tool: exec.name, text, writeReceipt: receiptWriter(sid, exec.name), limit }); if (s.shortened) { text = s.text; changed = true; } }
      return changed ? { ...decision, kind: 'accept', content: [{ type: 'text', text }] } : decision;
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
  let pipelinesOn = config.pipelines !== 'off' && typeof ctx.tools?.register === 'function' && typeof ctx.tools?.execute === 'function';
  if (pipelinesOn) {
    try { registerPipelines({ ctx, records, sidOf, config: { workspace: config.workspace, writeFile, ...(config.readFile ? { readFile: config.readFile } : {}), ...(config.clock ? { clock: config.clock } : {}), ...(config.publishModeLibPath ? { publishModeLibPath: config.publishModeLibPath } : {}) }, turnOf: sid => humanTurns.get(sid) ?? 0 }); }
    catch { pipelinesOn = false; /* without pipelines the step tools stay available */ }
  }
  // AG-07 catalog cut: only when the pipelines exist (otherwise the employee would lose its tools).
  const catalog = pipelinesOn && config.catalog !== 'off' ? new Set(Array.isArray(config.catalog) ? config.catalog : EMPLOYEE_CATALOG) : null;
  if (catalog) {
    try {
      ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
        const assembled = await next();
        try { return { ...assembled, tools: (assembled.tools ?? []).filter(t => catalog.has(t?.name)) }; } catch { return assembled; }
      }, { prepend: true });
    } catch { /* fail open */ }
    const hostOnly = new Set(Array.isArray(config.hostOnly) ? config.hostOnly : HOST_ONLY_TOOLS);
    try { ctx.tools.guard?.(exec => (hostOnly.has(exec?.name) && exec?.parent === undefined ? HOST_ONLY_REASON(exec.name) : undefined)); } catch { /* fail open */ }
  }
  // AG-09 effort routing: outermost listener, explicit value on every step (effort is otherwise sticky).
  const effort = config.effortRouting && typeof config.effortRouting === 'object' ? config.effortRouting : null;
  if (effort) {
    try {
      ctx.on('agent/request', async (payload, next) => {
        const resolved = await next();
        try {
          const sid = sessionHandle(payload?.agent?.session?.id);
          return { ...resolved, reasoningEffort: pickEffort(effort, { step: payload?.step ?? lastStep.get(sid), lastFailed: lastToolFailed.get(sid) }) };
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
  const plan = cfg.plan ?? 'max', relay = cfg.relay ?? 'low';
  if (!Number.isInteger(step) || step <= 1 || lastFailed) return plan;
  return relay === 'off' ? 'low' : relay;
}

/** AG-03 taskId resolution: when an error names an identity field the Host already knows, say its value. */
function withIdentityHint(text, rec) {
  const v = parse(text); const e = v?.error;
  if (!e || !e.field || !IDENTITY_FIELDS.test(String(e.field))) return text;
  const id = rec?.identity ?? {};
  const known = [id.sessionId && id.taskId && `task={"sessionId":"${id.sessionId}","taskId":"${id.taskId}"}`, id.ownerEpoch && `ownerEpoch=${id.ownerEpoch}`,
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
