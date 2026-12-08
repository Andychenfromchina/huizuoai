// The publish pipeline verifies the manifest hash, its session and the original
// task before this function is called. Only the native owner's own human events
// can set or release a requirement. Imported messages and tool results cannot.
const destinations = { 抖音: 'douyin', 快手: 'kuaishou', 视频号: 'wechat_channels' };
const labels = { 真峰值: 'peak', 响度: 'loudness', 疑词听辨: 'asr', 字幕听辨: 'asr', 封面压脸: 'cover', 封面: 'cover', 口型: 'lip' };

// Match a stated time exactly, including decimals finer than a JS number.
function lipTime(value) {
  if (value === undefined) return null;
  const [seconds, fraction = ''] = value.split('.');
  const digits = fraction.replace(/0+$/u, '');
  return seconds.replace(/^0+(?=\d)/u, '') + (digits ? '.' + digits : '');
}

function ruleFor(text) {
  const stop = text.match(/(抖音|快手|视频号)发布[。！!]?$/u);
  const leading = text.match(/^(抖音|快手|视频号)(?=(?:请在|请|在)?发布前|必须|务必|封面|取消|我)/u);
  if (stop && leading && stop[1] !== leading[1]) return null;
  const platform = destinations[stop?.[1] ?? leading?.[1]];
  const body = (leading ? text.slice(leading[1].length) : text)
    .replace(/^(?:请在|请|在)(?=发布前)/u, '').replace(/^(?=必须|务必)/u, '发布前');
  // An explicit sentence-by-sentence subtitle-to-audio check is its own requirement: the coverage report cannot answer it.
  const sync = /^(?:发布前(?:必须|务必)逐句核验字幕(?:与|和|跟)原声贴音|(取消字幕贴音门槛))[。.!！]?$/u.exec(body);
  if (sync) return {key:'subtitleSync', enabled:!sync[1], platform};
  const subtitle = /^(?:发布前(?:必须|务必)核验字幕(?:覆盖)?(?:[，,]\s*(含推定字幕须经我确认))?|(取消字幕质量门槛))[。.!！]?$/u.exec(body);
  if (subtitle) return {key:'subtitle', enabled:!subtitle[2], confirmInferred:Boolean(subtitle[1]), platform};
  const cancel = /^取消(真峰值|响度|疑词听辨|字幕听辨|封面压脸|封面|口型)(?:质量)?门槛[。！!]?$/u.exec(body);
  if (cancel) return { key: labels[cancel[1]], clear: true, platform };
  // These phrases are affirmative human decisions on this specific version.
  if (/^我已人工(?:复听|听辨)并确认(?:(?:本版|本版本)?(?:全部|所有)疑词|本版原字幕)(?:[，,](?:按原字幕|允许)发布)?[。！!]?$/u.test(body))
    return { key: 'asr', clear: true, platform };
  if (/^我(?:确认)?(?:接受|保留)(?:本版)?原封面(?:并|[，,]允许)发布[。！!]?$/u.test(body))
    return { key: 'cover', clear: true, platform };
  const lipReview = /^我已人工(?:确认|核验)\s*(?:(\d+(?:\.\d+)?)\s*秒处|本版全部)口型(?:匹配|同步)(?:[，,]允许发布)?[。！!]?$/u.exec(body);
  if (lipReview) return { key: 'lip', reviewedTime: lipTime(lipReview[1]), platform };
  if (/^(?:我确认保留(?:本版)?原片并发布[，,]无需修正口型|我接受本版(?:这处)?口型(?:差异|缺陷)[，,]保留原片并发布)[。！!]?$/u.test(body))
    return { key: 'lip', clear: true, single:body.includes('这处'), platform };
  if (!body.startsWith('发布前')) return null;
  // Match the whole condition. An illustrative quotation or a negative request
  // must never be read as a quality policy.
  const [condition, ...rest] = body.slice(3).replace(/[。！!]$/u, '').split(/[。；;，,]/u);
  if (rest.some(part => part && !/^(?:(?:若|如)?(?:超过该值|压脸时|未确认(?:原话)?前|不达标时|不匹配时)[，,]?)?(?:暂停|停止|禁止)(?:这件作品的|本件作品的|该作品的|本作品的|本件的|本版|该版|本件作品|这件作品)?(?:抖音|快手|视频号)?发布$/u.test(part)
    && !/^(?:若|如)?(?:超过该值|压脸时|未确认(?:原话)?前|不达标时|不匹配时)$/u.test(part))) return null;
  const peak = /^(?:音频)?真峰值(?:必须|务必)(?:不高于|小于等于|≤)\s*([+-]?\d+(?:\.\d+)?)\s*dBTP$/iu.exec(condition);
  if (peak) return { key: 'peak', limit: peak[1], platform };
  const loudness = /^(?:综合)?响度(?:必须|务必)(?:达到|保持在|为)?\s*([+-]?\d+(?:\.\d+)?)\s*(?:LUFS\s*)?(?:±|\+\/-)\s*(\d+(?:\.\d+)?)\s*(?:LUFS|LU)$/iu.exec(condition);
  if (loudness) return { key: 'loudness', target: loudness[1], tolerance: loudness[2], platform };
  if (/^(?:必须|务必)人工(?:听辨|复听|核验)(?:(?:全部|所有|[一二三四五六七八九十百]+处|[1-9]\d*处)(?:字幕|ASR)?)?疑词$/u.test(condition))
    return { key:'asr', platform };
  if (/^(?:封面(?:标题|文字)?(?:不得|不能)压脸|(?:必须|务必)核验封面(?:文字)?不压脸)$/u.test(condition))
    return { key:'cover', platform };
  const lip = /^(?:必须|务必)人工(?:确认|核验)\s*((?:\d+(?:\.\d+)?\s*秒(?:处)?\s*(?:和|及|、)\s*)*\d+(?:\.\d+)?\s*秒处)?口型(?:匹配|同步)$/u.exec(condition);
  if (!lip) return null;
  const times = lip[1]?.match(/\d+(?:\.\d+)?/gu).map(lipTime) ?? [null];
  return { key:'lip', times, platform };
}

