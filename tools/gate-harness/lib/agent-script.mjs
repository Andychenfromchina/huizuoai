// Deterministic scripted model. It plays a CORRECT agent: for each Messages request it reads the
// conversation (the Host's real tool results) and issues the next tool call the persona's
// procedure asks for. It never invents Host state: paths, operation IDs and transcript hashes
// come from the tool results it was given.
//
// Scripts:
//   edit        「根据大陈人设，剪辑文件夹20260808的视频素材」 (persona 新剪辑 procedure)
//   generation  「生成大陈和助理苏菲15秒的视频…」
//   text        any sentence: one plain reply (titles, probes)

/** Flatten the request into ordered tool uses with their results. */
export function toolHistory(body) {
  const uses = [];
  const results = new Map();
  for (const message of body?.messages ?? []) {
    const blocks = Array.isArray(message.content) ? message.content : [];
    for (const block of blocks) {
      if (message.role === 'assistant' && block.type === 'tool_use') uses.push({ id: block.id, name: block.name, input: block.input ?? {} });
      if (message.role === 'user' && block.type === 'tool_result') results.set(block.tool_use_id, { text: resultText(block.content), isError: block.is_error === true });
    }
  }
  return uses.map((use) => ({ ...use, result: results.get(use.id) ?? null, json: parseJson(results.get(use.id)?.text) }));
}
function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return '';
}
export function parseJson(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch {} }
  return null;
}
/** The newest human text in the request (to tell a title request from the agent turn). */
export function latestUserText(body) {
  for (const message of [...(body?.messages ?? [])].reverse()) {
    if (message.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content;
    const text = (message.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (text) return text;
    return null; // a tool_result turn
  }
  return null;
}
const isTitleRequest = (body) => !Array.isArray(body?.tools) || body.tools.length === 0;
const tool = (name, input) => ({ blocks: [{ type: 'tool_use', name, input }] });
const say = (text) => ({ blocks: [{ type: 'text', text }] });
const find = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  if (Object.hasOwn(obj, key)) return obj[key];
  for (const v of Object.values(obj)) { const r = find(v, key); if (r !== undefined) return r; }
  return undefined;
};

/** Choose transcript ranges for the persona edit: the first spoken segments, up to ~60 s. */
export function chooseRanges(selection, pages) {
  const segments = [];
  for (const page of [selection, ...pages]) {
    for (const key of ['segments', 'transcript', 'items', 'cues']) {
      const list = find(page, key);
      if (Array.isArray(list)) for (const s of list) {
        const start = Number(s.startSeconds ?? s.start ?? s.s); const end = Number(s.endSeconds ?? s.end ?? s.e);
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) segments.push({ startSeconds: start, endSeconds: end });
      }
    }
  }
  segments.sort((a, b) => a.startSeconds - b.startSeconds);
  const ranges = []; let total = 0;
  for (const s of segments) {
    if (total >= 60) break;
    const last = ranges.at(-1);
    if (last && s.startSeconds < last.endSeconds) continue;
    ranges.push(s); total += s.endSeconds - s.startSeconds;
  }
  if (ranges.length) return ranges;
  const duration = Number(find(selection, 'durationSeconds') ?? find(selection, 'sourceDurationSeconds') ?? 30);
  return [{ startSeconds: 0, endSeconds: Math.max(1, Math.min(30, duration)) }];
}

