import { wechatShortTitleIssue, wechatShortTitleLengthIssue, wechatShortTitleLengths } from './wechat-short-title.js';
import { PlatformBridgeError, bytesDigest } from './contracts.js';
import { getPlatformRegistration } from './platform-registry.js';

// Render-only editions have covers but no publishing copy. This private marker can only be issued for a pinned request.
export const wechatRenderSource = Symbol("wechatRenderSource");
export function wechatRenderCopySource(manifest,platform) {
  if (platform !== "wechat_channels" || manifest.schema_version !== "baishang-video-settings-manifest.v1" ||
      !manifest.platforms?.wechat_channels || !/^[a-f0-9]{64}$/.test(manifest.facts?.requestFileSha256 ?? "")) return null;
  return {path:"render-request.json", sha256:manifest.facts.requestFileSha256, [wechatRenderSource]:manifest};
}

export function copyAssetText(asset, bytes, { validatePublication = false } = {}) {
  const manifest = asset[wechatRenderSource];
  const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
  if (!manifest) return text;
  if (bytesDigest(bytes) !== manifest.facts.requestFileSha256)
    throw new PlatformBridgeError("DIRECT_PUBLISH_ASSET_HASH_MISMATCH", "渲染请求与原版清单不一致", 409);
  const {snapshot, requestSha256, content} = JSON.parse(text);
  if (!snapshot || !manifest.snapshot?.id || !manifest.work_id || !manifest.session_id || !manifest.task_id ||
      snapshot.id !== manifest.snapshot.id || snapshot.version !== manifest.version || snapshot.workId !== manifest.work_id ||
      snapshot.sessionId !== manifest.session_id || snapshot.taskId !== manifest.task_id ||
      !/^[a-f0-9]{64}$/.test(requestSha256 ?? "") || requestSha256 !== manifest.request_sha256)
    throw new PlatformBridgeError("DIRECT_PUBLISH_ASSET_HASH_MISMATCH", "发布文案不属于所选作品版本", 409);
  if (content?.platformCopy?.wechat_channels != null) return JSON.stringify(content.platformCopy.wechat_channels);
  if (typeof content?.title !== "string" || !content.title.trim() || typeof content.subtitle !== "string" || !content.subtitle.trim())
    throw new PlatformBridgeError("DIRECT_PUBLISH_ASSET_MISSING", "这版作品缺少可用于视频号文案的标题或正文",409);
  const title = content.title.replace(/[\p{P}\s]+/gu, " ").trim();
  const limit = getPlatformRegistration("wechat_channels").copyLimits.short_title;
  let shortTitle = "";
  for (const { segment } of graphemes.segment(title)) {
    if (measure(shortTitle + segment, limit) > limit.max) break;
    shortTitle += segment;
  }
  if (validatePublication) {
    // Preserve the native diagnostic for invalid historical titles.
    assertPublishCopyFields({ title: shortTitle.trim(), description: content.subtitle }, 'wechat_channels');
    throw new PlatformBridgeError('DIRECT_PUBLISH_ASSET_MISSING', '该版本缺少独立的视频号短标题，请在原作品修订文案。', 409);
  }
  return JSON.stringify({short_title:shortTitle.trim(), description:content.subtitle.trim()});
}

function wechatLengthIssue(platform, issue) {
  return { platform, field: 'short_title', length: issue.length, limit: issue.limit,
    ...(issue.kind === 'min' ? { bound: 'min' } : { unit: 'wechat_title' }) };
}

function invalid(message, platform, field) {
  const error = new PlatformBridgeError('DIRECT_PUBLISH_COPY_FORMAT_INVALID', message, 400);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  if (platform === 'wechat_channels' && field === 'title') {
    error.platform = platform;
    error.field = 'short_title';
  }
  throw error;
}

// Transport/production residue is never viewer-facing copy. These checks target
// serialization artifacts (quoted JSON keys, code fences, literal escapes,
// internal markers), not the vocabulary or punctuation chosen by the user.
const SERIALIZED_FIELD = /["“](?:title|short_title|shortTitle|lead|description|body|hashtags|source)["”]\s*[:：]/u;
const INTERNAL_VALUE = /(?:NOT_APPLICABLE_REAL_FOOTAGE|PLATFORM_UI_REQUIRED|HUMAN_REAL_FOOTAGE_EDIT)/u;