function rendererWitness(manifest) {
  const facts = manifest.facts, file = facts?.rendererResult;
  return facts?.stage === 'LOCAL_RENDER_COMPLETED' && file?.path === 'render-result.json'
    && /^[a-f0-9]{64}$/u.test(file.sha256 ?? '') && Number.isSafeInteger(file.bytes) && file.bytes > 0
    && Array.isArray(facts.checks) && ['RENDER_BINDING_VERIFIED','ARTIFACT_FILES_VERIFIED'].every(check => facts.checks.includes(check))
    ? facts.measurements?.renderer : null;
}

function audioMeasurement(manifest) {
  const sha = manifest.video?.sha256, qc = manifest.editing?.qc?.technical;
  const renderer = rendererWitness(manifest)?.technicalQc;
  if (!/^[a-f0-9]{64}$/u.test(sha ?? '') || !manifest.video.path || qc?.videoSha256 !== sha || qc.status !== 'MEASURED'
    || qc.loudnessMeasurementStatus !== 'FINITE' || renderer?.state !== 'MEASURED' || renderer.videoSha256 !== sha
    || !manifest.artifacts?.some(a => a.kind === 'video' && a.role === 'final-video' && a.sha256 === sha && a.path === manifest.video.path)) return null;
  // loudnorm stores two decimals; the independent FFmpeg ebur128 summary is
  // reported to one. A difference beyond one reported step is inconclusive.
  // A stricter threshold always uses the original finer value.
  const coarse = renderer.loudness;
  if (renderer.detection?.loudness !== 'ebur128=peak=true' || !Number.isFinite(qc.targets?.integratedLufs)
    || coarse?.targetLufs !== qc.targets.integratedLufs) return null;
  const withinOneStep = key => Number.isFinite(coarse[key]) && Number.isSafeInteger(Math.round(qc[key] * 100)) && Number.isFinite(qc[key])
    && Number(coarse[key].toFixed(1)) === coarse[key] && Number(qc[key].toFixed(2)) === qc[key]
    && Math.abs(Math.round(100 * coarse[key]) - Math.round(100 * qc[key])) <= 10;
  return withinOneStep('truePeakDbtp') && withinOneStep('integratedLufs') ? qc : null;
}

