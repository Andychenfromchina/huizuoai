import { assertPublishCopyFields, readStructuredPublishCopy } from '../publish-copy.js';
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import {
  CREATOR_IDENTITY_CHECK_MODES,
  CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM,
  fileDigest,
  isRecord
} from "../contracts.js";
import { AdapterOperationError } from "../executor.js";
import { assertPublicationModeImplemented } from "../publication-mode.js";
import { readCoverDomDiagnosticsFor } from './cover-dom-diagnostics.js';
import { readDouyinBrowserPreviewBytes } from './cdp-session.js';
import { networkErrorTotal, networkErrorsSince, recordPageConsole } from './failure-bundle.js';
import { verifyCurrentTranscodedPreview } from './transcoded-source-proof.js';
import { selectSealedImageWithWitness } from './file-selection-witness.js';
import { createPreflightReader } from './preflight.js';
import { createSelectorRuntime, mergeSelectorEvidence, selectorRuntimeFor } from './selector-map.js';
import { requestedVisibility, selectVisibility, readSelectedVisibility, publicationModeEvidence, PRIVATE_ROW_MARKER } from './visibility.js';
import { ADAPTER_STEP_SCHEMA, emitAdapterStep, isAdapterStepHookFailure } from './adapter-steps.js';
// Round 8 (B2): this driver reports PB-09 steps through input.onStep (see adapter-steps.js).
export const ADAPTER_STEP_HOOK = ADAPTER_STEP_SCHEMA;

const PLATFORM = "douyin";
const ORIGIN = "https://creator.douyin.com";
const HOME_URL = `${ORIGIN}/creator-micro/home`;
const MANAGE_URL = `${ORIGIN}/creator-micro/content/manage?enter_from=publish_page`;
const UPLOAD_URL = `${ORIGIN}/creator-micro/content/upload`;
const UPLOAD_PATH = "/creator-micro/content/upload";
const COMPOSE_PATH = "/creator-micro/content/post/video";
// Round 3 (PB-02): the remaining round 1 lookups come from selectors/douyin.v1.json.
// Node-side CSS is compiled from the map's strategies (the same strings as
// round 1); in-page cover-editor reads use the map's resolver (`__sel`).
const SEL = selectorRuntimeFor(PLATFORM);
const TITLE_LOOKUP = SEL.compiled("compose", "title_input", { indexes: [1] });
const CAPTION_LOOKUP = SEL.compiled("compose", "caption_editor", { indexes: [1] });
const VIDEO_LOOKUP = SEL.compiled("upload", "video_input");
const PUBLISH_LOOKUP = SEL.compiled("compose", "publish_button", { kinds: ["partial_class"] });
// Round 5 (B5): from the map. In-page code gets the CSS exactly as written there.
const COVER_ROLE_CSS = Object.freeze({
  modal: SEL.verbatim("cover_editor", "cover_modal"),
  controls: SEL.verbatim("cover_editor", "role_controls"),
  headers: SEL.verbatim("cover_editor", "role_headers")
});
const AIGC_CONTROLS_LOOKUP = SEL.compiled("compose", "aigc_controls");
const DIALOG_CONFIRM_LOOKUP = SEL.compiled("compose", "dialog_confirm_buttons");
const SEMI_UPLOAD_INPUT_LOOKUP = SEL.compiled("cover_editor", "semi_upload_input");
const TITLE_SELECTOR = TITLE_LOOKUP.css;
const CAPTION_SELECTOR = CAPTION_LOOKUP.css;
const VIDEO_SELECTOR = VIDEO_LOOKUP.css;
const COVER_INPUT_MARKER = "data-baishang-douyin-cover-input";
const PUBLISH_CONTROL_SELECTOR = PUBLISH_LOOKUP.css;
const PUBLISH_CONTROL_TEXT = PUBLISH_LOOKUP.filterText;
const HEX64 = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const LOGIN_MARKERS = /验证码登录|手机号登录|请登录|扫码登录/;
const MANAGEMENT_MARKERS = /作品管理|内容管理|发布视频|全部作品/;
const OPERATOR_BLOCK_MARKERS = /暂无发布权限|无发布权限|没有发布权限|不是该账号运营者|权限不足/;
const VISIBLE_DOUYIN_ID = /抖音号\s*[:：]?\s*[A-Za-z0-9._-]{3,128}/;
// Quality suggestions are not a failed upload or a missing cover. Keep the
// actual missing-cover condition blocking; role/application proof is checked
// separately before preparation and before the final click.
const COVER_PROBLEM = /横\/竖双封面缺失|横封面缺失|竖封面缺失/;
const COVER_ADVISORY = /横封面存在\d*个问题|竖封面存在\d*个问题|封面不佳|主要人[\/或]物展示不全/;
const COVER_PASS = /封面效果检测通过|封面检测通过/;
const coverQualityAcceptable = text => !COVER_PROBLEM.test(text) && (COVER_PASS.test(text) || COVER_ADVISORY.test(text));
const AI_COPY_MARKER = /AIGC|AI\s*生成|人工智能生成|数字人形象/i;
const ACCOUNT_SENTINEL = /^(?:UNKNOWN|UNVERIFIED|PENDING|TBD|待核验|未核验)$/i;
const SAFE_OPERATION_CODE = /^[A-Z][A-Z0-9_]{2,127}$/;
const SAFE_TARGET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_ROW_IDENTITY = /^(?:href|key|composite):[^\u0000-\u001f\u007f]{1,590}$/u;
const IDENTITY_CHECK_MODE_VALUES = new Set(Object.values(CREATOR_IDENTITY_CHECK_MODES));
const FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA = "baishang-final-management-row-evidence.v1";
const DOUYIN_RESUME_STATE_SCHEMA = "douyin-compose-resume-state.v1";
const COMPOSE_PAGE_BINDING_SCHEMA = "baishang-compose-page-resume-binding.v1";
const COMPOSE_PAGE_BINDING_KEYS = Object.freeze(["schema_version", "owner", "state"]);
const COMPOSE_PAGE_OWNER_KEYS = Object.freeze([
  "intent_id", "package_id", "source_video_sha256", "platform",
  "target_id", "origin", "path", "upload_idempotency_key"
]);
const COMPOSE_PAGE_STATE_KEYS = Object.freeze([
  "revision", "state", "video_file_binding_sha256", "resume_state_sha256", "submit_attempt_count"
]);
const DOUYIN_RESUME_STATE_KEYS = Object.freeze([
  "schema_version",
  "platform",
  "package_id",
  "intent_id",
  "upload_idempotency_key",
  "target_id",
  "origin",
  "path",
  "upload_ref",
  "package_digest",
  "account",
  "account_claim_key",
  "identity_check_mode",
  "direct_human_execution",
  "host_internal_recovery_attempt",
  "recovery_binding_sha256",
  "aigc_disclosure",
  "aigc_disclosure_required",
  "video_sha256",
  "copy_sha256",
  "portrait_cover_sha256",
  "landscape_cover_sha256",
  "copy_fields_sha256",
  "work_match_sha256",
  "video_file_binding_sha256",
  "portrait_cover_file_binding_sha256",
  "landscape_cover_file_binding_sha256",
  "initial_cover_preview_status",
  "initial_portrait_cover_preview_sha256",
  "initial_landscape_cover_preview_sha256",
  "applied_cover_preview_sha256",
  "portrait_cover_preview_sha256",
  "landscape_cover_preview_sha256",
  "baseline_matching_row_identity_sha256s",
  "bound_self_draft_identity_sha256"
]);

function notApplied(code, message) {
  return new AdapterOperationError(message, { outcome: "DEFINITIVE_NOT_APPLIED", code });
}

// Round 2 review: resume/continuation paths do not carry or re-select the
// visibility, so a restricted mode (仅自己可见) is refused there rather than
// risking a public post. Re-prepare from upload instead.
function refuseRestrictedResume(input) {
  if (requestedVisibility(PLATFORM, input?.plan) !== "PUBLIC") {
    throw notApplied("DOUYIN_RESTRICTED_MODE_RESUME_UNSUPPORTED", "仅自己可见的作品不支持原页恢复或续接；请重新准备");
  }
}

function uncertain(code, message, receiptDiagnostic = null) {
  const error = new AdapterOperationError(message, { outcome: "UNCERTAIN", code });
  if (receiptDiagnostic !== null) {
    Object.defineProperty(error, "receiptDiagnostic", {
      value: Object.freeze({ ...receiptDiagnostic }),
      enumerable: false,
      configurable: false,
      writable: false
    });
  }
  return error;
}

function preserveDefinitiveNotApplied(error, fallbackCode) {
  const code = typeof error?.code === "string" && SAFE_OPERATION_CODE.test(error.code)
    ? error.code
    : fallbackCode;
  return notApplied(code, String(error?.message || error));
}

function normalize(value, max = 5_000) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function canonicalApprovedCopy(value) {
  // The editor separates a terminal hashtag block from the preceding Chinese
  // full stop. Canonicalize only that separator; keep body/topic words exact.
  return String(value ?? "").normalize("NFC").replace(/\s+/gu, " ").trim()
    .replace(/^([^#]*。) ?(?=#[^#\s]+(?: #[^#\s]+)*$)/u, "$1 ");
}

function canonicalObservedCopy(value) {
  return canonicalApprovedCopy(String(value ?? "").replace(/\u200b/g, ""));
}

function textSha256(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}

function firstDifferenceIndex(expected, observed) {
  const left = Array.from(expected);
  const right = Array.from(observed);
  const limit = Math.min(left.length, right.length);
  for (let index = 0; index < limit; index += 1) {
    if (left[index] !== right[index]) return index;
  }
  return left.length === right.length ? -1 : limit;
}

function copyReadbackDiagnostic(field, expected, observed, readback, rewriteCount) {
  const expectedCanonical = canonicalApprovedCopy(expected);
  const observedAvailable = readback?.accepted === true;
  const observedCanonical = observedAvailable ? canonicalObservedCopy(observed) : null;
  return {
    schema_version: "douyin-upload-diagnostic.v1",
    stage: "COPY_BINDING",
    kind: "COPY_READBACK",
    field,
    normalization_version: "douyin-copy-nfc-whitespace-zwsp-topic-boundary.v2",
    expected_sha256: textSha256(expectedCanonical),
    observed_sha256: observedAvailable ? textSha256(observedCanonical) : null,
    expected_codepoint_length: Array.from(expectedCanonical).length,
    observed_codepoint_length: observedAvailable ? Array.from(observedCanonical).length : null,
    first_difference_index: observedAvailable ? firstDifferenceIndex(expectedCanonical, observedCanonical) : null,
    editor_candidate_count: Number.isInteger(readback?.candidateCount) ? readback.candidateCount : -1,
    visible_editor_candidate_count: Number.isInteger(readback?.visibleCandidateCount) ? readback.visibleCandidateCount : -1,
    stable_read_count: Number.isInteger(readback?.stableReadCount) ? readback.stableReadCount : 0,
    rewrite_count: rewriteCount,
    observation_status: readback?.accepted === true ? "READ" : "READ_UNCERTAIN"
  };
}

function bindingDigest(role, binding) {
  const identity = {
    schemaVersion: "douyin-sealed-file-binding-identity.v1",
    role,
    selectedInputCount: binding.selectedInputCount,
    selectedFileCount: binding.selectedFileCount,
    activeModalCount: role === "video" ? null : binding.activeModalCount,
    activeRole: role === "video" ? null : binding.activeRole,
    activeRoleProofCount: role === "video" ? null : binding.activeRoleProofCount,
    name: binding.name,
    size: binding.size,
    sha256: binding.sha256
  };
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

function fileBindingDiagnostic(binding, sealed) {
  const expectedName = basename(sealed.path);
  return {
    schema_version: "douyin-upload-diagnostic.v1",
    stage: "VIDEO_FILE_INPUT",
    kind: "FILE_BINDING",
    proof_scope: typeof binding?.proofScope === "string" ? binding.proofScope : "UNAVAILABLE",
    observation_status: binding?.observationStatus === "READ" ? "READ" : "READ_UNCERTAIN",
    candidate_input_count: Number.isInteger(binding?.candidateInputCount) ? binding.candidateInputCount : -1,
    selected_input_count: Number.isInteger(binding?.selectedInputCount) ? binding.selectedInputCount : -1,
    selected_file_count: Number.isInteger(binding?.selectedFileCount) ? binding.selectedFileCount : -1,
    expected_size: sealed.byteSize,
    observed_size: Number.isInteger(binding?.size) && binding.size >= 0 ? binding.size : -1,
    expected_sha256: sealed.sha256,
    observed_sha256: HEX64.test(binding?.sha256 ?? "") ? binding.sha256 : null,
    name_match: binding?.name === expectedName,
    size_match: binding?.size === sealed.byteSize,
    sha256_match: binding?.sha256 === sealed.sha256
  };
}

function uploadSurfacePreflightFailure(inspection, pageOwnedByHost) {
  const surface = inspection?.surface;
  const knownSurface = surface?.complete === true;
  const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 64 ? value : -1;
  const outcomes = ["CLEAN_EMPTY_STABLE", "REMOTE_EFFECT_PRESENT", "BLOCKED", "TIMEOUT", "READ_FAILED"];
  const outcome = outcomes.includes(inspection?.outcome) ? inspection.outcome : "UNKNOWN";
  let reason = outcome === "READ_FAILED" ? "SURFACE_READ_FAILED" : "SURFACE_NOT_READY";
  if (surface?.login_blocked === true) reason = "LOGIN_REQUIRED";
  else if (surface?.old_draft_prompt === true) reason = "OLD_DRAFT_PROMPT";
  else if (count(surface?.video_files_selected) > 0) reason = "PREEXISTING_SELECTED_FILES";
  else if (surface?.upload_activity_ambiguous === true) reason = "UPLOAD_ACTIVITY_AMBIGUOUS";
  else if (surface?.progress_state_present === true || surface?.active_upload_state_present === true) reason = "UPLOAD_ACTIVITY_PRESENT";
  else if (surface?.compose_content_present === true || surface?.cover_state_present === true ||
      surface?.submit_state_present === true || surface?.work_marker_visible === true) reason = "COMPOSE_CONTENT_PRESENT";
  else if (surface?.upload_failure_visible === true || count(surface?.upload_failure_region_count) > 0) reason = "UPLOAD_FAILURE_PRESENT";
  else if (surface?.loading_or_error_visible === true) reason = "SURFACE_BLOCKED";
  else if (count(surface?.video_file_inputs) >= 0 && surface.video_file_inputs !== 1) reason = "VIDEO_INPUT_COUNT_NOT_UNIQUE";
  const diagnostic = Object.freeze({
    schema_version: "douyin-upload-surface-preflight-diagnostic.v1",
    stage: "UPLOAD_SURFACE_PREFLIGHT",
    outcome,
    reason,
    candidate_input_count: count(surface?.video_file_inputs),
    selected_file_count: count(surface?.video_files_selected),
    upload_failure_region_count: count(surface?.upload_failure_region_count),
    surface_complete: knownSurface,
    ...Object.fromEntries(["login_blocked", "old_draft_prompt", "loading_or_error_visible", "compose_content_present",
      "cover_state_present", "submit_state_present", "progress_state_present", "active_upload_state_present", "empty_uploader_marker",
      "upload_activity_ambiguous", "upload_failure_visible", "work_marker_visible"]
      .map(key => [key, knownSurface ? surface[key] === true : null])),
    page_owned_by_host: pageOwnedByHost === true,
    // These fields describe this attempted operation, not a pre-existing
    // selection that may already be visible on the platform's restored page.
    file_selection_attempted: false,
    upload_started: false,
    submit_attempted: false,
    screenshot_evidence: null
  });
  const error = notApplied("DOUYIN_UPLOAD_SURFACE_NOT_CLEAN", `抖音上传入口预检未通过：${reason}`);
  Object.defineProperties(error, {
    receiptDiagnostic: {value: diagnostic},
    file_selection_attempted: {value: false},
    upload_started: {value: false},
    submit_attempted: {value: false}
  });
  return error;
}

function assertSafeText(value, label, max = 5_000) {
  if (typeof value !== "string" || !value.trim() || value.length > max || CONTROL.test(value)) {
    throw notApplied("DOUYIN_INVALID_INPUT", `${label}无效`);
  }
  return value.trim();
}

function assertFixedInput(input, { phase, needsPlan = false }) {
  if (!isRecord(input) || input.platform !== PLATFORM || input.origin !== ORIGIN) {
    throw notApplied("DOUYIN_ORIGIN_MISMATCH", `${phase}只允许固定的抖音创作服务平台 origin`);
  }
  if (needsPlan && !isRecord(input.plan)) throw notApplied("DOUYIN_PLAN_MISSING", `${phase}缺少已批准的抖音计划`);
}

function parseAccount(value) {
  const text = assertSafeText(value, "douyin.account", 200);
  if (ACCOUNT_SENTINEL.test(text) || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(text)) {
    throw notApplied("DOUYIN_ACCOUNT_CONTRACT", "抖音账号必须只绑定稳定抖音号ID");
  }
  return { account: text, id: text };
}

function identityCheckMode(input) {
  const mode = input?.identityCheckMode ?? CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
  if (!IDENTITY_CHECK_MODE_VALUES.has(mode)) {
    throw notApplied("DOUYIN_IDENTITY_CHECK_MODE_INVALID", "抖音账号核检模式无效");
  }
  return mode;
}

function writeAccountPolicy(input, expected, phase) {
  const mode = identityCheckMode(input);
  const explicitlyBound = Object.prototype.hasOwnProperty.call(input, "identityCheckMode");
  if (!explicitlyBound || mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED) {
    return {
      mode: CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED,
      managementOnly: false,
      accountClaimKey: expected.account
    };
  }
  const accountClaimKey = assertSafeText(input.accountClaimKey, `${phase}.accountClaimKey`, 200);
  if (mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT &&
      accountClaimKey !== CURRENT_AUTHENTICATED_SESSION_ACCOUNT_CLAIM) {
    throw notApplied(
      "DOUYIN_ACCOUNT_CLAIM_POLICY_MISMATCH",
      `${phase}默认跳过账号核检时只能绑定当前已认证会话`
    );
  }
  if (mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE && accountClaimKey !== expected.account) {
    throw notApplied(
      "DOUYIN_ACCOUNT_CLAIM_POLICY_MISMATCH",
      `${phase}显式单次账号核检必须绑定已核对的稳定抖音号ID`
    );
  }
  return { mode, managementOnly: true, accountClaimKey };
}

function managementReadMode(policy) {
  return policy.managementOnly
    ? CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT
    : CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
}

function creatorAccessVerified(result, policy) {
  return result?.sessionVerified === true && result?.operatorVerified === true &&
    (policy.managementOnly || result?.accountVerified === true);
}

function assertReadCandidate(input) {
  if (!isRecord(input.candidate) || !HEX64.test(input.candidate.assetSha256 ?? "") || !isRecord(input.candidate.workMatch)) {
    throw notApplied("DOUYIN_READ_BINDING_INVALID", "抖音只读核验必须绑定 asset SHA 与 work_match");
  }
  if (!["title_contains", "description_contains"].includes(input.candidate.workMatch.mode)) {
    throw notApplied("DOUYIN_WORK_MATCH_INVALID", "抖音 work_match 无效");
  }
  assertSafeText(input.candidate.workMatch.text, "douyin.candidate.workMatch.text", 300);
  return input.candidate.workMatch;
}

function managementSearchQuery(input, workMatch) {
  const value = input?.candidate?.searchQuery ?? workMatch?.text;
  assertSafeText(value, "douyin.candidate.searchQuery", 80);
  if (Array.from(normalize(value, 80)).length < 2) {
    throw notApplied("DOUYIN_READ_BINDING_INVALID", "抖音只读搜索词至少需要两个字符");
  }
  return normalize(value, 80);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsStableId(text, id) {
  return new RegExp(`(^|[^A-Za-z0-9._-])${escapeRegExp(id)}([^A-Za-z0-9._-]|$)`).test(text);
}

// This conservative field contract needs a native label/value association.
// Plain body text (even an exact label line) cannot establish account identity.
function readAccountManagementIdentityField({ homeUrl, loginPattern, expectedId }) {
  const checks = { body_present:Boolean(document.body) };
  let labelStructure, bodyLabelCount;
  const fail = reason => ({ id: '', diagnostic: { reason, checks, document_ready_state:document.readyState,
    ...(bodyLabelCount === undefined ? {} : {body_label_count:bodyLabelCount}), ...(labelStructure ? {label_structure:labelStructure} : {}) } });
  checks.home_url_matches = location.href === homeUrl;
  if (!checks.home_url_matches) return fail('HOME_URL_MISMATCH');
  const text = document.body?.innerText;
  checks.body_text_available = typeof text === 'string';
  if (!checks.body_text_available) return fail('BODY_TEXT_UNAVAILABLE');
  checks.body_within_limit = text.length <= 20_000;
  if (!checks.body_within_limit) return fail('BODY_LIMIT_EXCEEDED');
  checks.body_text_empty = text.trim().length === 0;
  checks.login_marker = new RegExp(loginPattern).test(text);
  if (checks.login_marker) return fail('LOGIN_MARKER_PRESENT');
  const bodyLabels = (text.match(/抖音号/g) ?? []).length;
  bodyLabelCount = bodyLabels > 1 ? '2+' : String(bodyLabels);
  checks.body_label_unique = bodyLabels === 1;
  const visible = (node) => {
    if (![...node.getClientRects()].some(rect => rect.width > 0 && rect.height > 0)) return false;
    for (let element = node; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' ||
          style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const labels = [...document.querySelectorAll('dl > dt')].filter((node) =>
    visible(node) && /^抖音号\s*[:：]?$/.test(node.innerText.trim()));
  if (checks.body_label_unique) checks.visible_label_unique = labels.length === 1;
  if (!checks.body_label_unique || !checks.visible_label_unique) {
    // Same DOM observation only: distinguish missing native association from hidden labels.
    // Counts/tags are diagnostic facts, never a replacement account-identity proof.
    const nodes = document.body.querySelectorAll('*'), scanned = [...nodes].slice(0, 2000);
    const candidates = scanned.filter(node => [...node.childNodes].some(child =>
      child.nodeType === 3 && (child.nodeValue ?? '').includes('抖音号')));
    const directText = node => [...node.childNodes].filter(child => child.nodeType === 3).map(child => child.nodeValue ?? '').join('').trim();
    const inlineField = /^抖音号\s*[:：]\s*([A-Za-z0-9][A-Za-z0-9._-]{2,127})$/;
    const inline = candidates.filter(node => node.tagName === 'DIV' && visible(node) &&
      inlineField.test(directText(node)) && node.innerText.trim() === directText(node));
    // Only a complete label and stable ID in the same visible native cell.
    // Adjacent DIVs, prose, hidden descendants and body text cannot supply it.
    if (nodes.length <= 2000 && labels.length === 0 && inline.length === 1) {
      const id = inlineField.exec(directText(inline[0]))[1];
      Object.assign(checks, {visible_label_unique:true, value_visible:true, value_association_valid:true,
        id_format_valid:true, id_matches:id === expectedId});
      return {id, diagnostic:{reason:checks.id_matches ? 'IDENTITY_FIELD_READ' : 'ID_MISMATCH', checks}};
    }
    const tag = node => node ? (['DL','DT','DD','DIV','SPAN','LABEL','P','LI','UL','SECTION','BODY','TD','TH','A','STRONG','B'].includes(node.tagName) ? node.tagName : 'OTHER') : null;
    labelStructure = {
      scan_complete:nodes.length <= 2000, scanned_nodes:scanned.length,
      strict_dt_nodes:Math.min(2000, document.querySelectorAll('dl > dt').length),
      strict_visible_labels:Math.min(2000, labels.length), label_nodes:candidates.length,
      candidates:candidates.slice(0, 8).map(node => ({
        tag:tag(node), parent_tag:tag(node.parentElement), ancestor_tag:tag(node.parentElement?.parentElement),
        exact_label:typeof node.innerText === 'string' && /^抖音号\s*[:：]?$/.test(node.innerText.trim()),
        matches_dt_selector:node.matches('dl > dt'), visible:visible(node),
        next_tag:tag(node.nextElementSibling), next_is_dd:node.nextElementSibling?.tagName === 'DD',
        next_visible:node.nextElementSibling ? visible(node.nextElementSibling) : null,
        direct_inline_format:inlineField.test(directText(node)),
        whole_cell_inline_format:typeof node.innerText === 'string' && inlineField.test(node.innerText.trim()),
        direct_matches_cell:typeof node.innerText === 'string' && node.innerText.trim() === directText(node),
        direct_id_matches:inlineField.exec(directText(node))?.[1] === expectedId
      }))
    };
    return fail(checks.body_label_unique ? 'VISIBLE_LABEL_NOT_UNIQUE' : 'BODY_LABEL_NOT_UNIQUE');
  }
  const value = labels[0].nextElementSibling;
  checks.value_is_dd = Boolean(value && value.tagName === 'DD');
  if (!checks.value_is_dd) return fail('VALUE_NOT_DD');
  checks.value_visible = visible(value);
  if (!checks.value_visible) return fail('VALUE_NOT_VISIBLE');
  checks.value_association_valid = !value.nextElementSibling || value.nextElementSibling.tagName === 'DT';
  if (!checks.value_association_valid) return fail('VALUE_ASSOCIATION_INVALID');
  const id = value.innerText.trim();
  checks.id_format_valid = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(id);
  if (!checks.id_format_valid) return fail('ID_FORMAT_INVALID');
  checks.id_matches = id === expectedId;
  return { id, diagnostic: { reason: checks.id_matches ? 'IDENTITY_FIELD_READ' : 'ID_MISMATCH', checks } };
}

function clockNow(clock) {
  if (typeof clock === "function") return Number(clock());
  if (clock && typeof clock.now === "function") return Number(clock.now());
  return Date.now();
}

function shanghaiDateParts(ms) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(ms));
  const find = (type) => parts.find((entry) => entry.type === type)?.value ?? "";
  return { year: find("year"), month: find("month"), day: find("day") };
}

function isTodayLabel(value, nowMs) {
  const text = normalize(value, 200);
  if (!text) return null;
  if (text.includes("今天")) return true;
  const { year, month, day } = shanghaiDateParts(nowMs);
  const m = String(Number(month));
  const d = String(Number(day));
  const tokens = [`${year}-${month}-${day}`, `${year}/${month}/${day}`, `${month}-${day}`, `${month}/${day}`, `${m}月${d}日`];
  if (tokens.some((token) => text.includes(token))) return true;
  if (/\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}月\d{1,2}日/.test(text)) return false;
  return null;
}

function validClockParts(hour, minute, second = "0") {
  const values = [hour, minute, second].map(Number);
  return values.every(Number.isInteger) && values[0] >= 0 && values[0] <= 23 &&
    values[1] >= 0 && values[1] <= 59 && values[2] >= 0 && values[2] <= 59;
}

function validCalendarParts(year, month, day) {
  const numericYear = year === null ? 2000 : Number(year);
  const numericMonth = Number(month);
  const numericDay = Number(day);
  if (!Number.isInteger(numericYear) || numericYear < 2000 || numericYear > 2999 ||
      !Number.isInteger(numericMonth) || !Number.isInteger(numericDay)) return false;
  const candidate = new Date(Date.UTC(numericYear, numericMonth - 1, numericDay));
  return candidate.getUTCFullYear() === numericYear && candidate.getUTCMonth() === numericMonth - 1 &&
    candidate.getUTCDate() === numericDay;
}

function validPublishedAtText(value) {
  if (typeof value !== "string" || !value || value.length > 120 || CONTROL.test(value) ||
      value.trim() !== value) return false;
  if (value === "刚刚" || /^\d{1,3}(?:秒|分钟|小时|天)前$/u.test(value)) return true;

  let match = /^(?:今天|昨日|昨天)(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) return match[1] === undefined || validClockParts(match[1], match[2], match[3]);

  match = /^(\d{4})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  if (match) {
    return validCalendarParts(match[1], match[2], match[3]) &&
      (match[4] === undefined || validClockParts(match[4], match[5], match[6]));
  }

  match = /^(\d{1,2})(?:[-/]|月)(\d{1,2})日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/u.exec(value);
  return Boolean(match) && validCalendarParts(null, match[1], match[2]) &&
    (match[3] === undefined || validClockParts(match[3], match[4], match[5]));
}

function cleanRow(row, index) {
  const value = isRecord(row) ? row : {};
  const publishedAtText = validPublishedAtText(value.publishedAtText)
    ? normalize(value.publishedAtText, 200)
    : "";
  return {
    rowKey: normalize(value.rowKey || `row-${index + 1}`, 160),
    title: normalize(value.title, 300),
    description: normalize(value.description, 1_200),
    statusText: normalize(value.statusText, 200),
    publishedAtText,
    thumbnailPresent: value.thumbnailPresent === true,
    thumbnailToken: normalize(value.thumbnailToken, 500),
    hrefPath: normalize(value.hrefPath, 300),
    // PB-12: the row's own privacy label (仅自己可见/私密/好友可见), only when shown.
    ...(typeof value.privacyText === "string" && value.privacyText ? { privacyText: normalize(value.privacyText, 40) } : {}),
    // How many status nodes the row has (v2 list); 0 = no status label at all.
    ...(Number.isSafeInteger(value.statusNodeCount) ? { statusNodeCount: value.statusNodeCount } : {})
  };
}

function matchesWork(row, workMatch) {
  const needle = normalize(workMatch?.text, 300);
  if (!needle) return false;
  if (workMatch?.mode === "title_contains") return row.title.includes(needle);
  if (workMatch?.mode === "description_contains") return row.description.includes(needle);
  return false;
}

function sameDayOrStrongerMatch(row, workMatch, nowMs) {
  if (!matchesWork(row, workMatch)) return false;
  const today = isTodayLabel(row.publishedAtText, nowMs);
  // A row without a visible date is treated as a stronger all-time duplicate
  // match.  This is intentionally fail closed: it may block a manual review,
  // but it can never turn missing date evidence into permission to repost.
  return today !== false;
}

function stableRowIdentity(row) {
  const hrefPath = normalize(row?.hrefPath, 300);
  if (hrefPath) return `href:${hrefPath}`;
  const rowKey = normalize(row?.rowKey, 160);
  // The shared DOM reader uses row-N only when the platform exposes no stable
  // row identifier. An ordinal can shift as soon as a new work is inserted,
  // so it must never prove that a row appeared after submit.
  if (rowKey && !/^row-\d+$/.test(rowKey)) return `key:${rowKey}`;
  const title = normalize(row?.title, 300);
  const description = normalize(row?.description, 1_200);
  const publishedAtText = normalize(row?.publishedAtText, 200);
  const thumbnailToken = normalize(row?.thumbnailToken, 500);
  if ((!title && !description) || !publishedAtText || !thumbnailToken) return null;
  const digest = createHash("sha256").update(JSON.stringify([
    title,
    description,
    publishedAtText,
    thumbnailToken,
  ])).digest("hex");
  return `composite:${digest}`;
}

export { classifyManagementStatus as classifyDouyinManagementStatus };
// Round 2 (live 13 Oct 2026, fixture management/list-private-post): a
// 仅自己可见 work shows its own 私密 label on the cover and no status node at
// all. Used ONLY for the submit of a 仅自己可见 plan (never for status reads,
// recovery or public plans): with that exact label and zero status nodes the
// work is listed for its owner. Final public publication is never claimed.
export function douyinPrivateRowListed(row) {
  return !normalize(row?.statusText, 200) && row?.statusNodeCount === 0 &&
    /^(?:仅自己可见|私密)$/.test(normalize(row?.privacyText, 20));
}
function classifyManagementStatus(row) {
  const status = normalize(row?.statusText, 200);
  const title = normalize(row?.title, 300);
  const description = normalize(row?.description, 1_200);
  // Status is a dedicated management-row field. If the same token also lives
  // in copy, a broad card-text extractor may have confused content with state;
  // fail closed instead of upgrading that row to published/rejected/review.
  if (!status || title.includes(status) || description.includes(status)) return "SUBMITTED_UNCONFIRMED";
  if (/^(?:审核未通过|发布失败|已下架|违规)$/.test(status)) return "REJECTED";
  if (/^(?:已发布|已发表|发布成功)$/.test(status)) return "PUBLISHED";
  if (/^(?:审核中|处理中|待审核|原创审核中)$/.test(status)) return "UNDER_REVIEW";
  if (status === "流量减少") return "UNKNOWN";
  if (/^(?:草稿|未发布)$/.test(status)) return "NOT_SUBMITTED";
  return "SUBMITTED_UNCONFIRMED";
}

function finalManagementEnvelope(row, managementStatus) {
  const managementRowIdentity = stableRowIdentity(row);
  const publishedAtText = normalize(row?.publishedAtText, 200);
  if (!managementRowIdentity || !SAFE_ROW_IDENTITY.test(managementRowIdentity) ||
      !["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(managementStatus) ||
      row?.thumbnailPresent !== true || !validPublishedAtText(publishedAtText)) {
    throw new Error("douyin final management row lacks stable identity, status, thumbnail, or legal publish time");
  }
  const digest = createHash("sha256").update(JSON.stringify([
    FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA,
    PLATFORM,
    managementRowIdentity,
    managementStatus,
    true,
    publishedAtText
  ]), "utf8").digest("hex");
  const managementRow = {
    ...row,
    publishedAtText,
    thumbnailPresent: true,
    digest
  };
  const managementEvidence = {
    schema_version: FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA,
    platform: PLATFORM,
    row_identity: managementRowIdentity,
    row_digest: digest,
    management_status: managementStatus,
    thumbnail_present: true,
    published_at_text: publishedAtText
  };
  return { managementRowIdentity, managementRow, managementEvidence };
}

// This is a visible result, not a substitute platform ID. Keep legacy ID-bound
// envelopes separate so a DOM ordinal never becomes a fabricated work identity.
function visibleManagementEvidence(row, workMatch, nowMs, source, submissionCorrelation = null, privateListed = false) {
  // privateListed: only the 仅自己可见 submit path passes it (douyinPrivateRowListed).
  const managementStatus = privateListed && douyinPrivateRowListed(row) ? "PUBLISHED" : classifyManagementStatus(row);
  const processing = !privateListed && source === 'POST_SUBMIT' && managementStatus === 'UNDER_REVIEW' &&
    !normalize(row?.publishedAtText, 120) && submissionCorrelation?.click_confirmed === true &&
    submissionCorrelation.baseline_inspection_complete === true && submissionCorrelation.post_submit_inspection_complete === true;
  if (!matchesWork(row, workMatch) || row?.thumbnailPresent !== true ||
      (!processing && !validPublishedAtText(row?.publishedAtText)) ||
      !["PUBLISHED", "UNDER_REVIEW", "REJECTED", "UNKNOWN"].includes(managementStatus)) return null;
  const rowText = [row.title, row.description, row.statusText, row.publishedAtText].filter(Boolean).join(" ");
  return {
    schema_version: "baishang-visible-management-evidence.v1",
    platform: PLATFORM,
    proof_scope: processing ? "SUBMITTED_PROCESSING_ROW" : "VISIBLE_MANAGEMENT_ROW",
    row_identity: null,
    management_status: managementStatus,
    work_match_text: normalize(workMatch.text, 300),
    row_text: rowText,
    row_text_sha256: textSha256(rowText),
    thumbnail_present: true,
    published_at_text: processing ? null : row.publishedAtText,
    published_at_candidate_count: processing ? 0 : 1,
    observed_at: new Date(nowMs).toISOString(),
    page_url: `${ORIGIN}/creator-micro/content/manage`,
    match_count: 1,
    source,
    submission_correlation: submissionCorrelation
  };
}

function visibleRowTimestamp(row, nowMs) {
  const text = normalize(row?.publishedAtText, 120);
  if (!validPublishedAtText(text)) return null;
  const today = shanghaiDateParts(nowMs);
  const match = /^(?:(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?|今天)\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (!match) return null;
  const year = match[1] ?? today.year;
  const month = (match[2] ?? today.month).padStart(2, "0");
  const day = (match[3] ?? today.day).padStart(2, "0");
  return Date.parse(`${year}-${month}-${day}T${match[4].padStart(2, "0")}:${match[5]}:${match[6] ?? "00"}+08:00`);
}

function readManagementBinding(input) {
  const binding = input?.candidate?.managementBinding;
  if (binding === undefined) return null;
  if (!isRecord(binding) || Object.keys(binding).length !== 2 ||
      !Object.hasOwn(binding, "rowIdentity") || !Object.hasOwn(binding, "submittedAt") ||
      typeof binding.rowIdentity !== "string" || binding.rowIdentity.length > 600 || CONTROL.test(binding.rowIdentity) ||
      !/^(?:href|key|composite):/.test(binding.rowIdentity) ||
      typeof binding.submittedAt !== "string" || binding.submittedAt.length > 80 ||
      !Number.isFinite(Date.parse(binding.submittedAt))) {
    throw notApplied("DOUYIN_MANAGEMENT_BINDING_INVALID", "抖音只读核验的提交行绑定无效");
  }
  return { rowIdentity: binding.rowIdentity, submittedAt: binding.submittedAt };
}

function readRecoveryBinding(input) {
  const binding = input?.recoveryBinding;
  if (binding === undefined) return null;
  if (!isRecord(binding) || Object.keys(binding).length !== 2 ||
      !HEX64.test(binding.packageDigest ?? "") ||
      typeof binding.failedUploadIdempotencyKey !== "string" ||
      !binding.failedUploadIdempotencyKey || binding.failedUploadIdempotencyKey.length > 500 ||
      CONTROL.test(binding.failedUploadIdempotencyKey)) {
    throw notApplied("DOUYIN_RECOVERY_BINDING_INVALID", "抖音内部恢复绑定无效");
  }
  return {
    packageDigest: binding.packageDigest,
    failedUploadIdempotencyKey: binding.failedUploadIdempotencyKey,
  };
}

function assertPlan(plan, { directHumanExecution = false } = {}) {
  const account = parseAccount(plan.account);
  if (plan.publish_intent !== "NEW" || plan.replace_target !== "" || plan.schedule !== "IMMEDIATE") {
    throw notApplied("DOUYIN_UNSUPPORTED_PUBLISH_PLAN", "抖音驱动只接受已批准的 IMMEDIATE NEW 计划");
  }
  const directRealFootage = directHumanExecution &&
    plan.aigc_disclosure === "NOT_APPLICABLE_REAL_FOOTAGE";
  if (plan.aigc_disclosure !== "PLATFORM_UI_REQUIRED" && !directRealFootage) {
    throw notApplied("DOUYIN_AIGC_DISCLOSURE_REQUIRED", "抖音计划必须显式绑定平台AIGC披露");
  }
  if (!isRecord(plan.work_match) || !["title_contains", "description_contains"].includes(plan.work_match.mode)) {
    throw notApplied("DOUYIN_WORK_MATCH_INVALID", "抖音 work_match 无效");
  }
  assertSafeText(plan.work_match.text, "douyin.work_match.text", 300);
  if (plan.work_search_query !== undefined) {
    assertSafeText(plan.work_search_query, "douyin.work_search_query", 80);
    if (Array.from(normalize(plan.work_search_query, 80)).length < 2) {
      throw notApplied("DOUYIN_WORK_MATCH_INVALID", "抖音作品搜索词至少需要两个字符");
    }
  }
  if (!isRecord(plan.copy) || !isRecord(plan.covers)) throw notApplied("DOUYIN_PLAN_ASSETS_INVALID", "抖音计划缺少文案或双封面绑定");
  return account;
}

async function verifySealedAsset(asset, label) {
  if (!isRecord(asset) || typeof asset.path !== "string" || !isAbsolute(asset.path) || !HEX64.test(asset.sha256 ?? "")) {
    throw notApplied("DOUYIN_SEALED_ASSET_INVALID", `${label}必须是 Host 密封的绝对路径与 SHA-256`);
  }
  const direct = await lstat(asset.path).catch(() => null);
  if (!direct || !direct.isFile() || direct.isSymbolicLink()) {
    throw notApplied("DOUYIN_SEALED_ASSET_INVALID", `${label}不是非链接常规文件`);
  }
  const actual = await realpath(asset.path);
  // The final path component may not be a symlink; parent components can still
  // be canonical OS aliases (for example macOS /var -> /private/var).
  if (await fileDigest(actual) !== asset.sha256) {
    throw notApplied("DOUYIN_SEALED_ASSET_DRIFT", `${label}密封后发生漂移`);
  }
  return { path: actual, sha256: asset.sha256, byteSize: direct.size };
}

async function loadSealedAssets(input) {
  const sealed = input.sealedAssets;
  if (!isRecord(sealed) || !isRecord(sealed.covers)) {
    throw notApplied("DOUYIN_SEALED_ASSETS_MISSING", "upload 只接受 Host 密封后的 video/copy/covers");
  }
  const [video, copy, portrait, landscape] = await Promise.all([
    verifySealedAsset(sealed.video, "sealedAssets.video"),
    verifySealedAsset(sealed.copy, "sealedAssets.copy"),
    verifySealedAsset(sealed.covers.portrait_3_4, "sealedAssets.covers.portrait_3_4"),
    verifySealedAsset(sealed.covers.landscape_4_3, "sealedAssets.covers.landscape_4_3")
  ]);
  if (input.plan.copy.sha256 && input.plan.copy.sha256 !== copy.sha256) {
    throw notApplied("DOUYIN_COPY_BINDING_DRIFT", "Host 密封文案与已批准 plan.copy 不一致");
  }
  if (input.plan.covers.portrait_3_4?.sha256 !== portrait.sha256 || input.plan.covers.landscape_4_3?.sha256 !== landscape.sha256) {
    throw notApplied("DOUYIN_COVER_BINDING_DRIFT", "Host 密封双封面与已批准 plan.covers 不一致");
  }
  const copyText = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(copy.path));
  if (typeof input.plan.copy.inline === "string" && input.plan.copy.inline.trim() !== copyText.trim()) {
    throw notApplied("DOUYIN_COPY_BINDING_DRIFT", "Host 密封文案与已批准 inline 文案不一致");
  }
  return { video, copy, covers: { portrait_3_4: portrait, landscape_4_3: landscape }, copyText };
}

export async function readDouyinBoundVideoPreview({expectedSize,expectedSha256}) {
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const videos=Array.from(document.querySelectorAll('video')).filter(visible);
  const result={count:videos.length,source_kind:'NONE',sha256_matched:false,reason:'NO_UNIQUE_VISIBLE_PREVIEW'};
  if(videos.length!==1)return result;
  const video=videos[0],source=String(video.currentSrc||video.src||'');
  let url;try{url=new URL(source);}catch{return result;}
  result.source_kind=url.protocol==='blob:'?'BLOB':(['https:','http:'].includes(url.protocol)?'REMOTE':'OTHER');
  if(location.origin!=='https://creator.douyin.com'||url.protocol!=='blob:'||url.origin!==location.origin){result.reason='NOT_SAME_ORIGIN_BLOB';return result;}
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

export function readAcceptedVisibleVideoPreview() {
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const nodes=Array.from(document.querySelectorAll('video')).filter(visible);
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video'||nodes.length!==1)return null;
  const v=nodes[0],src=String(v.currentSrc||v.src||'');
  if(!src||v.error||v.readyState<2||v.videoWidth<=0||v.videoHeight<=0||!Number.isFinite(v.duration)||v.duration<=0)return null;
  // Page-preview identity, not media bytes. No fetch/decode/ASR/AV comparison.
  return {source:src,width:v.videoWidth,height:v.videoHeight,duration_ms:Math.round(v.duration*1000)};
}

async function retainedVideoBinding(page,sealed,historicalDigest,{allowPreview=false,allowBrowser=false,allowTranscode=false,humanPreviewAcceptanceDigest=null,expectedAcceptedPreviewDigest=null}={}) {
  if(humanPreviewAcceptanceDigest!==null) {
    if(!HEX64.test(humanPreviewAcceptanceDigest)||!HEX64.test(historicalDigest??''))return {verified:false};
    const visible=await page.evaluate(readAcceptedVisibleVideoPreview);
    const previewDigest=visible?textSha256(JSON.stringify(visible)):null;
    const verified=previewDigest!==null&&(expectedAcceptedPreviewDigest===null||previewDigest===expectedAcceptedPreviewDigest);
    return {verified,digest:verified?historicalDigest:null,scope:'HUMAN_ACCEPTED_VISIBLE_PREVIEW',
      acceptedPreviewProof:{preview_sha256:previewDigest,acceptance_sha256:humanPreviewAcceptanceDigest,byte_identity:false,full_av_verified:false}};
  }
  const file=await sealedFileBindingSnapshot(page,VIDEO_SELECTOR,sealed);
  if(file.verified||(!allowPreview&&!allowBrowser&&!allowTranscode)||file.selectedFileCount!==0||file.selectedInputCount!==0)return file;
  if(allowTranscode) {
    if(!HEX64.test(historicalDigest??''))return {verified:false,digest:null,scope:'TRANSCODE_FULL_TIMELINE_AV'};
    const proof=await verifyCurrentTranscodedPreview(page,sealed);
    const verified=proof.status==='CONTENT_CORRESPONDENCE_VERIFIED'&&proof.source_sha256===sealed.sha256&&proof.byte_identity===false;
    return {verified,digest:verified?historicalDigest:null,scope:'TRANSCODE_FULL_TIMELINE_AV',transcodeProof:proof};
  }
  if(allowBrowser) {
    const browser=await page.evaluate(readDouyinBrowserPreviewBytes,{expectedSize:sealed.byteSize,expectedSha256:sealed.sha256});
    const verified=browser?.transport==='BROWSER_CURRENT_VIDEO'&&browser.status==='SOURCE_BYTES_MATCHED'&&browser.sha256_matched===true&&browser.size_matched===true&&browser.observed_size===sealed.byteSize;
    return {verified,digest:verified?historicalDigest:null,scope:'BROWSER_CURRENT_SOURCE_BYTES'};
  }
  const preview=await page.evaluate(readDouyinBoundVideoPreview,{expectedSize:sealed.byteSize,expectedSha256:sealed.sha256});
  const verified=preview?.count===1&&preview?.source_kind==='BLOB'&&preview?.sha256_matched===true&&preview?.reason==='SOURCE_BYTES_MATCHED';
  // Digest remains the historical atomic FileList proof. The v2 resume schema
  // explicitly requires a NEW exact-byte blob read, never a forged FileList.
  return {verified,digest:verified?historicalDigest:null,scope:'SAME_ORIGIN_BLOB'};
}

// A cleared upload input is missing evidence, not a different selected file.
// Reuse the visible preview and existing source/AV proofs, never the old digest alone.
// Product owner, 13 Oct 2026 (round 2 decision 1): once the sealed file was
// proven in the original page's FileList at upload, accept that proof later
// when Douyin has emptied the input and its preview is a remote transcode that
// cannot be read back. Only when nothing else was selected (FileList empty,
// not replaced) and the same page still shows exactly one video preview.
export const DOUYIN_UPLOAD_TIME_SCOPE = 'UPLOAD_TIME_FILE_LIST';
// The accepted proof is tied to the page's one visible preview (source, size,
// duration) at first acceptance; a later check needs the same preview, so a
// re-upload in the same tab never inherits it. It is not a byte proof of the
// current page (byte_identity:false in the receipt).
async function acceptUploadTimeProof(page, file, historicalDigest, expectedPreviewDigest = null) {
  if (file.selectedInputCount !== 0 || file.selectedFileCount !== 0 || !HEX64.test(historicalDigest ?? '')) return null;
  if (expectedPreviewDigest !== null && !HEX64.test(expectedPreviewDigest)) return null;
  let preview = null;
  try { preview = await page.evaluate(readAcceptedVisibleVideoPreview); } catch { return null; }
  if (!preview || typeof preview.source !== 'string') return null;
  const previewDigest = textSha256(JSON.stringify(preview));
  if (expectedPreviewDigest !== null && previewDigest !== expectedPreviewDigest) return null;
  return { verified: true, digest: historicalDigest, scope: DOUYIN_UPLOAD_TIME_SCOPE, proofScope: DOUYIN_UPLOAD_TIME_SCOPE,
    upload_time_proof: true, current_file_list_empty: true, uploadTimePreviewDigest: previewDigest };
}

export async function refreshDouyinVideoBinding(page, sealed, historicalDigest, previous = {}) {
  const options={allowPreview:previous.scope==='SAME_ORIGIN_BLOB',
    allowBrowser:previous.scope==='BROWSER_CURRENT_SOURCE_BYTES',
    allowTranscode:previous.scope==='TRANSCODE_FULL_TIMELINE_AV',
    humanPreviewAcceptanceDigest:previous.acceptedPreviewProof?.acceptance_sha256??null,
    expectedAcceptedPreviewDigest:previous.acceptedPreviewProof?.preview_sha256??null};
  const file=await sealedFileBindingSnapshot(page,VIDEO_SELECTOR,sealed);
  if(file.verified) {
    // Keep the accepted-preview policy when FileList reappears. Its proof also
    // authorizes retained applied covers in v5; discarding it would demand a
    // second confirmation despite the same task's existing acceptance.
    if(previous.scope==='HUMAN_ACCEPTED_VISIBLE_PREVIEW')
      return retainedVideoBinding(page,sealed,historicalDigest,options);
    return {...file,scope:'FILE_LIST'};
  }
  if(file.selectedFileCount!==0||file.selectedInputCount!==0)return file;
  await showDouyinVideoPreview(page);
  if(previous.scope===DOUYIN_UPLOAD_TIME_SCOPE) {
    if(!HEX64.test(previous.uploadTimePreviewDigest??''))return {verified:false,scope:DOUYIN_UPLOAD_TIME_SCOPE};
    return (await acceptUploadTimeProof(page,file,historicalDigest,previous.uploadTimePreviewDigest)) ?? {verified:false,scope:DOUYIN_UPLOAD_TIME_SCOPE};
  }
  let proof;
  if(previous.scope && previous.scope!=='FILE_LIST') {
    proof=await retainedVideoBinding(page,sealed,historicalDigest,options);
    if(previous.scope==='TRANSCODE_FULL_TIMELINE_AV' &&
      (proof.transcodeProof?.preview_sha256!==previous.transcodeProof?.preview_sha256 ||
       proof.transcodeProof?.proof_sha256!==previous.transcodeProof?.proof_sha256))return {verified:false};
  } else {
    // Round 2: keep each fallback's outcome for the failure diagnostic.
    const attempts=[];
    proof=await retainedVideoBinding(page,sealed,historicalDigest,{allowPreview:true});attempts.push({scope:'SAME_ORIGIN_BLOB',verified:proof.verified===true});
    if(!proof.verified){proof=await retainedVideoBinding(page,sealed,historicalDigest,{allowBrowser:true});attempts.push({scope:'BROWSER_CURRENT_SOURCE_BYTES',verified:proof.verified===true});}
    // Round 2 (live, 13 Oct 2026): right after the covers, Douyin may still be
    // writing its re-encoded preview; the downloaded file is then incomplete
    // (declared box exceeds body). Re-read only that case, read-only, bounded.
    for(let wait=0;!proof.verified&&wait<4;wait++){
      const last=attempts.at(-1);
      if(wait>0&&!(last?.decode?.container&&last.decode.container.complete_top_level===false))break;
      if(wait>0&&typeof page.waitForTimeout==='function')await page.waitForTimeout(8000);
      if(wait>0)attempts.pop();
      proof=await retainedVideoBinding(page,sealed,historicalDigest,{allowTranscode:true});attempts.push({scope:'TRANSCODE_FULL_TIMELINE_AV',verified:proof.verified===true,reads:wait+1,
        status:proof.transcodeProof?.status??null,reason:proof.transcodeProof?.reason??null,
        decode:proof.transcodeProof?.decode_diagnostics??null,frame:proof.transcodeProof?.frame??null,metrics:proof.transcodeProof?.metrics??null,audio:proof.transcodeProof?.audio??null,
        http_status:proof.transcodeProof?.http_status??null,whole_http_status:proof.transcodeProof?.whole_http_status??null,preview_size:proof.transcodeProof?.preview_size??null,content_range_exposed:proof.transcodeProof?.content_range_exposed??null,continuation_reads:proof.transcodeProof?.continuation_reads??null});
    }
    if(!proof.verified&&previous.verified===true&&previous.digest===historicalDigest&&(!previous.scope||previous.scope==='FILE_LIST')) {
      const accepted=await acceptUploadTimeProof(page,file,historicalDigest);
      if(accepted) {
        Object.defineProperty(accepted,'fallbackAttempts',{value:Object.freeze({file_list:{selected_inputs:file.selectedInputCount,selected_files:file.selectedFileCount,candidates:file.candidateInputCount},attempts}),enumerable:false});
        return accepted;
      }
    }
    if(!proof.verified)Object.defineProperty(proof,'fallbackAttempts',{value:Object.freeze({file_list:{selected_inputs:file.selectedInputCount,selected_files:file.selectedFileCount,candidates:file.candidateInputCount},attempts}),enumerable:false});
  }
  return proof;
}

async function sealedFileBindingSnapshot(page, selector, sealed, { coverRole = null } = {}) {
  const expected = { name: basename(sealed.path), size: sealed.byteSize, sha256: sealed.sha256 };
  if (!page || typeof page.locator !== "function") {
    return {
      verified: false,
      digest: null,
      proofScope: "POST_MUTATION_SELECTOR_SCAN",
      observationStatus: "READ_UNCERTAIN",
      candidateInputCount: -1,
      selectedInputCount: -1,
      selectedFileCount: -1,
      name: null,
      size: null,
      sha256: null
    };
  }
  let raw;
  try {
    raw = await page.locator(selector).evaluateAll(async (nodes, { role, css }) => {
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return node.isConnected === true && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      let candidates = nodes;
      let activeModalCount = null;
      let activeRole = null;
      let activeRoleProofCount = null;
      if (role) {
        const roleText = role === "portrait_3_4" ? /(?:设置)?竖封面/ : /(?:设置)?横封面/;
        const modals = [...new Set(nodes.map((node) => node.closest(css.modal)).filter((node) =>
          node && visible(node) && roleText.test(String(node.innerText || node.textContent || ""))
        ))];
        activeModalCount = modals.length;
        if (modals.length === 1) {
          const modal = modals[0];
          const exactRole = (node) => {
            const text = String(node.innerText || node.textContent || "").replace(/\s+/g, "").trim();
            if (/^(?:设置)?竖封面(?:3:4)?$/.test(text)) return "portrait_3_4";
            if (/^(?:设置)?横封面(?:4:3)?$/.test(text)) return "landscape_4_3";
            return null;
          };
          const explicitlyActive = (node) => {
            const classes = String(node.className || "").split(/\s+/).filter(Boolean);
            return node.getAttribute?.("aria-selected") === "true" || node.getAttribute?.("aria-current") === "true" ||
              /^(?:active|selected|current|checked)$/i.test(String(node.getAttribute?.("data-state") || "")) ||
              classes.some((name) => /^(?:active|selected|current|checked)$|(?:^|[-_])(?:active|selected|current|checked)(?:[-_]|$)/i.test(name));
          };
          const controls = Array.from(modal.querySelectorAll(css.controls))
            .filter(visible).map((node) => ({ node, role: exactRole(node) })).filter((entry) => entry.role !== null);
          const activeControls = controls.filter((entry) => explicitlyActive(entry.node));
          if (activeControls.length === 1) {
            activeRole = activeControls[0].role;
            activeRoleProofCount = 1;
          } else if (activeControls.length === 0) {
            const exactHeaders = Array.from(modal.querySelectorAll(css.headers))
              .filter(visible).map((node) => exactRole(node)).filter(Boolean);
            if (exactHeaders.length === 1) {
              [activeRole] = exactHeaders;
              activeRoleProofCount = 1;
            } else {
              activeRoleProofCount = exactHeaders.length;
            }
          } else {
            activeRoleProofCount = activeControls.length;
          }
          candidates = activeRole === role && activeRoleProofCount === 1
            ? nodes.filter((node) => modal.contains(node))
            : [];
        } else {
          candidates = [];
        }
      }
      const selectedInputs = candidates.filter((node) => Number(node.files?.length || 0) > 0);
      const selectedFiles = selectedInputs.flatMap((node) => Array.from(node.files || []));
      // A SPA can append a fresh empty replacement input after the exact target
      // was selected.  The byte binding remains unambiguous when exactly one
      // input owns exactly one file; empty candidates are diagnostic only.
      const file = selectedInputs.length === 1 && selectedFiles.length === 1 ? selectedFiles[0] : null;
      let sha256 = null;
      if (file) {
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        sha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
      }
      return {
        candidateInputCount: candidates.length,
        selectedInputCount: selectedInputs.length,
        selectedFileCount: selectedFiles.length,
        activeModalCount,
        activeRole,
        activeRoleProofCount,
        name: file ? String(file.name || "") : null,
        size: file && Number.isFinite(Number(file.size)) ? Number(file.size) : null,
        sha256
      };
    }, { role: coverRole, css: COVER_ROLE_CSS });
  } catch {
    return {
      verified: false,
      digest: null,
      proofScope: "POST_MUTATION_SELECTOR_SCAN",
      observationStatus: "READ_UNCERTAIN",
      candidateInputCount: -1,
      selectedInputCount: -1,
      selectedFileCount: -1,
      name: null,
      size: null,
      sha256: null
    };
  }
  const canonical = {
    schemaVersion: "douyin-sealed-file-binding.v2",
    proofScope: "POST_MUTATION_SELECTOR_SCAN",
    observationStatus: "READ",
    role: coverRole ?? "video",
    candidateInputCount: Number(raw?.candidateInputCount ?? -1),
    selectedInputCount: Number(raw?.selectedInputCount ?? -1),
    selectedFileCount: Number(raw?.selectedFileCount ?? -1),
    activeModalCount: coverRole ? Number(raw?.activeModalCount ?? -1) : null,
    activeRole: coverRole && typeof raw?.activeRole === "string" ? raw.activeRole : null,
    activeRoleProofCount: coverRole ? Number(raw?.activeRoleProofCount ?? -1) : null,
    name: typeof raw?.name === "string" ? raw.name : null,
    size: Number.isFinite(Number(raw?.size)) ? Number(raw.size) : null,
    sha256: typeof raw?.sha256 === "string" ? raw.sha256 : null
  };
  const verified = canonical.selectedInputCount === 1 && canonical.selectedFileCount === 1 &&
    (!coverRole || (canonical.candidateInputCount === 1 && canonical.activeModalCount === 1 &&
      canonical.activeRole === coverRole && canonical.activeRoleProofCount === 1)) &&
    canonical.name === expected.name && canonical.size === expected.size && canonical.sha256 === expected.sha256;
  return {
    ...canonical,
    verified,
    digest: verified ? bindingDigest(coverRole ?? "video", canonical) : null
  };
}

async function markActiveDouyinCoverInput(page, coverRole) {
  if (!page || typeof page.locator !== "function" || !["portrait_3_4", "landscape_4_3"].includes(coverRole)) {
    return {
      verified: false,
      selector: null,
      dialogCount: -1,
      roleDialogCount: -1,
      candidateInputCount: -1,
      activeRole: null
    };
  }
  const markerValue = `${coverRole}-${process.pid}-${Date.now()}`;
  let proof;
  try {
    proof = await page.locator("body").evaluateAll(SEL.bind("cover_editor", (nodes, { role, markerAttribute, markerValue: marker }) => {
      const pick = (name, scope) => __sel(name, scope || null, { visible: false, union: true }); // eslint-disable-line no-undef
      const css = (name) => __sel.css(name).join(","); // eslint-disable-line no-undef
      const controlsCss = css("role_controls"), headersCss = css("role_headers"); // Round 5 (B5): from the map
      const root = nodes[0];
      if (!root) {
        return { dialogCount: 0, roleDialogCount: 0, candidateInputCount: 0, activeRole: null, marked: false };
      }
      const visible = (node) => {
        if (!node || node.isConnected !== true || !node.getBoundingClientRect) return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const normalize = (value) => String(value || "").replace(/\s+/g, "").trim();
      const exactRole = (node) => {
        const text = normalize(node.innerText || node.textContent || "");
        if (/^(?:设置)?竖封面(?:3:4)?$/.test(text)) return "portrait_3_4";
        if (/^(?:设置)?横封面(?:4:3)?$/.test(text)) return "landscape_4_3";
        return null;
      };
      const explicitlyActive = (node) => {
        const classes = String(node.className || "").split(/\s+/).filter(Boolean);
        return node.getAttribute?.("aria-selected") === "true" || node.getAttribute?.("aria-current") === "true" ||
          /^(?:active|selected|current|checked)$/i.test(String(node.getAttribute?.("data-state") || "")) ||
          classes.some((name) => /^(?:active|selected|current|checked)$|(?:^|[-_])(?:active|selected|current|checked)(?:[-_]|$)/i.test(name));
      };
      for (const prior of root.querySelectorAll(`[${markerAttribute}]`)) prior.removeAttribute(markerAttribute);
      const dialogs = [...new Set(pick("dialog", root)
        .filter((node) => visible(node) && /上传封面/.test(normalize(node.innerText || node.textContent || ""))))];
      // A role-specific match is not sufficient when another visible cover
      // dialog coexists. The second dialog can become active between marking
      // and the file mutation, so require the entire visible cover-dialog set
      // to be unique before selecting any input.
      if (dialogs.length !== 1) {
        return {
          dialogCount: dialogs.length,
          roleDialogCount: 0,
          candidateInputCount: 0,
          activeRole: null,
          marked: false
        };
      }
      const roleDialogs = dialogs.filter((dialog) => {
        const controls = Array.from(dialog.querySelectorAll(controlsCss))
          .filter(visible).map((node) => ({ node, role: exactRole(node) })).filter((entry) => entry.role !== null);
        const activeControls = controls.filter((entry) => explicitlyActive(entry.node));
        if (activeControls.length === 1) return activeControls[0].role === role;
        if (activeControls.length > 1) return false;
        const headers = Array.from(dialog.querySelectorAll(headersCss))
          .filter(visible).map((node) => exactRole(node)).filter(Boolean);
        return headers.length === 1 && headers[0] === role;
      });
      if (roleDialogs.length !== 1) {
        return {
          dialogCount: dialogs.length,
          roleDialogCount: roleDialogs.length,
          candidateInputCount: 0,
          activeRole: null,
          marked: false
        };
      }
      const dialog = roleDialogs[0];
      const activeRole = role;
      const knownUploadRegions = pick("upload_region", dialog);
      const candidates = knownUploadRegions.flatMap((region) =>
        Array.from(region.querySelectorAll('input[type="file"][accept*="image" i]'))
      ).filter((node) => node.isConnected === true && node.disabled !== true);
      const unique = [...new Set(candidates)];
      if (unique.length !== 1) {
        return { dialogCount: 1, roleDialogCount: 1, candidateInputCount: unique.length, activeRole, marked: false };
      }
      unique[0].setAttribute(markerAttribute, marker);
      return { dialogCount: 1, roleDialogCount: 1, candidateInputCount: 1, activeRole, marked: true };
    }), { role: coverRole, markerAttribute: COVER_INPUT_MARKER, markerValue });
  } catch {
    proof = { dialogCount: -1, roleDialogCount: -1, candidateInputCount: -1, activeRole: null, marked: false };
  }
  const verified = proof?.marked === true && proof?.dialogCount === 1 &&
    proof?.roleDialogCount === 1 && proof?.candidateInputCount === 1 && proof?.activeRole === coverRole;
  return {
    verified,
    selector: verified ? `[${COVER_INPUT_MARKER}="${markerValue}"]` : null,
    markerValue: verified ? markerValue : null,
    dialogCount: Number.isInteger(proof?.dialogCount) ? proof.dialogCount : -1,
    roleDialogCount: Number.isInteger(proof?.roleDialogCount) ? proof.roleDialogCount : -1,
    candidateInputCount: Number.isInteger(proof?.candidateInputCount) ? proof.candidateInputCount : -1,
    activeRole: typeof proof?.activeRole === "string" ? proof.activeRole : null
  };
}

async function inspectActiveDouyinCoverMarker(page, coverRole, markerValue) {
  const unread = () => ({
    verified: false,
    observationStatus: "READ_UNCERTAIN",
    dialogCount: -1,
    markerCount: -1,
    activeRole: null,
    activeRoleProofCount: -1,
    markerInDialog: false,
    markerInKnownUploadRegion: false,
    modalPreview: { status: "READ_UNCERTAIN", token: null, digest: null }
  });
  if (!page || typeof page.locator !== "function" ||
      !["portrait_3_4", "landscape_4_3"].includes(coverRole) || typeof markerValue !== "string") return unread();
  let raw;
  try {
    raw = await page.locator("body").evaluateAll(SEL.bind("cover_editor", (nodes, { role, markerAttribute, marker }) => {
      const pick = (name, scope) => __sel(name, scope || null, { visible: false, union: true }); // eslint-disable-line no-undef
      const css = (name) => __sel.css(name).join(","); // eslint-disable-line no-undef
      const controlsCss = css("role_controls"), headersCss = css("role_headers"); // Round 5 (B5): from the map
      const root = nodes[0];
      if (!root) return null;
      const visible = (node) => {
        if (!node || node.isConnected !== true || !node.getBoundingClientRect) return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const normalize = (value) => String(value || "").replace(/\s+/g, "").trim();
      const exactRole = (node) => {
        const text = normalize(node.innerText || node.textContent || "");
        if (/^(?:设置)?竖封面(?:3:4)?$/.test(text)) return "portrait_3_4";
        if (/^(?:设置)?横封面(?:4:3)?$/.test(text)) return "landscape_4_3";
        return null;
      };
      const explicitlyActive = (node) => {
        const classes = String(node.className || "").split(/\s+/).filter(Boolean);
        return node.getAttribute?.("aria-selected") === "true" || node.getAttribute?.("aria-current") === "true" ||
          /^(?:active|selected|current|checked)$/i.test(String(node.getAttribute?.("data-state") || "")) ||
          classes.some((name) => /^(?:active|selected|current|checked)$|(?:^|[-_])(?:active|selected|current|checked)(?:[-_]|$)/i.test(name));
      };
      const dialogs = [...new Set(pick("dialog", root)
        .filter((node) => visible(node) && /上传封面/.test(normalize(node.innerText || node.textContent || ""))))];
      const markedNodes = Array.from(root.querySelectorAll(`[${markerAttribute}]`))
        .filter((node) => node.isConnected === true && node.getAttribute?.(markerAttribute) === marker);
      let activeRole = null;
      let activeRoleProofCount = 0;
      let markerInDialog = false;
      let markerInKnownUploadRegion = false;
      let previewTokens = [];
      if (dialogs.length === 1) {
        const dialog = dialogs[0];
        const controls = Array.from(dialog.querySelectorAll(controlsCss))
          .filter(visible).map((node) => ({ node, role: exactRole(node) })).filter((entry) => entry.role !== null);
        const activeControls = controls.filter((entry) => explicitlyActive(entry.node));
        if (activeControls.length === 1) {
          activeRole = activeControls[0].role;
          activeRoleProofCount = 1;
        } else if (activeControls.length === 0) {
          const exactHeaders = Array.from(dialog.querySelectorAll(headersCss))
            .filter(visible).map((node) => exactRole(node)).filter(Boolean);
          activeRoleProofCount = exactHeaders.length;
          if (exactHeaders.length === 1) [activeRole] = exactHeaders;
        } else {
          activeRoleProofCount = activeControls.length;
        }
        const marked = markedNodes.length === 1 ? markedNodes[0] : null;
        markerInDialog = marked !== null && dialog.contains(marked);
        const uploadRegions = pick("upload_region", dialog);
        markerInKnownUploadRegion = marked !== null && uploadRegions.some((region) => region.contains(marked));
        const tokens = new Set();
        for (const image of dialog.querySelectorAll('img,[style*="background-image"]')) {
          if (!visible(image)) continue;
          const token = [image.currentSrc || image.getAttribute?.("src") || "", getComputedStyle(image).backgroundImage || "",
            image.getAttribute?.("data-id") || "", image.getAttribute?.("data-src") || ""].join("|");
          if (token.replace(/\|/g, "")) tokens.add(token);
        }
        previewTokens = [...tokens].sort();
      }
      return {
        dialogCount: dialogs.length,
        markerCount: markedNodes.length,
        activeRole,
        activeRoleProofCount,
        markerInDialog,
        markerInKnownUploadRegion,
        previewTokens
      };
    }), { role: coverRole, markerAttribute: COVER_INPUT_MARKER, marker: markerValue, verifyExistingMarker: true });
  } catch {
    return unread();
  }
  if (!isRecord(raw) || !Number.isInteger(raw.dialogCount) || !Number.isInteger(raw.markerCount) ||
      !Number.isInteger(raw.activeRoleProofCount) || typeof raw.markerInDialog !== "boolean" ||
      typeof raw.markerInKnownUploadRegion !== "boolean" || !Array.isArray(raw.previewTokens) ||
      raw.previewTokens.some((token) => typeof token !== "string" || token.length === 0)) return unread();
  const previewTokens = [...new Set(raw.previewTokens)].sort();
  const modalPreviewStatus = previewTokens.length === 0 ? "EMPTY_OR_UNRESOLVED" :
    (previewTokens.length === 1 ? "UNIQUE_URL_TOKEN" : "AMBIGUOUS_URL_TOKENS");
  const token = previewTokens.length === 1 ? previewTokens[0] : null;
  const verified = raw.dialogCount === 1 && raw.markerCount === 1 && raw.activeRole === coverRole &&
    raw.activeRoleProofCount === 1 && raw.markerInDialog && raw.markerInKnownUploadRegion;
  return {
    verified,
    observationStatus: "READ",
    dialogCount: raw.dialogCount,
    markerCount: raw.markerCount,
    activeRole: typeof raw.activeRole === "string" ? raw.activeRole : null,
    activeRoleProofCount: raw.activeRoleProofCount,
    markerInDialog: raw.markerInDialog,
    markerInKnownUploadRegion: raw.markerInKnownUploadRegion,
    modalPreview: {
      status: modalPreviewStatus,
      token,
      digest: token ? createHash("sha256").update(token).digest("hex") : null
    }
  };
}

async function uploadActiveDouyinCover(session, page, sealedCover, coverRole, { requireEmpty,onBeforeMutation=async()=>{} }) {
  const modern=typeof page.evaluate==='function'?await page.evaluate(readModernDouyinCoverEditor,{role:coverRole}):null;
  if(modern?.supported)return uploadModernDouyinCover(session,page,sealedCover,coverRole,{onBeforeMutation});
  const marked = await markActiveDouyinCoverInput(page, coverRole);
  if (!marked.verified || !marked.selector || !marked.markerValue) {
    throw new Error(
      `douyin ${coverRole} modal upload input was not uniquely resolved ` +
      `(dialogs=${marked.dialogCount}, roleDialogs=${marked.roleDialogCount}, ` +
      `inputs=${marked.candidateInputCount}, active=${marked.activeRole ?? "none"})`
    );
  }
  try {
    let beforeMutationGuard = null;
    let afterMutationGuard = null;
    if (await session.uploadFile(page, marked.selector, sealedCover.path, {
      requireUnique: true,
      requireEmpty,
      onBeforeMutation: async () => {
        beforeMutationGuard = await inspectActiveDouyinCoverMarker(page, coverRole, marked.markerValue);
        if (!beforeMutationGuard.verified) {
          throw new Error(`douyin ${coverRole} cover dialog or active role drifted immediately before file mutation`);
        }
        await onBeforeMutation();
      },
      onAfterMutation: async () => {
        afterMutationGuard = await inspectActiveDouyinCoverMarker(page, coverRole, marked.markerValue);
        if (!afterMutationGuard.verified) {
          throw new Error(`douyin ${coverRole} cover dialog or active role drifted immediately after file mutation`);
        }
      }
    }) === false) {
      throw new Error(`douyin ${coverRole} input did not accept the sealed cover`);
    }
    if (!beforeMutationGuard?.verified || !afterMutationGuard?.verified) {
      throw new Error(`douyin ${coverRole} upload transport did not complete both atomic marker guards`);
    }
    const binding = await sealedFileBindingSnapshot(page, marked.selector, sealedCover, { coverRole });
    if (!binding.verified) {
      throw new Error(`douyin active ${coverRole} modal did not uniquely bind the sealed cover bytes`);
    }
    return { ...binding, modalPreview: afterMutationGuard.modalPreview };
  } finally {
    await page.locator(marked.selector).evaluateAll((nodes, markerAttribute) => {
      for (const node of nodes) node.removeAttribute(markerAttribute);
    }, COVER_INPUT_MARKER).catch(() => {});
  }
}

function transportVideoBindingSnapshot(uploadResult, sealed) {
  const raw = uploadResult?.fileBinding;
  const invalid = () => ({
    schemaVersion: "douyin-sealed-file-binding.v2",
    proofScope: "UNAVAILABLE",
    observationStatus: "READ_UNCERTAIN",
    role: "video",
    candidateInputCount: -1,
    selectedInputCount: -1,
    selectedFileCount: -1,
    activeModalCount: null,
    activeRole: null,
    activeRoleProofCount: null,
    name: null,
    size: null,
    sha256: null,
    verified: false,
    digest: null,
    fallbackAllowed: false
  });
  const keys = [
    "schema_version", "proof_scope", "candidate_input_count", "selected_input_count",
    "selected_file_count", "observed_name", "observed_size", "observed_sha256",
    "captured", "read_error_code"
  ];
  if (!isRecord(uploadResult) || Object.keys(uploadResult).length !== 2 ||
      !Object.hasOwn(uploadResult, "accepted") || uploadResult.accepted !== true ||
      !Object.hasOwn(uploadResult, "fileBinding") ||
      !isRecord(raw) || Object.keys(raw).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(raw, key)) ||
      raw.schema_version !== "cdp-file-input-binding.v1" ||
      raw.proof_scope !== "EXACT_MARKED_NODE_POST_DOM_SET" ||
      !Number.isInteger(raw.candidate_input_count) || raw.candidate_input_count < 0 || raw.candidate_input_count > 64 ||
      !Number.isInteger(raw.selected_input_count) || raw.selected_input_count < 0 || raw.selected_input_count > 1 ||
      !Number.isInteger(raw.selected_file_count) || raw.selected_file_count < 0 || raw.selected_file_count > 16 ||
      typeof raw.captured !== "boolean") return invalid();
  const readErrorAllowed = [
    "CDP_FILE_BINDING_DETACHED", "CDP_FILE_BINDING_AMBIGUOUS", "CDP_FILE_BINDING_READ_FAILED"
  ];
  const capturedShapeValid = raw.captured === true && raw.read_error_code === null &&
    raw.candidate_input_count === 1 &&
    raw.selected_input_count === (raw.selected_file_count > 0 ? 1 : 0) &&
    (raw.selected_file_count === 1
      ? typeof raw.observed_name === "string" && raw.observed_name.length > 0 && raw.observed_name.length <= 255 &&
        Number.isSafeInteger(raw.observed_size) && raw.observed_size >= 0 && HEX64.test(raw.observed_sha256 ?? "")
      : raw.observed_name === null && raw.observed_size === null && raw.observed_sha256 === null);
  const unreadCountConsistent = ["CDP_FILE_BINDING_DETACHED", "CDP_FILE_BINDING_READ_FAILED"].includes(raw.read_error_code)
    ? raw.candidate_input_count === 0
    : raw.read_error_code === "CDP_FILE_BINDING_AMBIGUOUS" && raw.candidate_input_count >= 2;
  const unreadShapeValid = raw.captured === false && readErrorAllowed.includes(raw.read_error_code) &&
    unreadCountConsistent &&
    raw.selected_input_count === 0 && raw.selected_file_count === 0 &&
    raw.observed_name === null && raw.observed_size === null && raw.observed_sha256 === null;
  if (!capturedShapeValid && !unreadShapeValid) return invalid();
  const canonical = {
    schemaVersion: "douyin-sealed-file-binding.v2",
    proofScope: raw.proof_scope,
    observationStatus: raw.captured === true ? "READ" : "READ_UNCERTAIN",
    role: "video",
    candidateInputCount: Number.isInteger(raw.candidate_input_count) ? raw.candidate_input_count : -1,
    selectedInputCount: Number.isInteger(raw.selected_input_count) ? raw.selected_input_count : -1,
    selectedFileCount: Number.isInteger(raw.selected_file_count) ? raw.selected_file_count : -1,
    activeModalCount: null,
    activeRole: null,
    activeRoleProofCount: null,
    name: raw.observed_name,
    size: raw.observed_size,
    sha256: raw.observed_sha256
  };
  const verified = raw.captured === true && canonical.candidateInputCount === 1 &&
    canonical.selectedInputCount === 1 && raw.read_error_code === null &&
    canonical.selectedFileCount === 1 && canonical.name === basename(sealed.path) &&
    canonical.size === sealed.byteSize && canonical.sha256 === sealed.sha256;
  return {
    ...canonical,
    verified,
    digest: verified ? bindingDigest("video", canonical) : null,
    fallbackAllowed: raw.captured === false && [
      "CDP_FILE_BINDING_DETACHED", "CDP_FILE_BINDING_READ_FAILED"
    ].includes(raw.read_error_code)
  };
}

export async function composeCoverPreviewSnapshot(page) {
  const readUncertain = () => ({
    schemaVersion: "douyin-cover-preview-binding.v2",
    status: "READ_UNCERTAIN",
    observationStatus: "READ_UNCERTAIN",
    verified: false,
    explicitEmpty: false,
    roles: null,
    roleObservations: null,
    digest: null
  });
  if (!page || typeof page.locator !== "function") return readUncertain();
  let raw;
  try {
    raw = await page.locator('body').evaluateAll(SEL.bind("compose", (nodes) => {
      // Round 5 (B5): from the map, as written there.
      const candidatesCss = __sel.css("cover_preview_candidates").join(","); // eslint-disable-line no-undef
      const cardCss = __sel.css("cover_card").join(","), tipCss = __sel.css("cover_tip_any").join(","); // eslint-disable-line no-undef
      const root = nodes[0];
      if (!root) return { captured: false, roles: null };
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return node.isConnected === true && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const candidates = Array.from(root.querySelectorAll(candidatesCss)).filter(visible);
      const roleObservation = (pattern) => {
        const matches = candidates.filter((node) => pattern.test(String(node.innerText || node.textContent || "")));
        // Census the semantic leaves first. Choosing token-bearing nodes before
        // this reduction would hide a same-role empty/unresolved sibling and
        // incorrectly turn conflicting UI into a unique preview.
        const semanticLeaves = matches.filter((node) => !matches.some((other) =>
          other !== node && node.contains(other)
        ));
        const observed = semanticLeaves.map((leaf) => {
          let region=leaf;
          let associatedImage=null;
          // Actual cover-tip labels are siblings of the preview, inside one
          // coverControl. Keep the role census; never climb to both-role wrapper.
          if(/(?:^|\s)cover-tip-/.test(String(leaf.className||''))) {
            const owner=leaf.closest(cardCss);
            const tips=owner?Array.from(owner.querySelectorAll(tipCss)).filter(visible):[];
            if(owner&&root.contains(owner)&&visible(owner)&&tips.length===1&&tips[0]===leaf&&
              owner.querySelectorAll('img').length===1){region=owner;associatedImage=owner.querySelectorAll('img')[0];}
          }
          const tokens = new Set();
          for (const image of associatedImage?[associatedImage]:region.querySelectorAll('img,[style*="background-image"]')) {
            if (!visible(image)) continue;
            const token = [image.currentSrc || image.getAttribute?.("src") || "", getComputedStyle(image).backgroundImage || "",
              image.getAttribute?.("data-id") || "", image.getAttribute?.("data-src") || ""].join("|");
            if (token.replace(/\|/g, "")) tokens.add(token);
          }
          return { region, tokens: [...tokens].sort() };
        });
        const explicitEmptyPattern = /选择封面|添加封面|上传封面|暂无封面|未设置封面/;
        const observations = observed.map((entry) => entry.tokens);
        const explicitEmpty = observed.length === 1 && observed[0].tokens.length === 0 &&
          explicitEmptyPattern.test(String(observed[0].region.innerText || observed[0].region.textContent || ""));
        if (matches.length === 0) {
          return { regionCount: 0, distinctObservationCount: 0, tokens: [], explicitEmpty: false };
        }
        if (observations.length === 0) {
          return { regionCount: 0, distinctObservationCount: 0, tokens: [], explicitEmpty: false };
        }
        const narrowest = Math.min(...observations.map((tokens) => tokens.length));
        const distinct = [...new Set(observations
          .filter((tokens) => tokens.length === narrowest)
          .map((tokens) => JSON.stringify(tokens)))].sort();
        const tokens = [...new Set(distinct.flatMap((value) => JSON.parse(value)))].sort();
        return {
          regionCount: semanticLeaves.length,
          distinctObservationCount: distinct.length,
          tokens,
          explicitEmpty
        };
      };
      return {
        captured: true,
        roles: {
          portrait_3_4: roleObservation(/竖封面\s*3\s*:\s*4/),
          landscape_4_3: roleObservation(/横封面\s*4\s*:\s*3/)
        }
      };
    }));
  } catch {
    return readUncertain();
  }
  if (raw?.captured !== true || !isRecord(raw.roles)) return readUncertain();
  const roleNames = ["portrait_3_4", "landscape_4_3"];
  const observations = {};
  for (const role of roleNames) {
    const observation = raw.roles[role];
    if (!isRecord(observation) || !Number.isInteger(observation.regionCount) || observation.regionCount < 0 ||
        !Number.isInteger(observation.distinctObservationCount) || observation.distinctObservationCount < 0 ||
        typeof observation.explicitEmpty !== "boolean" ||
        !Array.isArray(observation.tokens) ||
        observation.tokens.some((value) => typeof value !== "string" || value.length === 0)) return readUncertain();
    const tokens = [...new Set(observation.tokens)].sort();
    let state;
    if (observation.regionCount === 0 && observation.distinctObservationCount === 0 && tokens.length === 0) {
      state = "ABSENT";
    } else if (observation.regionCount === 1 && observation.distinctObservationCount === 1 &&
        tokens.length === 0 && observation.explicitEmpty) {
      state = "EMPTY";
    } else if (observation.regionCount === 1 && observation.distinctObservationCount === 1 && tokens.length === 1) {
      if (observation.explicitEmpty) return readUncertain();
      state = "PRESENT";
    } else if (observation.regionCount === 1 && observation.distinctObservationCount === 1 && tokens.length === 0) {
      state = "UNRESOLVED";
    } else if (observation.regionCount > 0 && observation.distinctObservationCount > 0) {
      state = "AMBIGUOUS";
    } else {
      return readUncertain();
    }
    observations[role] = {
      state,
      regionCount: observation.regionCount,
      distinctObservationCount: observation.distinctObservationCount,
      tokenCount: tokens.length,
      explicitEmpty: observation.explicitEmpty,
      token: state === "PRESENT" ? tokens[0] : null
    };
  }
  const roleStates = roleNames.map((role) => observations[role].state);
  const samePresentToken = roleStates.every((state) => state === "PRESENT") &&
    observations.portrait_3_4.token === observations.landscape_4_3.token;
  let status;
  if (roleStates.some((state) => state === "AMBIGUOUS")) status = "AMBIGUOUS";
  else if(samePresentToken) status='SHARED_PREVIEW';
  else if (roleStates.every((state) => state === "PRESENT")) status = "VERIFIED";
  else if (roleStates.every((state) => state === "EMPTY")) status = "EXPLICIT_EMPTY";
  else status = "PARTIAL";
  const roles = ["VERIFIED","SHARED_PREVIEW"].includes(status) ? Object.fromEntries(roleNames.map((role) => [role, {
    token: observations[role].token,
    digest: createHash("sha256").update(JSON.stringify({ role, token: observations[role].token })).digest("hex")
  }])) : null;
  const canonical = ["VERIFIED","SHARED_PREVIEW"].includes(status)
    ? { schemaVersion: "douyin-cover-preview-binding.v2", status, roles }
    : null;
  return {
    schemaVersion: "douyin-cover-preview-binding.v2",
    status,
    observationStatus: "READ",
    verified: status === "VERIFIED",
    explicitEmpty: status === "EXPLICIT_EMPTY",
    roles,
    roleObservations: observations,
    digest: canonical ? createHash("sha256").update(JSON.stringify(canonical)).digest("hex") : null
  };
}

async function waitForStableDouyinCoverPreviewBaseline(session, page) {
  const intervalMs = 1_000;
  const minimumStableSamples = 3;
  const minimumStableSpanMs = 2_000;
  const maximumAttempts = 6;
  let signature = null;
  let stableStartedAt = null;
  let stableSamples = 0;
  let latest = null;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    latest = await composeCoverPreviewSnapshot(page);
    if (!["VERIFIED", "SHARED_PREVIEW", "EXPLICIT_EMPTY", "OPERATOR_ACCEPTED_APPLIED"].includes(latest.status)) {
      throw new Error(
        `douyin initial dual-cover preview baseline is ${latest.status}; ` +
        "both roles must be uniquely verified or explicitly empty before cover file mutation"
      );
    }
    const nextSignature = ["VERIFIED","SHARED_PREVIEW"].includes(latest.status)
      ? JSON.stringify([
        latest.status,
        comparableDouyinCoverToken(latest.roles?.portrait_3_4?.token),
        comparableDouyinCoverToken(latest.roles?.landscape_4_3?.token)
      ])
      : JSON.stringify([latest.status]);
    if (signature === null) {
      signature = nextSignature;
      stableStartedAt = observationNow(session);
      stableSamples = 1;
    } else if (nextSignature !== signature) {
      throw new Error("douyin initial dual-cover preview baseline changed during the stability window");
    } else {
      stableSamples += 1;
    }
    const stableSpanMs = observationNow(session) - stableStartedAt;
    if (stableSamples >= minimumStableSamples && stableSpanMs >= minimumStableSpanMs) {
      return { ...latest, baselineSampleCount: stableSamples, baselineStableSpanMs: stableSpanMs };
    }
    if (attempt === maximumAttempts - 1) break;
    if (typeof session.wait === "function") await session.wait(intervalMs);
    else await new Promise((resolvePromise) => setTimeout(resolvePromise, intervalMs));
  }
  throw new Error(
    `douyin initial dual-cover preview baseline did not reach ${minimumStableSamples} samples ` +
    `across ${minimumStableSpanMs}ms`
  );
}

function douyinCoverFrameMatches(portraitBinding, landscapeBinding, composeBinding) {
  const roleBinding = {
    portrait_3_4: portraitBinding,
    landscape_4_3: landscapeBinding
  };
  const roles = {};
  for (const role of ["portrait_3_4", "landscape_4_3"]) {
    const modal = roleBinding[role]?.modalPreview;
    const modalToken = typeof modal?.token === "string" ? modal.token : null;
    const composeToken = typeof composeBinding?.roles?.[role]?.token === "string"
      ? composeBinding.roles[role].token
      : null;
    roles[role] = {
      modalPreviewStatus: typeof modal?.status === "string" ? modal.status : "READ_UNCERTAIN",
      modalPreviewTokenSha256: modalToken ? createHash("sha256").update(modalToken).digest("hex") : null,
      composePreviewTokenSha256: composeToken ? createHash("sha256").update(composeToken).digest("hex") : null,
      modalToComposeUrlTokenMatch: modalToken !== null && composeToken !== null ? modalToken === composeToken : null
    };
  }
  return {
    schemaVersion: "douyin-cover-preview-provenance.v1",
    evidenceMode: "URL_TOKEN_ONLY",
    finalCoverVerification: "FINAL_COVER_UNVERIFIED",
    roles
  };
}

export function comparableDouyinCoverToken(token) {
  if (typeof token !== "string" || !token) return null;
  try {
    const url = new URL(token);
    if (url.protocol !== "https:") return token;
    // Only delivery signatures may rotate. Keep host, object path, crop/resize
    // operations and every other query parameter: another image is not equal.
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:x-expires|x-signature|expires|signature|wstime|wssecret)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch { return token; }
}

export function matchesPreparedDouyinCoverPreview(current, prepared) {
  if (current?.status !== "VERIFIED") return false;
  for (const role of ["portrait_3_4", "landscape_4_3"]) {
    const observed = comparableDouyinCoverToken(current.roles?.[role]?.token);
    const expected = comparableDouyinCoverToken(prepared.coverPreviewRoles?.[role]?.token);
    if (!observed || !expected || observed !== expected) return false;
  }
  if (comparableDouyinCoverToken(current.roles.portrait_3_4.token) ===
      comparableDouyinCoverToken(current.roles.landscape_4_3.token)) return false;
  if (["VERIFIED","SHARED_PREVIEW"].includes(prepared.initialCoverPreviewStatus) &&
      ["portrait_3_4", "landscape_4_3"].some(role => comparableDouyinCoverToken(current.roles[role].token) ===
        comparableDouyinCoverToken(prepared.initialCoverPreviewRoles?.[role]?.token))) return false;
  return ["VERIFIED","SHARED_PREVIEW","EXPLICIT_EMPTY","OPERATOR_ACCEPTED_APPLIED"].includes(prepared.initialCoverPreviewStatus);
}

export function parseApprovedCopy(text, workMatch) {
  if (String(text).includes("\u200b")) {
    throw notApplied("DOUYIN_APPROVED_COPY_INVISIBLE_CHAR", "已批准抖音文案不得包含零宽空格 U+200B");
  }
  const structured = readStructuredPublishCopy("douyin", text);
  const lines = structured ? [] : text.replace(/\r\n?/g, "\n").split("\n");
  let title = structured?.title ?? "";
  let lead = structured?.lead ?? "";
  let description = structured?.description ?? "";
  let inDescription = false;
  for (const line of lines) {
    const titleMatch = line.match(/^\s*标题\s*[：:]\s*(.+?)\s*$/);
    if (titleMatch) { title = titleMatch[1]; inDescription = false; continue; }
    const leadMatch = line.match(/^\s*首句\s*[：:]\s*(.+?)\s*$/);
    if (leadMatch) { lead = leadMatch[1]; inDescription = false; continue; }
    const descriptionMatch = line.match(/^\s*描述\s*[：:]\s*(.*)$/);
    if (descriptionMatch) { description = descriptionMatch[1]; inDescription = true; continue; }
    if (inDescription && line.trim()) description += `\n${line.trim()}`;
  }
  title = assertSafeText(title, "douyin.copy.title", Infinity);
  // Round 2 decision: 首句 is optional; without it the caption is the description alone.
  lead = lead ? assertSafeText(lead, "douyin.copy.lead", Infinity) : "";
  // Normal paragraphs are valid content. Normalize tabs to spaces, retain LF
  // paragraphs, and continue rejecting NUL/ESC/other non-text controls. The
  // readback path canonicalizes whitespace on both sides of this same caption.
  description = description.replace(/\t/g, " ").trim();
  if (!description || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(description)) {
    throw notApplied("DOUYIN_INVALID_INPUT", "douyin.copy.description无效");
  }
  assertPublishCopyFields({ title, ...(lead ? { lead } : {}), description });
  const caption = lead ? `${lead}\n${description}` : description;
  const packagingWarnings = [];
  // These are our editorial recommendations, not platform rejection signals.
  // Preserve the user's wording; do not truncate or rewrite meaning here.
  if (Array.from(title).length > 20) packagingWarnings.push("DOUYIN_TITLE_OVER_20_ADVISORY");
  if (Array.from(lead).length > 18) packagingWarnings.push("DOUYIN_LEAD_OVER_18_ADVISORY");
  const chineseTitle = [...title].filter((char) => /[\u3400-\u9fff]/.test(char)).join("");
  for (let index = 0; index <= chineseTitle.length - 3; index += 1) {
    if (lead.includes(chineseTitle.slice(index, index + 3))) {
      packagingWarnings.push("DOUYIN_TITLE_LEAD_OVERLAP_ADVISORY");
      break;
    }
  }
  const topics = caption.match(/#[^#\s]+/g) ?? [];
  if (topics.length > 5) packagingWarnings.push("DOUYIN_TOPICS_OVER_5_ADVISORY");
  const approvedMatch = workMatch.mode === "title_contains" ? title : caption;
  if (!approvedMatch.includes(workMatch.text)) {
    throw notApplied("DOUYIN_WORK_MATCH_COPY_DRIFT", "抖音去重文本未出现在已批准的标题或描述中");
  }
  return { title, lead, description, caption, aiGenerated: AI_COPY_MARKER.test(caption), packagingWarnings };
}

async function requirePageOrigin(session, page, expected = ORIGIN) {
  if (typeof session.currentUrl !== "function") throw new Error("douyin session.currentUrl capability missing");
  const raw = await session.currentUrl(page);
  let actual;
  try { actual = new URL(raw).origin; } catch { actual = ""; }
  if (actual !== expected) throw new Error(`douyin page origin drift: ${actual || "invalid"}`);
  return raw;
}

async function screenshot(session, page, label) {
  if (typeof session.screenshotEvidence !== "function") return null;
  const result = await session.screenshotEvidence(page, label);
  if (!isRecord(result)) return null;
  return Object.fromEntries(Object.entries(result).filter(([key, value]) =>
    ["path", "sha256", "observedAt", "label"].includes(key) && ["string", "boolean", "number"].includes(typeof value)
  ));
}

const DOUYIN_UPLOAD_ACTIVITY_EVIDENCE_SCHEMA = "douyin-upload-activity-evidence.v1";
const DOUYIN_UPLOAD_ACTIVITY_SIGNAL_KINDS = new Set([
  "PROGRESS_BAR",
  "UNIQUE_PERCENT",
  "BOUND_STATUS"
]);
const DOUYIN_UPLOAD_ACTIVITY_BOUND_STATUSES = new Set([
  "UPLOADING",
  "TRANSCODING"
]);

function cleanStructuredUploadActivity(raw, { currentOperationPage = false } = {}) {
  const evidence = raw?.upload_activity_evidence;
  let pageScopeValid = false;
  try {
    const pageUrl = new URL(raw?.page_url);
    pageScopeValid = pageUrl.origin === ORIGIN &&
      ["/creator-micro/content/upload", "/creator-micro/content/post/video"]
        .some((prefix) => pageUrl.pathname.startsWith(prefix));
  } catch {}
  const progressPercent = Number.isInteger(raw?.upload_progress_percent) &&
      raw.upload_progress_percent >= 0 && raw.upload_progress_percent <= 100
    ? raw.upload_progress_percent
    : null;
  const rawActivityClaimed = raw?.active_upload_state_present === true ||
    raw?.progress_state_present === true || progressPercent !== null;
  const envelopeValid = isRecord(evidence) &&
    evidence.schema_version === DOUYIN_UPLOAD_ACTIVITY_EVIDENCE_SCHEMA &&
    Number.isInteger(evidence.region_count) && evidence.region_count >= 0 &&
    evidence.current_operation_page === true &&
    evidence.help_text_excluded === true &&
    pageScopeValid === true;
  if (envelopeValid && evidence.state === "INACTIVE" && evidence.region_count === 0 &&
      rawActivityClaimed === false) {
    return {
      progress_state_present: false,
      active_upload_state_present: false,
      upload_progress_percent: null,
      upload_activity_ambiguous: false
    };
  }

  if (envelopeValid && evidence.state === "AMBIGUOUS") {
    return {
      progress_state_present: false,
      active_upload_state_present: false,
      upload_progress_percent: null,
      upload_activity_ambiguous: true
    };
  }

  const activeEnvelopeValid = envelopeValid && currentOperationPage === true && evidence.state === "ACTIVE" &&
    evidence.region_count === 1 &&
    evidence.bound_to_current_video_card === true &&
    raw?.active_upload_state_present === true &&
    DOUYIN_UPLOAD_ACTIVITY_SIGNAL_KINDS.has(evidence.signal_kind);

  const signalValid = activeEnvelopeValid && (evidence.signal_kind === "PROGRESS_BAR"
    ? evidence.progress_bar_visible === true
    : (evidence.signal_kind === "UNIQUE_PERCENT"
      ? evidence.progress_value_count === 1 && progressPercent !== null
      : DOUYIN_UPLOAD_ACTIVITY_BOUND_STATUSES.has(evidence.bound_status)));
  if (!signalValid || raw?.progress_state_present !== true) {
    return {
      progress_state_present: false,
      active_upload_state_present: false,
      upload_progress_percent: null,
      upload_activity_ambiguous: rawActivityClaimed || isRecord(evidence)
    };
  }
  return {
    progress_state_present: true,
    active_upload_state_present: true,
    upload_progress_percent: evidence.signal_kind === "UNIQUE_PERCENT" ? progressPercent : null,
    upload_activity_ambiguous: false
  };
}

function normalizeUploadSurfaceActivity(raw, options) {
  if (!isRecord(raw)) return raw;
  return { ...raw, ...cleanStructuredUploadActivity(raw, options) };
}

function cleanUploadSurface(raw, fallbackUrl, { currentOperationPage = false } = {}) {
  if (!isRecord(raw)) return null;
  let pageUrl;
  try {
    pageUrl = new URL(typeof raw.page_url === "string" ? raw.page_url : fallbackUrl);
  } catch { return null; }
  if (pageUrl.origin !== ORIGIN || !["/creator-micro/content/upload", "/creator-micro/content/post/video"].some((prefix) => pageUrl.pathname.startsWith(prefix))) {
    return null;
  }
  const fileInputs = Number.isInteger(raw.video_file_inputs) && raw.video_file_inputs >= 0
    ? raw.video_file_inputs
    : null;
  const filesSelected = Number.isInteger(raw.video_files_selected) && raw.video_files_selected >= 0
    ? raw.video_files_selected
    : null;
  const uploadFailureRegionCount = Number.isInteger(raw.upload_failure_region_count) &&
      raw.upload_failure_region_count >= 0
    ? raw.upload_failure_region_count
    : null;
  const uploadActivity = cleanStructuredUploadActivity(raw, { currentOperationPage });
  const booleanKeys = [
    "compose_content_present", "cover_state_present", "submit_state_present", "progress_state_present",
    "active_upload_state_present", "work_marker_visible", "old_draft_prompt", "empty_uploader_marker",
    "upload_failure_visible", "login_blocked", "loading_or_error_visible"
  ];
  const booleansKnown = booleanKeys.every((key) => typeof raw[key] === "boolean");
  return {
    page_url: pageUrl.href,
    video_file_inputs: fileInputs,
    video_files_selected: filesSelected,
    compose_content_present: raw.compose_content_present === true,
    cover_state_present: raw.cover_state_present === true,
    submit_state_present: raw.submit_state_present === true,
    progress_state_present: uploadActivity.progress_state_present,
    active_upload_state_present: uploadActivity.active_upload_state_present,
    upload_progress_percent: uploadActivity.upload_progress_percent,
    upload_activity_ambiguous: uploadActivity.upload_activity_ambiguous,
    work_marker_visible: raw.work_marker_visible === true,
    old_draft_prompt:raw.old_draft_prompt===true,
    empty_uploader_marker: raw.empty_uploader_marker === true,
    upload_failure_visible: raw.upload_failure_visible === true,
    upload_failure_region_count: uploadFailureRegionCount,
    login_blocked: raw.login_blocked === true,
    loading_or_error_visible: raw.loading_or_error_visible === true,
    complete: fileInputs !== null && fileInputs > 0 && filesSelected !== null &&
      uploadFailureRegionCount !== null && booleansKnown
  };
}

function uploadSurfaceHasComposeEvidence(surface) {
  return Boolean(surface) && (
    (surface.video_files_selected ?? 0) > 0 ||
    surface.compose_content_present === true ||
    surface.cover_state_present === true ||
    surface.submit_state_present === true ||
    surface.progress_state_present === true ||
    surface.active_upload_state_present === true ||
    surface.upload_activity_ambiguous === true ||
    surface.work_marker_visible === true ||
    surface.old_draft_prompt === true ||
    surface.upload_failure_visible === true ||
    (surface.upload_failure_region_count ?? 0) > 0
  );
}

function pushScreenshotEvidence(digestTarget, evidenceTarget, shot) {
  if (!HEX64.test(shot?.sha256 ?? "")) return;
  digestTarget.push(shot.sha256);
  evidenceTarget.push(shot);
}

function uploadSurfaceInspectionState(surface) {
  if (!surface) return "INCOMPLETE";
  const remoteStateVisible = (surface.video_files_selected ?? 0) > 0 || surface.compose_content_present ||
    surface.cover_state_present || surface.submit_state_present || surface.progress_state_present ||
    surface.work_marker_visible || surface.old_draft_prompt===true;
  const explicitBlockedState = surface.login_blocked || surface.loading_or_error_visible ||
    surface.upload_activity_ambiguous === true;
  const cleanEmptyUploader = surface.complete === true && surface.video_files_selected === 0 &&
    surface.empty_uploader_marker === true && !remoteStateVisible && !explicitBlockedState;
  if (remoteStateVisible) return "REMOTE_EFFECT_PRESENT";
  if (explicitBlockedState) return "BLOCKED";
  if (cleanEmptyUploader) return "CLEAN_EMPTY";
  return "INCOMPLETE";
}

function observationNow(session) {
  const injected = typeof session.monotonicNow === "function" ? Number(session.monotonicNow()) : NaN;
  return Number.isFinite(injected) && injected >= 0 ? injected : performance.now();
}

function postSubmitReadBudget(session, timeoutMs, signal = null) {
  const started = observationNow(session), monotonicStarted = performance.now();
  let stopped = false;
  const expired = () => new Error("douyin post-submit read-only verification total deadline exceeded");
  const remaining = () => {
    signal?.throwIfAborted();
    const value = Math.floor(Math.min(timeoutMs - (observationNow(session) - started),
      timeoutMs - (performance.now() - monotonicStarted)));
    if (stopped || value <= 0) { stopped = true; throw expired(); }
    return value;
  };
  const budget = {
    remaining,
    stop() { stopped = true; },
    async run(operation) {
      const timeoutMs = remaining();
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => { stopped = true; reject(expired()); }, timeoutMs);
        });
        const result = await Promise.race([Promise.resolve().then(() => {
          remaining();
          return operation();
        }), timeout]);
        remaining();
        return result;
      } finally { clearTimeout(timer); }
    }
  };
  // All reads re-check the same stopped signal, including continuations of a
  // timed-out helper. Racing the whole helper alone would let it keep opening
  // pages or taking screenshots after its caller had already returned.
  const readSession = Object.create(session);
  for (const name of ["currentUrl", "visibleText", "accountIdentity", "managementRows", "evaluate", "wait", "screenshotEvidence"])
    if (typeof session[name] === "function") readSession[name] = (...args) => budget.run(() => session[name](...args));
  readSession.monotonicNow = () => observationNow(session);
  return { ...budget, readSession };
}

async function boundedReadCleanup(operation, timeoutMs) {
  let timer;
  try {
    await Promise.race([Promise.resolve().then(operation), new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  } catch { /* Preserve the observed platform result even if cleanup fails. */ }
  finally { clearTimeout(timer); }
}

async function waitForUploadSurfaceInspection(
  session,
  page,
  workText,
  fallbackUrl,
  { currentOperationPage = false } = {}
) {
  const timeoutMs = 20_000;
  const intervalMs = 1_000;
  const minimumStableSamples = 3;
  const minimumStableSpanMs = 2_000;
  if (typeof session.waitForDouyinUploadSurface === "function") {
    let raw;
    try {
      raw = await session.waitForDouyinUploadSurface(page, {
        workText,
        timeoutMs,
        intervalMs,
        currentOperationPage
      });
    } catch {
      // A failed read is still before file selection. Do not leak transport
      // errors (which may contain page text or credentials) into the receipt.
      return { surface: null, outcome: "READ_FAILED" };
    }
    if (!isRecord(raw) || !["REMOTE_EFFECT_PRESENT", "CLEAN_EMPTY_STABLE", "BLOCKED", "TIMEOUT", "READ_FAILED"].includes(raw.outcome)) {
      return { surface: null, outcome: 'READ_FAILED', readFailure: { stage: 'SURFACE_CONTRACT_MISMATCH', error_type: 'ContractMismatch', source_locations: [] } };
    }
    const surface = cleanUploadSurface(raw.surface, fallbackUrl, { currentOperationPage });
    const state = uploadSurfaceInspectionState(surface);
    const cleanStable = raw.outcome === "CLEAN_EMPTY_STABLE" && state === "CLEAN_EMPTY" &&
      Number.isInteger(raw.stableEmptySamples) && raw.stableEmptySamples >= minimumStableSamples &&
      Number.isInteger(raw.stableEmptySpanMs) && raw.stableEmptySpanMs >= minimumStableSpanMs;
    const positiveLatched = raw.outcome === "REMOTE_EFFECT_PRESENT" && state === "REMOTE_EFFECT_PRESENT";
    const blocked = raw.outcome === "BLOCKED" && state === "BLOCKED";
    if (!cleanStable && !positiveLatched && !blocked && !["TIMEOUT", "READ_FAILED"].includes(raw.outcome)) {
      return { surface, outcome: 'READ_FAILED', readFailure: { stage: 'SURFACE_CONTRACT_MISMATCH', error_type: 'ContractMismatch', source_locations: [] } };
    }
    return { surface, outcome: raw.outcome,...(raw.outcome==='READ_FAILED'?{readFailure:raw.readFailure}: {}) };
  }

  // Keep custom/test sessions compatible with the production observation
  // contract. A clean surface is not negative evidence until three identical
  // samples span at least two seconds; any positive evidence latches at once.
  const maxAttempts = Math.floor(timeoutMs / intervalMs) + 1;
  let latest = null;
  let stableEmptySamples = 0;
  let stableEmptyStartedAt = null;
  let stableEmptySignature = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      latest = cleanUploadSurface(
        await session.inspectDouyinUploadSurface(page, { workText, currentOperationPage }),
        fallbackUrl,
        { currentOperationPage }
      );
    } catch {
      return { surface: null, outcome: "READ_FAILED" };
    }
    const state = uploadSurfaceInspectionState(latest);
    if (state === "REMOTE_EFFECT_PRESENT" || state === "BLOCKED") {
      return { surface: latest, outcome: state };
    }
    if (state === "CLEAN_EMPTY") {
      const signature = JSON.stringify([
        latest.page_url, latest.video_file_inputs, latest.video_files_selected,
        latest.compose_content_present, latest.cover_state_present, latest.submit_state_present,
        latest.progress_state_present, latest.active_upload_state_present,
        latest.work_marker_visible, latest.empty_uploader_marker,
        latest.upload_failure_visible, latest.upload_failure_region_count,
        latest.login_blocked, latest.loading_or_error_visible
      ]);
      if (signature === stableEmptySignature) stableEmptySamples += 1;
      else {
        stableEmptySignature = signature;
        stableEmptySamples = 1;
        stableEmptyStartedAt = observationNow(session);
      }
      if (stableEmptySamples >= minimumStableSamples && observationNow(session) - stableEmptyStartedAt >= minimumStableSpanMs) {
        return { surface: latest, outcome: "CLEAN_EMPTY_STABLE" };
      }
    } else {
      stableEmptySamples = 0;
      stableEmptyStartedAt = null;
      stableEmptySignature = null;
    }
    if (attempt === maxAttempts - 1) break;
    if (typeof session.wait === "function") await session.wait(intervalMs);
    else await new Promise((resolvePromise) => setTimeout(resolvePromise, intervalMs));
  }
  return { surface: latest, outcome: "TIMEOUT" };
}

async function extractManagementSnapshot(session, page, expectedNeedle = null) {
  let raw;
  if (typeof session.managementRows === "function") raw = await session.managementRows(page, expectedNeedle);
  else if (typeof session.evaluate === "function") {
    raw = await session.evaluate(page, SEL.bind("management", () => {
      // Round 5 (B5): from the map, as written there.
      const css = (name) => __sel.css(name).join(","); // eslint-disable-line no-undef
      const listRootCss = css("list_root"), listBodyCss = css("list_body"), rowV2Css = css("row_v2_card");
      const titleCss = css("row_title_fallback"), descriptionCss = css("row_description_fallback");
      const privateMarkCss = css("row_private_mark_any"), pageErrorCss = css("page_error");
      const visible = (element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const classTokens = (node) => String(node?.className || "").split(/\s+/).filter(Boolean);
      const hasClassPrefix = (node, prefix) => classTokens(node).some((name) => name.startsWith(prefix));
      const v2Shells = Array.from(document.querySelectorAll(listRootCss))
        .filter(visible).filter((node) => hasClassPrefix(node, "manage-v2-list-"));
      const v2Bodies = v2Shells.flatMap((shell) => Array.from(shell.querySelectorAll(listBodyCss))
        .filter(visible)
        .filter((node) => {
          if (!hasClassPrefix(node, "content-body-")) return false;
          const directParent = node.parentElement;
          if (directParent?.parentElement === shell && visible(directParent) && hasClassPrefix(directParent, "list-scroll-")) {
            return true;
          }
          const wrapper = directParent;
          const scroll = wrapper?.parentElement;
          if (!wrapper || !scroll || scroll.parentElement !== shell ||
              String(wrapper.tagName || "").toUpperCase() !== "DIV" || !visible(wrapper) ||
              classTokens(wrapper).length !== 0 || !wrapper.attributes || wrapper.attributes.length !== 0 ||
              !visible(scroll) || !hasClassPrefix(scroll, "list-scroll-")) return false;
          const visibleScrollChildren = Array.from(scroll.children || []).filter(visible);
          return visibleScrollChildren.length === 1 && visibleScrollChildren[0] === wrapper;
        }));
      const v2ListRoot = v2Shells.length === 1 && v2Bodies.length === 1 ? v2Bodies[0] : null;
      const selectors = css("row_fallbacks").split(",");
      const nodes = [];
      if (v2ListRoot) {
        for (const node of v2ListRoot.querySelectorAll(rowV2Css)) {
          if (visible(node) && hasClassPrefix(node, "video-card-v2-") && !nodes.includes(node)) nodes.push(node);
        }
      } else {
        for (const selector of selectors) {
          for (const node of document.querySelectorAll(selector)) if (visible(node) && !nodes.includes(node)) nodes.push(node);
          if (nodes.length) break;
        }
      }
      const leafNodes = v2ListRoot
        ? nodes.filter((candidate) => !nodes.some((other) => other !== candidate && other.contains(candidate)))
        : nodes.filter((candidate) => !nodes.some((other) => other !== candidate && candidate.contains(other)));
      const bodyText = String(document.body?.innerText || document.body?.textContent || "").replace(/\s+/g, " ").trim();
      const emptyCandidates = Array.from(document.querySelectorAll(css("empty_candidates"))).filter(visible);
      const emptyTextPattern = /暂无作品|暂无内容|暂无视频|暂无数据|空列表|还没有作品|还没有发布|暂无发布内容/;
      const authoritativeEmptyMarker = (node) => {
        const markers = [node.getAttribute?.("data-e2e"), node.getAttribute?.("data-testid")]
          .map((value) => String(value || "").toLowerCase()).filter(Boolean);
        const exactEmptyMarker = /^(?:content|work|video|post|manage)(?:[-_]?list)?[-_]empty(?:[-_]?state)?$/i;
        if (markers.some((marker) => exactEmptyMarker.test(marker)) && !leafNodes.some((row) => row.contains(node))) return true;
        const classes = classTokens(node);
        return !leafNodes.some((row) => row.contains(node)) && classes.some((name) => exactEmptyMarker.test(name));
      };
      const emptyNodes = emptyCandidates.filter(authoritativeEmptyMarker);
      const authoritativeListRoot = (node) => {
        const markers = [node.getAttribute?.("data-e2e"), node.getAttribute?.("data-testid")]
          .map((value) => String(value || "")).filter(Boolean);
        if (markers.some((marker) => /^(?:post|video|manage|work|content)(?:[-_]?list)$/i.test(marker))) return true;
        const classes = classTokens(node);
        return classes.some((name) => /^(?:post|video|manage|work|content)(?:-|_)?list$/i.test(name));
      };
      const listContainers = Array.from(document.querySelectorAll(css("list_containers"))).filter(visible).filter(authoritativeListRoot)
        .filter((node) => !nodes.includes(node));
      const uniqueListContainers = [...new Set(listContainers)];
      const listRoots = uniqueListContainers.filter((candidate) =>
        !uniqueListContainers.some((other) => other !== candidate && candidate.contains(other))
      );
      const listRoot = v2ListRoot || (v2Shells.length === 0 && listRoots.length === 1 ? listRoots[0] : null);
      const allV2Cards = Array.from(document.querySelectorAll(rowV2Css))
        .filter(visible).filter((node) => hasClassPrefix(node, "video-card-v2-"));
      const v2CardsScoped = !v2ListRoot || (allV2Cards.length === leafNodes.length && allV2Cards.every((node) => v2ListRoot.contains(node)));
      const rowsScopedToList = listRoot !== null && v2CardsScoped && leafNodes.every((node) => listRoot.contains(node));
      const ambiguousEmptyVisible = listRoot !== null && emptyCandidates.some((node) =>
        listRoot.contains(node) && !authoritativeEmptyMarker(node)
      );
      const emptyScopedToList = listRoot !== null && emptyNodes.length > 0 &&
        emptyNodes.every((node) => listRoot.contains(node)) && !ambiguousEmptyVisible;
      const scopedNodes = rowsScopedToList ? leafNodes : [];
      const scopedEmptyNodes = emptyScopedToList ? emptyNodes : [];
      const rows = scopedNodes.slice(0, 100).map((node, index) => {
        const text = String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
        const titleNode = node.querySelector(titleCss);
        const descriptionNode = node.querySelector(descriptionCss);
        const link = node.querySelector('a[href]');
        const href = link?.getAttribute("href") || "";
        const image = node.querySelector("img");
        return {
          rowKey: node.getAttribute("data-id") || node.id || href.split("?")[0] || `row-${index + 1}`,
          title: String(titleNode?.textContent || "").replace(/\s+/g, " ").trim(),
          description: String(descriptionNode?.textContent || text).replace(/\s+/g, " ").trim(),
          statusText: (text.match(/审核中|处理中|待审核|原创审核中|已发布|审核未通过|发布失败|已下架|草稿/) || [""])[0],
          publishedAtText: (text.match(/(?:今天\s*)?\d{1,2}:\d{2}|\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2})?|\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?/) || [""])[0],
          thumbnailPresent: Boolean(image && (image.currentSrc || image.getAttribute("src"))),
          hrefPath: href.split("?")[0],
          // The row's own privacy label (an exact leaf), never a caption word.
          ...((labels => labels.length === 1 ? { privacyText: labels[0] } : {})([...new Set(Array.from(node.querySelectorAll(privateMarkCss)).filter(leaf => Array.from(leaf.children).every(child => !String(child.textContent || "").trim()) && leaf.getClientRects().length > 0 && getComputedStyle(leaf).visibility !== "hidden" && /^(?:仅自己可见|私密|好友可见)$/.test(String(leaf.textContent || "").trim())).map(leaf => String(leaf.textContent).trim()))]))
        };
      });
      const rowDomMounted = rows.some((row) => row.hrefPath || row.thumbnailPresent || row.statusText ||
        row.publishedAtText || (!/^row-\d+$/.test(row.rowKey) && (row.title || row.description)));
      const listSurfaceText = String(listRoot?.innerText || listRoot?.textContent || "").replace(/\s+/g, " ").trim();
      const emptyStateVisible = scopedEmptyNodes.some((node) =>
        emptyTextPattern.test(String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim())
      );
      const loginBlocked = /验证码登录|手机号登录|请登录|扫码登录/.test(bodyText);
      const operatorBlocked = /暂无发布权限|无发布权限|没有发布权限|不是该账号运营者|权限不足/.test(bodyText);
      const errorVisible = /网络异常|系统繁忙|加载失败|请求失败|服务异常|页面不存在/.test(listSurfaceText) ||
        Array.from(document.querySelectorAll(pageErrorCss))
          .filter(visible).some((node) => /网络异常|系统繁忙|加载失败|请求失败|服务异常|页面不存在/.test(String(node.innerText || node.textContent || "")));
      const evidenceConflict = (rowDomMounted && emptyStateVisible) || ambiguousEmptyVisible ||
        (listRoot !== null && leafNodes.length > 0 && !rowsScopedToList);
      return {
        rowLevel: true,
        listRootVerified: listRoot !== null,
        rowsScopedToList: rowsScopedToList && !evidenceConflict,
        emptyScopedToList: emptyScopedToList && !evidenceConflict,
        listReady: !loginBlocked && !operatorBlocked && !errorVisible && listRoot !== null && !evidenceConflict,
        rowDomMounted,
        emptyStateVisible,
        loginBlocked,
        operatorBlocked,
        errorVisible,
        loadingVisible: /(?:^|\s)(?:加载中|正在加载|数据加载中)(?:…|\.\.\.|\s|$)/.test(listSurfaceText),
        raw_visible_row_count: scopedNodes.length,
        rows_truncated: scopedNodes.length > 100,
        rows
      };
    }));
  } else throw new Error("douyin session requires managementRows or evaluate capability");
  const wrapper = Array.isArray(raw) ? { rowLevel: true, rows: raw } : raw;
  if (!isRecord(wrapper) || wrapper.rowLevel !== true || !Array.isArray(wrapper.rows)) {
    throw new Error("douyin management page did not provide row-level evidence");
  }
  return {
    rows: wrapper.rows.slice(0, 100).map(cleanRow),
    rawVisibleRowCount: Number.isInteger(wrapper.raw_visible_row_count) ? wrapper.raw_visible_row_count : null,
    rowsTruncated: wrapper.rows_truncated === true,
    listRootVerified: wrapper.listRootVerified === true,
    rowsScopedToList: wrapper.rowsScopedToList === true,
    emptyScopedToList: wrapper.emptyScopedToList === true,
    listReady: wrapper.listReady === true,
    rowDomMounted: wrapper.rowDomMounted === true,
    emptyStateVisible: wrapper.emptyStateVisible === true,
    loginBlocked: wrapper.loginBlocked === true,
    operatorBlocked: wrapper.operatorBlocked === true,
    errorVisible: wrapper.errorVisible === true,
    loadingVisible: wrapper.loadingVisible === true || wrapper.loadingOrErrorVisible === true && wrapper.errorVisible !== true,
    filterQueryBound: wrapper.filter_query_bound === true,
    appliedFilterQuery: normalize(wrapper.applied_filter_query, 300),
    filteredResultsExhausted: wrapper.filtered_results_exhausted === true,
    filteredEmptyStateVisible: wrapper.filtered_empty_state_visible === true,
    totalWorkCount: Number.isInteger(wrapper.total_work_count) && wrapper.total_work_count >= 0
      ? wrapper.total_work_count
      : null,
    readinessKnown: [
      "listRootVerified", "rowsScopedToList", "emptyScopedToList", "listReady",
      "rowDomMounted", "emptyStateVisible", "loginBlocked", "operatorBlocked", "errorVisible", "loadingVisible"
    ]
      .every((key) => typeof wrapper[key] === "boolean") &&
      Number.isInteger(wrapper.raw_visible_row_count) && typeof wrapper.rows_truncated === "boolean"
  };
}

async function extractManagementRows(session, page) {
  return (await extractManagementSnapshot(session, page)).rows;
}

function managementRowsSignature(rows) {
  return JSON.stringify(rows.map((row) => [
    row.rowKey, row.title, row.description, row.statusText,
    row.publishedAtText, row.thumbnailPresent, row.hrefPath
  ]));
}

async function waitForManagementInspection(session, page, matchRow, {
  recoveryInspection = false,
  expectedNeedle = null,
  timeoutMs = 20_000,
} = {}) {
  const deadline = observationNow(session) + timeoutMs;
  const intervalMs = 1_000;
  const minimumStableSamples = 3;
  const minimumStableSpanMs = 2_000;
  const maxAttempts = Math.floor(timeoutMs / intervalMs) + 1;
  let latest = null;
  let priorNegativeSignature = null;
  let stableNegativeReads = 0;
  let stableNegativeStartedAt = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0 && observationNow(session) >= deadline) break;
    latest = await extractManagementSnapshot(session, page, expectedNeedle);
    const matchingRows = latest.rows.filter(matchRow);
    latest.matchingRowCount = matchingRows.length;

    // A matching row is positive remote-effect evidence. Latch it immediately
    // so a later SPA re-render cannot erase a real observed result.
    if (matchingRows.length > 0 && latest.readinessKnown && latest.listRootVerified && latest.rowsScopedToList) {
      return {
        ...latest, complete: true, matchingRowLatched: true,
        proofKind: "MATCH_LATCHED", sampleCount: attempt + 1, stableSpanMs: 0
      };
    }

    // Login and explicit error surfaces are conclusive blocked states, never
    // negative proof. readCreatorWithPages clears operatorVerified for them,
    // so they cannot participate in NO_VISIBLE_REMOTE_RESULT.
    if (latest.readinessKnown && (latest.loginBlocked || latest.operatorBlocked || latest.errorVisible)) {
      return {
        ...latest, complete: true, matchingRowLatched: false,
        proofKind: "BLOCKED", sampleCount: attempt + 1, stableSpanMs: 0
      };
    }

    let negativeSignature = null;
    const mountedRowsComplete = latest.rowsTruncated === false && latest.rawVisibleRowCount === latest.rows.length;
    const filteredCensusComplete = recoveryInspection && mountedRowsComplete && latest.filterQueryBound &&
      latest.filteredResultsExhausted;
    if (latest.readinessKnown && filteredCensusComplete && latest.listReady && latest.listRootVerified &&
        !latest.loadingVisible && latest.filteredEmptyStateVisible && !latest.rowDomMounted && latest.rows.length === 0) {
      negativeSignature = "filtered-explicit-empty";
    } else if (latest.readinessKnown && filteredCensusComplete && latest.listReady && latest.listRootVerified &&
        latest.rowsScopedToList && !latest.loadingVisible && !latest.filteredEmptyStateVisible &&
        latest.rowDomMounted && latest.rows.length > 0) {
      negativeSignature = `filtered-stable-rows:${managementRowsSignature(latest.rows)}`;
    } else if (!recoveryInspection && latest.readinessKnown && mountedRowsComplete && latest.listReady &&
        latest.listRootVerified && latest.emptyScopedToList && !latest.loadingVisible &&
        latest.emptyStateVisible && !latest.rowDomMounted && latest.rows.length === 0) {
      negativeSignature = "visible-explicit-empty";
    } else if (!recoveryInspection && latest.readinessKnown && mountedRowsComplete && latest.listReady &&
        latest.listRootVerified && latest.rowsScopedToList && !latest.loadingVisible &&
        !latest.emptyStateVisible && latest.rowDomMounted && latest.rows.length > 0) {
      negativeSignature = `visible-stable-rows:${managementRowsSignature(latest.rows)}`;
    }

    if (negativeSignature !== null) {
      if (negativeSignature === priorNegativeSignature) {
        stableNegativeReads += 1;
      } else {
        priorNegativeSignature = negativeSignature;
        stableNegativeReads = 1;
        stableNegativeStartedAt = observationNow(session);
      }
      const stableSpanMs = observationNow(session) - stableNegativeStartedAt;
      if (stableNegativeReads >= minimumStableSamples && stableSpanMs >= minimumStableSpanMs) {
        return {
          ...latest,
          complete: true,
          matchingRowLatched: false,
          proofKind: negativeSignature === "filtered-explicit-empty"
            ? "FILTERED_EMPTY_STABLE"
            : (negativeSignature.startsWith("filtered-stable-rows:")
                ? "FILTERED_NON_TARGET_ROWS_EXHAUSTED_STABLE"
                : (negativeSignature === "visible-explicit-empty"
                    ? "EXPLICIT_EMPTY_STABLE"
                    : "NON_TARGET_ROWS_STABLE")),
          sampleCount: stableNegativeReads,
          stableSpanMs
        };
      }
    } else {
      priorNegativeSignature = null;
      stableNegativeReads = 0;
      stableNegativeStartedAt = null;
    }

    if (attempt === maxAttempts - 1) break;
    if (typeof session.wait === "function") await session.wait(intervalMs);
    else await new Promise((resolvePromise) => setTimeout(resolvePromise, intervalMs));
  }

  return {
    ...(latest ?? {
      rows: [], rowDomMounted: false, emptyStateVisible: false,
      listRootVerified: false, rowsScopedToList: false, emptyScopedToList: false, listReady: false,
      loginBlocked: false, operatorBlocked: false, errorVisible: false, loadingVisible: false, readinessKnown: false
    }),
    complete: false,
    matchingRowLatched: false,
    proofKind: "UNKNOWN",
    sampleCount: maxAttempts,
    stableSpanMs: 0
  };
}

// Round 9 (B1): list-read completeness, huizuo-list-read.v1 (defined in
// ./list-read.js). Built here so a signed Douyin bundle needs no new shared
// module. Additive evidence only: it is derived from the proofs the reader above
// already verified and never changes a found / duplicate / negative decision.
function listReadRecord(complete, method, itemsSeen, matches, reason = null) {
  const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  return Object.freeze({
    schema_version: "huizuo-list-read.v1", complete: complete === true, method,
    range: "ALL", // Review fix: the list this platform reads covers all of the account's posts (see INTERFACE v2.3 §8).
    items_seen: count(itemsSeen), matches: count(matches),
    ...(complete === true ? {} : { reason: typeof reason === "string" && reason ? reason : "READ_FAILED" })
  });
}

function attachListRead(error, value) {
  try {
    if (error && typeof error === "object" && Object.isExtensible(error) && !Object.hasOwn(error, "list_read")) {
      Object.defineProperty(error, "list_read", { value, enumerable: false, writable: false, configurable: false });
    }
  } catch {}
  return error;
}

function readFailureReason(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  const message = String(error?.message ?? "");
  if (/IDENTITY_UNVERIFIED|SESSION_UNVERIFIED/.test(code)) return "ACCOUNT_UNVERIFIED";
  if (/origin drift/.test(message)) return "PAGE_CHANGED";
  if (error?.name === "TimeoutError" || /timed out|deadline exceeded/i.test(message)) return "TIMEOUT";
  return "READ_FAILED";
}

// Unfiltered (FULL_LIST): complete only on a stable explicit-empty list, or when
// the platform's own total equals the stable mounted rows (the list end).
// Filtered (SEARCH, recovery): complete only on a stable filtered result whose
// exact search binding and end marker the reader verified (filtered exhausted).
// A latched match is complete only with that same exhaustion and exactly one match.
// Review fix (round 9): a complete list proves nothing about a post unless it is the
// verified account's list and, for a search, the search words are part of the work's own
// match text (a hashtag search can miss a post whose description changed).
function douyinReadScope(record, { loginBlocked, identityCheckPerformed, idMatch, sessionVerified, operatorVerified, searchBound }) {
  // A filtered empty is SCOPE_UNVERIFIED (live finding 1); a more specific reason below still wins.
  if (record?.complete !== true && record?.reason !== "SCOPE_UNVERIFIED") return record;
  const downgrade = (reason) => listReadRecord(false, record.method, record.items_seen, record.matches, reason);
  // Round 9 (B1) test follow-up: login text on either page always blocks completeness (the
  // legacy sessionVerified reads only the home page), and an ID mismatch is reported as
  // ACCOUNT_UNVERIFIED even though the legacy sessionVerified also folds idMatch in.
  if (loginBlocked === true) return downgrade("LOGIN_PROMPT");
  if (identityCheckPerformed === true && idMatch !== true) return downgrade("ACCOUNT_UNVERIFIED");
  if (sessionVerified !== true) return downgrade("LOGIN_PROMPT");
  if (operatorVerified !== true) return downgrade("BLOCKED_UI");
  if (searchBound !== true) return downgrade("FILTER_NOT_APPLIED");
  return record;
}

function douyinListRead(snapshot, { recoveryInspection = false, filterUnexhausted = false, matches = 0 } = {}) {
  const method = recoveryInspection ? "SEARCH" : "FULL_LIST";
  const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  const itemsSeen = rows.length;
  const done = () => listReadRecord(true, method, itemsSeen, matches);
  const incomplete = (reason) => listReadRecord(false, method, itemsSeen, matches, reason);
  if (!snapshot) return incomplete("READ_FAILED");
  if (snapshot.loginBlocked === true) return incomplete("LOGIN_PROMPT");
  if (snapshot.operatorBlocked === true) return incomplete("BLOCKED_UI");
  if (snapshot.errorVisible === true) return incomplete("PAGE_ERROR");
  if (snapshot.readinessKnown !== true || snapshot.listRootVerified !== true) return incomplete("AMBIGUOUS_PAGE");
  if (snapshot.rowsTruncated === true || snapshot.rawVisibleRowCount !== itemsSeen) return incomplete("ROWS_TRUNCATED");
  if (recoveryInspection && filterUnexhausted) return incomplete("LIST_NOT_EXHAUSTED");
  const listEndReached = Number.isSafeInteger(snapshot.totalWorkCount) && snapshot.totalWorkCount === itemsSeen;
  switch (snapshot.proofKind) {
    case "FILTERED_EMPTY_STABLE":
    case "FILTERED_NON_TARGET_ROWS_EXHAUSTED_STABLE":
      // Live smoke (14 Oct, dev-r10a finding 1): Douyin's search answered 没有相关作品 for a
      // private, just-posted video the unfiltered list showed. A search that finds nothing
      // therefore never proves "not there": its scope (private / processing posts) is unverified.
      return recoveryInspection ? incomplete("SCOPE_UNVERIFIED") : incomplete("AMBIGUOUS_PAGE");
    case "EXPLICIT_EMPTY_STABLE":
      return recoveryInspection ? incomplete("AMBIGUOUS_PAGE") : done();
    case "NON_TARGET_ROWS_STABLE":
      if (recoveryInspection) return incomplete("AMBIGUOUS_PAGE");
      return listEndReached ? done() : incomplete("LIST_NOT_EXHAUSTED");
    case "MATCH_LATCHED": {
      const exhausted = recoveryInspection
        ? snapshot.filterQueryBound === true && snapshot.filteredResultsExhausted === true
        : listEndReached;
      if (!exhausted) return incomplete("LIST_NOT_EXHAUSTED");
      return matches === 1 ? done() : incomplete("NO_STABLE_PROOF");
    }
    default:
      if (snapshot.loadingVisible === true) return incomplete("LIST_NOT_EXHAUSTED");
      if (snapshot.rowsScopedToList !== true && snapshot.emptyScopedToList !== true) return incomplete("AMBIGUOUS_PAGE");
      if (recoveryInspection && !(snapshot.filterQueryBound === true && snapshot.filteredResultsExhausted === true)) {
        return incomplete("LIST_NOT_EXHAUSTED");
      }
      return incomplete("TIMEOUT");
  }
}

async function waitVisible(session, page, predicate, label, timeoutMs = 90_000) {
  const deadline = observationNow(session) + timeoutMs;
  let text = "";
  for (let attempt = 0; attempt <= Math.ceil(timeoutMs / 500); attempt += 1) {
    if (attempt > 0 && observationNow(session) >= deadline) break;
    text = normalize(await session.visibleText(page), 20_000);
    if (predicate(text)) return text;
    const remaining = Math.min(500, deadline - observationNow(session));
    if (remaining <= 0) break;
    if (typeof session.wait === "function") await session.wait(remaining);
    else await new Promise((resolvePromise) => setTimeout(resolvePromise, remaining));
  }
  throw new Error(`${label} timed out`);
}

export async function waitForDouyinCoverQuality(session,page) {
  let pass=0,problem=0;
  for(let i=0;i<180;i++) {
    const text=normalize(await session.visibleText(page),20000);
    const main=text.includes('竖封面3:4')&&text.includes('横封面4:3');
    pass=main&&coverQualityAcceptable(text)?pass+1:0;
    // Round 2 (live, 13 Oct 2026): while a new check runs (封面检测中 / 检测中N%),
    // the panel still shows the previous result; that is not a fresh problem.
    const checking=/封面检测中|检测中\s*\d{1,3}%/.test(text);
    problem=main&&!checking&&COVER_PROBLEM.test(text)?problem+1:0;
    if(pass>=2)return text;
    // Done briefly leaves the old missing-cover warning mounted. It is not
    // a terminal rejection until it persists across fresh observations.
    if(problem>=4)throw new Error('douyin dual-cover quality problem persisted');
    if(i<179)await session.wait(500);
  }
  throw new Error('douyin dual-cover quality result timed out');
}

function structuredUploadFailureOutcome(surface) {
  if (!isRecord(surface) || typeof surface.upload_failure_visible !== "boolean" ||
      !Number.isInteger(surface.upload_failure_region_count) || surface.upload_failure_region_count < 0) {
    throw new Error("douyin structured upload-failure inspection was unavailable");
  }
  if (surface.upload_failure_visible !== (surface.upload_failure_region_count === 1) ||
      surface.upload_failure_region_count > 1) {
    return "UPLOAD_FAILURE_EVIDENCE_AMBIGUOUS";
  }
  return surface.upload_failure_visible ? "PLATFORM_UPLOAD_FAILURE" : null;
}

function platformUploadFailureError(outcome, stage = "COMPOSE_READY") {
  const failureMarker = outcome === "PLATFORM_UPLOAD_FAILURE"
    ? "UPLOAD_FAILED_REUPLOAD_VISIBLE"
    : "UPLOAD_FAILURE_REGION_AMBIGUOUS";
  return uncertain(
    "DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN",
    outcome === "PLATFORM_UPLOAD_FAILURE"
      ? "douyin upload region explicitly displayed upload failure; automatic retry was not performed"
      : "douyin upload failure evidence was ambiguous; automatic retry was not performed",
    {
      schema_version: "douyin-upload-diagnostic.v1",
      stage,
      kind: "PLATFORM_UPLOAD_FAILURE",
      failure_marker: failureMarker
    }
  );
}

function boundedDiagnosticCount(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : -1;
}

function composeReadinessDiagnostic(surface, editor, observationCount) {
  let videoFileInputCount = boundedDiagnosticCount(surface?.video_file_inputs, 64);
  let selectedVideoFileCount = boundedDiagnosticCount(surface?.video_files_selected, 16);
  if (videoFileInputCount < 0 ||
      (videoFileInputCount === 0 && selectedVideoFileCount !== 0)) {
    videoFileInputCount = -1;
    selectedVideoFileCount = -1;
  }

  let editorCandidateCount = boundedDiagnosticCount(editor?.candidateCount, 64);
  let visibleEditorCandidateCount = boundedDiagnosticCount(editor?.visibleCandidateCount, 64);
  let editorAccepted = editor?.accepted === true;
  if (editorCandidateCount < 0 || visibleEditorCandidateCount < 0 ||
      visibleEditorCandidateCount > editorCandidateCount ||
      editorAccepted !== (visibleEditorCandidateCount === 1)) {
    editorCandidateCount = -1;
    visibleEditorCandidateCount = -1;
    editorAccepted = false;
  }

  return {
    schema_version: "douyin-upload-diagnostic.v1",
    stage: "COMPOSE_READY",
    kind: "COMPOSE_READINESS",
    observation_count: boundedDiagnosticCount(observationCount, 256),
    video_file_input_count: videoFileInputCount,
    selected_video_file_count: selectedVideoFileCount,
    editor_candidate_count: editorCandidateCount,
    visible_editor_candidate_count: visibleEditorCandidateCount,
    editor_accepted: editorAccepted,
    compose_content_present: surface?.compose_content_present === true,
    cover_state_present: surface?.cover_state_present === true,
    submit_state_present: surface?.submit_state_present === true,
    progress_state_present: surface?.progress_state_present === true,
    active_upload_state_present: surface?.active_upload_state_present === true,
    upload_activity_ambiguous: surface?.upload_activity_ambiguous === true,
    work_marker_visible: surface?.work_marker_visible === true,
    empty_uploader_marker: surface?.empty_uploader_marker === true,
    login_blocked: surface?.login_blocked === true,
    loading_or_error_visible: surface?.loading_or_error_visible === true,
    upload_failure_visible: surface?.upload_failure_visible === true,
    upload_failure_region_count: boundedDiagnosticCount(surface?.upload_failure_region_count, 64)
  };
}

/**
 * Fix (0.8.149): the bounded window used while the compose surface reports an
 * ambiguous upload activity. A sealed video already bound to the compose input
 * can legitimately stay ambiguous while the platform accepts/encodes it (no
 * progress percent painted yet, no failure evidence). In that case wait up to
 * the normal 120s stall lease; without a confirmed file binding keep the
 * strict 15s abort so an unselected/empty upload cannot hang the stage.
 */
export function resolveAmbiguousUploadWindowMs(fileBoundConfirmed, stallTimeoutMs = COMPOSE_UPLOAD_STALL_TIMEOUT_MS) {
  return fileBoundConfirmed === true ? stallTimeoutMs : 15_000;
}

const COMPOSE_UPLOAD_STALL_TIMEOUT_MS = 120_000;
const COMPOSE_TOTAL_HARD_TIMEOUT_MS = 15 * 60_000;

async function waitForComposeOutcome(
  session,
  page,
  workText,
  stallTimeoutMs = COMPOSE_UPLOAD_STALL_TIMEOUT_MS,
  hardTimeoutMs = COMPOSE_TOTAL_HARD_TIMEOUT_MS,
  { currentOperationPage = false, fileBoundConfirmed = false } = {}
) {
  const startedAt = observationNow(session);
  const minimumStableSamples = 3;
  const minimumStableSpanMs = 2_000;
  let readySamples = 0;
  let readyStartedAt = null;
  let readySignature = null;
  let unresolvedEditorStartedAt = null;
  let latestEditor = null;
  let latestSurface = null;
  let observationCount = 0;
  let highestProgressPercent = null;
  let progressLeaseStartedAt = startedAt;
  let ambiguousActivityStartedAt = null;
  while (true) {
    const beforeObservation = observationNow(session);
    if (beforeObservation - startedAt >= hardTimeoutMs) {
      return {
        outcome: "COMPOSE_STATUS_UNRESOLVED",
        timeoutReason: "TOTAL_HARD_TIMEOUT",
        surface: latestSurface,
        editor: latestEditor,
        diagnostic: composeReadinessDiagnostic(latestSurface, latestEditor, observationCount)
      };
    }
    if (latestSurface?.active_upload_state_present === true &&
        beforeObservation - progressLeaseStartedAt >= stallTimeoutMs) {
      return {
        outcome: "COMPOSE_STATUS_UNRESOLVED",
        timeoutReason: "UPLOAD_PROGRESS_STALLED",
        surface: latestSurface,
        editor: latestEditor,
        diagnostic: composeReadinessDiagnostic(latestSurface, latestEditor, observationCount)
      };
    }
    const surface = normalizeUploadSurfaceActivity(
      await session.inspectDouyinUploadSurface(page, { workText, currentOperationPage }),
      { currentOperationPage }
    );
    latestSurface = surface;
    observationCount += 1;
    const observedAt = observationNow(session);
    if (observedAt - startedAt >= hardTimeoutMs) {
      return {
        outcome: "COMPOSE_STATUS_UNRESOLVED",
        timeoutReason: "TOTAL_HARD_TIMEOUT",
        surface: latestSurface,
        editor: latestEditor,
        diagnostic: composeReadinessDiagnostic(latestSurface, latestEditor, observationCount)
      };
    }
    const failureOutcome = structuredUploadFailureOutcome(surface);
    if (failureOutcome !== null) return { outcome: failureOutcome, surface };
    if (surface.upload_activity_ambiguous === true) {
      if(ambiguousActivityStartedAt===null)ambiguousActivityStartedAt=observedAt;
      readySamples=0;readyStartedAt=null;readySignature=null;unresolvedEditorStartedAt=null;
      const ambiguousWindowMs = resolveAmbiguousUploadWindowMs(fileBoundConfirmed, stallTimeoutMs);
      if(observedAt-ambiguousActivityStartedAt<ambiguousWindowMs) {
        if(typeof session.wait==='function')await session.wait(500);
        else await new Promise(resolvePromise=>setTimeout(resolvePromise,500));
        continue;
      }
      return {
        outcome: "COMPOSE_STATUS_UNRESOLVED",
        timeoutReason: "UPLOAD_ACTIVITY_EVIDENCE_AMBIGUOUS",
        surface,
        editor: latestEditor,
        diagnostic: composeReadinessDiagnostic(surface, latestEditor, observationCount)
      };
    }
    ambiguousActivityStartedAt=null;
    const progressPercent = Number.isInteger(surface.upload_progress_percent) &&
        surface.upload_progress_percent >= 0 && surface.upload_progress_percent <= 100
      ? surface.upload_progress_percent
      : null;
    if (surface.active_upload_state_present === true && progressPercent !== null &&
        (highestProgressPercent === null || progressPercent > highestProgressPercent)) {
      highestProgressPercent = progressPercent;
      progressLeaseStartedAt = observedAt;
    }
    // Keep a bounded rendered-page read in this stage so a broken compose
    // surface is still classified before any mutation.  Its contents are not a
    // readiness gate: in particular, no cover wording is required here.
    normalize(await session.visibleText(page), 20_000);
    // Caption readiness and cover binding are independent compose stages.  An
    // empty/new Douyin compose can expose the editor before it paints any of
    // the legacy cover-shell labels, so cover text must not gate the first copy
    // mutation (or the later cover upload that would make those labels true).
    const editor = await captionReadSnapshot(session, page);
    latestEditor = editor;
    const ready = editor.accepted === true && surface.active_upload_state_present !== true;
    if (ready) {
      const signature = JSON.stringify([
        surface.page_url ?? null,
        editor.candidateCount,
        editor.visibleCandidateCount
      ]);
      if (signature === readySignature) readySamples += 1;
      else {
        readySignature = signature;
        readySamples = 1;
        readyStartedAt = observationNow(session);
      }
      const stableSpanMs = observationNow(session) - readyStartedAt;
      if (readySamples >= minimumStableSamples && stableSpanMs >= minimumStableSpanMs) {
        return { outcome: "COMPOSE_READY", surface, editor, sampleCount: readySamples, stableSpanMs };
      }
      unresolvedEditorStartedAt = null;
    } else {
      readySamples = 0;
      readyStartedAt = null;
      readySignature = null;
      if (surface.active_upload_state_present !== true && editor.accepted !== true) {
        if (unresolvedEditorStartedAt === null) unresolvedEditorStartedAt = observationNow(session);
        if (observationNow(session) - unresolvedEditorStartedAt >= minimumStableSpanMs) {
          return {
            outcome: "COMPOSE_EDITOR_UNRESOLVED",
            surface,
            editor,
            stableSpanMs: observationNow(session) - unresolvedEditorStartedAt
          };
        }
      } else {
        unresolvedEditorStartedAt = null;
      }
    }
    const afterObservation = observationNow(session);
    const remainingHardMs = hardTimeoutMs - (afterObservation - startedAt);
    const remainingLeaseMs = surface.active_upload_state_present === true
      ? stallTimeoutMs - (afterObservation - progressLeaseStartedAt)
      : Number.POSITIVE_INFINITY;
    const waitMs = Math.min(500, remainingHardMs, remainingLeaseMs);
    if (waitMs <= 0) continue;
    if (typeof session.wait === "function") await session.wait(waitMs);
    else await new Promise((resolvePromise) => setTimeout(resolvePromise, waitMs));
  }
}

async function captionReadSnapshot(session, page) {
  const observed = await session.readEditorSnapshot(page, CAPTION_SELECTOR, {
    semanticRole: "DOUYIN_CAPTION"
  });
  return {
    accepted: observed?.accepted === true,
    text: typeof observed?.text === "string" ? observed.text : "",
    candidateCount: Number.isInteger(observed?.candidate_count) ? observed.candidate_count : -1,
    visibleCandidateCount: Number.isInteger(observed?.visible_candidate_count) ? observed.visible_candidate_count : -1,
    readErrorCode: typeof observed?.read_error_code === "string" ? observed.read_error_code : null
  };
}

async function waitForCaptionEditor(session, page, { maxAttempts = 12 } = {}) {
  let latest = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    latest = await captionReadSnapshot(session, page);
    if (latest.accepted) return latest;
    if (attempt < maxAttempts - 1) {
      if (typeof session.wait === "function") await session.wait(120);
      else await new Promise((resolvePromise) => setTimeout(resolvePromise, 120));
    }
  }
  return latest ?? {
    accepted: false,
    text: "",
    candidateCount: -1,
    visibleCandidateCount: -1,
    readErrorCode: "EDITOR_NOT_READ"
  };
}

async function stableCaptionReadback(session, page, { maxAttempts = 8, stableSamples = 3 } = {}) {
  let previous = null;
  let stableReadCount = 0;
  let latest = {
    accepted: false,
    text: "",
    candidateCount: -1,
    visibleCandidateCount: -1,
    readErrorCode: "EDITOR_NOT_READ",
    stableReadCount: 0,
    stable: false
  };
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const observed = await captionReadSnapshot(session, page);
    const canonical = observed.accepted ? canonicalObservedCopy(observed.text) : null;
    stableReadCount = canonical !== null && canonical === previous ? stableReadCount + 1 : (canonical === null ? 0 : 1);
    previous = canonical;
    latest = { ...observed, stableReadCount, stable: observed.accepted && stableReadCount >= stableSamples };
    if (latest.stable) return latest;
    if (attempt < maxAttempts - 1) {
      if (typeof session.wait === "function") await session.wait(120);
      else await new Promise((resolvePromise) => setTimeout(resolvePromise, 120));
    }
  }
  return latest;
}

async function ensureCaptionBinding(session, page, expected) {
  let readback = await stableCaptionReadback(session, page);
  if (readback.stable && canonicalObservedCopy(readback.text) === canonicalApprovedCopy(expected)) return readback;
  if (!readback.accepted) {
    throw uncertain(
      "DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN",
      "douyin caption editor was not uniquely readable",
      copyReadbackDiagnostic("caption", expected, readback.text, readback, 0)
    );
  }
  await session.typeText(page, CAPTION_SELECTOR, expected, {
    mode: "replace",
    realistic: true,
    maxTopics: 5,
    requireUniqueVisible: true,
    semanticRole: "DOUYIN_CAPTION"
  });
  readback = await stableCaptionReadback(session, page);
  if (readback.stable && canonicalObservedCopy(readback.text) === canonicalApprovedCopy(expected)) return readback;
  throw uncertain(
    "DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN",
    "douyin caption readback differs from approved copy after one deterministic rewrite",
    copyReadbackDiagnostic("caption", expected, readback.text, readback, 1)
  );
}

async function verifyStableCaptionBinding(session, page, expected) {
  const readback = await stableCaptionReadback(session, page);
  return readback.stable && canonicalObservedCopy(readback.text) === canonicalApprovedCopy(expected);
}

async function clickOnce(session, page, text, options = {}) {
  const result = await session.clickText(page, text, options);
  if (result === false) throw new Error(`douyin visible text not clickable: ${text}`);
}

// The ratio label is a sibling of the clickable preview. Target the unique
// role-owned image area, not that label and never a page-wide first match.
function locateDouyinVerticalCoverCardInPage({scroll=false,mark=null}={}) {
  const tipCss=__sel.css('cover_tip_any').join(','),cardCss=__sel.css('cover_card').join(','); // eslint-disable-line no-undef -- Round 5 (B5): from the map
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video')return null;
  const labels=Array.from(document.querySelectorAll(tipCss)).filter(n=>visible(n)&&/^竖封面\s*3\s*[:：]\s*4$/.test(String(n.innerText||n.textContent||'').trim()));
  if(labels.length!==1)return null;
  const owner=labels[0].closest(cardCss);
  if(!owner||!visible(owner)||owner.querySelectorAll(tipCss).length!==1||owner.querySelectorAll('img').length!==1)return null;
  const image=owner.querySelector('img');if(!visible(image))return null;
  // A narrow window leaves the compose row scrolled sideways with the portrait card under the clipped left edge;
  // 'nearest' keeps it there. Centre it in its own scroll container; the hit check below still decides.
  if(scroll)image.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
  const r=image.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
  if(!hit||!owner.contains(hit)||hit===labels[0]||labels[0].contains(hit))return null;
  if(mark)owner.setAttribute('data-baishang-cover-card',mark);
  return {x,y,preview:String(image.currentSrc||image.src||''),width:r.width,height:r.height};
}
export const locateDouyinVerticalCoverCard = SEL.bind('compose', locateDouyinVerticalCoverCardInPage);

export async function openDouyinVerticalCoverCard(page) {
  // Typing the final hashtag leaves a suggestion panel over the cover cards.
  // Blur only the active caption by a real click on the unique static heading;
  // never choose a suggestion, add a topic or click through the overlay.
  if(typeof page.getByText==='function'&&await page.evaluate(()=>document.activeElement?.isContentEditable===true)===true){
    const heading=page.getByText(/^\s*基[础本]信息\s*$/,{exact:true}).filter({visible:true});
    if(await heading.count()!==1)throw notApplied('DOUYIN_COVER_ENTRY_AMBIGUOUS','cannot safely dismiss caption suggestions');
    await heading.click({timeout:5000});
  }
  if(typeof page.locator!=='function')throw notApplied('DOUYIN_COVER_ENTRY_AMBIGUOUS','native locator unavailable');
  // Blur/scroll transitions may still own the hit point for a few frames.
  // Wait without clicking until two fresh snapshots agree; never click through.
  for(let attempt=0;attempt<20;attempt++){
    const first=await page.evaluate(locateDouyinVerticalCoverCard,{scroll:true});
    await page.waitForTimeout(150);
    const mark=randomUUID();
    const fresh=await page.evaluate(locateDouyinVerticalCoverCard,{scroll:false,mark});
    const owner=page.locator(`[data-baishang-cover-card="${mark}"]`);
    try{
      if(first&&fresh&&JSON.stringify(first)===JSON.stringify(fresh)){
        const label=owner.getByText('选择封面',{exact:true}).filter({visible:true});
        const target=await label.count()===1?label:owner.locator('img').filter({visible:true});
        if(await target.count()!==1)throw notApplied('DOUYIN_COVER_ENTRY_AMBIGUOUS','cover control ambiguous');
        await target.click({timeout:8000});return;
      }
    }finally{await owner.evaluateAll(ns=>ns.forEach(n=>n.removeAttribute('data-baishang-cover-card'))).catch(()=>{});}
  }
  throw notApplied('DOUYIN_COVER_ENTRY_AMBIGUOUS','竖封面卡片无法唯一绑定；未选择封面文件');
}

// The creator editor's upload tile is a custom DIV, absent from the generic
// browser inventory. Resolve the observed tile, not an anonymous button index.
function readDouyinUploadCoverTileInPage() {
  const pick=(name,scope)=>__sel(name,scope||null,{visible:false,union:true}); // eslint-disable-line no-undef
  const deepest=list=>list.find(n=>!list.some(m=>m!==n&&n.contains(m)))||null;
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const out={ready:false,reason:'WRONG_PAGE',tile_count:0,normal_input_count:0,scope_depth:null};
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video')return out;
  const tiles=pick('upload_tile').filter(visible);
  out.tile_count=tiles.length;if(tiles.length!==1)return {...out,reason:'TILE_COUNT'};
  const tile=tiles[0],region=deepest(pick('upload_region').filter(n=>n.contains(tile))),wrap=deepest(pick('editor_wrap').filter(n=>n.contains(tile)));
  if(!region||!wrap||!visible(region)||!visible(wrap)||String(tile.innerText||'').replace(/\s|＋|\+/g,'')!=='上传封面')return {...out,reason:'TILE_SHAPE'};
  // The inner canvas wrapper need not own its sibling header and preview.
  // Find the nearest bounded editor ancestor; never accept document/body scope.
  let scope=null,depth=0;
  for(let n=wrap;n&&n!==document.body&&n!==document.documentElement&&depth<6;n=n.parentElement,depth++){
    const text=String(n.innerText||'').replace(/\s/g,'');
    if(visible(n)&&text.includes('设置竖封面')&&text.includes('设置横封面')&&text.includes('竖封面预览')&&!text.includes('横封面预览')){scope=n;out.scope_depth=depth;break;}
  }
  if(!scope)return {...out,reason:'PORTRAIT_SCOPE'};
  const normal=region.querySelectorAll(__sel.css('semi_upload_input').join(',')); // eslint-disable-line no-undef -- Round 5 (B5): from the map
  out.normal_input_count=normal.length;
  if(normal.length!==1||normal[0].disabled||normal[0].files.length!==0||!/image/i.test(normal[0].accept))return {...out,reason:'NORMAL_INPUT'};
  const r=tile.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
  if(!hit||!region.contains(hit))return {...out,reason:'OCCLUDED'};
  const rr=region.getBoundingClientRect();
  return {...out,ready:true,reason:'READY',click_x:r.x+r.width/2-rr.x,click_y:r.y+r.height/2-rr.y};
}

export const readDouyinUploadCoverTile = SEL.bind('cover_editor', readDouyinUploadCoverTileInPage);

// The chooser's input must sit in one 上传封面 region (map: cover_editor.upload_region).
function douyinChooserInputBoundInPage(n) {
  const pick=(name,scope)=>__sel(name,scope||null,{visible:false,union:true}); // eslint-disable-line no-undef
  return location.origin==='https://creator.douyin.com'&&location.pathname==='/creator-micro/content/post/video'&&n.isConnected&&n.matches(__sel.css('semi_upload_input').join(','))&&n.files.length===0&&pick('upload_region').some(r=>r.contains(n));
}
const douyinChooserInputBound = SEL.bind('cover_editor', douyinChooserInputBoundInPage);

// No visible 上传封面 region is left (the editor closed). requireHeight as in round 1's two waits.
function douyinCoverRegionsGoneInPage(arg) {
  const pick=(name,scope)=>__sel(name,scope||null,{visible:false,union:true}); // eslint-disable-line no-undef
  const requireHeight=!arg||arg.requireHeight!==false;
  return !pick('upload_region').some(n=>{const r=n.getBoundingClientRect();return r.width>0&&(!requireHeight||r.height>0);});
}
const douyinCoverRegionsGone = SEL.bind('cover_editor', douyinCoverRegionsGoneInPage);

export async function clickDouyinUploadCoverTile(page,{beforeClick=async()=>{}}={}) {
  const result={click_attempted:false,file_chooser_observed:false,chooser_input_bound:false,file_selection_attempted:false,submit_attempted:false};
  result.entry_diagnostic=await page.evaluate(readDouyinUploadCoverTile);
  if(!result.entry_diagnostic.ready)return {...result,status:'ENTRY_NOT_UNIQUE_OR_NOT_READY'};
  // Semi Upload may lay its own transparent receiver above the visual tips DIV.
  // Click the same unique upload region at the visual tile center. Foreign
  // occluders remain blocked; never force a click through another component.
  const tile=(await SEL.locator(page,'cover_editor','upload_region',{union:true})).locator;
  if(await tile.count()!==1)return {...result,status:'ENTRY_NOT_UNIQUE_OR_NOT_READY'};
  await beforeClick();
  result.entry_diagnostic=await page.evaluate(readDouyinUploadCoverTile);
  if(!result.entry_diagnostic.ready)return {...result,status:'ENTRY_DRIFT_BEFORE_CLICK'};
  // Observe the browser's real chooser request. Never choose a file here.
  const pending=page.waitForEvent('filechooser',{timeout:5000}).catch(()=>null);
  try {result.click_attempted=true;await tile.click({timeout:3000,position:{x:result.entry_diagnostic.click_x,y:result.entry_diagnostic.click_y}});}
  catch {await pending;return {...result,status:'CLICK_UNCERTAIN'};}
  const chooser=await pending;
  result.file_chooser_observed=Boolean(chooser);
  if(chooser){
    result.chooser_input_bound=await chooser.element().evaluate(douyinChooserInputBound).catch(()=>false);
  }
  return {...result,status:result.chooser_input_bound?'FILE_CHOOSER_REQUEST_OBSERVED':'CHOOSER_UNCONFIRMED'};
}

function readModernDouyinCoverEditorInPage({role='portrait_3_4',markClose=null}={}) {
  const pick=(name,scope)=>__sel(name,scope||null,{visible:false,union:true}); // eslint-disable-line no-undef
  const deepest=list=>list.find(n=>!list.some(m=>m!==n&&n.contains(m)))||null;
  const out={supported:false,ready:false,reason:'WRONG_PAGE',input_count:0,selected_count:null,close_count:0};
  if(!['portrait_3_4','landscape_4_3'].includes(role))return {...out,reason:'INVALID_ROLE'};
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video')return out;
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const regions=pick('upload_region').filter(visible);
  out.supported=regions.length>0;if(regions.length!==1)return {...out,reason:'REGION_COUNT'};
  const region=regions[0],wrap=deepest(pick('editor_wrap').filter(n=>n.contains(region)));let scope=null,depth=0;
  for(let n=wrap;n&&n!==document.body&&n!==document.documentElement&&depth<6;n=n.parentElement,depth++){
    const t=String(n.innerText||'').replace(/\s/g,'');
    if(visible(n)&&t.includes('设置竖封面')&&t.includes('设置横封面')&&t.includes(role==='portrait_3_4'?'竖封面预览':'横封面预览')&&!t.includes(role==='portrait_3_4'?'横封面预览':'竖封面预览')){scope=n;break;}
  }
  if(!scope)return {...out,reason:'ROLE_SCOPE'};
  const inputs=Array.from(region.querySelectorAll(__sel.css('semi_upload_input').join(','))).filter(n=>n.isConnected&&!n.disabled&&/image/i.test(n.accept));
  out.input_count=inputs.length;if(inputs.length!==1)return {...out,reason:'INPUT_COUNT'};
  out.selected_count=inputs[0].files.length;
  // Header/preview content can be a child of the actual modal shell; the X
  // control is often a sibling, not a descendant of that content container.
  // Search only the nearest bounded shell with this single editor region.
  let leaves=[],closeScope=scope;out.close_scope_depth=0;
  for(let n=scope,d=0;n&&n!==document.body&&n!==document.documentElement&&d<=3;n=n.parentElement,d++){
    if(pick('upload_region',n).filter(visible).length!==1)break;
    const close=Array.from(n.querySelectorAll(__sel.css('close_button').join(','))).filter(visible); // eslint-disable-line no-undef -- Round 5 (B5): from the map
    const found=close.filter(c=>!close.some(m=>m!==c&&c.contains(m)));
    if(found.length){leaves=found;closeScope=n;out.close_scope_depth=d;break;}
  }
  out.close_count=leaves.length;
  // Bounded structural diagnostics only: no page text, URLs or input values.
  const shape=n=>n?{tag:n.tagName,classes:Array.from(n.classList??[]).filter(x=>/^[a-zA-Z0-9_-]{1,80}$/.test(x)).slice(0,8)}:null;
  out.close_controls=leaves.slice(0,4).map(n=>{const r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {
    ...shape(n),rect:{x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)},
    disabled:n.disabled===true,pointer_events:getComputedStyle(n).pointerEvents,
    hit:shape(hit),hit_owned:Boolean(hit&&n.contains(hit)),parent:shape(n.parentElement)
  };});
  if(markClose!==null){
    if(typeof markClose!=='string'||!/^close-[a-f0-9]{16}$/.test(markClose)||leaves.length!==1||Array.from(closeScope.querySelectorAll('input[type="file"]')).some(n=>n.files.length!==0))return {...out,reason:'CLOSE_NOT_UNIQUE_OR_NOT_EMPTY'};
    const n=leaves[0],r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    if(!hit||!n.contains(hit))return {...out,reason:'CLOSE_OCCLUDED'};
    n.setAttribute('data-baishang-cover-close',markClose);
  }
  return {...out,ready:true,reason:'READY'};
}

export const readModernDouyinCoverEditor = SEL.bind('cover_editor', readModernDouyinCoverEditorInPage);

export async function closeEmptyDouyinCoverEditor(page) {
  const current=await page.evaluate(readModernDouyinCoverEditor,{role:'portrait_3_4'});
  if(!current.supported)return false;
  const marker='close-'+createHash('sha256').update(String(Date.now())+String(Math.random())).digest('hex').slice(0,16);
  const prepared=await page.evaluate(readModernDouyinCoverEditor,{role:'portrait_3_4',markClose:marker});
  if(!prepared.ready)throw notApplied('DOUYIN_EMPTY_COVER_CLOSE_NOT_READY',prepared.reason);
  const control=page.locator(`[data-baishang-cover-close="${marker}"]`);
  try {if(await control.count()!==1)throw Error('close drift');await control.click({timeout:3000});}
  finally{await control.evaluateAll(nodes=>nodes.forEach(n=>n.removeAttribute('data-baishang-cover-close'))).catch(()=>{});}
  await page.waitForFunction(douyinCoverRegionsGone,{requireHeight:false},{timeout:5000});
  return true;
}

async function readDouyinLoadedCoverInPage({expectedSize,expectedSha256}={}) {
  const pick=(name,scope)=>__sel(name,scope||null,{visible:false,union:true}); // eslint-disable-line no-undef
  const out={status:'UNAVAILABLE',candidate_count:0,matched_count:0,candidates:[],external_requests_sent:0,publication_or_retry_permission:false};
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video'||!Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>8388608||!/^[a-f0-9]{64}$/.test(expectedSha256??''))return out;
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const regions=pick('upload_region').filter(visible);
  if(regions.length!==1)return {...out,status:'REGION_NOT_UNIQUE'};
  const nodes=[regions[0],...regions[0].querySelectorAll('*')];if(nodes.length>100)return {...out,status:'REGION_TOO_LARGE'};
  const seen=new Set();
  for(const node of nodes){
    const background=getComputedStyle(node).backgroundImage;
    const match=/^url\(["']?(.*?)["']?\)$/.exec(background);if(!match||seen.has(match[1]))continue;seen.add(match[1]);
    if(out.candidates.length>=4)return {...out,status:'TOO_MANY_IMAGES'};
    const url=match[1],kind=url.startsWith('data:')?'DATA':url.startsWith('blob:')?'BLOB':url.startsWith('https:')?'REMOTE':'OTHER';
    const candidate={classes:Array.from(node.classList).slice(0,8),source_kind:kind,status:'NOT_READ',observed_size:null,sha256_matched:false};out.candidates.push(candidate);
    try{
      let bytes;
      if(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(url)&&url.length<=12000000){const raw=atob(url.split(',')[1]);if(raw.length>8388608)throw Error('oversize');bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));}
      else if(kind==='BLOB'&&new URL(url).origin===location.origin){const response=await fetch(url,{signal:AbortSignal.timeout(3000)});if(!response.ok)throw Error('blob');const blob=await response.blob();if(blob.size>8388608)throw Error('oversize');bytes=new Uint8Array(await blob.arrayBuffer());}
      else {candidate.status='NONLOCAL_NOT_READ';continue;}
      candidate.observed_size=bytes.length;const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
      candidate.observed_sha256=digest;
      candidate.sha256_matched=bytes.length===expectedSize&&digest===expectedSha256;
      candidate.status=candidate.sha256_matched?'LOCAL_BYTES_MATCHED':'LOCAL_BYTES_DIFFER';
      if(candidate.sha256_matched)out.matched_count++;
    }catch{candidate.status='LOCAL_READ_FAILED';}
    if(!node.isConnected||getComputedStyle(node).backgroundImage!==background)return {...out,status:'IMAGE_DRIFT',matched_count:0};
  }
  out.candidate_count=out.candidates.length;out.status=out.matched_count===1?'LOCAL_IMAGE_EXACT_SHA':out.candidate_count?'IMAGE_UNVERIFIED':'NO_BACKGROUND_IMAGE';return out;
}

export const readDouyinLoadedCover = SEL.bind('cover_editor', readDouyinLoadedCoverInPage);

export async function uploadModernDouyinCover(session,page,asset,role,{onBeforeMutation=async()=>{}}={}) {
  const state=await page.evaluate(readModernDouyinCoverEditor,{role});
  if(!state.ready||state.selected_count!==0)throw notApplied('DOUYIN_MODERN_COVER_INPUT_NOT_READY',state.reason);
  // Round 3 (PB-02): the one visible 上传封面 region is resolved from the map and
  // marked; the input is the region's own hidden image input.
  const region=await SEL.locator(page,'cover_editor','upload_region',{union:true});
  if(region.count!==1)throw notApplied('DOUYIN_MODERN_COVER_INPUT_NOT_READY','REGION_COUNT');
  SEL.note('cover_editor','semi_upload_input',SEMI_UPLOAD_INPUT_LOOKUP); // Round 5 (B5): from the map
  const input=page.locator(`${region.selector} ${SEMI_UPLOAD_INPUT_LOOKUP.css}`);
  try {
    const witness=await selectSealedImageWithWitness(session,page,input,asset,{origin:ORIGIN,path:COMPOSE_PATH,allowPostEventDetach:true,
      onBeforeMutation:async()=>{const fresh=await page.evaluate(readModernDouyinCoverEditor,{role});if(!fresh.ready||fresh.selected_count!==0)throw Error('cover role drift');await verifySealedAsset(asset,'modern cover');await onBeforeMutation();}});
    if(!witness.verified)throw Error('cover witness '+witness.reason);
    // Let the editor finish its initial image/layout task before switching the
    // role. This bounded settle is not proof: outer dual previews and quality
    // must independently pass before PREPARED or submit.
    await page.waitForTimeout(1500);
    const after=await page.evaluate(readModernDouyinCoverEditor,{role});
    if(!after.ready)throw Error('cover role drift after selection');
    return {verified:true,proofScope:'EXACT_NODE_TRUSTED_SELECTION_EVENT',selectionWitness:witness,
      digest:textSha256(JSON.stringify({schema_version:'douyin-cover-selection-binding.v1',role,name:basename(asset.path),size:asset.byteSize,source_sha256:asset.sha256,proof:witness})),
      modalPreview:{status:'FILE_SELECTION_PROVEN_PREVIEW_PENDING',token:null,digest:null}};
  } catch(error){
    throw uncertain('DOUYIN_MODERN_COVER_SELECTION_UNCERTAIN',String(error.message));
  }
}

async function clickModernCoverButton(page,label) {
  const button=page.getByRole('button',{name:label,exact:true}).filter({visible:true});
  if(await button.count()!==1)throw Error('modern cover button not unique: '+label);
  await button.click({timeout:15000});
}

function readDouyinTopLandscapeTabInPage({mark=null}={}) {
  const pick=(name,scope)=>__sel(name,scope||null,{visible:false,union:true}); // eslint-disable-line no-undef
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video')return {ready:false};
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const regions=pick('upload_region').filter(visible);if(regions.length!==1)return {ready:false};
  const text=n=>String(n.innerText||n.textContent||'').trim();
  const leaves=Array.from(document.querySelectorAll('div,span,button,[role="tab"]')).filter(n=>visible(n)&&['设置竖封面','设置横封面'].includes(text(n))&&
    !Array.from(n.children).some(c=>text(c)===text(n))&&n.getBoundingClientRect().bottom<=regions[0].getBoundingClientRect().top);
  const candidates=leaves.filter(n=>text(n)==='设置横封面'&&[n.parentElement,n.parentElement?.parentElement].some(p=>p&&p!==document.body&&leaves.filter(x=>p.contains(x)).length===2&&leaves.some(x=>p.contains(x)&&text(x)==='设置竖封面')));
  if(candidates.length!==1)return {ready:false,candidate_count:candidates.length};
  const node=candidates[0],r=node.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
  const ready=!!hit&&(hit===node||node.contains(hit))&&!node.closest('[disabled],[aria-disabled="true"]');
  if(mark&&ready)node.setAttribute('data-baishang-landscape-tab',mark);
  return {ready,candidate_count:1,tag:node.tagName,classes:Array.from(node.classList).slice(0,8)};
}

export const readDouyinTopLandscapeTab = SEL.bind('cover_editor', readDouyinTopLandscapeTabInPage);

export async function clickDouyinTopLandscapeTab(page,{beforeClick}) {
  if(!(await page.evaluate(readModernDouyinCoverEditor,{role:'portrait_3_4'})).ready)return {status:'TOP_TAB_NOT_READY',click_attempted:false};
  if(!(await page.evaluate(readDouyinTopLandscapeTab,{})).ready)return {status:'TOP_TAB_NOT_READY',click_attempted:false};
  const mark=randomUUID();let clicked=false;
  try{
    await beforeClick();
    if(!(await page.evaluate(readDouyinTopLandscapeTab,{mark})).ready)return {status:'TOP_TAB_NOT_READY',click_attempted:false};
    clicked=true;await page.locator(`[data-baishang-landscape-tab="${mark}"]`).click({timeout:5000});
    for(let i=0;i<20;i++){if((await page.evaluate(readModernDouyinCoverEditor,{role:'landscape_4_3'})).ready)return {status:'LANDSCAPE_TAB_ACTIVE',click_attempted:true,landscape_ready:true};await page.waitForTimeout(250);}
    return {status:'TOP_TAB_CLICK_UNCERTAIN',click_attempted:true};
  }catch(error){if(!clicked)throw error;return {status:'TOP_TAB_CLICK_UNCERTAIN',click_attempted:true};}
  finally{await page.locator(`[data-baishang-landscape-tab="${mark}"]`).evaluateAll(ns=>ns.forEach(n=>n.removeAttribute('data-baishang-landscape-tab'))).catch(()=>{});}
}

// Explicit preview-policy continuation after a prior receipt proves a portrait
// selection was attempted. It preserves that visible image; it does not
// reconstruct the lost File event or claim the platform JPEG equals the PNG.
export async function confirmVisibleDouyinCovers(session,page,assets,{acceptanceDigest,onBeforeMutation}) {
  if(!HEX64.test(acceptanceDigest??''))throw notApplied('DOUYIN_ACCEPTED_COVERS_INVALID','missing explicit preview acceptance');
  const inspect=async()=>{
    const role=await page.evaluate(readModernDouyinCoverEditor,{role:'landscape_4_3'});
    const image=await page.evaluate(readDouyinLoadedCover,{expectedSize:assets.portrait_3_4.byteSize,expectedSha256:assets.portrait_3_4.sha256});
    const candidate=image.candidates?.[0];
    if(!role.ready||image.candidate_count!==1||!['LOCAL_BYTES_MATCHED','LOCAL_BYTES_DIFFER'].includes(candidate?.status)||!HEX64.test(candidate?.observed_sha256??''))
      throw notApplied('DOUYIN_ACCEPTED_COVERS_INVALID','current horizontal editor and loaded image required');
    const done=page.getByRole('button',{name:'完成',exact:true}).filter({visible:true});
    if(await done.count()!==1||!(await done.isEnabled()))throw notApplied('DOUYIN_ACCEPTED_COVERS_INVALID','Done must be unique and enabled');
    return candidate.observed_sha256;
  };
  const renderedDigest=await inspect();
  const initialCoverPreviewBinding=await waitForStableDouyinCoverPreviewBaseline(session,page);
  if(await inspect()!==renderedDigest)throw notApplied('DOUYIN_ACCEPTED_COVERS_INVALID','accepted cover drift');
  await onBeforeMutation();
  await clickModernCoverButton(page,'完成');
  await page.waitForFunction(douyinCoverRegionsGone,{requireHeight:true},{timeout:30000});
  // Accepted platform-synchronized crops are not new File bindings and do not
  // assert equality with either sealed PNG. Outer previews still must verify.
  const binding=role=>({verified:true,proofScope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',byteIdentityVerified:false,
    digest:textSha256(JSON.stringify({scope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',role,rendered_sha256:renderedDigest,acceptance_sha256:acceptanceDigest})),
    modalPreview:{status:'ACCEPTED_EXISTING_DUAL_COVERS',token:null,digest:renderedDigest}});
  return {initialCoverPreviewBinding,portraitCoverBinding:binding('portrait_3_4'),landscapeCoverBinding:binding('landscape_4_3')};
}

// Round 6 (B4, live canary 13 Oct 2026): the preview never became playable
// because its media loads failed (net::ERR_TIMED_OUT, ERR_CONNECTION_CLOSED,
// HTTP 460). That timeout has its own code instead of the generic
// DOUYIN_UPLOAD_<stage>_UNCERTAIN. It is raised after the video was selected
// and before any publish click, so it stays UNCERTAIN like every other
// post-selection upload failure: the post is not published, but Douyin may
// keep the uploaded file as an autosaved draft. The error carries the page's
// failed media/player requests (origin + path, at most 10) and the preview
// element's media state; the failure bundle carries the same list.
export const DOUYIN_PREVIEW_WAIT_MS = 15_000;
const PREVIEW_DIAGNOSTIC_NETWORK_CAP = 10;

export function readVideoPreviewMediaState() {
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const all=Array.from(document.querySelectorAll('video')),shown=all.filter(visible),v=shown.length===1?shown[0]:null;
  return {video_count:all.length,visible_video_count:shown.length,ready_state:v?v.readyState:null,network_state:v?v.networkState:null,
    media_error_code:v&&v.error?v.error.code:null,has_source:v?Boolean(v.currentSrc||v.src):null};
}

function previewNetworkErrors(page) {
  const all=networkErrorsSince(page),cap=PREVIEW_DIAGNOSTIC_NETWORK_CAP;
  const media=all.filter(e=>e.resource_type==='media').slice(-cap),other=all.filter(e=>e.resource_type!=='media');
  const room=cap-media.length;
  const kept=[...media,...other.slice(other.length-room)].sort((a,b)=>(a.at<b.at?-1:a.at>b.at?1:0));
  return {count:Math.max(all.length,networkErrorTotal(page)),entries:kept.map(e=>Object.freeze({kind:e.kind,resource_type:e.resource_type,method:e.method,url:e.url,
    ...(e.kind==='response'?{status:e.status}:{error_text:e.error_text}),at:e.at}))};
}

// Review fix: the evidence read is bounded (a wedged renderer is a likely reason for the timeout).
const PREVIEW_STATE_READ_MS = 3_000;
async function previewMediaTimeoutDetail(page,waitMs) {
  const small=v=>Number.isSafeInteger(v)&&v>=0&&v<=1000?v:null;
  let video=null;
  try {
    let timer;
    const raw=await Promise.race([page.evaluate(readVideoPreviewMediaState),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('preview state read timeout')),PREVIEW_STATE_READ_MS);})]).finally(()=>clearTimeout(timer));
    if(raw&&typeof raw==='object')video=Object.freeze({video_count:small(raw.video_count),visible_video_count:small(raw.visible_video_count),
      ready_state:small(raw.ready_state),network_state:small(raw.network_state),media_error_code:small(raw.media_error_code),
      has_source:typeof raw.has_source==='boolean'?raw.has_source:null});
  } catch { /* the network list is still evidence */ }
  const network=previewNetworkErrors(page);
  return Object.freeze({message:`抖音预览视频${Math.round(waitMs/1000)}秒内未能播放（媒体加载失败或超时，${network.count}个失败请求）；未点击发布`,
    diagnostic:Object.freeze({schema_version:'douyin-preview-media-diagnostic.v1',wait_ms:waitMs,submit_attempted:false,video,
      network_error_count:network.count,network_errors:Object.freeze(network.entries)})});
}
// Review fix (scope): the timeout keeps its original error object everywhere (resume,
// cover-quality and preflightSubmit paths behave as before) and only carries the
// evidence; the fresh upload's COMPOSE_EVIDENCE stage turns it into
// DOUYIN_PREVIEW_MEDIA_TIMEOUT (the live case 8be061).
export function previewMediaTimeoutFrom(error) {
  const detail=error&&typeof error==='object'?error.previewMediaTimeout:null;
  return detail&&typeof detail.message==='string'?uncertain('DOUYIN_PREVIEW_MEDIA_TIMEOUT',detail.message,detail.diagnostic):null;
}

export async function showDouyinVideoPreview(page,{timeoutMs=DOUYIN_PREVIEW_WAIT_MS}={}) {
  recordPageConsole(page);
  if(await page.evaluate(readAcceptedVisibleVideoPreview))return;
  const tab=page.getByText('预览视频',{exact:true}).filter({visible:true});
  if(await tab.count()!==1)throw notApplied('DOUYIN_VIDEO_PREVIEW_TAB_UNAVAILABLE','video preview tab not unique');
  await tab.click({timeout:5000});
  try {
    await page.waitForFunction(readAcceptedVisibleVideoPreview,null,{timeout:timeoutMs});
  } catch(error) {
    if(error?.name!=='TimeoutError')throw error;
    const detail=await previewMediaTimeoutDetail(page,timeoutMs);
    try { Object.defineProperty(error,'previewMediaTimeout',{value:detail}); } catch { /* frozen: rethrow as is */ }
    throw error;
  }
}

export async function retainAppliedDouyinCovers(session,page,{acceptanceDigest}) {
  if(!HEX64.test(acceptanceDigest??'')||(await page.evaluate(readModernDouyinCoverEditor,{role:'landscape_4_3'})).supported)
    throw notApplied('DOUYIN_ACCEPTED_COVERS_INVALID','only already closed, explicitly accepted editor may continue');
  const observed=await waitForStableDouyinCoverPreviewBaseline(session,page);
  const text=normalize(await session.visibleText(page),20000);
  if(observed.status!=='VERIFIED'||!coverQualityAcceptable(text))throw notApplied('DOUYIN_ACCEPTED_COVERS_INVALID','applied dual previews or quality unavailable');
  const binding=role=>({verified:true,proofScope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',byteIdentityVerified:false,
    digest:textSha256(JSON.stringify({scope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',role,preview_sha256:observed.roles[role].digest,acceptance_sha256:acceptanceDigest})),
    modalPreview:{status:'ACCEPTED_ALREADY_APPLIED_COVER',token:null,digest:observed.roles[role].digest}});
  // Real baseline is the already-applied UI, not fabricated empty/default UI.
  return {initialCoverPreviewBinding:{...observed,status:'OPERATOR_ACCEPTED_APPLIED'},portraitCoverBinding:binding('portrait_3_4'),landscapeCoverBinding:binding('landscape_4_3')};
}

export async function finishModernDouyinFromAcceptedPortrait(session,page,assets,{acceptanceDigest,onBeforeMutation,onBeforeSelection}) {
  if(!/^[a-f0-9]{64}$/.test(acceptanceDigest??''))throw notApplied('DOUYIN_ACCEPTED_PORTRAIT_INVALID','missing preview acceptance');
  const args={expectedSize:assets.portrait_3_4.byteSize,expectedSha256:assets.portrait_3_4.sha256};
  const inspect=async()=>{
    const role=await page.evaluate(readModernDouyinCoverEditor,{role:'portrait_3_4'});
    const image=await page.evaluate(readDouyinLoadedCover,args),candidate=image.candidates?.[0];
    if(!role.ready||image.candidate_count!==1||!['LOCAL_BYTES_MATCHED','LOCAL_BYTES_DIFFER'].includes(candidate?.status)||
       !['DATA','BLOB'].includes(candidate?.source_kind)||!/^[a-f0-9]{64}$/.test(candidate?.observed_sha256??''))
      throw notApplied('DOUYIN_ACCEPTED_PORTRAIT_INVALID','unique loaded portrait preview unavailable');
    return candidate.observed_sha256;
  };
  await verifySealedAsset(assets.portrait_3_4,'preserved portrait source');
  const renderedDigest=await inspect();
  const initialCoverPreviewBinding=await waitForStableDouyinCoverPreviewBaseline(session,page);
  if(await inspect()!==renderedDigest)throw notApplied('DOUYIN_ACCEPTED_PORTRAIT_INVALID','portrait preview drift');
  await onBeforeMutation();
  const portraitCoverBinding={verified:true,proofScope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',byteIdentityVerified:false,
    digest:textSha256(JSON.stringify({scope:'OPERATOR_ACCEPTED_VISIBLE_COVER_PREVIEW',source_sha256:assets.portrait_3_4.sha256,rendered_sha256:renderedDigest,acceptance_sha256:acceptanceDigest})),
    modalPreview:{status:'ACCEPTED_LOADED_PORTRAIT',token:null,digest:renderedDigest}};
  await clickModernCoverButton(page,'设置横封面');
  for(let i=0;i<30;i++){if((await page.evaluate(readModernDouyinCoverEditor,{role:'landscape_4_3'})).ready)break;if(i===29)throw notApplied('DOUYIN_MODERN_COVER_INPUT_NOT_READY','landscape editor did not become ready');await page.waitForTimeout(300);}
  const landscapeCoverBinding=await uploadModernDouyinCover(session,page,assets.landscape_4_3,'landscape_4_3',{onBeforeMutation:onBeforeSelection});
  await clickModernCoverButton(page,'完成');
  await page.waitForFunction(douyinCoverRegionsGone,{requireHeight:true},{timeout:30000});
  return {initialCoverPreviewBinding,portraitCoverBinding,landscapeCoverBinding};
}

// In-page (bound with the map's compose step): the 自主声明 field's shown value.
export function readDouyinDeclarationValue() {
  const nodes = __sel('ai_declaration_value'); // eslint-disable-line no-undef
  return nodes.length === 1 ? String(nodes[0].innerText || nodes[0].textContent || '').replace(/\s+/g, ' ').trim() : null;
}
// Round 3 (PB-02): one shared runtime per platform, so every lookup of an
// operation lands in the same evidence (see selectorMark / selectorEvidence).
let moduleSelectors = selectorRuntimeFor(PLATFORM);

async function readAigcDisclosureState(session, page) {
  if (typeof session.aigcDisclosureState !== "function") {
    throw new Error("douyin session.aigcDisclosureState capability missing");
  }
  const state = await session.aigcDisclosureState(page);
  if (state?.controlVisible === true && state?.applied === true) return { controlVisible: true, applied: true };
  // Round 2 (live page, 13 Oct 2026): after 确定 the choice is shown as the
  // 自主声明 field's value, not as a checked box. Read that value too.
  if (typeof page?.evaluate === "function") {
    try {
      moduleSelectors ??= selectorRuntimeFor(PLATFORM);
      const value = await page.evaluate(moduleSelectors.bind("compose", readDouyinDeclarationValue));
      if (value === "内容由AI生成") return { controlVisible: true, applied: true, source: "DECLARATION_FIELD_VALUE" };
    } catch { /* fall through to the checkbox state */ }
  }
  return {
    controlVisible: state?.controlVisible === true,
    applied: state?.applied === true
  };
}

async function applyAigcDisclosure(session, page, { onBeforeMutation = () => {} } = {}) {
  let state = await readAigcDisclosureState(session, page);
  if (!state.applied) {
    await onBeforeMutation();
    await clickOnce(session, page, "请选择自主声明", { exact: false });
    await clickOnce(session, page, "内容由AI生成", {
      exact: true,
      selectorCandidates: [...AIGC_CONTROLS_LOOKUP.parts], // Round 5 (B5): from the map
      strictSelectorCandidates: true
    });
    state = await readAigcDisclosureState(session, page);
  }
  if (!state.controlVisible || !state.applied) {
    throw new Error("douyin AI declaration control is not visibly applied");
  }
  const declarationText = normalize(await session.visibleText(page), 20_000);
  if (declarationText.includes("确定")) {
    await onBeforeMutation();
    await clickOnce(session, page, "确定", {
      exact: true,
      selectorCandidates: [...DIALOG_CONFIRM_LOOKUP.parts], // Round 5 (B5): from the map
      strictSelectorCandidates: true
    });
    state = await readAigcDisclosureState(session, page);
    if (!state.controlVisible || !state.applied) {
      throw new Error("douyin AI declaration did not persist after confirmation");
    }
  }
  return true;
}

function makeRef(kind, ...values) {
  const digest = createHash("sha256").update(values.join("\0")).digest("hex").slice(0, 32);
  return `douyin-${kind}/${digest}`;
}

function optionalComposePageLifecycle(input) {
  const lifecycle = input?.composePageLifecycle;
  if (lifecycle === undefined || lifecycle === null) return null;
  if (typeof lifecycle !== "object" ||
      typeof lifecycle.recordOwned !== "function" ||
      typeof lifecycle.recordFileBound !== "function" ||
      typeof lifecycle.recordPrepared !== "function" ||
      typeof lifecycle.recordTerminal !== "function") {
    throw notApplied("DOUYIN_COMPOSE_LIFECYCLE_INVALID", "抖音页面生命周期接口不完整");
  }
  return lifecycle;
}

function assertExactPlainResumeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态必须是普通数据对象");
  }
  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys=descriptors.schema_version?.value==='douyin-compose-resume-state.v5'
    ?[...DOUYIN_RESUME_STATE_KEYS,'accepted_preview_sha256','preview_acceptance_sha256']:descriptors.schema_version?.value==='douyin-compose-resume-state.v4'
    ?[...DOUYIN_RESUME_STATE_KEYS,'transcode_preview_sha256','transcode_proof_sha256']:DOUYIN_RESUME_STATE_KEYS;
  if ((prototype !== Object.prototype && prototype !== null) ||
      Object.keys(value).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(value, key)) ||
      Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value"))) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态字段集合不精确");
  }
}

function requireResumeDigest(value, label, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== "string" || !HEX64.test(value)) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", `抖音恢复状态${label}不是SHA-256`);
  }
  return value;
}

function resumeCopyFieldsDigest(copy) {
  return textSha256(JSON.stringify({
    title_sha256: textSha256(canonicalApprovedCopy(copy.title)),
    caption_sha256: textSha256(canonicalApprovedCopy(copy.caption))
  }));
}

function resumeWorkMatchDigest(workMatch) {
  return textSha256(JSON.stringify({
    mode: workMatch.mode,
    text_sha256: textSha256(normalize(workMatch.text, 300))
  }));
}

function resumeRecoveryBindingDigest(binding) {
  return textSha256(JSON.stringify(binding === null ? null : {
    package_digest: binding.packageDigest,
    failed_upload_idempotency_key_sha256: textSha256(binding.failedUploadIdempotencyKey)
  }));
}

function canonicalResumeStateSha256(value) {
  const sortKeys = (item) => {
    if (Array.isArray(item)) return item.map(sortKeys);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.keys(item).sort().map((key) => [key, sortKeys(item[key])]));
    }
    return item;
  };
  return textSha256(`${JSON.stringify(sortKeys(value))}\n`);
}

function immutableActionPageDescriptor(value, expectedPath) {
  if (!isRecord(value) || !SAFE_TARGET_ID.test(value.target_id ?? "") ||
      value.origin !== ORIGIN || value.path !== expectedPath) {
    throw notApplied(
      "DOUYIN_ACTION_PAGE_DESCRIPTOR_INVALID",
      "抖音Host操作页未形成精确target、origin和path绑定"
    );
  }
  return Object.freeze({ target_id: value.target_id, origin: ORIGIN, path: expectedPath });
}

function validateResumeDigestList(value, label) {
  if (!Array.isArray(value) || value.length > 100 ||
      value.some((digest) => typeof digest !== "string" || !HEX64.test(digest)) ||
      new Set(value).size !== value.length ||
      JSON.stringify(value) !== JSON.stringify([...value].sort())) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", `抖音恢复状态${label}摘要列表无效`);
  }
  return value;
}

function assertResumeOperationIdentity(input) {
  for (const [key, value] of [["packageId", input?.packageId], ["intentId", input?.intentId]]) {
    if (typeof value !== "string" || !value || value.length > 500 || CONTROL.test(value)) {
      throw notApplied("DOUYIN_RESUME_BINDING_INVALID", `抖音恢复绑定缺少${key}`);
    }
  }
  return `${input.intentId}:${PLATFORM}:upload`;
}

function exactFrozenDataObject(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Object.isFrozen(value)) {
    throw notApplied("DOUYIN_COMPOSE_PAGE_BINDING_INVALID", `抖音${label}必须是冻结的普通数据对象`);
  }
  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key)) ||
      Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value"))) {
    throw notApplied("DOUYIN_COMPOSE_PAGE_BINDING_INVALID", `抖音${label}字段集合不精确`);
  }
  return value;
}

function assertComposePageBinding(binding, { input, sealed, resumeState }) {
  exactFrozenDataObject(binding, COMPOSE_PAGE_BINDING_KEYS, "composePageBinding");
  const owner = exactFrozenDataObject(binding.owner, COMPOSE_PAGE_OWNER_KEYS, "composePageBinding.owner");
  const state = exactFrozenDataObject(binding.state, COMPOSE_PAGE_STATE_KEYS, "composePageBinding.state");
  const uploadIdempotencyKey = assertResumeOperationIdentity(input);
  if (binding.schema_version !== COMPOSE_PAGE_BINDING_SCHEMA ||
      owner.intent_id !== input.intentId || owner.package_id !== input.packageId ||
      owner.source_video_sha256 !== sealed.video.sha256 || owner.platform !== PLATFORM ||
      owner.target_id !== resumeState.target_id || owner.origin !== ORIGIN ||
      (owner.path!==UPLOAD_PATH&&!(resumeState.schema_version==='douyin-compose-resume-state.v5'&&owner.path===COMPOSE_PATH)) ||
      owner.upload_idempotency_key !== uploadIdempotencyKey ||
      state.state !== "PREPARED" || state.revision !== 2 ||
      state.submit_attempt_count !== 0 ||
      state.video_file_binding_sha256 !== resumeState.video_file_binding_sha256 ||
      state.resume_state_sha256 !== canonicalResumeStateSha256(resumeState)) {
    throw notApplied(
      "DOUYIN_COMPOSE_PAGE_BINDING_DRIFT",
      "抖音持久化操作页绑定与当前恢复状态或密封输入不一致"
    );
  }
  requireResumeDigest(owner.source_video_sha256, "composePageBinding.owner.source_video_sha256");
  requireResumeDigest(state.video_file_binding_sha256, "composePageBinding.state.video_file_binding_sha256");
  requireResumeDigest(state.resume_state_sha256, "composePageBinding.state.resume_state_sha256");
  return binding;
}

function makeDouyinResumeState({
  descriptor,
  uploadRef,
  input,
  expectedAccount,
  accountPolicy,
  sealed,
  copy,
  recoveryBinding,
  videoBindingDigest,
  videoBindingScope = 'FILE_LIST',
  videoTranscodeProof = null,
  acceptedPreviewProof = null,
  portraitCoverBindingDigest,
  landscapeCoverBindingDigest,
  initialCoverPreview,
  appliedCoverPreview,
  baselineMatchingRowIdentities,
  boundSelfDraftIdentity
}) {
  const uploadIdempotencyKey = assertResumeOperationIdentity(input);
  if (input.idempotencyKey !== uploadIdempotencyKey) {
    throw notApplied("DOUYIN_RESUME_BINDING_INVALID", "抖音upload idempotency key未绑定当前intent");
  }
  const exactDescriptor = immutableActionPageDescriptor(descriptor, COMPOSE_PATH);
  const baselineIdentities = [...baselineMatchingRowIdentities];
  if (baselineIdentities.some((identity) => typeof identity !== "string" || !SAFE_ROW_IDENTITY.test(identity))) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态基线行身份无效");
  }
  const baselineIdentityDigests = Object.freeze(baselineIdentities.map(textSha256).sort());
  validateResumeDigestList(baselineIdentityDigests, "baseline_matching_row_identity_sha256s");
  if (boundSelfDraftIdentity !== null && !SAFE_ROW_IDENTITY.test(boundSelfDraftIdentity ?? "")) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态草稿行身份无效");
  }
  if (!["VERIFIED", "SHARED_PREVIEW", "EXPLICIT_EMPTY", "OPERATOR_ACCEPTED_APPLIED"].includes(initialCoverPreview?.status) ||
      appliedCoverPreview?.status !== "VERIFIED") {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态缺少可核验的双封面预览");
  }
  const state = {
    schema_version: videoBindingScope==='HUMAN_ACCEPTED_VISIBLE_PREVIEW'?'douyin-compose-resume-state.v5':videoBindingScope==='TRANSCODE_FULL_TIMELINE_AV'?'douyin-compose-resume-state.v4':videoBindingScope==='BROWSER_CURRENT_SOURCE_BYTES'?'douyin-compose-resume-state.v3':videoBindingScope==='SAME_ORIGIN_BLOB'?'douyin-compose-resume-state.v2':DOUYIN_RESUME_STATE_SCHEMA,
    ...(videoBindingScope==='HUMAN_ACCEPTED_VISIBLE_PREVIEW'?{
      accepted_preview_sha256:requireResumeDigest(acceptedPreviewProof?.preview_sha256,'accepted_preview_sha256'),
      preview_acceptance_sha256:requireResumeDigest(acceptedPreviewProof?.acceptance_sha256,'preview_acceptance_sha256')}:{}),
    ...(videoBindingScope==='TRANSCODE_FULL_TIMELINE_AV'?{
      transcode_preview_sha256:requireResumeDigest(videoTranscodeProof?.preview_sha256,'transcode_preview_sha256'),
      transcode_proof_sha256:requireResumeDigest(videoTranscodeProof?.proof_sha256,'transcode_proof_sha256')}:{}),
    platform: PLATFORM,
    package_id: input.packageId,
    intent_id: input.intentId,
    upload_idempotency_key: uploadIdempotencyKey,
    target_id: exactDescriptor.target_id,
    origin: ORIGIN,
    path: COMPOSE_PATH,
    upload_ref: uploadRef,
    package_digest: input.packageDigest,
    account: expectedAccount,
    account_claim_key: accountPolicy.accountClaimKey,
    identity_check_mode: accountPolicy.mode,
    direct_human_execution: input.directHumanExecution === true,
    host_internal_recovery_attempt: input.hostInternalRecoveryAttempt === true,
    recovery_binding_sha256: resumeRecoveryBindingDigest(recoveryBinding),
    aigc_disclosure: input.plan.aigc_disclosure,
    aigc_disclosure_required: input.plan.aigc_disclosure === "PLATFORM_UI_REQUIRED",
    video_sha256: sealed.video.sha256,
    copy_sha256: sealed.copy.sha256,
    portrait_cover_sha256: sealed.covers.portrait_3_4.sha256,
    landscape_cover_sha256: sealed.covers.landscape_4_3.sha256,
    copy_fields_sha256: resumeCopyFieldsDigest(copy),
    work_match_sha256: resumeWorkMatchDigest(input.plan.work_match),
    video_file_binding_sha256: videoBindingDigest,
    portrait_cover_file_binding_sha256: portraitCoverBindingDigest,
    landscape_cover_file_binding_sha256: landscapeCoverBindingDigest,
    initial_cover_preview_status: initialCoverPreview.status,
    initial_portrait_cover_preview_sha256: initialCoverPreview.roles?.portrait_3_4?.digest ?? null,
    initial_landscape_cover_preview_sha256: initialCoverPreview.roles?.landscape_4_3?.digest ?? null,
    applied_cover_preview_sha256: appliedCoverPreview.digest,
    portrait_cover_preview_sha256: appliedCoverPreview.roles?.portrait_3_4?.digest ?? null,
    landscape_cover_preview_sha256: appliedCoverPreview.roles?.landscape_4_3?.digest ?? null,
    baseline_matching_row_identity_sha256s: baselineIdentityDigests,
    bound_self_draft_identity_sha256: boundSelfDraftIdentity === null ? null : textSha256(boundSelfDraftIdentity)
  };
  assertExactPlainResumeState(state);
  // Ordinary continuation can retain verified applied covers too; the Host's
  // accepted-preview digest is the authority proof, not a repair-only flag.
  if(initialCoverPreview.status==='OPERATOR_ACCEPTED_APPLIED'&&(!HEX64.test(input.humanPreviewAcceptanceDigest??'')||state.schema_version!=='douyin-compose-resume-state.v5'))
    throw notApplied('DOUYIN_RESUME_STATE_INVALID','accepted applied covers require explicit human preview continuation');
  if(state.schema_version==='douyin-compose-resume-state.v5') {
    requireResumeDigest(state.accepted_preview_sha256,'accepted_preview_sha256');
    requireResumeDigest(state.preview_acceptance_sha256,'preview_acceptance_sha256');
  }
  for (const key of [
    "package_digest", "recovery_binding_sha256", "video_sha256", "copy_sha256",
    "portrait_cover_sha256", "landscape_cover_sha256", "copy_fields_sha256",
    "work_match_sha256", "video_file_binding_sha256", "portrait_cover_file_binding_sha256",
    "landscape_cover_file_binding_sha256", "applied_cover_preview_sha256",
    "portrait_cover_preview_sha256", "landscape_cover_preview_sha256"
  ]) requireResumeDigest(state[key], key);
  requireResumeDigest(state.initial_portrait_cover_preview_sha256, "initial_portrait_cover_preview_sha256", {
    nullable: state.initial_cover_preview_status === "EXPLICIT_EMPTY"
  });
  requireResumeDigest(state.initial_landscape_cover_preview_sha256, "initial_landscape_cover_preview_sha256", {
    nullable: state.initial_cover_preview_status === "EXPLICIT_EMPTY"
  });
  if (typeof state.upload_ref !== "string" || !/^douyin-upload\/[a-f0-9]{32}$/u.test(state.upload_ref)) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态upload_ref无效");
  }
  return Object.freeze(state);
}

function assertDouyinResumeState(state, {
  input,
  expectedAccount,
  accountPolicy,
  sealed,
  copy,
  recoveryBinding
}) {
  assertExactPlainResumeState(state);
  if(state.initial_cover_preview_status==='OPERATOR_ACCEPTED_APPLIED'){
    if(state.schema_version!=='douyin-compose-resume-state.v5')throw notApplied('DOUYIN_RESUME_STATE_INVALID','applied cover acceptance requires human preview state');
    requireResumeDigest(state.preview_acceptance_sha256,'preview_acceptance_sha256');
    requireResumeDigest(state.accepted_preview_sha256,'accepted_preview_sha256');
  }
  if(state.schema_version==='douyin-compose-resume-state.v4') {
    requireResumeDigest(state.transcode_preview_sha256,'transcode_preview_sha256');
    requireResumeDigest(state.transcode_proof_sha256,'transcode_proof_sha256');
  }
  if (![DOUYIN_RESUME_STATE_SCHEMA,'douyin-compose-resume-state.v2','douyin-compose-resume-state.v3','douyin-compose-resume-state.v4','douyin-compose-resume-state.v5'].includes(state.schema_version) ||
      state.platform !== PLATFORM ||
      typeof state.package_id !== "string" || !state.package_id || state.package_id.length > 500 || CONTROL.test(state.package_id) ||
      typeof state.intent_id !== "string" || !state.intent_id || state.intent_id.length > 500 || CONTROL.test(state.intent_id) ||
      typeof state.upload_idempotency_key !== "string" || !state.upload_idempotency_key ||
        state.upload_idempotency_key.length > 500 || CONTROL.test(state.upload_idempotency_key) ||
      !SAFE_TARGET_ID.test(state.target_id ?? "") || state.origin !== ORIGIN || state.path !== COMPOSE_PATH ||
      typeof state.upload_ref !== "string" || !/^douyin-upload\/[a-f0-9]{32}$/u.test(state.upload_ref) ||
      typeof state.account !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(state.account) ||
      typeof state.account_claim_key !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(state.account_claim_key) ||
      !IDENTITY_CHECK_MODE_VALUES.has(state.identity_check_mode) ||
      typeof state.direct_human_execution !== "boolean" ||
      typeof state.host_internal_recovery_attempt !== "boolean" ||
      !["PLATFORM_UI_REQUIRED", "NOT_APPLICABLE_REAL_FOOTAGE"].includes(state.aigc_disclosure) ||
      typeof state.aigc_disclosure_required !== "boolean" ||
      !["VERIFIED", "SHARED_PREVIEW", "EXPLICIT_EMPTY", "OPERATOR_ACCEPTED_APPLIED"].includes(state.initial_cover_preview_status) ||
      !(state.bound_self_draft_identity_sha256 === null || HEX64.test(state.bound_self_draft_identity_sha256))) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态包含无效固定字段");
  }
  validateResumeDigestList(state.baseline_matching_row_identity_sha256s, "baseline_matching_row_identity_sha256s");
  requireResumeDigest(state.bound_self_draft_identity_sha256, "bound_self_draft_identity_sha256", { nullable: true });
  if (state.bound_self_draft_identity_sha256 !== null &&
      state.baseline_matching_row_identity_sha256s.includes(state.bound_self_draft_identity_sha256)) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态草稿行与上传前基线行冲突");
  }
  for (const key of [
    "package_digest", "recovery_binding_sha256", "video_sha256", "copy_sha256",
    "portrait_cover_sha256", "landscape_cover_sha256", "copy_fields_sha256",
    "work_match_sha256", "video_file_binding_sha256", "portrait_cover_file_binding_sha256",
    "landscape_cover_file_binding_sha256", "applied_cover_preview_sha256",
    "portrait_cover_preview_sha256", "landscape_cover_preview_sha256"
  ]) requireResumeDigest(state[key], key);
  const initialNullable = state.initial_cover_preview_status === "EXPLICIT_EMPTY";
  requireResumeDigest(state.initial_portrait_cover_preview_sha256, "initial_portrait_cover_preview_sha256", { nullable: initialNullable });
  requireResumeDigest(state.initial_landscape_cover_preview_sha256, "initial_landscape_cover_preview_sha256", { nullable: initialNullable });
  if ((initialNullable && (state.initial_portrait_cover_preview_sha256 !== null ||
      state.initial_landscape_cover_preview_sha256 !== null)) ||
      (!initialNullable && (state.initial_portrait_cover_preview_sha256 === null ||
       state.initial_landscape_cover_preview_sha256 === null))) {
    throw notApplied("DOUYIN_RESUME_STATE_INVALID", "抖音恢复状态初始双封面绑定不一致");
  }
  const exact = {
    platform: PLATFORM,
    package_id: input.packageId,
    intent_id: input.intentId,
    upload_idempotency_key: `${input.intentId}:${PLATFORM}:upload`,
    package_digest: input.packageDigest,
    account: expectedAccount,
    account_claim_key: accountPolicy.accountClaimKey,
    identity_check_mode: accountPolicy.mode,
    direct_human_execution: input.directHumanExecution === true,
    host_internal_recovery_attempt: input.hostInternalRecoveryAttempt === true,
    recovery_binding_sha256: resumeRecoveryBindingDigest(recoveryBinding),
    aigc_disclosure: input.plan.aigc_disclosure,
    aigc_disclosure_required: input.plan.aigc_disclosure === "PLATFORM_UI_REQUIRED",
    video_sha256: sealed.video.sha256,
    copy_sha256: sealed.copy.sha256,
    portrait_cover_sha256: sealed.covers.portrait_3_4.sha256,
    landscape_cover_sha256: sealed.covers.landscape_4_3.sha256,
    copy_fields_sha256: resumeCopyFieldsDigest(copy),
    work_match_sha256: resumeWorkMatchDigest(input.plan.work_match)
  };
  for (const [key, value] of Object.entries(exact)) {
    if (state[key] !== value) {
      throw notApplied("DOUYIN_RESUME_STATE_DRIFT", `抖音恢复状态${key}与当前密封输入不一致`);
    }
  }
  return state;
}

export function createDouyinDriver({ session, clock = Date.now, postSubmitTimeoutMs = 60_000, inspectionCleanupTimeoutMs = 2_000 } = {}) {
  if (!Number.isFinite(postSubmitTimeoutMs) || postSubmitTimeoutMs <= 0 || postSubmitTimeoutMs > 60_000 ||
      !Number.isFinite(inspectionCleanupTimeoutMs) || inspectionCleanupTimeoutMs <= 0 || inspectionCleanupTimeoutMs > 5_000) {
    throw new Error("douyin post-submit timeouts must be positive and bounded");
  }
  if (!isRecord(session)) throw new TypeError("createDouyinDriver requires a session");
  for (const method of ["getPage", "currentUrl", "visibleText", "inspectDouyinUploadSurface", "uploadFile", "typeText", "readValue", "readEditorText", "readEditorSnapshot", "clickText"]) {
    if (typeof session[method] !== "function") throw new TypeError(`douyin session.${method} is required`);
  }
  const uploadAttempts = new Set();
  const submitAttempts = new Set();
  const preparedByRef = new Map();
  const failedOwnedActionPageByPackage = new Map();
  const boundContinuationKey=Symbol('douyin-file-bound-continuation');
  // PB-02 / PB-12: versioned selector map for this platform.
  const selectors = selectorRuntimeFor(PLATFORM);

  async function inspectExistingComposePageCandidates(workText, { currentOperationPage = null } = {}) {
    if (typeof session.pagesForOrigin !== "function" ||
        typeof session.inspectDouyinUploadSurface !== "function") {
      return { complete: false, pages: [], candidates: [] };
    }
    let pages;
    try {
      pages = await session.pagesForOrigin({
        origin: ORIGIN,
        pathPrefixes: ["/creator-micro/content/upload", "/creator-micro/content/post/video"]
      });
    } catch {
      return { complete: false, pages: [], candidates: [] };
    }
    if (!Array.isArray(pages)) return { complete: false, pages: [], candidates: [] };

    const candidates = [];
    let complete = true;
    for (const page of pages) {
      try {
        const pageUrl = await requirePageOrigin(session, page);
        const exactCurrentOperationPage = page === currentOperationPage &&
          (typeof session.ownsActionPage !== "function" || session.ownsActionPage(page) === true);
        const surface = cleanUploadSurface(
          await session.inspectDouyinUploadSurface(page, {
            workText,
            currentOperationPage: exactCurrentOperationPage
          }),
          pageUrl,
          { currentOperationPage: exactCurrentOperationPage }
        );
        const composePath = new URL(pageUrl).pathname.startsWith("/creator-micro/content/post/video");
        if (composePath || uploadSurfaceHasComposeEvidence(surface)) {
          candidates.push({ page, pageUrl, currentOperationPage: exactCurrentOperationPage });
        }
        if (!surface?.complete) complete = false;
      } catch {
        complete = false;
      }
    }
    return { complete, pages, candidates };
  }

  async function inspectOrphanCompose(input) {
    if(input.platform!==PLATFORM||input.origin!==ORIGIN||input.acceptVisiblePreview!==true||
      !HEX64.test(input.sourceVideoSha256??'')||typeof session.describeExistingDouyinCompose!=='function')
      throw notApplied('DOUYIN_ORPHAN_ADOPTION_INVALID','原页采用需要当前视频预览验收范围');
    const inventory=await inspectExistingComposePageCandidates(input.workText);
    if(!inventory.complete||inventory.candidates.length!==1)
      throw notApplied('DOUYIN_ORPHAN_COMPOSE_NOT_UNIQUE','当前真实编辑页不唯一或盘点不完整');
    const page=inventory.candidates[0].page;
    const descriptor=await session.describeExistingDouyinCompose(page);
    const preview=await page.evaluate(readAcceptedVisibleVideoPreview);
    if(!preview)throw notApplied('DOUYIN_ORPHAN_PREVIEW_NOT_READY','当前编辑页没有可见且就绪的视频预览');
    const surface=await session.inspectDouyinUploadSurface(page,{workText:input.workText,currentOperationPage:false});
    if(surface.login_blocked!==false||surface.loading_or_error_visible!==false||surface.old_draft_prompt!==false)
      throw notApplied('DOUYIN_ORPHAN_SURFACE_NOT_READY','当前编辑页登录、加载或旧草稿提示未就绪');
    const shot=await screenshot(session,page,'douyin-existing-compose-before-adoption');
    if(!shot)throw notApplied('DOUYIN_ORPHAN_PREVIEW_NOT_READY','当前编辑页截图未生成');
    const fresh=await session.describeExistingDouyinCompose(page),after=await page.evaluate(readAcceptedVisibleVideoPreview);
    if(JSON.stringify(descriptor)!==JSON.stringify(fresh)||JSON.stringify(preview)!==JSON.stringify(after))
      throw notApplied('DOUYIN_ORPHAN_PREVIEW_DRIFT','候选页面或预览已变化');
    return {descriptor,preview_sha256:textSha256(JSON.stringify(preview)),screenshot_evidence:shot,
      scope:'HUMAN_ACCEPTED_VISIBLE_PREVIEW',byte_identity_verified:false,external_writes_performed:false};
  }

  async function readCreatorWithPages(input, pageProvider, options = {}) {
    try {
      return await readCreatorWithPagesUnlabeled(input, pageProvider, options);
    } catch (error) {
      // Round 9 (B1): a read that throws never proves absence; the most specific
      // list_read set inside wins, anything else is labelled from the error.
      throw attachListRead(error, listReadRecord(false, options?.recoveryInspection === true ? "SEARCH" : "FULL_LIST",
        0, 0, readFailureReason(error)));
    }
  }

  async function readCreatorWithPagesUnlabeled(input, pageProvider, {
    recoveryInspection = false, deadline = Infinity, cachedIdentity = null, onIdentityRead = null,
    managementTimeoutMs = 20_000, readSession = session
  } = {}) {
    assertFixedInput(input, { phase: "readCreator" });
    const expected = parseAccount(input.account);
    const workMatch = assertReadCandidate(input);
    const searchQuery = managementSearchQuery(input, workMatch);
    const mode = identityCheckMode(input);
    const identityCheckPerformed = mode !== CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT;
    const checkAccountManagementActive = () => {
      if (input.inspectAccountManagement === true) input.signal?.throwIfAborted();
    };
    const remaining = (limit) => {
      const timeout = Math.min(limit, deadline - observationNow(session));
      if (timeout <= 0) throw new Error("douyin management verification total deadline exceeded");
      return timeout;
    };
    let homeText = cachedIdentity?.homeText ?? "";
    let observedId = cachedIdentity?.observedId ?? "";
    let idMatch = cachedIdentity?.idMatch ?? false;
    let accountIdentityObservation = null;

    if (identityCheckPerformed && !cachedIdentity) {
      const home = await pageProvider(HOME_URL, "home");
      await requirePageOrigin(readSession, home);
      // `domcontentloaded` fires before the creator-home SPA paints the account
      // identity. Reading immediately produced a false account mismatch even
      // though the stable ID appeared a few seconds later. An explicit or
      // legacy account check therefore waits for exactly this identity surface.
      homeText = await waitVisible(
        readSession,
        home,
        (text) => VISIBLE_DOUYIN_ID.test(text) || LOGIN_MARKERS.test(text),
        "douyin home identity",
        remaining(45_000)
      );
      checkAccountManagementActive();
      if (input.inspectAccountManagement === true) {
        const identity = typeof readSession.evaluate === 'function'
          ? await readSession.evaluate(home, readAccountManagementIdentityField,
            {homeUrl: HOME_URL, loginPattern: LOGIN_MARKERS.source, expectedId: expected.id}) : null;
        observedId = typeof identity?.id === 'string' ? identity.id : '';
        accountIdentityObservation = identity?.diagnostic ?? {reason:'EVALUATE_UNAVAILABLE', checks:{}};
        const sameId = observedId !== '' && observedId === expected.id;
        const currentHomeUrlMatches = sameId ? await readSession.currentUrl(home) === HOME_URL : null;
        idMatch = sameId && currentHomeUrlMatches === true;
        if (currentHomeUrlMatches !== null) accountIdentityObservation.checks.current_home_url_matches = currentHomeUrlMatches;
        accountIdentityObservation.checks.visible_login_marker = LOGIN_MARKERS.test(homeText);
        if (sameId && !currentHomeUrlMatches) accountIdentityObservation.reason = 'HOME_URL_CHANGED';
        else if (accountIdentityObservation.checks.visible_login_marker && idMatch) accountIdentityObservation.reason = 'LOGIN_MARKER_VISIBLE';
      } else {
        const identity = typeof readSession.accountIdentity === "function" ? await readSession.accountIdentity(home) : null;
        observedId = normalize(identity?.id, 200);
        idMatch = observedId ? observedId === expected.id : containsStableId(homeText, expected.id);
      }
      onIdentityRead?.({ homeText, observedId, idMatch });
      checkAccountManagementActive();
      if (input.inspectAccountManagement === true && (!idMatch || LOGIN_MARKERS.test(homeText))) {
        const error = notApplied('DOUYIN_ACCOUNT_MANAGEMENT_IDENTITY_UNVERIFIED', '目标账号未核实，管理页读取保持未知');
        error.accountIdentityObservation = accountIdentityObservation;
        throw error;
      }
    }

    const manage = await pageProvider(MANAGE_URL, "manage");
    await requirePageOrigin(readSession, manage);
    // The management page can keep an unrelated analytics widget in a
    // permanent `加载中…` state after the works list is already usable.  Waiting
    // for that phrase to disappear made a valid logged-in session time out.
    // Readiness is instead tied to the authoritative management surface (or a
    // visible login challenge, which must return a blocked verification row).
    const manageText = await waitVisible(
      readSession,
      manage,
      (text) => MANAGEMENT_MARKERS.test(text) || LOGIN_MARKERS.test(text) || OPERATOR_BLOCK_MARKERS.test(text),
      "douyin management page",
      remaining(45_000)
    );
    checkAccountManagementActive();
    let managementSnapshot = null;
    if (recoveryInspection || input.inspectAccountManagement === true) {
      // An original submitted work may be older than today. Use its visible
      // match immediately; search this same verified page only when it is absent.
      managementSnapshot = await waitForManagementInspection(readSession, manage,
        row => matchesWork(row, input.candidate.workMatch), {timeoutMs: remaining(managementTimeoutMs)});
      recoveryInspection = !managementSnapshot.loginBlocked &&
        !managementSnapshot.operatorBlocked && !managementSnapshot.errorVisible &&
        !managementSnapshot.rows.some(row => matchesWork(row, input.candidate.workMatch));
    }
    let filterFailure = null;
    if (recoveryInspection) {
      if (typeof readSession.prepareDouyinManagementFilter !== "function") {
        throw attachListRead(uncertain(
          "DOUYIN_MANAGEMENT_LIST_READ_UNCERTAIN",
          "抖音恢复核验缺少只读搜索与完整过滤结果能力"
        ), listReadRecord(false, "SEARCH", 0, 0, "FILTER_NOT_APPLIED"));
      }
      const preparedFilter = await readSession.prepareDouyinManagementFilter(
        manage,
        searchQuery
      );
      checkAccountManagementActive();
      if (preparedFilter?.filter_query_bound !== true || preparedFilter?.filtered_results_exhausted !== true) {
        const error=uncertain(
          "DOUYIN_MANAGEMENT_LIST_READ_UNCERTAIN",
          "抖音恢复核验未形成与目标绑定的完整过滤结果"
        );
        error.managementFilterReason=preparedFilter?.diagnostic_reason;
        error.managementFilterObservations=preparedFilter?.diagnostic_observations;
        // An incomplete search census cannot prove absence. It need not hide
        // a positively identified work in the actual management rows either.
        // Only this exhaustion failure may continue, and only MATCH_LATCHED
        // can satisfy it below; input/route/read failures still stop here.
        const lastFilterObservation = preparedFilter?.diagnostic_observations?.at(-1);
        if (preparedFilter?.diagnostic_reason !== 'RESULTS_NOT_EXHAUSTED' ||
            lastFilterObservation?.inputBound !== true || lastFilterObservation?.listRootVerified !== true) {
          throw attachListRead(error, listReadRecord(false, "SEARCH", 0, 0,
            preparedFilter?.diagnostic_reason === 'RESULTS_NOT_EXHAUSTED' ? "LIST_NOT_EXHAUSTED" : "FILTER_NOT_APPLIED"));
        }
        filterFailure = error;
      }
    }
    const duplicateNow = clockNow(clock);
    const matchingRowPredicate = recoveryInspection
      ? (row) => matchesWork(row, input.candidate.workMatch)
      : (row) => sameDayOrStrongerMatch(row, input.candidate.workMatch, duplicateNow);
    if (!managementSnapshot || recoveryInspection) managementSnapshot = await waitForManagementInspection(readSession, manage, matchingRowPredicate, {
      recoveryInspection,
      expectedNeedle: recoveryInspection ? searchQuery : null,
      timeoutMs: remaining(managementTimeoutMs),
    });
    if (filterFailure && managementSnapshot.matchingRowLatched !== true) {
      // Diagnostic projection of this call's final sample; never absence proof.
      if (Number.isSafeInteger(managementSnapshot.matchingRowCount)) {
        filterFailure.managementReadObservation = {
          rowCount: managementSnapshot.rows.length,
          matchingRowCount: managementSnapshot.matchingRowCount,
          ...Object.fromEntries([
            'rawVisibleRowCount', 'rowsTruncated', 'readinessKnown', 'listRootVerified',
            'rowsScopedToList', 'listReady', 'loadingVisible', 'loginBlocked',
            'operatorBlocked', 'errorVisible', 'matchingRowLatched', 'proofKind'
          ].map(key => [key, managementSnapshot[key]]))
        };
      }
      throw attachListRead(filterFailure, douyinListRead(managementSnapshot, {
        recoveryInspection, filterUnexhausted: true,
        matches: Number.isSafeInteger(managementSnapshot.matchingRowCount) ? managementSnapshot.matchingRowCount : 0
      }));
    }
    const rows = managementSnapshot.rows;
    if (managementSnapshot.complete !== true || (!recoveryInspection && managementSnapshot.errorVisible)) {
      throw attachListRead(uncertain(
        "DOUYIN_MANAGEMENT_LIST_READ_UNCERTAIN",
        "抖音作品管理列表未形成稳定的行级或显式空列表证据"
      ), douyinListRead(managementSnapshot, {
        recoveryInspection,
        matches: rows.filter((row) => matchesWork(row, input.candidate.workMatch)).length
      }));
    }
    const operatorVerified = MANAGEMENT_MARKERS.test(manageText) &&
      !OPERATOR_BLOCK_MARKERS.test(manageText) &&
      !(managementSnapshot?.loginBlocked || managementSnapshot?.operatorBlocked || managementSnapshot?.errorVisible);
    const sessionVerified = mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED
      ? !LOGIN_MARKERS.test(homeText) && idMatch
      : (mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE
          ? !LOGIN_MARKERS.test(homeText) && (Boolean(observedId) || VISIBLE_DOUYIN_ID.test(homeText))
          : MANAGEMENT_MARKERS.test(manageText) && !LOGIN_MARKERS.test(manageText) &&
            !(managementSnapshot?.loginBlocked || managementSnapshot?.errorVisible));
    const allWorkMatchingRows = rows.filter((row) => matchesWork(row, input.candidate.workMatch));
    const duplicateRows = rows.filter((row) => sameDayOrStrongerMatch(row, input.candidate.workMatch, duplicateNow));
    const duplicateFound = duplicateRows.length > 0;
    checkAccountManagementActive();
    if (input.inspectAccountManagement === true && (!idMatch || !sessionVerified || !operatorVerified)) {
      throw notApplied('DOUYIN_ACCOUNT_MANAGEMENT_SESSION_UNVERIFIED', '账号或管理权限未核实，禁止管理截图');
    }
    const shot = await screenshot(readSession, manage, "douyin-creator-read");
    checkAccountManagementActive();

    return {
      origin: ORIGIN,
      account: expected.account,
      accountVerified: identityCheckPerformed && idMatch,
      sessionVerified,
      operatorVerified,
      duplicateFound,
      evidence: {
        kind: "douyin-management-row-evidence.v1",
        loginBlocked: LOGIN_MARKERS.test(homeText) || LOGIN_MARKERS.test(manageText),
        accountIdentity: {
          expectedStableId: identityCheckPerformed ? expected.id : null,
          observedStableId: identityCheckPerformed ? (observedId || (idMatch ? expected.id : "UNMATCHED")) : null,
          stableIdMatch: identityCheckPerformed && idMatch
        },
        ...(mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED ? {} : {
          identity_check_mode: mode,
          identity_check_performed: identityCheckPerformed,
          identity_surface_visited: identityCheckPerformed
        }),
        sessionVerified,
        operatorVerified,
        operatorBlocked: OPERATOR_BLOCK_MARKERS.test(manageText) || managementSnapshot.operatorBlocked === true,
        dedupeScope: "SAME_DAY_OR_STRONGER_IF_DATE_MISSING",
        management_row_count: rows.length,
        raw_visible_row_count: managementSnapshot.rawVisibleRowCount,
        rows_truncated: managementSnapshot.rowsTruncated,
        management_negative_proof: !duplicateFound && (recoveryInspection
          ? ["FILTERED_EMPTY_STABLE", "FILTERED_NON_TARGET_ROWS_EXHAUSTED_STABLE"]
          : ["EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"]
        ).includes(managementSnapshot.proofKind)
          ? managementSnapshot.proofKind
          : null,
        management_duplicate_proof: duplicateFound ? "MATCH_LATCHED" : null,
        management_proof_samples: managementSnapshot.sampleCount,
        management_proof_span_ms: managementSnapshot.stableSpanMs,
        list_root_verified: managementSnapshot.listRootVerified,
        rows_scoped_to_list: managementSnapshot.rowsScopedToList,
        empty_scoped_to_list: managementSnapshot.emptyScopedToList,
        filter_query_bound: managementSnapshot.filterQueryBound,
        applied_filter_query: managementSnapshot.appliedFilterQuery,
        filtered_results_exhausted: managementSnapshot.filteredResultsExhausted,
        filtered_empty_state_visible: managementSnapshot.filteredEmptyStateVisible,
        total_work_count: managementSnapshot.totalWorkCount,
        workMatch: input.candidate.workMatch,
        rowCount: rows.length,
        allWorkMatchingRows: allWorkMatchingRows.slice(0, 100),
        matchingRows: duplicateRows.slice(0, 5),
        // Round 9 (B1): whether "not found" here means "not there" (see douyinListRead).
        list_read: douyinReadScope(douyinListRead(managementSnapshot, {
          recoveryInspection, filterUnexhausted: filterFailure !== null, matches: allWorkMatchingRows.length
        }), { loginBlocked: LOGIN_MARKERS.test(homeText) || LOGIN_MARKERS.test(manageText),
          identityCheckPerformed, idMatch, sessionVerified, operatorVerified,
          searchBound: !recoveryInspection || normalize(input.candidate.workMatch?.text ?? "", 2000).includes(searchQuery) }),
        screenshot: shot
      }
    };
  }

  async function readCreator(input) {
    // Round 3 (CDP_PAGE_AMBIGUOUS, approved by the product owner 13 Oct): read on the Host's own read-only
    // tab, opened and closed here, as preflight does. The user's own Douyin tabs
    // are never reused, navigated or counted, so several open tabs never block.
    if (typeof session.newInspectionPage === "function" && typeof session.closeInspectionPage === "function") {
      // Same 90 s page-load allowance the shared page read had.
      return readCreatorOnIndependentPages(input, "douyin-creator-read", { timeoutMs: 90_000, tolerateCloseFailure: true });
    }
    return readCreatorWithPages(input, async (url, purpose) => {
      const opened = await session.getPage({
        origin: ORIGIN,
        url,
        purpose: `douyin-creator-read-${purpose}`,
        exclusive: true
      });
      return opened?.page ?? opened;
    });
  }

  async function readCreatorForRecovery(input, purpose) {
    const ownedInspectionPages = [];
    try {
      return await readCreatorWithPages(input, async (url, pagePurpose) => {
        const opened = await session.newInspectionPage({
          origin: ORIGIN,
          url,
          purpose: `${purpose}-${pagePurpose}`,
        });
        const page = opened?.page ?? opened;
        ownedInspectionPages.push(page);
        return page;
      }, { recoveryInspection: true });
    } finally {
      for (const page of ownedInspectionPages) {
        await session.closeInspectionPage(page).catch(() => {});
      }
    }
  }

  async function readAccountIdentity(input) {
    assertFixedInput(input, { phase: "readAccountIdentity" });
    const expected = parseAccount(input.account);
    if (identityCheckMode(input) !== CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE) {
      throw notApplied(
        "DOUYIN_ACCOUNT_CHECK_EXPLICIT_INTENT_REQUIRED",
        "抖音独立账号核检只接受人工显式单次核检模式"
      );
    }
    // Round 3 (approved 13 Oct): its own read-only tab, closed below; never a user tab.
    const ownTab = typeof session.newInspectionPage === "function" && typeof session.closeInspectionPage === "function";
    const opened = ownTab
      ? await session.newInspectionPage({ origin: ORIGIN, url: MANAGE_URL, purpose: "douyin-account-identity-read-manage", timeoutMs: 90_000 })
      : await session.getPage({
        origin: ORIGIN,
        url: MANAGE_URL,
        purpose: "douyin-account-identity-read-manage",
        exclusive: true
      });
    const manage = opened?.page ?? opened;
    try {
    await requirePageOrigin(session, manage);
    const manageText = await waitVisible(
      session,
      manage,
      (text) => MANAGEMENT_MARKERS.test(text) || LOGIN_MARKERS.test(text) ||
        OPERATOR_BLOCK_MARKERS.test(text) || VISIBLE_DOUYIN_ID.test(text),
      "douyin management account identity",
      45_000
    );
    // Standalone diagnostics must remain on the management surface. If that
    // surface cannot expose a stable ID, return an unmatched result instead of
    // navigating to HOME as a hidden fallback.
    const identity = typeof session.accountIdentity === "function"
      ? await session.accountIdentity(manage)
      : null;
    const observedId = normalize(identity?.id, 200);
    const idMatch = observedId
      ? observedId === expected.id
      : containsStableId(manageText, expected.id);
    const loginBlocked = LOGIN_MARKERS.test(manageText);
    const accountVerified = !loginBlocked && idMatch;
    const sessionVerified = MANAGEMENT_MARKERS.test(manageText) && !loginBlocked;
    const shot = await screenshot(session, manage, "douyin-account-identity-read");
    return {
      origin: ORIGIN,
      account: expected.account,
      accountVerified,
      sessionVerified,
      evidence: {
        kind: "douyin-management-account-identity-evidence.v1",
        identity_check_mode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE,
        identity_check_performed: true,
        identity_surface_visited: true,
        identity_surface: "MANAGE",
        loginBlocked,
        accountIdentity: {
          expectedStableId: expected.id,
          observedStableId: observedId || (accountVerified ? expected.id : null),
          stableIdMatch: accountVerified
        },
        screenshot: shot
      }
    };
    } finally {
      if (ownTab) await session.closeInspectionPage(manage).catch(() => {});
    }
  }

  async function readCreatorOnIndependentPages(input, purposePrefix, { timeoutMs = undefined, tolerateCloseFailure = false } = {}) {
    if (typeof session.newInspectionPage !== "function" || typeof session.closeInspectionPage !== "function") {
      throw notApplied(
        "DOUYIN_SUBMIT_INSPECTION_CAPABILITY_MISSING",
        "抖音提交前后重验需要独立只读检查页能力"
      );
    }
    const inspectionPages = [];
    let result = null;
    let primaryError = null;
    try {
      result = await readCreatorWithPages(input, async (url, purpose) => {
        const opened = await session.newInspectionPage({
          origin: ORIGIN,
          url,
          purpose: `${purposePrefix}-${purpose}`,
          ...(timeoutMs === undefined ? {} : { timeoutMs })
        });
        if (!isRecord(opened) || opened.createdForInspection !== true || !opened.page) {
          throw notApplied(
            "DOUYIN_SUBMIT_INSPECTION_PAGE_INVALID",
            "抖音重验未取得Host新建的独立只读检查页"
          );
        }
        inspectionPages.push(opened.page);
        return opened.page;
      });
    } catch (error) {
      primaryError = error;
    }

    let closeError = null;
    for (const page of inspectionPages.reverse()) {
      try { await session.closeInspectionPage(page); }
      catch (error) { closeError ??= error; }
    }
    if (primaryError) throw primaryError;
    // A plain read keeps its result if its own tab fails to close (as the
    // account read does); the submit re-checks still fail closed.
    if (closeError && !tolerateCloseFailure) {
      throw notApplied(
        "DOUYIN_SUBMIT_INSPECTION_CLOSE_FAILED",
        "抖音独立只读检查页未能完整关闭"
      );
    }
    return result;
  }

  async function inspectUncertainUpload(input) {
    assertFixedInput(input, { phase: "inspectUncertainUpload" });
    const expected = parseAccount(input.account);
    const mode = identityCheckMode(input);
    const workMatch = assertReadCandidate(input);
    const accountManagementOnly = input.inspectAccountManagement === true;
    if (accountManagementOnly && (mode !== CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED || input.inspectExistingDraft)) {
      throw notApplied('DOUYIN_ACCOUNT_MANAGEMENT_INPUT_INVALID', '账号管理页读取不允许跳过身份核检或读取草稿');
    }
    const managementBinding = readManagementBinding(input);
    const recoveryBinding = readRecoveryBinding(input);
    const expectedFailedSurface = recoveryBinding === null
      ? null
      : failedOwnedActionPageByPackage.get(recoveryBinding.packageDigest) ?? null;
    const observedPageUrls = [];
    const screenshotDigests = [];
    const screenshotEvidence = [];
    const existingSurfaces = [];
    const inspectionFailures=[];
    let existingDraftInspection=null;
    let visibleResult = null;
    let managementRowsComplete = false;
    const recordFailure=(stage,error)=>inspectionFailures.push({stage,
      error_type:['TypeError','ReferenceError','SyntaxError'].includes(error?.name)?error.name:'Error',
      ...(typeof error?.managementFilterReason==='string'?{filter_reason:error.managementFilterReason}:{}),
      ...(Array.isArray(error?.managementFilterObservations)?{filter_observations:error.managementFilterObservations}:{}),
      ...(error?.managementReadObservation?{management_read_observation:error.managementReadObservation}:{}),
      ...(error?.accountIdentityObservation?{account_identity:error.accountIdentityObservation}:{}),
      source_locations:[...new Set(String(error?.stack??'').match(/(?:cdp-session|douyin)\.js:\d+:\d+/g)??[])].slice(0,6)});
    let canonicalSurface = null;
    let canonicalSurfaceOutcome = "NOT_OBSERVED";
    let current = null;
    // Round 9 (B1): the management list read's completeness (filtered read).
    let managementListRead = null;
    let complete = true;
    let preexistingPages = [];

    if (!accountManagementOnly && (typeof session.pagesForOrigin !== "function" || typeof session.inspectDouyinUploadSurface !== "function" ||
        typeof session.newInspectionPage !== "function" || typeof session.closeInspectionPage !== "function")) {
      complete = false;
    } else if (!accountManagementOnly) {
      try {
        preexistingPages = await session.pagesForOrigin({
          origin: ORIGIN,
          pathPrefixes: ["/creator-micro/content/upload", "/creator-micro/content/post/video"]
        });
        if (!Array.isArray(preexistingPages)) {
          preexistingPages = [];
          complete = false;
        }
      } catch {
        preexistingPages = [];
        complete = false;
      }
    }

    for (let index = 0; index < preexistingPages.length; index += 1) {
      const page = preexistingPages[index];
      try {
        const url = await requirePageOrigin(session, page);
        const currentOperationPage = Boolean(
          expectedFailedSurface && expectedFailedSurface.page === page &&
          expectedFailedSurface.idempotencyKey === recoveryBinding?.failedUploadIdempotencyKey &&
          typeof session.ownsActionPage === "function" && session.ownsActionPage(page) === true
        );
        // Observe the operator-owned page in place. Never navigate it and never
        // close it: an initially empty SPA shell can restore a real compose
        // state later in the bounded window, which must latch as remote effect.
        const observation = await waitForUploadSurfaceInspection(
          session,
          page,
          workMatch.text,
          url,
          { currentOperationPage }
        );
        const surface = observation.surface;
        if (surface && observation.readFailure) inspectionFailures.push(observation.readFailure);
        if (!surface) {
          inspectionFailures.push(observation.readFailure??{stage:'UPLOAD_SURFACE',error_type:'Error',source_locations:[]});
          complete = false;
          continue;
        }
        if (!["CLEAN_EMPTY_STABLE", "REMOTE_EFFECT_PRESENT"].includes(observation.outcome)) complete = false;
        existingSurfaces.push({
          ...surface,
          owned_action_page: typeof session.ownsActionPage === "function" && session.ownsActionPage(page) === true,
          failed_surface_bound_to_current_attempt: Boolean(
            expectedFailedSurface && expectedFailedSurface.page === page &&
            expectedFailedSurface.idempotencyKey === recoveryBinding?.failedUploadIdempotencyKey
          ),
        });
        observedPageUrls.push(surface.page_url);
        const shot = await screenshot(session, page, `douyin-uncertain-existing-${index + 1}`);
        pushScreenshotEvidence(screenshotDigests, screenshotEvidence, shot);
        if (!shot) complete = false;
      } catch {
        complete = false;
      }
    }

    const creatorInspectionPages = [];
    const accountReadDeadline = accountManagementOnly ? observationNow(session) + postSubmitTimeoutMs : Infinity;
    const accountReadBudget = accountManagementOnly ? postSubmitReadBudget(session, postSubmitTimeoutMs, input.signal) : null;
    if (accountReadBudget && typeof session.prepareDouyinManagementFilter === 'function') {
      accountReadBudget.readSession.prepareDouyinManagementFilter = (page, query) => accountReadBudget.run(() =>
        session.prepareDouyinManagementFilter(page, query, accountReadBudget.run));
    }
    const closingAccountPages = new Set();
    const closeAccountPage = async page => {
      if (closingAccountPages.has(page)) return false;
      closingAccountPages.add(page);
      let closed = false;
      await boundedReadCleanup(async () => { await session.closeInspectionPage(page); closed = true; }, inspectionCleanupTimeoutMs);
      return closed;
    };
    try {
      const readCreator = () => readCreatorWithPages(input, async (url, purpose) => {
        if (accountManagementOnly) input.signal?.throwIfAborted();
        accountReadBudget?.remaining();
        const opened = await session.newInspectionPage({
          origin: ORIGIN,
          url,
          purpose: `douyin-uncertain-${purpose}`,
          ...(accountReadBudget ? {timeoutMs: Math.min(15_000, accountReadBudget.remaining())} : {})
        });
        if (accountManagementOnly && (!isRecord(opened) || opened.createdForInspection !== true || !opened.page)) {
          throw notApplied('DOUYIN_ACCOUNT_MANAGEMENT_PAGE_INVALID', '账号管理页读取需要Host新建的独立检查页');
        }
        const page = opened?.page ?? opened;
        if (accountReadBudget) {
          try { accountReadBudget.remaining(); }
          catch (error) { await closeAccountPage(page); throw error; }
        }
        creatorInspectionPages.push(page);
        if (accountManagementOnly) input.signal?.throwIfAborted();
        observedPageUrls.push(url);
        return page;
      }, { recoveryInspection: !accountManagementOnly, ...(accountReadBudget ? {
        deadline: accountReadDeadline, readSession: accountReadBudget.readSession
      } : {}) });
      current = accountReadBudget ? await accountReadBudget.run(readCreator) : await readCreator();
      managementListRead = current.evidence?.list_read ?? null;
      pushScreenshotEvidence(screenshotDigests, screenshotEvidence, current.evidence?.screenshot);
      if (!current.evidence?.screenshot) complete = false;
      // A seen match still proves remote effect, but truncated/mismatched
      // mounted rows cannot prove that this is the unique visible result.
      managementRowsComplete = current.evidence?.rows_truncated === false &&
        Number.isInteger(current.evidence?.raw_visible_row_count) &&
        current.evidence.raw_visible_row_count === current.evidence.management_row_count;
      if (!managementRowsComplete) complete = false;
      const visibleRows = current.evidence?.allWorkMatchingRows ?? [];
      if (managementRowsComplete && visibleRows.length === 1 && current.sessionVerified && current.operatorVerified &&
          (mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT || current.accountVerified) &&
          current.evidence?.screenshot) {
        visibleResult = visibleManagementEvidence(visibleRows[0], workMatch, clockNow(clock), "STATUS_READ");
      }
    } catch(error) {
      recordFailure('MANAGEMENT_READ',error);
      managementListRead = error?.list_read ?? listReadRecord(false, "SEARCH", 0, 0, readFailureReason(error));
      complete = false;
      // Retain the failing read surface, not just a generic wrapped error.
      // Never capture a login/QR challenge or an unverified route.
      const manage=creatorInspectionPages.at(-1);
      if (!accountManagementOnly) try {
        const url=new URL(await requirePageOrigin(session,manage));
        const text=normalize(await session.visibleText(manage),20000);
        if(url.pathname==='/creator-micro/content/manage'&&MANAGEMENT_MARKERS.test(text)&&!LOGIN_MARKERS.test(text))
          pushScreenshotEvidence(screenshotDigests,screenshotEvidence,await screenshot(session,manage,'douyin-management-read-diagnostic'));
      }catch{}
    } finally {
      accountReadBudget?.stop();
      for (const page of creatorInspectionPages) {
        try {
          if (accountReadBudget) {
            if (!await closeAccountPage(page)) throw new Error('douyin account management inspection close incomplete');
          } else await session.closeInspectionPage(page);
        }
        catch (error) {
          complete = false;
          if (accountManagementOnly) recordFailure('MANAGEMENT_READ', error);
        }
      }
    }

    if (accountManagementOnly) {
      if (input.signal?.aborted) complete = false;
      const verified = complete && managementRowsComplete && current?.accountVerified === true &&
        current?.sessionVerified === true && current?.operatorVerified === true;
      const result = verified ? visibleResult : null;
      return {
        origin: ORIGIN, account: expected.account,
        decision: result ? 'REMOTE_EFFECT_PRESENT' : 'UNRESOLVED',
        recoveryState: result ? 'MANAGEMENT_EFFECT_PRESENT' : 'UNRESOLVED',
        remoteEffect: result ? 'PRESENT' : 'UNKNOWN',
        ...(result ? { visibleManagementEvidence: result } : {}),
        evidence: {
          schema_version: 'douyin-account-management-read.v1',
          inspection_scope: 'ACCOUNT_MANAGEMENT_ONLY',
          complete: complete && managementRowsComplete,
          account_verified: current?.accountVerified === true,
          session_verified: current?.sessionVerified === true,
          operator_verified: current?.operatorVerified === true,
          identity_check_mode: mode,
          management_matching_rows: Array.isArray(current?.evidence?.allWorkMatchingRows)
            ? current.evidence.allWorkMatchingRows.length : null,
          management_row_identity: verified && current?.evidence?.allWorkMatchingRows?.length === 1
            ? stableRowIdentity(current.evidence.allWorkMatchingRows[0]) : null,
          inspection_failures: inspectionFailures,
          observed_page_urls: [...new Set(observedPageUrls)],
          screenshot_digests: screenshotDigests,
          screenshot_evidence: screenshotEvidence,
          list_read: managementListRead ?? listReadRecord(false, "SEARCH", 0, 0, "READ_FAILED"),
        },
      };
    }

    if (!visibleResult && typeof session.inspectDouyinUploadSurface === "function") {
      let inspectionPage = null;
      try {
        const opened = await session.newInspectionPage({
          origin: ORIGIN,
          url: UPLOAD_URL,
          purpose: "douyin-uncertain-upload"
        });
        const page = opened?.page ?? opened;
        inspectionPage = page;
        const url = await requirePageOrigin(session, page);
        const observation = await waitForUploadSurfaceInspection(session, page, workMatch.text, url);
        canonicalSurface = observation.surface;
        canonicalSurfaceOutcome = observation.outcome;
        if (canonicalSurface && observation.readFailure) inspectionFailures.push(observation.readFailure);
        if (!canonicalSurface) {complete = false;inspectionFailures.push(observation.readFailure??{stage:'UPLOAD_SURFACE',error_type:'Error',source_locations:[]});}
        else {
          observedPageUrls.push(canonicalSurface.page_url);
          if (!["CLEAN_EMPTY_STABLE", "REMOTE_EFFECT_PRESENT"].includes(observation.outcome)) complete = false;
        }
        const shot = await screenshot(session, page, "douyin-uncertain-upload");
        pushScreenshotEvidence(screenshotDigests, screenshotEvidence, shot);
        if (!shot) complete = false;
        if(input.inspectExistingDraft===true) {
          if(current?.accountVerified===true&&current?.sessionVerified===true&&current?.operatorVerified===true&&
            canonicalSurface?.old_draft_prompt===true&&canonicalSurface?.login_blocked===false&&
            typeof session.inspectDouyinExistingDraft==='function') {
            existingDraftInspection=await session.inspectDouyinExistingDraft(page);
            if(existingDraftInspection?.status==='DRAFT_SURFACE_READ')
              pushScreenshotEvidence(screenshotDigests,screenshotEvidence,await screenshot(session,page,'douyin-existing-draft-read'));
          } else existingDraftInspection={status:'DRAFT_INSPECTION_PRECONDITION_BLOCKED',navigation_click_attempted:false};
        }
      } catch(error) {
        recordFailure('CANONICAL_UPLOAD_READ',error);
        complete = false;
      } finally {
        if (inspectionPage) {
          try { await session.closeInspectionPage(inspectionPage); } catch { complete = false; }
        }
      }
    }

    const matchingRows = Array.isArray(current?.evidence?.allWorkMatchingRows)
      ? current.evidence.allWorkMatchingRows
      : [];
    if (current && !Array.isArray(current.evidence?.allWorkMatchingRows)) complete = false;
    const managementMatchingRows = matchingRows.length;
    const matchingRowStatuses = matchingRows.map((row) => classifyManagementStatus(row));
    const boundManagementRows = managementBinding === null
      ? []
      : matchingRows.filter((row) => stableRowIdentity(row) === managementBinding.rowIdentity);
    const managementBindingVerified = managementRowsComplete && managementBinding !== null && boundManagementRows.length === 1;
    const draftMatchingRows = matchingRowStatuses.filter((status) => status === "NOT_SUBMITTED").length;
    const surfaces = [
      ...existingSurfaces,
      ...(canonicalSurface ? [{ ...canonicalSurface, owned_action_page: false }] : []),
    ];
    const selectedCounts = surfaces.map((surface) => surface.video_files_selected);
    const videoFilesSelected = surfaces.length > 0 && selectedCounts.every((count) => Number.isInteger(count) && count >= 0)
      ? selectedCounts.reduce((sum, count) => sum + count, 0)
      : null;
    const stagedOrProgressVisible = surfaces.some((surface) =>
      (surface.video_files_selected ?? 0) > 0 || surface.compose_content_present || surface.cover_state_present ||
      surface.submit_state_present || surface.progress_state_present || surface.active_upload_state_present
    );
    const workMarkerVisible = managementMatchingRows > 0 || surfaces.some((surface) => surface.work_marker_visible);
    const existingComposePages = existingSurfaces.filter(uploadSurfaceHasComposeEvidence).length;
    const observedUrls = [...new Set(observedPageUrls)];
    const accountVerified = current?.accountVerified === true;
    const sessionVerified = current?.sessionVerified === true;
    const operatorVerified = current?.operatorVerified === true;
    const managementNegativeProof = [
      "FILTERED_EMPTY_STABLE",
      "FILTERED_NON_TARGET_ROWS_EXHAUSTED_STABLE",
    ].includes(
      current?.evidence?.management_negative_proof
    )
      ? current.evidence.management_negative_proof
      : null;
    const failureSurfaceCount = surfaces.filter((surface) => surface.upload_failure_visible === true).length;
    const ownedFailureSurfaceCount = surfaces.filter((surface) =>
      surface.upload_failure_visible === true && surface.owned_action_page === true
    ).length;
    const unownedFailureSurfaceCount = surfaces.filter((surface) =>
      surface.upload_failure_visible === true && surface.owned_action_page !== true
    ).length;
    const failedSurfaceBoundToCurrentAttempt = surfaces.filter((surface) =>
      surface.upload_failure_visible === true && surface.failed_surface_bound_to_current_attempt === true
    ).length === 1;
    const failureRegionCount = surfaces.every((surface) => Number.isInteger(surface.upload_failure_region_count))
      ? surfaces.reduce((sum, surface) => sum + surface.upload_failure_region_count, 0)
      : null;
    const activeSurfaceCount = surfaces.filter((surface) => surface.active_upload_state_present === true).length;
    const progressSurfaceCount = surfaces.filter((surface) => surface.progress_state_present === true).length;
    const blockedSurfaceCount = surfaces.filter((surface) =>
      surface.login_blocked === true || surface.loading_or_error_visible === true ||
      surface.upload_activity_ambiguous === true
    ).length;
    const inconsistentFailureSurfaceCount = surfaces.filter((surface) =>
      !Number.isInteger(surface.upload_failure_region_count) ||
      surface.upload_failure_visible !== (surface.upload_failure_region_count === 1)
    ).length;
    const composeReadySurfaceCount = surfaces.filter((surface) =>
      surface.complete === true && surface.active_upload_state_present === false &&
      surface.progress_state_present === false && surface.upload_failure_visible === false &&
      surface.upload_activity_ambiguous !== true &&
      surface.upload_failure_region_count === 0 && surface.login_blocked === false &&
      surface.loading_or_error_visible === false && surface.old_draft_prompt === false &&
      (surface.compose_content_present || surface.cover_state_present ||
       surface.submit_state_present || surface.work_marker_visible)
    ).length;
    const remoteEffectPresent = managementMatchingRows > 0 || draftMatchingRows > 0 ||
      (videoFilesSelected !== null && videoFilesSelected > 0) || stagedOrProgressVisible || workMarkerVisible ||
      failureSurfaceCount > 0 || (failureRegionCount !== null && failureRegionCount > 0) || surfaces.some(surface=>surface.old_draft_prompt===true);
    const identityPolicyVerified = mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT || accountVerified;
    const managementNegativeVerified = managementMatchingRows === 0 && draftMatchingRows === 0 &&
      managementNegativeProof !== null;
    const recoveryVerificationReady = identityPolicyVerified && sessionVerified && operatorVerified &&
      managementNegativeVerified;
    const allUploadSurfacesComplete = surfaces.length > 0 && surfaces.every((surface) => surface.complete === true);
    const minimumObservedPageCount = mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT ? 2 : 3;
    const cleanEmptySurface = canonicalSurfaceOutcome === "CLEAN_EMPTY_STABLE" && canonicalSurface?.complete === true &&
      canonicalSurface.empty_uploader_marker === true &&
      canonicalSurface.login_blocked === false && canonicalSurface.loading_or_error_visible === false;
    const otherEffectSurfaceCount = surfaces.filter((surface) => {
      // The expected failure marker itself is not a remote effect, but the page
      // that owns it receives no blanket exemption. A selected file, compose,
      // cover, submit, progress, or work marker on that same page must block a
      // second upload just as it would on any other surface.
      return (surface.video_files_selected ?? 0) > 0 || surface.compose_content_present === true ||
        surface.cover_state_present === true || surface.submit_state_present === true ||
        surface.progress_state_present === true || surface.active_upload_state_present === true ||
        surface.work_marker_visible === true || surface.login_blocked === true ||
        surface.loading_or_error_visible === true || surface.old_draft_prompt===true;
    }).length;
    const noVisibleRemoteResult = complete && recoveryVerificationReady &&
      managementMatchingRows === 0 && draftMatchingRows === 0 && existingComposePages === 0 &&
      videoFilesSelected === 0 && stagedOrProgressVisible === false && workMarkerVisible === false &&
      cleanEmptySurface && observedUrls.length >= minimumObservedPageCount && screenshotDigests.length >= 2;
    const failureCandidate = complete && allUploadSurfacesComplete && recoveryVerificationReady &&
      failureSurfaceCount === 1 && failureRegionCount === 1 && inconsistentFailureSurfaceCount === 0 &&
      ownedFailureSurfaceCount === 1 && activeSurfaceCount === 0 && progressSurfaceCount === 0 &&
      blockedSurfaceCount === 0 && unownedFailureSurfaceCount === 0 &&
      failedSurfaceBoundToCurrentAttempt && otherEffectSurfaceCount === 0 && videoFilesSelected === 0 &&
      stagedOrProgressVisible === false && workMarkerVisible === false &&
      existingComposePages === 1 && cleanEmptySurface;
    const failureEvidenceAmbiguous = inconsistentFailureSurfaceCount > 0 || failureSurfaceCount > 1 ||
      (failureRegionCount !== null && failureRegionCount > 1) ||
      surfaces.some((surface) => surface.upload_activity_ambiguous === true) ||
      (failureSurfaceCount > 0 && (activeSurfaceCount > 0 || progressSurfaceCount > 0 || blockedSurfaceCount > 0));
    let recoveryState = "UNRESOLVED";
    if (managementBindingVerified) {
      recoveryState = ({
        PUBLISHED: "MANAGEMENT_PUBLISHED",
        UNDER_REVIEW: "MANAGEMENT_UNDER_REVIEW",
        REJECTED: "MANAGEMENT_REJECTED",
        NOT_SUBMITTED: "MANAGEMENT_DRAFT"
      })[classifyManagementStatus(boundManagementRows[0])] ?? "MANAGEMENT_EFFECT_PRESENT";
    } else if (managementMatchingRows > 0) {
      recoveryState = managementMatchingRows > 1 ? "AMBIGUOUS" : "MANAGEMENT_EFFECT_PRESENT";
    } else if (failureEvidenceAmbiguous) recoveryState = "AMBIGUOUS";
    else if (failureCandidate) recoveryState = "UPLOAD_FAILED_CONFIRMED_CANDIDATE";
    else if (activeSurfaceCount > 0 || progressSurfaceCount > 0) recoveryState = "UPLOAD_ACTIVE";
    else if (recoveryVerificationReady && composeReadySurfaceCount === 1) recoveryState = "COMPOSE_READY";
    else if (noVisibleRemoteResult) recoveryState = "NO_VISIBLE_REMOTE_RESULT";
    else if (remoteEffectPresent) recoveryState = "AMBIGUOUS";
    const remoteEffect = [
      "MANAGEMENT_PUBLISHED", "MANAGEMENT_UNDER_REVIEW", "MANAGEMENT_REJECTED", "MANAGEMENT_DRAFT",
      "MANAGEMENT_EFFECT_PRESENT", "UPLOAD_ACTIVE", "COMPOSE_READY"
    ].includes(recoveryState)
      ? "PRESENT"
      : (["UPLOAD_FAILED_CONFIRMED_CANDIDATE", "NO_VISIBLE_REMOTE_RESULT"].includes(recoveryState)
          ? "PROVEN_ABSENT"
          : "UNKNOWN");
    const decision = failureCandidate
      ? "RETRY_SAFE_CONFIRMED_NO_REMOTE_EFFECT"
      : (remoteEffectPresent
      ? "REMOTE_EFFECT_PRESENT"
      : (noVisibleRemoteResult ? "NO_VISIBLE_REMOTE_RESULT" : "UNRESOLVED"));

    const blockerCode = existingComposePages >= 2
      ? "DOUYIN_MULTIPLE_COMPOSE_PAGES"
      : null;

    return {
      origin: ORIGIN,
      account: expected.account,
      decision,
      recoveryState,
      remoteEffect,
      ...(visibleResult ? {visibleManagementEvidence: visibleResult} : {}),
      ...(blockerCode ? { blockerCode } : {}),
      evidence: {
        schema_version: "douyin-uncertain-outcome-evidence.v1",
        complete,
        inspection_failures:inspectionFailures,
        ...(input.inspectExistingDraft===true?{existing_draft_inspection:existingDraftInspection??{status:'READ_UNCERTAIN',navigation_click_attempted:null}}:{}),
        account_verified: accountVerified,
        session_verified: sessionVerified,
        operator_verified: operatorVerified,
        identity_check_mode: mode,
        management_matching_rows: managementMatchingRows,
        bound_management_rows: boundManagementRows.length,
        bound_management_row_identity: managementBindingVerified
          ? stableRowIdentity(boundManagementRows[0])
          : null,
        management_binding_provided: managementBinding !== null,
        management_binding_verified: managementBindingVerified,
        draft_matching_rows: draftMatchingRows,
        management_negative_proof: managementNegativeProof,
        existing_compose_pages: existingComposePages,
        old_draft_prompt_count:surfaces.filter(surface=>surface.old_draft_prompt===true).length,
        ...(blockerCode ? { blocker_code: blockerCode } : {}),
        video_files_selected: videoFilesSelected,
        failure_surface_count: failureSurfaceCount,
        owned_failure_surface_count: ownedFailureSurfaceCount,
        unowned_failure_surface_count: unownedFailureSurfaceCount,
        failed_surface_bound_to_current_attempt: failedSurfaceBoundToCurrentAttempt,
        failure_region_count: failureRegionCount,
        active_surface_count: activeSurfaceCount,
        progress_surface_count: progressSurfaceCount,
        blocked_surface_count: blockedSurfaceCount,
        other_effect_surface_count: otherEffectSurfaceCount,
        canonical_upload_clean_empty: cleanEmptySurface,
        empty_uploader_marker: canonicalSurface?.empty_uploader_marker === true,
        staged_or_progress_visible: stagedOrProgressVisible,
        work_marker_visible: workMarkerVisible,
        observed_page_urls: observedUrls,
        screenshot_digests: screenshotDigests,
        screenshot_evidence: screenshotEvidence,
        // Round 9 (B1): the management part's list-read completeness only (the
        // upload surfaces are separate evidence above).
        list_read: managementListRead ?? listReadRecord(false, "SEARCH", 0, 0, "READ_FAILED")
      }
    };
  }

  async function inspectBoundCompose(input) {
    const binding=input?.composePageBinding;
    if(input?.origin!==ORIGIN||binding?.origin!==ORIGIN||![UPLOAD_PATH,COMPOSE_PATH].includes(binding.path))
      throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','原页诊断需要固定抖音页面归属');
    let resolved;
    try {resolved=await session.readBoundActionPage(binding);}
    catch(error) {
      // The single permitted SPA transition retains the exact CDP target.
      if(binding.path!==UPLOAD_PATH||error?.code!=='ACTION_PAGE_BINDING_DRIFT')throw error;
      resolved=await session.readBoundActionPage({...binding,path:COMPOSE_PATH});
    }
    const page=resolved.page;
    const raw=await session.inspectDouyinUploadSurface(page,{workText:input.workText,currentOperationPage:true});
    const surface=normalizeUploadSurfaceActivity(raw,{currentOperationPage:true});
    const file=await sealedFileBindingSnapshot(page,VIDEO_SELECTOR,input.sourceVideo);
    const preview=await page.evaluate(readDouyinBoundVideoPreview,{expectedSize:input.sourceVideo.byteSize,expectedSha256:input.sourceVideo.sha256});
    const cached=preview.source_kind==='REMOTE'&&typeof session.readDouyinCachedVideoResource==='function'
      ?await session.readDouyinCachedVideoResource({binding:{target_id:binding.target_id,origin:ORIGIN,path:COMPOSE_PATH},expectedSize:input.sourceVideo.byteSize,expectedSha256:input.sourceVideo.sha256,allowCurrentResourceRead:false}):null;
    const transcode=preview.source_kind==='REMOTE'&&input.inspectCurrentPreview===true&&surface.login_blocked===false&&surface.loading_or_error_visible===false
      ?await verifyCurrentTranscodedPreview(page,input.sourceVideo):null;
    const after=await session.readBoundActionPage({target_id:binding.target_id,origin:ORIGIN,path:resolved.path});
    if(after.page!==page)throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','只读期间原页漂移');
    const activity=raw?.upload_activity_evidence;
    const cover=await composeCoverPreviewSnapshot(page);
    const cleanSurface=cleanUploadSurface(raw,ORIGIN+resolved.path,{currentOperationPage:true});
    const emptyUploaderVerified=resolved.path===UPLOAD_PATH &&
      uploadSurfaceInspectionState(cleanSurface)==='CLEAN_EMPTY' &&
      !uploadSurfaceHasComposeEvidence(cleanSurface) &&
      cleanSurface.video_file_inputs===1 && file.observationStatus==='READ' &&
      file.candidateInputCount===1 && file.selectedInputCount===0 && file.selectedFileCount===0 &&
      preview?.count===0 &&
      ['portrait_3_4','landscape_4_3'].every(role=>cover?.roleObservations?.[role]?.state==='ABSENT');
    const coverDom=await page.evaluate(readCoverDomDiagnosticsFor(PLATFORM));
    const modernCoverEditor=await page.evaluate(readModernDouyinCoverEditor,{role:'portrait_3_4'});
    const loadedPortraitCover=await page.evaluate(readDouyinLoadedCover,{expectedSize:input.sourceCover?.byteSize,expectedSha256:input.sourceCover?.sha256});
    const screenshotEvidence=surface?.login_blocked===false&&surface?.loading_or_error_visible===false
      ?await screenshot(session,page,'douyin-bound-compose-read'):null;
    // Bind the complete observation, including late cover and screenshot reads.
    const final=await session.readBoundActionPage({target_id:binding.target_id,origin:ORIGIN,path:resolved.path});
    if(final.page!==page||final.path!==resolved.path)
      throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','完整只读结束时原页漂移');
    return {bound_page_verified:true,path:resolved.path,video_file_sha256_matched:file.verified===true,
      empty_uploader_verified:emptyUploaderVerified,
      observation:surface,activity:activity??null,preview,cached,transcode,cover_baseline:cover,cover_dom:coverDom,
      modern_cover_editor:modernCoverEditor,loaded_portrait_cover:loadedPortraitCover,
      screenshot_evidence:screenshotEvidence,publication_or_retry_permission:false};
  }

  async function abandonResumeCollision(input) {
    assertPublicationModeImplemented(PLATFORM,input?.plan);
    assertFixedInput(input,{phase:'resumeCompose',needsPlan:true});
    const expected=assertPlan(input.plan,{directHumanExecution:input.directHumanExecution===true});
    const policy=writeAccountPolicy(input,expected,'douyin.abandonResumeCollision');
    const b=input.composePageBinding,state=input.resumeState;
    if(!b||b.origin!==ORIGIN||b.path!==COMPOSE_PATH||state?.target_id!==b.target_id||
       state.intent_id!==input.intentId||state.package_digest!==input.packageDigest||
       state.video_sha256!==input.sourceVideo?.sha256||typeof input.beforeClose!=='function')
      throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','清理仅允许精确历史原页');
    const source=await verifySealedAsset(input.sourceVideo,'collision source video');
    const negative=async()=>{
      const creator=await readCreatorOnIndependentPages({platform:PLATFORM,origin:ORIGIN,account:expected.account,
        identityCheckMode:managementReadMode(policy),candidate:{assetSha256:source.sha256,workMatch:input.plan.work_match,
          ...(input.plan.work_search_query?{searchQuery:input.plan.work_search_query}:{})}},'douyin-collision-cleanup');
      const e=creator.evidence;
      if(!creatorAccessVerified(creator,policy)||creator.duplicateFound!==false||
        !Array.isArray(e?.allWorkMatchingRows)||e.allWorkMatchingRows.length!==0||e.rows_truncated!==false||
        !['EXPLICIT_EMPTY_STABLE','NON_TARGET_ROWS_STABLE'].includes(e.management_negative_proof))
        throw notApplied('DOUYIN_COLLISION_CLEANUP_NOT_EMPTY','作品/草稿阴性证明未通过，不关闭原页或重新上传');
      return {session_verified:true,operator_verified:true,matching_rows:0,
        management_negative_proof:e.management_negative_proof,screenshot_evidence:e.screenshot};
    };
    let resolved;
    try{resolved=await session.readBoundActionPage(b);}
    catch(error){if(error?.code!=='ACTION_PAGE_BINDING_NOT_FOUND')throw error;}
    const before=await negative();
    if(resolved) {
      const page=resolved.page,inventory=await inspectExistingComposePageCandidates(input.plan.work_match.text,{currentOperationPage:page});
      if(!inventory.complete||inventory.candidates.length!==1||inventory.candidates[0].page!==page)
        throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','原target不是唯一编辑页');
      const copy=parseApprovedCopy(input.plan.copy.inline,input.plan.work_match);
      const checkOriginalPage=async(requireOwned=false)=>{
        if((await session.readBoundActionPage(b)).page!==page||requireOwned&&session.ownsActionPage(page)!==true)
          throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','关闭前原页或归属漂移');
        const title=normalize(await session.readValue(page,TITLE_SELECTOR),200);
        const captionVerified=await verifyStableCaptionBinding(session,page,copy.caption);
        const covers=await composeCoverPreviewSnapshot(page);
        const file=await sealedFileBindingSnapshot(page,VIDEO_SELECTOR,source);
        if(title!==copy.title||!captionVerified||covers.status!=='VERIFIED'||covers.digest!==state.applied_cover_preview_sha256||
          !file.verified&&(file.selectedFileCount!==0||file.selectedInputCount!==0))
          throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','原页内容或选中文件漂移，保留页面');
        if((await session.readBoundActionPage(b)).page!==page||requireOwned&&session.ownsActionPage(page)!==true)
          throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','关闭前原页或归属漂移');
        // Keep the structured activity observation last, after all awaited
        // content and ownership reads and after adoption on the final check.
        const raw=await session.inspectDouyinUploadSurface(page,{workText:input.plan.work_match.text,currentOperationPage:true});
        const surface=normalizeUploadSurfaceActivity(raw,{currentOperationPage:true});
        if(surface.login_blocked!==false||surface.loading_or_error_visible!==false||surface.old_draft_prompt!==false||
          surface.active_upload_state_present!==false||surface.progress_state_present!==false||surface.upload_activity_ambiguous!==false||
          raw?.upload_activity_evidence?.state!=='INACTIVE'||raw.upload_activity_evidence.region_count!==0)
          throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','原页活动状态漂移，保留页面');
      };
      await checkOriginalPage();
      const shot=await screenshot(session,page,'douyin-collision-before-close');
      if(!shot)throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','关闭前证据缺失');
      await input.beforeClose({management:before,screenshot_evidence:shot});
      const adopted=await session.adoptBoundActionPage(b);
      if(adopted.page!==page||session.ownsActionPage(page)!==true)
        throw notApplied('DOUYIN_COLLISION_CLEANUP_BINDING_INVALID','原页归属不明');
      await checkOriginalPage(true);
      await session.closeActionPage(page);
      if(!page.isClosed())throw notApplied('DOUYIN_COLLISION_CLEANUP_NOT_EMPTY','原页未关闭');
      preparedByRef.delete(state.upload_ref);
    }
    const inventory=await inspectExistingComposePageCandidates(input.plan.work_match.text);
    if(!inventory.complete||inventory.candidates.length!==0)
      throw notApplied('DOUYIN_COLLISION_CLEANUP_NOT_EMPTY','仍存在编辑页，禁止重新上传');
    const after=await negative();
    return {closed:!!resolved,original_target_absent:true,compose_pages:0,management:after,
      source_video_sha256:source.sha256,target_id:b.target_id,upload_attempted:false,submit_attempted:false};
  }

  async function retireFailedUpload(input) {
    assertPublicationModeImplemented(PLATFORM, input?.plan ?? {});
    const binding=input?.composePageBinding;
    if(input?.platform!=='douyin'||input.origin!==ORIGIN||binding?.origin!==ORIGIN||
        ![UPLOAD_PATH,COMPOSE_PATH].includes(binding.path)||typeof input.beforeClose!=='function')
      throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_INVALID','失败页收口缺少原target和固定回执回调');
    let resolved;
    try {resolved=await session.readBoundActionPage(binding);}
    catch(error) {
      if(binding.path!==UPLOAD_PATH||error?.code!=='ACTION_PAGE_BINDING_DRIFT')throw error;
      resolved=await session.readBoundActionPage({...binding,path:COMPOSE_PATH});
    }
    const page=resolved.page,exact={target_id:binding.target_id,origin:ORIGIN,path:resolved.path};
    const samples=[];
    const inspectFailure=async()=>{
      if((await session.readBoundActionPage(exact)).page!==page)
        throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_DRIFT','原失败页发生漂移');
      const raw=await session.inspectDouyinUploadSurface(page,{workText:input.workText,currentOperationPage:true});
      const s=normalizeUploadSurfaceActivity(raw,{currentOperationPage:true});
      const title=normalize(await session.readValue(page,TITLE_SELECTOR),200);
      const caption=await captionReadSnapshot(session,page);
      const videos=await page.locator('video').count();
      if(raw?.upload_activity_evidence?.schema_version!==DOUYIN_UPLOAD_ACTIVITY_EVIDENCE_SCHEMA||
          raw.upload_activity_evidence.state!=='INACTIVE'||raw.upload_activity_evidence.region_count!==0||
          structuredUploadFailureOutcome(s)!=='PLATFORM_UPLOAD_FAILURE'||s.login_blocked!==false||
          s.loading_or_error_visible!==false||s.active_upload_state_present!==false||
          s.progress_state_present!==false||s.upload_activity_ambiguous!==false||
          s.old_draft_prompt!==false||s.video_files_selected!==0||videos!==0||title!==''||
          caption.accepted!==true||canonicalObservedCopy(caption.text)!=='')
        throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_UNPROVEN','必须唯一明确上传失败、无活动/视频/文案/草稿；不关闭未知或已编辑页面');
      return {failure_region_count:s.upload_failure_region_count,video_count:videos,
        selected_video_count:s.video_files_selected,activity:'INACTIVE',copy_empty:true};
    };
    for(let i=0;i<2;i++) {
      samples.push(await inspectFailure());
      if(i===0)await session.wait(500);
    }
    const shot=await screenshot(session,page,'douyin-failed-upload-before-retirement');
    if(!shot)throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_UNPROVEN','收口前截图证据缺失');
    await input.beforeClose({samples,screenshot_evidence:shot});
    await inspectFailure();
    if((await session.readBoundActionPage(exact)).page!==page)
      throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_DRIFT','收口前原页漂移');
    const adopted=await session.adoptBoundActionPage(exact);
    if(adopted.page!==page||session.ownsActionPage(page)!==true)
      throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_DRIFT','不能取得原失败页归属');
    await session.closeActionPage(page);
    if(!page.isClosed())throw notApplied('DOUYIN_FAILED_UPLOAD_RETIRE_UNPROVEN','原失败页未关闭');
    return {closed:true,upload_attempted:false,submit_attempted:false};
  }

  async function openCoverUploadChooser(input) {
    assertPublicationModeImplemented(PLATFORM, input?.plan ?? {});
    const b=input.composePageBinding;
    if(input.platform!=='douyin'||input.origin!==ORIGIN||b?.origin!==ORIGIN||![UPLOAD_PATH,COMPOSE_PATH].includes(b.path))throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','封面入口必须绑定原抖音页');
    const resolved=await session.readBoundActionPage({...b,path:COMPOSE_PATH});
    const beforeClick=async()=>{
      const fresh=await session.readBoundActionPage({...b,path:COMPOSE_PATH});
      if(fresh.page!==resolved.page)throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','封面入口页面漂移');
      await input.beforeClick();
    };
    const result=input.coverAction==='SWITCH_LANDSCAPE_TAB'?await clickDouyinTopLandscapeTab(resolved.page,{beforeClick}):await clickDouyinUploadCoverTile(resolved.page,{beforeClick});
    return {...result,screenshot_evidence:await screenshot(session,resolved.page,'douyin-cover-upload-entry')};
  }

  async function upload(input, continuationKey=null) {
    assertPublicationModeImplemented(PLATFORM, input?.plan);
    assertFixedInput(input, { phase: "upload", needsPlan: true });
    const resumingBound=continuationKey===boundContinuationKey;
    if(resumingBound) refuseRestrictedResume(input);
    if(Boolean(input.resumeOwnedBinding)!==resumingBound)
      throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','原页继续仅可通过固定Host入口');
    const directHumanExecution = input.directHumanExecution === true;
    const hostInternalRecoveryAttempt = input.hostInternalRecoveryAttempt === true;
    const internalRecoveryBinding = readRecoveryBinding(input);
    const composePageLifecycle = optionalComposePageLifecycle(input);
    const expected = assertPlan(input.plan, { directHumanExecution });
    const accountPolicy = writeAccountPolicy(input, expected, "douyin.upload");
    const aigcDisclosureRequired = input.plan.aigc_disclosure === "PLATFORM_UI_REQUIRED";
    if (!HEX64.test(input.packageDigest ?? "") || typeof input.idempotencyKey !== "string" || !input.idempotencyKey) {
      throw notApplied("DOUYIN_UPLOAD_BINDING_INVALID", "抖音 upload 缺少 package digest 或 idempotency key");
    }
    if (composePageLifecycle !== null && input.idempotencyKey !== assertResumeOperationIdentity(input)) {
      throw notApplied("DOUYIN_RESUME_BINDING_INVALID", "抖音页面持久化操作键未绑定当前intent");
    }
    if (composePageLifecycle !== null && typeof session.retainActionPage !== "function") {
      throw notApplied(
        "DOUYIN_COMPOSE_LIFECYCLE_SESSION_INVALID",
        "抖音页面生命周期缺少Host操作页保留能力"
      );
    }
    if (hostInternalRecoveryAttempt !== (internalRecoveryBinding !== null) ||
        (internalRecoveryBinding && internalRecoveryBinding.packageDigest !== input.packageDigest)) {
      throw notApplied("DOUYIN_RECOVERY_BINDING_INVALID", "抖音第二次上传必须绑定当前包与第一次失败尝试");
    }
    if (directHumanExecution && hostInternalRecoveryAttempt) {
      throw notApplied(
        "DOUYIN_DIRECT_HUMAN_RECOVERY_FORBIDDEN",
        "抖音人工直发不允许进入内部补传路径"
      );
    }
    const attemptKey=input.idempotencyKey+(resumingBound?':complete-file-bound':'');
    if (uploadAttempts.has(attemptKey)) {
      throw uncertain("DOUYIN_UPLOAD_REPLAY_BLOCKED", "同一抖音 upload idempotency key 已使用，禁止自动重试");
    }
    uploadAttempts.add(attemptKey);

    let videoUploadStarted = false;
    let coverSelectionAttempted = false;
    let composeMutationAttempted = false;
    let composePrepared = false;
    let uncertainStage = "VIDEO_FILE_INPUT";
    let uncertainSubstage = null;
    let activePage = null;
    let activePageOwned = false;
    let currentOperationPageBound = false;
    let ownedPageDescriptor = null;
    try {
      const sealed = await loadSealedAssets(input);
      if(resumingBound) {
        const b=input.resumeOwnedBinding,o=b?.owner,s=b?.state;
        const ownedPreview=input.acceptOwnedVisiblePreview===true&&HEX64.test(input.humanPreviewAcceptanceDigest??'')&&
          s?.state==='OWNED'&&s?.revision===0&&s?.video_file_binding_sha256===null;
        if(input.selectInitialDouyinCovers===true&&!ownedPreview)
          throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','首次目标双封面只能续接已确认的原OWNED视频预览');
        if(b?.schema_version!==COMPOSE_PAGE_BINDING_SCHEMA||o?.intent_id!==input.intentId||o?.package_id!==input.packageId||
          o?.source_video_sha256!==sealed.video.sha256||o?.platform!==PLATFORM||o?.origin!==ORIGIN||![UPLOAD_PATH,COMPOSE_PATH].includes(o?.path)||
          o?.upload_idempotency_key!==input.idempotencyKey||!SAFE_TARGET_ID.test(o?.target_id??'')||
          (!ownedPreview&&(s?.state!=='FILE_BOUND'||s?.revision!==1||!HEX64.test(s?.video_file_binding_sha256??'')))||
          s?.submit_attempt_count!==0||s?.resume_state_sha256!==null||!composePageLifecycle||typeof input.beforeBoundComposeMutation!=='function')
          throw notApplied('DOUYIN_COMPOSE_BINDING_INVALID','原页继续缺少未提交FILE_BOUND原intent与单次写入门');
      }
      const approvedCopy = parseApprovedCopy(sealed.copyText, input.plan.work_match);
      const current = await readCreator({
        platform: PLATFORM,
        origin: ORIGIN,
        account: expected.account,
        identityCheckMode: managementReadMode(accountPolicy),
        candidate: {
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          ...(input.plan.work_search_query ? { searchQuery: input.plan.work_search_query } : {}),
        }
      });
      if (!creatorAccessVerified(current, accountPolicy)) {
        throw notApplied(
          "DOUYIN_ACCOUNT_NOT_VERIFIED",
          accountPolicy.managementOnly
            ? "抖音当前已认证会话或运营权限未通过"
            : "抖音号ID、会话或运营权限未同时通过"
        );
      }
      if (current.duplicateFound) {
        throw notApplied("DOUYIN_DUPLICATE_BLOCKED", "抖音作品管理页行级查重命中，禁止重复发布");
      }
      const baselineMatchingRowIdentities = new Set(
        (current.evidence?.allWorkMatchingRows ?? []).map(stableRowIdentity).filter(Boolean)
      );

      const ownedPageSupported = typeof session.newActionPage === "function" &&
        typeof session.closeActionPage === "function";
      const priorFailedOwnedPage = failedOwnedActionPageByPackage.get(input.packageDigest);
      const composeInventory = await inspectExistingComposePageCandidates(
        input.plan.work_match.text,
        { currentOperationPage: priorFailedOwnedPage?.page ?? null }
      );
      if (composeInventory.complete !== true) {
        throw notApplied(
          "DOUYIN_UPLOAD_PAGE_AMBIGUOUS",
          "抖音新上传前无法完整清点已有上传或编辑页，禁止新建操作页或选择文件"
        );
      }
      if (composeInventory.candidates.length >= 2) {
        throw notApplied(
          "DOUYIN_MULTIPLE_COMPOSE_PAGES",
          "发现两个或更多抖音编辑页且无法将全部页面唯一绑定到当前intent，禁止选择文件或自动恢复"
        );
      }
      if (!hostInternalRecoveryAttempt && !resumingBound &&
          (composeInventory.candidates.length !== 0 || priorFailedOwnedPage !== undefined)) {
        throw notApplied(
          "DOUYIN_UPLOAD_PAGE_AMBIGUOUS",
          "抖音新上传前存在未绑定当前intent的编辑页；只能通过精确intent绑定的resumeCompose恢复"
        );
      }
      if (hostInternalRecoveryAttempt &&
          (!priorFailedOwnedPage || priorFailedOwnedPage.idempotencyKey !== internalRecoveryBinding.failedUploadIdempotencyKey)) {
        throw notApplied("DOUYIN_RECOVERY_BINDING_INVALID", "抖音第二次上传未绑定本进程保留的第一次失败页");
      }
      if (hostInternalRecoveryAttempt) {
        if (typeof session.pagesForOrigin !== "function" || typeof session.ownsActionPage !== "function") {
          throw notApplied("DOUYIN_UPLOAD_PAGE_AMBIGUOUS", "抖音第二次上传缺少Host页面归属与完整页面清点能力");
        }
        const recoveryPages = await session.pagesForOrigin({
          origin: ORIGIN,
          pathPrefixes: ["/creator-micro/content/upload", "/creator-micro/content/post/video"],
        }).catch(() => null);
        if (!Array.isArray(recoveryPages) || recoveryPages.length !== 1 ||
            recoveryPages[0] !== priorFailedOwnedPage.page ||
            session.ownsActionPage(priorFailedOwnedPage.page) !== true) {
          throw notApplied(
            "DOUYIN_UPLOAD_PAGE_AMBIGUOUS",
            "抖音补传前存在未绑定的上传或编辑页，禁止关闭页面或再次选择文件"
          );
        }
      }
      if (priorFailedOwnedPage && ownedPageSupported) {
        try {
          await session.closeActionPage(priorFailedOwnedPage.page);
          failedOwnedActionPageByPackage.delete(input.packageDigest);
        } catch {
          throw notApplied(
            "DOUYIN_UPLOAD_PAGE_AMBIGUOUS",
            "上一次Host所有的明确失败操作页无法安全关闭，禁止新建补传页"
          );
        }
      }
      let page,videoBinding,partialCovers=null;
      if(resumingBound) {
        const owner=input.resumeOwnedBinding.owner;
        const adopted=await session.adoptBoundActionPage({target_id:owner.target_id,origin:ORIGIN,path:COMPOSE_PATH});
        page=adopted.page;activePage=page;activePageOwned=true;currentOperationPageBound=true;
        // This video was already selected by the original attempt. Never invoke
        // uploadFile in this branch; retain its page on every later failure.
        videoUploadStarted=true;uncertainStage='BOUND_COMPOSE_PROOF';
        if(composeInventory.candidates.length!==1||composeInventory.candidates[0].page!==page||session.ownsActionPage(page)!==true)
          throw uncertain('DOUYIN_COMPOSE_BINDING_INVALID','原target不是唯一编辑页');
        ownedPageDescriptor={target_id:owner.target_id,origin:ORIGIN,path:owner.path};
        if(input.preserveAcceptedDouyinPortrait===true||input.confirmVisibleDouyinCovers===true||input.retainAppliedDouyinCovers===true) {
          const caption=await captionReadSnapshot(session,page);
          if(normalize(await session.readValue(page,TITLE_SELECTOR),200)!==approvedCopy.title||caption.accepted!==true||canonicalObservedCopy(caption.text)!==canonicalApprovedCopy(approvedCopy.caption))
            throw notApplied('DOUYIN_COVER_REPAIR_COPY_DRIFT','existing copy changed; preserve current editor');
          partialCovers=input.retainAppliedDouyinCovers===true?await retainAppliedDouyinCovers(session,page,{acceptanceDigest:input.humanPreviewAcceptanceDigest}):await (input.confirmVisibleDouyinCovers===true?confirmVisibleDouyinCovers:finishModernDouyinFromAcceptedPortrait)(session,page,sealed.covers,{acceptanceDigest:input.humanPreviewAcceptanceDigest,
            onBeforeMutation:async()=>{await input.beforeBoundComposeMutation();composeMutationAttempted=true;},onBeforeSelection:async()=>{coverSelectionAttempted=true;}});
        }
        if(input.completeDouyinCoversFromEntry===true){composeMutationAttempted=true;await closeEmptyDouyinCoverEditor(page);}
        // The cover editor can leave the phone in cover-preview mode, with no
        // visible <video>. Restore the accepted preview before requiring it.
        // A preview-tab switch does not select a file or edit publish content.
        uncertainSubstage='VIDEO_PREVIEW_READY';
        if(input.humanPreviewAcceptanceDigest)await showDouyinVideoPreview(page);
        uncertainSubstage='VIDEO_BINDING';
        const ownedPreview=input.acceptOwnedVisiblePreview===true&&input.resumeOwnedBinding.state.state==='OWNED';
        // Bind the accepted preview policy explicitly, not a fictitious FileList
        // or source-byte match. No second file selection is performed.
        const retainedDigest=ownedPreview?textSha256(JSON.stringify({scope:'HUMAN_ACCEPTED_VISIBLE_PREVIEW',
          intent_id:input.intentId,target_id:owner.target_id,source_sha256:sealed.video.sha256,
          acceptance_sha256:input.humanPreviewAcceptanceDigest})):input.resumeOwnedBinding.state.video_file_binding_sha256;
        videoBinding=await retainedVideoBinding(page,sealed.video,retainedDigest,{allowPreview:true,humanPreviewAcceptanceDigest:input.humanPreviewAcceptanceDigest??null});
        if(!input.humanPreviewAcceptanceDigest&&!videoBinding.verified)videoBinding=await retainedVideoBinding(page,sealed.video,input.resumeOwnedBinding.state.video_file_binding_sha256,{allowBrowser:true});
        if(!input.humanPreviewAcceptanceDigest&&!videoBinding.verified)videoBinding=await retainedVideoBinding(page,sealed.video,input.resumeOwnedBinding.state.video_file_binding_sha256,{allowTranscode:true});
        if(!videoBinding.verified||videoBinding.digest!==retainedDigest)
          throw uncertain('DOUYIN_COMPOSE_VIDEO_BINDING_UNVERIFIED','原页视频FileList字节无法重新核对，禁止填写封面或提交');
        if(ownedPreview)await composePageLifecycle.recordFileBound({video_file_binding_sha256:videoBinding.digest});
      } else {
      const openedUploadPage = ownedPageSupported
        ? await session.newActionPage({
            origin: ORIGIN,
            url: UPLOAD_URL,
            purpose: "douyin-upload"
          })
        : await session.getPage({
            origin: ORIGIN,
            url: UPLOAD_URL,
            purpose: "douyin-upload",
            exclusive: true
          });
      page = openedUploadPage?.page ?? openedUploadPage;
      activePage = page;
      activePageOwned = ownedPageSupported && openedUploadPage?.createdForAction === true;
      if (ownedPageSupported && !activePageOwned) {
        throw notApplied("DOUYIN_UPLOAD_PAGE_AMBIGUOUS", "Host未返回已标记所有权的抖音操作页");
      }
      if (!ownedPageSupported && Number(openedUploadPage?.competingCreatePages ?? 0) !== 0) {
        throw notApplied("DOUYIN_UPLOAD_PAGE_AMBIGUOUS", "存在多个抖音上传页，禁止猜测目标页面");
      }
      currentOperationPageBound = activePageOwned ||
        (!ownedPageSupported && Number(openedUploadPage?.competingCreatePages ?? 0) === 0);
      await requirePageOrigin(session, page);
      const inspectionArgs = [session, page, input.plan.work_match.text, UPLOAD_URL, { currentOperationPage: currentOperationPageBound }];
      let initialUploadSurface = await waitForUploadSurfaceInspection(...inspectionArgs);
      if (currentOperationPageBound && !hostInternalRecoveryAttempt &&
          initialUploadSurface.surface?.old_draft_prompt && !initialUploadSurface.surface.login_blocked &&
          new URL(await requirePageOrigin(session, page)).pathname === UPLOAD_PATH) {
        const abandon = await selectors.locator(page, "upload", "draft_abandon");
        if (abandon.count === 1) {
          await abandon.locator.click();
          initialUploadSurface = await waitForUploadSurfaceInspection(...inspectionArgs);
          const confirmation = page.locator('[role="dialog"], [role="alertdialog"], [aria-modal="true"], .semi-modal-content, .ant-modal-content')
            .filter({ hasText: /(?:确认|确定)放弃|是否放弃(?:[？?]|此次|本次|上次|当前|编辑|草稿)|放弃后.{0,18}(?:无法恢复|不会保存)/u })
            .getByText(/^(?:确定放弃|确认放弃|放弃|确定|确认)$/u).filter({ visible: true });
          if (await confirmation.count() === 1) {
            await confirmation.click();
            initialUploadSurface = await waitForUploadSurfaceInspection(...inspectionArgs);
          }
        }
      }
      if (initialUploadSurface.outcome !== "CLEAN_EMPTY_STABLE" ||
          initialUploadSurface.surface?.video_file_inputs !== 1) {
        throw uploadSurfacePreflightFailure(initialUploadSurface, activePageOwned);
      }
      if (hostInternalRecoveryAttempt) {
        const recoveryFence = await readCreatorForRecovery({
          platform: PLATFORM,
          origin: ORIGIN,
          account: expected.account,
          identityCheckMode: managementReadMode(accountPolicy),
          candidate: {
            assetSha256: sealed.video.sha256,
            workMatch: input.plan.work_match,
            ...(input.plan.work_search_query ? { searchQuery: input.plan.work_search_query } : {}),
          },
        }, "douyin-reupload-immediate-fence");
        const matchingRows = recoveryFence?.evidence?.allWorkMatchingRows;
        if (!creatorAccessVerified(recoveryFence, accountPolicy) || !Array.isArray(matchingRows) ||
            matchingRows.length !== 0 || ![
              "FILTERED_EMPTY_STABLE",
              "FILTERED_NON_TARGET_ROWS_EXHAUSTED_STABLE",
            ].includes(recoveryFence?.evidence?.management_negative_proof)) {
          throw notApplied(
            "DOUYIN_RECOVERY_FENCE_BLOCKED",
            "抖音补传紧前未形成完整过滤作品集的稳定阴性证据"
          );
        }
      }
      // Digest immediately before each file-input mutation.  The Host owns the
      // sealed staging directory; the driver never falls back to a raw master.
      await verifySealedAsset(sealed.video, "sealedAssets.video(pre-upload)");
      SEL.note("upload", "video_input", VIDEO_LOOKUP);
      const uploadResult = await session.uploadFile(page, VIDEO_SELECTOR, sealed.video.path, {
        // The transport invokes this immediately before DOM.setFileInputFiles.
        // Until then, a failure cannot have selected the sealed video.
        onBeforeMutation: async () => {
          if (composePageLifecycle !== null) {
            if (!activePageOwned || typeof session.ownsActionPage !== "function" ||
                session.ownsActionPage(page) !== true || typeof session.describeActionPage !== "function") {
              throw notApplied(
                "DOUYIN_COMPOSE_LIFECYCLE_PAGE_UNOWNED",
                "抖音只能在Host所有且可精确描述的操作页建立恢复生命周期"
              );
            }
            const mutationBoundaryUrl = await requirePageOrigin(session, page);
            if (new URL(mutationBoundaryUrl).pathname !== UPLOAD_PATH) {
              throw notApplied("DOUYIN_ACTION_PAGE_DESCRIPTOR_INVALID", "抖音首次文件选择前操作页路径已漂移");
            }
            ownedPageDescriptor = immutableActionPageDescriptor(
              await session.describeActionPage(page, { origin: ORIGIN, path: UPLOAD_PATH }),
              UPLOAD_PATH
            );
            await composePageLifecycle.recordOwned(ownedPageDescriptor);
          }
          // Round 8 (B2, PB-09): the durable claim of the one video selection.
          // A rejecting hook leaves videoUploadStarted false: nothing is selected.
          await emitAdapterStep(input, PLATFORM, "FILE_SELECTED");
          videoUploadStarted = true;
        },
        requireUnique: true,
        requireEmpty: true,
        captureBinding: true
      });
      if (uploadResult === false) throw new Error("douyin video file input did not accept the sealed video");
      const transportVideoBinding = transportVideoBindingSnapshot(uploadResult, sealed.video);
      // Prefer proof from the exact marked node before its marker is removed.
      // If the SPA synchronously replaced that node, a selector scan may still
      // prove exactly one selected file; extra empty replacement inputs do not
      // make the byte binding ambiguous.
      videoBinding = transportVideoBinding.fallbackAllowed
        ? await sealedFileBindingSnapshot(page, VIDEO_SELECTOR, sealed.video)
        : transportVideoBinding;
      if (!videoBinding.verified) {
        throw uncertain(
          "DOUYIN_UPLOAD_VIDEO_FILE_INPUT_UNCERTAIN",
          "douyin video FileList did not uniquely bind the sealed video bytes",
          fileBindingDiagnostic(videoBinding, sealed.video)
        );
      }
      if (composePageLifecycle !== null) {
        await composePageLifecycle.recordFileBound({
          video_file_binding_sha256: videoBinding.digest
        });
      }
      }
      uncertainStage = "COMPOSE_READY";
      const composeOutcome = await waitForComposeOutcome(
        session,
        page,
        input.plan.work_match.text,
        COMPOSE_UPLOAD_STALL_TIMEOUT_MS,
        COMPOSE_TOTAL_HARD_TIMEOUT_MS,
        { currentOperationPage: currentOperationPageBound, fileBoundConfirmed: videoBinding.verified === true }
      );
      if (["PLATFORM_UPLOAD_FAILURE", "UPLOAD_FAILURE_EVIDENCE_AMBIGUOUS"].includes(composeOutcome.outcome)) {
        throw platformUploadFailureError(composeOutcome.outcome);
      }
      if (!["COMPOSE_READY", "COMPOSE_EDITOR_UNRESOLVED"].includes(composeOutcome.outcome)) {
        throw uncertain(
          "DOUYIN_UPLOAD_COMPOSE_READY_UNCERTAIN",
          "douyin upload did not reach a stable compose terminal state; automatic retry was not performed",
          composeOutcome.diagnostic
        );
      }
      // Round 8 (B2): the bound video finished uploading (stable compose page).
      await emitAdapterStep(input, PLATFORM, "UPLOADED");

      uncertainStage = "COPY_BINDING";
      const editorBeforeMutation = composeOutcome.editor?.accepted === true
        ? composeOutcome.editor
        : await waitForCaptionEditor(session, page);
      if (!editorBeforeMutation.accepted) {
        const latestSurface = await session.inspectDouyinUploadSurface(page, {
          workText: input.plan.work_match.text
        });
        const lateFailureOutcome = structuredUploadFailureOutcome(latestSurface);
        if (lateFailureOutcome !== null) throw platformUploadFailureError(lateFailureOutcome);
        throw uncertain(
          "DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN",
          "douyin caption editor was not uniquely visible before mutation",
          copyReadbackDiagnostic("caption", approvedCopy.caption, editorBeforeMutation.text, {
            ...editorBeforeMutation,
            stableReadCount: 0
          }, 0)
        );
      }
      const preCopySurface = await session.inspectDouyinUploadSurface(page, {
        workText: input.plan.work_match.text
      });
      const preCopyFailureOutcome = structuredUploadFailureOutcome(preCopySurface);
      if (preCopyFailureOutcome !== null) throw platformUploadFailureError(preCopyFailureOutcome);
      let retainTitle=false,retainCaption=false;
      if(resumingBound) {
        const title=normalize(await session.readValue(page,TITLE_SELECTOR),200);
        const caption=await captionReadSnapshot(session,page);
        const captionText=canonicalObservedCopy(caption.text),expectedCaption=canonicalApprovedCopy(approvedCopy.caption);
        if((title!==''&&title!==approvedCopy.title)||caption.accepted!==true||(captionText!==''&&captionText!==expectedCaption)||preCopySurface.old_draft_prompt===true)
          throw uncertain('DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED','原页字段与密封文案不一致或有草稿提示，禁止覆盖');
        retainTitle=title===approvedCopy.title;retainCaption=captionText===expectedCaption;
        if(input.repairDouyinCoverEntry===true&&(!retainTitle||!retainCaption))throw notApplied('DOUYIN_COVER_REPAIR_COPY_DRIFT','封面入口修复不得重填已存在文案');
        const proof=await retainedVideoBinding(page,sealed.video,videoBinding.digest,{allowPreview:videoBinding.scope==='SAME_ORIGIN_BLOB',allowBrowser:videoBinding.scope==='BROWSER_CURRENT_SOURCE_BYTES',allowTranscode:videoBinding.scope==='TRANSCODE_FULL_TIMELINE_AV',humanPreviewAcceptanceDigest:videoBinding.acceptedPreviewProof?.acceptance_sha256??null,expectedAcceptedPreviewDigest:videoBinding.acceptedPreviewProof?.preview_sha256??null});
        if(!proof.verified||proof.digest!==videoBinding.digest)throw uncertain('DOUYIN_COMPOSE_VIDEO_BINDING_UNVERIFIED','首字段前视频字节漂移');
        if(input.humanPreviewAcceptanceDigest&&!partialCovers&&!input.selectInitialDouyinCovers)
          throw uncertain('DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED','视频预览验收不授权保留来源未证明的封面；需原封面动作证明');
        if(input.selectInitialDouyinCovers===true &&
            await page.evaluate(douyinCoverRegionsGone,{requireHeight:false})!==true)
          throw uncertain('DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED','原页封面窗口未确认，禁止填写文案或首次选图');
        if(!partialCovers)await input.beforeBoundComposeMutation();
      }
      SEL.note("compose", "title_input", TITLE_LOOKUP);SEL.note("compose", "caption_editor", CAPTION_LOOKUP);
      if(!retainTitle){composeMutationAttempted=true;await session.typeText(page, TITLE_SELECTOR, approvedCopy.title, { mode: "replace", realistic: true });}
      if(!retainCaption){composeMutationAttempted=true;await session.typeText(page, CAPTION_SELECTOR, approvedCopy.caption, {
        mode: "replace",
        realistic: true,
        maxTopics: 5,
        requireUniqueVisible: true,
        semanticRole: "DOUYIN_CAPTION"
      });}
      const observedTitle = normalize(await session.readValue(page, TITLE_SELECTOR), 200);
      if (observedTitle !== approvedCopy.title) {
        const readback = {
          accepted: true,
          candidateCount: -1,
          visibleCandidateCount: -1,
          stableReadCount: 1
        };
        throw uncertain(
          "DOUYIN_UPLOAD_COPY_BINDING_UNCERTAIN",
          "douyin title readback differs from approved copy",
          copyReadbackDiagnostic("title", approvedCopy.title, observedTitle, readback, 0)
        );
      }
      await ensureCaptionBinding(session, page, approvedCopy.caption);
      uncertainStage = "COVER_BASELINE";
      const initialCoverPreviewBinding = partialCovers?.initialCoverPreviewBinding??await waitForStableDouyinCoverPreviewBaseline(session, page);

      uncertainStage = "VERTICAL_COVER";
      let portraitCoverBinding=partialCovers?.portraitCoverBinding,landscapeCoverBinding=partialCovers?.landscapeCoverBinding;
      if(!partialCovers) {
      if(input.selectInitialDouyinCovers===true &&
          await page.evaluate(douyinCoverRegionsGone,{requireHeight:false})!==true)
        throw uncertain('DOUYIN_COMPOSE_EXISTING_EDITS_BLOCKED','首次封面选图前存在未确认的封面窗口；保留原页核查');
      composeMutationAttempted=true;
      if(input.repairDouyinCoverEntry===true||(typeof page.evaluate==='function'&&typeof page.mouse?.click==='function'))await openDouyinVerticalCoverCard(page);
      else await clickOnce(session, page, "竖封面3:4", { exact: false });
      await waitVisible(session, page, (text) => text.includes("设置竖封面") && text.includes("上传封面"), "douyin vertical cover editor", 30_000);
      await verifySealedAsset(sealed.covers.portrait_3_4, "sealedAssets.covers.portrait_3_4(pre-upload)");
      portraitCoverBinding = await uploadActiveDouyinCover(
        session, page, sealed.covers.portrait_3_4, "portrait_3_4", { requireEmpty: true,onBeforeMutation:async()=>{coverSelectionAttempted=true;} }
      );
      uncertainStage = "HORIZONTAL_COVER";
      if(typeof page.evaluate==='function'&&(await page.evaluate(readModernDouyinCoverEditor,{role:'portrait_3_4'}))?.supported)await clickModernCoverButton(page,'设置横封面');
      else await clickOnce(session, page, "设置横封面", { exact: true });
      await waitVisible(session, page, (text) => text.includes("设置横封面") && text.includes("上传封面"), "douyin horizontal cover editor", 30_000);
      await verifySealedAsset(sealed.covers.landscape_4_3, "sealedAssets.covers.landscape_4_3(pre-upload)");
      landscapeCoverBinding = await uploadActiveDouyinCover(
        session, page, sealed.covers.landscape_4_3, "landscape_4_3", {
          // Douyin reuses the same modal input for the second role. Replacing
          // the portrait FileList is allowed only after the horizontal role is
          // independently proven in that same active modal.
          requireEmpty: false,onBeforeMutation:async()=>{coverSelectionAttempted=true;}
        }
      );
      uncertainStage = "COVER_QUALITY";
      uncertainSubstage = "COVER_DONE";
      if(typeof page.evaluate==='function'&&(await page.evaluate(readModernDouyinCoverEditor,{role:'landscape_4_3'}))?.supported)await clickModernCoverButton(page,'完成');
      else await clickOnce(session, page, "完成", { exact: true });
      if(resumingBound&&input.humanPreviewAcceptanceDigest)await showDouyinVideoPreview(page);
      }
      uncertainStage = "COVER_QUALITY";
      uncertainSubstage = "COVER_QUALITY_WAIT";
      const coverText = await waitForDouyinCoverQuality(session,page);
      if (!coverQualityAcceptable(coverText)) {
        throw new Error("douyin dual-cover binding or quality gate did not pass");
      }
      uncertainSubstage = "COVER_PREVIEW_BINDING";
      const coverPreviewBinding = await composeCoverPreviewSnapshot(page);
      if (coverPreviewBinding.status !== "VERIFIED" ||
          (["VERIFIED","SHARED_PREVIEW"].includes(initialCoverPreviewBinding.status) &&
            (coverPreviewBinding.roles?.portrait_3_4?.digest === initialCoverPreviewBinding.roles?.portrait_3_4?.digest ||
             coverPreviewBinding.roles?.landscape_4_3?.digest === initialCoverPreviewBinding.roles?.landscape_4_3?.digest))) {
        throw new Error("douyin main compose did not replace both per-role cover previews with distinct new bindings");
      }
      const coverFrameMatches = douyinCoverFrameMatches(
        portraitCoverBinding,
        landscapeCoverBinding,
        coverPreviewBinding
      );
      // Round 8 (B2): both covers confirmed (quality gate, distinct new per-role previews).
      await emitAdapterStep(input, PLATFORM, "COVERS_APPLIED");

      if (aigcDisclosureRequired) {
        uncertainStage = "AIGC_DISCLOSURE";
        await applyAigcDisclosure(session, page, {onBeforeMutation:()=>{composeMutationAttempted=true;}});
      }

      // PB-12: a restricted visibility (仅自己可见) is selected and read back
      // here, re-read before the submit click, and never replaced by public.
      const requestedMode = requestedVisibility(PLATFORM, input.plan);
      let visibilitySelection = null;
      if (requestedMode !== "PUBLIC") {
        uncertainStage = "PUBLICATION_MODE";
        visibilitySelection = await selectVisibility(page, { platform: PLATFORM, runtime: selectors, visibility: requestedMode,
          onBeforeMutation: async () => { composeMutationAttempted = true; } });
      }

      uncertainStage = "COMPOSE_EVIDENCE";
      const composeEvidence = await screenshot(session, page, "douyin-compose-ready");
      const uploadRef = makeRef("upload", input.packageDigest, input.idempotencyKey, sealed.video.sha256);
      let boundSelfDraftIdentities = [];
      const draftBindingInspection = await readCreatorOnIndependentPages({
        platform: PLATFORM,
        origin: ORIGIN,
        account: expected.account,
        identityCheckMode: managementReadMode(accountPolicy),
        candidate: {
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          ...(input.plan.work_search_query ? { searchQuery: input.plan.work_search_query } : {}),
        }
      }, "douyin-upload-draft-binding");
      if (!creatorAccessVerified(draftBindingInspection, accountPolicy)) {
        throw new Error("douyin upload draft binding inspection did not verify the management session");
      }
      const newlyAppearedMatchingRows = (draftBindingInspection.evidence?.allWorkMatchingRows ?? [])
        .filter((row) => {
          const identity = stableRowIdentity(row);
          return identity !== null && !baselineMatchingRowIdentities.has(identity);
        });
      boundSelfDraftIdentities = newlyAppearedMatchingRows.map(stableRowIdentity).filter(Boolean);
      if (newlyAppearedMatchingRows.length > 0 &&
          (newlyAppearedMatchingRows.length !== 1 || boundSelfDraftIdentities.length !== 1 ||
           classifyManagementStatus(newlyAppearedMatchingRows[0]) !== "NOT_SUBMITTED")) {
        throw new Error("douyin newly appeared matching management row cannot be bound as this upload's single draft");
      }
      const refreshedVideo = await refreshDouyinVideoBinding(page,sealed.video,videoBinding.digest,videoBinding);
      if(!refreshedVideo.verified||refreshedVideo.digest!==videoBinding.digest)
        throw uncertain('DOUYIN_COMPOSE_VIDEO_BINDING_UNVERIFIED','准备前原页视频证明无法重新核验',
          {schema_version:'douyin-video-rebinding-diagnostic.v1',previous_scope:videoBinding.scope??null,...(refreshedVideo.fallbackAttempts??{})});
      videoBinding=refreshedVideo;
      let resumeState = null;
      if (composePageLifecycle !== null) {
        const finalComposeUrl = await requirePageOrigin(session, page);
        if (new URL(finalComposeUrl).pathname !== COMPOSE_PATH || !ownedPageDescriptor) {
          throw notApplied("DOUYIN_ACTION_PAGE_DESCRIPTOR_INVALID", "抖音准备完成时未保持原Host操作页的固定compose路径");
        }
        const composeDescriptor = immutableActionPageDescriptor(
          await session.describeActionPage(page, { origin: ORIGIN, path: COMPOSE_PATH }),
          COMPOSE_PATH
        );
        if (composeDescriptor.target_id !== ownedPageDescriptor.target_id) {
          throw notApplied("DOUYIN_ACTION_PAGE_DESCRIPTOR_DRIFT", "抖音从上传页进入compose后CDP target已漂移");
        }
        resumeState = makeDouyinResumeState({
          descriptor: composeDescriptor,
          uploadRef,
          input,
          expectedAccount: expected.account,
          accountPolicy,
          sealed,
          copy: approvedCopy,
          recoveryBinding: internalRecoveryBinding,
          videoBindingDigest: videoBinding.digest,
          videoBindingScope: videoBinding.scope,
          videoTranscodeProof: videoBinding.transcodeProof,
          acceptedPreviewProof: videoBinding.acceptedPreviewProof,
          portraitCoverBindingDigest: portraitCoverBinding.digest,
          landscapeCoverBindingDigest: landscapeCoverBinding.digest,
          initialCoverPreview: initialCoverPreviewBinding,
          appliedCoverPreview: coverPreviewBinding,
          baselineMatchingRowIdentities,
          boundSelfDraftIdentity: boundSelfDraftIdentities[0] ?? null
        });
      }
      const preparedUpload = {
        page, actionPageOwned: activePageOwned,
        account: expected.account, accountClaimKey: accountPolicy.accountClaimKey,
        identityCheckMode: accountPolicy.mode, managementOnly: accountPolicy.managementOnly,
        directHumanExecution, hostInternalRecoveryAttempt,
        recoveryBinding: internalRecoveryBinding,
        aigcDisclosure: input.plan.aigc_disclosure, aigcDisclosureRequired,
        packageId: input.packageId, intentId: input.intentId,
        uploadIdempotencyKey: input.idempotencyKey,
        packageDigest: input.packageDigest, plan: input.plan,
        visibility: requestedMode, visibilitySelection, targetId: ownedPageDescriptor?.target_id ?? null,
        copy: approvedCopy, composeEvidence, videoSha256: sealed.video.sha256,
        sealedVideo: sealed.video, videoBindingDigest: videoBinding.digest,videoBindingScope:videoBinding.scope??'FILE_LIST',
        videoUploadTimePreviewDigest: videoBinding.uploadTimePreviewDigest ?? null,
        videoTranscodeProof: videoBinding.transcodeProof??null,
        acceptedPreviewProof: videoBinding.acceptedPreviewProof??null,
        coverBindingDigests: {
          portrait_3_4: portraitCoverBinding.digest,
          landscape_4_3: landscapeCoverBinding.digest
        },
        coverPreviewDigest: coverPreviewBinding.digest,
        coverPreviewRoles: coverPreviewBinding.roles,
        initialCoverPreviewStatus: initialCoverPreviewBinding.status,
        initialCoverPreviewSampleCount: initialCoverPreviewBinding.baselineSampleCount,
        initialCoverPreviewStableSpanMs: initialCoverPreviewBinding.baselineStableSpanMs,
        initialCoverPreviewRoles: initialCoverPreviewBinding.roles,
        baselineMatchingRowIdentities: [...baselineMatchingRowIdentities],
        draftBinding: {
          uploadRef,
          uploadIdempotencyKey: input.idempotencyKey,
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          boundSelfDraftIdentities
        }
      };
      if (composePageLifecycle !== null) {
        await composePageLifecycle.recordPrepared(resumeState);
        // PREPARED is now durable.  Relinquishing this adapter session must
        // leave the exact target alive so a later Host instance can adopt it;
        // explicit terminal handling still closes it through closeActionPage.
        await session.retainActionPage(activePage);
      }
      preparedByRef.set(uploadRef, preparedUpload);
      composePrepared=true;
      return {
        accepted: true,
        origin: ORIGIN,
        account: accountPolicy.accountClaimKey,
        uploadRef,
        preparedTitle: approvedCopy.title,
        packagingWarnings: approvedCopy.packagingWarnings,
        // Round 2 decision 1: say which video proof stood at PREPARED.
        videoProofScope: videoBinding.scope ?? 'FILE_LIST',
        dualCoversBound: true,
        initialCoverPreviewStatus: initialCoverPreviewBinding.status,
        initialCoverPreviewSampleCount: initialCoverPreviewBinding.baselineSampleCount,
        initialCoverPreviewStableSpanMs: initialCoverPreviewBinding.baselineStableSpanMs,
        coverDefaultPreviewsReplaced: ["VERIFIED","SHARED_PREVIEW"].includes(initialCoverPreviewBinding.status)
          ? (coverPreviewBinding.roles.portrait_3_4.digest !== initialCoverPreviewBinding.roles.portrait_3_4.digest &&
             coverPreviewBinding.roles.landscape_4_3.digest !== initialCoverPreviewBinding.roles.landscape_4_3.digest)
          : initialCoverPreviewBinding.status === "EXPLICIT_EMPTY",
        coverPreviewDigest: coverPreviewBinding.digest,
        coverPreviewProvenance: coverFrameMatches,
        composeEvidence,
        ...(resumeState === null ? {} : { resumeState })
      };
    } catch (error) {
      const beforeVideoMutation = uncertainStage === "VIDEO_FILE_INPUT" && !videoUploadStarted;
      const explicitPlatformUploadFailure = error instanceof AdapterOperationError &&
        error.code === "DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN" &&
        error.receiptDiagnostic?.failure_marker === "UPLOAD_FAILED_REUPLOAD_VISIBLE";
      if (activePageOwned && activePage) {
        const directOwnedFailureCanClose = directHumanExecution && explicitPlatformUploadFailure &&
          typeof session.ownsActionPage === "function" && session.ownsActionPage(activePage) === true;
        if (directOwnedFailureCanClose) {
          // Direct-human execution never enters Host internal reupload. Once a
          // structured, unique upload-failure marker has formed the fixed
          // terminal error, retire only this exact Host-owned page. Unknown or
          // operator-owned pages remain untouched.
          await session.closeActionPage(activePage).catch(() => {});
          failedOwnedActionPageByPackage.delete(input.packageDigest);
        } else if (explicitPlatformUploadFailure) {
          // Preserve this Host-owned failure surface for the publisher's
          // immediate read-only recovery inspection. A proven-safe second
          // adapter invocation closes it before opening a fresh action page.
          failedOwnedActionPageByPackage.set(input.packageDigest, {
            page: activePage,
            idempotencyKey: input.idempotencyKey,
          });
        } else if (beforeVideoMutation) {
          await session.closeActionPage(activePage).catch(() => {});
        } else if (composePageLifecycle !== null) {
          await session.retainActionPage(activePage);
        }
      }
      if (beforeVideoMutation) {
        if (error instanceof AdapterOperationError) throw error;
        if (error?.outcome === "DEFINITIVE_NOT_APPLIED") {
          throw preserveDefinitiveNotApplied(error, "DOUYIN_VIDEO_FILE_INPUT_NOT_APPLIED");
        }
        throw notApplied("DOUYIN_UPLOAD_NOT_APPLIED", String(error?.message || error));
      }
      if (videoUploadStarted && activePage &&
          !(error instanceof AdapterOperationError && error.code === "DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN")) {
        try {
          const latestSurface = await session.inspectDouyinUploadSurface(activePage, {
            workText: input.plan.work_match.text
          });
          const lateFailureOutcome = structuredUploadFailureOutcome(latestSurface);
          if (lateFailureOutcome !== null) throw platformUploadFailureError(lateFailureOutcome, uncertainStage);
        } catch (inspectionError) {
          if (inspectionError instanceof AdapterOperationError &&
              inspectionError.code === "DOUYIN_UPLOAD_PLATFORM_FAILURE_UNCERTAIN") throw inspectionError;
        }
      }
      const previewTimeout=uncertainStage==='COMPOSE_EVIDENCE'?previewMediaTimeoutFrom(error):null;
      const finalError=previewTimeout??(error instanceof AdapterOperationError && error.outcome === "UNCERTAIN"?error:uncertain(`DOUYIN_UPLOAD_${uncertainStage}_UNCERTAIN`, String(error?.message || error)));
      if(!Object.hasOwn(finalError,'cover_file_selection_attempted'))Object.defineProperty(finalError,'cover_file_selection_attempted',{value:coverSelectionAttempted});
      // Review fix: a step-hook failure is not a compose-stage failure; no cover diagnostic for it.
      if(['BOUND_COMPOSE_PROOF','COVER_QUALITY'].includes(uncertainStage)&&!isAdapterStepHookFailure(error)&&!Object.hasOwn(finalError,'receiptDiagnostic')) {
        Object.defineProperty(finalError,'receiptDiagnostic',{value:Object.freeze({
          schema_version:'douyin-compose-stage-diagnostic.v1',
          stage:uncertainStage,
          substage:uncertainSubstage,
          resuming_bound:resumingBound,
          video_file_selection_attempted:!resumingBound&&videoUploadStarted,
          cover_file_selection_attempted:coverSelectionAttempted,
          compose_mutation_attempted:composeMutationAttempted,
          safe_reason:({VIDEO_PREVIEW_READY:'VIDEO_PREVIEW_UNAVAILABLE',VIDEO_BINDING:'VIDEO_BINDING_UNVERIFIED',
            COVER_DONE:'COVER_CONFIRMATION_UNCERTAIN',COVER_QUALITY_WAIT:'COVER_QUALITY_UNCONFIRMED',
            COVER_PREVIEW_BINDING:'COVER_PREVIEW_UNVERIFIED'})[uncertainSubstage]??'BOUND_COMPOSE_UNVERIFIED'
        })});
      }
      throw finalError;
    } finally {
      // Keep the reservation during asynchronous preflight to prevent parallel
      // continuations. A zero-content-write failure may be inspected/recovered
      // again on this same page; actual edits, cover actions and PREPARED remain
      // single-use. The original video-upload key is never released here.
      if(resumingBound&&!composeMutationAttempted&&!coverSelectionAttempted&&!composePrepared)uploadAttempts.delete(attemptKey);
    }
  }

  async function resumeCompose(input) {
    assertPublicationModeImplemented(PLATFORM, input?.plan);
    refuseRestrictedResume(input);
    assertFixedInput(input, { phase: "resumeCompose", needsPlan: true });
    const directHumanExecution = input.directHumanExecution === true;
    const hostInternalRecoveryAttempt = input.hostInternalRecoveryAttempt === true;
    const recoveryBinding = readRecoveryBinding(input);
    const expected = assertPlan(input.plan, { directHumanExecution });
    const accountPolicy = writeAccountPolicy(input, expected, "douyin.resumeCompose");
    if (!HEX64.test(input.packageDigest ?? "")) {
      throw notApplied("DOUYIN_RESUME_BINDING_INVALID", "抖音恢复缺少package digest");
    }
    if (hostInternalRecoveryAttempt !== (recoveryBinding !== null) ||
        (recoveryBinding && recoveryBinding.packageDigest !== input.packageDigest)) {
      throw notApplied("DOUYIN_RECOVERY_BINDING_INVALID", "抖音恢复请求未绑定当前内部恢复尝试");
    }
    if (directHumanExecution && hostInternalRecoveryAttempt) {
      throw notApplied("DOUYIN_DIRECT_HUMAN_RECOVERY_FORBIDDEN", "抖音人工直发不允许恢复内部补传路径");
    }
    const sealed = await loadSealedAssets(input);
    const approvedCopy = parseApprovedCopy(sealed.copyText, input.plan.work_match);
    const state = assertDouyinResumeState(input.resumeState, {
      input,
      expectedAccount: expected.account,
      accountPolicy,
      sealed,
      copy: approvedCopy,
      recoveryBinding
    });
    assertComposePageBinding(input.composePageBinding, { input, sealed, resumeState: state });
    if (preparedByRef.has(state.upload_ref)) {
      throw notApplied("DOUYIN_RESUME_ALREADY_ACTIVE", "抖音恢复状态已在当前driver中激活");
    }

    let adoptedPage = null;
    try {
      const beforeAdopt = await inspectExistingComposePageCandidates(input.plan.work_match.text);
      if (!beforeAdopt.complete) {
        throw notApplied("DOUYIN_RESUME_PAGE_INVENTORY_UNVERIFIED", "抖音恢复前未完成同origin编辑页清点");
      }
      if (beforeAdopt.candidates.length >= 2) {
        throw notApplied(
          "DOUYIN_MULTIPLE_COMPOSE_PAGES",
          "抖音恢复发现两个或更多compose页，禁止自动选择"
        );
      }
      if (typeof session.adoptBoundActionPage !== "function" || typeof session.ownsActionPage !== "function") {
        throw notApplied("DOUYIN_RESUME_CAPABILITY_MISSING", "Host缺少抖音精确操作页恢复能力");
      }
      const adopted = await session.adoptBoundActionPage({
        target_id: state.target_id,
        origin: state.origin,
        path: state.path
      });
      if (!adopted?.page || adopted.target_id !== state.target_id || adopted.origin !== state.origin ||
          adopted.path !== state.path || adopted.adopted !== true ||
          session.ownsActionPage(adopted.page) !== true) {
        throw notApplied("DOUYIN_RESUME_TARGET_INVALID", "抖音恢复页未精确采用原target、origin和path");
      }
      adoptedPage = adopted.page;
      if (beforeAdopt.candidates.length === 1 && beforeAdopt.candidates[0].page !== adopted.page) {
        throw notApplied("DOUYIN_RESUME_TARGET_INVALID", "抖音恢复target与唯一已观察compose页不一致");
      }
      const afterAdopt = await inspectExistingComposePageCandidates(
        input.plan.work_match.text,
        { currentOperationPage: adopted.page }
      );
      if (!afterAdopt.complete || afterAdopt.candidates.length !== 1 ||
          afterAdopt.candidates[0].page !== adopted.page) {
        throw notApplied(
          afterAdopt.candidates.length >= 2 ? "DOUYIN_MULTIPLE_COMPOSE_PAGES" : "DOUYIN_RESUME_PAGE_INVENTORY_UNVERIFIED",
          "抖音恢复后未能将唯一compose页绑定原target"
        );
      }
      const page = adopted.page;
      const currentUrl = await requirePageOrigin(session, page);
      if (new URL(currentUrl).pathname !== COMPOSE_PATH) {
        throw notApplied("DOUYIN_RESUME_TARGET_DRIFT", "抖音恢复target路径已漂移");
      }

      const videoBinding = await retainedVideoBinding(page,sealed.video,state.video_file_binding_sha256,
        {allowPreview:state.schema_version==='douyin-compose-resume-state.v2',allowBrowser:state.schema_version==='douyin-compose-resume-state.v3',allowTranscode:state.schema_version==='douyin-compose-resume-state.v4',humanPreviewAcceptanceDigest:state.schema_version==='douyin-compose-resume-state.v5'?state.preview_acceptance_sha256:null,expectedAcceptedPreviewDigest:state.schema_version==='douyin-compose-resume-state.v5'?state.accepted_preview_sha256:null});
      if (!videoBinding.verified || videoBinding.digest !== state.video_file_binding_sha256 ||
        (state.schema_version==='douyin-compose-resume-state.v4'&&(videoBinding.transcodeProof?.preview_sha256!==state.transcode_preview_sha256||videoBinding.transcodeProof?.proof_sha256!==state.transcode_proof_sha256))) {
        throw notApplied("DOUYIN_RESUME_VIDEO_BINDING_DRIFT", "抖音恢复页的密封视频FileList绑定已漂移");
      }
      const observedTitle = normalize(await session.readValue(page, TITLE_SELECTOR), 200);
      if (observedTitle !== approvedCopy.title ||
          !await verifyStableCaptionBinding(session, page, approvedCopy.caption)) {
        throw notApplied("DOUYIN_RESUME_COPY_DRIFT", "抖音恢复页标题或文案与密封批准内容不一致");
      }
      const composeBody = normalize(await session.visibleText(page), 20_000);
      if (!coverQualityAcceptable(composeBody)) {
        throw notApplied("DOUYIN_RESUME_COVER_DRIFT", "抖音恢复页双封面质量状态已漂移");
      }
      const coverPreview = await composeCoverPreviewSnapshot(page);
      if (coverPreview.status !== "VERIFIED" ||
          coverPreview.digest !== state.applied_cover_preview_sha256 ||
          coverPreview.roles?.portrait_3_4?.digest !== state.portrait_cover_preview_sha256 ||
          coverPreview.roles?.landscape_4_3?.digest !== state.landscape_cover_preview_sha256 ||
          (["VERIFIED","SHARED_PREVIEW"].includes(state.initial_cover_preview_status) &&
           (coverPreview.roles.portrait_3_4.digest === state.initial_portrait_cover_preview_sha256 ||
            coverPreview.roles.landscape_4_3.digest === state.initial_landscape_cover_preview_sha256))) {
        throw notApplied("DOUYIN_RESUME_COVER_PREVIEW_DRIFT", "抖音恢复页的竖横双封面预览绑定已漂移");
      }
      if (state.aigc_disclosure_required) {
        const disclosure = await readAigcDisclosureState(session, page);
        if (!disclosure.controlVisible || !disclosure.applied) {
          throw notApplied("DOUYIN_RESUME_AI_DECLARATION_DRIFT", "抖音恢复页AI自主声明未保持已选状态");
        }
      }

      const creatorInput = {
        platform: PLATFORM,
        origin: ORIGIN,
        account: expected.account,
        identityCheckMode: managementReadMode(accountPolicy),
        candidate: {
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          ...(input.plan.work_search_query ? { searchQuery: input.plan.work_search_query } : {})
        }
      };
      const creator = await readCreatorOnIndependentPages(creatorInput, "douyin-resume-management-readonly");
      if (!creatorAccessVerified(creator, accountPolicy)) {
        throw notApplied("DOUYIN_RESUME_CREATOR_RECHECK_UNVERIFIED", "抖音恢复时未充分验证会话、运营权限及适用账号策略");
      }
      const matchingRows = creator.evidence?.allWorkMatchingRows;
      if (!Array.isArray(matchingRows)) {
        throw notApplied("DOUYIN_RESUME_DRAFT_BINDING_DRIFT", "抖音恢复时缺少完整work match行证据");
      }
      const observedRows = matchingRows.map((row) => {
        const identity = stableRowIdentity(row);
        return { row, identity, identityDigest: identity === null ? null : textSha256(identity) };
      });
      if (observedRows.some(({ identity }) => identity === null) ||
          new Set(observedRows.map(({ identityDigest }) => identityDigest)).size !== observedRows.length) {
        throw notApplied("DOUYIN_RESUME_DRAFT_BINDING_DRIFT", "抖音恢复时匹配行无法形成唯一稳定身份");
      }
      const baselineIdentityDigests = new Set(state.baseline_matching_row_identity_sha256s);
      const boundDraftIdentityDigest = state.bound_self_draft_identity_sha256;
      const allowedIdentityDigests = new Set([
        ...baselineIdentityDigests,
        ...(boundDraftIdentityDigest === null ? [] : [boundDraftIdentityDigest])
      ]);
      const observedIdentityDigests = new Set(observedRows.map(({ identityDigest }) => identityDigest));
      const exactIdentitySet = observedIdentityDigests.size === allowedIdentityDigests.size &&
        [...observedIdentityDigests].every((digest) => allowedIdentityDigests.has(digest));
      const boundDraftRows = boundDraftIdentityDigest === null
        ? []
        : observedRows.filter(({ identityDigest }) => identityDigest === boundDraftIdentityDigest);
      if (!exactIdentitySet || (boundDraftIdentityDigest !== null &&
          (boundDraftRows.length !== 1 || classifyManagementStatus(boundDraftRows[0].row) !== "NOT_SUBMITTED"))) {
        throw notApplied("DOUYIN_RESUME_DRAFT_BINDING_DRIFT", "抖音恢复时管理页草稿/work match不再精确绑定原upload");
      }
      const baselineMatchingRowIdentities = observedRows
        .filter(({ identityDigest }) => baselineIdentityDigests.has(identityDigest))
        .map(({ identity }) => identity);
      const boundDraftIdentity = boundDraftRows[0]?.identity ?? null;

      preparedByRef.set(state.upload_ref, {
        page,
        actionPageOwned: true,
        targetId: state.target_id,
        account: expected.account,
        accountClaimKey: accountPolicy.accountClaimKey,
        identityCheckMode: accountPolicy.mode,
        managementOnly: accountPolicy.managementOnly,
        directHumanExecution,
        hostInternalRecoveryAttempt,
        recoveryBinding,
        aigcDisclosure: input.plan.aigc_disclosure,
        aigcDisclosureRequired: state.aigc_disclosure_required,
        packageId: input.packageId,
        intentId: input.intentId,
        uploadIdempotencyKey: state.upload_idempotency_key,
        packageDigest: input.packageDigest,
        plan: input.plan,
        copy: approvedCopy,
        composeEvidence: null,
        videoSha256: sealed.video.sha256,
        sealedVideo: sealed.video,
        videoBindingDigest: state.video_file_binding_sha256,
        videoTranscodeProof: videoBinding.transcodeProof??null,
        acceptedPreviewProof:videoBinding.acceptedPreviewProof??null,
        videoBindingScope:state.schema_version==='douyin-compose-resume-state.v5'?'HUMAN_ACCEPTED_VISIBLE_PREVIEW':state.schema_version==='douyin-compose-resume-state.v4'?'TRANSCODE_FULL_TIMELINE_AV':state.schema_version==='douyin-compose-resume-state.v3'?'BROWSER_CURRENT_SOURCE_BYTES':state.schema_version==='douyin-compose-resume-state.v2'?'SAME_ORIGIN_BLOB':'FILE_LIST',
        coverBindingDigests: {
          portrait_3_4: state.portrait_cover_file_binding_sha256,
          landscape_4_3: state.landscape_cover_file_binding_sha256
        },
        coverPreviewDigest: state.applied_cover_preview_sha256,
        coverPreviewRoles: coverPreview.roles,
        initialCoverPreviewStatus: state.initial_cover_preview_status,
        initialCoverPreviewSampleCount: null,
        initialCoverPreviewStableSpanMs: null,
        initialCoverPreviewRoles: ["VERIFIED","SHARED_PREVIEW"].includes(state.initial_cover_preview_status) ? {
          portrait_3_4: { digest: state.initial_portrait_cover_preview_sha256 },
          landscape_4_3: { digest: state.initial_landscape_cover_preview_sha256 }
        } : null,
        baselineMatchingRowIdentities,
        draftBinding: {
          uploadRef: state.upload_ref,
          uploadIdempotencyKey: state.upload_idempotency_key,
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          boundSelfDraftIdentities: boundDraftIdentity === null ? [] : [boundDraftIdentity]
        }
      });
      return {
        accepted: true,
        origin: ORIGIN,
        account: accountPolicy.accountClaimKey,
        uploadRef: state.upload_ref,
        resumed: true,
        resumeState: state
      };
    } catch (error) {
      if (adoptedPage !== null && typeof session.ownsActionPage === "function" &&
          session.ownsActionPage(adoptedPage) === true && typeof session.closeActionPage === "function") {
        await session.closeActionPage(adoptedPage).catch(() => {});
      }
      preparedByRef.delete(state.upload_ref);
      if (error instanceof AdapterOperationError && error.outcome === "DEFINITIVE_NOT_APPLIED") throw error;
      if (error?.outcome === "DEFINITIVE_NOT_APPLIED") {
        throw preserveDefinitiveNotApplied(error, "DOUYIN_RESUME_NOT_APPLIED");
      }
      throw notApplied("DOUYIN_RESUME_NOT_APPLIED", String(error?.message || error));
    }
  }

  async function assertPreparedComposePage(prepared) {
    const url = new URL(await requirePageOrigin(session, prepared.page));
    if (url.pathname !== COMPOSE_PATH) {
      throw notApplied("DOUYIN_COMPOSE_STATE_LOST", "请返回本次上传绑定的抖音合成页后核验。");
    }
    // Older preparations retain the original live Page. Newer and resumed
    // preparations also carry the native target recorded by this upload.
    if (prepared.targetId) {
      const descriptor = typeof session.describeActionPage === "function" && session.ownsActionPage?.(prepared.page) === true
        ? await session.describeActionPage(prepared.page, { origin: ORIGIN, path: COMPOSE_PATH }).catch(() => null) : null;
      if (descriptor?.target_id !== prepared.targetId || descriptor.origin !== ORIGIN || descriptor.path !== COMPOSE_PATH) {
        throw notApplied("DOUYIN_COMPOSE_PAGE_BINDING_DRIFT", "请重新连接并返回本次上传绑定的原合成页核验。");
      }
    }
  }

  async function preflightSubmit(input) {
    assertPublicationModeImplemented(PLATFORM, input?.plan);
    assertFixedInput(input,{phase:'submit',needsPlan:true});
    const expected=assertPlan(input.plan,{directHumanExecution:input.directHumanExecution===true});
    const policy=writeAccountPolicy(input,expected,'douyin.preflightSubmit');
    const p=preparedByRef.get(input.uploadRef);
    if(!p||p.packageDigest!==input.packageDigest||p.intentId!==input.intentId||p.packageId!==input.packageId||
       p.accountClaimKey!==policy.accountClaimKey||p.identityCheckMode!==policy.mode||submitAttempts.has(input.idempotencyKey))
      throw notApplied('DOUYIN_PREPARED_UPLOAD_MISMATCH','preflight must bind current prepared upload');
    const page=p.page;
    await assertPreparedComposePage(p);
    if(normalize(await session.readValue(page,TITLE_SELECTOR),200)!==p.copy.title||!await verifyStableCaptionBinding(session,page,p.copy.caption))
      throw notApplied('DOUYIN_COMPOSE_COPY_DRIFT','preflight copy changed');
    const body=normalize(await session.visibleText(page),20000);
    if(!coverQualityAcceptable(body)||!matchesPreparedDouyinCoverPreview(await composeCoverPreviewSnapshot(page),p))
      throw notApplied('DOUYIN_COMPOSE_COVER_PREVIEW_DRIFT','preflight cover changed');
    const proof=await refreshDouyinVideoBinding(page,p.sealedVideo,p.videoBindingDigest,
      {scope:p.videoBindingScope,transcodeProof:p.videoTranscodeProof,acceptedPreviewProof:p.acceptedPreviewProof,uploadTimePreviewDigest:p.videoUploadTimePreviewDigest});
    if(!proof.verified||proof.digest!==p.videoBindingDigest)throw notApplied('DOUYIN_COMPOSE_VIDEO_BINDING_DRIFT','preflight video changed');
    const creator=await readCreatorOnIndependentPages({platform:PLATFORM,origin:ORIGIN,account:expected.account,identityCheckMode:managementReadMode(policy),candidate:{assetSha256:p.videoSha256,workMatch:input.plan.work_match,...(input.plan.work_search_query?{searchQuery:input.plan.work_search_query}:{})}},'douyin-submit-preflight');
    if(!creatorAccessVerified(creator,policy))throw notApplied('DOUYIN_SUBMIT_CREATOR_RECHECK_FAILED','preflight creator access unavailable');
    const drafts=new Set(p.draftBinding?.boundSelfDraftIdentities??[]),rows=creator.evidence?.matchingRows??[];
    if(rows.some(r=>!drafts.has(stableRowIdentity(r))||classifyManagementStatus(r)!=='NOT_SUBMITTED')||rows.length!==drafts.size)
      throw notApplied('DOUYIN_SUBMIT_DUPLICATE_RECHECK_BLOCKED','preflight matching row not bound to original draft');
    const controls=page.locator(PUBLISH_CONTROL_SELECTOR).filter({hasText:PUBLISH_CONTROL_TEXT});
    SEL.note("compose", "publish_button", PUBLISH_LOOKUP);
    if(typeof controls.count==='function'&&await controls.count()===1&&typeof controls.scrollIntoViewIfNeeded==='function')await controls.scrollIntoViewIfNeeded({timeout:5000});
    // Preflight must not reserve the node. A normal resolution installs an
    // expando that makes the subsequent real submit resolution fail closed.
    const resolved=await session.resolveUniqueClickable(controls,{expectedText:'发布',inspectOnly:true,hitTest:true});
    if(resolved?.candidateCount!==1||resolved.visible!==true||resolved.disabled!==false||resolved.textMatched!==true||resolved.occluded===true)
      throw notApplied('DOUYIN_SUBMIT_CONTROL_AMBIGUOUS','preflight publish control must be unique visible enabled and not covered');
    // PB-12: read the visibility back before any submit opportunity is spent.
    let ready={ready:true,external_writes_performed:false};
    if((p.visibility??'PUBLIC')!=='PUBLIC') {
      const observed=await readSelectedVisibility(page,selectors);
      if(observed!==p.visibility)throw notApplied('DOUYIN_PUBLICATION_MODE_DRIFT',`提交前可见范围回读为${observed??'未知'}，不是${p.visibility}；未消费提交机会`);
      ready={ready:true,external_writes_performed:false,publicationModeEvidence:publicationModeEvidence({platform:PLATFORM,plan:input.plan,phase:'PRE_SUBMIT',
        intentId:p.intentId,packageDigest:p.packageDigest,sourceVideoSha256:p.videoSha256,targetId:p.targetId,uploadRef:input.uploadRef,visibility:observed,observedAt:clockNow(clock)})};
    }
    // Round 8 (B2): the AI declaration is read back here too (read only), so
    // FORM_FILLED means title, caption, declaration and visibility all read back.
    if(p.aigcDisclosureRequired) {
      const disclosure=await readAigcDisclosureState(session,page);
      if(!disclosure.controlVisible||!disclosure.applied)throw notApplied('DOUYIN_AI_DECLARATION_DRIFT','preflight AI declaration changed');
    }
    await emitAdapterStep(input,PLATFORM,'FORM_FILLED');
    return ready;
  }

  async function submit(input) {
    assertPublicationModeImplemented(PLATFORM, input?.plan);
    assertFixedInput(input, { phase: "submit", needsPlan: true });
    const directHumanExecution = input.directHumanExecution === true;
    const hostInternalRecoveryAttempt = input.hostInternalRecoveryAttempt === true;
    const internalRecoveryBinding = readRecoveryBinding(input);
    const expected = assertPlan(input.plan, { directHumanExecution });
    const accountPolicy = writeAccountPolicy(input, expected, "douyin.submit");
    if (!HEX64.test(input.packageDigest ?? "") || typeof input.uploadRef !== "string" || typeof input.idempotencyKey !== "string") {
      throw notApplied("DOUYIN_SUBMIT_BINDING_INVALID", "抖音 submit 缺少 package/upload/idempotency 绑定");
    }
    if (hostInternalRecoveryAttempt !== (internalRecoveryBinding !== null) ||
        (internalRecoveryBinding && internalRecoveryBinding.packageDigest !== input.packageDigest)) {
      throw notApplied("DOUYIN_RECOVERY_BINDING_INVALID", "抖音提交未绑定当前内部恢复尝试");
    }
    if (directHumanExecution && hostInternalRecoveryAttempt) {
      throw notApplied(
        "DOUYIN_DIRECT_HUMAN_RECOVERY_FORBIDDEN",
        "抖音人工直发不允许进入内部补传路径"
      );
    }
    if (submitAttempts.has(input.idempotencyKey)) {
      throw uncertain("DOUYIN_SUBMIT_REPLAY_BLOCKED", "同一抖音 submit idempotency key 已使用，禁止自动重试");
    }
    submitAttempts.add(input.idempotencyKey);
    const prepared = preparedByRef.get(input.uploadRef);
    if (!prepared || prepared.packageDigest !== input.packageDigest || prepared.account !== expected.account ||
        prepared.packageId !== input.packageId || prepared.intentId !== input.intentId ||
        prepared.accountClaimKey !== accountPolicy.accountClaimKey ||
        prepared.identityCheckMode !== accountPolicy.mode || prepared.managementOnly !== accountPolicy.managementOnly ||
        prepared.directHumanExecution !== directHumanExecution ||
        prepared.hostInternalRecoveryAttempt !== hostInternalRecoveryAttempt ||
        JSON.stringify(prepared.recoveryBinding) !== JSON.stringify(internalRecoveryBinding) ||
        prepared.aigcDisclosure !== input.plan.aigc_disclosure) {
      throw notApplied("DOUYIN_PREPARED_UPLOAD_MISMATCH", "抖音 submit 未绑定本进程已密封的 compose 状态");
    }

    let clickMayHaveBeenSent = false;
    try {
      const page = prepared.page;
      await assertPreparedComposePage(prepared);
      if (normalize(await session.readValue(page, TITLE_SELECTOR), 200) !== prepared.copy.title ||
          !await verifyStableCaptionBinding(session, page, prepared.copy.caption)) {
        throw notApplied("DOUYIN_COMPOSE_COPY_DRIFT", "抖音提交前文案与已批准内容漂移");
      }
      const body = normalize(await session.visibleText(page), 20_000);
      if (!coverQualityAcceptable(body)) {
        throw notApplied("DOUYIN_COMPOSE_COVER_DRIFT", "抖音提交前双封面状态漂移");
      }
      if (prepared.aigcDisclosureRequired) {
        const disclosure = await readAigcDisclosureState(session, page);
        if (!disclosure.controlVisible || !disclosure.applied) {
          throw notApplied("DOUYIN_AI_DECLARATION_DRIFT", "抖音提交前 AI 自主声明漂移");
        }
      }

      const creatorInput = {
        platform: PLATFORM,
        origin: ORIGIN,
        account: expected.account,
        identityCheckMode: managementReadMode(accountPolicy),
        candidate: {
          assetSha256: prepared.videoSha256,
          workMatch: input.plan.work_match,
          ...(input.plan.work_search_query ? { searchQuery: input.plan.work_search_query } : {}),
        }
      };
      const preSubmitCreator = await readCreatorOnIndependentPages(creatorInput, "douyin-submit-precheck");
      if (!creatorAccessVerified(preSubmitCreator, accountPolicy)) {
        throw notApplied(
          "DOUYIN_SUBMIT_CREATOR_RECHECK_FAILED",
          accountPolicy.managementOnly
            ? "抖音最终发布点击前未重验当前已认证会话和运营权限"
            : "抖音最终发布点击前未同时重验目标抖音号、会话和运营权限"
        );
      }
      const boundSelfDraftIdentities = new Set(prepared.draftBinding?.boundSelfDraftIdentities ?? []);
      const preSubmitMatchingRows = preSubmitCreator.evidence?.matchingRows ?? [];
      const unboundDuplicateRows = preSubmitMatchingRows.filter((row) => {
        const identity = stableRowIdentity(row);
        return identity === null || !boundSelfDraftIdentities.has(identity) ||
          classifyManagementStatus(row) !== "NOT_SUBMITTED";
      });
      const boundDraftMissing = boundSelfDraftIdentities.size === 1 && preSubmitMatchingRows.length !== 1;
      const unexpectedMatch = boundSelfDraftIdentities.size === 0 && preSubmitMatchingRows.length !== 0;
      if (unboundDuplicateRows.length > 0 || boundDraftMissing || unexpectedMatch) {
        throw notApplied(
          "DOUYIN_SUBMIT_DUPLICATE_RECHECK_BLOCKED",
          "抖音最终点击前出现无法绑定到本次upload的匹配作品或草稿"
        );
      }
      await assertPreparedComposePage(prepared);
      if (normalize(await session.readValue(page, TITLE_SELECTOR), 200) !== prepared.copy.title ||
          !await verifyStableCaptionBinding(session, page, prepared.copy.caption)) {
        throw notApplied("DOUYIN_COMPOSE_COPY_DRIFT", "抖音独立重验后文案与已批准内容漂移");
      }
      const finalComposeBody = normalize(await session.visibleText(page), 20_000);
      if (!coverQualityAcceptable(finalComposeBody)) {
        throw notApplied("DOUYIN_COMPOSE_COVER_DRIFT", "抖音独立重验后双封面状态漂移");
      }
      if (prepared.aigcDisclosureRequired) {
        const finalDisclosure = await readAigcDisclosureState(session, page);
        if (!finalDisclosure.controlVisible || !finalDisclosure.applied) {
          throw notApplied("DOUYIN_AI_DECLARATION_DRIFT", "抖音独立重验后 AI 自主声明漂移");
        }
      }
      const currentVideoBinding = await refreshDouyinVideoBinding(page,prepared.sealedVideo,prepared.videoBindingDigest,
        {scope:prepared.videoBindingScope,transcodeProof:prepared.videoTranscodeProof,acceptedPreviewProof:prepared.acceptedPreviewProof,uploadTimePreviewDigest:prepared.videoUploadTimePreviewDigest});
      if (!currentVideoBinding.verified || currentVideoBinding.digest !== prepared.videoBindingDigest ||
        (prepared.videoBindingScope==='TRANSCODE_FULL_TIMELINE_AV'&&(currentVideoBinding.transcodeProof?.preview_sha256!==prepared.videoTranscodeProof?.preview_sha256||currentVideoBinding.transcodeProof?.proof_sha256!==prepared.videoTranscodeProof?.proof_sha256))) {
        throw notApplied("DOUYIN_COMPOSE_VIDEO_BINDING_DRIFT", "抖音提交前密封视频FileList字节绑定漂移");
      }
      const currentCoverPreview = await composeCoverPreviewSnapshot(page);
      if (!matchesPreparedDouyinCoverPreview(currentCoverPreview, prepared)) {
        throw notApplied("DOUYIN_COMPOSE_COVER_PREVIEW_DRIFT", "抖音提交前竖横封面角色或主表单预览绑定漂移");
      }
      if (typeof session.resolveUniqueClickable !== "function" || typeof session.clickResolvedControl !== "function") {
        throw notApplied("DOUYIN_SUBMIT_CONTROL_UNRESOLVABLE", "Host transport缺少抖音严格发布控件解析契约");
      }
      if ((prepared.visibility ?? "PUBLIC") !== "PUBLIC") {
        const observedVisibility = await readSelectedVisibility(page, selectors);
        if (observedVisibility !== prepared.visibility) {
          throw notApplied("DOUYIN_PUBLICATION_MODE_DRIFT", `抖音发布点击前可见范围回读为${observedVisibility ?? "未知"}，不是${prepared.visibility}；未点击发布`);
        }
      }
      const publishControls = page.locator(PUBLISH_CONTROL_SELECTOR).filter({ hasText: PUBLISH_CONTROL_TEXT });
      if(typeof publishControls.count==='function'&&await publishControls.count()===1&&typeof publishControls.scrollIntoViewIfNeeded==='function')await publishControls.scrollIntoViewIfNeeded({timeout:5000});
      const resolved = await session.resolveUniqueClickable(publishControls, { expectedText: "发布", hitTest: true });
      SEL.note("compose", "publish_button", PUBLISH_LOOKUP, resolved?.candidateCount ?? null);
      if (resolved?.candidateCount !== 1 || !resolved?.binding || resolved.visible !== true ||
          resolved.disabled !== false || resolved.textMatched !== true || resolved.occluded === true) {
        throw notApplied("DOUYIN_SUBMIT_CONTROL_AMBIGUOUS", "抖音原compose页未且仅出现一个可用且未被遮挡的发布控件");
      }
      let submittedAtMs = null;
      const clicked = await session.clickResolvedControl(resolved.binding, {
        expectedText: "发布",
        assertActive: input.assertActive,
        onBeforeMutation: async () => {
          await assertPreparedComposePage(prepared);
          const mutationBoundaryCoverPreview = await composeCoverPreviewSnapshot(page);
          if (!matchesPreparedDouyinCoverPreview(mutationBoundaryCoverPreview, prepared)) {
            throw notApplied(
              "DOUYIN_COMPOSE_COVER_PREVIEW_DRIFT",
              "抖音发布点击原子边界前竖横封面预览绑定漂移"
            );
          }
          await input.assertActive?.();
          // Round 8 (B2, PB-09): durable claim before the one 发布 click; a
          // rejecting hook stops here, so no click is dispatched.
          await emitAdapterStep(input, PLATFORM, "SUBMIT_CLICKED");
          clickMayHaveBeenSent = true;
          submittedAtMs = clockNow(clock);
        }
      });
      if (!clicked) {
        clickMayHaveBeenSent = false;
        throw notApplied("DOUYIN_SUBMIT_CONTROL_DRIFT", "抖音发布按钮在原子点击紧前漂移");
      }
      let rows = [];
      let matchingNewRows = [];
      let postSubmitCreator = null;
      // A single post-submit reader owns at most one management tab and one
      // optional identity tab. Never multiply navigation by a 91-iteration
      // loop; an unknown result is retained for read-only reconciliation.
      const postSubmitDeadline = observationNow(session) + postSubmitTimeoutMs;
      const readBudget = postSubmitReadBudget(session, postSubmitTimeoutMs);
      const postSubmitPages = new Map();
      const closingPages = new Set();
      const closePostPage = async inspectionPage => {
        if (closingPages.has(inspectionPage)) return;
        closingPages.add(inspectionPage);
        await boundedReadCleanup(() => session.closeInspectionPage(inspectionPage), inspectionCleanupTimeoutMs);
      };
      let cachedPostIdentity = null;
      const postRemaining = () => Math.max(0, postSubmitDeadline - observationNow(session));
      const baselineNegative = preSubmitMatchingRows.length === 0 &&
        ["EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"].includes(preSubmitCreator.evidence?.management_negative_proof);
      const visibleNewAfterSubmit = (row) => {
        const publishedMs = visibleRowTimestamp(row, clockNow(clock));
        return baselineNegative && publishedMs !== null && submittedAtMs !== null &&
          publishedMs >= Math.floor(submittedAtMs / 60_000) * 60_000 &&
          publishedMs <= clockNow(clock) + 120_000;
      };
      const completeRows = evidence => evidence?.list_root_verified === true && evidence.rows_scoped_to_list === true &&
        evidence.rows_truncated === false && Number.isInteger(evidence.raw_visible_row_count) &&
        evidence.raw_visible_row_count >= 0 && evidence.raw_visible_row_count === evidence.management_row_count;
      const processingNewAfterSubmit = row => (prepared.visibility ?? 'PUBLIC') === 'PUBLIC' && baselineNegative &&
        completeRows(preSubmitCreator.evidence) && completeRows(postSubmitCreator?.evidence) && rows.length === 1 &&
        Number.isFinite(submittedAtMs) && clockNow(clock) >= submittedAtMs && clockNow(clock) - submittedAtMs <= 120_000 &&
        classifyManagementStatus(row) === 'UNDER_REVIEW' && row.thumbnailPresent === true && !normalize(row.publishedAtText, 120);
      try {
        for (let attempt = 0; attempt < 3 && postRemaining() > 0; attempt += 1) {
          if (attempt > 0 && postSubmitPages.has("manage")) {
            if (typeof session.refreshInspectionPage !== "function") break;
            await readBudget.run(() => session.refreshInspectionPage({page: postSubmitPages.get("manage"), origin: ORIGIN,
              url: MANAGE_URL, purpose: "douyin-submit-postcheck-manage", timeoutMs: Math.min(15_000, readBudget.remaining())}));
          }
          postSubmitCreator = await readBudget.run(() => readCreatorWithPages(creatorInput, async (url, purpose) => {
            readBudget.remaining();
            if (postSubmitPages.has(purpose)) return postSubmitPages.get(purpose);
            if (postRemaining() <= 0) throw new Error("douyin post-submit deadline exceeded");
            const opened = await session.newInspectionPage({origin: ORIGIN, url,
              purpose: `douyin-submit-postcheck-${purpose}`, timeoutMs: Math.min(15_000, readBudget.remaining())});
            try { readBudget.remaining(); }
            catch (error) {
              if (opened?.createdForInspection === true && opened.page) await closePostPage(opened.page);
              throw error;
            }
            if (!opened?.page || opened.createdForInspection !== true) {
              throw new Error("douyin post-submit inspection page is not Host owned");
            }
            postSubmitPages.set(purpose, opened.page);
            return opened.page;
          }, {deadline: postSubmitDeadline, managementTimeoutMs: 8_000, readSession: readBudget.readSession,
            cachedIdentity: cachedPostIdentity, onIdentityRead: value => { cachedPostIdentity = value; }}));
          if (!creatorAccessVerified(postSubmitCreator, accountPolicy)) {
            throw new Error("douyin post-submit management verification did not verify the management session");
          }
          rows = Array.isArray(postSubmitCreator.evidence?.allWorkMatchingRows)
            ? postSubmitCreator.evidence.allWorkMatchingRows : [];
          matchingNewRows = rows.filter((row) => {
            if (!matchesWork(row, input.plan.work_match)) return false;
            const identity = stableRowIdentity(row);
            return identity !== null ? !prepared.baselineMatchingRowIdentities.includes(identity)
              : visibleNewAfterSubmit(row) || processingNewAfterSubmit(row);
          });
          if (matchingNewRows.length > 1) break;
          if (matchingNewRows.length === 1 &&
              (["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(classifyManagementStatus(matchingNewRows[0])) ||
               ((prepared.visibility ?? "PUBLIC") !== "PUBLIC" && douyinPrivateRowListed(matchingNewRows[0])))) break;
          if (attempt === 2 || postRemaining() <= 1_000) break;
          if (typeof session.wait === "function") await readBudget.run(() => session.wait(1_000));
          else await readBudget.run(() => new Promise((resolvePromise) => setTimeout(resolvePromise, 1_000)));
        }
      } finally {
        readBudget.stop();
        for (const inspectionPage of [...postSubmitPages.values()].reverse()) {
          await closePostPage(inspectionPage);
        }
      }
      const managementScreenshotEvidence = postSubmitCreator?.evidence?.screenshot ?? null;
      if (matchingNewRows.length !== 1) throw new Error("douyin management page did not expose exactly one newly appeared target row");
      const matched = matchingNewRows[0];
      const processing = processingNewAfterSubmit(matched);
      if (!processing && isTodayLabel(matched.publishedAtText, clockNow(clock)) !== true) {
        throw new Error("douyin newly appeared target row is not explicitly dated today");
      }
      if (!matched.thumbnailPresent) throw new Error("douyin newly appeared target row has no visible thumbnail");
      // A public plan whose new row carries a privacy label (e.g. the account
      // defaults to private) never counts as a public publication.
      if ((prepared.visibility ?? "PUBLIC") === "PUBLIC" && normalize(matched.privacyText, 40)) {
        throw uncertain("DOUYIN_PUBLICATION_MODE_MISMATCH", `抖音作品为公开计划，但管理行显示「${normalize(matched.privacyText, 40)}」`);
      }
      const managementStatus = (prepared.visibility ?? "PUBLIC") !== "PUBLIC" && classifyManagementStatus(matched) === "SUBMITTED_UNCONFIRMED" &&
        douyinPrivateRowListed(matched) ? "PUBLISHED" : classifyManagementStatus(matched);
      if (!["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(managementStatus)) {
        throw new Error(`douyin matching row has an unconfirmed management state: ${managementStatus}`);
      }
      const hasStableIdentity = stableRowIdentity(matched) !== null;
      const visibleResult = !hasStableIdentity || processing ? visibleManagementEvidence(matched, input.plan.work_match,
        clockNow(clock), "POST_SUBMIT", {submitted_at: new Date(submittedAtMs).toISOString(),
          baseline_match_count: 0, baseline_negative_proof: baselineNegative,
          timestamp_matches_submission: !processing && visibleNewAfterSubmit(matched),
          ...(processing ? { click_confirmed:true, baseline_inspection_complete:true, post_submit_inspection_complete:true } : {})},
          (prepared.visibility ?? "PUBLIC") !== "PUBLIC") : null;
      if ((!hasStableIdentity || processing) && (!visibleResult || !managementScreenshotEvidence)) {
        throw new Error("douyin visible management result lacks a screenshot or correlated submit evidence");
      }
      const { managementRowIdentity, managementRow, managementEvidence } = hasStableIdentity && !processing
        ? finalManagementEnvelope(matched, managementStatus)
        : {managementRowIdentity: null, managementRow: matched, managementEvidence: null};
      const submissionRef = makeRef(
        "submit",
        input.packageDigest,
        input.idempotencyKey,
        managementRowIdentity ?? visibleResult.row_text_sha256,
        managementStatus
      );
      preparedByRef.delete(input.uploadRef);
      if (prepared.actionPageOwned === true && typeof session.closeActionPage === "function") {
        // Management-page evidence is already terminal for this one submit
        // click, so closing only the Host-owned compose tab cannot erase or
        // duplicate the accepted platform effect.
        await boundedReadCleanup(() => session.closeActionPage(prepared.page), inspectionCleanupTimeoutMs);
      }
      return {
        accepted: true,
        origin: ORIGIN,
        account: accountPolicy.accountClaimKey,
        state: "SUBMITTED",
        submissionRef,
        managementStatus,
        managementRow,
        managementRowIdentity,
        managementEvidence,
        managementScreenshotEvidence,
        ...(visibleResult ? {visibleManagementEvidence: visibleResult} : {}),
        // PB-12: the management row's own privacy label is the only proof of 仅自己可见.
        ...((prepared.visibility ?? "PUBLIC") !== "PUBLIC" ? { privacyReadback: { row_privacy_text: matched.privacyText ?? null,
          verified: PRIVATE_ROW_MARKER.test(matched.privacyText ?? "") },
          ...(PRIVATE_ROW_MARKER.test(matched.privacyText ?? "") ? { publicationModeEvidence: publicationModeEvidence({ platform: PLATFORM, plan: input.plan,
            phase: "MANAGEMENT", intentId: prepared.intentId, packageDigest: prepared.packageDigest, sourceVideoSha256: prepared.videoSha256,
            targetId: prepared.targetId, uploadRef: input.uploadRef, visibility: prepared.visibility, observedAt: clockNow(clock) }) } : {}) } : {}),
        finalPublicationVerified: false,
        videoVerification: {scope:currentVideoBinding.scope??'FILE_LIST',
          byte_identity:!['TRANSCODE_FULL_TIMELINE_AV','HUMAN_ACCEPTED_VISIBLE_PREVIEW',DOUYIN_UPLOAD_TIME_SCOPE].includes(currentVideoBinding.scope),
          source_sha256:prepared.videoSha256,proof_sha256:currentVideoBinding.transcodeProof?.proof_sha256??null}
      };
    } catch (error) {
      if (!clickMayHaveBeenSent) {
        // Fix (0.8.148): a specific preflight failure (compose page lost,
        // copy/cover/video drift, duplicate recheck, control ambiguity or
        // creator access) must surface with its exact code and keep the
        // prepared compose page so the caller repairs that stage instead of
        // guessing from one catch-all. Only errors that are NOT a definitive
        // not-applied (unexpected/unknown) fall back to the retained guard
        // below, which closes the page and removes the in-memory state.
        if (error instanceof AdapterOperationError && error.outcome === "DEFINITIVE_NOT_APPLIED") {
          throw error;
        }
        // No platform submit mutation crossed the atomic boundary. Remove the
        // in-memory capability and close only the exact Host-owned page. Once
        // the click may have been sent, both are deliberately preserved for
        // read-only reconciliation instead.
        preparedByRef.delete(input.uploadRef);
        if (prepared.actionPageOwned === true && typeof session.closeActionPage === "function") {
          await session.closeActionPage(prepared.page).catch(() => {});
        }
        throw notApplied(
          "DOUYIN_SUBMIT_CREATOR_RECHECK_UNVERIFIED",
          `抖音发布点击前重验未形成充分证据: ${String(error?.message || error)}`
        );
      }
      throw uncertain("DOUYIN_SUBMIT_RESULT_UNCERTAIN", String(error?.message || error));
    }
  }

  async function completeBoundCompose(input) {
    assertPublicationModeImplemented(PLATFORM, input?.plan);
    refuseRestrictedResume(input);
    return upload({...input,resumeOwnedBinding:input.composePageBinding},boundContinuationKey);
  }
  // PB-08: read-only login / account / permission check of an open page.
  const preflight = createPreflightReader(PLATFORM, { clock });
  // Round 3 (chat A, receipt): which selector-map strategy matched for each target used so far.
  // mark()/evidence({since}) keep one operation's matches apart from earlier publishes.
  const selectorMark = () => ({ driver: selectors.mark(), module: moduleSelectors?.mark() ?? 0 });
  const selectorEvidence = (since = null) => mergeSelectorEvidence(selectors.evidence({ since: since?.driver ?? null }),
    moduleSelectors?.evidence({ since: since === null ? null : since.module ?? 0 }) ?? null);
  return Object.freeze({ readCreator, readAccountIdentity, inspectUncertainUpload, inspectBoundCompose, inspectOrphanCompose, abandonResumeCollision, retireFailedUpload, openCoverUploadChooser, completeBoundCompose, upload, resumeCompose, preflightSubmit, submit, preflight, selectorEvidence, selectorMark });
}

export const DOUYIN_DRIVER_CONTRACT = Object.freeze({
  platform: PLATFORM,
  publishControlSelector:PUBLISH_CONTROL_SELECTOR,
  origin: ORIGIN,
  homeUrl: HOME_URL,
  manageUrl: MANAGE_URL,
  uploadUrl: UPLOAD_URL,
  defaultIdentityCheckMode: CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED,
  supportsExplicitSingleUseIdentityCheck: true,
  supportsDefaultIdentitySkip: true,
  uncertainUploadInspectionReadOnly: true,
  automaticRetry: false,
  maxPrimaryVideoUploadsPerCommit: 1,
  maxSubmitClicksPerCommit: 1
});