/** The materials root from local_materials_memory (JSON, or the shaped Chinese text). */
export function materialsRoot(h) {
  if (!h) return null;
  if (typeof h.json?.root === 'string') return h.json.root;
  const m = /(\/[^\s。，,；;]+)/u.exec(h.result?.text ?? '');
  return m ? m[1] : null;
}
/** Selection fields from produce_video's result (JSON or shaped text). */
export function selectionFields(h) {
  const text = h?.result?.text ?? '';
  const json = h?.json ?? {};
  const pick = (key, rx) => find(json, key) ?? rx.exec(text)?.[1];
  return {
    attemptId: pick('attemptId', /attemptId["'：:=\s]+([A-Za-z0-9._:-]{1,64})/),
    transcriptSha256: pick('transcriptSha256', /transcriptSha256["'：:=\s]+([a-f0-9]{64})/),
    operationId: pick('operationId', /operationId["'：:=\s]+([A-Za-z0-9._:-]{1,128})/),
    nextOffset: (() => { const v = pick('nextOffset', /nextOffset["'：:=\s]+(\d+)/); return v === undefined || v === null ? null : Number(v); })(),
    prepared: /selectionPrepared/.test(text) || json.action === 'selectionPrepared',
  };
}

export function editScript({ folder = '20260808', role = '大陈', fixturePath = null } = {}) {
  return ({ body }) => {
    if (isTitleRequest(body)) return say('剪辑素材');
    const history = toolHistory(body);
    const last = history.at(-1);
    if (!last) return tool('local_materials_memory', {});
    if (last.result === null) return say('等待工具结果。');
    const failed = (h) => h.result?.isError || /"status"\s*:\s*"(FAILED|NEEDS_ATTENTION|UNAVAILABLE)"/.test(h.result?.text ?? '');
    switch (last.name) {
      case 'local_materials_memory': {
        const root = materialsRoot(last);
        if (!root) return say('素材位置未配置，无法继续。');
        return tool('glob', { pattern: `${folder}/*`, path: root });
      }
      case 'glob': return tool('seedance_generate', { mode: 'status', characters: [role] });
      case 'seedance_generate': {
        const root = materialsRoot(history.find((h) => h.name === 'local_materials_memory'));
        const listed = (history.find((h) => h.name === 'glob')?.result?.text ?? '').split('\n').map((l) => l.trim()).find((l) => /\.(mp4|mov)$/i.test(l));
        const source = fixturePath ?? listed ?? (root ? `${root}/${folder}/DJI_0001.MP4` : null);
        if (!source) return say('未找到素材。');
        return tool('produce_video', { source, title: `${role}${folder}剪辑` });
      }
      case 'produce_video': {
        const fields = selectionFields(last);
        if (fields.prepared || last.input.selectionPage) {
          const preparedCall = history.find((h) => h.name === 'produce_video' && selectionFields(h).prepared) ?? last;
          const prepared = { ...selectionFields(preparedCall), ...(find(preparedCall.json, 'selection') ?? {}) };
          const operationId = prepared.operationId ?? fields.operationId;
          if (Number.isInteger(fields.nextOffset) && fields.nextOffset > 0 && operationId) return tool('produce_video', { selectionPage: { operationId, offset: fields.nextOffset } });
          const pages = history.filter((h) => h.name === 'produce_video' && h.input.selectionPage).map((h) => h.json ?? { text: h.result?.text });
          if (!prepared.attemptId || !prepared.transcriptSha256 || !operationId) return say(`选段信息不完整：${(last.result?.text ?? '').slice(0, 200)}`);
          return tool('produce_video', { selectionPlan: { attemptId: prepared.attemptId, transcriptSha256: prepared.transcriptSha256,
            ranges: chooseRanges(find(preparedCall.json, 'selection') ?? { text: preparedCall.result?.text }, pages), reason: `按${role}人设保留讲解重点`, operationId } });
        }
        if (failed(last)) return say(`剪辑未完成：${(last.result?.text ?? '').slice(0, 200)}`);
        return say('剪辑完成，作品卡已生成。');
      }
      default: return say('完成。');
    }
  };
}

export function generationScript({ characters = ['大陈', '助理苏菲'], prompt = '大陈在办公室给助理苏菲讲今天的拍摄安排，两人对话自然。', durationSeconds = 15 } = {}) {
  return ({ body }) => {
    if (isTitleRequest(body)) return say('生成视频');
    const history = toolHistory(body);
    const last = history.at(-1);
    if (!last) return tool('seedance_generate', { characters, prompt, duration_seconds: durationSeconds, topic: `${characters.join('和')}的${durationSeconds}秒视频` });
    if (last.result === null) return say('等待工具结果。');
    return say('已提交生成，完成后会出现在作品卡里。');
  };
}

export function textScript(text = '你好，这是测试回复。') {
  return () => say(text);
}

/** Route each request to the script of the session that made it (one script per run). */
export function scriptRouter() {
  let current = textScript();
  return { set(script) { current = script; }, model: (request) => current(request) };
}
