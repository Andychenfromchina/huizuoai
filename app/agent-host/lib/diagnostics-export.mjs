// Diagnostics export (owner decision, 28 Oct 2026): one action that writes everything a technician needs to see why a
// task failed — build and hot-fix identity, system, task steps and error codes, recent session events, readiness,
// same-task repairs, telemetry and crash-report heads — into one JSON file in the member's Downloads folder.
//
// Never included: credentials, keys, tokens, the member's message text, prompts, file contents or media.
// Paths keep only the part below the home folder (~/...). Every string passes the redactor below.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { homedir, platform, release, arch, cpus, totalmem, freemem, uptime } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shapeEvent } from './telemetry.mjs';

export const DIAGNOSTICS_SCHEMA = 'huizuo-diagnostics.v1';
export const DIAGNOSTICS_COMMAND = 'diagnostics';
export const DIAGNOSTICS_DESCRIPTION = '导出诊断信息：版本、任务步骤与错误码（不含密钥、对话原文和素材），保存到「下载」文件夹';
const MAX_BYTES = 8 * 1024 * 1024, MAX_STRING = 2000;

// ------------------------------------------------------------------ redaction
const SECRET_KEYS = new Set(['secret', 'clientsecret', 'password', 'passwd', 'apikey', 'authorization', 'cookie', 'setcookie',
  'credential', 'credentials', 'accesskey', 'accesskeyid', 'secretaccesskey', 'privatekey', 'sessionkey', 'refreshtoken',
  'accesstoken', 'idtoken', 'token', 'bearer', 'signature', 'otp', 'smscode', 'verificationcode', 'arkapikey', 'deepseekapikey']);