// The measured output carries two decimals. Keep the owner's decimal spelling
// so a boundary tighter than the measurement's resolution remains effective.
function commonDecimalUnits(measured, ...requested) {
  const parts = [measured.toFixed(2), ...requested].map(value => value.split('.'));
  const places = Math.max(...parts.map(([, fraction = '']) => fraction.length));
  return parts.map(([whole, fraction = '']) => BigInt(whole + fraction.padEnd(places, '0')));
}

function coverResult(manifest, platform) {
  const images = manifest.artifacts?.filter(a => a.kind === 'cover' && a.platform === platform) ?? [];
  if (!images.length) return 'UNKNOWN';
  const rows = rendererWitness(manifest)?.targets;
  const covers = manifest.platforms?.[platform]?.covers, snapshot = manifest.snapshot?.sha256;
  if (!Array.isArray(rows) || !covers || !/^[a-f0-9]{64}$/u.test(snapshot ?? '')
    || Object.keys(covers).length !== images.length || new Set(images.map(image => image.orientation)).size !== images.length) return 'UNKNOWN';
  let missing = false, overlap = false;
  for (const image of images) {
    const bound = covers[image.role];
    if (!bound || !image.path || bound.path !== image.path || bound.sha256 !== image.sha256
      || bound.orientation !== image.orientation || bound.snapshot_sha256 !== snapshot) return 'UNKNOWN';
    const matches = rows.filter(r => r.target?.kind === 'cover' && r.target.platform === platform && r.target.orientation === image.orientation);
    const safety = matches.length === 1 && matches[0].faceSafety;
    if (!/^[a-f0-9]{64}$/u.test(image.sha256 ?? '') || !safety || safety.status !== 'MEASURED'
      || !Array.isArray(safety.faceBoxes) || !safety.faceBoxes.length
      || safety.faceBoxes.some(box => !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1])
      || !Array.isArray(safety.overlapRoles) || safety.overlapRoles.some(role => role !== 'title' && role !== 'subtitle')) missing = true;
    else if (safety.overlapRoles.length) overlap = true;
  }
  if (missing) return 'UNKNOWN';
  return overlap ? 'OVERLAP' : 'CLEAR';
}

// A version prefix scopes a sequence of explicit instructions. Only split at
// another instruction, so conditional stop clauses and their platform stay attached.
export function* publicationQualityInstructions(manifest, session, events) {
  if (manifest?.schema_version !== 'baishang-video-settings-manifest.v1' || manifest.session_id !== session?.id
    || !Array.isArray(events) || typeof session?.isOwnSeq !== 'function') return;
  for (const event of events) {
    if (event.type !== 'user/message' || event.data?.role !== 'user' || event.data.source?.kind !== 'user'
      || Object.keys(event.data.source).some(k => !['kind','rpcId','clientTimeZone'].includes(k))
      || !session.isOwnSeq(event.seq) || !Array.isArray(event.data.content) || event.data.content.some(p => p?.type !== 'text' || typeof p.text !== 'string')) continue;
    const text = event.data.content.map(part => part.text).join('\n').trim();
    const identity = /^作品\s*([\w-]+)\s+V([1-9]\d*)\s*[，,:：]?\s*([\s\S]+)$/u.exec(text);
    if (!identity || ![manifest.work_id, manifest.display_id].includes(identity[1]) || Number(identity[2]) !== manifest.version) continue;
    const clauses = identity[3].split(/[。；;，,\n]\s*(?:(?:并且|同时|并)\s*)?(?=(?:抖音|快手|视频号)?(?:(?:请在|请|在)?发布前|必须|务必|取消|我已人工|我确认保留|我接受))/u);
    let platform;
    for (const clause of clauses) {
      const rule = ruleFor(clause.trim());
      if (!rule) break; // Never start parsing halfway through quoted or unrelated text.
      platform = rule.platform ?? platform;
      yield {...rule, platform, sourceSeq:event.seq};
    }
  }
}

