#!/usr/bin/env node
// R71 / PRD v0.2 R6 — every refusal on the start, resume and delivery paths says why (chat A).
//
//   node tools/r6-reasons-check.mjs [--root <tree>] [--json] [--inventory]
//
// It scans the emit sites on those paths (Host pipelines, readiness, the Engine, local media, delivery results), then
// checks every code it finds against chat A's sources:
//   C1  the code has specific agent-facing text: chat A's catalog (error-catalog.mjs), the Engine's own message, a
//       message written at every site, or a message composed from the code's words; never the generic fallback
//       「操作未完成，请查看当前任务状态和错误码。」, a family fallback or the code itself;
//   C2  the code has a member reason that is not GENERIC (member-reasons.mjs, evaluated from source);
//   C3  the catalog declares its execution state (executionOf: NOT_STARTED, UNKNOWN or BY_SITE);
//   C4  each refusal R6 names (REQUIRED_R6) has a full entry (field, expected, hint, state) and its own member reason;
//   C5  through tool-errors.mjs, no path code reaches the agent as generic text (returned, thrown, Host attention);
//   C6  ... and a specific owner text is never replaced on any of those three ways;
//   C0  every file in PATHS exists and at least 300 codes are found (a moved file must not make the check pass).
// C2 is the GENERIC guard (every family has a default, so it fires only for a code outside every family); C3 checks
// that a declaration exists and that no site contradicts it (BY_SITE is a declaration: the site must state the state).
// `sites` lists, per owner, the emit sites that throw a bare code; it is information for chats B, C, D and E, not a
// failure. Offline and read-only: it reads sources and imports only chat A's modules.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'huizuo-r6-reasons-check.v1';
export const ENGINE_GENERIC = '操作未完成，请查看当前任务状态和错误码。';

/** The start, resume and delivery paths (PRD v0.2 §5, §6), by owner. Directories are scanned one level deep. */
export const PATHS = Object.freeze([
  { owner: 'C', family: 'agent', files: ['app/agent-host/lib/pipelines.mjs', 'app/agent-host/lib/index.mjs', 'app/agent-host/lib/task-record.mjs',
    'app/agent-host/lib/same-task.mjs', 'app/agent-host/lib/multi-source.mjs', 'app/agent-host/lib/loop-guard.mjs'] },
  { owner: 'B', family: 'host', files: ['app/readiness.mjs'] },
  { owner: 'E', family: 'video', files: ['packages/settings/video-settings/src/engine.ts', 'packages/settings/video-settings/src/dialogue.ts',
    'packages/settings/video-settings/src/validation.ts', 'packages/settings/video-settings/src/store.ts'] },
  { owner: 'E', family: 'local', files: ['app/video-settings.mjs', 'app/input/packages/dsh-local-media-drawing/video-settings.mjs'] },
  { owner: 'D', family: 'delivery', files: ['app/input/packages/dsh-delivery-results/lib/work-store.js', 'app/input/packages/dsh-delivery-results/lib/work-service.js',
    'app/input/packages/dsh-delivery-results/lib/work-tool-binding.js', 'app/input/packages/dsh-delivery-results/lib/auto-delivery.js',
    'app/input/packages/dsh-delivery-results/lib/durable-work-delivery.js', 'app/input/packages/dsh-delivery-results/lib/render-receipt.js',
    'app/input/packages/dsh-delivery-results/lib/production-record.js', 'app/input/packages/dsh-delivery-results/lib/delivery-file-results.js',
    'app/input/packages/dsh-delivery-results/lib/cover-revision.js', 'app/input/packages/dsh-delivery-results/lib/generation-status.js'] },
]);