const isSecretKey = key => SECRET_KEYS.has(String(key).toLowerCase().replace(/[-_\s]/gu, ''));
export function redactText(text, { home = homedir() } = {}) {
  let s = String(text);
  if (home && home.length > 1) s = s.split(home).join('~');
  s = s.replace(/\/Users\/[^/\s"'`]+/gu, '/Users/[user]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/gu, 'sk-[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu, '[JWT]')
    .replace(/(?:api[_-]?key|access[_-]?key|secret|token|password)\s*[=:]\s*["']?[^\s"',;]{6,}/giu, m => m.split(/[=:]/u)[0] + '=[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[email]')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/gu, '[phone]');
  return s.length > MAX_STRING ? s.slice(0, MAX_STRING) + `…[+${s.length - MAX_STRING} chars]` : s;
}
export function redact(value, options = {}, depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return redactText(value, options);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object' || depth > 12) return null;
  if (Array.isArray(value)) return value.slice(0, 2000).map(v => redact(v, options, depth + 1));
  const out = {};
  for (const [key, v] of Object.entries(value)) out[key] = isSecretKey(key) ? '[REDACTED]' : redact(v, options, depth + 1);
  return out;
}

// ------------------------------------------------------------------ summaries (content-free by construction)
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/u;
const id = v => typeof v === 'string' && ID.test(v) ? v : null;
const code = v => typeof v === 'string' && /^[A-Z][A-Z0-9_:-]{1,99}$/u.test(v) ? v : null;
const time = v => typeof v === 'string' || typeof v === 'number' ? v : null;
const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;

/** One task record (agent-host task-records/<handle>.json) without arguments, texts or paths. */
export function summarizeTaskRecord(rec, { steps = 80 } = {}) {
  if (!rec || typeof rec !== 'object') return null;
  const pipelines = Object.values(rec.pipelines ?? {}).map(p => ({
    id: id(p?.id), kind: id(p?.kind), status: code(p?.status), stage: id(p?.stage),
    createdAt: time(p?.createdAt), updatedAt: time(p?.updatedAt),
    argKeys: p?.data?.args && typeof p.data.args === 'object' ? Object.keys(p.data.args).sort() : [],
    lastError: p?.data?.lastError ? { code: code(p.data.lastError.code), retryable: p.data.lastError.retryable === true } : null,
    version: num(p?.data?.version), workId: id(p?.data?.workId), durableJobId: id(p?.data?.durableJobId),
    postprocess: p?.data?.postprocess ? { state: code(p.data.postprocess.state), attempt: num(p.data.postprocess.attempt),
      error: code(p.data.postprocess.error?.code) } : null,
    stop: p?.data?.stop ? { requestedAt: time(p.data.stop.requestedAt) } : null,
    steps: (p?.steps ?? []).slice(-steps).map(s => ({ stage: id(s?.stage), name: id(s?.name), state: code(s?.state), code: code(s?.code),
      at: time(s?.at), end: time(s?.end), operationId: id(s?.operationId), attemptId: id(s?.attemptId), toolOutcome: code(s?.toolOutcome) })),
  }));
  const ark = Object.values(rec.ark ?? {}).map(j => ({ state: code(j?.state), progressPhase: code(j?.progressPhase),
    durableJobId: id(j?.durableJobId), localJobId: id(j?.localJobId), providerTaskId: id(j?.providerTaskId ?? j?.taskId) }));
  return { session: id(rec.session), updatedAt: time(rec.updatedAt), versions: Array.isArray(rec.versions) ? rec.versions.length : 0, pipelines, ark };
}

const toolValue = message => {
  const block = message?.content?.[0];
  const text = block?.type === 'text' ? block.text : block?.type === 'tool-result' ? block.content?.[0]?.text : null;
  if (typeof text !== 'string' || text.length > 400000) return null;
  try { return JSON.parse(text); } catch { return null; }
};
/** Recent session events: kinds, tools, outcomes and error codes only. Message text is never copied. */
export function summarizeEvents(events, { limit = 400 } = {}) {
  if (!Array.isArray(events)) return [];
  const taskStatusCalls = new Map(), handoffCalls = new Map();
  return events.slice(-limit).map(e => {
    const d = e?.data ?? {}, row = { seq: num(e?.seq), time: time(e?.time), type: id(e?.type), turn: num(d.turn), step: num(d.step) };
    if (e?.type === 'tool/call') {
      row.tool = id(d.name);
      if (d.name === 'baishang_maintenance_handoff' && d.callId) handoffCalls.set(d.callId, {seq:e.seq,turn:d.turn,step:d.step});
      if (typeof d.callId === 'string' && d.callId) {
        if (d.name === 'task_status') taskStatusCalls.set(d.callId, d);
        else taskStatusCalls.delete(d.callId);
      }
    }
    if (e?.type === 'tool/result') {
      const v = toolValue(d.message);
      Object.assign(row, { isError: d.message?.isError === true, status: code(v?.status), code: code(v?.error?.code ?? v?.code), phase: code(v?.phase ?? v?.generationStatus?.phase) });
      const message = d.message, call = taskStatusCalls.get(message?.toolCallId);
      taskStatusCalls.delete(message?.toolCallId);
      const handoff = handoffCalls.get(message?.toolCallId), source = v?.source;
      handoffCalls.delete(message?.toolCallId);
      if (handoff && handoff.turn === d.turn && handoff.step === d.step && message.role === 'tool' &&
          message.source?.kind === 'tool' && message.source.callId === message.toolCallId && !message.isError &&
          source?.call_seq === handoff.seq && source.call_id === message.toolCallId && v?.schema_version === 'baishang-maintenance-handoff.v2' &&
          v.status === 'GENERATED' && /^[a-f0-9]{64}$/u.test(v.handoff_id ?? '')) {
        const facts = v.diagnostic;
        row.handoff = { id: v.handoff_id, session: id(source.session_id), turn: num(d.turn), taskId: id(facts?.task_id),
          operationId: id(facts?.operation_id), errorCodes: (Array.isArray(facts?.error_codes) ? facts.error_codes : []).map(code).filter(Boolean),
          evidence: (Array.isArray(facts?.evidence) ? facts.evidence : []).filter(x => Number.isSafeInteger(x?.seq) && /^[a-f0-9]{64}$/u.test(x?.sha256 ?? ''))
            .map(x => ({seq:x.seq,sha256:x.sha256})), summarySha256: /^[a-f0-9]{64}$/u.test(v.summary_sha256 ?? '') ? v.summary_sha256 : null,
          buildId:id(facts?.build_id), sourceRevision:id(facts?.source_revision),
          externalDelivery: v.external_delivery === 'NOT_SENT' ? 'NOT_SENT' : 'UNKNOWN',
          acknowledgement: v.acknowledgement === 'NOT_ACKNOWLEDGED' ? 'NOT_ACKNOWLEDGED' : 'UNKNOWN',
          deployment: v.deployment === 'NOT_APPLIED' ? 'NOT_APPLIED' : 'UNKNOWN' };
      }
      if (call && call.turn === d.turn && call.step === d.step && message.role === 'tool' && !message.isError
        && message.source?.kind === 'tool' && message.source.callId === call.callId && v?.schema_version === 'huizuo-task-status.v1') {
        const diagnostic = v.pipelineStatus?.execution?.registrationDiagnostic;
        if (diagnostic && ['RESULT_UNKNOWN', 'EXISTS_EVIDENCE_MISMATCH'].includes(diagnostic.outcome) && diagnostic.registeredReceipt === false) {
          const {outcome, reason, record} = diagnostic;
          row.registrationDiagnostic = {outcome, registeredReceipt:false};
          if (['OUTPUT_PARENT_MISMATCH', 'REGISTRATION_RECEIPT_MISSING', 'WRITER_EVIDENCE_MISSING', 'WRITER_RECORD_UNVERIFIED'].includes(reason))
            row.registrationDiagnostic.reason = reason;
          if (typeof record === 'string' && /^writer-records\/[a-f0-9]{64}\/manifest-completed\.json$/u.test(record))
            row.registrationDiagnostic.record = record;
        }
      }
    }
    if (e?.type === 'turn/end') Object.assign(row, { reason: id(d.reason?.kind), code: code(d.reason?.error?.code) });
    if (e?.type === 'command/run' || e?.type === 'command/done') row.command = id(d.name);
    if (e?.type === 'user/message' || e?.type === 'assistant/message') {
      const parts = Array.isArray(d.content) ? d.content : [];
      row.textChars = parts.filter(p => p?.type === 'text').reduce((n, p) => n + String(p.text ?? '').length, 0);
      row.attachments = parts.filter(p => p?.type !== 'text').length;
    }
    return row;
  });
}

// ------------------------------------------------------------------ readers (each one may fail alone)
const tryRead = (fn, fallback = null) => { try { return fn(); } catch (error) { return fallback ?? { unavailable: code(error?.code) ?? 'UNREADABLE' }; } };
export const defaultResourcesRoot = () => resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
function readBuild(resourcesRoot) {
  const releaseInfo = tryRead(() => JSON.parse(readFileSync(join(resourcesRoot, 'release-info.json'), 'utf8')));
  const runtime = tryRead(() => {
    const d = JSON.parse(readFileSync(join(resourcesRoot, 'baishang-entry', 'desktop-runtime.json'), 'utf8'));
    const ex = d?.execution ?? {};
    return { buildId: ex.buildId ?? null, sourceRevision: ex.sourceRevision ?? null, patchIds: Array.isArray(ex.patchIds) ? ex.patchIds : [],
      files: Array.isArray(d?.files) ? d.files.length : null };
  });
  const patchIds = Array.isArray(runtime?.patchIds) ? runtime.patchIds : [];
  return { releaseInfo, runtime, hotPatched: patchIds.length > 0 || /live|hotfix/iu.test(String(runtime?.buildId ?? releaseInfo?.buildId ?? '')) };
}
function readSystem(userData) {
  const disk = tryRead(() => { const s = statfsSync(userData); return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize }; });
  return { platform: platform(), release: release(), arch: arch(), cpus: cpus().length, totalMemory: totalmem(), freeMemory: freemem(),
    uptimeSeconds: Math.round(uptime()), node: process.versions.node, electron: process.versions.electron ?? null, userDataDisk: disk };
}
function recentFiles(dir, pattern, limit) {
  return tryRead(() => readdirSync(dir).filter(n => pattern.test(n)).map(n => ({ n, t: statSync(join(dir, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t).slice(0, limit).map(x => join(dir, x.n)), []);
}
function readTelemetry(userData, { days = 3, lines = 2000 } = {}) {
  const files = recentFiles(join(userData, 'telemetry'), /^agent-events-\d{8}\.jsonl$/u, days).reverse();
  const rows = [];
  for (const f of files) for (const l of tryRead(() => readFileSync(f, 'utf8').split('\n'), [])) { if (l) rows.push(l); }
  return rows.slice(-lines).map(l => {
    try {
      const raw = JSON.parse(l), event = shapeEvent(raw, new Date(0));
      if (!event) return null;
      delete event.ts; // Do not invent a timestamp for older telemetry rows.
      if (typeof raw.ts === 'string' && /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/u.test(raw.ts)) event.ts = raw.ts;
      if (code(raw.code)) event.code = raw.code; // Retain the legacy error-code field only.
      return event;
    } catch { return null; }
  }).filter(Boolean);
}
function readCrashReports({ home = homedir(), limit = 3, bytes = 8192 } = {}) {
  const out = [];
  for (const name of ['汇作AI', 'BaishangAI', 'baishang-electron-v1']) {
    const dir = join(home, 'Library', 'Logs', name);
    if (!existsSync(dir)) continue;
    for (const f of recentFiles(dir, /^crash-.*\.log$/u, limit))
      out.push({ file: f.split('/').pop(), head: tryRead(() => readFileSync(f, 'utf8').slice(0, bytes)
        .split('--- error ---', 1)[0].split(/\r?\n/u)
        .filter(line => /^(?:time: \d{4}-\d{2}-\d{2}T[0-9:.]+Z|source: (?:host|web-boot|renderer|main)|phase: (?:startup|running)|(?:platform|electron|node|locale|shell pid): [A-Za-z0-9_. -]{1,80})$/u.test(line))
        .join('\n'), '') });
  }
  return out.slice(0, limit);
}
async function withTimeout(promise, ms) {
  let timer; try { return await Promise.race([promise, new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('TIMEOUT'), { code: 'TIMEOUT' })), ms); })]); }
  finally { clearTimeout(timer); }
}

/**
 * Collect one diagnostics bundle. Every section is optional and fails alone; the bundle is redacted as a whole.
 * deps: {userData, records, journal, readiness, resourcesRoot, sessionHandle, agent, recentSessions, home, now}
 */
export async function collectDiagnostics(deps = {}) {
  const { userData, records, journal, readiness, agent, home = homedir(), now = () => new Date() } = deps;
  const resourcesRoot = deps.resourcesRoot ?? defaultResourcesRoot();
  const session = agent?.session;
  const handle = typeof deps.sessionHandle === 'function' ? deps.sessionHandle(session?.id) : null;
  const events = tryRead(() => session?.snapshotEvents?.() ?? session?.events ?? [], []);
  const current = handle && records?.get ? tryRead(() => summarizeTaskRecord(records.get(handle))) : null;
  const recordDir = userData ? join(userData, 'agent-host', 'task-records') : null;
  const others = recordDir ? recentFiles(recordDir, /^[0-9a-f]{16}\.json$/u, (deps.recentSessions ?? 5) + 1)
    .filter(f => !handle || !f.endsWith(handle + '.json')).slice(0, deps.recentSessions ?? 5)
    .map(f => tryRead(() => summarizeTaskRecord(JSON.parse(readFileSync(f, 'utf8'))))) : [];
  const readinessResults = {};
  for (const pipeline of ['edit', 'generation']) {
    readinessResults[pipeline] = typeof readiness?.last === 'function'
      ? await withTimeout(Promise.resolve().then(() => readiness.last({ pipeline })), 2000).catch(e => ({ unavailable: code(e?.code) ?? 'UNREADABLE' }))
      : { unavailable: 'SERVICE_UNAVAILABLE' };
  }
  const bundle = {
    schema: DIAGNOSTICS_SCHEMA, exportedAt: now().toISOString(),
    build: readBuild(resourcesRoot), system: userData ? readSystem(userData) : null,
    session: { handle, eventCount: Array.isArray(events) ? events.length : 0, events: summarizeEvents(events) },
    tasks: { current, recent: others },
    readiness: readinessResults,
    sameTaskRepairs: journal?.read ? journal.read({ limit: 300 }) : [],
    telemetry: userData ? readTelemetry(userData) : [],
    crashReports: readCrashReports({ home }),
    excluded: ['credentials and keys', 'message and prompt text', 'tool arguments', 'file contents and media', 'paths above the home folder'],
  };
  return shrink(redact(bundle, { home }));
}
function shrink(bundle) {
  const size = b => Buffer.byteLength(JSON.stringify(b));
  for (const step of [b => { b.telemetry = b.telemetry.slice(-500); }, b => { b.session.events = b.session.events.slice(-150); },
    b => { b.tasks.recent = b.tasks.recent.slice(0, 2); }, b => { b.crashReports = []; }]) {
    if (size(bundle) <= MAX_BYTES) break; step(bundle); bundle.truncated = true;
  }
  return bundle;
}

/** Write the bundle as one 0600 JSON file in ~/Downloads, or <userData>/diagnostics when Downloads is unavailable. */
export function writeDiagnostics(bundle, { userData, home = homedir(), now = () => new Date() } = {}) {
  const text = JSON.stringify(bundle, null, 1) + '\n', bytes = Buffer.from(text);
  const stamp = now().toISOString().replace(/[-:]/gu, '').replace(/\..*$/u, '').replace('T', '-');
  const build = String(bundle?.build?.runtime?.buildId ?? bundle?.build?.releaseInfo?.buildId ?? 'unknown').replace(/[^A-Za-z0-9._-]/gu, '').slice(-40) || 'unknown';
  const name = `huizuo-diagnostics-${build}-${stamp}.json`;
  const dirs = [join(home, 'Downloads'), ...(userData ? [join(userData, 'diagnostics')] : [])];
  let lastError;
  for (const dir of dirs) {
    try { mkdirSync(dir, { recursive: true, mode: 0o700 }); const path = join(dir, name); writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
      return { path, displayPath: path.startsWith(home) ? '~' + path.slice(home.length) : path, bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex') }; }
    catch (error) { lastError = error; }
  }
  throw Object.assign(new Error('DIAGNOSTICS_WRITE_FAILED'), { code: 'DIAGNOSTICS_WRITE_FAILED', cause: lastError });
}

/** Register the `/diagnostics` command. It runs without the model and never fails Host startup. */
export function registerDiagnosticsExport(ctx, deps = {}) {
  const handler = async invocation => {
    try {
      invocation?.signal?.throwIfAborted?.();
      const bundle = await collectDiagnostics({ ...deps, agent: invocation?.agent, readiness: deps.readiness ?? tryRead(() => ctx.get?.('baishangReadiness'), null) });
      const written = writeDiagnostics(bundle, deps);
      return { kind: 'success', text: `诊断信息已导出：${written.displayPath}（${Math.ceil(written.bytes / 1024)} KB，校验 ${written.sha256.slice(0, 12)}）。`
        + '包含版本与热修标识、系统、任务步骤与错误码、近期事件、就绪检查和同一任务修复记录；不含密钥、对话原文和素材。可将此文件发给技术支持。' };
    } catch (error) {
      return { kind: 'error', text: `诊断信息导出失败（${code(error?.code) ?? 'DIAGNOSTICS_FAILED'}）。原任务和记录未受影响。` };
    }
  };
  const register = c => c.commands.register({ name: DIAGNOSTICS_COMMAND, description: DIAGNOSTICS_DESCRIPTION, recordInput: false, handler });
  try {
    if (typeof ctx?.inject === 'function') {
      ctx.inject(['commands'], c => { const dispose = register(c); c.effect?.(() => () => { try { dispose?.(); } catch { /* closing */ } }, 'diagnostics export command'); });
      return true;
    }
    if (typeof ctx?.commands?.register === 'function') { const dispose = register(ctx); ctx.effect?.(() => () => dispose?.(), 'diagnostics export command'); return true; }
  } catch { /* diagnostics never break Host startup */ }
  return false;
}