export function publicationMediaQualityHold(manifest, session, events, platform) {
  return mediaHoldForPlatform(manifest, publicationQualityInstructions(manifest, session, events), platform);
}

export function mediaHoldForPlatform(manifest, instructions, platform) {
  const rules = new Map();
  for (const rule of instructions) {
    if (rule.key === 'subtitle' || rule.key === 'subtitleSync' || (rule.platform && rule.platform !== platform)) continue;
    // Timed checks coexist with the whole-version check (null). An ambiguous
    // acceptance of “this point” cannot discharge multiple observations.
    if (rule.key === 'lip' && rule.clear) {
      const points = [...rules.values()].filter(item => item.key === 'lip');
      if (!rule.single || (points.length === 1 && points[0].time !== null)) {
        for (const point of points) rules.delete(point.time);
      }
    } else if (rule.reviewedTime !== undefined) rules.delete(rule.reviewedTime);
    else if (rule.clear) rules.delete(rule.key);
    else if (rule.times) {
      for (const time of rule.times) rules.set(time, {...rule, time});
    } else rules.set(rule.key, rule);
  }
  for (const rule of rules.values()) {
    const hold = (code, message) => ({code, quality:rule.key, message, platform, sourceSeq:rule.sourceSeq});
    if (rule.key === 'asr') return hold('ASR_HUMAN_REVIEW_REQUIRED', '当前版本要求人工听辨疑词，尚无对应的确认记录。');
    if (rule.key === 'lip') return hold('LIP_SYNC_REVIEW_REQUIRED', '当前版本要求人工核验'+(rule.time === null ? '' : '第'+rule.time+'秒处')+'口型，尚无对应的确认记录。');
    if (rule.key === 'cover') {
      const result = coverResult(manifest, platform);
      if (result !== 'CLEAR') return hold(result === 'OVERLAP' ? 'COVER_FACE_TEXT_OVERLAP' : 'COVER_FACE_SAFETY_UNKNOWN',
        result === 'OVERLAP' ? '封面文字与人脸重叠，未满足当前版本的发布条件。' : '缺少当前平台封面的同版本人脸安全区测量。');
      continue;
    }
    const measured = audioMeasurement(manifest);
    if (rule.key === 'peak') {
      if (!Number.isFinite(measured?.truePeakDbtp)) return hold('LOUDNESS_MEASUREMENT_UNKNOWN', '缺少当前成片的真峰值测量。');
      const [peak, limit] = commonDecimalUnits(measured.truePeakDbtp, rule.limit);
      if (peak > limit) return hold('TRUE_PEAK_LIMIT_EXCEEDED',
        '当前成片真峰值为 '+measured.truePeakDbtp+' dBTP，超过指定上限 '+rule.limit+' dBTP。');
    } else {
      if (!Number.isFinite(measured?.integratedLufs)) return hold('LOUDNESS_MEASUREMENT_UNKNOWN', '缺少当前成片的综合响度测量。');
      const [actual, target, tolerance] = commonDecimalUnits(measured.integratedLufs, rule.target, rule.tolerance);
      if (actual < target - tolerance || actual > target + tolerance) return hold('LOUDNESS_TARGET_MISSED',
        '当前成片综合响度为 '+measured.integratedLufs+' LUFS，超出指定范围。');
    }
  }
  return null;
}
