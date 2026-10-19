// Visibility and 定时 for the Host `publish` pipeline (chat C, C-6; INTERFACE-PB09-AG01 v0.3 §2, §2.1).
// The agent chooses a short per-platform choice from the conversation; the Host checks it against what each platform
// offers, freezes it into the exact manifest mode, writes that into a new manifest file next to the work's manifest,
// and asserts the same exact mode to the publish tool. Nothing is substituted: an unsupported choice is refused with a
// code before any card or publish call. Nothing said = no choice = the manifest as rendered (immediate, public).
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const VISIBILITY = Object.freeze(['PUBLIC', 'ONLY_SELF']);
export const SCHEDULE = Object.freeze(['IMMEDIATE', 'IN_24_HOURS', 'IN_ONE_MONTH']);
/** What each platform offers (v0.3 §2.1): 定时 only on WeChat Channels; 仅自己可见 only on Douyin and Kuaishou. */
export const OFFERED = Object.freeze({
  douyin: Object.freeze({ visibility: ['PUBLIC', 'ONLY_SELF'], schedule: ['IMMEDIATE'] }),
  kuaishou: Object.freeze({ visibility: ['PUBLIC', 'ONLY_SELF'], schedule: ['IMMEDIATE'] }),
  wechat_channels: Object.freeze({ visibility: ['PUBLIC'], schedule: ['IMMEDIATE', 'IN_24_HOURS', 'IN_ONE_MONTH'] }),
});
const PF_CN = { douyin: '抖音', wechat_channels: '视频号', kuaishou: '快手' };
const MODE_FIELDS = ['schedule', 'visibility', 'schedule_policy', 'schedule_frozen_at'];
const DAY_POLICY = 'TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI';
const MONTH_POLICY = 'ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI';
const SH = 8 * 60 * 60 * 1000;

/** The model-facing schema of `publicationModes` (v0.3 §2, word for word). */
export const CHOICE_SCHEMA = Object.freeze({
  type: 'object',
  description: '可选。只在用户说过时填：每个平台 {visibility: PUBLIC|ONLY_SELF, schedule: IMMEDIATE|IN_24_HOURS|IN_ONE_MONTH}。仅自己可见只有抖音、快手；定时只有视频号。没说就不要填（立即、公开）。发布摘要会显示具体方式；授权以当前对话确认、有效的记住授权及撤销状态为准。',
  additionalProperties: { type: 'object', additionalProperties: false, properties: { visibility: { type: 'string', enum: [...VISIBILITY] }, schedule: { type: 'string', enum: [...SCHEDULE] } } },
});

const refuse = (code, message) => ({ error: { code, message, field: 'publicationModes', retryable: false } });
export const isDefaultChoice = c => !c || ((c.visibility ?? 'PUBLIC') === 'PUBLIC' && (c.schedule ?? 'IMMEDIATE') === 'IMMEDIATE');
export const choiceDigest = c => JSON.stringify({ visibility: c?.visibility ?? 'PUBLIC', schedule: c?.schedule ?? 'IMMEDIATE' });

/** Check the agent's choices against the platforms of this call and what each offers. Pure; never changes a value. */
export function validateChoices(modes, platforms) {
  if (modes === undefined) return { modes: undefined };
  if (modes === null || typeof modes !== 'object' || Array.isArray(modes)) return refuse('PUBLICATION_MODE_INVALID', '发布方式格式不对。');
  for (const [pf, c] of Object.entries(modes)) {
    if (!OFFERED[pf]) return refuse('PUBLICATION_MODE_INVALID', `不支持的平台：${pf}。`);
    if (!platforms.includes(pf)) return refuse('PUBLICATION_MODE_INVALID', `${PF_CN[pf]}不在这次要发布的平台里，不能单独设置发布方式。`);
    if (c === null || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).some(k => !['visibility', 'schedule'].includes(k))) return refuse('PUBLICATION_MODE_INVALID', `${PF_CN[pf]}的发布方式格式不对。`);
    if (c.visibility !== undefined && !VISIBILITY.includes(c.visibility)) return refuse('PUBLICATION_MODE_INVALID', `${PF_CN[pf]}的可见范围无效：${c.visibility}。`);
    if (c.schedule !== undefined && !SCHEDULE.includes(c.schedule)) return refuse('PUBLICATION_MODE_INVALID', `${PF_CN[pf]}的发布时间无效：${c.schedule}。`);
    if (c.schedule !== undefined && !OFFERED[pf].schedule.includes(c.schedule)) return refuse('PUBLISH_SCHEDULE_NOT_OFFERED', `${PF_CN[pf]}不提供定时发布；请告诉用户，并问是立即发布还是改到视频号定时。`);
    if (c.visibility !== undefined && !OFFERED[pf].visibility.includes(c.visibility)) return refuse('PUBLICATION_MODE_INVALID', `${PF_CN[pf]}不提供“仅自己可见”；请告诉用户，并问要不要公开发布。`);
  }
  return { modes };
}

