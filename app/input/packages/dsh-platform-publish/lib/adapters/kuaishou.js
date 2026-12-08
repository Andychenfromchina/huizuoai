import { assertPublishCopyFields, readStructuredPublishCopy } from '../publish-copy.js';
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { CREATOR_IDENTITY_CHECK_MODES, fileDigest } from "../contracts.js";
import { assertPublicationModeImplemented } from "../publication-mode.js";
import { readCoverDomDiagnosticsFor, readLocalCoverByteDiagnostics, readUploadedCoverPixels } from './cover-dom-diagnostics.js';
import { selectSealedImageWithWitness } from './file-selection-witness.js';
import { createPreflightReader } from './preflight.js';
import { createSelectorRuntime, mergeSelectorEvidence, selectorRuntimeFor } from './selector-map.js';
import { requestedVisibility, selectVisibility, readSelectedVisibility, publicationModeEvidence, PRIVATE_ROW_MARKER } from './visibility.js';
import { ADAPTER_STEP_SCHEMA, emitAdapterStep, isAdapterStepHookFailure } from './adapter-steps.js';
// Round 8 (B2): this driver reports PB-09 steps through input.onStep (see adapter-steps.js).
export const ADAPTER_STEP_HOOK = ADAPTER_STEP_SCHEMA;

const MANAGE_URL = "https://cp.kuaishou.com/article/manage/video";
const PUBLISH_URL = "https://cp.kuaishou.com/article/publish/video?tabType=1";
const ORIGIN = "https://cp.kuaishou.com";
const PUBLISH_PATH = "/article/publish/video";
const PUBLISH_ACTION_URL = `${ORIGIN}${PUBLISH_PATH}`;
const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_RESUME_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/;
const SAFE_PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const SAFE_TARGET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_ROW_IDENTITY = /^[^\u0000-\u001f\u007f\\?&]{1,600}$/u;
const FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA = "baishang-final-management-row-evidence.v1";
const PUBLISHED_AT_TOKEN_PATTERN = /刚刚|\d{1,3}(?:秒|分钟|小时|天)前|(?:今天|昨日|昨天)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{4}(?:[-/.]\d{1,2}[-/.]\d{1,2}|年\d{1,2}月\d{1,2}日)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}(?:[-/]\d{1,2}|月\d{1,2}日)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?/gu;
const KUAISHOU_RESUME_STATE_SCHEMA = "kuaishou-compose-resume-state.v1";
const COMPOSE_PAGE_RESUME_BINDING_SCHEMA = "baishang-compose-page-resume-binding.v1";
const KUAISHOU_RESUME_STATE_KEYS = Object.freeze([
  "schema_version", "platform", "intent_id", "package_id", "upload_idempotency_key",
  "target_id", "origin", "path", "upload_ref", "package_digest", "account",
  "identity_check_mode", "direct_human_execution", "aigc_disclosure",
  "aigc_disclosure_required", "video_sha256", "copy_sha256", "cover_sha256",
  "caption_sha256", "work_match_sha256", "video_file_binding_sha256",
  "cover_file_binding_sha256", "cover_preview_sha256", "bound_self_draft_identity"
]);
const COMPOSE_PAGE_RESUME_BINDING_KEYS = Object.freeze(["schema_version", "owner", "state"]);
const COMPOSE_PAGE_RESUME_OWNER_KEYS = Object.freeze([
  "intent_id", "package_id", "source_video_sha256", "platform", "target_id", "origin",
  "path", "upload_idempotency_key"
]);
const COMPOSE_PAGE_RESUME_STATE_KEYS = Object.freeze([
  "revision", "state", "video_file_binding_sha256", "resume_state_sha256",
  "submit_attempt_count"
]);
const OPERATOR_BLOCK_MARKER = /(?:暂无发布权限|无发布权限|没有发布权限|不是该账号运营者|权限不足|请联系管理员授权)/;
// Round 3 (PB-02): the remaining round 1 lookups come from selectors/kuaishou.v1.json.
const KS = selectorRuntimeFor("kuaishou");
const VIDEO_INPUT_LOOKUP = KS.compiled("upload", "video_input");
const COVER_DIALOG_LOOKUP = KS.compiled("cover_editor", "dialog");
const COVER_REGION_LOOKUP = KS.compiled("compose", "cover_region");
const COVER_SHARED_INPUT_LOOKUP = KS.compiled("cover_editor", "image_input", { indexes: [1] });
const PUBLISH_LOOKUP = KS.compiled("compose", "publish_button", { kinds: ["partial_class"] });
const VIDEO_INPUT_SELECTOR = VIDEO_INPUT_LOOKUP.css;
const COVER_DIALOG_SELECTOR = COVER_DIALOG_LOOKUP.css;
const COVER_REGION_SELECTORS = [...COVER_REGION_LOOKUP.parts];
// Round 5 (B5): from the map. In-page code gets the CSS exactly as written there.
const DESCRIPTION_EDITORS_LOOKUP = KS.compiled("compose", "description_editors");
const AIGC_CONTROLS_LOOKUP = KS.compiled("compose", "aigc_controls");
const COVER_ENTRY_CANDIDATES_LOOKUP = KS.compiled("compose", "cover_entry_candidates");
const COVER_FULL_EDITOR_LOOKUP = KS.compiled("compose", "cover_entry");
const FILE_INPUTS_CSS = KS.verbatim("compose", "file_inputs");
function managementInPageCss() {
  const row = KS.compiled("management", "row");
  return { worksRoot: KS.verbatim("management", "works_root"), list: KS.verbatim("management", "list"), row: row.css,
    rowClass: /^\.([A-Za-z_][\w-]*)$/.exec(row.css)[1], searchInput: KS.compiled("management", "search_input", { kinds: ["partial_class"] }).css };
}

// Round 2 review: resume/continuation paths do not carry or re-select the
// visibility, so 仅自己可见 is refused there rather than risking a public post.
function refuseRestrictedResume(input) {
  if (requestedVisibility("kuaishou", input?.plan) !== "PUBLIC") {
    fail("KUAISHOU_RESTRICTED_MODE_RESUME_UNSUPPORTED", "仅自己可见的作品不支持原页恢复或续接；请重新准备");
  }
}

function fail(code, message, outcome = "DEFINITIVE_NOT_APPLIED") {
  const error = new Error(message);
  error.code = code;
  error.outcome = outcome;
  throw error;
}

