// R69 / UR-15 (chat C, R69-PAID-PATH-CONTRACT.md §3): provider limits are fitted when the plan is made; nothing asks the
// member and there is no pre-payment check phase. One pure function (no I/O, no clock):
//   fitGenerationPlan(request, { settingsCapabilities, defaults, directory }) → { plan, adaptations, stop }
// - settingsCapabilities: prepare.js generationSettingsCapabilities(catalog); the limits are never hard-coded here.
// - defaults: setup's { model, ratio, resolution, durationSeconds, generateAudio, presentation }.
// - directory: the role directory projection [{ id, name, aliases, image, voice }].
// Durations go through chat E's fitDurationSeconds (media-fit.mjs, the one duration fitter); image and request sizes are
// E's fitImage / fitRequest at freeze. The plan passes references through and never refuses or resizes for size (F9).
// Every change is one adaptation record in chat E's receipt shape { subject, kind, reasons, from, to }, in order.
// A stop ends the generation branch with a report and no paid step: { code, field, reason }.
import { SEEDANCE_FLASH_MODEL } from './seedance-catalog.js';
import { fitDurationSeconds } from './media-fit.mjs';
import { containsPositiveSubtitleIntent, FORBIDDEN_POSITIVE_SUBTITLE_PHRASES } from './executor.js';