// Validate field shape; the product additionally requires punctuation-free WeChat short titles.
export function assertPublishCopyFields({ title, description, lead }, platform) {
  for (const [field, value] of Object.entries({ title, description, ...(lead === undefined ? {} : { lead }) })) {
    if (typeof value !== 'string' || !value.trim() ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\ufeff]/u.test(value)) {
      invalid(`${field} 必须是非空文本，不能包含非文本控制字符`, platform, field);
    }
    if (SERIALIZED_FIELD.test(value) || INTERNAL_VALUE.test(value) || /```|\\[nrt]/u.test(value)) {
      invalid(`${field} 含JSON字段、转义残留或内部标记；请先生成可读文案`, platform, field);
    }
  }
  if (/[\r\n]/u.test(title) || (lead !== undefined && /[\r\n]/u.test(lead))) {
    invalid('标题和首句必须是单行字段；多行内容请放入正文', platform, /[\r\n]/u.test(title) ? 'title' : 'lead');
  }
  if (platform === 'wechat_channels') {
    const issue = wechatShortTitleIssue(title);
    if (issue?.kind === 'punctuation') {
      invalid('视频号短标题按本产品规则不得含标点，请改为不含标点的短标题，使用空格分隔。', platform, 'title');
    }
    const issues = checkCopyLimits(platform, { short_title: title.trim() });
    if (issues.length) throw copyLimitError(issues);
    if (issue?.kind === 'characters') {
      invalid('视频号短标题包含平台不支持的特殊字符，请替换这些字符。', platform, 'title');
    }
  }
}

export function readStructuredPublishCopy(platform, text, { validatePublication = true } = {}) {
  let value;
  // Text that opens like a JSON document or code fence but does not parse is
  // truncated/garbled transport, never plain viewer copy.
  try { value = JSON.parse(text); } catch {
    if (/^\s*(?:\{|\[\s*[{"\]]|```)/u.test(text)) invalid('JSON 文案无法解析；不得作为普通文本发布');
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) invalid('JSON 文案必须是一个对象');
  const title = platform === 'wechat_channels'
    ? value.short_title ?? value.shortTitle ?? value.title : value.title;
  let description = value.description ?? value.body;
  const lead = platform === 'douyin' ? value.lead : undefined;
  assertPublishCopyFields({ title, description, lead }, validatePublication ? platform : undefined);
  if (value.hashtags !== undefined) {
    if (!Array.isArray(value.hashtags)) invalid('hashtags 必须是话题字符串数组');
    const seen = new Set(description.match(/#[^#\s]+/gu) ?? []);
    const added = [];
    for (const tag of value.hashtags) {
      if (typeof tag !== 'string') invalid('hashtags 每项必须是字符串');
      const topic = tag.trim().replace(/^#/u, '');
      if (!topic || /[\s#\u0000-\u001f\u007f\u200b\ufeff]/u.test(topic)) invalid('每个话题必须是非空的单一话题，不能含空白、额外井号或控制字符');
      if (!seen.has(`#${topic}`)) { seen.add(`#${topic}`); added.push(`#${topic}`); }
    }
    if (added.length) description = `${description.trim()}\n${added.join(' ')}`;
  }
  // Only viewer-facing fields cross the boundary; source and other metadata stay local.
  return { title: title.trim(), description: description.replace(/\r\n?/gu, '\n').trim(), ...(lead === undefined ? {} : { lead: lead.trim() }) };
}

const codePoints = value => Array.from(value ?? '').length;
const warnOnly = limit => (limit.severity === 'warn' ? { severity: 'warn' } : {});
// 'cjk_double': Douyin's title limit counts a Chinese character as 2. Counted per
// user-perceived character (grapheme): East Asian wide or full-width characters
// and emoji (including flags and joined sequences) count 2, everything else 1.
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]|\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const doubleWidth = value => [...graphemes.segment(String(value ?? ''))].reduce((sum, { segment }) => sum + (WIDE.test(segment) ? 2 : 1), 0);
const measure = (value, limit) => {
  // The Channels form uses half a Han-character slot per ASCII code unit, one per other UTF-16 unit.
  if (limit?.unit === 'wechat_title') return wechatShortTitleLengths(value).form;
  if (limit?.unit === 'cjk_double') return doubleWidth(value);
  if (limit?.unit === 'grapheme') return [...graphemes.segment(value)].length;
  return codePoints(value);
};
const unitOf = limit => (limit.unit === undefined ? {} : { unit: limit.unit });

/**
 * PB-06: compare viewer-facing fields with the registry's sourced limits.
 * Returns every violation as {platform, field, length, limit}; never edits copy.
 * A violation of a warn-only limit also carries severity: 'warn'.
 * `fields` uses the platform's own field names: title (Douyin/Kuaishou),
 * short_title (WeChat Channels), lead (Douyin), description.
 */
export function checkCopyLimits(platform, fields, limits = getPlatformRegistration(platform)?.copyLimits) {
  if (!limits) return [];
  const topics = [...String(fields.description ?? '').matchAll(/#([^#\s]+)/gu)].map(match => match[1]);
  const measured = {
    title: fields.title === undefined ? undefined : measure(fields.title, limits.title),
    short_title: fields.short_title === undefined ? undefined : measure(fields.short_title, limits.short_title),
    lead: fields.lead === undefined ? undefined : measure(fields.lead, limits.lead),
    // Some platforms type more than the description into one field (Douyin: lead + newline + description).
    description: fields.description === undefined ? undefined
      : measure(limits.description?.measures === 'lead_and_description' && fields.lead ? `${fields.lead}\n${fields.description}` : fields.description, limits.description),
    topic_count: topics.length,
  };
  const issues = [];
  for (const [field, limit] of Object.entries(limits)) {
    if (limit === null || limit === undefined) continue;
    if (field === 'topic_length') {
      for (const topic of topics) {
        const length = codePoints(topic);
        if (Number.isSafeInteger(limit.max) && length > limit.max) issues.push({ platform, field: 'topic_length', length, limit: limit.max, topic: `#${topic}`, ...warnOnly(limit) });
      }
      continue;
    }
    const length = measured[field];
    if (length === undefined) continue;
    if (limit.enforced === false) continue;
    if (platform === 'wechat_channels' && field === 'short_title') {
      const issue = wechatShortTitleLengthIssue(fields[field]);
      if (issue) {
        issues.push(wechatLengthIssue(platform, issue));
        continue;
      }
    }
    const measured_as = limit.measures === 'lead_and_description' && fields.lead ? { measured: 'lead_and_description' } : {};
    if (Number.isSafeInteger(limit.max) && length > limit.max) issues.push({ platform, field, length, limit: limit.max, ...unitOf(limit), ...measured_as, ...warnOnly(limit) });
    else if (Number.isSafeInteger(limit.min)) {
      const visibleLength = limit.unit === 'wechat_title' ? wechatShortTitleLengths(fields[field]).visible : length;
      if (visibleLength < limit.min) issues.push({ platform, field, length: visibleLength, limit: limit.min, bound: 'min', ...(limit.unit === 'wechat_title' ? {} : unitOf(limit)), ...warnOnly(limit) });
    }
  }
  return issues;
}

/**
 * Merge Host config limits over the registry (PRD: "from config otherwise").
 * Each override must name its source; a field set to null stays unenforced.
 */
export function effectiveCopyLimits(platform, overrides = undefined) {
  const base = getPlatformRegistration(platform)?.copyLimits ?? {};
  const extra = overrides?.[platform];
  if (extra === undefined) return base;
  const merged = { ...base };
  for (const [field, limit] of Object.entries(extra)) {
    if (!Object.hasOwn(base, field)) throw new TypeError(`copyLimits.${platform}.${field} is not a known field`);
    if (limit !== null && (typeof limit?.source !== 'string' || !limit.source ||
        (limit.max !== undefined && !Number.isSafeInteger(limit.max)) || (limit.min !== undefined && !Number.isSafeInteger(limit.min)) ||
        (limit.severity !== undefined && !['block', 'warn'].includes(limit.severity)) ||
        (limit.unit !== undefined && !['cjk_double', 'grapheme', 'wechat_title'].includes(limit.unit))))
      throw new TypeError(`copyLimits.${platform}.${field} needs integer min/max, a source and severity block|warn`);
    merged[field] = limit;
  }
  return Object.freeze(merged);
}

export function copyLimitError(issues) {
  const error = new PlatformBridgeError('PUBLISH_COPY_LIMIT_EXCEEDED',
    issues.map(i => `${i.platform}.${i.field}${i.measured === 'lead_and_description' ? '（首句+描述）' : ''} 长度${i.length}${i.unit === 'cjk_double' ? '（中文按2计）' : i.unit === 'wechat_title' ? '（折合汉字）' : ''}，${i.bound === 'min' ? '最少' : '上限'}${i.limit}`).join('；') + '；请修改文案后再发布，系统不会截断', 400);
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.external_writes_performed = false;
  error.copy_limit_issues = issues;
  return error;
}