function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function containsExactDisplayName(value, expectedName) {
  const text = clean(value);
  const escaped = expectedName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[\\s:：|｜])${escaped}(?=$|[\\s:：|｜])`).test(text);
}

function expectedDisplayName(value) {
  const name = clean(value);
  if (!name || [...name].length > 100 || /[\u0000-\u001f\u007f/]/.test(name) || /^(?:UNKNOWN|UNVERIFIED|PENDING|TBD|待核验|未核验)$/i.test(name)) {
    fail("KUAISHOU_EXPECTED_DISPLAY_NAME_INVALID", "快手身份发现必须绑定一个明确的预期公开名");
  }
  return name;
}

function identityCheckMode(value) {
  const mode = value ?? CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
  if (!Object.values(CREATOR_IDENTITY_CHECK_MODES).includes(mode)) {
    fail("KUAISHOU_IDENTITY_CHECK_MODE_INVALID", "快手账号核检模式不在Host固定白名单");
  }
  return mode;
}

function creatorIdentityCheckRequired(mode) {
  return mode !== CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT;
}

function mutationIdentityCheckRequired(mode) {
  // v4 creator-read is the sole identity comparison. Upload and submit only
  // re-check session, operator capability and row-level duplicate state.
  return mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
}

function mutationAccountClaim(input, mode) {
  if (mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED) return expectedDisplayName(input?.plan?.account);
  const claim = clean(input?.accountClaimKey);
  if (!claim || [...claim].length > 100 || /[\u0000-\u001f\u007f/]/.test(claim)) {
    fail("KUAISHOU_ACCOUNT_CLAIM_KEY_INVALID", "快手management-only调用缺少Host绑定的账号claim key");
  }
  return claim;
}

// This function is deliberately self-contained so Playwright can serialize it
// into a visible management surface and tests can execute the identical code against a
// fake DOM.  It reads visible text only: no cookies, storage, script state,
// network responses, data attributes or opaque internal user IDs.
export function kuaishouVideoInputCensus(nodes) {
  const items = Array.from(nodes).slice(0, 65).map((node, index) => {
    const accept = String(node.getAttribute?.("accept") ?? "").toLowerCase().split(",").map(s => s.trim());
    const video = accept.some(s => /^video\//.test(s) || /^\.(mp4|mov|m4v|webm|avi|mkv)$/.test(s));
    const image = accept.some(s => /^image\//.test(s) || /^\.(png|jpe?g|webp|gif)$/.test(s));
    let active = true;
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (parent.hidden || parent.getAttribute?.("aria-hidden") === "true" || style.display === "none" || style.visibility === "hidden") { active = false; break; }
    }
    const connected = node.isConnected === true;
    const enabled = node.disabled !== true;
    const empty = node.files?.length === 0;
    return { index, kind: video && !image ? "VIDEO" : image ? "IMAGE" : accept.every(s => !s) ? "UNSPECIFIED" : "OTHER",
      connected, enabled, empty, active };
  });
  const eligible = items.filter(item => item.connected && item.enabled && item.empty && item.active && item.kind === "VIDEO");
  return { total: nodes.length, items, eligible_indices: nodes.length <= 64 ? eligible.map(item => item.index) : [] };
}

async function waitForVideoInputCensus(session, page) {
  let census = { total: 0, items: [], eligible_indices: [] };
  await session.waitForCondition(page, async () => {
    census = await page.locator(VIDEO_INPUT_SELECTOR).evaluateAll(kuaishouVideoInputCensus);
    // Multiple eligible nodes are an immediate ambiguity, never a reason to
    // pick the first. Zero nodes can simply be the SPA mounting asynchronously.
    return census.eligible_indices.length > 0 || census.items.some(item => item.kind === "VIDEO" && !item.empty);
  }, { timeoutMs: 15_000, intervalMs: 500 });
  return census;
}

// Read-only, bounded diagnostics of an EXISTING compose tab. These observations
// never grant permission to upload, overwrite a draft or submit a different tab.
function kuaishouComposeDiagnosticsInPage() {
  const fileInputsCss = __sel.css('file_inputs').join(','), editorsCss = __sel.css('editor_census').join(','); // eslint-disable-line no-undef -- Round 5 (B5): from the map
  const visible = node => {
    const rect = node.getBoundingClientRect(); const style = getComputedStyle(node);
    return node.isConnected && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const text = String(document.body?.innerText || '');
  const inputs = Array.from(document.querySelectorAll(fileInputsCss));
  const selected = inputs.flatMap(input => Array.from(input.files || [])).filter(file => String(file.type).startsWith('video/'));
  const editors = Array.from(document.querySelectorAll(editorsCss)).filter(visible);
  const labels = Array.from(document.querySelectorAll('button,[role="button"],label')).filter(visible).map(n => String(n.innerText || n.textContent || '').trim());
  // “重新上传” also labels the normal replace-video control on a ready form.
  const failureMarkers = ['上传失败','网络异常','格式不支持','上传出错','视频上传失败'].filter(marker => text.includes(marker));
  return {selected_video_count: selected.length, selected_video_sizes: selected.slice(0,4).map(file => file.size),
    editor_count: editors.length, editable_editor_count: editors.filter(n => !n.disabled && !n.readOnly).length,
    video_element_count: document.querySelectorAll('video').length,
    cover_control_labels: [...new Set(labels.filter(label => /^(?:上传新封面|上传封面|更换封面|编辑封面|设置封面|封面设置)$/.test(label)))].slice(0,8),
    cover_text_present: /上传新封面|上传封面|更换封面|编辑封面|封面预览|设置封面|封面设置/.test(text),
    busy_text_present: /上传中|转码中|处理中|取消上传/.test(text),
    failure_markers: failureMarkers,
    percentage_values: [...new Set((text.match(/\b\d{1,3}(?:\.\d+)?%/g) || []).map(s => Number(s.slice(0,-1))).filter(n => n >= 0 && n <= 100))].slice(0,12),
    old_draft_prompt: /还有上次未发布的视频|继续编辑/.test(text)};
}
export const kuaishouComposeDiagnostics = KS.bind('compose', kuaishouComposeDiagnosticsInPage);

async function readKuaishouBoundVideoPreviewInPage({expectedSize,expectedSha256}) {
  const modalCss=__sel.css('preview_modal_scope').join(','); // eslint-disable-line no-undef -- Round 5 (B5): from the map
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&!n.closest?.(modalCss);};
  const videos=Array.from(document.querySelectorAll('video')).filter(visible);
  const result={count:videos.length,source_kind:'NONE',sha256_matched:false,reason:'NO_UNIQUE_VISIBLE_PREVIEW'};
  if(videos.length!==1)return result;
  const video=videos[0],source=String(video.currentSrc||video.src||'');
  let url;try{url=new URL(source);}catch{return result;}
  result.source_kind=url.protocol==='blob:'?'BLOB':(['https:','http:'].includes(url.protocol)?'REMOTE':'OTHER');
  if(location.origin!=='https://cp.kuaishou.com'||url.protocol!=='blob:'||url.origin!==location.origin){result.reason='NOT_SAME_ORIGIN_BLOB';return result;}
  if(!Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>268435456||!/^[a-f0-9]{64}$/.test(expectedSha256))return result;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
  try {
    const response=await fetch(source,{signal:controller.signal,credentials:'omit',redirect:'error'});
    if(!response.ok||!response.body?.getReader){result.reason='BLOB_READ_FAILED';return result;}
    const reader=response.body.getReader(),chunks=[];let size=0;
    for(;;){const p=await reader.read();if(p.done)break;size+=p.value.byteLength;if(size>expectedSize){await reader.cancel();result.reason='SIZE_MISMATCH';return result;}chunks.push(p.value);}
    if(size!==expectedSize){result.reason='SIZE_MISMATCH';return result;}
    const bytes=new Uint8Array(size);let at=0;for(const c of chunks){bytes.set(c,at);at+=c.byteLength;}
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    const after=Array.from(document.querySelectorAll('video')).filter(visible);
    if(after.length!==1||after[0]!==video||String(video.currentSrc||video.src||'')!==source){result.reason='PREVIEW_DRIFT';return result;}
    result.sha256_matched=digest===expectedSha256;result.reason=result.sha256_matched?'SOURCE_BYTES_MATCHED':'SHA_MISMATCH';return result;
  }catch{result.reason='BLOB_READ_FAILED';return result;}finally{clearTimeout(timer);}
}
export const readKuaishouBoundVideoPreview = KS.bind('compose', readKuaishouBoundVideoPreviewInPage);

// A continuation adopts a persisted original target; it does not select another
// video. A ready, unique visible preview proves UI readiness, not source bytes.
// Whole-page caption/help text is deliberately not upload-progress evidence.
function readKuaishouReadyVideoPreviewInPage() {
  // Round 5 (B5): from the map, as written there.
  const css = name => __sel.css(name).join(','); // eslint-disable-line no-undef
  const cardCss = css('video_card'), statusCss = css('video_card_status'), statusExclusionCss = css('video_status_exclusion');
  const visible = node => {
    if (!node?.isConnected) return false;
    const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' &&
      style.visibility !== 'hidden' && style.opacity !== '0';
  };
  const dialogs = css('preview_modal_scope_wide');
  const videos = Array.from(document.querySelectorAll('video')).filter(node => visible(node) && !node.closest(dialogs));
  const result = { count: videos.length, ready: false, source_kind: 'NONE', busy: false,
    upload_failed: false, old_draft_prompt: false, byte_identity_verified: false };
  if (location.origin !== 'https://cp.kuaishou.com' || location.pathname !== '/article/publish/video' || videos.length !== 1) return result;
  const video = videos[0];
  const source = String(video.currentSrc || video.src || '');
  let url;
  try { url = new URL(source); } catch { return result; }
  result.source_kind = url.protocol === 'blob:' ? 'BLOB' : url.protocol === 'https:' ? 'REMOTE' : 'OTHER';
  if (!['BLOB', 'REMOTE'].includes(result.source_kind) || (url.protocol === 'blob:' && url.origin !== location.origin)) return result;
  const card = video.closest(cardCss) ?? video.parentElement;
  const statusNodes = card ? Array.from(card.querySelectorAll(statusCss))
    .filter(node => visible(node) && !node.closest(statusExclusionCss)) : [];
  const status = statusNodes.map(node => String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim());
  result.busy = status.some(text => /上传中|正在上传|转码中|处理中|取消上传/.test(text)) || statusNodes.some(node => {
    if (node.getAttribute('role') !== 'progressbar') return false;
    const value = node.getAttribute('aria-valuenow');
    return value === null || !Number.isFinite(Number(value)) || Number(value) < 100;
  });
  result.upload_failed = status.some(text => /上传失败|网络异常|格式不支持|上传出错|视频上传失败/.test(text));
  result.old_draft_prompt = Array.from(document.querySelectorAll(dialogs)).some(node => visible(node) && /还有上次未发布的视频/.test(node.innerText || node.textContent || ''));
  result.ready = !result.busy && !result.upload_failed && !result.old_draft_prompt && video.error == null &&
    Number(video.readyState) >= 2 && Number(video.videoWidth) > 0 && Number(video.videoHeight) > 0 &&
    Number.isFinite(video.duration) && video.duration > 0;
  return result;
}
export const readKuaishouReadyVideoPreview = KS.bind('compose', readKuaishouReadyVideoPreviewInPage);

function readKuaishouCoverEntryDiagnosticsInPage() {
  const labels=['上传新封面','上传封面','更换封面','编辑封面','封面设置'];
  const nodes=Array.from(document.querySelectorAll(__sel.css('cover_entry_candidates').join(','))).filter(n=>{ // eslint-disable-line no-undef -- Round 5 (B5)
    const r=n.getBoundingClientRect(),s=getComputedStyle(n);
    return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&labels.includes(String(n.innerText||n.textContent||'').trim());
  });
  return {count:nodes.length,truncated:nodes.length>16,items:nodes.slice(0,16).map(n=>({tag:n.tagName,
    classes:String(n.className||'').split(/\s+/).filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8),
    label:String(n.innerText||n.textContent||'').trim(),pointer:getComputedStyle(n).cursor==='pointer',
    semantic_leaf:!nodes.some(other=>other!==n&&n.contains(other)),
    ancestors:(()=>{const out=[];let p=n.parentElement;for(let depth=0;p&&depth<4;depth++,p=p.parentElement)out.push({
      tag:p.tagName,classes:String(p.className||'').split(/\s+/).filter(v=>/^[_A-Za-z][_A-Za-z0-9-]{0,79}$/.test(v)).slice(0,8),
      image_count:p.querySelectorAll('img').length,video_count:p.querySelectorAll('video').length});return out;})()}))};
}
export const readKuaishouCoverEntryDiagnostics = KS.bind('compose', readKuaishouCoverEntryDiagnosticsInPage);

export function readKuaishouIdentityFromVisibleDom({ expectedDisplayName: rawExpectedDisplayName } = {}) {
  const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  const expected = normalize(rawExpectedDisplayName);
  const visible = (node) => {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0" && rect.width > 0 && rect.height > 0;
  };
  const elements = Array.from(document.querySelectorAll("body *")).filter(visible);
  const texts = elements.map((node) => normalize(node.innerText || node.textContent || "")).filter(Boolean);
  const bodyText = normalize(document.body?.innerText || document.body?.textContent || "");
  const loginMarkerPresent = /(?:扫码登录|请先登录|登录失效|手机号登录|验证码登录)/.test(bodyText);

  const stableIds = new Set();
  for (const text of texts) {
    // `快手号` is the public, human-facing account identifier.  Do not accept
    // generic `userId` / `账号ID` labels because they can be implementation IDs.
    const match = text.match(/(?:^|\s)快手号\s*[:：]?\s*([A-Za-z0-9_-]{3,64})(?=\s|$)/);
    if (match) stableIds.add(match[1]);
  }

  const labelledNames = new Set();
  for (const text of texts) {
    const match = text.match(/^(?:账号昵称|帐号昵称|创作者昵称|昵称)\s*[:：]\s*(.{1,100})$/);
    if (match && !/快手号/.test(match[1])) labelledNames.add(normalize(match[1]));
  }
  const exactNameVisible = expected.length > 0 && texts.some((text) => text === expected);
  const nameCandidates = [...labelledNames];
  const observedDisplayName = nameCandidates.length === 1
    ? nameCandidates[0]
    : (nameCandidates.length === 0 && exactNameVisible ? expected : null);
  const nameVerified = observedDisplayName === expected && !loginMarkerPresent;
  const stableIdCandidates = [...stableIds];
  const observedStableId = nameVerified && stableIdCandidates.length === 1 ? stableIdCandidates[0] : null;

  return {
    source: "VISIBLE_MANAGEMENT_DOM_ONLY",
    loginMarkerPresent,
    observedDisplayName,
    observedStableId,
    nameVerified,
    stableIdVerified: observedStableId !== null,
    nameSource: nameCandidates.length === 1 ? "visible_label:nickname" : (exactNameVisible ? "visible_exact_text" : "none"),
    stableIdSource: observedStableId === null ? "none" : "visible_label:快手号",
    displayNameCandidateCount: nameCandidates.length || (exactNameVisible ? 1 : 0),
    stableIdCandidateCount: stableIdCandidates.length,
    ambiguous: nameCandidates.length > 1 || stableIdCandidates.length > 1
  };
}

export function parseKuaishouCopy(raw) {
  const value = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  const structured = readStructuredPublishCopy("kuaishou", value);
  const title = clean(structured?.title ?? value.match(/(?:^|\n)\s*标题\s*[:：]\s*([^\n]+)/)?.[1]);
  const description = clean(structured?.description ?? value.match(/(?:^|\n)\s*描述\s*[:：]\s*([\s\S]+)$/)?.[1]);
  if (!title || !description) fail("KUAISHOU_COPY_FIELDS_MISSING", "快手文案必须显式包含标题和描述");
  assertPublishCopyFields({ title, description });
  return { title, caption: description };
}

async function verifyAsset(asset, label, { expectedText = null } = {}) {
  if (!asset || typeof asset.path !== "string" || !isAbsolute(asset.path) || !/^[0-9a-f]{64}$/.test(asset.sha256 ?? "")) {
    fail("KUAISHOU_SEALED_ASSET_INVALID", `${label}缺少Host密封绝对路径或SHA-256`);
  }
  const info = await lstat(asset.path).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0) fail("KUAISHOU_SEALED_ASSET_INVALID", `${label}不是受保护的常规文件`);
  const actual = await realpath(asset.path);
  if (actual !== asset.path || await fileDigest(actual) !== asset.sha256) fail("KUAISHOU_SEALED_ASSET_DRIFT", `${label}与批准摘要不一致`);
  if (expectedText !== null) {
    const observed = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(actual));
    if (observed !== expectedText) fail("KUAISHOU_SEALED_COPY_DRIFT", "快手密封文案文本与字节不一致");
  }
  return { ...asset, path: actual, byteSize: info.size };
}

async function requireSealedAssets(input) {
  const sealed = input?.sealedAssets;
  const video = sealed?.video;
  const copy = sealed?.copy;
  const portrait = sealed?.covers?.portrait_3_4;
  if (!video?.path || !/^[0-9a-f]{64}$/.test(video.sha256 ?? "") ||
      !copy?.path || !/^[0-9a-f]{64}$/.test(copy.sha256 ?? "") ||
      !portrait?.path || !/^[0-9a-f]{64}$/.test(portrait.sha256 ?? "") ||
      typeof copy.text !== "string" || !copy.text.trim()) {
    fail("KUAISHOU_SEALED_ASSETS_REQUIRED", "快手只接受Host密封的视频、文案和封面");
  }
  const [verifiedVideo, verifiedCopy, verifiedPortrait] = await Promise.all([
    verifyAsset(video, "video"),
    verifyAsset(copy, "copy", { expectedText: copy.text }),
    verifyAsset(portrait, "covers.portrait_3_4")
  ]);
  if (input.plan?.copy?.sha256 && input.plan.copy.sha256 !== verifiedCopy.sha256) fail("KUAISHOU_COPY_BINDING_DRIFT", "快手密封文案与批准plan不一致");
  if (typeof input.plan?.copy?.inline === "string" && input.plan.copy.inline.trim() !== verifiedCopy.text.trim()) fail("KUAISHOU_COPY_BINDING_DRIFT", "快手inline文案与密封字节不一致");
  if (input.plan?.covers?.portrait_3_4?.sha256 && input.plan.covers.portrait_3_4.sha256 !== verifiedPortrait.sha256) fail("KUAISHOU_COVER_BINDING_DRIFT", "快手密封封面与批准plan不一致");
  if (input.plan?.publish_intent !== "NEW" || input.plan?.replace_target !== "" || input.plan?.schedule !== "IMMEDIATE") {
    fail("KUAISHOU_UNSUPPORTED_PUBLISH_PLAN", "快手驱动只接受已批准的IMMEDIATE NEW计划");
  }
  const directRealFootage = input.directHumanExecution === true &&
    input.plan?.aigc_disclosure === "NOT_APPLICABLE_REAL_FOOTAGE";
  if (input.plan?.aigc_disclosure !== "PLATFORM_UI_REQUIRED" && !directRealFootage) {
    fail("KUAISHOU_AIGC_DISCLOSURE_REQUIRED", "快手计划必须显式绑定平台AIGC披露");
  }
  if (typeof input.plan?.work_match?.text !== "string" || !input.plan.work_match.text.trim()) {
    fail("KUAISHOU_WORK_MATCH_REQUIRED", "快手驱动缺少已批准的行级查重文本");
  }
  const parsedCopy = parseKuaishouCopy(verifiedCopy.text);
  if (input.plan.work_match.mode !== "description_contains" || !parsedCopy.caption.includes(clean(input.plan.work_match.text))) {
    fail("KUAISHOU_WORK_MATCH_COPY_DRIFT", "快手仅接受绑定到真实描述字段的description_contains查重文本");
  }
  return {
    video: verifiedVideo,
    copy: { ...verifiedCopy, ...parsedCopy },
    portrait: verifiedPortrait,
    aigcDisclosure: input.plan.aigc_disclosure,
    aigcDisclosureRequired: !directRealFootage
  };
}

function safeUrlPath(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin === ORIGIN ? parsed.pathname : "UNEXPECTED_ORIGIN";
  } catch {
    return "INVALID_URL";
  }
}

function shortRef(prefix, input) {
  return `${prefix}/${createHash("sha256").update(String(input)).digest("hex").slice(0, 24)}`;
}

function digestText(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function optionalComposePageLifecycle(input) {
  const lifecycle = input?.composePageLifecycle;
  if (lifecycle === undefined || lifecycle === null) return null;
  if (typeof lifecycle !== "object" ||
      typeof lifecycle.recordOwned !== "function" ||
      typeof lifecycle.recordFileBound !== "function" ||
      typeof lifecycle.recordPrepared !== "function" ||
      typeof lifecycle.recordTerminal !== "function" ||
      !SAFE_RESUME_ID.test(input?.intentId ?? "") ||
      !SAFE_PACKAGE_ID.test(input?.packageId ?? "") ||
      input?.idempotencyKey !== `${input.intentId}:kuaishou:upload`) {
    fail("KUAISHOU_COMPOSE_LIFECYCLE_INVALID", "快手页面生命周期接口或intent/package/upload绑定不完整");
  }
  return lifecycle;
}

function assertExactPlainObject(value, keys, code, label, { frozen = false } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(code, `快手${label}必须是普通数据对象`);
  }
  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Object.keys(value).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(value, key)) ||
      Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value")) ||
      (frozen && !Object.isFrozen(value))) {
    fail(code, `快手${label}字段集合或不可变约束无效`);
  }
}

function expectedFileBindingDigest(asset, mediaKind) {
  return digestText(JSON.stringify({
    selectedInputCount: 1,
    selectedFileCount: 1,
    observedName: basename(asset.path),
    observedSize: Number(asset.byteSize),
    observedSha256: asset.sha256,
    expectedName: basename(asset.path),
    expectedSize: Number(asset.byteSize),
    expectedSha256: asset.sha256,
    mediaKind
  }));
}

function blobBindingDigest(asset) {
  return digestText(JSON.stringify({schema_version:'kuaishou-source-blob-binding.v1',origin:ORIGIN,
    size:asset.byteSize,sha256:asset.sha256}));
}

function visibleVideoBindingDigest(asset) {
  return digestText(JSON.stringify({schema_version:'kuaishou-visible-video-binding.v1',origin:ORIGIN,path:PUBLISH_PATH,
    source_video_sha256:asset.sha256,proof_scope:'VISIBLE_READY_PREVIEW',byte_identity_verified:false}));
}

function knownVideoBinding(asset, digest) {
  return [blobBindingDigest(asset),expectedFileBindingDigest(asset,'video'),visibleVideoBindingDigest(asset)].includes(digest);
}

function imageSelectionBindingDigest(asset) {
  return digestText(JSON.stringify({schema_version:'image-selection-binding.v1',origin:ORIGIN,path:PUBLISH_PATH,
    proof_scope:'EXACT_NODE_TRUSTED_SELECTION_EVENT',name:basename(asset.path),size:asset.byteSize,sha256:asset.sha256}));
}

function decodedCoverBindingDigest(asset) {
  return digestText(JSON.stringify({schema_version:'kuaishou-decoded-cover-binding.v1',origin:ORIGIN,path:PUBLISH_PATH,
    proof_scope:'EXACT_DECODED_UPLOAD_PIXELS',size:asset.byteSize,sha256:asset.sha256}));
}

function visibleCoverBindingDigest(asset, previewDigest, scope='OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW') {
  return digestText(JSON.stringify({schema_version:'kuaishou-visible-cover-binding.v1',origin:ORIGIN,path:PUBLISH_PATH,
    proof_scope:scope,expected_asset_sha256:asset.sha256,
    preview_sha256:previewDigest,byte_identity_verified:false}));
}

async function currentVideoBinding(page, asset, scope='FILE_LIST', retainedDigest=null) {
  if(scope==='VISIBLE_READY_PREVIEW') {
    const preview=await page.evaluate(readKuaishouReadyVideoPreview);
    const verified=preview?.count===1&&preview.ready===true;
    return {verified,digest:verified?(retainedDigest??visibleVideoBindingDigest(asset)):null,
      scope:'VISIBLE_READY_PREVIEW',byte_identity_verified:false,preview};
  }
  if(scope==='FILE_LIST')return sealedFileBindingSnapshot(page,asset,'video');
  if(scope!=='SAME_ORIGIN_BLOB')return {verified:false,digest:null};
  const file=await sealedFileBindingSnapshot(page,asset,'video');
  if(file.selectedInputCount!==0||file.selectedFileCount!==0)return {verified:false,digest:null};
  const p=await page.evaluate(readKuaishouBoundVideoPreview,{expectedSize:asset.byteSize,expectedSha256:asset.sha256});
  const verified=p?.count===1&&p.source_kind==='BLOB'&&p.sha256_matched===true&&p.reason==='SOURCE_BYTES_MATCHED';
  return {verified,digest:verified?blobBindingDigest(asset):null};
}

function resumeWorkMatchDigest(workMatch) {
  return digestText(JSON.stringify({
    mode: workMatch.mode,
    text_sha256: digestText(clean(workMatch.text))
  }));
}

function resumeStateSha256(state) {
  const canonical = Object.fromEntries(Object.keys(state).sort().map((key) => [key, state[key]]));
  return digestText(`${JSON.stringify(canonical)}\n`);
}

function makeKuaishouResumeState({ descriptor, uploadRef, input, account, assets,
  videoBindingDigest, videoBindingScope='FILE_LIST', coverBindingDigest, coverBindingScope='EXACT_NODE_TRUSTED_SELECTION_EVENT', coverPreviewDigest: preparedCoverPreviewDigest,
  boundSelfDraftIdentity }) {
  if (!descriptor || typeof descriptor !== "object" ||
      !SAFE_TARGET_ID.test(descriptor.target_id ?? "") ||
      descriptor.origin !== ORIGIN || descriptor.path !== PUBLISH_PATH) {
    fail("KUAISHOU_RESUME_STATE_INVALID", "快手恢复状态缺少精确操作页target绑定");
  }
  const state = {
    schema_version: videoBindingScope==='VISIBLE_READY_PREVIEW'?'kuaishou-compose-resume-state.v6':['OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW','ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW'].includes(coverBindingScope)?'kuaishou-compose-resume-state.v5':coverBindingScope==='EXACT_DECODED_UPLOAD_PIXELS'?'kuaishou-compose-resume-state.v4':'kuaishou-compose-resume-state.v3',
    video_binding_scope: videoBindingScope,
    cover_binding_scope: coverBindingScope,
    platform: "kuaishou",
    intent_id: SAFE_RESUME_ID.test(input.intentId ?? "") ? input.intentId : null,
    package_id: SAFE_PACKAGE_ID.test(input.packageId ?? "") ? input.packageId : null,
    upload_idempotency_key: SAFE_RESUME_ID.test(input.idempotencyKey ?? "") ? input.idempotencyKey : null,
    target_id: descriptor.target_id,
    origin: ORIGIN,
    path: PUBLISH_PATH,
    upload_ref: uploadRef,
    package_digest: input.packageDigest,
    account,
    identity_check_mode: identityCheckMode(input.identityCheckMode),
    direct_human_execution: input.directHumanExecution === true,
    aigc_disclosure: assets.aigcDisclosure,
    aigc_disclosure_required: assets.aigcDisclosureRequired,
    video_sha256: assets.video.sha256,
    copy_sha256: assets.copy.sha256,
    cover_sha256: assets.portrait.sha256,
    caption_sha256: digestText(assets.copy.caption),
    work_match_sha256: resumeWorkMatchDigest(input.plan.work_match),
    video_file_binding_sha256: videoBindingDigest,
    cover_file_binding_sha256: coverBindingDigest,
    cover_preview_sha256: preparedCoverPreviewDigest,
    bound_self_draft_identity: boundSelfDraftIdentity
  };
  assertExactPlainObject(state, [...KUAISHOU_RESUME_STATE_KEYS,'video_binding_scope','cover_binding_scope'], "KUAISHOU_RESUME_STATE_INVALID", "恢复状态");
  for (const [key, value] of Object.entries(state)) {
    if (key.endsWith("_sha256") || key === "package_digest") {
      if (!HEX64.test(value ?? "")) fail("KUAISHOU_RESUME_STATE_INVALID", `快手恢复状态${key}不是SHA-256`);
    }
  }
  if (!/^kuaishou-draft\/[a-f0-9]{24}$/u.test(uploadRef ?? "") ||
      typeof account !== "string" || !account || [...account].length > 100 ||
      /[\u0000-\u001f\u007f\\]/u.test(account) ||
      !(state.intent_id === null || SAFE_RESUME_ID.test(state.intent_id)) ||
      !(state.package_id === null || SAFE_PACKAGE_ID.test(state.package_id)) ||
      !(state.upload_idempotency_key === null || SAFE_RESUME_ID.test(state.upload_idempotency_key)) ||
      !(boundSelfDraftIdentity === null || SAFE_ROW_IDENTITY.test(boundSelfDraftIdentity))) {
    fail("KUAISHOU_RESUME_STATE_INVALID", "快手恢复状态固定字段无效");
  }
  return Object.freeze(state);
}

function assertKuaishouResumeState(state, { input, account, assets }) {
  const visibleVideo=state?.schema_version==='kuaishou-compose-resume-state.v6';
  const visibleCover=state?.schema_version==='kuaishou-compose-resume-state.v5'||visibleVideo&&['OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW','ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW'].includes(state.cover_binding_scope);
  const decodedCover=state?.schema_version==='kuaishou-compose-resume-state.v4'||visibleVideo&&state.cover_binding_scope==='EXACT_DECODED_UPLOAD_PIXELS';
  const eventCover=visibleVideo||visibleCover||decodedCover||state?.schema_version==='kuaishou-compose-resume-state.v3';
  const legacyBlob=state?.schema_version==='kuaishou-compose-resume-state.v2';
  const blob=(eventCover||legacyBlob)&&state.video_binding_scope==='SAME_ORIGIN_BLOB';
  assertExactPlainObject(state, eventCover?[...KUAISHOU_RESUME_STATE_KEYS,'video_binding_scope','cover_binding_scope']:legacyBlob?[...KUAISHOU_RESUME_STATE_KEYS,'video_binding_scope']:KUAISHOU_RESUME_STATE_KEYS, "KUAISHOU_RESUME_STATE_INVALID", "恢复状态");
  if ((visibleCover&&!['OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW','ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW'].includes(state.cover_binding_scope)) || (visibleVideo?(state.video_binding_scope!=='VISIBLE_READY_PREVIEW'||state.direct_human_execution!==true||
      !['OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW','ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW','EXACT_DECODED_UPLOAD_PIXELS','EXACT_NODE_TRUSTED_SELECTION_EVENT'].includes(state.cover_binding_scope)||
      !knownVideoBinding(assets.video,state.video_file_binding_sha256)):
      eventCover?(!['FILE_LIST','SAME_ORIGIN_BLOB'].includes(state.video_binding_scope)||state.cover_binding_scope!==(visibleCover?state.cover_binding_scope:decodedCover?'EXACT_DECODED_UPLOAD_PIXELS':'EXACT_NODE_TRUSTED_SELECTION_EVENT')):
      legacyBlob?state.video_binding_scope!=='SAME_ORIGIN_BLOB':state.schema_version !== KUAISHOU_RESUME_STATE_SCHEMA) || state.platform !== "kuaishou" ||
      !SAFE_RESUME_ID.test(state.intent_id ?? "") || !SAFE_PACKAGE_ID.test(state.package_id ?? "") ||
      !SAFE_RESUME_ID.test(state.upload_idempotency_key ?? "") ||
      !SAFE_TARGET_ID.test(state.target_id ?? "") || state.origin !== ORIGIN || state.path !== PUBLISH_PATH ||
      !/^kuaishou-draft\/[a-f0-9]{24}$/u.test(state.upload_ref ?? "") ||
      typeof state.account !== "string" || !state.account || [...state.account].length > 100 ||
      !Object.values(CREATOR_IDENTITY_CHECK_MODES).includes(state.identity_check_mode) ||
      typeof state.direct_human_execution !== "boolean" ||
      !["PLATFORM_UI_REQUIRED", "NOT_APPLICABLE_REAL_FOOTAGE"].includes(state.aigc_disclosure) ||
      typeof state.aigc_disclosure_required !== "boolean" ||
      !(state.bound_self_draft_identity === null || SAFE_ROW_IDENTITY.test(state.bound_self_draft_identity))) {
    fail("KUAISHOU_RESUME_STATE_INVALID", "快手恢复状态固定字段无效");
  }
  for (const [key, value] of Object.entries(state)) {
    if ((key.endsWith("_sha256") || key === "package_digest") && !HEX64.test(value ?? "")) {
      fail("KUAISHOU_RESUME_STATE_INVALID", `快手恢复状态${key}不是SHA-256`);
    }
  }
  const exact = {
    platform: "kuaishou",
    intent_id: input.intentId,
    package_id: input.packageId,
    upload_idempotency_key: input.idempotencyKey,
    package_digest: input.packageDigest,
    account,
    identity_check_mode: identityCheckMode(input.identityCheckMode),
    direct_human_execution: input.directHumanExecution === true,
    aigc_disclosure: assets.aigcDisclosure,
    aigc_disclosure_required: assets.aigcDisclosureRequired,
    video_sha256: assets.video.sha256,
    copy_sha256: assets.copy.sha256,
    cover_sha256: assets.portrait.sha256,
    caption_sha256: digestText(assets.copy.caption),
    work_match_sha256: resumeWorkMatchDigest(input.plan.work_match),
    video_file_binding_sha256: visibleVideo?state.video_file_binding_sha256:blob?blobBindingDigest(assets.video):expectedFileBindingDigest(assets.video, "video"),
    cover_file_binding_sha256: visibleCover?visibleCoverBindingDigest(assets.portrait,state.cover_preview_sha256,state.cover_binding_scope):decodedCover?decodedCoverBindingDigest(assets.portrait):eventCover?imageSelectionBindingDigest(assets.portrait):expectedFileBindingDigest(assets.portrait, "image")
  };
  for (const [key, value] of Object.entries(exact)) {
    if (state[key] !== value) fail("KUAISHOU_RESUME_STATE_DRIFT", `快手恢复状态${key}与当前密封输入不一致`);
  }
  return state;
}

function assertComposePageBinding(binding, { input, resumeState, assets }) {
  assertExactPlainObject(binding, COMPOSE_PAGE_RESUME_BINDING_KEYS, "KUAISHOU_COMPOSE_BINDING_INVALID", "恢复绑定", { frozen: true });
  assertExactPlainObject(binding.owner, COMPOSE_PAGE_RESUME_OWNER_KEYS, "KUAISHOU_COMPOSE_BINDING_INVALID", "恢复绑定owner", { frozen: true });
  assertExactPlainObject(binding.state, COMPOSE_PAGE_RESUME_STATE_KEYS, "KUAISHOU_COMPOSE_BINDING_INVALID", "恢复绑定state", { frozen: true });
  const owner = binding.owner;
  const bindingState = binding.state;
  if (binding.schema_version !== COMPOSE_PAGE_RESUME_BINDING_SCHEMA ||
      !SAFE_RESUME_ID.test(owner.intent_id ?? "") || !SAFE_PACKAGE_ID.test(owner.package_id ?? "") ||
      !HEX64.test(owner.source_video_sha256 ?? "") || owner.platform !== "kuaishou" ||
      !SAFE_TARGET_ID.test(owner.target_id ?? "") || owner.origin !== ORIGIN || owner.path !== PUBLISH_PATH ||
      !SAFE_RESUME_ID.test(owner.upload_idempotency_key ?? "") ||
      bindingState.revision !== 2 || bindingState.state !== "PREPARED" ||
      !HEX64.test(bindingState.video_file_binding_sha256 ?? "") ||
      !HEX64.test(bindingState.resume_state_sha256 ?? "") || bindingState.submit_attempt_count !== 0) {
    fail("KUAISHOU_COMPOSE_BINDING_INVALID", "快手恢复绑定投影字段值无效");
  }
  const exactOwner = {
    intent_id: resumeState.intent_id,
    package_id: resumeState.package_id,
    source_video_sha256: resumeState.video_sha256,
    platform: resumeState.platform,
    target_id: resumeState.target_id,
    origin: resumeState.origin,
    path: resumeState.path,
    upload_idempotency_key: resumeState.upload_idempotency_key
  };
  for (const [key, value] of Object.entries(exactOwner)) {
    if (owner[key] !== value) fail("KUAISHOU_COMPOSE_BINDING_DRIFT", `快手恢复绑定owner.${key}与恢复状态不一致`);
  }
  if (owner.intent_id !== input.intentId || owner.package_id !== input.packageId ||
      owner.source_video_sha256 !== assets.video.sha256 || owner.upload_idempotency_key !== input.idempotencyKey ||
      owner.upload_idempotency_key !== `${owner.intent_id}:kuaishou:upload` ||
      bindingState.video_file_binding_sha256 !== resumeState.video_file_binding_sha256 ||
      bindingState.resume_state_sha256 !== resumeStateSha256(resumeState)) {
    fail("KUAISHOU_COMPOSE_BINDING_DRIFT", "快手恢复绑定与当前operation、密封视频或PREPARED摘要不一致");
  }
  return binding;
}

function validManagementClock(hour, minute, second = "0") {
  return Number(hour) >= 0 && Number(hour) <= 23 && Number(minute) >= 0 && Number(minute) <= 59 &&
    Number(second) >= 0 && Number(second) <= 59;
}

function validManagementMonthDay(year, month, day) {
  const numericYear = year === null ? 2000 : Number(year);
  const numericMonth = Number(month);
  const numericDay = Number(day);
  if (!Number.isInteger(numericYear) || numericYear < 2000 || numericYear > 2999 ||
      !Number.isInteger(numericMonth) || !Number.isInteger(numericDay)) return false;
  const instant = new Date(Date.UTC(numericYear, numericMonth - 1, numericDay));
  return instant.getUTCFullYear() === numericYear && instant.getUTCMonth() === numericMonth - 1 &&
    instant.getUTCDate() === numericDay;
}

function validPublishedAtText(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 120 || clean(value) !== value) return false;
  if (value === "刚刚" || /^\d{1,3}(?:秒|分钟|小时|天)前$/u.test(value)) return true;
  let match = /^(?:今天|昨日|昨天)(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) return match[1] === undefined || validManagementClock(match[1], match[2], match[3]);
  match = /^(\d{4})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) {
    return validManagementMonthDay(match[1], match[2], match[3]) &&
      (match[4] === undefined || validManagementClock(match[4], match[5], match[6]));
  }
  match = /^(\d{1,2})(?:[-/]|月)(\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  return Boolean(match && validManagementMonthDay(null, match[1], match[2]) &&
    (match[3] === undefined || validManagementClock(match[3], match[4], match[5])));
}

function publishedAtEvidence(row, text) {
  const textCandidates = [...clean(text).matchAll(PUBLISHED_AT_TOKEN_PATTERN)].map((match) => clean(match[0]));
  const declaredCandidates = Array.isArray(row?.publishedAtTexts)
    ? row.publishedAtTexts.map((value) => clean(value)).filter(Boolean)
    : (clean(row?.publishedAtText) ? [clean(row.publishedAtText)] : []);
  const declaredCount = Number.isInteger(row?.publishedAtCandidateCount) && row.publishedAtCandidateCount >= 0
    ? row.publishedAtCandidateCount
    : null;
  // The management reader isolates publication time from caption text.
  const candidates = declaredCount !== null ? declaredCandidates : textCandidates;
  const candidateCount = declaredCount ?? candidates.length;
  const publishedAtText = candidateCount === 1 && candidates.length === 1 ? candidates[0] : "";
  const declarationsAgree = declaredCandidates.length === 0 ||
    (declaredCandidates.length === 1 && declaredCandidates[0] === publishedAtText && clean(text).includes(publishedAtText));
  return {
    publishedAtText,
    candidateCount,
    valid: candidateCount === 1 && candidates.length === 1 && declarationsAgree &&
      validPublishedAtText(publishedAtText)
  };
}

function finalManagementRowDigest(platform, rowIdentity, managementStatus, publishedAtText) {
  return digestText(JSON.stringify([
    FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA,
    platform,
    rowIdentity,
    managementStatus,
    true,
    publishedAtText
  ]));
}

function normalizeManagementRows(raw) {
  const rows = Array.isArray(raw) ? raw : [];
  return rows.map((row, index) => {
    const text = clean(typeof row === "string" ? row : (row?.text || `${row?.title ?? ""} ${row?.description ?? ""} ${row?.statusText ?? ""}`));
    const timeEvidence = publishedAtEvidence(typeof row === "object" ? row : null, text);
    return {
      rowKey: clean(typeof row === "object" ? row?.rowKey : "") || `row-${index + 1}`,
      text: text.slice(0, 500),
      statusText: clean(typeof row === "object" ? row?.statusText : ""),
      statusSource: typeof row === "object" ? row?.statusSource ?? null : null,
      statusEvidencePresent: typeof row?.statusText === "string" && Object.hasOwn(row, "statusSource"),
      publishedAtText: timeEvidence.publishedAtText,
      publishedAtCandidateCount: timeEvidence.candidateCount,
      publishedAtEvidenceValid: timeEvidence.valid,
      thumbnailPresent: typeof row === "object" && row?.thumbnailPresent === true,
      privacyText: (labels => labels.length === 1 ? labels[0] : null)([...new Set(Array.isArray(row?.privacyTexts) ? row.privacyTexts.map(clean) : [])])
    };
  }).filter((row) => row.text);
}

function stableManagementRowIdentity(row) {
  const key = clean(row?.rowKey);
  return key && !/^row-\d+$/.test(key) ? key : null;
}

function finalKuaishouManagementEnvelope(row, managementStatus) {
  const rowKey = stableManagementRowIdentity(row);
  if (rowKey === null || !SAFE_ROW_IDENTITY.test(rowKey) || row?.publishedAtEvidenceValid !== true ||
      !validPublishedAtText(row?.publishedAtText) ||
      !["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(managementStatus) ||
      row?.thumbnailPresent !== true) {
    fail(
      "KUAISHOU_FINAL_MANAGEMENT_ENVELOPE_INVALID",
      "快手最终管理行缺少稳定标识、唯一合法时间、终态或封面证据",
      "UNCERTAIN"
    );
  }
  const managementRowIdentity = `key:${rowKey}`;
  const digest = finalManagementRowDigest(
    "kuaishou",
    managementRowIdentity,
    managementStatus,
    row.publishedAtText
  );
  const managementRow = {
    rowKey,
    statusText: managementStatus,
    publishedAtText: row.publishedAtText,
    thumbnailPresent: true,
    digest
  };
  const managementEvidence = {
    schema_version: FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA,
    platform: "kuaishou",
    row_identity: managementRowIdentity,
    row_digest: managementRow.digest,
    management_status: managementStatus,
    thumbnail_present: true,
    published_at_text: managementRow.publishedAtText
  };
  return { managementRowIdentity, managementRow, managementEvidence };
}

function classifyManagementState(row) {
  const text = clean(row?.statusEvidencePresent === true
    ? (["PUBLISH_TIME_ADJACENT_LABEL", "ROW_STATUS_ELEMENT"].includes(row.statusSource) ? row.statusText : "")
    : row?.text);
  if (/(?:审核未通过|未通过|发布失败|已驳回|已下架|违规)/.test(text)) return "REJECTED";
  if (/(?:已发布|发布成功)/.test(text)) return "PUBLISHED";
  if (/(?:审核中|处理中|待审核|待发布)/.test(text)) return "UNDER_REVIEW";
  if (/(?:草稿|未发布|编辑中)/.test(text)) return "DRAFT";
  return "UNKNOWN";
}

export function managementTimeMatchesSubmission(text, submittedAt, observedAt, submittedBy = observedAt) {
  if (!Number.isFinite(submittedAt) || !Number.isFinite(observedAt) || observedAt < submittedAt) return false;
  let start;
  let width = 60_000;
  if (text === "刚刚") start = observedAt - width;
  else {
    const relative = /^(\d{1,3})(秒|分钟)前$/u.exec(text);
    if (relative) {
      width = relative[2] === "秒" ? 1_000 : 60_000;
      start = observedAt - (Number(relative[1]) + 1) * width;
    } else {
      // Platform wall-clock labels use China time. Bare HH:MM labels can be
      // video durations and are never promoted to publication timestamps.
      const today = new Date(observedAt + 8 * 60 * 60_000).toISOString().slice(0, 10);
      let date = today;
      let time = /^今天\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(text);
      if (!time) {
        const full = /^(\d{4})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(text);
        if (full) {
          date = `${full[1]}-${full[2].padStart(2, "0")}-${full[3].padStart(2, "0")}`;
          time = [full[0], full[4], full[5], full[6]];
        } else {
          const short = /^(\d{1,2})(?:[-/]|月)(\d{1,2})日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(text);
          if (!short) return false;
          date = `${today.slice(0, 4)}-${short[1].padStart(2, "0")}-${short[2].padStart(2, "0")}`;
          time = [short[0], short[3], short[4], short[5]];
        }
      }
      width = time[3] === undefined ? 60_000 : 1_000;
      start = Date.parse(`${date}T${time[1].padStart(2, "0")}:${time[2]}:${time[3] ?? "00"}+08:00`);
    }
  }
  return Number.isFinite(start) && start <= submittedBy && start + width > submittedAt;
}

function visibleManagementEvidence(inspection, needle, observedAt, submission = null) {
  const matches = inspection.matches ?? [];
  if (matches.length !== 1 || inspection.readinessKnown !== true || inspection.listRootVerified !== true ||
      inspection.rowsScopedToList !== true || inspection.loadingOrErrorVisible || inspection.loginBlocked) return null;
  const row = matches[0];
  // The dedicated status element also represents review before a date exists.
  // Caption words never substitute for the platform's status label.
  const status = classifyManagementState({ text: row.statusText });
  const processing = row.statusSource === "ROW_STATUS_ELEMENT" && status === "UNDER_REVIEW" &&
    row.publishedAtCandidateCount === 0 && !row.publishedAtText;
  if (!["PUBLISH_TIME_ADJACENT_LABEL", "ROW_STATUS_ELEMENT"].includes(row.statusSource) || !row.text.includes(clean(needle)) ||
      row.thumbnailPresent !== true || (!processing && row.publishedAtEvidenceValid !== true) ||
      !["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(status)) return null;
  let correlation = null;
  if (submission !== null) {
    const baseline = submission.baseline;
    if (baseline.matches?.length !== 0 || (!processing && baseline.resultSetComplete !== true) || baseline.rowsTruncated ||
        baseline.rawVisibleRowCount !== baseline.rows.length ||
        !["EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"].includes(baseline.negativeProof) ||
        (processing ? (!Number.isFinite(submission.submittedAt) || observedAt < submission.submittedAt || observedAt - submission.submittedAt > 120_000)
          : !managementTimeMatchesSubmission(row.publishedAtText, submission.submittedAt, observedAt))) return null;
    correlation = {
      submitted_at: new Date(submission.submittedAt).toISOString(),
      baseline_match_count: 0,
      baseline_negative_proof: true,
      timestamp_matches_submission: !processing,
      ...(processing ? { click_confirmed:true, baseline_inspection_complete:true, post_submit_inspection_complete:true } : {})
    };
  }
  return {
    schema_version: "baishang-visible-management-evidence.v1",
    platform: "kuaishou",
    proof_scope: processing ? "SUBMITTED_PROCESSING_ROW" : "VISIBLE_MANAGEMENT_ROW",
    row_identity: null,
    management_status: status,
    work_match_text: needle,
    row_text: row.text,
    row_text_sha256: digestText(row.text),
    thumbnail_present: true,
    published_at_text: processing ? null : row.publishedAtText,
    published_at_candidate_count: processing ? 0 : 1,
    observed_at: new Date(observedAt).toISOString(),
    page_url: MANAGE_URL,
    match_count: 1,
    source: submission === null ? "STATUS_READ" : "POST_SUBMIT",
    submission_correlation: correlation
  };
}

function managementInspectionBudget(clock, timeoutMs) {
  const startedAt = observationNow(clock);
  const startedMonotonic = performance.now();
  let stopped = false;
  const timeoutError = () => {
    const error = new Error("快手提交后管理页核验已达到整体时间上限，仅允许只读对账");
    error.code = "KUAISHOU_MANAGEMENT_ROW_UNCONFIRMED";
    error.outcome = "UNCERTAIN";
    return error;
  };
  const remaining = () => {
    const value = Math.floor(Math.min(timeoutMs - (observationNow(clock) - startedAt),
      timeoutMs - (performance.now() - startedMonotonic)));
    if (stopped || value <= 0) { stopped = true; throw timeoutError(); }
    return value;
  };
  return {
    remaining,
    stop() { stopped = true; },
    async run(operation) {
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => { stopped = true; reject(timeoutError()); }, remaining());
        });
        const result = await Promise.race([Promise.resolve().then(operation), timeout]);
        remaining();
        return result;
      } finally { clearTimeout(timer); }
    }
  };
}

async function readManagementSnapshot(page, session, needle, budget = null) {
  if (typeof session.kuaishouManagementRows !== "function") {
    fail(
      "KUAISHOU_MANAGEMENT_INSPECTION_CAPABILITY_MISSING",
      "Host session缺少固定路由、直属行和完整census的快手作品管理读取能力"
    );
  }
  budget?.remaining();
  const raw = await session.kuaishouManagementRows(page, needle);
  budget?.remaining();
  const wrapper = Array.isArray(raw) ? { rows: raw } : raw;
  const rows = normalizeManagementRows(wrapper?.rows);
  const loadingOrErrorVisible = wrapper?.loadingOrErrorVisible === true || wrapper?.loadingVisible === true || wrapper?.errorVisible === true;
  return {
    rows,
    rawVisibleRowCount: Number.isInteger(wrapper?.raw_visible_row_count) ? wrapper.raw_visible_row_count : null,
    rowsTruncated: wrapper?.rows_truncated === true,
    resultSetComplete:wrapper?.resultSetComplete===true,
    filterQueryBound:wrapper?.filter_query_bound===true,
    fullListScopeVerified:wrapper?.full_list_scope_verified===true,
    totalResultCount:Number.isInteger(wrapper?.total_result_count)?wrapper.total_result_count:null,
    listRootVerified: wrapper?.listRootVerified === true,
    rowsScopedToList: wrapper?.rowsScopedToList === true,
    emptyScopedToList: wrapper?.emptyScopedToList === true,
    rowDomMounted: wrapper?.rowDomMounted === true,
    emptyStateVisible: wrapper?.emptyStateVisible === true,
    loginBlocked: wrapper?.loginBlocked === true,
    loadingOrErrorVisible,
    // Round 9 (B1): kept apart for the list-read reason only.
    loadingVisible: wrapper?.loadingVisible === true,
    errorVisible: wrapper?.errorVisible === true,
    operatorBlocked: wrapper?.operatorBlocked === true,
    listReady: wrapper?.listReady === true,
    readinessKnown: wrapper?.rowLevel === true && [
      "listRootVerified", "rowsScopedToList", "emptyScopedToList",
      "rowDomMounted", "emptyStateVisible", "loginBlocked", "listReady"
    ]
      .every((key) => typeof wrapper?.[key] === "boolean") &&
      (["loadingOrErrorVisible", "loadingVisible", "errorVisible"].some((key) => typeof wrapper?.[key] === "boolean")) &&
      Number.isInteger(wrapper?.raw_visible_row_count) && typeof wrapper?.rows_truncated === "boolean"
  };
}

function managementRowsSignature(rows) {
  return JSON.stringify(rows.map((row) => [
    row.rowKey,
    row.text,
    row.publishedAtText,
    row.publishedAtCandidateCount,
    row.publishedAtEvidenceValid,
    row.thumbnailPresent
  ]));
}

function observationNow(clock) {
  const value = typeof clock === "function" ? Number(clock()) : Number(clock?.now?.());
  return Number.isFinite(value) && value >= 0 ? value : performance.now();
}

// Round 9 (B1): list-read completeness, huizuo-list-read.v1 (defined in
// ./list-read.js). Built here so a signed Kuaishou bundle needs no new shared
// module. Additive evidence only: it never changes a found / duplicate /
// negative decision.
function listReadRecord(complete, method, itemsSeen, matches, reason = null) {
  const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  return Object.freeze({
    schema_version: "huizuo-list-read.v1", complete: complete === true, method,
    range: "LAST_365_DAYS", // Review fix: Kuaishou's 全部作品 list and its search show the last 365 days only.
    items_seen: count(itemsSeen), matches: count(matches),
    ...(complete === true ? {} : { reason: typeof reason === "string" && reason ? reason : "READ_FAILED" })
  });
}

function attachListRead(error, value, snapshot = null) {
  try {
    if (error && typeof error === "object" && Object.isExtensible(error) && !Object.hasOwn(error, "list_read")) {
      Object.defineProperty(error, "list_read", { value, enumerable: false, writable: false, configurable: false });
      if(snapshot)Object.defineProperty(error,'managementReadObservation',{value:{
        ...Object.fromEntries(['readinessKnown', 'listRootVerified', 'rowsScopedToList', 'emptyScopedToList', 'rowDomMounted', 'emptyStateVisible', 'loginBlocked', 'loadingOrErrorVisible', 'loadingVisible', 'errorVisible', 'operatorBlocked', 'listReady', 'resultSetComplete', 'filterQueryBound', 'rowsTruncated'].map(k=>[k,typeof snapshot[k]==='boolean'?snapshot[k]:null])),
        ...Object.fromEntries(['rawVisibleRowCount', 'totalResultCount', 'sampleCount', 'stableNegativeSamples', 'stableSpanMs'].map(k=>[k,Number.isSafeInteger(snapshot[k])&&snapshot[k]>=0?snapshot[k]:null])),
        rowCount:Array.isArray(snapshot.rows)?snapshot.rows.length:null
      },enumerable:false,writable:false,configurable:false});
    }
  } catch {}
  return error;
}

function readFailureReason(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  const message = String(error?.message ?? "");
  if (/^KUAISHOU_MANAGEMENT_FILTER_/.test(code)) return "FILTER_NOT_APPLIED";
  if (/ROUTE_INVALID|PAGE_INVALID/.test(code)) return "PAGE_CHANGED";
  if (error?.name === "TimeoutError" || /时间上限|timed out|timeout|deadline/i.test(message)) return "TIMEOUT";
  return "READ_FAILED";
}

// Complete only from the reader's own complete census: the platform's
// 共N个作品 total equals the scoped direct rows (resultSetComplete; with a
// search, also bound to the query), nothing
// truncated, and a stable explicit-empty / non-target result. The list covers
// the platform's 365-day 全部作品 scope. A latched match is complete only with
// that same census and exactly one match.
function kuaishouListRead(snapshot, { method = "FULL_LIST", matches = 0 } = {}) {
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const itemsSeen = rows.length;
  const incomplete = (reason) => listReadRecord(false, method, itemsSeen, matches, reason);
  // Search absence does not prove a work is absent. Only an unfiltered
  // all-status/date-unrestricted census, or a positive search match, is complete.
  const done = () => (method === "FULL_LIST" && snapshot?.fullListScopeVerified === true || method === "SEARCH" && matches > 0
    ? listReadRecord(true, method, itemsSeen, matches) : incomplete("SCOPE_UNVERIFIED"));
  if (!snapshot) return incomplete("READ_FAILED");
  if (snapshot.loginBlocked === true) return incomplete("LOGIN_PROMPT");
  if (snapshot.operatorBlocked === true) return incomplete("BLOCKED_UI");
  if (snapshot.errorVisible === true) return incomplete("PAGE_ERROR");
  if (snapshot.readinessKnown !== true || snapshot.listRootVerified !== true) return incomplete("AMBIGUOUS_PAGE");
  if (snapshot.rowsTruncated === true) return incomplete("ROWS_TRUNCATED");
  const census = snapshot.resultSetComplete === true && snapshot.rawVisibleRowCount === itemsSeen;
  switch (snapshot.negativeProof) {
    case "EXPLICIT_EMPTY_STABLE":
    case "NON_TARGET_ROWS_STABLE":
      return census ? done() : incomplete("LIST_NOT_EXHAUSTED");
    case "MATCH_LATCHED":
      if (!census) return incomplete(method === "SEARCH" && snapshot.filterQueryBound !== true ? "FILTER_NOT_APPLIED" : "LIST_NOT_EXHAUSTED");
      return matches === 1 ? done() : incomplete("NO_STABLE_PROOF");
    default:
      if (snapshot.loadingVisible === true) return incomplete("LIST_NOT_EXHAUSTED");
      if (method === "SEARCH" && snapshot.filterQueryBound !== true) return incomplete("FILTER_NOT_APPLIED");
      if (snapshot.resultSetComplete !== true) return incomplete("LIST_NOT_EXHAUSTED");
      return incomplete("TIMEOUT");
  }
}

async function waitForStableManagementInspection(page, session, needle, clock, budget = null, listReadMethod = "FULL_LIST", requireCompleteAbsence = true) {
  const timeoutMs = Math.min(20_000, budget?.remaining() ?? 20_000);
  const intervalMs = 1_000;
  const minimumStableSamples = 3;
  const minimumStableSpanMs = 2_000;
  const maxAttempts = Math.floor(timeoutMs / intervalMs) + 1;
  let latest = null;
  let priorNegativeSignature = null;
  let stableNegativeSamples = 0;
  let stableNegativeStartedAt = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    latest = await readManagementSnapshot(page, session, needle, budget);
    const matches = latest.rows.filter((row) => row.text.includes(clean(needle)));
    if (latest.loginBlocked) {
      try { fail("KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN", "快手作品管理列表登录状态不确定", "UNCERTAIN"); }
      catch (error) { throw attachListRead(error, kuaishouListRead(latest, { method: listReadMethod, matches: matches.length })); }
    }
    if (matches.length > 0 && latest.readinessKnown && latest.listRootVerified && latest.rowsScopedToList) {
      return {
        ...latest, matches, negativeProof: "MATCH_LATCHED",
        sampleCount: attempt + 1, stableSpanMs: 0
      };
    }

    let negativeSignature = null;
    const completeRowCensus = (!requireCompleteAbsence || latest.resultSetComplete===true) && latest.rowsTruncated === false && latest.rawVisibleRowCount === latest.rows.length &&
      (listReadMethod!=="FULL_LIST"||latest.fullListScopeVerified===true);
    if (latest.readinessKnown && completeRowCensus && latest.listReady && latest.listRootVerified && latest.emptyScopedToList &&
        !latest.loadingOrErrorVisible && latest.emptyStateVisible && !latest.rowDomMounted && latest.rows.length === 0) {
      negativeSignature = "explicit-empty";
    } else if (latest.readinessKnown && completeRowCensus && latest.listReady && latest.listRootVerified && latest.rowsScopedToList &&
        !latest.loadingOrErrorVisible && !latest.emptyStateVisible && latest.rowDomMounted && latest.rows.length > 0) {
      negativeSignature = `stable-rows:${managementRowsSignature(latest.rows)}`;
    }

    if (negativeSignature === null) {
      priorNegativeSignature = null;
      stableNegativeSamples = 0;
      stableNegativeStartedAt = null;
    } else if (negativeSignature === priorNegativeSignature) {
      stableNegativeSamples += 1;
    } else {
      priorNegativeSignature = negativeSignature;
      stableNegativeSamples = 1;
      stableNegativeStartedAt = observationNow(clock);
    }

    if (negativeSignature !== null && stableNegativeSamples >= minimumStableSamples &&
        observationNow(clock) - stableNegativeStartedAt >= minimumStableSpanMs) {
      const stableSpanMs = observationNow(clock) - stableNegativeStartedAt;
      return {
        ...latest,
        matches: [],
        negativeProof: negativeSignature === "explicit-empty" ? "EXPLICIT_EMPTY_STABLE" : "NON_TARGET_ROWS_STABLE",
        sampleCount: stableNegativeSamples,
        stableSpanMs
      };
    }

    if (attempt === maxAttempts - 1) break;
    const pauseMs = Math.min(intervalMs, budget?.remaining() ?? intervalMs);
    if (typeof session.pause === "function") await session.pause(pauseMs);
    else await new Promise((resolvePromise) => setTimeout(resolvePromise, pauseMs));
  }

  try {
    fail(
      "KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN",
      "快手作品管理列表未形成稳定的行级或显式空列表证据",
      "UNCERTAIN"
    );
  } catch (error) {
    throw attachListRead(error, kuaishouListRead(latest && { ...latest, negativeProof: null }, {
      method: listReadMethod, matches: latest ? latest.rows.filter((row) => row.text.includes(clean(needle))).length : 0
    }), latest && {...latest,sampleCount:maxAttempts,stableNegativeSamples,
      stableSpanMs:stableNegativeStartedAt===null?0:Math.max(0,Math.floor(observationNow(clock)-stableNegativeStartedAt))});
  }
}

async function managementAccessEvidence(page, session) {
  const body = clean(typeof session.visibleText === "function" ? await session.visibleText(page) : await page.locator("body").innerText());
  const url = page.url();
  let officialSurface = false;
  try {
    officialSurface = new URL(url).origin === ORIGIN;
  } catch {}
  const sessionVerified = officialSurface && !/(?:扫码登录|登录失效|请登录|login)/i.test(body);
  const operatorBlocked = OPERATOR_BLOCK_MARKER.test(body);
  // A platform brand/header is not an operator capability.  Ordinary creator
  // reads proceed only from an explicit works-management/publish surface; the
  // stable list proof below then confirms that the management UI is usable.
  const operatorVerified = !operatorBlocked && /(?:作品管理|发布作品|上传视频)/.test(body);
  return { body, url, sessionVerified, operatorVerified, operatorBlocked };
}

async function waitForManagementAccessEvidence(page, session, budget = null) {
  let latest = null;
  const ready = async () => {
    budget?.remaining();
    latest = await managementAccessEvidence(page, session);
    budget?.remaining();
    return /(?:作品管理|发布作品|上传视频|暂无发布权限|无发布权限|权限不足|扫码登录|登录失效|请登录|login)/i.test(latest.body);
  };
  if (typeof session.waitForCondition === "function") {
    await session.waitForCondition(page, ready, { timeoutMs: Math.min(45_000, budget?.remaining() ?? 45_000), intervalMs: 250 });
  } else {
    const deadline = Date.now() + Math.min(45_000, budget?.remaining() ?? 45_000);
    do {
      if (await ready()) break;
      if (typeof session.pause === "function") await session.pause(250);
      else await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    } while (Date.now() < deadline);
  }
  budget?.remaining();
  return latest ?? managementAccessEvidence(page, session);
}

function attachIdentityComparison(access, expectedName, checkIdentity) {
  // Keep the only public-name comparison in one non-retrying statement. The
  // SKIPPED path never calls the matcher and never records the expected name.
  const accountVerified = checkIdentity
    ? containsExactDisplayName(access.body, expectedName)
    : false;
  return {
    ...access,
    accountVerified,
    identityCheckPerformed: checkIdentity,
    expectedDisplayName: checkIdentity ? expectedName : null,
    observedDisplayName: accountVerified ? expectedName : null
  };
}

async function waitForIdentityEvidence(page, expectedName, session, { checkIdentity = true, budget = null } = {}) {
  const access = await waitForManagementAccessEvidence(page, session, budget);
  return attachIdentityComparison(access, expectedName, checkIdentity);
}

async function waitForUploadReady(session, page, { visiblePreview = false } = {}) {
  if(visiblePreview) {
    const ready=await session.waitForCondition(page,async()=> (await page.evaluate(readKuaishouReadyVideoPreview))?.ready===true,
      {timeoutMs:15_000,intervalMs:500});
    if(!ready)return false;
    await session.pause(250);
    return (await page.evaluate(readKuaishouReadyVideoPreview))?.ready===true;
  }
  const ready = await session.waitForCondition(page, async () => {
    const body = clean(await page.locator("body").innerText());
    KS.note("compose", "description_editors", DESCRIPTION_EDITORS_LOOKUP); // Round 5 (B5): from the map
    const editorCount = await page.locator(DESCRIPTION_EDITORS_LOOKUP.css).count();
    const composeReady = /(?:上传新封面|上传封面|更换封面|编辑封面|封面预览|封面设置)/.test(body);
    return editorCount > 0 && composeReady && !/(?:上传中|转码中|处理中|取消上传|\b0%\b)/.test(body);
  }, { timeoutMs: 240_000, intervalMs: 2_000 });
  if (!ready) return false;
  await session.pause(500);
  const stableBody = clean(await page.locator("body").innerText());
  return /(?:上传新封面|上传封面|更换封面|编辑封面|封面预览|封面设置)/.test(stableBody) &&
    !/(?:上传中|转码中|处理中|取消上传|\b0%\b)/.test(stableBody);
}

async function dismissComposeGuide(page, inspectOnly=false) {
  const tips=page.locator('[role="alertdialog"][aria-modal="true"]');
  if (await tips.count()!==1) return;
  const tip=tips.first();
  if (!await tip.isVisible() || !/^1\s*\/\s*4\s*作品信息\s*便捷填写作品关键信息\s*下一步$/u.test((await tip.innerText()).trim())) return;
  const skip=tip.locator('[role="button"][aria-label="Skip"][title="Skip"]');
  if (await skip.count()!==1 || !await skip.first().isVisible()) return false;
  if (!inspectOnly) await skip.first().click({timeout:3000});
  return true;
}

async function visibleCoverDialog(page) {
  KS.note("cover_editor", "dialog", COVER_DIALOG_LOOKUP);
  const dialogs = page.locator(COVER_DIALOG_SELECTOR);
  const count = await dialogs.count();
  for (let index = count - 1; index >= 0; index -= 1) {
    const dialog = dialogs.nth(index);
    if (!await dialog.isVisible().catch(() => false)) continue;
    const text = clean(await dialog.innerText().catch(() => ""));
    if (/(?:封面|裁剪|上传图片|选择图片)/.test(text)) return dialog;
  }
  return null;
}

export async function findDialogImageInput(dialog, page = null) {
  const inputs = dialog.locator('input[type="file"]');
  const count = await inputs.count();
  const matches=[];
  for (let index = 0; index < count; index += 1) {
    const input = inputs.nth(index);
    const accept = await input.getAttribute("accept");
    if (/image/i.test(accept ?? "")) matches.push(input);
  }
  if(matches.length===1)return matches[0];
  if(matches.length>1)fail('KUAISHOU_COVER_INPUT_AMBIGUOUS','封面弹窗图片输入不唯一');
  // The current Kuaishou editor is portalled; its sole image input remains
  // in the main form, next to the exact high-cover-editor widget.
  if(page) {
    const shared=page.locator(COVER_SHARED_INPUT_LOOKUP.css);
    if(await shared.count()===1&&await shared.evaluate(KS.bind("cover_editor",input=>{
      const css=name=>__sel.css(name).join(','); // eslint-disable-line no-undef -- Round 5 (B5): from the map
      const parent=input.parentElement,form=input.closest(css('edit_form'));
      const cover=parent?.querySelectorAll(css('high_cover_editor'));
      if(!input.isConnected||input.disabled||input.files?.length!==0||!form||!cover||cover.length!==1||
        parent.querySelectorAll('input[type="file"]').length!==1||form.querySelectorAll('input[type="file"][accept*="image" i]').length!==1)return false;
      const r=cover[0].getBoundingClientRect(),s=getComputedStyle(cover[0]);
      return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';
    })))return shared;
  }
  return null;
}

export async function clickDialogPrimaryConfirm(dialog, onBeforeMutation) {
  // The upload-cover dialog uses a default-styled 确认; its primary 去编辑
  // opens another editor and must never be mistaken for confirmation.
  const controls = dialog.locator('button,[role="button"]').filter({ hasText: /^\s*(?:完成|确定|确认|保存)\s*$/ });
  const eligible = [];
  for (let i = 0, n = await controls.count(); i < n; i++) {
    const control = controls.nth(i);
    if (await control.isVisible().catch(() => false) && !await control.isDisabled().catch(() => true)) eligible.push(control);
  }
  if (eligible.length !== 1) return false;
  if(onBeforeMutation)await onBeforeMutation();
  await eligible[0].click({ timeout: 10_000 });
  return true;
}

export async function activateCoverUploadTab(page, session, initialDialog) {
  // Semantic leaf matching handles the platform's non-ARIA tab without
  // matching the ancestor modal (or the unrelated main-form cover entry).
  const tabs = initialDialog.locator('button,[role="tab"],span,div,a').filter({ hasText: /^\s*上传封面\s*$/ });
  const eligible = [];
  for (let i = 0, n = await tabs.count(); i < n; i++) {
    const tab = tabs.nth(i);
    if (await tab.isVisible().catch(() => false) && await tab.evaluate(node =>
      node.isConnected && !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
      !Array.from(node.children).some(child => String(child.textContent || '').trim() === '上传封面')
    ).catch(() => false)) eligible.push(tab);
  }
  if (eligible.length !== 1) fail('KUAISHOU_COVER_UPLOAD_TAB_UNCERTAIN', '封面弹窗内上传封面页签不唯一或不可用；未选择图片');
  await eligible[0].click({ timeout: 10_000 });
  let current = null;
  const ready = await session.waitForCondition(page, async () => {
    current = await visibleCoverDialog(page);
    if (!current) return false;
    const buttons = current.locator('button,[role="button"]').filter({ hasText: /^\s*上传图片\s*$/ });
    return await buttons.count() === 1 && await buttons.isVisible() && !await buttons.isDisabled();
  }, { timeoutMs: 10_000, intervalMs: 200 });
  if (!ready) fail('KUAISHOU_COVER_UPLOAD_PANEL_NOT_READY', '上传封面页签未显示唯一可用上传图片入口；未选择图片');
  return current;
}

async function coverPreviewSnapshot(page) {
  return page.evaluate(({ regionSelectors, dialogSelector }) => {
    const visible = (node) => {
      if (!node || !node.getBoundingClientRect) return false;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };
    const regions = [...new Set(regionSelectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))))]
      .filter((node) => visible(node) && !node.closest(dialogSelector));
    const sources = new Set();
    for (const region of regions) {
      const media = [region, ...region.querySelectorAll("img,[style*='background'],video")];
      for (const node of media) {
        if (!visible(node)) continue;
        const src = String(node.currentSrc || node.getAttribute?.("src") || "").trim();
        if (src) sources.add(src);
        const srcset = String(node.getAttribute?.("srcset") || "").trim();
        if (srcset) sources.add(`srcset:${srcset}`);
        const background = String(getComputedStyle(node).backgroundImage || "").trim();
        if (background && background !== "none" && /url\(/.test(background)) sources.add(`background:${background}`);
      }
    }
    return { regionCount: regions.length, sources: [...sources].sort() };
  }, { regionSelectors: COVER_REGION_SELECTORS, dialogSelector: COVER_DIALOG_SELECTOR });
}

function hasNewCoverPreview(before, after) {
  if (!before || !after || Number(before.regionCount) < 1 || Number(after.regionCount) < 1) return false;
  const prior = new Set(Array.isArray(before.sources) ? before.sources : []);
  return (Array.isArray(after.sources) ? after.sources : []).some((source) => !prior.has(source));
}

function coverPreviewDigest(snapshot) {
  const normalized = {
    regionCount: Number(snapshot?.regionCount ?? 0),
    sources: [...new Set(Array.isArray(snapshot?.sources) ? snapshot.sources.map(String) : [])].sort()
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

async function sealedFileBindingSnapshot(page, asset, mediaKind) {
  if (!['video', 'image'].includes(mediaKind)) throw new TypeError("mediaKind must be video or image");
  const expectedName = basename(asset.path);
  const expectedSize = Number(asset.byteSize);
  const expectedSha256 = asset.sha256;
  const raw = await page.evaluate(async ({ expectedName: sealedName, expectedSize: sealedSize, expectedSha256: sealedSha256, mediaKind: kind, fileInputsCss }) => {
    const inputs = Array.from(document.querySelectorAll(fileInputsCss)).filter((input) =>
      new RegExp(kind, "i").test(String(input.getAttribute("accept") || "")) ||
      Array.from(input.files || []).some((file) => new RegExp(`^${kind}/`, "i").test(String(file.type || "")))
    );
    const selectedInputs = inputs.filter((input) => Number(input.files?.length || 0) > 0);
    const selectedFiles = selectedInputs.flatMap((input) => Array.from(input.files || []));
    const selected = selectedFiles.length === 1 ? selectedFiles[0] : null;
    let observedSha256 = null;
    if (selected) {
      const digest = await crypto.subtle.digest("SHA-256", await selected.arrayBuffer());
      observedSha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
    }
    return {
      selectedInputCount: selectedInputs.length,
      selectedFileCount: selectedFiles.length,
      observedName: selected ? String(selected.name || "") : null,
      observedSize: selected && Number.isFinite(Number(selected.size)) ? Number(selected.size) : null,
      observedSha256,
      expectedName: sealedName,
      expectedSize: sealedSize,
      expectedSha256: sealedSha256
    };
  }, { expectedName, expectedSize, expectedSha256, mediaKind, fileInputsCss: FILE_INPUTS_CSS });
  const normalized = {
    selectedInputCount: Number(raw?.selectedInputCount ?? -1),
    selectedFileCount: Number(raw?.selectedFileCount ?? -1),
    observedName: typeof raw?.observedName === "string" ? raw.observedName : null,
    observedSize: Number.isFinite(Number(raw?.observedSize)) ? Number(raw.observedSize) : null,
    observedSha256: typeof raw?.observedSha256 === "string" ? raw.observedSha256 : null,
    expectedName,
    expectedSize,
    expectedSha256,
    mediaKind
  };
  const verified = normalized.selectedInputCount === 1 && normalized.selectedFileCount === 1 &&
    normalized.observedName === expectedName && normalized.observedSize === expectedSize &&
    normalized.observedSha256 === expectedSha256;
  return {
    ...normalized,
    verified,
    digest: verified ? createHash("sha256").update(JSON.stringify(normalized)).digest("hex") : null
  };
}

// Live 13 Oct 2026: the AIGC disclosure moved into the 作者声明 select; the
// option reads 内容为AI生成. In-page, bound with the map's compose step.
export const KUAISHOU_AI_DECLARATION = "内容为AI生成";
export function readKuaishouDeclarationInPage() {
  const text = n => String(n.getAttribute && n.getAttribute('title') || n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim();
  const selects = __sel('author_declaration_select'); // eslint-disable-line no-undef
  const values = __sel('author_declaration_value'); // eslint-disable-line no-undef
  const shown = selects.length === 1 ? String(selects[0].innerText || selects[0].textContent || '').replace(/\s+/g, ' ').trim() : null;
  return { select_count: selects.length, value_count: values.length, value: values.length === 1 ? text(values[0]) : null, select_text: shown };
}
// Round 3 (PB-02): one shared runtime per platform, so every lookup of an
// operation lands in the same evidence (see selectorMark / selectorEvidence).
let moduleSelectors = selectorRuntimeFor("kuaishou");
async function readKuaishouDeclaration(page) {
  if (typeof page?.evaluate !== "function") return null;
  try {
    moduleSelectors ??= selectorRuntimeFor("kuaishou");
    const read = await page.evaluate(moduleSelectors.bind("compose", readKuaishouDeclarationInPage));
    return read && Number.isSafeInteger(read.select_count) ? read : null;
  } catch { return null; }
}

/** Legacy checkbox applied, or the 作者声明 select shows 内容为AI生成. */
async function kuaishouAigcApplied(page, session) {
  if (typeof session.aigcDisclosureState !== "function") return false;
  if ((await session.aigcDisclosureState(page))?.applied === true) return true;
  const declaration = await readKuaishouDeclaration(page);
  return declaration?.select_count === 1 && declaration.value === KUAISHOU_AI_DECLARATION;
}

async function ensureAigcDisclosure(page, session) {
  if (typeof session.aigcDisclosureState !== "function") fail("KUAISHOU_AIGC_DISCLOSURE_UNVERIFIABLE", "Host session缺少快手AIGC披露状态核验");
  let state = await session.aigcDisclosureState(page);
  if (state?.applied) return true;
  if (!state?.controlVisible) return ensureAigcDeclarationSelect(page, session);
  const clicked = await session.clickText(page, "内容由AI生成", {
    exact: true,
    selectorCandidates: [...AIGC_CONTROLS_LOOKUP.parts], // Round 5 (B5): from the map
    strictSelectorCandidates: true
  });
  if (!clicked) fail("KUAISHOU_AIGC_DISCLOSURE_CONTROL_MISSING", "快手AIGC披露控件无法选择");
  await session.pause(300);
  state = await session.aigcDisclosureState(page);
  if (state?.applied !== true) fail("KUAISHOU_AIGC_DISCLOSURE_NOT_APPLIED", "快手AIGC披露选择未持久化");
  return true;
}

// Open the 作者声明 select, choose 内容为AI生成 once, read it back. Never
// replaces a different declaration someone already chose.
async function ensureAigcDeclarationSelect(page, session) {
  const before = await readKuaishouDeclaration(page);
  if (!before || before.select_count !== 1) fail("KUAISHOU_AIGC_DISCLOSURE_CONTROL_MISSING", "快手未出现AIGC披露控件");
  if (before.value === KUAISHOU_AI_DECLARATION) return true;
  if (before.value !== null) fail("KUAISHOU_AIGC_DECLARATION_CONFLICT", `快手作者声明已是「${before.value}」，不覆盖为AI生成声明`);
  // A value the map did not recognise is still a value: only the bare
  // placeholder may be replaced.
  if (before.value_count > 0 || (before.select_text && before.select_text !== "为作品添加补充说明")) {
    fail("KUAISHOU_AIGC_DECLARATION_CONFLICT", "快手作者声明已有未识别的内容，不覆盖为AI生成声明");
  }
  const opener = await moduleSelectors.locator(page, "compose", "author_declaration_select");
  if (opener.count !== 1) fail("KUAISHOU_AIGC_DISCLOSURE_CONTROL_MISSING", "快手作者声明下拉框不唯一");
  await opener.locator.click({ timeout: 8_000 });
  let option = null;
  for (let i = 0; i < 10; i++) {
    await session.pause(300);
    option = await moduleSelectors.locator(page, "compose", "author_declaration_option_ai");
    if (option.count === 1) break;
  }
  if (option?.count !== 1) {
    await page.keyboard?.press?.("Escape").catch(() => {});
    fail("KUAISHOU_AIGC_DISCLOSURE_CONTROL_MISSING", "快手作者声明下拉中未唯一出现「内容为AI生成」");
  }
  try { await option.locator.click({ timeout: 8_000 }); }
  catch (error) { fail("KUAISHOU_AIGC_DISCLOSURE_NOT_APPLIED", `快手作者声明选择未确认：${error.message}`, "UNCERTAIN"); }
  await session.pause(500);
  const after = await readKuaishouDeclaration(page);
  if (after?.select_count !== 1 || after.value !== KUAISHOU_AI_DECLARATION) {
    fail("KUAISHOU_AIGC_DISCLOSURE_NOT_APPLIED", "快手作者声明选择后回读不是「内容为AI生成」", "UNCERTAIN");
  }
  return true;
}

export function kuaishouPublishControls(page) {
  KS.note("compose", "publish_button", PUBLISH_LOOKUP);
  return page.locator(PUBLISH_LOOKUP.css).filter({hasText:PUBLISH_LOOKUP.filterText});
}

function revealKuaishouPublishFooterInPage() {
  const editorsCss=__sel.css('description_editors').join(','); // eslint-disable-line no-undef -- Round 5 (B5): from the map
  if(location.origin!== 'https://cp.kuaishou.com'||location.pathname!=='/article/publish/video')return {scrolled:false};
  const editors=Array.from(document.querySelectorAll(editorsCss)).filter(n=>n.isConnected&&n.getBoundingClientRect().width>0);
  if(editors.length!==1)return {scrolled:false};
  // The submit footer can mount only after its scrolling form reaches the end.
  // Scroll the editor's own nearest scrolling ancestor, never a sidebar/menu.
  let scroller=null;
  for(let p=editors[0].parentElement;p;p=p.parentElement){if(/auto|scroll/.test(getComputedStyle(p).overflowY)&&p.scrollHeight>p.clientHeight+1){scroller=p;break;}}
  scroller??=document.scrollingElement;
  if(!scroller)return {scrolled:false};
  const before=scroller.scrollTop;scroller.scrollTop=scroller.scrollHeight;
  return {scrolled:scroller.scrollTop!==before,scroll_top:Math.round(scroller.scrollTop),scroll_height:Math.round(scroller.scrollHeight),client_height:Math.round(scroller.clientHeight)};
}
export const revealKuaishouPublishFooter = KS.bind('compose', revealKuaishouPublishFooterInPage);

export function createKuaishouDriver({ session, clock = () => Date.now(), postSubmitTimeoutMs = 60_000 } = {}) {
  if (!session) throw new TypeError("session is required");
  if (!Number.isInteger(postSubmitTimeoutMs) || postSubmitTimeoutMs < 1 || postSubmitTimeoutMs > 60_000) {
    throw new TypeError("postSubmitTimeoutMs must be between 1 and 60000");
  }
  const drafts = new Map();
  const uploadAttempts = new Set();
  const submitAttempts = new Set();
  const boundContinuationKey=Symbol('kuaishou-owned-continuation');
  // PB-02 / PB-12: versioned selector map for this platform.
  const selectors = selectorRuntimeFor("kuaishou");

  async function closeOwnedComposePage(page) {
    if (!page || typeof session.ownsActionPage !== "function" || session.ownsActionPage(page) !== true) return;
    if (typeof session.closeActionPage !== "function") {
      fail("KUAISHOU_ACTION_PAGE_CAPABILITY_MISSING", "Host session缺少快手操作页终态关闭能力");
    }
    await session.closeActionPage(page);
  }

  async function captureManagementDiagnostic(page,needle,stage) {
    let snapshot=null,screenshot=null,screenshotStatus='SNAPSHOT_UNAVAILABLE';
    try {snapshot=await page.evaluate(({needle,css})=>{
      const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
      const norm=v=>String(v||'').replace(/\s+/g,' ').trim();
      const roots=Array.from(document.querySelectorAll(css.worksRoot)).filter(visible);
      const root=roots.length===1?roots[0]:null;
      const lists=root?Array.from(root.querySelectorAll(css.list)).filter(visible).filter(n=>n.parentElement===root):[];
      const list=lists.length===1?lists[0]:null;
      const children=list?Array.from(list.children).filter(visible):[];
      const rows=children.filter(n=>String(n.className||'').split(/\s+/).includes(css.rowClass));
      return {root_count:roots.length,list_count:lists.length,row_count:rows.length,
        row_samples:rows.slice(0,5).map(n=>{const text=norm(n.innerText||n.textContent);return {
          row_id:n.getAttribute('data-id')||n.id||null,text:text.slice(0,700),text_truncated:text.length>700,
          matches_needle:text.includes(needle),classes:String(n.className||'').slice(0,160),
          thumbnail_present:!!n.querySelector('img'),attribute_names:Array.from(n.attributes).map(a=>a.name).slice(0,24)};}),
        other_children:children.filter(n=>!rows.includes(n)).slice(0,8).map(n=>({tag:n.tagName,classes:String(n.className||'').slice(0,160),
          child_count:n.children.length,text_length:norm(n.textContent).length,text:norm(n.innerText||n.textContent).slice(0,100),
          attribute_names:Array.from(n.attributes).map(a=>a.name).slice(0,24),
          child_tags:Array.from(n.children).slice(0,8).map(c=>({tag:c.tagName,classes:String(c.className||'').slice(0,160)}))})),
        screenshot_safe:!!document.body&&!/(?:扫码|二维码|验证码|请登录|登录失效|手机号登录)/.test(norm(document.body.innerText||document.body.textContent))};
    },{needle,css:managementInPageCss()});}catch{} // Round 5 (B5): CSS from the map
    if(snapshot) screenshotStatus=snapshot.screenshot_safe===true?'CAPABILITY_MISSING':'BLOCKED_SENSITIVE';
    if(snapshot?.screenshot_safe===true&&typeof session.screenshotEvidence==='function') {
      try {screenshot=await session.screenshotEvidence(page,`kuaishou-management-${stage.toLowerCase().replaceAll('_','-')}`);screenshotStatus=screenshot?'CAPTURED':'CAPTURE_FAILED';}
      catch{screenshotStatus='CAPTURE_FAILED';}
    }
    return {stage,snapshot,screenshot_evidence:screenshot,screenshot_status:screenshotStatus,diagnostic_only:true,publication_or_retry_permission:false};
  }

  async function inspectManagementOnIndependentPage(expected, needle, purpose, {
    checkIdentity = true, diagnosticRead = false, inspectionPage = null, budget = null, requireCompleteAbsence = true
  } = {}) {
    if (typeof session.newInspectionPage !== "function" || typeof session.closeInspectionPage !== "function") {
      fail("KUAISHOU_INSPECTION_CAPABILITY_MISSING", "快手提交前后重验需要Host独立只读检查页能力");
    }
    let page = inspectionPage;
    let result;
    let primaryError = null;
    const managementViews=[];
    let filterApplied=false; // Round 9 (B1): SEARCH vs FULL_LIST for list_read
    try {
      budget?.remaining();
      if (page === null) {
        const opened = await session.newInspectionPage({ origin: ORIGIN, url: MANAGE_URL, purpose });
        if (opened?.createdForInspection !== true || !opened.page) {
          fail("KUAISHOU_INSPECTION_PAGE_INVALID", "快手重验未取得Host新建的独立只读检查页");
        }
        page = opened.page;
      }
      let identity = await waitForIdentityEvidence(page, expected, session, { checkIdentity, budget });
      const managementPathVerified = safeUrlPath(identity.url) === "/article/manage/video";
      if (!managementPathVerified) {
        identity = { ...identity, accountVerified: false, observedDisplayName: null };
      }
      const accessVerified = managementPathVerified && identity.sessionVerified && identity.operatorVerified &&
        (!checkIdentity || identity.accountVerified);
      if(accessVerified&&diagnosticRead) {
        // Identity may mount before the initial list response. This is a
        // diagnostic delay, never an authoritative empty-list assertion.
        await session.pause(1500);
        managementViews.push(await captureManagementDiagnostic(page,needle,'BEFORE_FILTER'));
      }
      let initialInspection=null;
      if(accessVerified&&typeof session.prepareKuaishouManagementFilter==='function') {
        // A positive row on the unfiltered list is absorbing. Searching can
        // hide an existing post (punctuation/tokenization); zero search rows
        // must never erase a positive match or authorize another upload.
        for(let attempt=0;attempt<9;attempt++) {
          const initial=await readManagementSnapshot(page,session,needle,budget);
          if(initial.loginBlocked) {
            try { fail('KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN','快手初始管理页会话状态不确定','UNCERTAIN'); }
            catch(error) { throw attachListRead(error,listReadRecord(false,'FULL_LIST',initial.rows.length,0,'LOGIN_PROMPT')); }
          }
          if(initial.readinessKnown&&initial.listRootVerified&&initial.rowsScopedToList&&!initial.loadingOrErrorVisible) {
            const matches=initial.rows.filter(row=>row.text.includes(clean(needle)));
            if(matches.length>0)initialInspection={...initial,matches,negativeProof:'MATCH_LATCHED',sampleCount:attempt+1,stableSpanMs:0};
            else if(initial.fullListScopeVerified&&initial.resultSetComplete&&!initial.rowsTruncated&&initial.rawVisibleRowCount===initial.rows.length)
              initialInspection=await waitForStableManagementInspection(page,session,needle,clock,budget,'FULL_LIST',requireCompleteAbsence);
            break;
          }
          if(attempt<8)await session.pause(Math.min(250,budget?.remaining()??250));
        }
        if(!initialInspection) {
          budget?.remaining();
          filterApplied=true;
          await session.prepareKuaishouManagementFilter(page,needle);
          budget?.remaining();
        }
      }
      const listReadMethod = filterApplied ? "SEARCH" : "FULL_LIST";
      const inspection = initialInspection??(accessVerified
        ? await waitForStableManagementInspection(page, session, needle, clock, budget, listReadMethod, requireCompleteAbsence)
        : { matches: [], rows: [], negativeProof: null });
      // Round 9 (B1): whether "not found" here means "not there".
      const listRead = accessVerified
        ? kuaishouListRead(inspection, { method: listReadMethod, matches: inspection.matches?.length ?? 0 })
        : listReadRecord(false, listReadMethod, 0, 0, !managementPathVerified ? "PAGE_CHANGED"
          : identity.sessionVerified !== true ? "LOGIN_PROMPT"
          : identity.operatorBlocked === true ? "BLOCKED_UI"
          : identity.operatorVerified !== true ? "AMBIGUOUS_PAGE" : "ACCOUNT_UNVERIFIED");
      if(requireCompleteAbsence&&accessVerified&&inspection.matches.length===0&&listRead.complete!==true) {
        try { fail('KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN','快手查询尚不能证明完整未筛选列表中无目标作品','UNCERTAIN'); }
        catch(error) { throw attachListRead(error,listRead,inspection); }
      }
      if(accessVerified&&diagnosticRead)managementViews.push(await captureManagementDiagnostic(page,needle,initialInspection?(initialInspection.matches.length?'AFTER_INITIAL_MATCH':'AFTER_FULL_LIST'):'AFTER_FILTER'));
      let managementControls=null;
      if(accessVerified && budget === null) {
        try {managementControls=await page.evaluate(css=>{
          const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
          const roots=Array.from(document.querySelectorAll(css.worksRoot)).filter(visible);
          if(roots.length!==1)return {root_count:roots.length};
          const root=roots[0],body=String(root.innerText||'');
          const totals=[...body.matchAll(/共\s*(\d+)\s*个作品/g)].map(m=>Number(m[1]));
          return {root_count:1,total_counts:totals.slice(0,4),
            inputs:Array.from(root.querySelectorAll('input')).filter(visible).slice(0,16).map(n=>({tag:n.tagName,type:n.type,
              placeholder:String(n.getAttribute('placeholder')||'').slice(0,80),classes:String(n.className||'').slice(0,160),
              enabled:!n.disabled&&!n.readOnly,empty:String(n.value||'')===''})),
            children:Array.from(root.children).filter(visible).slice(0,16).map(n=>({tag:n.tagName,classes:String(n.className||'').slice(0,160)})),
            filter_controls:Array.from(root.querySelectorAll('button,[role=tab],li,span,div')).filter(visible).filter(n=>/^(全部作品|365天|近7天|近30天|搜索|已发布|审核中|草稿)$/.test(String(n.innerText||'').trim())).slice(0,32)
              .map(n=>({tag:n.tagName,classes:String(n.className||'').slice(0,160),label:String(n.innerText||'').trim(),aria_selected:n.getAttribute('aria-selected')})),
            filter_labels:[...new Set(['全部作品','365天','近7天','近30天','暂无相关搜索结果','暂无作品'].filter(s=>body.includes(s)))]};
        },managementInPageCss());}catch{} // Round 5 (B5): CSS from the map
      }
      result = {
        page,
        identity,
        inspection,
        managementControls,
        managementViews,
        managementReadStrategy:initialInspection?(initialInspection.matches.length?'INITIAL_MATCH_LATCHED':'FULL_LIST_CENSUS_STABLE'):'FILTERED_OR_LEGACY',
        listRead,
        accountVerified: identity.accountVerified === true,
        sessionVerified: managementPathVerified && identity.sessionVerified === true,
        operatorVerified: identity.operatorVerified === true &&
          ["MATCH_LATCHED", "EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"].includes(inspection.negativeProof)
      };
    } catch (error) {
      primaryError = error;
      // Round 9 (B1): a read that throws never proves absence.
      attachListRead(error, listReadRecord(false, filterApplied ? "SEARCH" : "FULL_LIST", 0, 0, readFailureReason(error)));
      if(page&&budget===null&&error?.code==='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN') {
        if(diagnosticRead) {
          managementViews.push(await captureManagementDiagnostic(page,needle,'AFTER_FILTER_UNCERTAIN'));
          error.managementViews=managementViews;
        }
        try {error.managementDiagnostics=await page.evaluate(css=>{
          const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
          const roots=Array.from(document.querySelectorAll(css.worksRoot)).filter(visible);
          const root=roots.length===1?roots[0]:null,text=String(root?.innerText||'');
          const counts=[...text.matchAll(/共\s*(\d+)\s*个作品/g)].map(m=>Number(m[1]));
          return {root_count:roots.length,total_result_count:counts.length===1?counts[0]:null,
            list_count:Array.from(document.querySelectorAll(css.list)).filter(visible).length,
            visible_row_count:Array.from(document.querySelectorAll(css.row)).filter(visible).length,
            filtered_empty_label:text.includes('暂无相关搜索结果'),
            search_nonempty:root?Array.from(root.querySelectorAll(css.searchInput)).filter(visible).some(n=>String(n.value||'').length>0):false,
            root_children:root?Array.from(root.children).filter(visible).slice(0,16).map(n=>({tag:n.tagName,classes:String(n.className||'').slice(0,160),
              children:Array.from(n.children).filter(visible).slice(0,8).map(c=>String(c.className||'').slice(0,160)),
              child_shapes:Array.from(n.children).filter(visible).slice(0,8).map(c=>({tag:c.tagName,classes:String(c.className||'').slice(0,160),
                child_count:c.children.length,text_length:String(c.textContent||'').trim().length,
                attribute_names:Array.from(c.attributes).map(a=>a.name).slice(0,24),
                interactive_count:c.querySelectorAll('a,button,input,select,textarea,[role],[tabindex],[contenteditable]').length,
                media_count:c.querySelectorAll('img,video,audio,canvas,svg,iframe').length}))})):[],
            diagnostic_only:true};
        },managementInPageCss());}catch{} // Round 5 (B5): CSS from the map
        if(diagnosticRead&&typeof session.screenshotEvidence==='function') {
          try {
            const body=clean(await page.locator('body').innerText());
            if(body&&!/(?:扫码|二维码|验证码|请登录|登录失效|手机号登录)/.test(body))
              error.managementScreenshot=await session.screenshotEvidence(page,'kuaishou-management-read-uncertain');
          }catch{}
        }
      }
    }
    let closeError = null;
    if (page && inspectionPage === null) {
      try { await session.closeInspectionPage(page); }
      catch (error) { closeError = error; }
    }
    if (primaryError) throw primaryError;
    if (closeError) fail("KUAISHOU_INSPECTION_CLOSE_FAILED", "快手独立只读检查页未能完整关闭");
    return result;
  }

  async function inspectAccountIdentityOnManagementPage(expected, purpose) {
    if (typeof session.newInspectionPage !== "function" || typeof session.closeInspectionPage !== "function") {
      fail("KUAISHOU_INSPECTION_CAPABILITY_MISSING", "快手账号核检需要Host独立只读管理页能力");
    }
    let page = null;
    let identity = null;
    let primaryError = null;
    try {
      const opened = await session.newInspectionPage({ origin: ORIGIN, url: MANAGE_URL, purpose });
      if (opened?.createdForInspection !== true || !opened.page) {
        fail("KUAISHOU_INSPECTION_PAGE_INVALID", "快手账号核检未取得Host新建的独立只读管理页");
      }
      page = opened.page;
      identity = await waitForIdentityEvidence(page, expected, session, { checkIdentity: true });
      let managementPathVerified = false;
      try {
        const parsed = new URL(identity.url);
        managementPathVerified = parsed.origin === ORIGIN && parsed.pathname === "/article/manage/video";
      } catch {}
      if (!managementPathVerified) identity = { ...identity, sessionVerified: false };
      if (!managementPathVerified || !identity.sessionVerified || !identity.operatorVerified) {
        identity = { ...identity, accountVerified: false, observedDisplayName: null };
      }
    } catch (error) {
      primaryError = error;
    }
    let closeError = null;
    if (page) {
      try { await session.closeInspectionPage(page); }
      catch (error) { closeError = error; }
    }
    if (primaryError) throw primaryError;
    if (closeError) fail("KUAISHOU_INSPECTION_CLOSE_FAILED", "快手账号核检只读管理页未能完整关闭");
    return identity;
  }

  async function assertPendingCompose(state, expected, { checkIdentity = true, bindPublishControl = true, inspectPublishControl = false } = {}) {
    const identity = attachIdentityComparison(
      await managementAccessEvidence(state.page, session),
      expected,
      checkIdentity
    );
    let composePathVerified = false;
    try {
      const parsed = new URL(identity.url);
      composePathVerified = parsed.origin === ORIGIN && parsed.pathname === "/article/publish/video";
    } catch {}
    if (!composePathVerified || !identity.sessionVerified ||
        (checkIdentity && !identity.accountVerified) || !identity.operatorVerified) {
      fail("KUAISHOU_COMPOSE_ACCESS_DRIFT", "快手独立重验后原compose页的URL、会话或运营权限已漂移");
    }
    KS.note("compose", "description_editors", DESCRIPTION_EDITORS_LOOKUP); // Round 5 (B5): from the map
    const editors = state.page.locator(DESCRIPTION_EDITORS_LOOKUP.css);
    if (await editors.count() !== 1 || clean(await editors.first().innerText().catch(() => "")) !== state.copy) {
      fail("KUAISHOU_DRAFT_COPY_DRIFT", "快手独立重验后原compose页文案已漂移");
    }
    if (state.videoBindingScope!=='VISIBLE_READY_PREVIEW'&&(!/(?:上传新封面|上传封面|更换封面|编辑封面|封面预览|封面设置)/.test(identity.body) ||
        /(?:上传中|转码中|处理中|取消上传|\b0%\b)/.test(identity.body))) {
      fail("KUAISHOU_COMPOSE_VIDEO_NOT_READY", "快手独立重验后原compose页视频未保持可发布状态");
    }
    const freshVideoBinding = await currentVideoBinding(state.page,state.video,state.videoBindingScope,state.videoBindingDigest);
    if (!freshVideoBinding.verified || freshVideoBinding.digest !== state.videoBindingDigest) {
      fail("KUAISHOU_COMPOSE_VIDEO_BINDING_DRIFT", "快手原compose页不再唯一绑定Host密封视频");
    }
    const currentCoverDigest = coverPreviewDigest(await coverPreviewSnapshot(state.page));
    if (currentCoverDigest !== state.coverPreviewDigest) {
      fail("KUAISHOU_COMPOSE_COVER_DRIFT", "快手独立重验后原compose页密封封面绑定已漂移");
    }
    if (state.aigcDisclosureRequired && !(await kuaishouAigcApplied(state.page, session))) {
      fail("KUAISHOU_AIGC_DISCLOSURE_DRIFT", "快手独立重验后AIGC披露状态已漂移");
    }
    if (!bindPublishControl && !inspectPublishControl) return { identity, publishControlBinding: null };
    await state.page.evaluate(revealKuaishouPublishFooter);
    await session.pause(250);
    const publishControls = kuaishouPublishControls(state.page);
    if (typeof session.resolveUniqueClickable !== "function" || typeof session.clickResolvedControl !== "function") {
      fail("KUAISHOU_SUBMIT_CONTROL_UNRESOLVABLE", "Host transport缺少快手严格发布控件解析契约");
    }
    const resolved = await session.resolveUniqueClickable(publishControls, { expectedText: "发布", inspectOnly: !bindPublishControl });
    if (resolved?.candidateCount !== 1) {
      fail("KUAISHOU_SUBMIT_CONTROL_AMBIGUOUS", "快手原compose页未且仅出现一个发布控件");
    }
    if ((bindPublishControl && !resolved?.binding) || resolved.visible !== true || resolved.disabled !== false || resolved.textMatched !== true) {
      fail("KUAISHOU_SUBMIT_CONTROL_DISABLED", "快手原compose页发布控件不可用");
    }
    return { identity, publishControlBinding: resolved.binding };
  }

  return {
    // PB-08: read-only login / account / permission check of an open page.
    preflight: createPreflightReader("kuaishou", { clock }),
    // Round 3 (chat A, receipt): which selector-map strategy matched for each target used so far.
    selectorMark: () => ({ driver: selectors.mark(), module: moduleSelectors?.mark() ?? 0 }),
    selectorEvidence: (since = null) => mergeSelectorEvidence(selectors.evidence({ since: since?.driver ?? null }),
      moduleSelectors?.evidence({ since: since === null ? null : since.module ?? 0 }) ?? null),

    async readAccountIdentity(input) {
      if (input?.identityCheckMode !== CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE) {
        fail(
          "KUAISHOU_ACCOUNT_IDENTITY_EXPLICIT_SINGLE_USE_REQUIRED",
          "快手账号核检仅允许Host已领取的单次人工明确请求"
        );
      }
      if (input?.origin !== ORIGIN) fail("KUAISHOU_ORIGIN_MISMATCH", "快手origin不在固定白名单");
      const expectedName = expectedDisplayName(input?.account ?? input?.expectedDisplayName);
      const identity = await inspectAccountIdentityOnManagementPage(
        expectedName,
        "kuaishou-explicit-account-identity-read"
      );
      return {
        schemaVersion: "baishang-platform-account-identity-observation.v1",
        platform: "kuaishou",
        origin: ORIGIN,
        account: expectedName,
        accountVerified: identity.accountVerified === true,
        pagePath: safeUrlPath(identity.url),
        expectedDisplayName: expectedName,
        observedDisplayName: identity.observedDisplayName,
        observedStableId: null,
        suggestedAccountBinding: identity.accountVerified ? expectedName : null,
        managementSurfaceVerified: safeUrlPath(identity.url) === "/article/manage/video",
        sessionVerified: identity.sessionVerified,
        operatorVerified: identity.operatorVerified,
        identityVerified: identity.accountVerified,
        evidence: {
          kind: "kuaishou-management-account-identity.v1",
          page_path: safeUrlPath(identity.url),
          expected_display_name: expectedName,
          observed_display_name: identity.observedDisplayName,
          display_name_matched: identity.accountVerified === true,
          identity_check_mode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE,
          identity_check_performed: true,
          identity_surface_visited: false,
          login_marker_present: /(?:扫码登录|登录失效|请登录|login)/i.test(identity.body),
          operator_blocked: identity.operatorBlocked === true,
          operator_surface_matched: identity.operatorVerified === true
        },
        discoveryOnly: true,
        creatorReadVerified: false,
        performsClicks: false,
        performsUploads: false,
        performsSubmits: false
      };
    },

    async inspectBoundCompose(input) {
      if(input.origin!==ORIGIN||input.composePageBinding?.origin!==ORIGIN||input.composePageBinding?.path!==PUBLISH_PATH)
        fail('KUAISHOU_ORIGIN_MISMATCH','只读原页绑定必须是固定快手发表路径');
      if(typeof session.readBoundActionPage!=='function')fail('KUAISHOU_INSPECTION_CAPABILITY_MISSING','缺少只读绑定页解析');
      const resolved=await session.readBoundActionPage(input.composePageBinding);
      if(input.inspectCoverContinuation===true) {
        const readDialogState=()=>resolved.page.evaluate(({dialogSelector})=>{
          const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
          const dialogs=Array.from(document.querySelectorAll(dialogSelector)).filter(n=>visible(n)&&/(封面|裁剪|上传图片|选择图片)/.test(n.innerText||n.textContent||''));
          const text=document.body?.innerText||'';
          return {dialog_count:dialogs.filter(n=>!dialogs.some(other=>other!==n&&n.contains(other))).length,
            access_blocked:/(扫码|二维码|验证码|请登录|登录失效|手机号登录|无权限)/.test(text)};
        },{dialogSelector:COVER_DIALOG_SELECTOR});
        const firstDialog=await readDialogState(),firstCover=await coverPreviewSnapshot(resolved.page);
        await session.pause(250);
        const secondDialog=await readDialogState(),secondCover=await coverPreviewSnapshot(resolved.page);
        const after=await session.readBoundActionPage(input.composePageBinding);
        if(after.page!==resolved.page)fail('KUAISHOU_COMPOSE_STATE_LOST','封面只读取样期间原页面漂移');
        const open=firstDialog?.dialog_count===1&&secondDialog?.dialog_count===1;
        const closed=firstDialog?.dialog_count===0&&secondDialog?.dialog_count===0&&firstCover?.regionCount===1&&secondCover?.regionCount===1&&
          firstCover.sources?.length===1&&secondCover.sources?.length===1&&coverPreviewDigest(firstCover)===coverPreviewDigest(secondCover);
        return {bound_page_verified:true,compose_guide:await dismissComposeGuide(resolved.page,true)===true,cover_resume_state:{dialog_open:Number.isSafeInteger(secondDialog?.dialog_count)?secondDialog.dialog_count>0:null,
          dialog_count:secondDialog?.dialog_count??null,applied_preview_count:secondCover?.regionCount===1?secondCover.sources?.length??0:0,
          applied_preview_sha256:closed?coverPreviewDigest(secondCover):null,
          stable:firstDialog?.access_blocked===false&&secondDialog?.access_blocked===false&&(open||closed)},publication_or_retry_permission:false};
      }
      await resolved.page.evaluate(revealKuaishouPublishFooter);
      await session.pause(250);
      const observed=await resolved.page.evaluate(kuaishouComposeDiagnostics);
      const file=await sealedFileBindingSnapshot(resolved.page,input.sourceVideo,'video');
      const preview=await resolved.page.evaluate(readKuaishouBoundVideoPreview,{expectedSize:input.sourceVideo.byteSize,expectedSha256:input.sourceVideo.sha256});
      const cover=await coverPreviewSnapshot(resolved.page);
      const coverEntries=await resolved.page.evaluate(readKuaishouCoverEntryDiagnostics);
      const submitControl=typeof session.resolveUniqueClickable==='function'?await session.resolveUniqueClickable(kuaishouPublishControls(resolved.page),{expectedText:'发布',inspectOnly:true}):null;
      const census=await resolved.page.locator(VIDEO_INPUT_SELECTOR).evaluateAll(kuaishouVideoInputCensus);
      const after=await session.readBoundActionPage(input.composePageBinding);
      if(after.page!==resolved.page)fail('KUAISHOU_COMPOSE_STATE_LOST','只读期间原页漂移');
      let screenshot=null;
      const body=clean(await resolved.page.locator('body').innerText());
      if(!/(?:扫码|二维码|验证码|请登录|登录失效|手机号登录)/.test(body)&&typeof session.screenshotEvidence==='function')
        screenshot=await session.screenshotEvidence(resolved.page,'kuaishou-bound-compose-read');
      return {bound_page_verified:true,observation:observed,preview,submit_control:submitControl,
        uploaded_cover_pixels:await resolved.page.evaluate(readUploadedCoverPixels,{expectedSize:input.sourceCover?.byteSize,expectedSha256:input.sourceCover?.sha256,referenceDataUrl:input.sourceCover?.dataUrl}),
        cover_bytes:await resolved.page.evaluate(readLocalCoverByteDiagnostics,{expectedSize:input.sourceCover?.byteSize,expectedSha256:input.sourceCover?.sha256,referenceDataUrl:input.sourceCover?.dataUrl}),cover_dom:await resolved.page.evaluate(readCoverDomDiagnosticsFor('kuaishou')),cover_region_count:cover.regionCount,cover_entries:coverEntries,video_file_sha256_matched:file.verified===true,
        video_candidate_count:census.items.filter(item=>item.kind==='VIDEO').length,
        empty_video_candidate_count:census.eligible_indices.length,screenshot_evidence:screenshot,
        publication_or_retry_permission:false};
    },

    async inspectUploadReadiness(input) {
      if (input.origin !== ORIGIN) fail("KUAISHOU_ORIGIN_MISMATCH", "快手origin不在固定白名单");
      let existingCompose = null;
      if (typeof session.pagesForOrigin === 'function') {
        const existing = (await session.pagesForOrigin({origin: ORIGIN, pathPrefixes: [PUBLISH_PATH]}))
          .filter(page => new URL(page.url()).pathname === PUBLISH_PATH);
        const pages = [];
        for (const page of existing.slice(0,8)) pages.push(await page.evaluate(kuaishouComposeDiagnostics));
        existingCompose = {page_count: existing.length, truncated: existing.length > 8, pages};
      }
      const opened = await session.newActionPage({origin: ORIGIN, url: PUBLISH_ACTION_URL, purpose: "kuaishou-readonly-compose-preflight"});
      if (!opened?.createdForAction || !opened.page) fail("KUAISHOU_ACTION_PAGE_INVALID", "快手未取得独立预检页");
      try {
        const identity = await waitForIdentityEvidence(opened.page, null, session, {checkIdentity: false});
        if (!identity.sessionVerified || !identity.operatorVerified) fail("KUAISHOU_ACCOUNT_OR_SESSION_BLOCKED", "快手会话或运营权限未核验");
        const census = await waitForVideoInputCensus(session, opened.page);
        return { form_ready: census.eligible_indices.length === 1, video_candidate_count: census.items.filter(item => item.kind === "VIDEO").length,
          empty_video_candidate_count: census.eligible_indices.length, file_selection_attempted: false, submit_attempted: false,
          input_census: census, existing_compose: existingCompose };
      } finally { await session.closeActionPage(opened.page); }
    },

    async readCreator(input) {
      if (input.origin !== ORIGIN) fail("KUAISHOU_ORIGIN_MISMATCH", "快手origin不在固定白名单");
      const mode = identityCheckMode(input.identityCheckMode);
      const checkIdentity = creatorIdentityCheckRequired(mode);
      const expected = checkIdentity ? expectedDisplayName(input.account) : null;
      const observed = await inspectManagementOnIndependentPage(
        expected,
        input.candidate.workMatch.text,
        "kuaishou-creator-read",
        { checkIdentity, diagnosticRead: input.diagnosticRead === true }
      );
      const identity = observed.identity;
      const inspection = observed.inspection;
      const matches = inspection.matches;
      const duplicateFound = matches.length > 0;
      const operatorVerified = identity.operatorVerified &&
        ["MATCH_LATCHED", "EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"].includes(inspection.negativeProof);
      return {
        origin: ORIGIN,
        account: input.account,
        accountVerified: identity.accountVerified,
        sessionVerified: observed.sessionVerified,
        operatorVerified,
        duplicateFound,
        evidence: {
          kind: "kuaishou-management-row-v1",
          management_controls:observed.managementControls,
          management_views:observed.managementViews,
          management_read_strategy:observed.managementReadStrategy,
          page_path: safeUrlPath(identity.url),
          expected_display_name: checkIdentity ? expected : null,
          observed_display_name: checkIdentity ? identity.observedDisplayName : null,
          login_marker_present: /(?:扫码登录|登录失效|请登录|login)/i.test(identity.body),
          operator_blocked: identity.operatorBlocked === true,
          display_name_matched: checkIdentity && identity.accountVerified === true,
          operator_surface_matched: operatorVerified,
          ...(mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED ? {} : {
            identity_check_mode: mode,
            identity_check_performed: checkIdentity,
            identity_surface_visited: false
          }),
          management_row_count: inspection.rows.length,
          raw_visible_row_count: inspection.rawVisibleRowCount,
          rows_truncated: inspection.rowsTruncated,
          result_set_complete:inspection.resultSetComplete,
          total_result_count:inspection.totalResultCount,
          filter_query_bound:inspection.filterQueryBound,
          management_negative_proof: duplicateFound ? null : inspection.negativeProof,
          management_duplicate_proof: duplicateFound ? "MATCH_LATCHED" : null,
          management_visible_evidence: observed.sessionVerified && operatorVerified && (!checkIdentity || identity.accountVerified)
            ? visibleManagementEvidence(inspection, input.candidate.workMatch.text, observationNow(clock)) : null,
          management_row_identity: matches.length === 1 && stableManagementRowIdentity(matches[0])
            ? `key:${stableManagementRowIdentity(matches[0])}` : null,
          management_proof_samples: inspection.sampleCount ?? 0,
          management_proof_span_ms: inspection.stableSpanMs ?? 0,
          list_root_verified: inspection.listRootVerified === true,
          rows_scoped_to_list: inspection.rowsScopedToList === true,
          empty_scoped_to_list: inspection.emptyScopedToList === true,
          duplicate_match_count: matches.length,
          // Round 2 (PB-12): the matched row's own privacy label, e.g. 私密.
          management_row_privacy_text: matches.length === 1 ? matches[0].privacyText ?? null : null,
          // Round 5 (B3): on an explicit read-only diagnostic read only, the one matched row's
          // text, for the canary's copy read-back. Never a publication proof, and ordinary reads
          // keep copy text out of the evidence.
          ...(input.diagnosticRead === true ? { management_row_text: matches.length === 1 ? String(matches[0].text ?? "").slice(0, 1200) : null } : {}),
          duplicate_rows: matches.map((row) => ({ row_key: row.rowKey, thumbnail_present: row.thumbnailPresent })),
          // Round 9 (B1): whether "not found" here means "not there" (see kuaishouListRead).
          list_read: observed.listRead
        }
      };
    },

    async completeBoundCompose(input) {
      assertPublicationModeImplemented("kuaishou", input?.plan);
      refuseRestrictedResume(input);
      return this.upload({...input,resumeOwnedBinding:input.composePageBinding},boundContinuationKey);
    },

    async upload(input, continuationKey=null) {
      assertPublicationModeImplemented("kuaishou", input?.plan);
      if (input.origin !== ORIGIN) fail("KUAISHOU_ORIGIN_MISMATCH", "快手origin不在固定白名单");
      const resuming=continuationKey===boundContinuationKey;
      if(resuming) refuseRestrictedResume(input);
      const coverOnly=resuming&&input.coverContinuationVerified===true;
      const guided=resuming&&input.boundComposeGuide===true;
      const fileBound=coverOnly||guided;
      const confirmUploaded=coverOnly&&input.confirmUploadedCover===true;
      const retainApplied=coverOnly&&input.retainAppliedKuaishouCover===true;
      let coverFileSelectionAttempted=false;
      if(Boolean(input.resumeOwnedBinding)!==resuming)fail('KUAISHOU_COMPOSE_BINDING_INVALID','原页继续仅接受固定Host入口');
      const directHumanExecution = input.directHumanExecution === true;
      const composePageLifecycle = optionalComposePageLifecycle(input);
      const visiblePreviewContinuation = resuming && directHumanExecution;
      const attemptKey=input.idempotencyKey+(retainApplied?':retain-applied-cover':coverOnly?':complete-cover':resuming?':complete-owned':'');
      if (uploadAttempts.has(attemptKey)) fail("KUAISHOU_UPLOAD_REUSE", "同一快手上传键已尝试，禁止自动重试", "UNCERTAIN");
      const mode = identityCheckMode(input.identityCheckMode);
      const checkIdentity = mutationIdentityCheckRequired(mode);
      const expected = checkIdentity ? expectedDisplayName(input.plan.account) : null;
      const accountClaimKey = mutationAccountClaim(input, mode);
      const assets = await requireSealedAssets(input);
      if(resuming) {
        const b=input.resumeOwnedBinding,o=b?.owner,s=b?.state;
        if(b?.schema_version!==COMPOSE_PAGE_RESUME_BINDING_SCHEMA||o?.platform!=='kuaishou'||o?.intent_id!==input.intentId||
          o?.package_id!==input.packageId||o?.source_video_sha256!==assets.video.sha256||o?.origin!==ORIGIN||o?.path!==PUBLISH_PATH||
          o?.upload_idempotency_key!==input.idempotencyKey||!SAFE_TARGET_ID.test(o?.target_id??'')||s?.state!==(fileBound?'FILE_BOUND':'OWNED')||
          s?.revision!==(fileBound?1:0)||s?.submit_attempt_count!==0||
          (fileBound?(visiblePreviewContinuation?!knownVideoBinding(assets.video,s?.video_file_binding_sha256):s?.video_file_binding_sha256!==blobBindingDigest(assets.video)):s?.video_file_binding_sha256!==null)||s?.resume_state_sha256!==null||
          !composePageLifecycle||typeof input.beforeBoundComposeMutation!=='function')
          fail('KUAISHOU_COMPOSE_BINDING_INVALID','原页继续要求同包同源未提交OWNED/rev0和单次写入门');
      }

      // Re-open the management surface immediately before the first remote
      // file mutation.  A creator-read attestation may be up to 30 minutes
      // old; it cannot substitute for the final row-level duplicate check.
      let dedupeRead;
      try {
        dedupeRead = await inspectManagementOnIndependentPage(
          expected,input.plan.work_match.text,"kuaishou-upload-dedupe",{checkIdentity,requireCompleteAbsence:false});
        // A fresh claimed upload uses the existing stable duplicate check below.
        // Original-page preparation uses the same stable row check; status reads
        // still cannot infer full absence from a partial list.
      } catch(error) {
        if(dedupeRead?.listRead)attachListRead(error,dedupeRead.listRead);
        // This exact call precedes action-page creation, owner persistence and
        // every file command. A bound continuation has different history.
        if(!resuming && error?.code==='KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN') {
          error.outcome='DEFINITIVE_NOT_APPLIED';
          error.receiptDiagnostic={schema_version:'kuaishou-before-file-diagnostic.v1',
            stage:'INITIAL_MANAGEMENT_READ',resuming_bound:false,action_page_created:false,
            file_selection_attempted:false,upload_started:false,submit_attempted:false,
            source_video_sha256:assets.video.sha256,source_video_byte_size:assets.video.byteSize};
        }
        throw error;
      }
      if ((checkIdentity && !dedupeRead.accountVerified) || !dedupeRead.sessionVerified || !dedupeRead.operatorVerified) {
        fail("KUAISHOU_ACCOUNT_OR_SESSION_BLOCKED", "快手作品管理页未核验会话或运营权限");
      }
      const dedupeInspection = dedupeRead.inspection;
      if (dedupeInspection.matches.length > 0) {
        fail("KUAISHOU_DUPLICATE_WORK_FOUND", "快手作品管理页已存在匹配作品/草稿，禁止重复上传");
      }
      if (!["EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"].includes(dedupeInspection.negativeProof)) {
        fail("KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN", "快手上传前查重未形成稳定负向证明", "UNCERTAIN");
      }
      const baselineMatchingRowIdentities = dedupeInspection.matches.map(stableManagementRowIdentity).filter(Boolean);

      let page;
      let actionPageOwned = false;
      if(resuming) {
        const owner=input.resumeOwnedBinding.owner;
        const adopted=await session.adoptBoundActionPage({target_id:owner.target_id,origin:ORIGIN,path:PUBLISH_PATH});
        if(adopted?.target_id!==owner.target_id||adopted?.origin!==ORIGIN||adopted?.path!==PUBLISH_PATH||adopted?.adopted!==true||session.ownsActionPage(adopted.page)!==true)
          fail('KUAISHOU_RESUME_TARGET_INVALID','原target采用失败');
        page=adopted.page;actionPageOwned=true;
      } else if (composePageLifecycle !== null) {
        if (typeof session.newActionPage !== "function" || typeof session.retainActionPage !== "function") {
          fail("KUAISHOU_ACTION_PAGE_CAPABILITY_MISSING", "Host session缺少快手可恢复操作页创建或保留能力");
        }
        const opened = await session.newActionPage({
          origin: ORIGIN,
          url: PUBLISH_ACTION_URL,
          purpose: "kuaishou-direct-publish"
        });
        if (opened?.createdForAction !== true || !opened.page) {
          fail("KUAISHOU_ACTION_PAGE_INVALID", "快手发布未取得Host新建的唯一操作页");
        }
        page = opened.page;
        actionPageOwned = true;
      } else {
        page = await session.getPage({ origin: ORIGIN, url: PUBLISH_URL });
      }
      let identity;
      try {
        identity = await waitForIdentityEvidence(page, expected, session, { checkIdentity });
      } catch (error) {
        if (!resuming && actionPageOwned && typeof session.closeActionPage === "function") {
          await session.closeActionPage(page).catch(() => {});
        }
        throw error;
      }
      if (!identity.sessionVerified || (checkIdentity && !identity.accountVerified) || !identity.operatorVerified) {
        if (!resuming && actionPageOwned && typeof session.closeActionPage === "function") {
          await session.closeActionPage(page).catch(() => {});
        }
        fail("KUAISHOU_ACCOUNT_OR_SESSION_BLOCKED", "快手会话或发布权限未核验");
      }
      if (!visiblePreviewContinuation&&/(?:还有上次未发布的视频|继续编辑)/.test(identity.body)) {
        if (!resuming && actionPageOwned && typeof session.closeActionPage === "function") {
          await session.closeActionPage(page).catch(() => {});
        }
        fail("KUAISHOU_EXISTING_DRAFT_REQUIRES_REVIEW", "快手存在旧草稿，禁止自动覆盖或新建重复上传");
      }

      KS.note("upload", "video_input", VIDEO_INPUT_LOOKUP);
      const videoInputs = page.locator(VIDEO_INPUT_SELECTOR);
      const videoCensus = visiblePreviewContinuation ? null : await waitForVideoInputCensus(session, page);
      if (videoCensus!==null&&videoCensus.eligible_indices.length !== 1) {
        if (!resuming && actionPageOwned && typeof session.closeActionPage === "function") {
          await session.closeActionPage(page).catch(() => {});
        }
        fail("KUAISHOU_VIDEO_INPUT_NOT_UNIQUE", "快手发布表单没有且仅有一个视频输入框");
      }
      const selectedVideoIndex = videoCensus?.eligible_indices[0];
      const videoInput = videoCensus===null?null:videoInputs.nth(selectedVideoIndex);
      if(!resuming)uploadAttempts.add(attemptKey);
      let uploadStarted = resuming;
      let composePageDescriptor = resuming?{target_id:input.resumeOwnedBinding.owner.target_id,origin:ORIGIN,path:PUBLISH_PATH}:null;
      try {
        if(!resuming) {
        await session.setFileInput(page, videoInput, assets.video.path, {
          requireUnique: true,
          requireEmpty: true,
          // The transport invokes this immediately before
          // DOM.setFileInputFiles. Locator/path/CDP preparation failures before
          // this point are provably not applied; no fallback write is attempted.
          onBeforeMutation: async () => {
            const current = await page.locator(VIDEO_INPUT_SELECTOR).evaluateAll(kuaishouVideoInputCensus);
            if (current.eligible_indices.length !== 1 || current.eligible_indices[0] !== selectedVideoIndex) {
              fail("KUAISHOU_VIDEO_INPUT_NOT_UNIQUE", "快手视频输入框在文件命令前已漂移或不唯一");
            }
            if (composePageLifecycle !== null) {
              if (typeof session.describeActionPage !== "function") {
                fail("KUAISHOU_ACTION_PAGE_CAPABILITY_MISSING", "Host session缺少快手操作页target描述能力");
              }
              composePageDescriptor = await session.describeActionPage(page, {
                origin: ORIGIN,
                path: PUBLISH_PATH
              });
              await composePageLifecycle.recordOwned(composePageDescriptor);
            }
            // Round 8 (B2, PB-09): the durable claim of the one video selection.
            // A rejecting hook leaves uploadStarted false: nothing is selected.
            await emitAdapterStep(input, "kuaishou", "FILE_SELECTED");
            uploadStarted = true;
          }
        });
        }
        if (!(await waitForUploadReady(session, page, {visiblePreview:visiblePreviewContinuation}))) {
          fail("KUAISHOU_UPLOAD_NOT_READY", "快手上传/转码未在限定时间内完成", "UNCERTAIN");
        }
        let videoBindingScope=visiblePreviewContinuation?'VISIBLE_READY_PREVIEW':resuming?'SAME_ORIGIN_BLOB':'FILE_LIST';
        let videoBinding = await currentVideoBinding(page,assets.video,videoBindingScope,
          fileBound?input.resumeOwnedBinding.state.video_file_binding_sha256:null);
        if(!resuming&&!videoBinding.verified&&videoBinding.selectedInputCount===0&&videoBinding.selectedFileCount===0) {
          videoBindingScope='SAME_ORIGIN_BLOB';
          videoBinding=await currentVideoBinding(page,assets.video,videoBindingScope);
        }
        if (!videoBinding.verified) {
          fail("KUAISHOU_VIDEO_BINDING_UNVERIFIED", "快手上传后未能从唯一FileList精确绑定Host密封视频", "UNCERTAIN");
        }
        const guideClosed=await dismissComposeGuide(page);
        if (guided && !guideClosed) fail('KUAISHOU_COMPOSE_STATE_LOST','原页引导状态已变化，请重新核对原页');
        KS.note("compose", "description_editors", DESCRIPTION_EDITORS_LOOKUP); // Round 5 (B5): from the map
        const editors=page.locator(DESCRIPTION_EDITORS_LOOKUP.css);
        let captionAlreadySet=false;
        if(resuming) {
          const observed=await page.evaluate(kuaishouComposeDiagnostics);
          const existingCaption=await editors.count()===1?clean(await editors.first().innerText()):null;
          captionAlreadySet=existingCaption===assets.copy.caption;
          if((!visiblePreviewContinuation&&(observed.selected_video_count!==0||(!coverOnly&&observed.video_element_count!==1)||
            observed.busy_text_present!==false||observed.failure_markers.length!==0||observed.old_draft_prompt!==false))||
            (await editors.count())!==1||
            (!captionAlreadySet&&(coverOnly||existingCaption!==''))||Boolean(await visibleCoverDialog(page))!==(coverOnly&&!retainApplied))
            fail('KUAISHOU_COMPOSE_EXISTING_EDITS_BLOCKED','原页已有编辑或未就绪，禁止覆盖');
          const freshTarget=await session.describeActionPage(page,{origin:ORIGIN,path:PUBLISH_PATH});
          if(freshTarget.target_id!==input.resumeOwnedBinding.owner.target_id)fail('KUAISHOU_COMPOSE_BINDING_INVALID','原页target漂移');
          if((await coverPreviewSnapshot(page)).regionCount!==1)fail('KUAISHOU_COVER_REGION_MISSING','原页继续前必须唯一定位封面预览区域');
          if(!confirmUploaded&&!retainApplied){await input.beforeBoundComposeMutation();uploadAttempts.add(attemptKey);}
        }
        if (composePageLifecycle !== null && !guided) {
          await composePageLifecycle.recordFileBound({
            video_file_binding_sha256: videoBinding.digest
          });
        }
        // Round 8 (B2): upload/transcode ready and the video bound on this page.
        await emitAdapterStep(input, "kuaishou", "UPLOADED");

        const editor = page.locator(DESCRIPTION_EDITORS_LOOKUP.css).first();
        if (await editor.count() !== 1) fail("KUAISHOU_COPY_EDITOR_MISSING", "快手作品描述输入框未出现");
        if(!coverOnly&&!captionAlreadySet)await session.typeText(page, editor, assets.copy.caption);
        const copyReadback = clean(await editor.innerText().catch(() => ""));
        if (copyReadback !== assets.copy.caption) fail("KUAISHOU_COPY_NOT_PERSISTED", "快手文案真实输入后回读不一致");

        const beforeCover = await coverPreviewSnapshot(page);
        if (beforeCover.regionCount < 1) fail("KUAISHOU_COVER_REGION_MISSING", "快手主表单未出现可核验的封面区域");
        let coverBinding,coverBindingScope='EXACT_NODE_TRUSTED_SELECTION_EVENT',afterCover;
        if(retainApplied) {
          if(beforeCover.regionCount!==1||beforeCover.sources.length===0||await visibleCoverDialog(page))
            fail('KUAISHOU_APPLIED_COVER_NOT_READY','保留封面要求唯一已应用预览，封面弹窗已关闭');
          await session.pause(250);
          afterCover=await coverPreviewSnapshot(page);
          if(coverPreviewDigest(beforeCover)!==coverPreviewDigest(afterCover)||await visibleCoverDialog(page))
            fail('KUAISHOU_COMPOSE_COVER_DRIFT','已接受封面预览在继续前发生变化');
          coverBindingScope='ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW';
          coverBinding={verified:true,digest:visibleCoverBindingDigest(assets.portrait,coverPreviewDigest(afterCover),coverBindingScope)};
        } else {
        if (!coverOnly&&await visibleCoverDialog(page)) fail("KUAISHOU_COVER_DIALOG_PREEXISTING", "快手封面对话框在点击入口前已存在，禁止沿用不明对话框");
        let coverOpened = coverOnly;
        for (const label of ["上传新封面", "上传封面", "更换封面", "编辑封面", "封面设置"]) {
          if(coverOpened)break;
          if (await session.clickText(page, label, {
            exact: true,
            selectorCandidates: label==='封面设置'?[...COVER_FULL_EDITOR_LOOKUP.parts]:[...COVER_ENTRY_CANDIDATES_LOOKUP.parts], // Round 5 (B5): from the map
            strictSelectorCandidates: true
          }).catch(() => false)) {
            coverOpened = true;
            break;
          }
        }
        if (!coverOpened) fail("KUAISHOU_COVER_DIALOG_MISSING", "快手自定义封面入口未出现");
        const dialogOpened = await session.waitForCondition(page, async () => Boolean(await visibleCoverDialog(page)), {
          timeoutMs: 10_000,
          intervalMs: 200
        });
        if (!dialogOpened) fail("KUAISHOU_COVER_DIALOG_MISSING", "点击快手封面入口后未进入真实封面对话框");
        let dialog = await visibleCoverDialog(page);
        if (!dialog) fail("KUAISHOU_COVER_DIALOG_MISSING", "快手封面对话框在文件选择前消失");
        if(confirmUploaded) {
          // No file selection or tab/crop edits. Revalidate the already decoded
          // raw upload canvas, never the overlay/mask or an arbitrary first image.
          const proof=await page.evaluate(readUploadedCoverPixels,{expectedSize:assets.portrait.byteSize,expectedSha256:assets.portrait.sha256,
            referenceDataUrl:'data:image/png;base64,'+(await readFile(assets.portrait.path)).toString('base64'),rawCanvasOnly:true});
          if(proof?.status!=='EXACT_PIXELS'||proof.checked!==true||proof.exact!==true||proof.main_count!==1||proof.image_count!==1||proof.source_kind!=='CANVAS')
            fail('KUAISHOU_COVER_BINDING_UNVERIFIED','已有封面原始画布未通过精确像素证明，不选择文件或确认','UNCERTAIN');
          coverBindingScope='EXACT_DECODED_UPLOAD_PIXELS';
          coverBinding={verified:true,digest:decodedCoverBindingDigest(assets.portrait)};
        } else {
        dialog = await activateCoverUploadTab(page, session, dialog);
        const imageInput = await findDialogImageInput(dialog, page);
        if (imageInput === null) fail("KUAISHOU_COVER_INPUT_MISSING", "快手封面对话框内未出现图片输入框；主表单输入框不作为封面证据");
        const selection = await selectSealedImageWithWitness(session, page, imageInput, assets.portrait, {
          origin: ORIGIN, path: PUBLISH_PATH,
          // Live 13 Oct 2026: Kuaishou replaces the image input after its
          // trusted change event (events 2, sha matched, node detached), the
          // same as Douyin. Keep the event proof; a new node is not trusted.
          allowPostEventDetach: true,
          onBeforeMutation: () => { coverFileSelectionAttempted = true; }
        });
        const postSelection = await sealedFileBindingSnapshot(page, assets.portrait, "image");
        let fallbackPixelProof = null;
        coverBinding = {
          ...selection,
          // An empty post-event FileList is expected for reset-on-change SPAs.
          // A non-empty contradictory/multi-file census is still a hard stop.
          verified: selection.verified === true && (postSelection.verified ||
            (postSelection.selectedInputCount === 0 && postSelection.selectedFileCount === 0)),
          digest: selection.verified ? imageSelectionBindingDigest(assets.portrait) : null
        };
        if(!coverBinding.verified&&coverFileSelectionAttempted&&selection.reason==='IMAGE_WITNESS_MISSING_OR_SHA_MISMATCH'&&
          selection.event_count===0&&selection.observed_sha256===null&&selection.post_selected_count===0&&
          postSelection.selectedInputCount===0&&postSelection.selectedFileCount===0) {
          // Some real upload components consume the file before either event
          // observer sees it. Do not select it again, and do not forge an event
          // proof. The existing v4 scope can instead bind the unique semantic
          // raw upload canvas to decoded pixels of the sealed PNG.
          await session.pause(1500);
          const proof=await page.evaluate(readUploadedCoverPixels,{expectedSize:assets.portrait.byteSize,expectedSha256:assets.portrait.sha256,
            referenceDataUrl:'data:image/png;base64,'+(await readFile(assets.portrait.path)).toString('base64'),rawCanvasOnly:true});
          fallbackPixelProof=proof;
          if(proof?.status==='EXACT_PIXELS'&&proof.checked===true&&proof.exact===true&&proof.main_count===1&&proof.image_count===1&&proof.source_kind==='CANVAS') {
            coverBindingScope='EXACT_DECODED_UPLOAD_PIXELS';
            coverBinding={verified:true,digest:decodedCoverBindingDigest(assets.portrait)};
          }
        }
        if (!coverBinding.verified) {
          // Keep only shapes, counts and statuses: no pixels, bytes or paths.
          const pick = (o, keys) => Object.fromEntries(keys.filter(k => o && Object.hasOwn(o, k)).map(k => [k, o[k]]));
          // Only the pixel proof the fallback already read; no extra page reads.
          const pixelProof = fallbackPixelProof ? pick(fallbackPixelProof, ['status','main_count','image_count','width','height','source_kind','checked','exact']) : null;
          try {
            fail("KUAISHOU_COVER_BINDING_UNVERIFIED", "快手封面单次选择事件未能精确绑定密封字节，或事后FileList出现矛盾", "UNCERTAIN");
          } catch (error) {
            error.receiptDiagnostic = Object.freeze({schema_version: 'kuaishou-cover-binding-diagnostic.v1',
              selection: pick(selection, ['verified','reason','event_count','post_selected_count']),
              selection_sha_matched: typeof selection?.observed_sha256 === 'string' ? selection.observed_sha256 === assets.portrait.sha256 : null,
              post_selection: pick(postSelection, ['verified','selectedInputCount','selectedFileCount']),
              pixel_proof: pixelProof});
            throw error;
          }
        }
        await session.pause(1_500);
        }
        dialog = await visibleCoverDialog(page);
        if (!dialog || !await clickDialogPrimaryConfirm(dialog,confirmUploaded?async()=>{
          await input.beforeBoundComposeMutation();
          uploadAttempts.add(attemptKey);
        }:undefined)) {
          fail("KUAISHOU_COVER_CONFIRM_MISSING", "快手当前封面对话框内未出现唯一可见且可用的确认按钮");
        }
        const dialogClosed = await session.waitForCondition(page, async () =>
          !(await dialog.isVisible().catch(() => false)) && !(await visibleCoverDialog(page)), {
          timeoutMs: 10_000,
          intervalMs: 200
        });
        if (!dialogClosed) fail("KUAISHOU_COVER_DIALOG_NOT_CLOSED", "快手封面确认后对话框未关闭");
        afterCover = await coverPreviewSnapshot(page);
        const previewBound = await session.waitForCondition(page, async () => {
          afterCover = await coverPreviewSnapshot(page);
          return hasNewCoverPreview(beforeCover, afterCover);
        }, { timeoutMs: 10_000, intervalMs: 250 });
        if (!previewBound) fail("KUAISHOU_COVER_NOT_BOUND", "快手封面确认后主表单封面区域未出现新预览，无法证明密封封面已绑定");
        }
        // Round 8 (B2): the custom cover is confirmed (new main-form preview, or
        // the operator-accepted applied preview held stable).
        await emitAdapterStep(input, "kuaishou", "COVERS_APPLIED");
        if (assets.aigcDisclosureRequired) await ensureAigcDisclosure(page, session);
        // PB-12: a restricted visibility (仅自己可见) is selected and read back
        // here, re-read before the submit click, and never replaced by public.
        const requestedMode = requestedVisibility("kuaishou", input.plan);
        if (requestedMode !== "PUBLIC") {
          await selectVisibility(page, { platform: "kuaishou", runtime: selectors, visibility: requestedMode });
        }

        const uploadRef = shortRef("kuaishou-draft", `${input.idempotencyKey}:${clock()}`);
        const draftBindingInspection = await inspectManagementOnIndependentPage(
          expected,
          input.plan.work_match.text,
          "kuaishou-upload-draft-binding",
          { checkIdentity, requireCompleteAbsence:false }
        );
        if ((checkIdentity && !draftBindingInspection.accountVerified) || !draftBindingInspection.sessionVerified ||
            !draftBindingInspection.operatorVerified) {
          fail("KUAISHOU_UPLOAD_DRAFT_BINDING_UNVERIFIED", "快手upload后草稿绑定未验证会话和运营权限", "UNCERTAIN");
        }
        const draftBindingMatches = draftBindingInspection.inspection.matches ?? [];
        if (draftBindingMatches.length > 1) {
          fail("KUAISHOU_UPLOAD_DRAFT_BINDING_AMBIGUOUS", "快手upload后管理页出现多条匹配行，无法绑定本次草稿", "UNCERTAIN");
        }
        const boundSelfDraftIdentity = draftBindingMatches.length === 1
          ? stableManagementRowIdentity(draftBindingMatches[0])
          : null;
        if (draftBindingMatches.length === 1 &&
            (boundSelfDraftIdentity === null || classifyManagementState(draftBindingMatches[0]) !== "DRAFT")) {
          fail("KUAISHOU_UPLOAD_DRAFT_BINDING_UNVERIFIED", "快手upload后匹配行不是可稳定跟踪的本次草稿", "UNCERTAIN");
        }
        const pendingDraft = {
          page,
          account: input.plan.account,
          accountClaimKey,
          identityCheckMode: mode,
          directHumanExecution,
          aigcDisclosure: assets.aigcDisclosure,
          aigcDisclosureRequired: assets.aigcDisclosureRequired,
          packageDigest: input.packageDigest,
          copy: assets.copy.caption,
          video: assets.video,
          videoBindingDigest: videoBinding.digest,
          videoBindingScope,
          cover: assets.portrait,
          coverBindingDigest: coverBinding.digest,
          workMatch: input.plan.work_match,
          coverPreviewDigest: coverPreviewDigest(afterCover),
          baselineMatchingRowIdentities,
          draftBinding: {
            uploadRef,
            uploadIdempotencyKey: input.idempotencyKey,
            assetSha256: assets.video.sha256,
            workMatch: input.plan.work_match,
            boundSelfDraftIdentity
          },
          aigcDisclosureApplied: assets.aigcDisclosureRequired,
          visibility: requestedMode,
          targetId: composePageDescriptor?.target_id ?? null,
          intentId: input.intentId,
          submitted: false
        };
        drafts.set(uploadRef, pendingDraft);
        uploadAttempts.add(attemptKey);
        if (composePageLifecycle === null) {
          return {
            accepted: true,
            origin: ORIGIN,
            account: accountClaimKey,
            uploadRef,
            custom_cover_bound: true,
            custom_cover_default_preview_replaced: true,
            custom_cover_preview_digest: pendingDraft.coverPreviewDigest
          };
        }
        const resumeState = makeKuaishouResumeState({
          descriptor: composePageDescriptor,
          uploadRef,
          input,
          account: accountClaimKey,
          assets,
          videoBindingDigest: videoBinding.digest,
          videoBindingScope,
          coverBindingDigest: coverBinding.digest,
          coverBindingScope,
          coverPreviewDigest: pendingDraft.coverPreviewDigest,
          boundSelfDraftIdentity
        });
        await composePageLifecycle.recordPrepared(resumeState);
        await session.retainActionPage(page);
        return {
          accepted: true,
          origin: ORIGIN,
          account: accountClaimKey,
          uploadRef,
          custom_cover_bound: true,
          custom_cover_default_preview_replaced: !retainApplied,
          cover_preview_scope:coverBindingScope,
          cover_byte_identity_verified:!retainApplied,
          video_verification_scope:videoBindingScope,
          video_byte_identity_verified:videoBindingScope!=='VISIBLE_READY_PREVIEW',
          custom_cover_preview_digest: pendingDraft.coverPreviewDigest,
          resumeState
        };
      } catch (error) {
        if(error&&typeof error==='object')error.cover_file_selection_attempted=coverFileSelectionAttempted;
        if (!uploadStarted) {
          if (actionPageOwned && typeof session.closeActionPage === "function") {
            await session.closeActionPage(page).catch(() => {});
          }
          throw error;
        }
        // OWNED/FILE_BOUND pages can still be uploading after the bounded
        // tool returns. Preserve their exact target just like PREPARED pages.
        if (actionPageOwned && composePageLifecycle !== null) await session.retainActionPage(page);
        if (error?.outcome === "UNCERTAIN") throw error;
        const uncertain = new Error(String(error?.message || error));
        uncertain.code = typeof error?.code === "string" ? error.code : "KUAISHOU_UPLOAD_CALL_UNCERTAIN";
        uncertain.outcome = "UNCERTAIN";
        uncertain.cover_file_selection_attempted=coverFileSelectionAttempted;
        throw uncertain;
      }
    },

    async resumeCompose(input) {
      assertPublicationModeImplemented("kuaishou", input?.plan);
      refuseRestrictedResume(input);
      if (input?.origin !== ORIGIN || input?.platform !== "kuaishou") {
        fail("KUAISHOU_ORIGIN_MISMATCH", "快手恢复仅接受固定平台和origin");
      }
      const mode = identityCheckMode(input.identityCheckMode);
      const checkIdentity = mutationIdentityCheckRequired(mode);
      const expected = checkIdentity ? expectedDisplayName(input.plan?.account) : null;
      const accountClaimKey = mutationAccountClaim(input, mode);
      const assets = await requireSealedAssets(input);
      const resumeState = assertKuaishouResumeState(input.resumeState, {
        input,
        account: accountClaimKey,
        assets
      });
      assertComposePageBinding(input.composePageBinding, { input, resumeState, assets });
      if (drafts.has(resumeState.upload_ref)) {
        fail("KUAISHOU_RESUME_ALREADY_ACTIVE", "快手恢复状态已在当前driver中激活");
      }
      let adoptedPage = null;
      try {
        if (typeof session.adoptBoundActionPage !== "function" || typeof session.ownsActionPage !== "function") {
          fail("KUAISHOU_ACTION_PAGE_CAPABILITY_MISSING", "Host session缺少快手精确操作页恢复能力");
        }
        const adopted = await session.adoptBoundActionPage({
          target_id: resumeState.target_id,
          origin: resumeState.origin,
          path: resumeState.path
        });
        if (!adopted?.page || adopted.target_id !== resumeState.target_id ||
            adopted.origin !== resumeState.origin || adopted.path !== resumeState.path ||
            adopted.adopted !== true || session.ownsActionPage(adopted.page) !== true) {
          fail("KUAISHOU_RESUME_TARGET_INVALID", "快手恢复页未精确采用原target与路径");
        }
        adoptedPage = adopted.page;
        const draft = {
          page: adopted.page,
          account: input.plan.account,
          accountClaimKey,
          identityCheckMode: mode,
          directHumanExecution: input.directHumanExecution === true,
          aigcDisclosure: assets.aigcDisclosure,
          aigcDisclosureRequired: assets.aigcDisclosureRequired,
          packageDigest: input.packageDigest,
          copy: assets.copy.caption,
          video: assets.video,
          videoBindingDigest: resumeState.video_file_binding_sha256,
          videoBindingScope: resumeState.video_binding_scope??'FILE_LIST',
          cover: assets.portrait,
          coverBindingDigest: resumeState.cover_file_binding_sha256,
          workMatch: input.plan.work_match,
          coverPreviewDigest: resumeState.cover_preview_sha256,
          baselineMatchingRowIdentities: [],
          draftBinding: {
            uploadRef: resumeState.upload_ref,
            uploadIdempotencyKey: resumeState.upload_idempotency_key,
            assetSha256: assets.video.sha256,
            workMatch: input.plan.work_match,
            boundSelfDraftIdentity: resumeState.bound_self_draft_identity
          },
          aigcDisclosureApplied: assets.aigcDisclosureRequired,
          submitted: false
        };
        await assertPendingCompose(draft, expected, { checkIdentity, bindPublishControl: false });
        const management = await inspectManagementOnIndependentPage(
          expected,
          draft.workMatch.text,
          "kuaishou-resume-management-readonly",
          { checkIdentity, requireCompleteAbsence:false }
        );
        if ((checkIdentity && !management.accountVerified) ||
            !management.sessionVerified || !management.operatorVerified) {
          fail("KUAISHOU_RESUME_CREATOR_RECHECK_UNVERIFIED", "快手恢复时未充分验证会话、运营权限及账号策略");
        }
        const matches = management.inspection.matches ?? [];
        const boundIdentity = resumeState.bound_self_draft_identity;
        if ((boundIdentity === null && matches.length !== 0) ||
            (boundIdentity !== null &&
             (matches.length !== 1 || stableManagementRowIdentity(matches[0]) !== boundIdentity ||
              classifyManagementState(matches[0]) !== "DRAFT"))) {
          fail("KUAISHOU_RESUME_DRAFT_BINDING_DRIFT", "快手恢复时管理页草稿不再精确绑定原upload");
        }
        drafts.set(resumeState.upload_ref, draft);
        return {
          accepted: true,
          origin: ORIGIN,
          account: accountClaimKey,
          uploadRef: resumeState.upload_ref,
          resumed: true,
          custom_cover_bound: true,
          custom_cover_default_preview_replaced: !['OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW','ORIGINAL_APPLIED_VISIBLE_COVER_PREVIEW'].includes(resumeState.cover_binding_scope),
          cover_preview_scope: resumeState.cover_binding_scope,
          custom_cover_preview_digest: resumeState.cover_preview_sha256,
          resumeState
        };
      } catch (error) {
        if (adoptedPage !== null) {
          await closeOwnedComposePage(adoptedPage).catch(() => {});
        }
        drafts.delete(resumeState.upload_ref);
        const wrapped = new Error(String(error?.message || error));
        wrapped.code = typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{2,127}$/.test(error.code)
          ? error.code
          : "KUAISHOU_RESUME_NOT_APPLIED";
        wrapped.outcome = "DEFINITIVE_NOT_APPLIED";
        throw wrapped;
      }
    },

    async preflightSubmit(input) {
      assertPublicationModeImplemented("kuaishou", input?.plan);
      const state=drafts.get(input.uploadRef),mode=identityCheckMode(input.identityCheckMode);
      const checkIdentity=mutationIdentityCheckRequired(mode),expected=checkIdentity?expectedDisplayName(input.plan.account):null;
      if(input.origin!==ORIGIN||!state||state.submitted||submitAttempts.has(input.idempotencyKey)||
        state.packageDigest!==input.packageDigest||state.account!==input.plan.account||state.identityCheckMode!==mode||
        state.accountClaimKey!==mutationAccountClaim(input,mode)||state.directHumanExecution!==(input.directHumanExecution===true)||state.aigcDisclosure!==input.plan?.aigc_disclosure)
        fail('KUAISHOU_DRAFT_BINDING_MISSING','提交预检未绑定本进程已验收草稿');
      const management=await inspectManagementOnIndependentPage(expected,state.workMatch.text,'kuaishou-submit-preflight',{checkIdentity,requireCompleteAbsence:false});
      if((checkIdentity&&!management.accountVerified)||!management.sessionVerified||!management.operatorVerified)
        fail('KUAISHOU_SUBMIT_CREATOR_RECHECK_UNVERIFIED','快手提交预检的会话或运营权限未核验');
      const rows=management.inspection.matches??[],bound=state.draftBinding?.boundSelfDraftIdentity??null;
      if(bound===null?rows.length!==0:rows.length!==1||stableManagementRowIdentity(rows[0])!==bound||classifyManagementState(rows[0])!=='DRAFT')
        fail('KUAISHOU_SUBMIT_BASELINE_UNBOUND','快手提交预检草稿行不再精确绑定');
      await assertPendingCompose(state,expected,{checkIdentity,bindPublishControl:false,inspectPublishControl:true});
      // PB-12: read the visibility back before any submit opportunity is spent.
      let ready={ready:true,external_writes_performed:false};
      if((state.visibility??'PUBLIC')!=='PUBLIC') {
        const observed=await readSelectedVisibility(state.page,selectors);
        if(observed!==state.visibility)fail('KUAISHOU_PUBLICATION_MODE_DRIFT',`提交前可见范围回读为${observed??'未知'}，不是${state.visibility}；未消费提交机会`);
        ready={ready:true,external_writes_performed:false,publicationModeEvidence:publicationModeEvidence({platform:'kuaishou',plan:input.plan,phase:'PRE_SUBMIT',
          intentId:state.intentId??input.intentId,packageDigest:state.packageDigest,sourceVideoSha256:state.video.sha256,targetId:state.targetId,
          uploadRef:input.uploadRef,visibility:observed,observedAt:observationNow(clock)})};
      }
      // Round 8 (B2): copy, cover, AIGC declaration and visibility all read back on the bound page.
      await emitAdapterStep(input,'kuaishou','FORM_FILLED');
      return ready;
    },

    async submit(input) {
      assertPublicationModeImplemented("kuaishou", input?.plan);
      if (input.origin !== ORIGIN) fail("KUAISHOU_ORIGIN_MISMATCH", "快手origin不在固定白名单");
      const directHumanExecution = input.directHumanExecution === true;
      const state = drafts.get(input.uploadRef);
      const mode = identityCheckMode(input.identityCheckMode);
      const checkIdentity = mutationIdentityCheckRequired(mode);
      const expected = checkIdentity ? expectedDisplayName(input.plan.account) : null;
      const accountClaimKey = mutationAccountClaim(input, mode);
      if (!state || state.submitted || submitAttempts.has(input.idempotencyKey) ||
          state.packageDigest !== input.packageDigest || state.account !== input.plan.account ||
          state.identityCheckMode !== mode || state.accountClaimKey !== accountClaimKey ||
          state.directHumanExecution !== directHumanExecution ||
          state.aigcDisclosure !== input.plan?.aigc_disclosure) {
        fail("KUAISHOU_DRAFT_BINDING_MISSING", "快手提交未绑定本进程已验收草稿");
      }
      submitAttempts.add(input.idempotencyKey);
      state.submitted = true;
      let clickMayHaveBeenSent = false;
      let submittedAt = null;
      try {
        const preSubmit = await inspectManagementOnIndependentPage(
          expected,
          state.workMatch.text,
          "kuaishou-submit-precheck",
          { checkIdentity, requireCompleteAbsence:false }
        );
        if ((checkIdentity && !preSubmit.accountVerified) || !preSubmit.sessionVerified || !preSubmit.operatorVerified) {
          fail(
            "KUAISHOU_SUBMIT_CREATOR_RECHECK_UNVERIFIED",
            "快手最终点击前未验证会话和运营权限"
          );
        }
        const baselineMatchingRows = preSubmit.inspection.matches ?? [];
        const boundSelfDraftIdentity = state.draftBinding?.boundSelfDraftIdentity ?? null;
        const baselineRows = baselineMatchingRows.map((row) => ({
          identity: stableManagementRowIdentity(row),
          state: classifyManagementState(row)
        }));
        if ((boundSelfDraftIdentity === null && baselineRows.length !== 0) ||
            (boundSelfDraftIdentity !== null &&
             (baselineRows.length !== 1 || baselineRows[0].identity !== boundSelfDraftIdentity || baselineRows[0].state !== "DRAFT"))) {
          fail("KUAISHOU_SUBMIT_BASELINE_UNBOUND", "快手最终点击前的匹配行无法作为本次可跟踪草稿");
        }
        // Matching rows are intentionally not a second generic duplicate gate:
        // the platform may expose the current prepared upload as an autosaved
        // draft. The stable negative dedupe gate already ran before upload.
        const pendingCompose = await assertPendingCompose(state, expected, { checkIdentity });
        if ((state.visibility ?? "PUBLIC") !== "PUBLIC") {
          const observedVisibility = await readSelectedVisibility(state.page, selectors);
          if (observedVisibility !== state.visibility) {
            fail("KUAISHOU_PUBLICATION_MODE_DRIFT", `快手发布点击前可见范围回读为${observedVisibility ?? "未知"}，不是${state.visibility}；未点击发布`);
          }
        }
        const clicked = await session.clickResolvedControl(pendingCompose.publishControlBinding, {
          expectedText: "发布",
          assertActive: input.assertActive,
          onBeforeMutation: async () => {
            await input.assertActive?.();
            // Round 8 (B2, PB-09): durable claim before the one 发布 click; a
            // rejecting hook stops here, so no click is dispatched.
            await emitAdapterStep(input, "kuaishou", "SUBMIT_CLICKED");
            clickMayHaveBeenSent = true;
            submittedAt = observationNow(clock);
          }
        });
        if (!clicked) {
          clickMayHaveBeenSent = false;
          fail("KUAISHOU_SUBMIT_CONTROL_MISSING", "快手底部发布操作区按钮在原子点击前漂移");
        }

        const budget = managementInspectionBudget(clock, postSubmitTimeoutMs);
        const terminal = await budget.run(() => session.waitForCondition(state.page, async () => {
          budget.remaining();
          const text = clean(await state.page.locator("body").innerText());
          budget.remaining();
          return /(?:发布成功|提交成功|审核中|作品管理|内容管理)/.test(text);
        }, { timeoutMs: Math.min(30_000, budget.remaining()), intervalMs: 1_000 }));
        if (!terminal) fail("KUAISHOU_SUBMIT_RESULT_UNCERTAIN", "快手点击发布后未取得确定回执", "UNCERTAIN");

        const baselineIdentities = new Set(baselineRows.map((row) => row.identity));
        let row = null;
        let platformState = null;
        let visibleEvidence = null;
        let inspectionPage = null;
        const postSubmitAttempts = [];
        // One owned management tab, at most six spaced observations, one shared
        // deadline across navigation, readiness, refresh and list reads.
        try {
          const opened = await budget.run(async () => {
            const value = await session.newInspectionPage({
              origin: ORIGIN, url: MANAGE_URL, purpose: "kuaishou-submit-postcheck", timeoutMs: budget.remaining()
            });
            try { budget.remaining(); }
            catch (error) {
              if (value?.createdForInspection === true && value.page) await session.closeInspectionPage(value.page).catch(() => {});
              throw error;
            }
            if (value?.createdForInspection !== true || !value.page) {
              fail("KUAISHOU_INSPECTION_PAGE_INVALID", "快手提交后未取得独立管理检查页", "UNCERTAIN");
            }
            inspectionPage = value.page;
            return value;
          });
          inspectionPage = opened.page;
          // Round 8 (B3): read schedule, in ms after the click (the budget starts
          // when the one click returns; the compose-page terminal wait above
          // counts against it too). Live 14 Oct (83fb7a): the row was listed
          // from ~1 s but its status label only appeared between ~10 s and
          // ~18 s; live 13 Oct (ed10bf): no label within ~28 s, found by a
          // read-only status read ~60 s after the click. So read densely early
          // (0, 8, 16 s: the common 10-18 s case) and keep reading every
          // 10-12 s (26, 38, 50 s) to cover a late label up to ~50 s, all
          // inside the same 60 s budget. Every read reuses the one owned tab
          // (refresh, never a new tab), and nothing here can click again.
          // Each pause is scaled to the remaining budget: a read never starts
          // later than (budget - reserve), where the reserve is at least 5 s or
          // twice the slowest refresh+read seen so far, so the final read has
          // time to finish; reads closer than 4 s apart are skipped.
          const readOffsetsMs = [0, 8_000, 16_000, 26_000, 38_000, 50_000];
          const minReadGapMs = 4_000;
          const minReadReserveMs = 5_000;
          const elapsedMs = () => postSubmitTimeoutMs - budget.remaining();
          let plannedOffsetMs = readOffsetsMs[0];
          let lastAttemptStartedMs = null;
          let slowestAttemptMs = 0;
          try {
            for (let attempt = 0; attempt < readOffsetsMs.length; attempt += 1) {
              if (attempt > 0) {
                const latestStartMs = postSubmitTimeoutMs - Math.max(minReadReserveMs, 2 * slowestAttemptMs);
                const nextOffsetMs = readOffsetsMs.find(offset => offset > plannedOffsetMs && offset >= lastAttemptStartedMs + minReadGapMs);
                if (nextOffsetMs === undefined) break;
                const targetMs = Math.min(nextOffsetMs, latestStartMs);
                if (targetMs < lastAttemptStartedMs + minReadGapMs || elapsedMs() > latestStartMs) break;
                plannedOffsetMs = targetMs;
                const waitMs = targetMs - elapsedMs();
                if (waitMs > 0) await budget.run(() => session.pause(waitMs));
              }
              // Round 6 (B3): when each read ran, relative to the click, so the listing delay can be measured.
              lastAttemptStartedMs = elapsedMs();
              const attemptStartedAt = observationNow(clock);
              if (attempt > 0) {
                if (typeof session.refreshInspectionPage !== "function") {
                  fail("KUAISHOU_INSPECTION_REFRESH_UNAVAILABLE", "管理页尚未确认且Host缺少同页刷新能力", "UNCERTAIN");
                }
                await budget.run(() => session.refreshInspectionPage({
                  page: inspectionPage, origin: ORIGIN, url: MANAGE_URL,
                  purpose: "kuaishou-submit-postcheck", timeoutMs: budget.remaining()
                }));
              }
              const readStartedAt = observationNow(clock);
              const postSubmit = await budget.run(() => inspectManagementOnIndependentPage(
                expected, state.workMatch.text, "kuaishou-submit-postcheck", { checkIdentity, inspectionPage, budget }
              ));
              const readFinishedAt = observationNow(clock);
              slowestAttemptMs = Math.max(slowestAttemptMs, readFinishedAt - attemptStartedAt);
              if ((checkIdentity && !postSubmit.accountVerified) || !postSubmit.sessionVerified || !postSubmit.operatorVerified) {
                fail("KUAISHOU_POST_SUBMIT_IDENTITY_UNVERIFIED", "快手提交后管理页会话或运营权限未核验", "UNCERTAIN");
              }
              const candidates = postSubmit.inspection.matches ?? [];
              if (candidates.length > 1) {
                fail("KUAISHOU_MANAGEMENT_ROW_UNCONFIRMED", "快手提交后有多条目标匹配行，无法唯一核验", "UNCERTAIN");
              }
              const baselineInspection = preSubmit.inspection ?? {};
              const sinceClick = at => (Number.isFinite(submittedAt) ? Math.round(at - submittedAt) : null);
              postSubmitAttempts.push({
                attempt: attempt + 1,
                refreshed: attempt > 0,
                planned_offset_ms: plannedOffsetMs,
                attempt_started_ms_after_click: sinceClick(attemptStartedAt),
                read_started_ms_after_click: sinceClick(readStartedAt),
                read_finished_ms_after_click: sinceClick(readFinishedAt),
                candidates: candidates.length,
                row_count: postSubmit.inspection.rows?.length ?? null,
                result_set_complete: postSubmit.inspection.resultSetComplete === true,
                candidate_state: candidates.length === 1 ? classifyManagementState(candidates[0]) : null,
                candidate_status_source: candidates.length === 1 ? candidates[0].statusSource ?? null : null,
                candidate_row_key_stable: candidates.length === 1 ? stableManagementRowIdentity(candidates[0]) !== null : null,
                candidate_published_at_valid: candidates.length === 1 ? candidates[0].publishedAtEvidenceValid === true : null,
                candidate_time_matches_submit: candidates.length === 1 ? managementTimeMatchesSubmission(candidates[0].publishedAtText, submittedAt, observationNow(clock)) : null,
                baseline: { matches: baselineInspection.matches?.length ?? null, result_set_complete: baselineInspection.resultSetComplete === true,
                  negative_proof: baselineInspection.negativeProof ?? null, rows_truncated: baselineInspection.rowsTruncated === true,
                  raw_rows_equal: baselineInspection.rawVisibleRowCount === baselineInspection.rows?.length },
                // Round 9 (B1): this read-back's list completeness (diagnostic only).
                list_read: postSubmit.listRead ?? null,
              });
              if (candidates.length === 1) {
                const candidate = candidates[0];
                const candidateIdentity = stableManagementRowIdentity(candidate);
                const candidateState = classifyManagementState(candidate);
                const terminalState = ["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(candidateState);
                const isNewRow = candidateIdentity !== null && !baselineIdentities.has(candidateIdentity);
                const isTrackedDraftTransition = baselineRows.length === 1 && candidateIdentity === baselineRows[0].identity &&
                  baselineRows[0].state === "DRAFT";
                const transitionAccepted = boundSelfDraftIdentity !== null ? isTrackedDraftTransition : isNewRow;
                const visible = candidateIdentity === null || !candidate.publishedAtEvidenceValid ? visibleManagementEvidence(
                  postSubmit.inspection, state.workMatch.text, observationNow(clock), { baseline: preSubmit.inspection, submittedAt }
                ) : null;
                if ((terminalState && transitionAccepted) || visible !== null) {
                  row = candidate;
                  platformState = visible?.management_status ?? candidateState;
                  visibleEvidence = visible;
                  break;
                }
              }
            }
          } catch (error) {
            // Round 8 (B3): a read cut off by the budget (or any other stop
            // inside the loop) still reports the reads that did run.
            if (error && typeof error === "object" && !error.receiptDiagnostic) {
              error.receiptDiagnostic = Object.freeze({ schema_version: "kuaishou-post-submit-row-diagnostic.v1", attempts: postSubmitAttempts.slice() });
            }
            throw error;
          }
        } finally {
          budget.stop();
          if (inspectionPage !== null) await session.closeInspectionPage(inspectionPage);
        }
        if (!row || !platformState) {
          try { fail("KUAISHOU_MANAGEMENT_ROW_UNCONFIRMED", "快手提交后未观察到新目标行或已跟踪草稿的明确终态转换", "UNCERTAIN"); }
          catch (error) {
            error.receiptDiagnostic = Object.freeze({ schema_version: "kuaishou-post-submit-row-diagnostic.v1", attempts: postSubmitAttempts });
            throw error;
          }
        }
        if (!row.thumbnailPresent) fail("KUAISHOU_MANAGEMENT_THUMBNAIL_UNCONFIRMED", "快手作品管理行没有可见封面缩略图证据", "UNCERTAIN");
        const finalManagement = visibleEvidence === null ? finalKuaishouManagementEnvelope(row, platformState) : null;
        await closeOwnedComposePage(state.page).catch(() => {});
        drafts.delete(input.uploadRef);
        // Round 7 (B1): the per-read timings on a confirmed submit too, so the listing
        // delay is measured on every run. Not enumerable: receipts and their checks
        // see the same result shape as before; the canary reads it explicitly.
        return Object.defineProperty({
          accepted: true,
          origin: ORIGIN,
          account: accountClaimKey,
          state: "SUBMITTED",
          submissionRef: shortRef("kuaishou-work", `${input.packageDigest}:${row.rowKey}:${row.text}`),
          platformState,
          managementStatus: platformState,
          managementThumbnailPresent: row.thumbnailPresent,
          ...(finalManagement === null ? { visibleManagementEvidence: visibleEvidence } : {
            managementRowDigest: finalManagement.managementRow.digest,
            ...finalManagement
          }),
          finalPublicationVerified: false,
          // PB-12: the management row's own privacy label is the only proof of 仅自己可见.
          ...((state.visibility ?? "PUBLIC") !== "PUBLIC" ? { privacyReadback: { row_privacy_text: row.privacyText ?? null,
            verified: PRIVATE_ROW_MARKER.test(row.privacyText ?? "") },
            ...(PRIVATE_ROW_MARKER.test(row.privacyText ?? "") ? { publicationModeEvidence: publicationModeEvidence({ platform: "kuaishou", plan: input.plan,
              phase: "MANAGEMENT", intentId: state.intentId ?? input.intentId, packageDigest: state.packageDigest, sourceVideoSha256: state.video.sha256,
              targetId: state.targetId, uploadRef: input.uploadRef, visibility: state.visibility, observedAt: observationNow(clock) }) } : {}) } : {}),
          evidence: {
            management_state: platformState,
            row_digest: finalManagement?.managementRow.digest ?? null,
            thumbnail_present: true
          }
        }, "postSubmitDiagnostic", { value: Object.freeze({ schema_version: "kuaishou-post-submit-row-diagnostic.v1", confirmed: true,
          attempts: Object.freeze(postSubmitAttempts.slice()) }) });
      } catch (error) {
        if (!clickMayHaveBeenSent) {
          await closeOwnedComposePage(state.page).catch(() => {});
          drafts.delete(input.uploadRef);
          const notApplied = new Error(`快手发布点击前重验未形成充分证据: ${String(error?.message || error)}`);
          // Round 8 (B2): a refused SUBMIT_CLICKED claim keeps its own code.
          notApplied.code = isAdapterStepHookFailure(error) ? error.code : "KUAISHOU_SUBMIT_CREATOR_RECHECK_UNVERIFIED";
          notApplied.outcome = "DEFINITIVE_NOT_APPLIED";
          notApplied.clickMayHaveBeenSent = false;
          throw notApplied;
        }
        const uncertain = new Error(String(error?.message || error));
        uncertain.code = typeof error?.code === "string" ? error.code : "KUAISHOU_SUBMIT_RESULT_UNCERTAIN";
        uncertain.outcome = "UNCERTAIN";
        uncertain.clickMayHaveBeenSent = true;
        // Round 6 (B3): keep the per-read diagnostic (live run ed10bf reported it as null).
        if (error?.receiptDiagnostic) uncertain.receiptDiagnostic = error.receiptDiagnostic;
        throw uncertain;
      }
    }
  };
}
