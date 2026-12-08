// AG-03 — short tool results. Every business-tool result the model sees stays under 2,000 characters;
// the full receipt goes to a file and its path is put in the short result.
//
// Real build-31 results are far larger than the model needs (fixtures in dev-c/phase2/fixtures/real-shapes:
// video_settings.read ≈ 198 k characters of font lists, a render ≈ 150 k of cue measurements, a 3-platform
// publish ≈ 12 k). The shaper keeps what drives the next step — status, codes, ids, digests, paths, next
// actions, per-platform state, error text, the tail of stdout/stderr — and leaves the rest in the receipt.
// File, skill, web and browser tools are exempt: their content is the thing the model asked to read.

export const RESULT_LIMIT = 2000;

/** Tools whose results are shaped. Everything else (read, grep, skill, web, browser, subagents, goals) passes through. */
export function isShapedTool(name) {
  return /^(platform_|video_|ark_generation_|baishang_|delivery_result$|local_materials_memory$)/.test(String(name ?? ''));
}

const HIGH = /^(latestRegisteredVersion|ok|status|state|overall|action|code|error|errorCode|message|retryable|next|next_tool|nextTool|next_action|hint|field|expected|stage|failed_stage|publication|exit_code|exitCode|truncated)$/;
const IDS = /(^|_)(id|ids)$|Id$|_?path$|Path$|sha256$|Sha256$|digest$|^version$|Version$|^platform$|^platforms$|task|work|manifest|intent|job|approval|preparation|rights_args|display|operation|output_root|receipt|management_row|title|duration|width|height|kind|role|orientation|Epoch$|Revision$|draftId|ref$/;
const FLAGS = /attempted|performed|verified|persisted|submitted|complete|available|ready|requested/i;
const PROSE = /prompt|text|description|transcript|words|stdout|stderr|log|notes?$|sample|evidence|diagnostic|measurement|trace|fonts|styles|waveform|cues?$|subtitleMap|segments|views/i;

function priority(path, value) {
  const key = String(path.at(-1));
  const parentKey = String(path.at(-2) ?? '');
  let p = 30;
  if (HIGH.test(key)) p = 100;
  else if (IDS.test(key)) p = 80;
  else if (typeof value === 'boolean' && FLAGS.test(key)) p = 60;
  else if (typeof value === 'number') p = 40;
  if (/^(error|results|platforms|child_intents|currentTask|task|work|rights_args|inspection|result|delivery|qc|video|cover|covers|draft)$/.test(parentKey)) p += 10;
  if (path[0] === 'artifacts' || path[0] === 'files') p += 15;
  if (path.some(k => typeof k === 'string' && PROSE.test(k))) p -= 35;
  if (path.some(k => typeof k === 'number' && k >= 3)) p -= 25;
  return p - path.length * 4;
}

function clip(s, n) { return s.length <= n ? s : s.slice(0, n) + `…(+${s.length - n})`; }

/** Flatten an object into scored scalar leaves; long arrays keep a count and their first items. */
function leaves(value, path = [], out = []) {
  if (path.length > 6) return out;
  if (Array.isArray(value)) {
    if (path.join('.') === 'work.progress.actions') {
      out.push({path, value:value.filter(item=>item?.enabled===true).map(({action,enabled})=>({action,enabled})), p:110});
      return out;
    }
    if (path.slice(0,-1).join('.') === 'work.snapshot.dialoguePlan.dialogue' && ['sentences','corrections'].includes(path.at(-1))) {
      out.push({path:[...path.slice(0,-1),path.at(-1)+'_count'],value:value.length,p:110});
      return out;
    }
    out.push({ path: [...path, '_count'], value: value.length, p: priority(path, 0) + 5 });
    value.slice(0, 6).forEach((v, i) => leaves(v, [...path, i], out));
    return out;
  }
  if (value && typeof value === 'object') { for (const [k, v] of Object.entries(value)) leaves(v, [...path, k], out); return out; }
  let v = value;
  if (typeof v === 'string') v = clip(v, /path$|Path$|root$/.test(String(path.at(-1))) ? 300 : (HIGH.test(String(path.at(-1))) ? 300 : 120));
  out.push({ path, value: v, p: priority(path, value) });
  return out;
}

function setPath(obj, path, value) {
  let o = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i], nextIsIndex = typeof path[i + 1] === 'number';
    if (o[k] === undefined) o[k] = nextIsIndex ? [] : {};
    o = o[k];
  }
  const last = path.at(-1);
  if (last === '_count' && Array.isArray(o)) return; // count of an array we also keep items of: written below
  o[last] = value;
}

