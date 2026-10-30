// R69 / UR-10 (chat C, R69-PAID-PATH-CONTRACT.md §3.4): size limits are fitted when the plan is made, never refused.
// Pure helpers in a non-hot file; the hot files (task-settings.mjs, pipelines.mjs, multi-source.mjs, readiness) call
// them instead of refusing. Every split is listed as an adaptation for the run report.
import { createHash } from 'node:crypto';

export const READINESS_ROLE_BATCH = 8;
export const SELECTION_GOAL_LIMIT = 4096;
export const SNAPSHOT_CORE_BYTES = 65536;
export const SNAPSHOT_PART_BYTES = 1048576;
export const SOURCE_BATCH = 16;
/** The folder-listing limit: a 人设 folder may hold up to this many sources (was 16); they are prepared in groups. */
export const MAX_SOURCES = 99;

const fail = (code, message) => { throw Object.assign(new Error(code + ': ' + message), { code, status: 409, retryable: false }); };
const roleKey = name => String(name).normalize('NFKC').trim().toLowerCase();
/** Canonical JSON: sorted keys, no whitespace; the parts are addressed by its sha256. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}
const sha256 = text => createHash('sha256').update(text).digest('hex');
const chunks = (list, size) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };

/** Readiness checks ≤ 8 roles at a time: unique by NFKC + lower case, order kept, none dropped. */
export function batchReadinessRoles(roles, max = READINESS_ROLE_BATCH) {
  if (!Array.isArray(roles) || roles.some(role => typeof role !== 'string' || !role.trim())) fail('READINESS_ROLES_INVALID', '角色名称格式无效');
  if (!Number.isSafeInteger(max) || max < 1) fail('READINESS_ROLES_INVALID', 'max');
  const seen = new Set(), unique = [];
  for (const role of roles) { const key = roleKey(role); if (!seen.has(key)) { seen.add(key); unique.push(role); } }
  return chunks(unique, max);
}

/**
 * The selection goal: the member's own text is never cut. The persona goes in its own field. Only when the member's
 * text alone exceeds the engine limit is it sent as ordered parts (each ≤ limit, split at a sentence end when possible).
 * → { selectionGoal, selectionGoalParts?, personaContext, adaptations }
 */
export function splitSelectionGoal({ memberText, persona = '', extra = '' } = {}, limit = SELECTION_GOAL_LIMIT) {
  if (typeof memberText !== 'string' || !memberText.trim()) fail('SELECTION_GOAL_INVALID', '缺少成员的剪辑要求');
  if (!Number.isSafeInteger(limit) || limit < 64) fail('SELECTION_GOAL_INVALID', 'limit');
  const personaContext = [persona, extra].filter(text => typeof text === 'string' && text.trim()).join('\n');
  const chars = [...memberText];
  if (chars.length <= limit) return { selectionGoal: memberText, personaContext, adaptations: [] };
  const parts = [];
  let rest = chars;
  while (rest.length > limit) {
    let cut = limit;
    for (let i = limit; i > limit / 2; i--) if (/[。！？!?；;\n]/u.test(rest[i - 1])) { cut = i; break; }
    parts.push(rest.slice(0, cut).join(''));
    rest = rest.slice(cut);
  }
  if (rest.length) parts.push(rest.join(''));
  if (parts.join('') !== memberText) fail('PLAN_FIT_INVARIANT', 'selection goal split');
  return { selectionGoal: parts[0], selectionGoalParts: parts, personaContext,
    adaptations: [{ subject: 'selectionGoal', kind: 'size', reasons: ['SELECTION_GOAL_SPLIT'], from: chars.length, to: parts.length }] };
}

/**
 * A task-settings snapshot over 64 KB keeps a core ≤ 64 KB; the largest sub-objects move to content-addressed parts
 * (sha256 of their canonical JSON, each ≤ 1 MiB) and the core refers to them as { $part: sha256 }. Nothing is dropped:
 * joinTaskSnapshot(core, parts) gives the original back, and every part is verifiable by its sha256.
 * → { core, parts: { [sha256]: object }, adaptations }
 */
export function splitTaskSnapshot(body, { maxCoreBytes = SNAPSHOT_CORE_BYTES, maxPartBytes = SNAPSHOT_PART_BYTES } = {}) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) fail('TASK_SETTINGS_INVALID', '任务设置格式无效');
  const size = value => Buffer.byteLength(canonicalJson(value));
  if (size(body) <= maxCoreBytes) return { core: body, parts: {}, adaptations: [] };
  const core = structuredClone(body), parts = {};
  // Candidates: every object or array below the top level, largest first; a part never holds another part's parent.
  const candidates = [];
  const visit = (value, path) => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (child !== null && typeof child === 'object') { candidates.push({ path: [...path, key], bytes: size(child) }); visit(child, [...path, key]); }
    }
  };
  visit(core, []);
  candidates.sort((a, b) => b.bytes - a.bytes || a.path.join('/').localeCompare(b.path.join('/')));
  const at = path => path.slice(0, -1).reduce((node, key) => node?.[key], core);
  for (const candidate of candidates) {
    if (size(core) <= maxCoreBytes) break;
    const parent = at(candidate.path), key = candidate.path.at(-1);
    const value = parent?.[key];
    if (value === null || typeof value !== 'object' || value.$part !== undefined) continue;
    if (candidate.bytes > maxPartBytes) continue;   // a deeper, smaller part is taken instead
    const text = canonicalJson(value), digest = sha256(text);
    parts[digest] = JSON.parse(text);
    parent[key] = { $part: digest };
  }
  if (size(core) > maxCoreBytes) fail('TASK_SETTINGS_UNFITTABLE', '任务设置无法拆分到上限以内');
  return { core, parts, adaptations: [{ subject: 'settingsSnapshot', kind: 'size', reasons: ['SNAPSHOT_SPLIT'], from: size(body), to: Object.keys(parts).length }] };
}
/** The original snapshot from its core and parts; every part must match its sha256. */
export function joinTaskSnapshot(core, parts = {}) {
  const join = value => {
    if (value === null || typeof value !== 'object') return value;
    if (!Array.isArray(value) && Object.keys(value).length === 1 && typeof value.$part === 'string') {
      const part = parts[value.$part];
      if (part === undefined || sha256(canonicalJson(part)) !== value.$part) fail('TASK_SETTINGS_PART_MISSING', '任务设置分段缺失或不一致');
      return join(structuredClone(part));
    }
    if (Array.isArray(value)) return value.map(join);
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, join(child)]));
  };
  return join(core);
}

/** Sources of a folder, in file-name order, up to MAX_SOURCES, prepared in groups of ≤ 16. */
export function sourceBatches(paths, size = SOURCE_BATCH) {
  if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || !path)) fail('SOURCE_LIST_INVALID', '素材列表格式无效');
  const ordered = [...new Set(paths)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).slice(0, MAX_SOURCES);
  return chunks(ordered, size);
}