const norm = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// ---------------------------------------------------------------- F4: on-screen text intent
// A negation just before the text intent ("不要字幕", "无字幕", "no subtitles") keeps the clause.
const NEGATED_BEFORE = /(?:不得|不要|别|禁止|严禁|避免|不可|不能|无需|不需要|不应|不允许|无|没有|do not|don't|never|without|no)[^，。,;；]{0,8}$/iu;
// A verb that puts text on the picture, followed closely by quoted text or a word for text.
const TEXT_ON_PICTURE = /(?:打出|打上|写着|写上|印着|印上|显示|出现|呈现|浮现|弹出|配上|加上|标上|亮出)[^，。,;；！？!?\n]{0,4}(?:[「“"『《]|文字|字样|大字|标语|标题|字幕)/u;
const TEXT_WORDS = /(?:中文字幕|字幕|标题卡|可读文字|文字叠加|文本叠加|subtitles?|captions?|title cards?|text overlays?)/iu;
const QUOTED = /[「“"『《]([^」”"』》]{1,40})[」”"』》]/gu;

function screenTextClause(clause) {
  const text = clause.normalize('NFKC');
  if (containsPositiveSubtitleIntent(text, FORBIDDEN_POSITIVE_SUBTITLE_PHRASES)) return true;
  const positive = re => {
    const m = re.exec(text);
    return m !== null && !NEGATED_BEFORE.test(text.slice(Math.max(0, m.index - 12), m.index));
  };
  return positive(TEXT_ON_PICTURE) || positive(TEXT_WORDS);
}

/** Remove the clauses that ask the model for on-screen text; quoted text in them is the cover title candidate. */
export function cleanGenerationPrompt(prompt) {
  const removed = [], titles = [], kept = [];
  for (const sentence of String(prompt ?? '').split(/(?<=[。！？!?\n])/u)) {
    const end = /[。！？!?\n]$/u.exec(sentence)?.[0] ?? '';
    const body = end ? sentence.slice(0, -end.length) : sentence;
    const clauses = body.split(/(?<=[，,；;])/u), keep = [];
    for (const clause of clauses) {
      if (!clause.trim()) { keep.push(clause); continue; }
      if (screenTextClause(clause)) {
        removed.push(clause.replace(/[，,；;]$/u, '').trim());
        for (const m of clause.matchAll(QUOTED)) if (m[1].trim()) titles.push(m[1].trim());
        continue;
      }
      keep.push(clause);
    }
    const text = keep.join('').replace(/[，,；;\s]+$/u, '');
    if (text.trim()) kept.push(text + (end === '\n' ? '\n' : end || ''));
    else if (end === '\n' && kept.length) kept.push('\n');
  }
  return { prompt: kept.join('').trim(), removed, titles };
}

// ---------------------------------------------------------------- F6: roles
function resolveRole(directory, name) {
  const n = norm(name);
  if (!n) return { missing: true };
  const byName = directory.filter(r => norm(r?.name) === n);
  if (byName.length === 1) return { role: byName[0] };
  if (byName.length > 1) return { ambiguous: true };
  const byAlias = directory.filter(r => Array.isArray(r?.aliases) && r.aliases.some(a => norm(a) === n));
  if (byAlias.length === 1) return { role: byAlias[0] };
  return byAlias.length > 1 ? { ambiguous: true } : { missing: true };
}

const LABEL = /^\s*([^：:\n「“"]{1,24}?)\s*[：:]\s*([\s\S]+)$/u;

/**
 * Fit one generation request to the selected model's limits (contract §3.2, F1–F10). Returns the fitted plan, every
 * adaptation in order, or a stop (plan null) that ends the generation branch with a report.
 */
export function fitGenerationPlan(request = {}, { settingsCapabilities, defaults = {}, directory = [] } = {}) {
  const adaptations = [];
  const stop = (code, field, reason) => ({ plan: null, adaptations, stop: { code, field, reason } });
  const req = object(request) ? request : {};
  const roles = Array.isArray(directory) ? directory.filter(object) : [];

  // F10: the model must be one the catalog describes; it is never guessed and never switched silently.
  const model = typeof req.model === 'string' && req.model ? req.model : defaults?.model;
  const caps = Array.isArray(settingsCapabilities?.models) ? settingsCapabilities.models.find(m => m?.model === model) : undefined;
  if (!caps || caps.capabilityStatus === 'UNVERIFIED' || !object(caps.duration) || !object(caps.referenceLimits))
    return stop('MODEL_CAPABILITY_UNVERIFIED', 'settings.model', '模型能力未在目录中核实：' + String(model ?? '未指定').slice(0, 80));

  // F1–F3: whole seconds inside the model's range, through E's fitter; the setup default when the sentence has none.
  const fromDefaults = req.durationSeconds === undefined || req.durationSeconds === null;
  const requested = fromDefaults ? defaults?.durationSeconds : req.durationSeconds;
  const flash=model===SEEDANCE_FLASH_MODEL;
  if(flash&&requested!==-1&&(!Number.isInteger(requested)||requested<caps.duration.fixedMin||requested>caps.duration.fixedMax))
    return stop('API_PARAMETER_UNSUPPORTED','settings.duration_seconds','Flash 时长须为 4–30 整秒，或使用智能时长。');
  let durationFit;
  try {
    if (typeof requested !== 'number') throw Object.assign(new Error('duration'), { code: 'GENERATION_DURATION_INVALID' });
    durationFit = fitDurationSeconds(requested, { duration_min: caps.duration.fixedMin, duration_max: caps.duration.fixedMax, auto: caps.duration.auto });
  } catch (error) {
    return stop(error?.code === 'MODEL_CAPABILITY_UNVERIFIED' ? 'MODEL_CAPABILITY_UNVERIFIED' : 'GENERATION_DURATION_INVALID', 'settings.duration_seconds', '生成时长不是有效的秒数');
  }
  const durationReasons = [...(fromDefaults ? ['DURATION_FROM_DEFAULTS'] : []), ...(durationFit.adaptation?.reasons ?? [])];
  if (durationReasons.length) adaptations.push({ subject: 'duration', kind: 'duration', reasons: durationReasons, from: requested, to: durationFit.seconds });

  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : allowed.includes(fallback) ? fallback : allowed[0]);
  const resolutions = Array.isArray(caps.resolutions) && caps.resolutions.length ? caps.resolutions : ['720p'];
  const ratios = Array.isArray(caps.ratios) && caps.ratios.length ? caps.ratios : ['adaptive'];
  const formats = Array.isArray(caps.formats) && caps.formats.length ? caps.formats : ['mp4'];
  if(flash&&[ [req.resolution,resolutions], [req.ratio,ratios], [req.format,formats] ].some(([value,allowed])=>value!==undefined&&!allowed.includes(value)))
    return stop('API_PARAMETER_UNSUPPORTED','settings','所请求的输出规格不适用于 Flash。');
  const settings = {
    model,
    duration_seconds: durationFit.seconds,
    ratio: pick(req.ratio, ratios, pick(defaults?.ratio, ratios, 'adaptive')),
    resolution: pick(req.resolution, resolutions, pick(defaults?.resolution, resolutions, '720p')),
    generate_audio: typeof req.generateAudio === 'boolean' ? req.generateAudio : typeof defaults?.generateAudio === 'boolean' ? defaults.generateAudio : true,
    return_last_frame: false,
    watermark: false,
    output_format: flash ? pick(req.format,formats,pick(defaults?.format,formats,'mp4')) : pick('mp4', formats, 'mp4'),
  };

  // F6: every named role is one role of the library, by name or alias; never invented.
  const characters = [], seen = new Set(), missing = [];
  for (const name of Array.isArray(req.roles) ? req.roles : []) {
    const found = resolveRole(roles, name);
    if (found.ambiguous) return stop('ROLE_AMBIGUOUS', 'roles', '「' + String(name).slice(0, 40) + '」对应多个角色');
    if (found.missing) { missing.push(String(name).slice(0, 40)); continue; }
    if (seen.has(found.role.id)) continue;
    seen.add(found.role.id);
    characters.push(found.role);
  }
  if (missing.length) return stop('ROLE_NOT_FOUND', 'roles', '角色库中没有：' + missing.map(n => '「' + n + '」').join('、'));
  // F7: neither image nor voice → not ready; an image without a voice is generated with the image only.
  const notReady = characters.find(r => !object(r.image) && !object(r.voice));
  if (notReady) return stop('ROLE_NOT_READY', 'roles', '「' + String(notReady.name).slice(0, 40) + '」没有参考图也没有声线');

  // F6: dialogue speakers bound by id. A "名字：台词" label keeps its speaker; unlabeled lines alternate in sentence order.
  const speakerOf = label => {
    const n = norm(label);
    return characters.find(r => norm(r.name) === n || (Array.isArray(r.aliases) && r.aliases.some(a => norm(a) === n))) ?? null;
  };
  const dialogue = [];
  let previous = null, unlabeled = 0;
  for (const [index, item] of (Array.isArray(req.dialogue) ? req.dialogue : []).entries()) {
    const raw = typeof item === 'string' ? item : typeof item?.text === 'string' ? item.text : '';
    let text = raw.trim(), speaker = typeof item?.speaker === 'string' ? speakerOf(item.speaker) : null;
    if (!speaker) {
      const m = LABEL.exec(text), labelled = m ? speakerOf(m[1]) : null;
      if (labelled) { speaker = labelled; text = m[2].trim(); }
    }
    if (!text) continue;
    if (!speaker && characters.length) {
      speaker = previous ? characters[(characters.indexOf(previous) + 1) % characters.length] : characters[0];
      unlabeled++;
    }
    previous = speaker ?? previous;
    dialogue.push({ line_id: 'line-' + (index + 1), expected_text: text, speaker_id: speaker ? speaker.id : null });
  }
  if (characters.length > 1 && unlabeled > 0)
    adaptations.push({ subject: 'dialogue', kind: 'dialogue', reasons: ['DIALOGUE_SPEAKERS_ASSIGNED'], from: unlabeled, to: unlabeled });
  if (dialogue.length) for (const role of characters) if (!object(role.voice))
    adaptations.push({ subject: 'character:' + role.id, kind: 'character', reasons: ['VOICE_REFERENCE_UNAVAILABLE'], from: 'voice', to: 'none' });

  // F4: the generation prompt asks for no on-screen text; a quoted title moves to the cover.
  const cleaned = cleanGenerationPrompt(req.prompt ?? '');
  const cover = object(req.cover) ? { ...req.cover } : {};
  if (cleaned.removed.length) {
    adaptations.push({ subject: 'prompt', kind: 'prompt', reasons: ['PROMPT_SCREEN_TEXT_REMOVED'], from: cleaned.removed.join('；').slice(0, 200), to: '' });
    if (typeof cover.title !== 'string' && cleaned.titles.length) {
      cover.title = cleaned.titles[0];
      adaptations.push({ subject: 'cover.title', kind: 'cover', reasons: ['TITLE_TEXT_TO_COVER'], from: 'prompt', to: cover.title });
    }
  }
  // An emptied prompt keeps the scene neutral; it never re-adds the removed text.
  const prompt = cleaned.prompt || (cleaned.removed.length ? '画面自然流畅，人物动作连贯。' : '');

  // F5: model subtitles and title cards are never model-rendered; local subtitles and the cover carry the text.
  const asked = object(req.presentation) ? req.presentation : {}, preset = object(defaults?.presentation) ? defaults.presentation : {};
  const sentence = String(req.sentence ?? '').normalize('NFKC');
  const wantsModelSubtitles = asked.modelSubtitles === true || (/模型(?:生成)?(?:的)?字幕|字幕由模型|画面内(?:生成)?字幕/u.test(sentence) && !/(?:不要|别|不需要|无需)[^，。]{0,6}模型/u.test(sentence));
  const wantsTitleCards = asked.titleCards === true || (/标题卡/u.test(sentence) && !/(?:不要|别|不需要|无需)[^，。]{0,4}标题卡/u.test(sentence));
  const presentation = {
    modelSubtitles: false,
    titleCards: false,
    localSubtitles: typeof asked.localSubtitles === 'boolean' ? asked.localSubtitles : typeof preset.localSubtitles === 'boolean' ? preset.localSubtitles : true,
    localCover: typeof asked.localCover === 'boolean' ? asked.localCover : typeof preset.localCover === 'boolean' ? preset.localCover : true,
  };
  if (wantsModelSubtitles) {
    presentation.localSubtitles = true;
    adaptations.push({ subject: 'presentation.modelSubtitles', kind: 'presentation', reasons: ['MODEL_SUBTITLES_TO_LOCAL'], from: 'model', to: 'local' });
  }
  if (wantsTitleCards) {
    presentation.localCover = true;
    adaptations.push({ subject: 'presentation.titleCards', kind: 'presentation', reasons: ['TITLE_CARDS_TO_COVER'], from: 'titleCards', to: 'cover' });
  }

  // F8: reference counts from the catalog. Role references come first; extra user references are dropped from the end.
  const limits = caps.referenceLimits;
  const roleImages = characters.filter(r => object(r.image)).length, roleAudios = characters.filter(r => object(r.voice)).length;
  if (roleImages > limits.images || roleImages + roleAudios > limits.total)
    return stop('ROLE_CAPACITY_EXCEEDED', 'roles', '所选角色的参考数量超过模型上限');
  const used = { image: roleImages, video: 0, audio: roleAudios, total: roleImages + roleAudios };
  const cap = { image: limits.images, video: limits.videos, audio: limits.audios };
  const userReferences = Array.isArray(req.references) ? req.references : [];
  const references = [];
  for (const reference of userReferences) {
    const kind = ['image', 'video', 'audio'].includes(reference?.kind) ? reference.kind : null;
    if (used.total >= limits.total || (kind && used[kind] >= cap[kind])) {
      if(flash)return stop('API_REFERENCE_LIMIT','references','所选角色和参考素材合计超过 Flash 支持的数量。');
      continue;
    }
    used.total++;
    if (kind) used[kind]++;
    references.push(reference);
  }
  if (references.length < userReferences.length)
    adaptations.push({ subject: 'references', kind: 'references', reasons: ['REFERENCES_TRIMMED'], from: userReferences.length, to: references.length });

  return {
    plan: {
      settings,
      characters: characters.map(r => ({ character_id: r.id, character_name: r.name, uses_voice: object(r.voice) })),
      prompt,
      dialogue,
      presentation,
      cover,
      references,
    },
    adaptations,
    stop: null,
  };
}