function build(kept) {
  const root = {};
  const counts = [];
  for (const l of kept) { if (l.path.at(-1) === '_count') counts.push(l); else setPath(root, l.path, l.value); }
  // Arrays that were cut get their real length next to them.
  for (const c of counts) {
    const parentPath = c.path.slice(0, -1);
    let o = root; for (const k of parentPath.slice(0, -1)) { o = o?.[k]; if (!o) break; }
    const k = parentPath.at(-1);
    if (o && Array.isArray(o[k]) && o[k].length < c.value) o[k + '_count'] = c.value;
    else if (o && o[k] === undefined && parentPath.length) o[k + '_count'] = c.value;
  }
  return root;
}

const size = v => JSON.stringify(v).length;

/** Shape a parsed JSON object to fit the budget. */
export function shapeObject(value, budget = 1700) {
  const all = leaves(value).filter(l => l.path.length);
  all.sort((a, b) => b.p - a.p || a.path.length - b.path.length);
  const kept = [];
  for (const l of all) {
    kept.push(l);
    if (size(build(kept)) > budget) kept.pop();
  }
  const out = build(kept);
  const omitted = Object.keys(value ?? {}).filter(k => !(k in out) && !((k + '_count') in out));
  return { out, omitted };
}

// A cover revision can contain six covers interleaved with six previews. Keep every
// delivered target before spending the model's budget on per-pixel measurements.
function verifiedCoverSummary(receipt) {
  const {facts, artifacts} = receipt;
  if (receipt.schema_version !== 'baishang-video-settings-render.v1' || facts?.stage !== 'LOCAL_RENDER_COMPLETED'
      || !Array.isArray(facts.checks) || !facts.checks.includes('ARTIFACT_FILES_VERIFIED')
      || !Array.isArray(artifacts) || !artifacts.every(item => item?.kind === 'cover' || item?.kind === 'preview')) return;
  const previews = artifacts.filter(item => item.kind === 'preview');
  const covers = artifacts.filter(item => item.kind === 'cover').map(({platform, orientation, width, height, sha256}) => {
    const preview = sha256 && previews.find(item => item.parentSha256 === sha256
      && item.platform === platform && item.orientation === orientation);
    return {platform, orientation, width, height, preview_path: preview?.path};
  });
  if (!covers.length) return;
  const {display_id, work_id, version, redo_of_version, operation_id, output_root, manifest_path, manifest_sha256} = receipt;
  return {display_id, work_id, version, redo_of_version, operation_id, output_root, manifest_path, manifest_sha256,
    stage: facts.stage, checks: facts.checks, covers, preview_count: previews.length};
}

function shapeLocalExec(v, budget) {
  if (v.schema_version === 'baishang-local-audio-clock.v1') {
    const out = { schema_version: v.schema_version, status: v.status, ok: v.ok,
      output: v.output && {path: v.output.path, sha256: v.output.sha256, size: v.output.size},
      lineage_path: v.lineage_path, output_root: v.output_root,
      source_path: v.lineage?.original?.path, source_sha256: v.lineage?.original?.sha256,
      error_code: v.error_code ?? v.error?.code,
      error: v.error && {code: v.error.code, message: clip(v.error.message ?? '', 300), hint: clip(v.error.hint ?? '', 300), retryable: v.error.retryable},
      cleanup_status: v.cleanup_status, ready_status: v.ready_status,
      original_task_mutated: v.original_task_mutated, platform_verification: v.platform_verification,
      original_packet_timeline_preserved: v.lineage?.transform?.originalPacketTimelinePreserved,
      synchronization_accepted: v.lineage?.eligibility?.synchronizationAccepted };
    for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
    if (size(out) > budget && out.error) out.error = {code: out.error.code, retryable: out.error.retryable};
    // Keep complete file references when they fit; an overlong path is read from
    // the full receipt rather than presented as a truncated, unusable filename.
    if (size(out) > budget && out.source_path) {
      delete out.source_path;
      out.source_path_in_full_receipt = true;
    }
    if (size(out) > budget && out.output_root) {
      delete out.output_root;
      out.output_root_in_full_receipt = true;
    }
    if (size(out) > budget && out.output?.path) {
      delete out.output.path;
      out.output.path_in_full_receipt = true;
    }
    if (size(out) > budget && out.lineage_path) {
      delete out.lineage_path;
      out.lineage_in_full_receipt = true;
    }
    return out;
  }
  const tail = (s, n) => typeof s === 'string' && s.length > n ? '…' + s.slice(-n) : s;
  const base = { schema_version: v.schema_version, status: v.status, exit_code: v.exit_code, output_root: v.output_root, truncated: v.truncated, confinement: v.confinement };
  const out = { ...base, stdout_tail: tail(v.stdout ?? '', 700), stderr_tail: tail(v.stderr ?? '', 500) };
  for (const k of Object.keys(out)) if (out[k] === undefined || out[k] === '') delete out[k];
  return out;
}