const CODE = '[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+';
/** Emit shapes. Each yields the code; the statement around it is read for a message and an execution state. */
const EMITTERS = [
  ['fail', new RegExp(`\\bfail\\(\\s*['"](${CODE})['"]`, 'gu')],
  ['failed', new RegExp(`\\bfailed\\(\\s*['"](${CODE})['"]`, 'gu')],
  ['Rejected', new RegExp(`\\bnew\\s+Rejected\\(\\s*['"](${CODE})['"]`, 'gu')],
  ['bindingError', new RegExp(`\\bbindingError\\(\\s*['"](${CODE})['"]`, 'gu')],
  ['error', new RegExp(`(?<![.\\w])error\\(\\s*['"](${CODE})['"]`, 'gu')],
  ['Error(code)', new RegExp(`new\\s+Error\\(\\s*['"](${CODE})['"]\\s*\\)`, 'gu')],
  ['code:', new RegExp(`\\bcode\\s*:\\s*['"](${CODE})['"]`, 'gu')],
  ['stopError', new RegExp(`\\bstopError\\s*=\\s*['"](${CODE})['"]`, 'gu')],
  ['item', new RegExp(`\\bitem\\([^)]{0,80}?,\\s*['"](${CODE})['"]\\s*\\)`, 'gu')],
];
/** A bare reject() in dialogue.ts throws DIALOGUE_PLAN_INVALID (its only code). */
const BARE = [['dialogue.ts', /\breject\(\s*\)/gu, 'DIALOGUE_PLAN_INVALID']];