// ---- freezing (v0.3 §2.1: 24 h rounds up to the whole minute; one calendar month preserves the installed publisher freezing rule; Asia/Shanghai) ----
// Mirrors chat A's lib/publication-mode.js; when the installed publish package exports publicationModeFromChoice,
// that is used instead, and its own normalize/implemented checks always run on the result.
const shanghaiIso = ms => new Date(ms + SH).toISOString().replace(/\.\d{3}Z$/, '+08:00');
function freeze24(nowMs) {
  const frozen = Math.floor(nowMs / 1000) * 1000;
  return { schedule: shanghaiIso(Math.ceil((frozen + 24 * 3600_000) / 60_000) * 60_000), schedule_policy: DAY_POLICY, schedule_frozen_at: shanghaiIso(frozen) };
}
function freezeMonth(nowMs) {
  const frozen = Math.floor(nowMs / 1000) * 1000;
  const local = new Date(frozen + SH); const day = local.getUTCDate();
  local.setUTCDate(1); local.setUTCMonth(local.getUTCMonth() + 1);
  const end = new Date(local); end.setUTCMonth(end.getUTCMonth() + 1, 0);
  local.setUTCDate(Math.min(day, end.getUTCDate()));
  return { schedule: shanghaiIso(local.getTime() - SH), schedule_policy: MONTH_POLICY, schedule_frozen_at: shanghaiIso(frozen) };
}
export function freezeChoice(platform, choice, { now = Date.now(), lib = null } = {}) {
  let mode;
  if (typeof lib?.publicationModeFromChoice === 'function') mode = lib.publicationModeFromChoice(platform, choice, { now: new Date(now) });
  else {
    const s = choice?.schedule ?? 'IMMEDIATE';
    mode = s === 'IN_24_HOURS' ? freeze24(now) : s === 'IN_ONE_MONTH' ? freezeMonth(now) : { schedule: 'IMMEDIATE' };
    if (choice?.visibility) mode.visibility = choice.visibility;
  }
  // The publish package's own checks run on the exact mode before anything is written (codes reach the agent as is).
  if (typeof lib?.normalizePublicationMode === 'function') mode = lib.normalizePublicationMode(platform, mode);
  if (typeof lib?.assertPublicationModeImplemented === 'function') lib.assertPublicationModeImplemented(platform, mode);
  return mode;
}

const pick = obj => Object.fromEntries(MODE_FIELDS.filter(k => obj && Object.hasOwn(obj, k)).map(k => [k, obj[k]]));
/**
 * A copy of the manifest with the exact modes written into its per-platform entries and `publication_modes`
 * (the shape chat A's assertManifestPublicationModes checks). Requires a manifest with `platforms`.
 */
export function manifestWithModes(text, frozen) {
  let m; try { m = JSON.parse(text); } catch { return refuse('PUBLICATION_MODE_MANIFEST_UNSUPPORTED', '发布清单无法读取，不能设置发布方式。'); }
  if (!m || typeof m !== 'object' || !m.platforms || typeof m.platforms !== 'object') return refuse('PUBLICATION_MODE_MANIFEST_UNSUPPORTED', '这个作品的发布清单不支持设置可见范围或定时；可按默认（立即、公开）发布，或重新出片后再设置。');
  for (const pf of Object.keys(frozen)) if (!m.platforms[pf]) return refuse('PUBLICATION_MODE_MANIFEST_UNSUPPORTED', `发布清单里没有${PF_CN[pf] ?? pf}。`);
  const platforms = {};
  for (const [pf, plan] of Object.entries(m.platforms)) {
    const rest = Object.fromEntries(Object.entries(plan ?? {}).filter(([k]) => !MODE_FIELDS.includes(k)));
    platforms[pf] = frozen[pf] ? { ...rest, ...frozen[pf] } : plan;
  }
  const publication_modes = Object.fromEntries(Object.entries(platforms).map(([pf, plan]) => [pf, Object.keys(pick(plan)).length ? pick(plan) : { schedule: 'IMMEDIATE' }]));
  return { manifest: { ...m, platforms, publication_modes } };
}
export const modesFileName = (manifestPath, text) => join(dirname(manifestPath), `${basename(manifestPath).replace(/\.json$/, '')}.modes-${createHash('sha256').update(text).digest('hex').slice(0, 12)}.json`);
export const modeOf = (manifest, pf) => { const p = pick(manifest?.platforms?.[pf]); return Object.keys(p).length ? p : { schedule: 'IMMEDIATE' }; };

/** The installed publish package's publication-mode module (Resources/…/input/packages/dsh-platform-publish), if any. */
let cached;
export async function loadPublishModeLib(path) {
  if (cached !== undefined && !path) return cached;
  const p = path ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../input/packages/dsh-platform-publish/lib/publication-mode.js');
  let lib = null;
  try { if (existsSync(p)) lib = await import(pathToFileURL(p).href); } catch { lib = null; }
  if (!path) cached = lib;
  return lib;
}