/**
 * Shape one tool result text. Returns {text, shortened, fullChars, receiptPath}. `writeReceipt(text)` stores the
 * full text and returns the path the model can read; when it fails the result still shrinks and says so.
 */
export function shapeResultText({ tool, text, writeReceipt, limit = RESULT_LIMIT }) {
  const full = String(text ?? '');
  if (!isShapedTool(tool) || full.length <= limit) return { text: full, shortened: false, fullChars: full.length };
  let receiptPath = null;
  try { receiptPath = writeReceipt ? writeReceipt(full) : null; } catch { receiptPath = null; }
  const note = { full_chars: full.length, receipt_path: receiptPath ?? 'NOT_SAVED', hint: receiptPath ? '完整回执已存档；需要细节时用 read 读取 receipt_path，不要为此重复调用本工具。' : '完整回执未能存档；需要细节时只读查询，不要重复执行写操作。' };
  // Thrown-error text "Error: …" or plain text: keep the head and the tail (errors sit at the end).
  let parsed; let rest = '';
  try { parsed = JSON.parse(full); } catch {
    // Ark complete returns a JSON block followed by a text block.
    if (full.startsWith('{')) { const end = findJsonEnd(full); if (end > 0) { try { parsed = JSON.parse(full.slice(0, end)); rest = full.slice(end).trim(); } catch { parsed = undefined; } } }
  }
  // The schedule history reads these observations from the native tool result, including after restart.
  if (tool === 'platform_publish_status_read' && parsed?.schema_version === 'baishang-account-management-read.v1'
      && parsed.mode === 'ACCOUNT_MANAGEMENT' && !rest) {
    const { rows, evidence, receipt, ...result } = parsed;
    const summary = { ...result, receipt: { persisted: receipt?.persisted, sha256: receipt?.sha256 },
      evidence: evidence && { expected_account_id: evidence.expected_account_id, observed_account_id: evidence.observed_account_id,
        account_id_matched: evidence.account_id_matched, list_root_verified: evidence.list_root_verified,
        management_row_count: evidence.management_row_count, login_blocked: evidence.login_blocked },
      rows: Array.isArray(rows) ? rows.slice(0, 3).map(({row_identity, status}) => ({row_identity, status})) : [], _shortened: note };
    if (JSON.stringify(summary).length >= limit) delete summary.rows;
    const text = JSON.stringify(summary);
    if (text.length < limit) return {text, shortened: true, fullChars: full.length, receiptPath};
  }
  if (tool === 'video_cards' && parsed && !rest) {
    const summary = verifiedCoverSummary(parsed);
    if (summary) {
      const text = JSON.stringify({...summary, _shortened: note});
      if (text.length < limit) return {text, shortened: true, fullChars: full.length, receiptPath};
    }
  }
  const compose = budget => {
    let body;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const n = { ...note };
      if (tool === 'baishang_local_exec') body = shapeLocalExec(parsed, budget);
      else { const { out, omitted } = shapeObject(parsed, budget - (rest ? 260 : 0)); body = out; if (omitted.length) n.omitted = omitted.slice(0, 8); }
      if (rest) body._text = clip(rest.replace(/\s+/g, ' '), 240);
      body._shortened = n;
    } else {
      body = { _text_head: full.slice(0, Math.max(0, Math.floor(budget * 0.2))), _text_tail: full.slice(-Math.floor(budget * 0.6)), _shortened: note };
    }
    return JSON.stringify(body);
  };
  // The note (receipt path, omitted keys) shares the limit: shrink the body's budget until everything fits.
  let budget = limit - JSON.stringify(note).length - 220;
  let out = compose(budget);
  while (out.length >= limit && budget > 200) { budget -= 150; out = compose(budget); }
  if (out.length >= limit) out = JSON.stringify({ status: parsed?.status ?? parsed?.state ?? null, _shortened: note }).slice(0, limit - 1);
  return { text: out, shortened: true, fullChars: full.length, receiptPath };
}

function findJsonEnd(s) {
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) return i + 1; }
  }
  return -1;
}