const cjk = s => /[一-鿿]/u.test(s);
const lineOf = (text, index) => text.slice(0, index).split('\n').length;
function statement(text, index) {
  // The statement around the match: back to the previous ';' or '{' at depth 0 of this line run, forward to ';' or a
  // newline that closes the call. Bounded to 600 characters either way; good enough for a literal message and execution.
  const start = Math.max(0, text.lastIndexOf('\n', Math.max(0, index - 1)) - 0);
  let end = text.indexOf('\n', index); if (end < 0) end = text.length;
  return text.slice(start, Math.min(end, index + 600));
}
function literalMessage(snippet, code) {
  // The first CJK string literal in the statement that is not a hint, an expected or a comment.
  const rx = /(hint|expected|next|note)?\s*:?\s*(['"`])((?:\\.|(?!\2)[^\\\n])*)\2/gu;
  for (const m of snippet.matchAll(rx)) if (!m[1] && cjk(m[3]) && m[3] !== code) return m[3].replace(/\\u([0-9a-fA-F]{4})/gu, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return null;
}

/** Scan the paths under `root`. Returns [{ code, owner, family, file, line, emitter, siteMessage, siteExecution }]. */
export function scanSites(root, missing = []) {
  const out = [];
  for (const group of PATHS) for (const rel of group.files) {
    const path = join(root, rel);
    if (!existsSync(path)) { missing.push(rel); continue; }
    const text = readFileSync(path, 'utf8');
    const seen = new Set();
    const add = (code, index, emitter) => {
      const key = `${lineOf(text, index)}:${code}`; if (seen.has(key)) return; seen.add(key);   // one row per code and line
      const snippet = statement(text, index);
      out.push({ code, owner: group.owner, family: group.family, file: rel, line: lineOf(text, index), emitter,
        siteMessage: literalMessage(snippet, code), siteExecution: (snippet.match(/execution\s*:\s*\{\s*state\s*:\s*['"](NOT_STARTED|UNKNOWN|DONE)['"]/u) ?? [])[1] ?? null });
    };
    for (const [emitter, rx] of EMITTERS) for (const m of text.matchAll(rx)) {
      // `code:'X'` inside a comparison list or an allow-list is not an emit site.
      if (emitter === 'code:' && /===|!==|includes\(|has\(/u.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
      add(m[1], m.index, emitter);
    }
    for (const [suffix, rx, code] of BARE) if (rel.endsWith(suffix)) for (const m of text.matchAll(rx)) add(code, m.index, 'reject()');
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.code.localeCompare(b.code));
}

/** The Engine's own member-facing messages (validation.ts errorMessages, coverFailures and special branches). */
export function engineMessages(root) {
  const path = join(root, 'packages/settings/video-settings/src/validation.ts');
  const out = new Map();
  if (!existsSync(path)) return out;
  const text = readFileSync(path, 'utf8');
  const body = (name) => { const i = text.indexOf(name); if (i < 0) return ''; const open = text.indexOf('{', i); let d = 0;
    for (let j = open; j < text.length; j++) { if (text[j] === '{') d++; else if (text[j] === '}' && --d === 0) return text.slice(open, j + 1); } return ''; };
  for (const block of [body('export const errorMessages'), body('Object.assign(errorMessages,')])
    for (const m of block.matchAll(/["']?([A-Z][A-Z0-9_]+)["']?\s*:\s*(["'])((?:\\.|(?!\2).)*)\2/gu)) out.set(m[1], m[3]);
  for (const m of body('const coverFailures').matchAll(/([A-Z][A-Z0-9_]+)\s*:\s*\[[^\]]*?,[^\]]*?,\s*'([^']+)'\]/gu)) out.set(m[1], m[2]);
  // Codes with their own branch in safeError (a message composed from facts).
  for (const code of ['EDIT_INGEST_CLOCK_INVALID', 'FONT_MISSING_GLYPHS', 'EDIT_COLOR_ORIGINAL_ONLY']) if (!out.has(code)) out.set(code, '(safeError branch)');
  if (/code === "DIALOGUE_PLAN_INVALID"|code === 'DIALOGUE_PLAN_INVALID'/u.test(text) && !out.has('DIALOGUE_PLAN_INVALID')) out.set('DIALOGUE_PLAN_INVALID', '(safeError branch)');
  return out;
}

async function load(root, rel) { return import(pathToFileURL(join(root, rel)).href); }

/** The refusals PRD v0.2 R6 names (kickoff A2). Each must have a full R6 entry and its own member reason. */
export const REQUIRED_R6 = Object.freeze(['TASK_READINESS_UNVERIFIED', 'TASK_RECORD_UNAVAILABLE', 'DIALOGUE_PLAN_INVALID', 'SELECTION_PLAN_INVALID',
  'SELECTION_CROSSES_WORD', 'COVER_TITLE_REQUIRED', 'PLATFORM_COPY_REQUIRED']);
const STATES = ['NOT_STARTED', 'UNKNOWN', 'BY_SITE'];

/**
 * Evaluate every path code against chat A's sources under `root`:
 *   C1_GENERIC_TEXT     no specific text: no catalog, Engine or site message, and no composed message (unknown words);
 *   C2_NO_MEMBER_REASON the member reason is GENERIC;
 *   C3_NO_EXECUTION_STATE the catalog declares no execution state for the code;
 *   C4_R6_ENTRY         a REQUIRED_R6 code lacks its entry (message, field, expected, hint, declared state) or its reason;
 *   C5_RUNTIME_GENERIC  through tool-errors.mjs, the code still reaches the agent as a generic text (returned or thrown).
 * `sites` is informational: per owner, the emit sites that throw a bare code (its message is the code itself).
 */
export async function evaluate(root) {
  const missingFiles = [];
  const sites = scanSites(root, missingFiles);
  const catalog = await load(root, 'app/agent-host/lib/error-catalog.mjs');
  const reasons = await load(root, 'app/agent-host/lib/member-reasons.mjs');
  const tools = await load(root, 'app/agent-host/lib/tool-errors.mjs');
  const generatedPath = join(root, 'app/agent-host/lib/error-catalog.generated.json');
  const generated = existsSync(generatedPath) ? JSON.parse(readFileSync(generatedPath, 'utf8')) : { families: {} };
  const engine = engineMessages(root);
  const R6 = catalog.R6_CODES ?? {};
  const OWN = { ...(catalog.HOST_HINTS ?? {}), ...R6, ...(catalog.OWNED_CODES ?? {}) };
  const compose = typeof catalog.composeCodeMessage === 'function' ? catalog.composeCodeMessage : () => null;
  const unknownWords = typeof catalog.unknownCodeWords === 'function' ? catalog.unknownCodeWords : code => code.split('_');
  const executionOf = typeof catalog.executionOf === 'function' ? catalog.executionOf : () => null;
  const FALLBACKS = new Set([ENGINE_GENERIC, ...(catalog.GENERIC_MESSAGES ?? []), ...Object.values(catalog.FAMILY_FALLBACK_MESSAGE ?? {})]);
  const generic = m => typeof m !== 'string' || !cjk(m) || FALLBACKS.has(m.trim());
  const byCode = new Map();
  for (const s of sites) { if (!byCode.has(s.code)) byCode.set(s.code, []); byCode.get(s.code).push(s); }
  for (const code of REQUIRED_R6) if (!byCode.has(code)) byCode.set(code, []);
  const rows = [], findings = [];
  for (const [code, list] of [...byCode].sort(([a], [b]) => a.localeCompare(b))) {
    const families = [...new Set([...list.map(s => s.family), ...Object.entries(generated.families ?? {}).filter(([, cs]) => Object.hasOwn(cs, code)).map(([f]) => f)])].sort();
    const own = OWN[code]?.message, fromEngine = engine.get(code), composed = compose(code);
    const bare = list.filter(s => !s.siteMessage);
    let agentMessage = null, agentSource = 'generic';
    if (own && !generic(own)) { agentMessage = own; agentSource = 'catalog'; }
    else if (fromEngine && !generic(fromEngine) && bare.every(s => s.family === 'video' || s.family === 'local')) { agentMessage = fromEngine; agentSource = 'engine'; }
    else if (list.length && !bare.length) { agentMessage = list[0].siteMessage; agentSource = 'site'; }
    else if (composed) { agentMessage = composed; agentSource = 'composed'; }
    const reasonId = reasons.ruleReason(code, families), reason = reasons.REASONS[reasonId];
    const execution = executionOf(code);
    const f = [];
    if (agentSource === 'generic') f.push('C1_GENERIC_TEXT');
    if (!reason || reasonId === (reasons.FALLBACK ?? 'GENERIC')) f.push('C2_NO_MEMBER_REASON');
    if (!STATES.includes(execution)) f.push('C3_NO_EXECUTION_STATE');
    // A site that states the opposite of the declaration (NOT_STARTED on a code whose own words say UNKNOWN, or UNKNOWN
    // on a code declared NOT_STARTED) is a contradiction one of the two must fix.
    else if (list.some(s => s.siteExecution && s.siteExecution !== 'DONE' && execution !== 'BY_SITE' && s.siteExecution !== execution)) f.push('C3_EXECUTION_CONTRADICTION');
    if (REQUIRED_R6.includes(code)) {
      const e = R6[code];
      const ok = e && cjk(e.message ?? '') && typeof e.field === 'string' && e.field && cjk(e.expected ?? '') && cjk(e.hint ?? '') && STATES.includes(e.execution)
        && (e.execution !== 'NOT_STARTED' || e.retryable === true) && (!e.fill || e.execution !== 'NOT_STARTED' || cjk(e.notStartedHint ?? ''))
        && !['APP_PROBLEM', 'GENERIC', 'INPUT_UNSUPPORTED', 'EDIT_NOT_DONE'].includes(reasonId);
      if (!ok) f.push('C4_R6_ENTRY');
    }
    // C5: what the agent actually receives, for a returned failure and for a thrown one, when the owner's text is generic.
    const familyTool = { video: 'video_settings', local: 'video_settings', delivery: 'video_cards', agent: 'produce_video', host: 'produce_video' }[families[0]] ?? 'produce_video';
    const returned = { ok: false, error: { code, message: ENGINE_GENERIC, retryable: false, hint: '核对当前任务和素材；保留原操作标识及错误记录。' } };
    const outA = JSON.parse(tools.normalizeToolResult({ tool: familyTool, args: {}, result: { isError: false, value: returned, text: JSON.stringify(returned) } }).text).error;
    const outB = JSON.parse(tools.normalizeToolResult({ tool: familyTool, args: {}, result: { isError: true, text: `Error: ${code}`, error: { info: { code } } } }).text).error;
    const ctx = tools.errorContext({ code, message: code });
    const attentionMessage = ctx.message ?? code;   // Host attention(): { message: r.message, ...errorContext(r) }
    if ([outA.message, outB.message, attentionMessage].some(m => generic(m) || m === code)) f.push('C5_RUNTIME_GENERIC');
    // C6: a specific owner text is never replaced (returned, thrown with only { code } in `info`, Host attention).
    const SPECIFIC = '素材第 3 段的结束时间超出了素材时长。';
    const keepA = JSON.parse(tools.normalizeToolResult({ tool: familyTool, args: {}, result: { isError: false, value: { ok: false, error: { code, message: SPECIFIC } } } }).text).error.message;
    const keepB = JSON.parse(tools.normalizeToolResult({ tool: familyTool, args: {}, result: { isError: true, text: `Error: ${SPECIFIC}`, error: { info: { code } } } }).text).error.message;
    const keepC = tools.errorContext({ code, message: SPECIFIC }).message;
    if (keepA !== SPECIFIC || keepB !== SPECIFIC || keepC !== undefined) f.push('C6_SPECIFIC_TEXT_LOST');
    rows.push({ code, owners: [...new Set(list.map(s => s.owner))].sort(), families, sites: list.map(s => `${s.file}:${s.line}`),
      agentMessage, agentSource, ...(agentSource === 'generic' ? { unknownWords: unknownWords(code) } : {}), reasonId, reasonText: reason?.text ?? null,
      execution, r6: Object.hasOwn(R6, code), runtime: { returned: outA.message, thrown: outB.message, attention: attentionMessage }, findings: f });
    for (const id of f) findings.push({ id, code });
  }
  const bareSites = sites.filter(s => !s.siteMessage && !['code:', 'item'].includes(s.emitter) && s.family !== 'video')
    .map(s => ({ owner: s.owner, code: s.code, file: s.file, line: s.line }));
  for (const rel of missingFiles) findings.push({ id: 'C0_PATH_FILE_MISSING', code: rel });
  if (rows.length < 300) findings.push({ id: 'C0_TOO_FEW_CODES', code: String(rows.length) });
  const count = id => findings.filter(x => x.id === id).length;
  return { schema: SCHEMA, codes: rows, findings, sites: bareSites, counts: {
    codes: rows.length, emitSites: sites.length, C0: count('C0_PATH_FILE_MISSING') + count('C0_TOO_FEW_CODES'), C1_GENERIC_TEXT: count('C1_GENERIC_TEXT'), C2_NO_MEMBER_REASON: count('C2_NO_MEMBER_REASON'),
    C3_NO_EXECUTION_STATE: count('C3_NO_EXECUTION_STATE'), C4_R6_ENTRY: count('C4_R6_ENTRY'), C5_RUNTIME_GENERIC: count('C5_RUNTIME_GENERIC'),
    C3_EXECUTION_CONTRADICTION: count('C3_EXECUTION_CONTRADICTION'), C6_SPECIFIC_TEXT_LOST: count('C6_SPECIFIC_TEXT_LOST'),
    bareCodeSites: bareSites.length,
    bySource: Object.fromEntries(['catalog', 'engine', 'site', 'composed', 'generic'].map(k => [k, rows.filter(r => r.agentSource === k).length])) } };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const root = at >= 0 ? args[at + 1] : join(dirname(fileURLToPath(import.meta.url)), '..');
  const result = await evaluate(root);
  if (args.includes('--inventory') || args.includes('--json')) process.stdout.write(JSON.stringify(result, null, 1) + '\n');
  else {
    for (const r of result.codes.filter(r => r.findings.length)) console.log(`${r.findings.join(',')}  ${r.code}  [${r.owners}]  ${r.sites.slice(0, 3).join(' ')}${r.unknownWords?.length ? '  unknown words: ' + r.unknownWords.join(' ') : ''}`);
    console.log(JSON.stringify(result.counts));
  }
  process.exitCode = result.findings.length ? 1 : 0;
}
