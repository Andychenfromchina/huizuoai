import { checkCopyLimits, assertPublishCopyFields, readStructuredPublishCopy } from '../publish-copy.js';
import { WX, WX_DIALOG, WX_LIST_BODY, WX_ROW, WX_PUBLISH_CANDIDATES, WX_DIALOG_BUTTONS, WECHAT_SELECTORS, noteWechat,
  WX_DESCRIPTION_FIELD, WX_COVER_EDIT_BUTTON, WX_COVER_EDIT_BUTTON_WRAP, WX_COVER_PREVIEW_SOURCES, WX_VERTICAL_COVER_WRAP,
  WX_VERTICAL_COVER_IMAGE, WX_VERTICAL_CROP_PREVIEW, WX_UPLOAD_REGIONS, WX_AIGC_CONTROLS, WX_MARK_TAG_DISPLAY, WX_MARK_TAG_PLACEHOLDER,
  WX_FINISH_IMAGE, WX_PREVIEW_CARDS, WX_SELECTABLE_TILE, WX_LIST_WRAPPER, WX_ROW_EXCLUSION, WX_LEGACY_ROWS, WX_LIST_CONTAINERS,
  WX_EMPTY_CANDIDATES, WX_ROW_VISIBILITY_CONTROL, WX_PERMISSION_POPUPS, WX_QR_MARKERS, WX_PUBLISH_ENTRY_CANDIDATES } from "./wechat-selectors.js";
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import { CREATOR_IDENTITY_CHECK_MODES, bytesDigest, fileDigest } from "../contracts.js";
import { AdapterOperationError } from "../executor.js";
import { markWechatBeforeFileSelectionFailure } from './wechat-before-file-failure.js';
import { WECHAT_COVER_PIXELS_UNVERIFIED } from '../publish-task-state.js';
import { assertPublicationModeImplemented, normalizePublicationMode, DAY_POLICY } from "../publication-mode.js";
const MONTH_SCHEDULE_POLICY = "ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI";
import { WECHAT_MARK_TAG_EXPRESSION, applyWechatAiMarkTag } from "./wechat-mark-tag.js";
import { WECHAT_SCHEDULE_EXPRESSION, applyWechatSchedule, readWechatSchedule, wechatScheduleText } from "./wechat-schedule.js";
import { publicationModeEvidence } from "./visibility.js";
import { createPreflightReader } from './preflight.js';
import { ADAPTER_STEP_SCHEMA, emitAdapterStep, isAdapterStepHookFailure } from './adapter-steps.js';
// Round 8 (B2): this driver reports PB-09 steps through input.onStep (see adapter-steps.js).
export const ADAPTER_STEP_HOOK = ADAPTER_STEP_SCHEMA;

export const WECHAT_CHANNELS_PLATFORM = "wechat_channels";
export const WECHAT_CHANNELS_ORIGIN = "https://channels.weixin.qq.com";

const HOME_URL = `${WECHAT_CHANNELS_ORIGIN}/platform`;
const LIST_URL = `${WECHAT_CHANNELS_ORIGIN}/platform/post/list`;
const CREATE_URL = `${WECHAT_CHANNELS_ORIGIN}/platform/post/create`;
const LIST_FRAME_URL = "/micro/content/post/list";
const CREATE_FRAME_URL = "/micro/content/post/create";
const SHORT_TITLE_INPUTS = [
  'input[placeholder="概括视频主要内容，字数建议6-16个字符"]',
  'input[placeholder="填写短标题有机会获得更多流量"]'
];
const HEX64 = /^[0-9a-f]{64}$/;
const PLACEHOLDER_ACCOUNT = /^(?:UNKNOWN|UNVERIFIED|PENDING|TBD|待核验|未核验|须[^，。]*核验)$/i;
const LOGIN_MARKER = /(微信扫码登录|请使用微信扫码|登录后使用|重新登录)/;
const OPERATOR_BLOCK_MARKER = /(你还不能发表视频|暂无发表权限|无发布权限|不是该视频号运营者|请联系管理员授权)/;
const SAFE_REF_PART = /[^A-Za-z0-9._-]/g;
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SAFE_OPERATION_CODE = /^[A-Z][A-Z0-9_]{2,127}$/;
const SAFE_TARGET_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_RESUME_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/;
const SAFE_PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const SAFE_ROW_IDENTITY = /^[^\u0000-\u001f\u007f]{1,600}$/u;
const FINAL_MANAGEMENT_ROW_EVIDENCE_SCHEMA = "baishang-final-management-row-evidence.v1";
const REUSED_INSPECTION_IDENTITY = Symbol("wechat-reused-inspection-identity");
// Relative time labels are separate UI fields. The same words occur inside captions.
const PUBLISHED_AT_TOKEN_PATTERN = /(?<!\S)(?:刚刚|\d{1,3}(?:秒|分钟|小时|天)前|(?:今天|昨日|昨天)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)(?!\S)|\d{4}(?:[-/.]\d{1,2}[-/.]\d{1,2}|年\d{1,2}月\d{1,2}日)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}(?:[-/]\d{1,2}|月\d{1,2}日)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?/gu;
const WECHAT_RESUME_STATE_SCHEMA = "wechat-compose-resume-state.v1";
const WECHAT_PREVIEW_RESUME_STATE_SCHEMA = "wechat-compose-resume-state.v2-blob-proof";
const WECHAT_PIXEL_RESUME_STATE_SCHEMA = "wechat-compose-resume-state.v4-resample-proof";
const WECHAT_APPLIED_RESUME_STATE_SCHEMA = "wechat-compose-resume-state.v5-applied-render-proof";
const WECHAT_VISIBLE_RESUME_STATE_SCHEMA = "wechat-compose-resume-state.v6-visible-preview";
// v6 also existed for operator-accepted previews; never upgrade it by visibility.
// v7 is minted only after the verified crop/apply path and persisted by PREPARED.
export const WECHAT_CONFIRMED_RESUME_STATE_SCHEMA = "wechat-compose-resume-state.v7-confirmed-preview";
const COMPOSE_PAGE_RESUME_BINDING_SCHEMA = "baishang-compose-page-resume-binding.v1";
const WECHAT_RESUME_STATE_KEYS = Object.freeze([
  "schema_version",
  "platform",
  "intent_id",
  "package_id",
  "upload_idempotency_key",
  "target_id",
  "origin",
  "path",
  "upload_ref",
  "package_digest",
  "account",
  "identity_check_mode",
  "direct_human_execution",
  "aigc_disclosure",
  "aigc_disclosure_required",
  "video_sha256",
  "copy_sha256",
  "cover_sha256",
  "copy_fields_sha256",
  "work_match_sha256",
  "video_file_binding_sha256",
  "cover_file_binding_sha256",
  "initial_cover_preview_sha256",
  "selected_cover_preview_sha256",
  "applied_cover_preview_sha256",
  "bound_self_draft_identity"
]);
const COMPOSE_PAGE_RESUME_BINDING_KEYS = Object.freeze(["schema_version", "owner", "state"]);
const COMPOSE_PAGE_RESUME_OWNER_KEYS = Object.freeze([
  "intent_id",
  "package_id",
  "source_video_sha256",
  "platform",
  "target_id",
  "origin",
  "path",
  "upload_idempotency_key"
]);
const COMPOSE_PAGE_RESUME_STATE_KEYS = Object.freeze([
  "revision",
  "state",
  "video_file_binding_sha256",
  "resume_state_sha256",
  "submit_attempt_count"
]);
const STATUS_PATTERNS = Object.freeze([
  // Round 2 (recorded 13 Oct 2026): a 定时 post lists as 将于2026年10月14日 04:03发表.
  ["SCHEDULED", /将于\d{4}年\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2}发表/],
  ["PUBLISHED", /(已发表|已发布|发表成功)/],
  ["UNDER_REVIEW", /(审核中|原创审核中|处理中|待审核|审核通过待发布)/],
  ["REJECTED", /(审核未通过|已驳回|发布失败|已下架|不予通过)/],
  ["DRAFT", /(草稿|编辑中|未发表)/]
]);
const WECHAT_TEXT_BINDING_MAX_ATTEMPTS = 4;
const WECHAT_TEXT_BINDING_RETRY_CODES = new Set([
  "TEXT_INPUT_MISSING",
  "TEXT_INPUT_BINDING_DRIFT",
  "WECHAT_CONTENT_FRAME_MISSING",
  "WECHAT_DEFAULT_CONTEXT_MISSING"
]);
const WECHAT_TEXT_BINDING_REASONS = new Set([
  "AMBIGUOUS",
  "BINDING_DRIFT_BEFORE_MUTATION",
  "CANDIDATE_READ_FAILED",
  "CLICK_BEFORE_MUTATION_FAILED",
  "DETACHED_BEFORE_BIND",
  "DETACHED_OR_HIDDEN",
  "FOCUS_BEFORE_MUTATION_FAILED",
  "FOCUS_DRIFT",
  "FRAME_NOT_READY",
  "MARKER_CONFLICT",
  "MARKER_WRITE_FAILED",
  "NO_ELIGIBLE",
  "NOT_EDITABLE",
  "READ_FAILED",
  "TOKEN_DRIFT",
  "TOO_MANY_CANDIDATES"
]);

// This expression is executed by the Host session in the iframe's default CDP
// execution context.  Matching is deliberately performed per management row;
// a text fragment elsewhere on the page is never treated as a duplicate.
export const WECHAT_LIST_SNAPSHOT_EXPRESSION = `(({ accountId }) => {
  const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const publishedAtTokens = (value) => normalize(value).match(${PUBLISHED_AT_TOKEN_PATTERN}) || [];
  const escapeRegExp = (value) => value.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
  const expectedAccountId = typeof accountId === 'string' ? normalize(accountId) : '';
  const containsAccountId = (text) => expectedAccountId !== '' &&
    new RegExp('(^|[^A-Za-z0-9._-])' + escapeRegExp(expectedAccountId) + '([^A-Za-z0-9._-]|$)').test(text);
  const visible = (node) => {
    if (!node || !node.getBoundingClientRect) return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const classTokens = (node) => String(node?.className || '').split(/\\s+/).filter(Boolean);
  const hasExactClass = (node, name) => classTokens(node).includes(name);
  const exactDivWithClass = (node, name) =>
    String(node?.tagName || '').toUpperCase() === 'DIV' && hasExactClass(node, name);
  const exactVueScopeHost = (node, parent) => {
    const attributes = Array.from(node?.attributes || []);
    return String(node?.tagName || '').toUpperCase() === 'DIV' &&
      classTokens(node).length === 0 && node.parentElement === parent &&
      attributes.length === 1 && /^data-v-[a-z0-9]+$/i.test(String(attributes[0]?.name || '')) &&
      String(attributes[0]?.value || '') === '';
  };
  const bodyText = normalize(document.body?.innerText || '');
  // Round 5 (B5): the list lookups below come from selectors/wechat_channels.v1.json.
  const legacySelectors = '${WX.legacyRows}'.split(',');
  const legacyCandidates = legacySelectors.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
  const allVisibleLegacyCandidates = [...new Set(legacyCandidates.filter(visible))];
  const visibleLegacyCandidates = allVisibleLegacyCandidates.filter((candidate) =>
    !allVisibleLegacyCandidates.some((other) => other !== candidate && candidate.contains(other))
  );
  // The current PostList micro-app renders its rows as direct children of one
  // exact post-list-body. Once any visible post-feed-item exists, that
  // structure is authoritative and legacy selectors must not become a
  // fallback that can turn an incomplete census into a false negative.
  const allVisibleFeedRows = [...new Set(Array.from(document.querySelectorAll('${WX.row}'))
    .filter(visible).filter((node) => hasExactClass(node, '${WX.rowClass}')))];
  const visibleListBodies = [...new Set(Array.from(document.querySelectorAll('${WX.listBody}'))
    .filter(visible).filter((node) => hasExactClass(node, '${WX.listBodyClass}')))];
  const visibleListWrappers = [...new Set(Array.from(document.querySelectorAll('${WX.listWrapper}'))
    .filter(visible).filter((node) => hasExactClass(node, '${WX.listWrapperClass}')))];
  const feedRowsPresent = allVisibleFeedRows.length > 0;
  const currentPostListSurfacePresent = feedRowsPresent ||
    visibleListBodies.length > 0 || visibleListWrappers.length > 0;
  const rowCandidatesForEmptyScope = currentPostListSurfacePresent ? allVisibleFeedRows : visibleLegacyCandidates;
  const rowRootExclusionCandidates = [...new Set([...allVisibleLegacyCandidates, ...allVisibleFeedRows])];
  const authoritativeListRoot = (node) => {
    const testId = String(node.getAttribute?.('data-e2e') || node.getAttribute?.('data-testid') || '');
    if (/^(?:post|video|manage|work|content)(?:[-_]?list)$/i.test(testId)) return true;
    const classes = classTokens(node);
    return classes.some((name) => /^(?:post|video|manage|work|content)(?:-|_)?list$/i.test(name));
  };
  const listContainers = Array.from(document.querySelectorAll('${WX.listContainers}')).filter(visible).filter(authoritativeListRoot)
    .filter((node) => !rowRootExclusionCandidates.includes(node));
  const emptyCandidates = Array.from(document.querySelectorAll('${WX.emptyCandidates}')).filter(visible);
  const emptyTextPattern = /暂无内容|暂无视频|暂无作品|暂无数据|还没有发表|还没有发布/;
  const authoritativeEmptyMarker = (node) => {
    const marker = String(node.getAttribute?.('data-e2e') || node.getAttribute?.('data-testid') || '').toLowerCase();
    const exactEmptyMarker = /^(?:content|work|video|post|manage)(?:[-_]?list)?[-_]empty(?:[-_]?state)?$/i;
    if (exactEmptyMarker.test(marker) && !rowCandidatesForEmptyScope.some((row) => row.contains(node))) return true;
    const classes = String(node.className || '').split(/\\s+/).filter(Boolean);
    return !rowCandidatesForEmptyScope.some((row) => row.contains(node)) && classes.some((name) => exactEmptyMarker.test(name));
  };
  const emptyNodes = emptyCandidates.filter(authoritativeEmptyMarker);
  const uniqueListContainers = [...new Set(listContainers)];
  const listRoots = uniqueListContainers.filter((candidate) =>
    !uniqueListContainers.some((other) => other !== candidate && candidate.contains(other))
  );
  const listRoot = listRoots.length === 1 ? listRoots[0] : null;
  const visibleListSurfaceHosts = listRoot === null ? [] :
    Array.from(listRoot.children || []).filter(visible).filter((node) => exactVueScopeHost(node, listRoot));
  const listSurfaceHost = visibleListSurfaceHosts.length === 1 ? visibleListSurfaceHosts[0] : null;
  const listWrapper = listSurfaceHost !== null && visibleListWrappers.length === 1 &&
    visibleListWrappers[0].parentElement === listSurfaceHost ? visibleListWrappers[0] : null;
  const listBody = listWrapper !== null && visibleListBodies.length === 1 &&
    visibleListBodies[0].parentElement === listWrapper ? visibleListBodies[0] : null;
  const visibleBodyChildren = listBody === null ? [] : Array.from(listBody.children || []).filter(visible);
  const feedStructureVerified = feedRowsPresent && listBody !== null &&
    allVisibleFeedRows.every((node) => node.parentElement === listBody && listRoot.contains(node)) &&
    visibleBodyChildren.length === allVisibleFeedRows.length &&
    visibleBodyChildren.every((node) => hasExactClass(node, '${WX.rowClass}'));
  const currentPostListStructureConflict = currentPostListSurfacePresent && (
    listBody === null || (feedRowsPresent && !feedStructureVerified) ||
    allVisibleLegacyCandidates.length > 0
  );
  const allVisibleCandidates = currentPostListSurfacePresent ? allVisibleFeedRows : allVisibleLegacyCandidates;
  const visibleCandidates = currentPostListSurfacePresent
    ? (feedStructureVerified ? allVisibleFeedRows : [])
    : visibleLegacyCandidates;
  const rowsScopedToList = !currentPostListStructureConflict && listRoot !== null &&
    visibleCandidates.every((node) => listRoot.contains(node));
  const ambiguousEmptyVisible = listRoot !== null && emptyCandidates.some((node) =>
    listRoot.contains(node) && !authoritativeEmptyMarker(node)
  );
  const emptyScopedToList = listRoot !== null && emptyNodes.length > 0 &&
    emptyNodes.every((node) => listRoot.contains(node)) && !ambiguousEmptyVisible &&
    (!currentPostListSurfacePresent || (listBody !== null && emptyNodes.every((node) => listBody.contains(node))));
  const unique = [];
  const seen = new Set();
  for (const node of rowsScopedToList ? visibleCandidates : []) {
    const text = normalize(node.innerText || node.textContent || '');
    if (!text || text.length > 4000 || (!feedRowsPresent && seen.has(text))) continue;
    if (!feedRowsPresent) seen.add(text);
    const image = node.querySelector('img');
    const timeCandidates = publishedAtTokens(text);
    unique.push({
      // A row can contain a shared help/documentation link. It is not a work
      // identity and must never bind two different works to the same ID.
      rowKey: node.getAttribute('data-id') || node.id || ('row-' + (unique.length + 1)),
      text: text.slice(0, 1200),
      publishedAtText: timeCandidates.length === 1 ? timeCandidates[0] : '',
      publishedAtCandidateCount: timeCandidates.length,
      thumbnailPresent: !!(image && (image.currentSrc || image.getAttribute('src')))
    });
  }
  const emptyStateVisible = emptyScopedToList && emptyNodes.some((node) =>
    emptyTextPattern.test(normalize(node.innerText || node.textContent || ''))
  );
  const listSurfaceText = normalize(listRoot?.innerText || listRoot?.textContent || '');
  const loadingOrErrorVisible = /加载中|正在加载|网络异常|系统繁忙|加载失败|请求失败|服务异常/.test(listSurfaceText);
  const allPublishNodes = Array.from(document.querySelectorAll('a,button,[role="button"]'));
  const exactToolbarButtons = allPublishNodes.filter((node) => visible(node) &&
    String(node.tagName || '').toUpperCase() === 'BUTTON' &&
    String(node.getAttribute?.('type') || '').toLowerCase() === 'button' &&
    hasExactClass(node, 'weui-desktop-btn') && hasExactClass(node, 'weui-desktop-btn_primary') &&
    normalize(node.innerText || node.textContent || '') === '发表视频');
  const verifiedListToolbarButton = (node) => {
    if (exactToolbarButtons.length !== 1 || exactToolbarButtons[0] !== node ||
        listRoot === null || listSurfaceHost === null || listWrapper === null || listBody === null) return false;
    if (!listRoot.contains(node) || listBody.contains(node)) return false;
    if (node.closest?.('${WX.rowExclusion}')) return false;
    const buttonWrapper = node.parentElement;
    const videoButtonWrap = buttonWrapper?.parentElement;
    const listActionSurface = videoButtonWrap?.parentElement;
    const listActionHost = listActionSurface?.parentElement;
    if (!exactDivWithClass(buttonWrapper, 'weui-desktop-btn_wrp') ||
        !exactDivWithClass(videoButtonWrap, 'video-btn-wrap') ||
        !exactDivWithClass(listActionSurface, 'feed-list-opt')) return false;
    const visibleWrapperChildren = Array.from(buttonWrapper.children || []).filter(visible);
    const visibleHostChildren = Array.from(listSurfaceHost.children || []).filter(visible);
    const sharedHostTopology = listActionHost === listSurfaceHost &&
      visibleHostChildren.length === 2 && visibleHostChildren.includes(listActionSurface) &&
      visibleHostChildren.includes(listWrapper);
    return visibleWrapperChildren.length === 1 && visibleWrapperChildren[0] === node &&
      sharedHostTopology && listRoot.contains(listActionSurface) && !listBody.contains(listActionSurface);
  };
  const publishEntryCandidates = allPublishNodes.flatMap((node) => {
    if (!visible(node) || !/^(?:发表|发表视频|发布视频|发表作品|发布作品)$/.test(normalize(node.innerText || node.textContent || ''))) return [];
    if (node.closest?.('${WX.rowExclusion}')) return [];
    const href = String(node.getAttribute?.('href') || '').trim();
    const exactCreateHref = href === '/platform/post/create' || href === 'https://channels.weixin.qq.com/platform/post/create';
    const marker = String(node.getAttribute?.('data-e2e') || node.getAttribute?.('data-testid') || '').trim();
    const exactActionSlot = /^(?:post|video|content)[-_](?:create|publish)[-_](?:entry|action)$/i.test(marker);
    const exactListToolbar = verifiedListToolbarButton(node);
    if (!exactCreateHref && !exactActionSlot && !exactListToolbar) return [];
    return [{
      node,
      text: normalize(node.innerText || node.textContent || ''),
      scope: exactCreateHref ? 'SAME_ORIGIN_EXACT_CREATE_PATH' :
        (exactActionSlot ? 'PLATFORM_EXACT_CREATE_ACTION_SLOT' : 'PLATFORM_VERIFIED_LIST_TOOLBAR'),
      path: exactCreateHref ? '/platform/post/create' : null
    }];
  });
  const publishEntryCandidateCount = exactToolbarButtons.length > 1
    ? Math.max(exactToolbarButtons.length, publishEntryCandidates.length)
    : publishEntryCandidates.length;
  const publishEntry = publishEntryCandidateCount === 1 && publishEntryCandidates.length === 1
    ? publishEntryCandidates[0]
    : null;
  const publishEntryDisabled = publishEntry === null || publishEntry.node.disabled === true ||
    publishEntry.node.getAttribute?.('aria-disabled') === 'true' ||
    /(?:^|[_\\s-])disabled(?:$|[_\\s-])/i.test(String(publishEntry.node.className || ''));
  const rowDomMounted = unique.length > 0;
  const evidenceConflict = currentPostListStructureConflict ||
    (rowDomMounted && emptyStateVisible) || ambiguousEmptyVisible;
  return {
    accountIdMatched: containsAccountId(bodyText),
    loginBlocked: /(微信扫码登录|请使用微信扫码|登录后使用|重新登录)/.test(bodyText),
    operatorBlocked: /(你还不能发表视频|暂无发表权限|无发布权限|不是该视频号运营者|请联系管理员授权)/.test(bodyText),
    listRootVerified: listRoot !== null,
    rowsScopedToList: rowsScopedToList && !evidenceConflict,
    emptyScopedToList: emptyScopedToList && !evidenceConflict,
    rowDomMounted,
    emptyStateVisible,
    loadingOrErrorVisible,
    listReady: listRoot !== null && !evidenceConflict,
    publishEntryVisible: publishEntry !== null,
    publishEntryCandidateCount,
    publishEntryDisabled,
    publishEntryText: publishEntry?.text ?? null,
    publishEntryScope: publishEntry?.scope ?? null,
    publishEntryPath: publishEntry?.path ?? null,
    raw_visible_row_count: allVisibleCandidates.length,
    rows_truncated: allVisibleCandidates.length > 100 || unique.length > 100,
    rows: unique.slice(0, 100)
  };
})`;

export const WECHAT_MANAGEMENT_TARGET_CONTROLS_EXPRESSION = `(({expectedRowText})=>{
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
  const bodies=Array.from(document.querySelectorAll('${WX.listBody}')).filter(visible);
  if(bodies.length!==1)return {status:'LIST_NOT_UNIQUE',controls:[]};
  const rows=Array.from(bodies[0].children).filter(n=>n.classList.contains('${WX.rowClass}')&&visible(n)&&norm(n.innerText||n.textContent)===expectedRowText);
  if(rows.length!==1)return {status:'ROW_NOT_UNIQUE',controls:[]};
  const row=rows[0],nodes=Array.from(row.querySelectorAll('*'));
  if(nodes.length>400)return {status:'NODE_LIMIT',controls:[]};
  const classes=n=>String(n.className||'').split(/\\s+/).filter(s=>/^[A-Za-z0-9_-]{1,80}$/.test(s)).slice(0,12).join(' ');
  const labels=new Set(['分享','可见权限','修改描述和封面','查看','查看详情']);
  const controls=nodes.filter(n=>labels.has(norm(n.innerText||n.textContent))&&!Array.from(n.children).some(c=>norm(c.innerText||c.textContent)===norm(n.innerText||n.textContent)))
    .slice(0,16).map(n=>({tag:n.tagName,classes:classes(n),parent_classes:classes(n.parentElement),label:norm(n.innerText||n.textContent),visible:visible(n),
      disabled:n.disabled===true||n.getAttribute('aria-disabled')==='true'}));
  return {status:'BOUND_ROW_INSPECTED',row_classes:classes(row),row_attribute_names:Array.from(row.attributes).map(a=>a.name).filter(n=>/^[a-z0-9_-]{1,80}$/.test(n)).slice(0,24),controls};
})`;

export const WECHAT_VISIBILITY_READ_EXPRESSION = `(({expectedRowText,expectedAccountId,openedForRow=false,mode})=>{
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
  // An earlier HOME observation cannot identify the account of this particular list/dialog.
  try {
    const outer=window.top, head=outer.document, accountIds=new Set();
    if(location.origin!=='https://channels.weixin.qq.com'||location.pathname!=='/micro/content/post/list'||
       outer.location.origin!==location.origin||outer.location.pathname!=='/platform/post/list'||
       !/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(expectedAccountId||''))return {status:'DIALOG_NOT_VERIFIED'};
    for(const node of head.querySelectorAll('header,[role="banner"]')){
      if(!visible(node)||node.closest('main,[role="main"],[role="dialog"]'))continue;
      for(const text of norm(node.innerText||node.textContent).matchAll(/视频号\\s*(?:ID|账号|帐号)\\s*[:：]\\s*([A-Za-z0-9][A-Za-z0-9._-]{2,127})(?![A-Za-z0-9._-])/gi))accountIds.add(text[1]);
      for(const field of [node,...node.querySelectorAll('[data-account-id]')])if(visible(field)&&field.hasAttribute('data-account-id'))accountIds.add(field.getAttribute('data-account-id'));
    }
    if(accountIds.size!==1||!accountIds.has(expectedAccountId))return {status:'DIALOG_NOT_VERIFIED'};
  } catch {return {status:'DIALOG_NOT_VERIFIED'};}
  const bodies=Array.from(document.querySelectorAll('${WX.listBody}')).filter(visible);
  if(bodies.length!==1)return {status:'LIST_NOT_UNIQUE'};
  const rows=Array.from(bodies[0].children).filter(n=>n.classList.contains('${WX.rowClass}')&&visible(n)&&norm(n.innerText||n.textContent)===expectedRowText);
  if(rows.length!==1)return {status:'ROW_NOT_UNIQUE'};
  // Wujie can render a micro-app's nodes into a different ownerDocument.
  // Inspect only the proxy document and the exact bound row's real document.
  const docs=[...new Set([document,rows[0].ownerDocument].filter(Boolean))];
  const query=s=>[...new Set(docs.flatMap(d=>Array.from(d.querySelectorAll(s))))];
  const allDialogs=query('${WX.dialog}, [aria-modal="true"]').filter(visible);
  const dialogs=allDialogs.filter(n=>!allDialogs.some(other=>other!==n&&n.contains(other)));
  if(mode==='OPEN') {
    if(dialogs.length)return {status:'DIALOG_ALREADY_OPEN'};
    const existingPermissionPopups=query('${WX.permissionPopups}').filter(visible)
      .filter(n=>/可见权限|谁可以看|可见范围/.test(norm(n.innerText||n.textContent))&&/公开|私密|自己|所有人|部分可见/.test(norm(n.innerText||n.textContent)));
    if(existingPermissionPopups.length)return {status:'DIALOG_ALREADY_OPEN'};
    const controls=Array.from(rows[0].querySelectorAll('${WX.rowVisibilityControl}')).filter(n=>norm(n.innerText||n.textContent)==='可见权限'&&visible(n)&&n.disabled!==true&&n.getAttribute('aria-disabled')!=='true');
    if(controls.length!==1)return {status:'CONTROL_NOT_UNIQUE'};
    controls[0].click();return {status:'OPEN_REQUESTED',ui_inspection_click_attempted:true};
  }
  if(mode!=='READ')return {status:'MODE_INVALID'};
  if(dialogs.some(n=>/扫码|二维码|验证码|登录/.test(norm(n.innerText||n.textContent))))return {status:'DIALOG_NOT_VERIFIED'};
  const popups=query('${WX.permissionPopups}').filter(visible);
  const markers=['可见权限','谁可以看','可见范围','公开','私密','仅自己可见','所有人','部分可见'];
  const panelCensus=popups.map(n=>({classes:String(n.className||'').slice(0,300),markers:markers.filter(m=>norm(n.innerText||n.textContent).includes(m))}))
    .sort((a,b)=>b.markers.length-a.markers.length).slice(0,16);
  const screenshotSafe=docs.every(d=>d.body && !/扫码|二维码|验证码|登录/.test(norm(d.body.innerText||d.body.textContent)))
    && query('${WX.qrMarkers}').filter(visible).length===0;
  const diagnostics={document_count:docs.length,popup_count:popups.length,panel_census_truncated:popups.length>16,screenshot_safe:screenshotSafe};
  const permissionPanels=[...new Set([...dialogs,...popups])].filter(n=>{
    const text=norm(n.innerText||n.textContent);
    return /可见权限|谁可以看|可见范围/.test(text)&&/公开|私密|自己|所有人|部分可见/.test(text)&&!/扫码|二维码|验证码|登录/.test(text);
  });
  const panels=permissionPanels.filter(n=>!permissionPanels.some(other=>other!==n&&n.contains(other)));
  const controls=Array.from(bodies[0].querySelectorAll('${WX.rowVisibilityControl}')).filter(n=>norm(n.innerText||n.textContent)==='可见权限');
  const linked=(control,panel)=>{
    if(control.ownerDocument!==panel.ownerDocument)return false;
    const references=(from,attr,to)=>to.id && /^[A-Za-z0-9_:.\u002d]{1,128}$/.test(to.id) &&
      (from.getAttribute(attr)||'').split(/\\s+/).includes(to.id) && to.ownerDocument.querySelectorAll('[id="'+to.id+'"]').length===1;
    return references(control,'aria-controls',panel)||references(control,'aria-owns',panel)||references(panel,'aria-labelledby',control);
  };
  const belongs=(panel,row)=>row.contains(panel)||controls.some(c=>row.contains(c)&&linked(c,panel));
  const otherRows=Array.from(bodies[0].children).filter(n=>n!==rows[0]&&n.classList.contains('${WX.rowClass}'));
  const candidates=panels.filter(p=>belongs(p,rows[0])&&!otherRows.some(r=>belongs(p,r)));
  // A portal without linkage remains usable only after this inspection opened
  // the target row's control into an empty surface and exactly one panel appeared.
  const legacy=openedForRow && panels.length===1 && !otherRows.some(r=>belongs(panels[0],r)) &&
    !controls.some(c=>rows[0].contains(c)&&(c.hasAttribute('aria-controls')||c.hasAttribute('aria-owns')));
  const dialog=candidates.length===1?candidates[0]:legacy?panels[0]:null;
  if(!dialog)return {status:'DIALOG_NOT_UNIQUE',dialog_count:dialogs.length,permission_panel_count:panels.length,panel_census:panelCensus,...diagnostics};
  const text=norm(dialog.innerText||dialog.textContent);
  const choices=Array.from(dialog.querySelectorAll('input[type="radio"],[role="radio"]')).slice(0,12).map(n=>({
    label:norm(n.closest('label')?.innerText||n.parentElement?.innerText).slice(0,150),
    checked:n.checked===true||n.getAttribute('aria-checked')==='true',
  }));
  return {status:'VISIBILITY_DIALOG_READ',dialog_count:dialogs.length,permission_panel_count:panels.length,panel_census:panelCensus,text:text.slice(0,2000),text_truncated:text.length>2000,choices,...diagnostics};
})`;

export const WECHAT_CREATE_SNAPSHOT_EXPRESSION = `(() => {
  let stage = 'CREATE_BODY';
  try {
  const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const visible = (node) => {
    if (!node || node.isConnected !== true || node.hidden === true ||
        node.getAttribute?.('aria-hidden') === 'true' || !node.getBoundingClientRect) return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const enabled = (node) => node?.disabled !== true && node?.readOnly !== true &&
    node?.hasAttribute?.('disabled') !== true && node?.hasAttribute?.('readonly') !== true &&
    node?.getAttribute?.('aria-disabled') !== 'true';
  // Use a bounded visible-text census. Wujie's not-yet-mounted document
  // proxy is handled below; bypassing innerText does not bypass that guard.
  const textWalker = document.createTreeWalker(document.body, 4);
  const bodyParts = [];
  let textNode; let visitedTextNodes = 0;
  while ((textNode = textWalker.nextNode())) {
    if (++visitedTextNodes > 20000) throw new RangeError('visible text census limit');
    const parent = textNode.parentElement;
    if (!parent || !visible(parent)) continue;
    let excluded = false;
    for (let ancestor = parent; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (ancestor.hidden || ancestor.getAttribute?.('aria-hidden') === 'true' ||
          style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' ||
          ['SCRIPT','STYLE','NOSCRIPT'].includes(ancestor.tagName)) { excluded = true; break; }
    }
    if (!excluded) bodyParts.push(String(textNode.nodeValue || ''));
  }
  const bodyText = normalize(bodyParts.join(' '));
  stage = 'CREATE_TITLE_FIELDS';
  const titleFields = Array.from(document.querySelectorAll([
    'input[placeholder="概括视频主要内容，字数建议6-16个字符"]',
    'input[placeholder="填写短标题有机会获得更多流量"]'
  ].join(',')));
  const editableTitleFields = titleFields.filter((node) => visible(node) && enabled(node) &&
    ['INPUT', 'TEXTAREA'].includes(String(node.tagName || '').toUpperCase()));
  const descriptionFields = Array.from(document.querySelectorAll('${WX.descriptionField}'));
  stage = 'CREATE_DESCRIPTION_FIELDS';
  const editableDescriptionFields = descriptionFields.filter((node) => visible(node) && enabled(node) &&
    (node.isContentEditable === true || node.getAttribute?.('contenteditable') === 'true'));
  const title = editableTitleFields.length === 1 ? editableTitleFields[0] : null;
  const description = editableDescriptionFields.length === 1 ? editableDescriptionFields[0] : null;
  const titleError = title?.closest?.('.post-short-title-wrap')?.querySelector('.error-title');
  const publishCandidates = Array.from(document.querySelectorAll('${WX.publishCandidatesCss}'))
    .filter((node) => visible(node) && normalize(node.innerText || node.textContent) === '发表');
  const publish = publishCandidates.length === 1 ? publishCandidates[0] : null;
  stage = 'CREATE_COVERS';
  const coverDialogOpen = Array.from(document.querySelectorAll('${WX.dialog}'))
    .some((node) => visible(node) && /(编辑封面|上传封面|裁剪封面图)/.test(normalize(node.innerText || node.textContent)));
  const coverEditReady = !!document.querySelector('${WX.coverEditButton}')
    || !!document.querySelector('${WX.coverEditButtonWrap}')
    || bodyText.includes('编辑封面');
  const coverPreviewSources = Array.from(document.querySelectorAll('${WX.coverPreviewSources}')).filter((node) => visible(node) && !node.closest('${WX.dialog}'))
    .map((node) => String(node.currentSrc || node.getAttribute('src') || '').trim()).filter(Boolean).sort();
  // Only the video upload surface may report progress. Creator copy and help
  // text can legitimately contain "0%" or "生成中"; 100% is not 0%.
  const uploadRegions = Array.from(document.querySelectorAll(
    '${WX.uploadRegions}'
  )).filter(node => visible(node) && !node.closest('${WX.dialog}, [role="tooltip"], ${WX.descriptionField}'));
  const uploadBusy = uploadRegions.some(region => {
    const text=normalize(region.innerText || region.textContent);
    const progress=Array.from(region.querySelectorAll('[role="progressbar"],progress')).filter(visible);
    const values=progress.map(node=>node.getAttribute('aria-valuenow') ?? node.getAttribute('value'))
      .filter(value=>value!==null && value!=='').map(Number);
    const percentages=Array.from(text.matchAll(/(?:^|[^0-9.])(100|[0-9]{1,2})(?:\\.[0-9]+)?%/g),match=>Number(match[1]));
    return values.some(value=>Number.isFinite(value)&&value>=0&&value<100) || percentages.some(value=>value<100) ||
      /(?:正在上传|文件上传中|转码中|正在处理文件|生成中)/.test(text);
  });
  const hasVideo = !bodyText.includes('请上传视频')
    && (coverEditReady || bodyText.includes('封面预览'));
  const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
  stage = 'CREATE_FILE_INPUTS';
  const videoFileInputs = fileInputs.filter((input) => {
    const accept = String(input.getAttribute?.('accept') || '').toLowerCase();
    return accept.includes('video') || /(?:^|[,\\s])\\.(?:mp4|mov|m4v|avi|webm)(?:$|[,\\s])/.test(accept);
  });
  const aigcNodes = Array.from(document.querySelectorAll('${WX.aigcControls}'))
    .filter((node) => /(内容由AI生成|AI生成内容|含AI生成内容)/.test(normalize(node.innerText || node.textContent)));
  stage = 'CREATE_DISCLOSURE';
  // Round 2 (live 13 Oct 2026): 视频标注 select shows the chosen label.
  const markTagDisplays = Array.from(document.querySelectorAll('${WX.markTagDisplay}'));
  const aigcMarkTagValue = markTagDisplays.length === 1 && !markTagDisplays[0].querySelector('${WX.markTagPlaceholder}')
    ? normalize(markTagDisplays[0].innerText || markTagDisplays[0].textContent) : null;
  const aigcDisclosureApplied = aigcMarkTagValue === '含AI生成内容' || aigcNodes.some((node) => {
    const input = node.matches('input') ? node : node.querySelector('input');
    return input?.checked === true || node.getAttribute('aria-checked') === 'true' || /(?:checked|selected|active)/i.test(String(node.className || ''));
  });
  stage = 'CREATE_RESULT';
  return {
    shortTitle: String(title?.value || ''),
    shortTitleCharacterError: visible(titleError) && normalize(titleError.innerText).startsWith('标题包含特殊字符'),
    description: normalize(description?.innerText || description?.textContent || ''),
    hasTitleField: editableTitleFields.length === 1,
    hasDescriptionField: editableDescriptionFields.length === 1,
    titleFieldCount: titleFields.length,
    editableTitleFieldCount: editableTitleFields.length,
    descriptionFieldCount: descriptionFields.length,
    editableDescriptionFieldCount: editableDescriptionFields.length,
    hasVideo,
    uploadBusy,
    uploadReady: hasVideo && !uploadBusy,
    coverEditReady,
    coverDialogOpen,
    coverApplied: coverEditReady && !coverDialogOpen && hasVideo,
    coverPreviewSources,
    fileInputCount: fileInputs.length,
    videoFileInputCount: videoFileInputs.length,
    emptyVideoFileInputCount: videoFileInputs.filter((input) => Number(input.files?.length || 0) === 0).length,
    draftResumeVisible: /(继续编辑|上次未发表|已保存草稿|恢复草稿)/.test(bodyText),
    loginBlocked: /(微信扫码登录|请使用微信扫码|登录后使用|重新登录)/.test(bodyText),
    operatorBlocked: /(你还不能发表见频|你还不能发表视频|暂无发表权限|无发布权限|不是该视频号运营者|请联系管理员授权)/.test(bodyText),
    publishButton: publish ? {
      exists: true,
      disabled: !!publish.disabled || /disabled/.test(String(publish.className || '')) || publish.getAttribute('aria-disabled') === 'true',
      candidateCount: publishCandidates.length
    } : { exists: false, disabled: true, candidateCount: publishCandidates.length },
    directPublishVisible: Array.from(document.querySelectorAll('button, [role="button"]'))
      .some((node) => visible(node) && normalize(node.innerText || node.textContent) === '直接发表'),
    originalityDecisionVisible: /(原创权益|原创声明须知|我已阅读并同意)/.test(bodyText),
    aigcDisclosureControlVisible: aigcNodes.length > 0,
    aigcDisclosureApplied,
    aigcMarkTagPresent: markTagDisplays.length === 1,
    aigcMarkTagValue
  };
  } catch (error) {
    // Wujie's document proxy throws this exact framework guard until its
    // shadowRoot is mounted. It is a loading observation, never readiness.
    if (String(error?.message || '') === '此报错可以忽略，iframe主动中断主应用代码在子应用运行') {
      return { microappNotMounted: true };
    }
    const names = ['TypeError','ReferenceError','SyntaxError','SecurityError','RangeError','InvalidStateError','NotSupportedError','InvalidAccessError','NotFoundError','InvalidCharacterError','HierarchyRequestError','WrongDocumentError','DataCloneError','EvalError'];
    const name = names.includes(error?.name) ? error.name : 'Error';
    const vocabulary = new Set('document body innerText createTreeWalker String normalize querySelectorAll getComputedStyle undefined null function is not defined Cannot read properties property get set getter access denied Permission permission Illegal invocation Invalid State The provided root must be Node execution context destroyed detached closed blocked a constructor Maximum call stack size exceeded too many parameters Unexpected token value source TrustedHTML trusted script object toString called incompatible receiver Protocol Argument expression Error Security Failed execute eval custom frame iterator isConnected Proxy proxy sandbox unsafe operation Unsupported unserializable integer number Symbol Symbol_toPrimitive convert primitive conversion string'.split(' '));
    const words = String(error?.message || (typeof error === 'string' ? error : '')).match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || [];
    const hints = ['Illegal invocation', 'is not a function', 'Cannot read properties of null', 'Cannot read properties of undefined', 'Maximum call stack size exceeded', 'visible text census limit']
      .filter(hint => String(error?.message || '').includes(hint));
    const rawMessage = String(error?.message || (typeof error === 'string' ? error : ''));
    const excerpt = /cookie|token|password|secret|authorization|api.?key/i.test(rawMessage) ? '[REDACTED_SENSITIVE_ERROR]' : rawMessage
      .replace(/https?:[^\\s]+/g, '[URL]').replace(/\\/(?:Users|private|var|tmp)\\/[^\\s]+/g, '[PATH]')
      .replace(/[A-Za-z0-9_+-]{20,}/g, '[OPAQUE]').replace(/[\\r\\n\\t]/g,' ').slice(0,160);
    return { __snapshot_error: { stage, name, hints, excerpt, words: words.filter(word => vocabulary.has(word)).slice(0,24) } };
  }
})`;

// Read only a unique visible preview. Never fetch remote/transcoded media, expose a
// URL, or promote preview readiness into source-byte proof.
export const WECHAT_VIDEO_PREVIEW_EXPRESSION = `(async ({ expectedSize, expectedSha256, visibleOnly=false }) => {
  const visible = node => { const r=node.getBoundingClientRect(); const s=getComputedStyle(node);
    return node.isConnected && r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden'; };
  const videos = Array.from(document.querySelectorAll('video')).filter(visible);
  const result = { count:videos.length, sourceKind:'NONE', sha256Matched:false, reason:'NO_UNIQUE_VISIBLE_PREVIEW' };
  if (videos.length!==1) return result;
  const video=videos[0], source=String(video.currentSrc || video.src || '');
  result.durationMs=Number.isFinite(video.duration)?Math.round(video.duration*1000):null;
  result.width=Number.isSafeInteger(video.videoWidth)?video.videoWidth:null;
  result.height=Number.isSafeInteger(video.videoHeight)?video.videoHeight:null;
  let url; try { url=new URL(source); } catch { result.reason='PREVIEW_SOURCE_UNAVAILABLE'; return result; }
  result.sourceKind=url.protocol==='blob:'?'BLOB':(['http:','https:'].includes(url.protocol)?'REMOTE':'OTHER');
  if (visibleOnly) {
    result.readyState=Number(video.readyState);
    result.mediaError=Boolean(video.error);
    result.verification_policy='BOUND_VISIBLE_PREVIEW';
    result.current_preview_bytes_verified=false;
    result.reason=!video.error && result.readyState>=2 && result.durationMs>0 && result.width>0 && result.height>0 &&
      (result.sourceKind==='BLOB'||result.sourceKind==='REMOTE') ? 'VISIBLE_PREVIEW_READY' : 'VISIBLE_PREVIEW_NOT_READY';
    return result;
  }
  if (url.protocol!=='blob:' || url.origin!==location.origin) { result.reason='NOT_SAME_ORIGIN_BLOB'; return result; }
  if (!Number.isSafeInteger(expectedSize) || expectedSize<1 || expectedSize>268435456 || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
    result.reason='SOURCE_BOUND_INVALID'; return result;
  }
  const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),10000);
  try {
    const response=await fetch(source,{signal:controller.signal,credentials:'omit',redirect:'error'});
    if (!response.ok) { result.reason='BLOB_READ_FAILED'; return result; }
    const reader=response.body?.getReader();
    if (!reader) { result.reason='BLOB_STREAM_UNAVAILABLE'; return result; }
    const chunks=[]; let size=0;
    for (;;) {
      const part=await reader.read(); if(part.done) break;
      size+=part.value.byteLength;
      if(size>expectedSize) { await reader.cancel(); result.reason='BLOB_SIZE_MISMATCH'; return result; }
      chunks.push(part.value);
    }
    if(size!==expectedSize) { result.reason='BLOB_SIZE_MISMATCH'; return result; }
    const bytes=new Uint8Array(size); let offset=0;
    for(const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    const sha=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
    const after=Array.from(document.querySelectorAll('video')).filter(visible);
    if(after.length!==1 || after[0]!==video || String(video.currentSrc||video.src||'')!==source) {
      result.reason='PREVIEW_DRIFT'; return result;
    }
    result.sha256Matched=sha===expectedSha256;
    result.reason=result.sha256Matched?'SOURCE_BYTES_MATCHED':'BLOB_SHA_MISMATCH';
    return result;
  } catch { result.reason='BLOB_READ_FAILED'; return result; }
  finally { clearTimeout(timer); }
})`;

export const WECHAT_FILE_BINDING_EXPRESSION = `(async ({ mediaKind }) => {
  if (mediaKind !== 'video' && mediaKind !== 'image') return { unsupported: true };
  const inputs = Array.from(document.querySelectorAll('input[type="file"]')).filter((input) =>
    new RegExp(mediaKind, 'i').test(String(input.getAttribute('accept') || '')) ||
    Array.from(input.files || []).some((file) => new RegExp('^' + mediaKind + '/', 'i').test(String(file.type || '')))
  );
  const selectedInputs = inputs.filter((input) => Number(input.files?.length || 0) > 0);
  const selectedFiles = selectedInputs.flatMap((input) => Array.from(input.files || []));
  const selected = selectedFiles.length === 1 ? selectedFiles[0] : null;
  let observedSha256 = null;
  if (selected) {
    const digest = await crypto.subtle.digest('SHA-256', await selected.arrayBuffer());
    observedSha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
  }
  return {
    selectedInputCount: selectedInputs.length,
    selectedFileCount: selectedFiles.length,
    observedName: selected ? String(selected.name || '') : null,
    observedSize: selected && Number.isFinite(Number(selected.size)) ? Number(selected.size) : null,
    observedSha256
  };
})`;

// Default video-frame thumbnails are not uploaded images. Read the actual
// empty image input and uploaded-cover surface; never infer emptiness from the
// generic thumbnail count, which also contains the platform's default previews.
export const WECHAT_EMPTY_COVER_UPLOAD_EXPRESSION = `(() => {
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const dialogs=Array.from(document.querySelectorAll('${WX.dialog}')).filter(n=>visible(n)&&/(编辑封面|上传封面|裁剪封面图)/.test(n.innerText||n.textContent||''));
  if(dialogs.length!==1)return {verified:false,dialog_count:dialogs.length};
  const inputs=Array.from(dialogs[0].querySelectorAll('input[type="file"]')).filter(n=>n.isConnected&&!n.disabled&&/image|\\.png|\\.jpe?g|\\.webp/i.test(n.accept||'')&&!/video/i.test(n.accept||''));
  const selected=inputs.reduce((n,i)=>n+(i.files?i.files.length:1000),0);
  const uploaded=Array.from(dialogs[0].querySelectorAll('${WX.finishImage}')).filter(visible).length;
  return {verified:inputs.length===1&&selected===0&&uploaded===0,dialog_count:1,image_input_count:inputs.length,selected_file_count:selected,uploaded_image_count:uploaded};
})`;

export const WECHAT_MARK_COVER_FILE_INPUT_EXPRESSION = `(({ marker }) => {
  const visible = (node) => {
    if (!node || node.isConnected !== true || !node.getBoundingClientRect) return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const dialogs = Array.from(document.querySelectorAll('${WX.dialog}'))
    .filter((node) => visible(node) && /(编辑封面|上传封面|裁剪封面图)/.test(String(node.innerText || node.textContent || '')));
  for (const prior of document.querySelectorAll('[data-baishang-wechat-cover-input]')) {
    prior.removeAttribute('data-baishang-wechat-cover-input');
  }
  if (dialogs.length !== 1) {
    return { marked: false, dialogCount: dialogs.length, imageInputCount: 0, totalDialogFileInputCount: 0 };
  }
  const dialog = dialogs[0];
  const allDialogInputs = Array.from(dialog.querySelectorAll('input[type="file"]'))
    .filter((input) => input.isConnected === true && input.disabled !== true);
  const imageInputs = allDialogInputs.filter((input) => {
    const accept = String(input.getAttribute?.('accept') || '').toLowerCase();
    return /image|\.png|\.jpe?g|\.webp/.test(accept) && !/video|\.mp4|\.mov|\.m4v/.test(accept);
  });
  if (imageInputs.length !== 1) {
    return {
      marked: false,
      dialogCount: 1,
      imageInputCount: imageInputs.length,
      totalDialogFileInputCount: allDialogInputs.length
    };
  }
  imageInputs[0].setAttribute('data-baishang-wechat-cover-input', marker);
  return { marked: true, dialogCount: 1, imageInputCount: 1, totalDialogFileInputCount: allDialogInputs.length };
})`;

export const WECHAT_VERIFY_MARKED_COVER_FILE_INPUT_EXPRESSION = `(({ marker }) => {
  const visible = (node) => {
    if (!node || node.isConnected !== true || !node.getBoundingClientRect) return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const dialogs = Array.from(document.querySelectorAll('${WX.dialog}'))
    .filter((node) => visible(node) && /(编辑封面|上传封面|裁剪封面图)/.test(String(node.innerText || node.textContent || '')));
  const marked = Array.from(document.querySelectorAll('[data-baishang-wechat-cover-input]'))
    .filter((node) => node.getAttribute('data-baishang-wechat-cover-input') === marker);
  if (dialogs.length !== 1 || marked.length !== 1 || !dialogs[0].contains(marked[0])) {
    return { verified: false, dialogCount: dialogs.length, markedCount: marked.length, imageInputCount: 0 };
  }
  const imageInputs = Array.from(dialogs[0].querySelectorAll('input[type="file"]')).filter((input) => {
    const accept = String(input.getAttribute?.('accept') || '').toLowerCase();
    return input.isConnected === true && input.disabled !== true &&
      /image|\.png|\.jpe?g|\.webp/.test(accept) && !/video|\.mp4|\.mov|\.m4v/.test(accept);
  });
  return {
    verified: imageInputs.length === 1 && imageInputs[0] === marked[0],
    dialogCount: 1,
    markedCount: 1,
    imageInputCount: imageInputs.length
  };
})`;

export const WECHAT_COVER_PREVIEW_DETAILS_EXPRESSION = `(async ({expectedSize,expectedSha256,expectedDataUrl=null,cachedCover=null,sourceCrop=null,mode='READ'})=>{
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected && s.display!=='none' && s.visibility!=='hidden' && r.width>0 && r.height>0;};
  const applied=['APPLIED_PROOF','READ_APPLIED_ARTIFACTS'].includes(mode);
  const coverDialogs=()=>Array.from(document.querySelectorAll('${WX.dialog}')).filter(n=>visible(n)&&/(编辑封面|上传封面|裁剪封面图)/.test(n.innerText||n.textContent||''));
  if(applied && coverDialogs().length!==0) return [];
  const surfaces=()=>applied?Array.from(document.querySelectorAll('${WX.verticalCoverWrap}')).filter(visible):coverDialogs();
  const dialogs=surfaces();
  if(dialogs.length!==1) return [];
  const images=Array.from(dialogs[0].querySelectorAll('img')).filter(visible);
  if(images.length>16 || (applied && images.length!==1)) return [];
  const rgba=(image,width=image.naturalWidth,height=image.naturalHeight,quality='low')=>{
    if(!image.complete || image.naturalWidth<1 || image.naturalHeight<1 || image.naturalWidth*image.naturalHeight>16777216) return null;
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d',{willReadFrequently:true});context.imageSmoothingEnabled=quality!=='nearest';
    if(quality!=='nearest') context.imageSmoothingQuality=quality;
    context.drawImage(image,0,0,width,height);
    return context.getImageData(0,0,canvas.width,canvas.height).data;
  };
  const pixels=async (image,width=image.naturalWidth,height=image.naturalHeight,quality='low')=>{
    const data=rgba(image,width,height,quality);if(!data) return null;
    const digest=await crypto.subtle.digest('SHA-256',data);
    return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  };
  let reference=null,referenceDigest=null;
  if(typeof expectedDataUrl==='string' && expectedDataUrl.startsWith('data:image/png;base64,') && expectedDataUrl.length<=12000000) {
    try {reference=new Image();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('decode timeout')),2000);
      reference.onload=()=>{clearTimeout(timer);resolve();};reference.onerror=()=>{clearTimeout(timer);reject(new Error('decode failed'));};reference.src=expectedDataUrl;});
      referenceDigest=await pixels(reference);
    }catch{reference=null;}
  }
  let cachedImage=null;
  if(applied && typeof cachedCover?.source==='string' && typeof cachedCover?.dataUrl==='string' && cachedCover.dataUrl.length<=12000000 && /^data:image\\/(png|jpeg|webp);base64,/.test(cachedCover.dataUrl)) {
    try {cachedImage=new Image();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('decode timeout')),2000);
      cachedImage.onload=()=>{clearTimeout(timer);resolve();};cachedImage.onerror=()=>{clearTimeout(timer);reject(new Error('decode failed'));};cachedImage.src=cachedCover.dataUrl;});
    }catch{cachedImage=null;}
  }
  let jpegReplay=null;
  if(applied && typeof sourceCrop?.sha256==='string' && /^[a-f0-9]{64}$/.test(sourceCrop.sha256) &&
    typeof sourceCrop?.dataUrl==='string' && sourceCrop.dataUrl.startsWith('data:image/png;base64,') && sourceCrop.dataUrl.length<=12000000) {
    try {
      const load=async data=>{const image=new Image();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('decode timeout')),2000);
        image.onload=()=>{clearTimeout(timer);resolve();};image.onerror=()=>{clearTimeout(timer);reject(new Error('decode failed'));};image.src=data;});return image;};
      const crop=await load(sourceCrop.dataUrl);
      if(crop.naturalWidth*crop.naturalHeight<=16777216) {
        const canvas=document.createElement('canvas');canvas.width=crop.naturalWidth;canvas.height=crop.naturalHeight;canvas.getContext('2d').drawImage(crop,0,0);
        jpegReplay=await load(canvas.toDataURL('image/jpeg',0.7));
      }
    }catch{jpegReplay=null;}
  }
  const result=[],uploaded=[],crops=[];
  for(const img of images) {
    const source=String(img.currentSrc||img.src||''),r=img.getBoundingClientRect();
    const decoded=applied&&cachedImage&&cachedCover.source===source&&cachedImage.naturalWidth===img.naturalWidth&&cachedImage.naturalHeight===img.naturalHeight?cachedImage:img;
    const item={width:Math.round(r.width),height:Math.round(r.height),natural_width:img.naturalWidth,natural_height:img.naturalHeight,
      source_kind:'OTHER',source_sha256_matched:false,byte_read_status:'NOT_READ',pixel_comparison:'NOT_READ',scaled_pixel_comparison:'NOT_READ',
      element_classes:String(img.className||'').replace(/[^A-Za-z0-9_ -]/g,'').slice(0,160),
      parent_classes:String(img.parentElement?.className||'').replace(/[^A-Za-z0-9_ -]/g,'').slice(0,160)};
    item.cached_resource_bound=decoded!==img;
    let url;try{url=new URL(source);}catch{result.push(item);continue;}
    item.source_kind=url.protocol==='blob:'?'BLOB':url.protocol==='data:'?'DATA':['https:','http:'].includes(url.protocol)?'REMOTE':'OTHER';
    if(mode==='READ_ARTIFACTS' && /^data:image\\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(source) && source.length<=12000000 &&
       (img.matches?.('${WX.finishImage}') || img.matches?.('${WX.verticalCropPreview}'))) {
      item.diagnostic_kind=img.matches('${WX.finishImage}')?'uploaded-cover':'vertical-crop';
      item.diagnostic_source=source;
    }
    if(referenceDigest && (applied || url.protocol==='data:' || (url.protocol==='blob:'&&url.origin===location.origin))) {
      if(img.naturalWidth!==reference.naturalWidth || img.naturalHeight!==reference.naturalHeight) item.pixel_comparison='SIZE_MISMATCH';
      else try {const digest=await pixels(decoded);item.pixel_comparison=digest&&digest===referenceDigest&&img.isConnected&&String(img.currentSrc||img.src||'')===source?'EXACT':'MISMATCH';}
      catch{item.pixel_comparison='READ_FAILED';}
      if(applied && item.pixel_comparison==='EXACT') crops.push({img,source});
      if(item.pixel_comparison==='EXACT' && img.matches?.('${WX.finishImage}')) uploaded.push({img,source});
      if((applied || img.matches?.('${WX.verticalCropPreview}')) && img.naturalWidth*reference.naturalHeight===img.naturalHeight*reference.naturalWidth) {
        try {const actual=await pixels(decoded);item.scaled_pixel_algorithm=null;
          if(actual) for(const quality of ['low','medium','high','nearest']) {
            if(await pixels(reference,img.naturalWidth,img.naturalHeight,quality)===actual) {item.scaled_pixel_algorithm=quality;break;}
          }
          item.scaled_pixel_comparison=item.scaled_pixel_algorithm?'EXACT':'MISMATCH';
          if(item.scaled_pixel_comparison==='MISMATCH') {
            const a=rgba(reference),b=rgba(decoded),sw=reference.naturalWidth,sh=reference.naturalHeight,dw=img.naturalWidth,dh=img.naturalHeight;
            if(a?.length===sw*sh*4 && b?.length===dw*dh*4 && sw*sh<=16777216 && dw*dh<=16777216) {
              let bad=0,opaque=true;const xd=2*dw,yd=2*dh,den=xd*yd;
              for(let i=3;i<a.length;i+=4) if(a[i]!==255) {opaque=false;break;}
              if(opaque) for(let y=0;y<dh;y++) {
                const yn=(2*y+1)*sh-dh,yi=Math.floor(yn/yd),wy=yn-yi*yd;
                const y0=Math.max(0,Math.min(sh-1,yi)),y1=Math.max(0,Math.min(sh-1,yi+1));
                for(let x=0;x<dw;x++) {
                  const xn=(2*x+1)*sw-dw,xi=Math.floor(xn/xd),wx=xn-xi*xd;
                  const x0=Math.max(0,Math.min(sw-1,xi)),x1=Math.max(0,Math.min(sw-1,xi+1));
                  for(let c=0;c<4;c++) {
                    const n=(a[(y0*sw+x0)*4+c]*(xd-wx)+a[(y0*sw+x1)*4+c]*wx)*(yd-wy)+
                      (a[(y1*sw+x0)*4+c]*(xd-wx)+a[(y1*sw+x1)*4+c]*wx)*wy;
                    const value=b[(y*dw+x)*4+c];
                    if(value<Math.floor(n/den) || value>Math.ceil(n/den)) bad++;
                  }
                }
              }
              item.quantization_outliers=opaque?bad:null;item.quantization_samples=opaque?b.length:null;
              if(opaque && bad===0) {item.scaled_pixel_comparison='BILINEAR_QUANTIZATION_BOUNDED';item.scaled_pixel_algorithm='rational-bilinear-u8';}
            }
          }
          if(item.scaled_pixel_comparison==='MISMATCH' && jpegReplay && jpegReplay.naturalWidth===img.naturalWidth && jpegReplay.naturalHeight===img.naturalHeight &&
             await pixels(jpegReplay)===actual) {
            item.scaled_pixel_comparison='EXACT_JPEG_70_REPLAY';item.scaled_pixel_algorithm='canvas-jpeg-70';item.source_crop_sha256=sourceCrop.sha256;
          }
          if(['EXACT','BILINEAR_QUANTIZATION_BOUNDED','EXACT_JPEG_70_REPLAY'].includes(item.scaled_pixel_comparison) && !crops.some(entry=>entry.img===img)) crops.push({img,source});
        }catch{item.scaled_pixel_comparison='READ_FAILED';}
      }
    }
    if(mode==='READ_APPLIED_ARTIFACTS' && img.complete && img.naturalWidth*img.naturalHeight<=16777216) {
      try {const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
        canvas.getContext('2d').drawImage(decoded,0,0);const data=canvas.toDataURL('image/png');
        if(data.length<=12000000) {item.diagnostic_kind='applied-cover';item.diagnostic_source=data;}
      }catch{}
    }
    if(/^data:image\\/(?:png|jpeg|webp);base64,/.test(source)&&Number.isSafeInteger(expectedSize)&&expectedSize>0&&expectedSize<=8388608) {
      const base64=source.slice(source.indexOf(',')+1);
      const size=base64.length*3/4-(base64.endsWith('==')?2:base64.endsWith('=')?1:0);
      if(size!==expectedSize) item.byte_read_status='SIZE_MISMATCH';
      else try {
        const binary=atob(base64),bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
        const digest=await crypto.subtle.digest('SHA-256',bytes),sha=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
        item.source_sha256_matched=sha===expectedSha256&&img.isConnected&&String(img.currentSrc||img.src||'')===source&&dialogs[0].contains(img);
        item.byte_read_status=item.source_sha256_matched?'MATCHED':'MISMATCHED';
      }catch{item.byte_read_status='READ_FAILED';}
    }
    if(url.protocol==='blob:'&&url.origin===location.origin&&Number.isSafeInteger(expectedSize)&&expectedSize>0&&expectedSize<=8388608) {
      const control=new AbortController(),timer=setTimeout(()=>control.abort(),2000);
      try{
        const response=await fetch(source,{signal:control.signal,credentials:'omit',redirect:'error'});
        if(response.ok&&response.body) {
          const reader=response.body.getReader(),chunks=[];let size=0;
          for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>expectedSize){await reader.cancel();break;}chunks.push(part.value);}
          if(size===expectedSize){const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
            const digest=await crypto.subtle.digest('SHA-256',bytes),sha=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
            item.source_sha256_matched=sha===expectedSha256&&img.isConnected&&String(img.currentSrc||img.src||'')===source&&dialogs[0].contains(img);
            item.byte_read_status=item.source_sha256_matched?'MATCHED':'MISMATCHED';}
        }
      }catch{}finally{clearTimeout(timer);}
    }
    result.push(item);
  }
  if(mode==='CROP_PROOF' || mode==='CURRENT_CROP_PROOF' || mode==='SELECT_VERIFIED_UPLOAD' || mode==='APPLIED_PROOF') {
    const fresh=surfaces();
    const stable=entry=>entry.img.isConnected&&String(entry.img.currentSrc||entry.img.src||'')===entry.source&&dialogs[0].contains(entry.img);
    if(mode==='SELECT_VERIFIED_UPLOAD') {
      if(fresh.length!==1||fresh[0]!==dialogs[0]||uploaded.length!==1||!stable(uploaded[0])) return {clicked:false};
      // The immutable DATA/blob source and exact RGBA proof identify this
      // uploaded thumbnail; no awaits occur between the final guard and click.
      uploaded[0].img.click();return {clicked:true,selected_pixel_exact:true};
    }
    const verified=fresh.length===1&&fresh[0]===dialogs[0]&&crops.length===1&&stable(crops[0])&&
      (applied?coverDialogs().length===0:mode==='CURRENT_CROP_PROOF'||uploaded.length===1&&stable(uploaded[0]));
    return {verified,previewSrc:verified?crops[0].source:null,...(applied?{details:result}:{})};
  }
  return result;
})`;

export const WECHAT_SELECT_UPLOADED_COVER_EXPRESSION = `(({ select = true, knownSources = [] } = {}) => {
  const visible = (node) => {
    if (!node || !node.getBoundingClientRect) return false;
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const dialogs = Array.from(document.querySelectorAll('${WX.dialog}'))
    .filter((node) => visible(node) && /(编辑封面|上传封面|裁剪封面图)/.test(String(node.innerText || node.textContent || '')));
  if (dialogs.length !== 1) {
    return {
      clicked: false,
      reason: dialogs.length === 0 ? 'dialog-missing' : 'dialog-ambiguous',
      dialogCount: dialogs.length,
      candidateCount: 0,
      newCandidateCount: 0,
      sources: []
    };
  }
  const dialog = dialogs[0];
  const candidates = Array.from(dialog.querySelectorAll('img')).filter((image) => {
    if (!visible(image)) return false;
    // Round 2 (recorded 13 Oct 2026): the dialog also shows 个人主页卡片预览 and
    // 分享卡片预览, which mirror the current cover and change with it. They are
    // not selectable items; the uploaded tile is in .single-cover-uploader-wrap.
    // (An ancestor of the whole dialog body also has "preview" in its class
    // live, so match the preview images by their own class.)
    if (/(?:^|\\s)preview-image(?:\\s|$)/.test(String(image.className || '')) || image.closest('${WX.previewCards}')) return false;
    // Video key frames (从视频中选择封面) are not uploaded covers. The uploaded
    // tile measured 47.x x 63 CSS px live (48 x 63 recorded), so the floor is 32.
    if (/key-frame/.test(String(image.className || ''))) return false;
    const rect = image.getBoundingClientRect();
    return rect.width >= 32 && rect.height >= 32 && rect.width <= 300 && rect.height <= 400;
  });
  const sources = [...new Set(candidates.map((image) => String(image.currentSrc || image.src || '').trim()).filter(Boolean))];
  if (!select) return { clicked: false, dialogCount: 1, candidateCount: candidates.length, sources };
  const prior = new Set(Array.isArray(knownSources) ? knownSources.map((value) => String(value || '').trim()).filter(Boolean) : []);
  const newCandidates = candidates.filter((image) => {
    const source = String(image.currentSrc || image.src || '').trim();
    return source && !prior.has(source);
  });
  if (newCandidates.length !== 1) {
    // Shapes only (no sources): what the dialog shows, for the receipt.
    const census = Array.from(dialog.querySelectorAll('img, canvas, [style*="background-image"]')).slice(0, 40).map((node) => {
      const rect = node.getBoundingClientRect();
      return { tag: node.tagName, cls: String(node.className || '').split(/\\s+/).filter((v) => /^[A-Za-z][\\w-]{0,40}$/.test(v)).slice(0, 4).join(' '),
        w: Math.round(rect.width * 10) / 10, h: Math.round(rect.height * 10) / 10, visible: visible(node),
        parent: String(node.parentElement?.className || '').split(/\\s+/).filter((v) => /^[A-Za-z][\\w-]{0,40}$/.test(v)).slice(0, 3).join(' '),
        src_kind: String(node.currentSrc || node.src || '').slice(0, 5) };
    });
    return {
      census,
      clicked: false,
      reason: newCandidates.length === 0 ? 'uploaded-thumbnail-missing' : 'uploaded-thumbnail-ambiguous',
      dialogCount: 1,
      candidateCount: candidates.length,
      newCandidateCount: newCandidates.length,
      sources
    };
  }
  const target = newCandidates[0];
  const clickable = target.closest('${WX.selectableTile}') || target;
  clickable.click();
  return {
    clicked: true,
    dialogCount: 1,
    candidateCount: candidates.length,
    newCandidateCount: 1,
    sources,
    selectedSrc: String(target.currentSrc || target.src || '')
  };
})`;

function normalizeText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function digestText(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function coverPreviewProof(snapshot) {
  const sources = Array.isArray(snapshot?.coverPreviewSources)
    ? snapshot.coverPreviewSources.map((value) => normalizeText(value)).filter(Boolean)
    : [];
  const distinctSources = [...new Set(sources)].sort();
  return {
    candidateCount: sources.length,
    distinctSourceCount: distinctSources.length,
    digest: sources.length === 1 ? digestText(JSON.stringify(distinctSources)) : null
  };
}

function coverPreviewSourcesDigest(snapshot) {
  return coverPreviewProof(snapshot).digest;
}

async function waitForStableCoverPreviewDigest(session, page, frame, timing, {
  label,
  initialSnapshot = null,
  acceptSnapshot,
  forbiddenDigest = null,
  code,
  readCode,
  message
}) {
  const deadline = timing.now() + timing.coverTimeoutMs;
  const minimumStableSamples = 3;
  const minimumStableSpanMs = Math.min(
    2_000,
    Math.max(0, timing.coverTimeoutMs),
    Math.max(0, timing.pollMs * (minimumStableSamples - 1))
  );
  let snapshot = initialSnapshot;
  let lastProof = coverPreviewProof(snapshot);
  let stableDigest = null;
  let stableSamples = 0;
  let stableStartedAt = null;
  let useInitialSnapshot = snapshot !== null;
  do {
    if (!useInitialSnapshot) {
      try {
        snapshot = await evaluateFrame(
          session,
          page,
          frame,
          label,
          WECHAT_CREATE_SNAPSHOT_EXPRESSION
        );
      } catch {
        fail(readCode, `${message}：封面预览读取失败`, "UNCERTAIN");
      }
    }
    useInitialSnapshot = false;
    // A sample that returns after the bounded window cannot mint stability.
    if (timing.now() > deadline) break;
    lastProof = coverPreviewProof(snapshot);
    const digest = acceptSnapshot(snapshot) && lastProof.digest !== forbiddenDigest
      ? lastProof.digest
      : null;
    if (digest !== null) {
      if (digest === stableDigest) {
        stableSamples += 1;
      } else {
        stableDigest = digest;
        stableSamples = 1;
        stableStartedAt = timing.now();
      }
      if (stableSamples >= minimumStableSamples && timing.now() - stableStartedAt >= minimumStableSpanMs) {
        return {
          snapshot,
          digest,
          sampleCount: stableSamples,
          stableSpanMs: timing.now() - stableStartedAt
        };
      }
    } else {
      stableDigest = null;
      stableSamples = 0;
      stableStartedAt = null;
    }
    if (timing.now() >= deadline) break;
    await timing.sleep(Math.min(timing.pollMs, Math.max(0, deadline - timing.now())));
  } while (timing.now() <= deadline);
  fail(
    code,
    `${message}(candidates=${lastProof.candidateCount}, distinct=${lastProof.distinctSourceCount}, stable_samples=${stableSamples})`,
    "UNCERTAIN"
  );
}

async function markWechatCoverFileInput(session, page, frame) {
  const marker = randomUUID();
  const proof = await evaluateFrame(
    session,
    page,
    frame,
    "wechat.cover.resolve-file-input",
    WECHAT_MARK_COVER_FILE_INPUT_EXPRESSION,
    { marker }
  );
  const verified = proof?.marked === true && proof?.dialogCount === 1 &&
    proof?.imageInputCount === 1 && Number.isInteger(proof?.totalDialogFileInputCount) &&
    proof.totalDialogFileInputCount >= 1;
  if (!verified) {
    fail(
      "WECHAT_COVER_BINDING_UNVERIFIED",
      `视频号真实封面对话框内图片输入框不唯一(dialogs=${Number(proof?.dialogCount ?? -1)}, images=${Number(proof?.imageInputCount ?? -1)})`,
      "UNCERTAIN"
    );
  }
  return {
    marker,
    selector: `[data-baishang-wechat-cover-input="${marker}"]`
  };
}

async function assertWechatCoverFileMutationScope(session, page, frame, marker, phase) {
  const proof = await evaluateFrame(
    session,
    page,
    frame,
    `wechat.cover.file-input-${phase}`,
    WECHAT_VERIFY_MARKED_COVER_FILE_INPUT_EXPRESSION,
    { marker }
  );
  if (proof?.verified !== true || proof?.dialogCount !== 1 || proof?.markedCount !== 1 ||
      proof?.imageInputCount !== 1) {
    fail(
      "WECHAT_COVER_MUTATION_SCOPE_DRIFT",
      `视频号封面文件动作${phase === "pre-mutation" ? "紧前" : "写后"}的唯一对话框/输入框绑定已漂移`,
      "UNCERTAIN"
    );
  }
}

function fail(code, message, outcome = "DEFINITIVE_NOT_APPLIED") {
  throw new AdapterOperationError(message, { code, outcome });
}

function failWithDiagnostic(code, message, receiptDiagnostic, outcome = "DEFINITIVE_NOT_APPLIED") {
  const error = new AdapterOperationError(message, { code, outcome });
  Object.defineProperty(error, "receiptDiagnostic", {
    value: Object.freeze({ ...receiptDiagnostic }),
    enumerable: false,
    configurable: false,
    writable: false
  });
  throw error;
}

function operationError(error, fallbackCode, outcome, executionStage = null) {
  const code = typeof error?.code === "string" && SAFE_OPERATION_CODE.test(error.code)
    ? error.code
    : fallbackCode;
  const wrapped = new AdapterOperationError(String(error?.message || error), { code, outcome });
  if (code === 'WECHAT_UPLOAD_CALL_UNCERTAIN' && executionStage !== null) {
    const location = typeof error?.stack === 'string' ? error.stack.match(/[/\\](wechat-channels|cdp-session)\.js:(\d{1,5}):(\d{1,5})(?:\)|\s|$)/) : null;
    const located = location && Number(location[2]) > 0 && Number(location[3]) > 0;
    wrapped.receiptDiagnostic = {schema_version:'wechat-compose-execution-diagnostic.v1',stage:executionStage,
      error_class:['Error','TypeError','ReferenceError','SyntaxError','RangeError','TimeoutError','AbortError'].includes(error?.name)?error.name:'OTHER',
      source_file:located?location[1]+'.js':null,source_line:located?Number(location[2]):null,source_column:located?Number(location[3]):null};
  }

  if (code === 'WECHAT_DEFAULT_CONTEXT_EVALUATION_FAILED' && error?.receiptDiagnostic?.schema_version === 'wechat-expression-diagnostic.v1') wrapped.receiptDiagnostic = error.receiptDiagnostic;
  if (code === 'WECHAT_CREATE_SNAPSHOT_FAILED' && typeof error?.safeSnapshotErrorExcerpt === 'string') wrapped.safeSnapshotErrorExcerpt = error.safeSnapshotErrorExcerpt;
  if (['wechat-schedule-diagnostic.v1', 'wechat-mark-tag-diagnostic.v1'].includes(error?.receiptDiagnostic?.schema_version)) wrapped.receiptDiagnostic = error.receiptDiagnostic;
  return wrapped;
}

function assertWechatInput(input, operation) {
  if (!input || typeof input !== "object" || input.platform !== WECHAT_CHANNELS_PLATFORM) {
    fail("WECHAT_PLATFORM_MISMATCH", `${operation}仅接受wechat_channels`);
  }
  if (input.origin !== WECHAT_CHANNELS_ORIGIN) {
    fail("WECHAT_ORIGIN_MISMATCH", `${operation}的origin必须精确为${WECHAT_CHANNELS_ORIGIN}`);
  }
}

function accountId(account) {
  const raw = normalizeText(account);
  if (!raw || PLACEHOLDER_ACCOUNT.test(raw)) fail("WECHAT_ACCOUNT_UNVERIFIED", "视频号账号仍是占位值");
  if (!SAFE_ACCOUNT_ID.test(raw)) fail("WECHAT_ACCOUNT_INVALID", "视频号账号必须只绑定稳定视频号ID");
  return raw;
}

function accountMatchesText(text, expectedAccountId) {
  const haystack = normalizeText(text);
  const escaped = expectedAccountId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9._-])${escaped}([^A-Za-z0-9._-]|$)`).test(haystack);
}

function identityCheckMode(input) {
  const mode = input?.identityCheckMode ?? CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
  if (!Object.values(CREATOR_IDENTITY_CHECK_MODES).includes(mode)) {
    fail("WECHAT_IDENTITY_CHECK_MODE_INVALID", "视频号账号核检模式无效");
  }
  return mode;
}

function identityRequired(input, { mutation = false } = {}) {
  const mode = identityCheckMode(input);
  return mutation
    ? mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED
    : mode !== CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT;
}

function claimedAccount(input) {
  const mode = identityCheckMode(input);
  if (mode === CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED) {
    return accountId(input?.plan?.account ?? input?.account);
  }
  const claim = normalizeText(input?.accountClaimKey);
  if (!claim || claim.length > 128 || !SAFE_ACCOUNT_ID.test(claim)) {
    fail("WECHAT_ACCOUNT_CLAIM_KEY_INVALID", "新账号策略下视频号操作缺少Host绑定的accountClaimKey");
  }
  return claim;
}

export function classifyWechatManagementStatus(text) {
  const value = normalizeText(text);
  for (const [status, pattern] of STATUS_PATTERNS) {
    if (pattern.test(value)) return status;
  }
  return "UNKNOWN";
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
  if (typeof value !== "string" || value.length === 0 || value.length > 120 || normalizeText(value) !== value) return false;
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
  const textCandidates = [...normalizeText(text).matchAll(PUBLISHED_AT_TOKEN_PATTERN)].map((match) => normalizeText(match[0]));
  const declaredCandidates = Array.isArray(row?.publishedAtTexts)
    ? row.publishedAtTexts.map((value) => normalizeText(value)).filter(Boolean)
    : (normalizeText(row?.publishedAtText) ? [normalizeText(row.publishedAtText)] : []);
  const candidates = textCandidates.length > 0 ? textCandidates : declaredCandidates;
  const declaredCount = Number.isInteger(row?.publishedAtCandidateCount) && row.publishedAtCandidateCount >= 0
    ? row.publishedAtCandidateCount
    : null;
  const candidateCount = declaredCount ?? candidates.length;
  const publishedAtText = candidateCount === 1 && candidates.length === 1 ? candidates[0] : "";
  const declarationsAgree = declaredCandidates.length === 0 ||
    (declaredCandidates.length === 1 && declaredCandidates[0] === publishedAtText);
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

function normalizeManagementRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((row, index) => {
    const text = normalizeText(typeof row === "string" ? row : row?.text);
    const timeEvidence = publishedAtEvidence(typeof row === "object" ? row : null, text);
    return {
      index,
      rowKey: normalizeText(typeof row === "object" ? row?.rowKey : "") || `row-${index + 1}`,
      text,
      digest: digestText(text),
      status: classifyWechatManagementStatus(text),
      publishedAtText: timeEvidence.publishedAtText,
      publishedAtCandidateCount: timeEvidence.candidateCount,
      publishedAtEvidenceValid: timeEvidence.valid,
      thumbnailPresent: typeof row === "object" && row?.thumbnailPresent === true
    };
  }).filter((row) => row.text);
}

/** "2026-10-14 04:03" → "将于2026年10月14日 04:03发表" (the management row label). */
export function wechatScheduledRowLabel(scheduleText) {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})$/.exec(scheduleText ?? "");
  return match ? `将于${match[1]}年${match[2]}月${match[3]}日 ${match[4]}发表` : null;
}

/** True when the row shows exactly one 将于…发表 label for this time (with or without zero padding). */
export function wechatRowShowsSchedule(rowText, scheduleText) {
  const want = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(scheduleText ?? "");
  if (!want) return false;
  const labels = [...String(rowText ?? "").matchAll(/将于(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2}):(\d{2})发表/g)];
  return labels.length === 1 && labels[0].slice(1).every((part, index) => Number(part) === Number(want[index + 1]));
}

function stableWechatRowIdentity(row) {
  const key = normalizeText(row?.rowKey);
  return key && !/^row-\d+$/.test(key) && !/^https?:\/\//i.test(key) ? key : null;
}

function wechatManagementTimestamp(value, observedAt) {
  if (!Number.isFinite(observedAt)) return null;
  const chinaDay = new Date(observedAt + 8 * 60 * 60_000).toISOString().slice(0, 10);
  if (value === "刚刚") return observedAt;
  const relative = /^(\d{1,3})(秒|分钟|小时)前$/u.exec(value);
  if (relative) return observedAt - Number(relative[1]) * ({ 秒: 1_000, 分钟: 60_000, 小时: 3_600_000 }[relative[2]]);
  const today = /^今天\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (today) return Date.parse(`${chinaDay}T${today[1].padStart(2,"0")}:${today[2]}:${today[3] ?? "00"}+08:00`);
  const absolute = /^(\d{4})(?:[-/.]|年)(\d{1,2})(?:[-/.]|月)(\d{1,2})日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (absolute) return Date.parse(`${absolute[1]}-${absolute[2].padStart(2,"0")}-${absolute[3].padStart(2,"0")}T${absolute[4].padStart(2,"0")}:${absolute[5]}:${absolute[6] ?? "00"}+08:00`);
  return null;
}

function managementTimestampMatchesSubmission(value, submittedAt, observedAt) {
  if (!Number.isFinite(submittedAt)) return false;
  const timestamp = wechatManagementTimestamp(value, observedAt);
  // Minute-resolution creator timestamps may precede the click within that
  // minute. Old dates, day-only labels and future rows cannot bind this submit.
  return Number.isFinite(timestamp) && timestamp >= submittedAt - 120_000 && timestamp <= observedAt + 60_000;
}

export function visibleWechatManagementEvidence(list, input, observedAt, submittedAt = null, baselineComplete = false) {
  if (list?.matches?.length !== 1 || list.inspectionComplete !== true || list.listRootVerified !== true ||
      list.rowsScopedToList !== true || list.rowsTruncated !== false || list.rawVisibleRowCount !== list.rowCount ||
      list.loginBlocked === true || list.operatorBlocked === true || list.loadingOrErrorVisible === true) return null;
  const row = list.matches[0];
  const processing = baselineComplete && Number.isFinite(submittedAt) && observedAt >= submittedAt && observedAt - submittedAt <= 120_000 &&
    row.status === 'UNDER_REVIEW' && row.publishedAtCandidateCount === 0 && !row.publishedAtText;
  if (row.thumbnailPresent !== true || (!processing && row.publishedAtEvidenceValid !== true) ||
      !["PUBLISHED", "UNDER_REVIEW", "REJECTED", "UNKNOWN"].includes(row.status)) return null;
  const timestampMatches = input.candidate?.statusRead === true ? Number.isFinite(row.matchEvidence?.timestamp) : submittedAt !== null &&
    managementTimestampMatchesSubmission(row.publishedAtText, submittedAt, observedAt);
  if (submittedAt !== null && !processing && !timestampMatches) return null;
  return {
    schema_version: "baishang-visible-management-evidence.v1",
    platform: WECHAT_CHANNELS_PLATFORM,
    proof_scope: processing ? "SUBMITTED_PROCESSING_ROW" : "VISIBLE_MANAGEMENT_ROW",
    // This proof scope deliberately does not rely on the platform's hidden
    // identifier; a separately available ID remains in the legacy envelope.
    row_identity: null,
    management_status: row.status,
    work_match_text: normalizeText(input.candidate?.workMatch?.text ?? input.plan?.work_match?.text),
    row_text: row.text,
    row_text_sha256: row.digest,
    thumbnail_present: true,
    published_at_text: processing ? null : row.publishedAtText,
    published_at_candidate_count: processing ? 0 : 1,
    observed_at: new Date(observedAt).toISOString(),
    page_url: LIST_URL,
    match_count: 1,
    source: input.candidate?.statusRead === true ? "STATUS_READ" : submittedAt === null ? "STATUS_READ" : "POST_SUBMIT",
    submission_correlation: submittedAt === null || input.candidate?.statusRead === true ? null : {
      submitted_at: new Date(submittedAt).toISOString(), baseline_match_count: 0,
      baseline_negative_proof: true, timestamp_matches_submission: !processing,
      ...(processing ? { click_confirmed:true, baseline_inspection_complete:true, post_submit_inspection_complete:true } : {})
    }
  };
}

function finalWechatManagementEnvelope(row, managementStatus) {
  const rowKey = stableWechatRowIdentity(row);
  if (rowKey === null || !SAFE_ROW_IDENTITY.test(rowKey) || row?.publishedAtEvidenceValid !== true ||
      !validPublishedAtText(row?.publishedAtText) ||
      !["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(managementStatus) ||
      row?.thumbnailPresent !== true) {
    fail(
      "WECHAT_FINAL_MANAGEMENT_ENVELOPE_INVALID",
      "视频号最终管理行缺少稳定标识、唯一合法时间、终态或封面证据",
      "UNCERTAIN"
    );
  }
  const managementRowIdentity = `key:${rowKey}`;
  const digest = finalManagementRowDigest(
    WECHAT_CHANNELS_PLATFORM,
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
    platform: WECHAT_CHANNELS_PLATFORM,
    row_identity: managementRowIdentity,
    row_digest: managementRow.digest,
    management_status: managementStatus,
    thumbnail_present: true,
    published_at_text: managementRow.publishedAtText
  };
  return { managementRowIdentity, managementRow, managementEvidence };
}

export function matchingRows(rows, workMatch) {
  if (!workMatch || typeof workMatch.text !== "string") return [];
  const needle = normalizeText(workMatch.text);
  if (!needle) return [];
  if (!Number.isFinite(workMatch.submittedAt)) return normalizeManagementRows(rows).filter((row) => row.text.includes(needle));
  const prefix = normalizeText(workMatch.titlePrefix ?? [...workMatch.text].slice(0, 12).join(''));
  if (!prefix || !Number.isFinite(workMatch.observedAt)) return [];
  const lower = workMatch.submittedAt - 30 * 60_000;
  const upper = workMatch.submittedAt + 30 * 60_000;
  const matches = [];
  for (const row of normalizeManagementRows(rows)) {
    const timestamp = wechatManagementTimestamp(row.publishedAtText, workMatch.observedAt);
    if (Number.isFinite(timestamp) && timestamp < lower) break;
    if (!Number.isFinite(timestamp) || timestamp > upper || !row.text.startsWith(prefix)) continue;
    row.matchEvidence = { timestamp, titlePrefix: prefix, timeDifferenceSeconds: Math.abs(timestamp - workMatch.submittedAt) / 1000 };
    matches.push(row);
  }
  return matches;
}

export function parseWechatCopy(raw, { validatePublication = true } = {}) {
  let value = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  if (!value) fail("WECHAT_COPY_EMPTY", "视频号文案为空");
  const structured = readStructuredPublishCopy("wechat_channels", value, { validatePublication });
  const title = (structured?.title ?? value.match(/(?:^|\n)\s*(?:标题|短标题)\s*[:：]\s*([^\n]+)/)?.[1] ?? '').trim();
  const description = normalizeText(structured?.description ?? value.match(/(?:^|\n)\s*(?:描述|正文)\s*[:：]\s*([\s\S]+)$/)?.[1]);
  if (!title || !description) fail("WECHAT_COPY_FIELDS_MISSING", "视频号文案必须显式包含标题和描述");
  assertPublishCopyFields({ title, description }, validatePublication ? 'wechat_channels' : undefined);
  return { shortTitle: title, description };
}

async function verifySealedAsset(asset, label, { readText = false } = {}) {
  if (!asset || typeof asset !== "object" || typeof asset.path !== "string" || !isAbsolute(asset.path) || !HEX64.test(asset.sha256 ?? "")) {
    fail("WECHAT_SEALED_ASSET_INVALID", `${label}缺少绝对路径或SHA-256`);
  }
  const info = await lstat(asset.path).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink()) fail("WECHAT_SEALED_ASSET_INVALID", `${label}必须是非链接常规文件`);
  const actual = await realpath(asset.path);
  if ((info.mode & 0o022) !== 0) fail("WECHAT_SEALED_ASSET_WRITABLE", `${label}不得对group/other可写`);
  if (await fileDigest(actual) !== asset.sha256) fail("WECHAT_SEALED_ASSET_DRIFT", `${label}与批准的SHA-256不匹配`);
  if (!readText) return { path: actual, sha256: asset.sha256, byteSize: info.size };
  const bytes = await readFile(actual);
  if (bytesDigest(bytes) !== asset.sha256) fail("WECHAT_SEALED_ASSET_DRIFT", `${label}在读取时漂移`);
  return { path: actual, sha256: asset.sha256, byteSize: info.size, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
}

async function loadSealedPackage(input) {
  const assets = input.sealedAssets;
  if (!assets || typeof assets !== "object") fail("WECHAT_SEALED_ASSETS_REQUIRED", "真实视频号适配器只接受Host密封素材");
  const cover = assets.covers?.portrait_3_4 ?? assets.cover;
  const [video, copy, portraitCover] = await Promise.all([
    verifySealedAsset(assets.video, "video"),
    verifySealedAsset(assets.copy, "copy", { readText: true }),
    verifySealedAsset(cover, "covers.portrait_3_4")
  ]);
  if (input.plan?.copy?.sha256 && input.plan.copy.sha256 !== copy.sha256) {
    fail("WECHAT_COPY_BINDING_DRIFT", "Host密封文案与已批准plan.copy不一致");
  }
  if (typeof input.plan?.copy?.inline === "string" && input.plan.copy.inline.trim() !== copy.text.trim()) {
    fail("WECHAT_COPY_BINDING_DRIFT", "Host密封文案与已批准inline文案不一致");
  }
  if (input.plan?.covers?.portrait_3_4?.sha256 && input.plan.covers.portrait_3_4.sha256 !== portraitCover.sha256) {
    fail("WECHAT_COVER_BINDING_DRIFT", "Host密封竖版封面与已批准plan.covers不一致");
  }
  // Round 2: IMMEDIATE, or 定时 24 h ahead (TWENTY_FOUR_HOURS_LATER_ASIA_SHANGHAI).
  // Round 4: or 定时 one calendar month ahead (ONE_CALENDAR_MONTH_LATER_ASIA_SHANGHAI).
  const scheduledMode = input.plan?.schedule !== "IMMEDIATE" ? normalizePublicationMode("wechat_channels", input.plan) : null;
  if (input.plan?.publish_intent !== "NEW" || input.plan?.replace_target !== "" ||
      (scheduledMode !== null && ![DAY_POLICY, MONTH_SCHEDULE_POLICY].includes(scheduledMode.schedule_policy))) {
    fail("WECHAT_UNSUPPORTED_PUBLISH_PLAN", "视频号真实驱动只接受已批准的NEW计划（立即、24小时定时或一个月后定时）");
  }
  const scheduleText = scheduledMode === null ? null : wechatScheduleText(scheduledMode.schedule);
  const directRealFootage = input.directHumanExecution === true &&
    input.plan?.aigc_disclosure === "NOT_APPLICABLE_REAL_FOOTAGE";
  if (input.plan?.aigc_disclosure !== "PLATFORM_UI_REQUIRED" && !directRealFootage) {
    fail("WECHAT_AIGC_DISCLOSURE_REQUIRED", "视频号计划必须显式绑定平台AIGC披露");
  }
  const fields = parseWechatCopy(copy.text);
  const workMatch = input.plan?.work_match;
  if (!workMatch || !["title_contains", "description_contains"].includes(workMatch.mode) || !normalizeText(workMatch.text)) {
    fail("WECHAT_WORK_MATCH_INVALID", "视频号work_match无效");
  }
  const approvedMatchSurface = workMatch.mode === "title_contains" ? fields.shortTitle : fields.description;
  if (!approvedMatchSurface.includes(normalizeText(workMatch.text))) {
    fail("WECHAT_WORK_MATCH_COPY_DRIFT", "视频号work_match未出现在已批准的对应文案字段");
  }
  return {
    video,
    copy,
    portraitCover,
    fields,
    aigcDisclosure: input.plan.aigc_disclosure,
    aigcDisclosureRequired: !directRealFootage,
    scheduleText
  };
}

// Review (13 Oct 2026): a 定时 time must still be comfortably in the future
// when it is set and when 发表 is clicked; never let a stale time post at once.
const SCHEDULE_MIN_LEAD_AT_SET_MS = 10 * 60_000;
const SCHEDULE_MIN_LEAD_AT_CLICK_MS = 3 * 60_000;
function assertScheduleLead(scheduleText, now, minLeadMs, stage) {
  const at = Date.parse(`${String(scheduleText).replace(' ', 'T')}:00+08:00`);
  if (!Number.isFinite(at) || at - now < minLeadMs) {
    fail("WECHAT_SCHEDULE_TOO_SOON", `视频号定时「${scheduleText}」距现在不足${Math.round(minLeadMs / 60_000)}分钟（${stage}）；未继续`);
  }
}

function wechatScheduleEvaluator(session, page, frame) {
  return (action, value = null) => evaluateFrame(session, page, frame, "wechat.create.schedule", WECHAT_SCHEDULE_EXPRESSION, { action, value });
}

function sessionMethod(session, names, label) {
  for (const name of names) {
    if (typeof session?.[name] === "function") return session[name].bind(session);
  }
  fail("WECHAT_SESSION_CAPABILITY_MISSING", `Host session缺少${label}`);
}

async function openPage(session, { url, purpose, exclusive = false, inspectionPages = null, timeoutMs, reuse = null, budget = null }) {
  budget?.assertActive();
  const inspecting = Array.isArray(inspectionPages);
  const open = inspecting
    ? sessionMethod(session, ["newInspectionPage"], "newInspectionPage")
    : sessionMethod(session, ["newActionPage"], "newActionPage");
  const existingPage = inspecting && reuse instanceof Map ? reuse.get(url) : null;
  if (existingPage) {
    const refresh = () => sessionMethod(session, ["refreshInspectionPage"], "refreshInspectionPage")({
      page: existingPage, origin: WECHAT_CHANNELS_ORIGIN, url, purpose, timeoutMs
    });
    await (budget ? budget.run(refresh) : refresh());
  }
  const create = () => open({ origin: WECHAT_CHANNELS_ORIGIN, url, purpose, exclusive, ...(timeoutMs ? { timeoutMs } : {}) });
  const result = existingPage ? { page: existingPage, createdForInspection: true }
    : await (budget ? budget.run(create, late => {
        if (late?.createdForInspection === true && late.page) return closeInspectionBounded(session, late.page);
      }) : create());
  budget?.assertActive();
  if (inspecting && result?.createdForInspection !== true) {
    fail("WECHAT_INSPECTION_PAGE_INVALID", `${purpose}未取得Host新建的独立只读检查页`);
  }
  let actionPageOwned = false;
  if (!inspecting) {
    const ownsActionPage = sessionMethod(session, ["ownsActionPage"], "ownsActionPage");
    actionPageOwned = result?.createdForAction === true && ownsActionPage(result?.page ?? result) === true;
    if (!actionPageOwned) {
      fail("WECHAT_SESSION_CAPABILITY_MISSING", `${purpose}未取得Host独占操作页`);
    }
  }
  const page = result?.page ?? result;
  if (!page) fail("WECHAT_PAGE_MISSING", `${purpose}未取得页面`);
  if (inspecting && !existingPage) {
    inspectionPages.push(page);
    if (reuse instanceof Map) reuse.set(url, page);
  }
  try {
    const getOrigin = sessionMethod(session, ["origin", "getOrigin"], "origin");
    const observedOrigin = await (budget ? budget.run(() => getOrigin({ page })) : getOrigin({ page }));
    if (observedOrigin !== WECHAT_CHANNELS_ORIGIN) fail("WECHAT_PAGE_ORIGIN_DRIFT", `${purpose}页面origin漂移`);
    const readCurrentUrl = typeof session.currentUrl === "function" ? session.currentUrl.bind(session) : null;
    const observedUrl = readCurrentUrl ? await (budget ? budget.run(() => readCurrentUrl(page)) : readCurrentUrl(page)) : url;
    return { page, meta: result?.page ? result : {}, observedUrl };
  } catch (error) {
    if (actionPageOwned) await closeOwnedActionPage(session, page).catch(() => {});
    throw error;
  }
}

function isLoginRedirect(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin === WECHAT_CHANNELS_ORIGIN && parsed.pathname === "/login.html";
  } catch {
    return false;
  }
}

async function waitForOuterAuthSurface(session, page, expectedAccountId, initialUrl, timeoutMs = 5_000) {
  let state = { url: initialUrl, text: "", loginBlocked: isLoginRedirect(initialUrl), accountMatched: false };
  const compareIdentity = typeof expectedAccountId === "string" && expectedAccountId.length > 0;
  const sample = async () => {
    const readCurrentUrl = typeof session.currentUrl === "function" ? session.currentUrl.bind(session) : null;
    const url = readCurrentUrl ? await readCurrentUrl(page) : state.url;
    const text = await visibleText(session, page);
    state = {
      url,
      text,
      loginBlocked: isLoginRedirect(url) || LOGIN_MARKER.test(text),
      accountMatched: compareIdentity ? accountMatchesText(text, expectedAccountId) : false
    };
    return state.loginBlocked || !compareIdentity || state.accountMatched;
  };
  if (!await sample() && typeof session.waitForCondition === "function") {
    await session.waitForCondition(page, sample, { timeoutMs, intervalMs: 250 });
  }
  return state;
}

async function inspectAccountIdentity(session, expectedAccountId, purpose, inspectionPages = null, options = {}) {
  const { page, observedUrl } = await openPage(session, {
    url: HOME_URL,
    purpose: `${purpose}-account-identity`,
    exclusive: false,
    inspectionPages,
    ...options
  });
  const inspectAuth = () => waitForOuterAuthSurface(session, page, expectedAccountId, observedUrl, Math.min(5_000, options.timeoutMs ?? 5_000));
  const identity = await (options.budget ? options.budget.run(inspectAuth) : inspectAuth());
  return {
    page,
    loginBlocked: identity.loginBlocked,
    accountIdMatched: identity.accountMatched
  };
}

async function defaultFrame(session, page, { urlIncludes, purpose, timeoutMs = 45_000 }) {
  const getFrame = sessionMethod(session, ["getDefaultFrameContext", "defaultFrameContext"], "iframe default CDP context");
  const frame = await getFrame({ page, frameName: "content", frameUrlIncludes: urlIncludes, purpose, timeoutMs });
  let exactFrame = false;
  try {
    const parsed = new URL(frame?.url);
    exactFrame = frame?.isDefault === true && frame?.name === "content" &&
      parsed.origin === WECHAT_CHANNELS_ORIGIN && parsed.pathname === urlIncludes &&
      parsed.username === "" && parsed.password === "";
  } catch {}
  if (!exactFrame) {
    fail("WECHAT_DEFAULT_CONTEXT_MISSING", `${purpose}未绑定iframe[name=content]的default CDP context`);
  }
  return frame;
}

// Round 3 (PB-02): the map lookups spliced into each expression, for the selector evidence.
// Round 5 (B5): the lookups moved onto the map in round 5 are listed after the round 3 ones.
const EXPRESSION_LOOKUPS = new Map([
  [WECHAT_CREATE_SNAPSHOT_EXPRESSION, [WX_PUBLISH_CANDIDATES, WX_DIALOG, WX_DESCRIPTION_FIELD, WX_COVER_EDIT_BUTTON, WX_COVER_EDIT_BUTTON_WRAP,
    WX_COVER_PREVIEW_SOURCES, WX_UPLOAD_REGIONS, WX_AIGC_CONTROLS, WX_MARK_TAG_DISPLAY, WX_MARK_TAG_PLACEHOLDER]],
  [WECHAT_LIST_SNAPSHOT_EXPRESSION, [WX_LIST_BODY, WX_ROW, WX_LEGACY_ROWS, WX_LIST_WRAPPER, WX_LIST_CONTAINERS, WX_EMPTY_CANDIDATES, WX_ROW_EXCLUSION]],
  [WECHAT_MANAGEMENT_TARGET_CONTROLS_EXPRESSION, [WX_LIST_BODY, WX_ROW]],
  [WECHAT_VISIBILITY_READ_EXPRESSION, [WX_LIST_BODY, WX_ROW, WX_DIALOG, WX_PERMISSION_POPUPS, WX_ROW_VISIBILITY_CONTROL, WX_QR_MARKERS]],
  [WECHAT_EMPTY_COVER_UPLOAD_EXPRESSION, [WX_DIALOG, WX_FINISH_IMAGE]],
  [WECHAT_MARK_COVER_FILE_INPUT_EXPRESSION, [WX_DIALOG]],
  [WECHAT_VERIFY_MARKED_COVER_FILE_INPUT_EXPRESSION, [WX_DIALOG]],
  [WECHAT_COVER_PREVIEW_DETAILS_EXPRESSION, [WX_DIALOG, WX_VERTICAL_COVER_WRAP, WX_FINISH_IMAGE, WX_VERTICAL_CROP_PREVIEW]],
  [WECHAT_SELECT_UPLOADED_COVER_EXPRESSION, [WX_DIALOG, WX_PREVIEW_CARDS, WX_SELECTABLE_TILE]],
]);
function wechatPublishCandidates() { noteWechat(WX_PUBLISH_CANDIDATES); return [...WX.publishCandidates]; }
// Round 5 (B5): a compiled lookup's selector list (selectorCandidates), recorded in the evidence.
function wechatLookupParts(lookup) { noteWechat(lookup); return [...lookup.parts]; }
function wechatDialogButtons() { noteWechat(WX_DIALOG_BUTTONS); return [...WX.dialogButtons]; }

async function evaluateFrame(session, page, frame, label, expression, args = {}, options = {}) {
  for (const lookup of EXPRESSION_LOOKUPS.get(expression) ?? []) noteWechat(lookup);
  const evaluate = sessionMethod(session, ["evaluateDefaultFrame", "evaluateFrame"], "default-frame evaluate");
  const value = await evaluate({ page, frame, label, expression, args,
    ...(Number.isFinite(options.timeoutMs) ? { timeoutMs: Math.max(1, Math.floor(options.timeoutMs)) } : {}) });
  if (expression === WECHAT_CREATE_SNAPSHOT_EXPRESSION && value?.__snapshot_error) {
    const { stage, name, hints, words, excerpt } = value.__snapshot_error;
    const safeStages = ['CREATE_BODY', 'CREATE_TITLE_FIELDS', 'CREATE_DESCRIPTION_FIELDS', 'CREATE_COVERS', 'CREATE_FILE_INPUTS', 'CREATE_DISCLOSURE', 'CREATE_RESULT'];
    const safeNames = ['TypeError','ReferenceError','SyntaxError','SecurityError','RangeError','InvalidStateError','NotSupportedError','InvalidAccessError','NotFoundError','InvalidCharacterError','HierarchyRequestError','WrongDocumentError','DataCloneError','EvalError','Error'];
    const error = new Error(`${safeStages.includes(stage) ? stage : 'CREATE_RESULT'} ${safeNames.includes(name) ? name : 'Error'} ${Array.isArray(hints) ? hints.filter(hint => ['Illegal invocation', 'is not a function', 'Cannot read properties of null', 'Cannot read properties of undefined','Maximum call stack size exceeded','visible text census limit'].includes(hint)).join(' ') : ''}`);
    error.code = 'WECHAT_CREATE_SNAPSHOT_FAILED'; error.outcome = 'DEFINITIVE_NOT_APPLIED';
    error.snapshotErrorWords = Array.isArray(words) ? words : [];
    error.safeSnapshotErrorExcerpt = typeof excerpt === 'string' ? excerpt : '';
    // AdapterOperationError wrappers preserve only the message, not custom
    // properties. Carry the already finite-vocabulary words through them.
    error.message += ` SAFEWORDS[${error.snapshotErrorWords.join(' ')}]`;
    throw error;
  }
  return value;
}

async function sealedFrameFileBinding(session, page, frame, asset, mediaKind) {
  const raw = await evaluateFrame(
    session, page, frame, "wechat.file.binding", WECHAT_FILE_BINDING_EXPRESSION, { mediaKind }
  );
  const normalized = {
    mediaKind,
    selectedInputCount: Number(raw?.selectedInputCount ?? -1),
    selectedFileCount: Number(raw?.selectedFileCount ?? -1),
    observedName: typeof raw?.observedName === "string" ? raw.observedName : null,
    observedSize: Number.isFinite(Number(raw?.observedSize)) ? Number(raw.observedSize) : null,
    observedSha256: typeof raw?.observedSha256 === "string" ? raw.observedSha256 : null,
    expectedName: basename(asset.path),
    expectedSize: Number(asset.byteSize),
    expectedSha256: asset.sha256
  };
  const verified = normalized.selectedInputCount === 1 && normalized.selectedFileCount === 1 &&
    normalized.observedName === normalized.expectedName && normalized.observedSize === normalized.expectedSize &&
    normalized.observedSha256 === normalized.expectedSha256;
  return {
    ...normalized,
    verified,
    digest: verified ? createHash("sha256").update(JSON.stringify(normalized)).digest("hex") : null
  };
}

function sealedTransportFileBinding(raw, asset, mediaKind) {
  const proof = raw?.fileBinding;
  const normalized = {
    mediaKind,
    selectedInputCount: Number(proof?.selected_input_count ?? -1),
    selectedFileCount: Number(proof?.selected_file_count ?? -1),
    observedName: typeof proof?.observed_name === "string" ? proof.observed_name : null,
    observedSize: Number.isFinite(Number(proof?.observed_size)) ? Number(proof.observed_size) : null,
    observedSha256: typeof proof?.observed_sha256 === "string" ? proof.observed_sha256 : null,
    expectedName: basename(asset.path),
    expectedSize: Number(asset.byteSize),
    expectedSha256: asset.sha256
  };
  const verified = proof?.schema_version === "cdp-file-input-binding.v1" &&
    proof?.proof_scope === "WECHAT_DEFAULT_CDP_EXACT_NODE_POST_DOM_SET" && proof?.captured === true &&
    proof?.read_error_code === null && Number(proof?.candidate_input_count ?? -1) === 1 &&
    normalized.selectedInputCount === 1 && normalized.selectedFileCount === 1 &&
    normalized.observedName === normalized.expectedName && normalized.observedSize === normalized.expectedSize &&
    normalized.observedSha256 === normalized.expectedSha256;
  return {
    ...normalized,
    proofScope: proof?.proof_scope ?? null,
    candidateInputCount: Number(proof?.candidate_input_count ?? -1),
    verified,
    digest: verified ? createHash("sha256").update(JSON.stringify(normalized)).digest("hex") : null
  };
}

async function visibleText(session, page, frame = null) {
  const read = sessionMethod(session, ["visibleText"], "visibleText");
  return normalizeText(await read({ page, frame, scope: frame ? "frame" : "page" }));
}

function ownDataValue(value, key) {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.prototype.hasOwnProperty.call(descriptor, "value") ? descriptor.value : undefined;
}

function textBindingObservation(error) {
  const value = ownDataValue(error, "wechatTextBindingObservation");
  if (!value || typeof value !== "object") return null;
  const candidateCount = Number.isSafeInteger(value.candidate_count) ? value.candidate_count : -1;
  const eligibleCount = Number.isSafeInteger(value.eligible_count) ? value.eligible_count : -1;
  const reason = WECHAT_TEXT_BINDING_REASONS.has(value.reason) ? value.reason : "READ_FAILED";
  return {
    candidate_count: Math.min(Math.max(candidateCount, -1), 65),
    eligible_count: Math.min(Math.max(eligibleCount, -1), 65),
    reason
  };
}

function fallbackTextBindingReason(code) {
  if (code === "TEXT_INPUT_AMBIGUOUS") return "AMBIGUOUS";
  if (code === "TEXT_INPUT_MISSING") return "NO_ELIGIBLE";
  if (code === "TEXT_INPUT_BINDING_DRIFT") return "BINDING_DRIFT_BEFORE_MUTATION";
  if (["WECHAT_CONTENT_FRAME_MISSING", "WECHAT_DEFAULT_CONTEXT_MISSING"].includes(code)) return "FRAME_NOT_READY";
  return "READ_FAILED";
}

function attachTextBindingReceiptDiagnostic(error, diagnostic) {
  const wrapped = new AdapterOperationError(
    "视频号文本输入框在首次变更前的有界重绑后仍未就绪",
    { code: "WECHAT_TEXT_INPUT_NOT_READY", outcome: "DEFINITIVE_NOT_APPLIED" }
  );
  Object.defineProperty(wrapped, "receiptDiagnostic", {
    value: Object.freeze({ ...diagnostic }),
    enumerable: false,
    configurable: false,
    writable: false
  });
  Object.defineProperty(wrapped, "cause", {
    value: error,
    enumerable: false,
    configurable: false,
    writable: false
  });
  return wrapped;
}

async function typeText(session, page, frame, {
  selectorCandidates,
  text,
  kind,
  onBeforeMutation = null,
  captureRootPreMutationDiagnostic = false
}, timing) {
  const type = sessionMethod(session, ["typeText"], "typeText");
  const fieldKind = kind === "short-title" ? "short-title" : "description";
  let currentFrame = frame;
  let lastError = null;
  let lastObservation = null;
  let iframeReacquiredCount = 0;
  for (let attempt = 1; attempt <= WECHAT_TEXT_BINDING_MAX_ATTEMPTS; attempt += 1) {
    let fieldMutationStarted = false;
    try {
      if (attempt > 1) {
        currentFrame = await defaultFrame(session, page, {
          urlIncludes: CREATE_FRAME_URL,
          purpose: `wechat-${fieldKind}-text-binding-reacquire-${attempt}`,
          timeoutMs: Math.min(2_000, timing.composeFrameTimeoutMs)
        });
        iframeReacquiredCount += 1;
      }
      const result = await type({
        page, frame: currentFrame, selectorCandidates, text, kind,
        realKeyboard: true, clear: true, delayMs: kind === "short-title" ? 42 : 28,
        semanticRole: kind === "short-title" ? "WECHAT_SHORT_TITLE" : "WECHAT_DESCRIPTION",
        onBeforeMutation: () => {
          fieldMutationStarted = true;
          onBeforeMutation?.();
        }
      });
      if (result === false || result?.typed === false) fail("WECHAT_REAL_TYPING_FAILED", `${kind}未通过真实键盘输入`);
      return { frame: currentFrame, bindingAttemptCount: attempt, iframeReacquiredCount };
    } catch (error) {
      if (fieldMutationStarted) throw error;
      lastError = error;
      const code = typeof error?.code === "string" ? error.code : null;
      lastObservation = textBindingObservation(error) ?? {
        candidate_count: -1,
        eligible_count: -1,
        reason: fallbackTextBindingReason(code)
      };
      const ambiguous = code === "TEXT_INPUT_AMBIGUOUS" ||
        ["AMBIGUOUS", "TOO_MANY_CANDIDATES"].includes(lastObservation.reason);
      const retryable = WECHAT_TEXT_BINDING_RETRY_CODES.has(code);
      if (!ambiguous && retryable && attempt < WECHAT_TEXT_BINDING_MAX_ATTEMPTS) {
        // A create-frame URL can become visible before its editor subtree has
        // finished mounting.  Keep the four-attempt ceiling, but give the SPA
        // one real render interval between exact-frame acquisitions instead of
        // exhausting the whole budget in less than one second.
        await timing.sleep(Math.min(1_000, Math.max(250, timing.pollMs)));
        continue;
      }
      if (captureRootPreMutationDiagnostic && (ambiguous || retryable)) {
        throw attachTextBindingReceiptDiagnostic(error, {
          schema_version: "wechat-text-binding-diagnostic.v1",
          stage: "TEXT_BINDING",
          field_kind: fieldKind === "short-title" ? "SHORT_TITLE" : "DESCRIPTION",
          attempt_count: attempt,
          max_attempts: WECHAT_TEXT_BINDING_MAX_ATTEMPTS,
          iframe_reacquired_count: iframeReacquiredCount,
          candidate_count: lastObservation.candidate_count,
          eligible_count: lastObservation.eligible_count,
          reason: lastObservation.reason,
          page_owned_by_host: true,
          upload_idempotency_consumed: false,
          effect_started: false,
          file_selection_attempted: false,
          upload_started: false,
          submit_attempted: false,
          // Full-page screenshots cannot be atomically bound to an empty SPA
          // surface. Keep 0.8.2 diagnostics structural and pixel-free.
          screenshot_evidence: null
        });
      }
      throw error;
    }
  }
  throw lastError;
}

async function setFile(session, page, frame, {
  path,
  kind,
  expectedAsset,
  onBeforeMutation = null,
  onAfterMutation = null
}) {
  const upload = sessionMethod(
    session,
    ["setWechatFileInDefaultCdpContext"],
    "setWechatFileInDefaultCdpContext"
  );
  const result = await upload({
    page, frame, files: [path], kind,
    expectedFile: {
      name: basename(path),
      size: expectedAsset?.byteSize,
      sha256: expectedAsset?.sha256
    },
    via: "CDP_DOM.setFileInputFiles", onBeforeMutation, onAfterMutation,
    requireUnique: true, requireEmpty: true, captureBinding: true
  });
  if (result === false || result?.accepted === false) throw new Error(`${kind} file input was not accepted`);
  return result;
}

async function clickText(session, page, frame, text, options = {}) {
  const click = sessionMethod(session, ["clickText"], "clickText");
  const result = await click({ page, frame, text, exact: true, ...options });
  const clicked = result === true || result?.clicked === true;
  if (!clicked && options.optional !== true) fail("WECHAT_EXPECTED_ACTION_MISSING", `视频号界面缺少可用的「${text}」动作`);
  return clicked;
}

function positiveTimingMs(clock, name, fallback) {
  const value = clock[name];
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive integer`);
  }
  return value;
}

function createClock(clock = {}) {
  return {
    now: typeof clock.now === "function" ? clock.now : Date.now,
    sleep: typeof clock.sleep === "function" ? clock.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    uploadTimeoutMs: positiveTimingMs(clock, "uploadTimeoutMs", 6 * 60_000),
    coverTimeoutMs: positiveTimingMs(clock, "coverTimeoutMs", 45_000),
    submitTimeoutMs: positiveTimingMs(clock, "submitTimeoutMs", 60_000),
    composeFrameTimeoutMs: positiveTimingMs(clock, "composeFrameTimeoutMs", 12_000),
    composeFormTimeoutMs: positiveTimingMs(clock, "composeFormTimeoutMs", 10_000),
    pollMs: positiveTimingMs(clock, "pollMs", 1_000)
  };
}

function createReadonlyInspectionBudget(timing, timeoutMs) {
  const logicalDeadline = timing.now() + timeoutMs;
  const wallDeadline = performance.now() + timeoutMs;
  let stopped = false;
  const timeout = () => new AdapterOperationError("视频号提交后只读核验到达总时限；不再打开页面或重试提交", {
    code: "WECHAT_SUBMISSION_UNCONFIRMED", outcome: "UNCERTAIN"
  });
  const remaining = () => Math.min(logicalDeadline - timing.now(), wallDeadline - performance.now());
  const assertActive = () => {
    if (stopped || remaining() <= 0) { stopped = true; throw timeout(); }
  };
  const run = (read, onLateValue = null) => {
    assertActive();
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { settled = true; stopped = true; reject(timeout()); }, Math.max(1, Math.ceil(remaining())));
      const late = value => { if (onLateValue) Promise.resolve().then(() => onLateValue(value)).catch(() => {}); };
      Promise.resolve().then(() => { assertActive(); return read(); }).then(value => {
        if (settled) { late(value); return; }
        settled = true; clearTimeout(timer);
        if (stopped || remaining() < 0) { stopped = true; late(value); reject(timeout()); return; }
        resolve(value);
      }, error => {
        if (settled) return;
        settled = true; clearTimeout(timer); reject(error);
      });
    });
  };
  return { run, assertActive, stop() { stopped = true; } };
}

async function closeInspectionBounded(session, page) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => sessionMethod(session, ["closeInspectionPage"], "closeInspectionPage")(page)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("inspection cleanup timed out")), 1_000); })
    ]);
  } finally { clearTimeout(timer); }
}

async function poll(read, accept, { clock, timeoutMs, code, message }) {
  const deadline = clock.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    if (clock.now() >= deadline) break;
    await clock.sleep(clock.pollMs);
  } while (clock.now() <= deadline);
  fail(code, `${message}: ${JSON.stringify(last ?? null).slice(0, 800)}`, "UNCERTAIN");
}

function normalizeListSnapshot(snapshot, workMatch) {
  const rows = normalizeManagementRows(snapshot?.rows);
  const matches = matchingRows(snapshot?.rows, workMatch);
  return {
    accountIdMatched: snapshot?.accountIdMatched === true,
    loginBlocked: snapshot?.loginBlocked === true,
    operatorBlocked: snapshot?.operatorBlocked === true,
    listRootVerified: snapshot?.listRootVerified === true,
    rowsScopedToList: snapshot?.rowsScopedToList === true,
    emptyScopedToList: snapshot?.emptyScopedToList === true,
    rowDomMounted: snapshot?.rowDomMounted === true,
    emptyStateVisible: snapshot?.emptyStateVisible === true,
    loadingOrErrorVisible: snapshot?.loadingOrErrorVisible === true,
    listReady: snapshot?.listReady === true,
    publishEntryVisible: snapshot?.publishEntryVisible === true,
    publishEntryCandidateCount: Number.isInteger(snapshot?.publishEntryCandidateCount) ? snapshot.publishEntryCandidateCount : null,
    publishEntryDisabled: snapshot?.publishEntryDisabled === true,
    publishEntryText: typeof snapshot?.publishEntryText === "string" ? snapshot.publishEntryText : null,
    publishEntryScope: typeof snapshot?.publishEntryScope === "string" ? snapshot.publishEntryScope : null,
    publishEntryPath: typeof snapshot?.publishEntryPath === "string" ? snapshot.publishEntryPath : null,
    readinessKnown: [
      "listRootVerified", "rowsScopedToList", "emptyScopedToList",
      "rowDomMounted", "emptyStateVisible", "loadingOrErrorVisible", "listReady"
    ]
      .every((key) => typeof snapshot?.[key] === "boolean") &&
      Number.isInteger(snapshot?.raw_visible_row_count) && typeof snapshot?.rows_truncated === "boolean" &&
      typeof snapshot?.publishEntryVisible === "boolean" && Number.isInteger(snapshot?.publishEntryCandidateCount) &&
      typeof snapshot?.publishEntryDisabled === "boolean",
    rows,
    rowCount: rows.length,
    rawVisibleRowCount: Number.isInteger(snapshot?.raw_visible_row_count) ? snapshot.raw_visible_row_count : null,
    rowsTruncated: snapshot?.rows_truncated === true,
    matches
  };
}

function listRowsSignature(rows) {
  return JSON.stringify(rows.map((row) => [row.text, row.thumbnailPresent]));
}

function listOperatorCapabilityVerified(list) {
  return list?.inspectionComplete === true && list?.listRootVerified === true &&
    list?.operatorBlocked !== true && list?.publishEntryVisible === true &&
    list?.publishEntryCandidateCount === 1 && list?.publishEntryDisabled === false &&
    ((list?.publishEntryScope === "SAME_ORIGIN_EXACT_CREATE_PATH" && list?.publishEntryPath === "/platform/post/create") ||
     (list?.publishEntryScope === "PLATFORM_EXACT_CREATE_ACTION_SLOT" && list?.publishEntryPath === null) ||
     (list?.publishEntryScope === "PLATFORM_VERIFIED_LIST_TOOLBAR" && list?.publishEntryPath === null));
}

// Round 9 (B1): list-read completeness, huizuo-list-read.v1 (defined in
// ./list-read.js). Built here so a signed WeChat bundle needs no new shared
// module. Additive evidence only: it never changes a found / duplicate /
// negative decision.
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
  if (/ORIGIN_DRIFT|ORIGIN_MISMATCH|ROUTE_INVALID/.test(code)) return "PAGE_CHANGED";
  if (/FRAME_MISSING|FRAME_AMBIGUOUS|DEFAULT_CONTEXT|MICROAPP_NOT_MOUNTED/.test(code)) return "AMBIGUOUS_PAGE";
  if (error?.name === "TimeoutError" || /TIMEOUT/.test(code) || /时限|timed out|timeout|deadline/i.test(message)) return "TIMEOUT";
  return "READ_FAILED";
}

// The WeChat post list (platform/post/list) exposes no list-end marker and no
// total count to this reader, so only a stable explicit-empty list proves the
// whole list was read. Stable non-target rows, and a latched match, cover the
// mounted rows only: LIST_NOT_EXHAUSTED.
function wechatListRead(list) {
  const method = "FULL_LIST";
  const itemsSeen = Number.isSafeInteger(list?.rowCount) ? list.rowCount : (Array.isArray(list?.rows) ? list.rows.length : 0);
  const matches = Array.isArray(list?.matches) ? list.matches.length : 0;
  const incomplete = (reason) => listReadRecord(false, method, itemsSeen, matches, reason);
  if (!list) return incomplete("READ_FAILED");
  if (list.loginBlocked === true) return incomplete("LOGIN_PROMPT");
  if (list.operatorBlocked === true) return incomplete("BLOCKED_UI");
  if (list.negativeProof === "BLOCKED") return incomplete("ACCOUNT_UNVERIFIED");
  if (list.readinessKnown !== true || list.listRootVerified !== true) return incomplete("AMBIGUOUS_PAGE");
  if (list.rowsTruncated === true) return incomplete("ROWS_TRUNCATED");
  if (list.rawVisibleRowCount !== itemsSeen) return incomplete("AMBIGUOUS_PAGE");
  switch (list.negativeProof) {
    case "EXPLICIT_EMPTY_STABLE":
      return listReadRecord(true, method, itemsSeen, matches);
    case "NON_TARGET_ROWS_STABLE":
    case "MATCH_LATCHED":
      return incomplete("LIST_NOT_EXHAUSTED");
    default:
      if (list.loadingOrErrorVisible === true) return incomplete("LIST_NOT_EXHAUSTED");
      if (list.rowsScopedToList !== true && list.emptyScopedToList !== true) return incomplete("AMBIGUOUS_PAGE");
      return incomplete("TIMEOUT");
  }
}

async function waitForStableListSnapshot(session, page, frame, expectedAccountId, workMatch, timing, deadline = Infinity, budget = null, reacquireFrame = null) {
  const intervalMs = Math.max(1_000, timing.pollMs);
  const timeoutMs = Math.min(20_000, Math.max(0, deadline - timing.now()));
  const localDeadline = Math.min(deadline, timing.now() + timeoutMs);
  const minimumStableSamples = 3;
  const minimumStableSpanMs = 2_000;
  const maxAttempts = Math.floor(timeoutMs / intervalMs) + 1;
  let latest = null;
  let priorNegativeSignature = null;
  let stableNegativeSamples = 0;
  let stableNegativeStartedAt = null;
  let frameReacquisitions = 0;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (Number.isFinite(deadline) && timing.now() >= deadline) break;
    let raw;
    try { const read = () => evaluateFrame(
      session,
      page,
      frame,
      "wechat.list.snapshot",
      WECHAT_LIST_SNAPSHOT_EXPRESSION,
      { accountId: expectedAccountId ?? null },
      { timeoutMs: Math.max(1, localDeadline - timing.now()) }
    ); raw = await (budget ? budget.run(read) : read()); } catch (error) {
      if (error?.code === "WECHAT_CONTENT_FRAME_MISSING" && reacquireFrame &&
          frameReacquisitions < 2 && timing.now() < localDeadline) {
        // A read-only management iframe may be replaced during initial mount.
        // Rebind only this owned page; no evidence crosses a frame generation.
        priorNegativeSignature = null;
        stableNegativeSamples = 0;
        stableNegativeStartedAt = null;
        frame = await reacquireFrame(Math.min(2_000, localDeadline - timing.now()));
        frameReacquisitions += 1;
      } else if (error?.code !== "WECHAT_MICROAPP_NOT_MOUNTED") throw error;
      raw = {};
    }
    latest = normalizeListSnapshot(raw, workMatch);
    if (timing.now() > localDeadline) break;

    if (latest.loginBlocked || latest.operatorBlocked) {
      return {
        ...latest, frame, inspectionComplete: true, negativeProof: "BLOCKED",
        sampleCount: attempt + 1, stableSpanMs: 0
      };
    }
    if (latest.matches.length > 0 && latest.readinessKnown && latest.listRootVerified && latest.rowsScopedToList) {
      return {
        ...latest, frame, inspectionComplete: true, negativeProof: "MATCH_LATCHED",
        sampleCount: attempt + 1, stableSpanMs: 0
      };
    }

    let negativeSignature = null;
    const completeRowCensus = latest.rowsTruncated === false && latest.rawVisibleRowCount === latest.rowCount;
    if (latest.readinessKnown && completeRowCensus && latest.listReady && latest.listRootVerified && latest.emptyScopedToList &&
        !latest.loadingOrErrorVisible && latest.emptyStateVisible && !latest.rowDomMounted && latest.rowCount === 0) {
      negativeSignature = "explicit-empty";
    } else if (latest.readinessKnown && completeRowCensus && latest.listReady && latest.listRootVerified && latest.rowsScopedToList &&
        !latest.loadingOrErrorVisible && !latest.emptyStateVisible && latest.rowDomMounted && latest.rowCount > 0) {
      negativeSignature = `stable-rows:${listRowsSignature(latest.rows)}`;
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
      stableNegativeStartedAt = timing.now();
    }

    if (negativeSignature !== null && stableNegativeSamples >= minimumStableSamples &&
        timing.now() - stableNegativeStartedAt >= minimumStableSpanMs) {
      const stableSpanMs = timing.now() - stableNegativeStartedAt;
      return {
        ...latest,
        frame,
        inspectionComplete: true,
        negativeProof: negativeSignature === "explicit-empty" ? "EXPLICIT_EMPTY_STABLE" : "NON_TARGET_ROWS_STABLE",
        sampleCount: stableNegativeSamples,
        stableSpanMs
      };
    }

    if (attempt === maxAttempts - 1 || timing.now() >= localDeadline) break;
    const sleep = () => timing.sleep(Math.min(intervalMs, Math.max(0, localDeadline - timing.now())));
    await (budget ? budget.run(sleep) : sleep());
  }

  try {
    fail(
      "WECHAT_MANAGEMENT_LIST_READ_UNCERTAIN",
      "视频号管理列表未形成稳定的行级或显式空列表证据",
      "UNCERTAIN"
    );
  } catch (error) {
    throw attachListRead(error, wechatListRead(latest && { ...latest, negativeProof: null }));
  }
}

async function inspectList(
  session,
  input,
  purpose,
  timing,
  inspectionPages = null,
  { mutation = false, reuse = null, deadline = Infinity, budget = null } = {}
) {
  const remainingMs = () => {
    const remaining = deadline - timing.now();
    if (remaining <= 0) fail("WECHAT_SUBMISSION_UNCONFIRMED", "视频号提交后核验已到总时限", "UNCERTAIN");
    return Number.isFinite(remaining) ? Math.max(1, Math.floor(remaining)) : undefined;
  };
  const mode = identityCheckMode(input);
  const checkIdentity = identityRequired(input, { mutation });
  const expectedAccountId = checkIdentity ? accountId(input.account ?? input.plan?.account) : null;
  const identityCache = budget && reuse instanceof Map ? reuse : null;
  const cachedIdentity = identityCache?.get(REUSED_INSPECTION_IDENTITY);
  const identity = checkIdentity
    ? cachedIdentity?.expectedAccountId === expectedAccountId
      ? cachedIdentity.identity
      : await inspectAccountIdentity(session, expectedAccountId, purpose, inspectionPages, { reuse, timeoutMs: remainingMs(), budget })
    : { page: null, loginBlocked: false, accountIdMatched: false };
  if (checkIdentity && identityCache && !cachedIdentity) {
    // Scoped only to this bounded post-submit inspection, never shared with
    // another operation. LIST session/permission checks still run every round.
    identityCache.set(REUSED_INSPECTION_IDENTITY, { expectedAccountId, identity });
  }
  if (checkIdentity && (identity.loginBlocked || !identity.accountIdMatched)) {
    return {
      page: identity.page,
      frame: null,
      accountIdMatched: identity.accountIdMatched,
      loginBlocked: identity.loginBlocked,
      operatorBlocked: false,
      inspectionComplete: true,
      negativeProof: "BLOCKED",
      rowCount: 0,
      rawVisibleRowCount: 0,
      rowsTruncated: false,
      listRootVerified: false,
      rowsScopedToList: false,
      emptyScopedToList: false,
      publishEntryVisible: false,
      publishEntryCandidateCount: 0,
      publishEntryDisabled: true,
      publishEntryScope: null,
      publishEntryPath: null,
      matches: [],
      accountVerified: identity.accountIdMatched,
      identityCheckMode: mode,
      identitySurfaceVisited: true,
      identityRequired: true
    };
  }
  const { page, observedUrl } = await openPage(session, { url: LIST_URL, purpose, exclusive: true, inspectionPages, reuse, timeoutMs: remainingMs(), budget });
  // LIST is always used for session/operator/duplicate evidence. Identity is
  // deliberately not parsed here: explicit creator-read already consumed its
  // one HOME check, while default and mutation flows are management-only.
  const readOuterAuth = () => waitForOuterAuthSurface(session, page, null, observedUrl, Math.min(5_000, remainingMs() ?? 5_000));
  const outerAuth = await (budget ? budget.run(readOuterAuth) : readOuterAuth());
  // An expired Channels session redirects to same-origin `/login.html`.  It
  // can briefly retain a stale micro-app iframe whose evaluation deliberately
  // throws, so detect the authoritative outer-page redirect before touching
  // any iframe.  This yields a normal blocked verification row instead of an
  // opaque READ_UNCERTAIN exception.
  if (outerAuth.loginBlocked) {
    return {
      page,
      frame: null,
      accountIdMatched: false,
      loginBlocked: true,
      operatorBlocked: false,
      inspectionComplete: true,
      negativeProof: "BLOCKED",
      rowCount: 0,
      rawVisibleRowCount: 0,
      rowsTruncated: false,
      listRootVerified: false,
      rowsScopedToList: false,
      emptyScopedToList: false,
      publishEntryVisible: false,
      publishEntryCandidateCount: 0,
      publishEntryDisabled: true,
      publishEntryScope: null,
      publishEntryPath: null,
      matches: [],
      accountVerified: false,
      identityCheckMode: mode,
      identitySurfaceVisited: checkIdentity,
      identityRequired: checkIdentity
    };
  }
  const readFrame = () => defaultFrame(session, page, { urlIncludes: LIST_FRAME_URL, purpose, timeoutMs: Math.min(45_000, remainingMs() ?? 45_000) });
  const frame = await (budget ? budget.run(readFrame) : readFrame());
  const snapshot = await waitForStableListSnapshot(
    session,
    page,
    frame,
    expectedAccountId,
    input.candidate?.workMatch ?? input.plan?.work_match,
    timing,
    deadline,
    budget,
    async timeoutMs => {
      // Never reacquire a compose/action frame or follow a navigated page.
      if (!inspectionPages?.includes(page) || typeof session.currentUrl !== "function" ||
          await session.currentUrl(page) !== LIST_URL) {
        fail("WECHAT_PAGE_ORIGIN_DRIFT", "视频号管理检查页在重新绑定前已漂移");
      }
      const read = () => defaultFrame(session, page, {
        urlIncludes: LIST_FRAME_URL, purpose: `${purpose}-list-read-rebind`, timeoutMs
      });
      return budget ? budget.run(read) : read();
    }
  );
  return {
    page,
    frame,
    ...snapshot,
    accountIdMatched: identity.accountIdMatched,
    accountVerified: identity.accountIdMatched,
    identityCheckMode: mode,
    identitySurfaceVisited: checkIdentity,
    identityRequired: checkIdentity
  };
}

function composeFrameUnavailable(error) {
  return error?.code === "WECHAT_CONTENT_FRAME_MISSING" ||
    error?.code === "WECHAT_DEFAULT_CONTEXT_MISSING";
}

async function tryCreateFrame(session, page, purpose, timeoutMs) {
  try {
    return await defaultFrame(session, page, {
      urlIncludes: CREATE_FRAME_URL,
      purpose,
      timeoutMs
    });
  } catch (error) {
    if (composeFrameUnavailable(error)) return null;
    throw error;
  }
}

function createFormReady(snapshot) {
  return snapshot?.microappNotMounted !== true && snapshot?.editableTitleFieldCount === 1 && snapshot?.editableDescriptionFieldCount === 1 &&
    snapshot?.videoFileInputCount === 1 && snapshot?.emptyVideoFileInputCount === 1;
}

async function waitForCreateForm(session, page, frame, timing) {
  const deadline = timing.now() + timing.composeFormTimeoutMs;
  const minimumStableSamples = 3;
  const minimumStableSpanMs = Math.min(
    2_000,
    Math.max(0, timing.composeFormTimeoutMs),
    Math.max(0, timing.pollMs * (minimumStableSamples - 1))
  );
  let currentFrame = frame;
  let snapshot = null;
  let stableSamples = 0;
  let stableStartedAt = null;
  let frameReacquireAttemptCount = 0;
  do {
    if (!currentFrame) {
      if (frameReacquireAttemptCount >= 3) break;
      const remainingMs = Math.max(0, deadline - timing.now());
      if (remainingMs === 0) break;
      frameReacquireAttemptCount += 1;
      currentFrame = await tryCreateFrame(
        session,
        page,
        `wechat-create-form-stability-reacquire-${frameReacquireAttemptCount}`,
        Math.min(2_000, remainingMs)
      );
      if (!currentFrame) {
        if (timing.now() >= deadline || frameReacquireAttemptCount >= 3) break;
        await timing.sleep(Math.min(timing.pollMs, Math.max(0, deadline - timing.now())));
        continue;
      }
    }
    try {
      snapshot = await evaluateFrame(
        session,
        page,
        currentFrame,
        "wechat.create.snapshot",
        WECHAT_CREATE_SNAPSHOT_EXPRESSION
      );
    } catch (error) {
      if (!composeFrameUnavailable(error)) throw error;
      // The old snapshot belongs to a detached browsing context and must not
      // override the current compose-surface counts in a failure receipt.
      snapshot = null;
      stableSamples = 0;
      stableStartedAt = null;
      currentFrame = null;
      continue;
    }
    if (snapshot?.loginBlocked === true || snapshot?.operatorBlocked === true) {
      return { frame: currentFrame, snapshot, stable: false };
    }
    // A sample that only completes after the bounded deadline cannot mint
    // readiness, even when its DOM counts look valid.
    if (timing.now() > deadline) break;
    if (createFormReady(snapshot)) {
      if (stableSamples === 0) stableStartedAt = timing.now();
      stableSamples += 1;
      if (stableSamples >= minimumStableSamples && timing.now() - stableStartedAt >= minimumStableSpanMs) {
        return { frame: currentFrame, snapshot, stable: true };
      }
    } else {
      stableSamples = 0;
      stableStartedAt = null;
    }
    if (timing.now() >= deadline) break;
    await timing.sleep(Math.min(timing.pollMs, Math.max(0, deadline - timing.now())));
  } while (timing.now() <= deadline);
  return { frame: currentFrame, snapshot, stable: false };
}

async function composeRecoveryDiagnostic(session, page, {
  stage,
  reloadCount,
  reopenCount,
  startedAt,
  timing,
  snapshot = null
}) {
  const inspect = sessionMethod(session, ["inspectWechatComposeSurface"], "inspectWechatComposeSurface");
  const surface = await inspect({ page }).catch(() => ({
    outer_path: "/unreadable",
    iframe_state: "UNREADABLE",
    iframe_paths: [],
    content_frame_count: -1,
    create_page_count: -1,
    host_owned_action_page_count: -1,
    file_input_count: -1,
    video_file_input_count: -1,
    title_field_count: -1,
    description_field_count: -1
  }));
  const snapshotInteger = (key, fallback) => Number.isInteger(snapshot?.[key]) ? snapshot[key] : fallback;
  return {
    schema_version: "wechat-compose-recovery-diagnostic.v1",
    stage,
    outer_path: surface.outer_path,
    iframe_state: surface.iframe_state,
    iframe_paths: surface.iframe_paths,
    content_frame_count: surface.content_frame_count,
    create_page_count: surface.create_page_count,
    host_owned_action_page_count: surface.host_owned_action_page_count,
    file_input_count: snapshotInteger("fileInputCount", surface.file_input_count),
    video_file_input_count: snapshotInteger("videoFileInputCount", surface.video_file_input_count),
    title_field_count: snapshotInteger("editableTitleFieldCount",
      snapshot?.hasTitleField === true ? 1 : (snapshot?.hasTitleField === false ? 0 : surface.title_field_count)),
    description_field_count: snapshotInteger("editableDescriptionFieldCount",
      snapshot?.hasDescriptionField === true ? 1 : (snapshot?.hasDescriptionField === false ? 0 : surface.description_field_count)),
    reload_count: reloadCount,
    reopen_count: reopenCount,
    recovery_count: reloadCount + reopenCount,
    elapsed_ms: Math.max(0, Math.floor(timing.now() - startedAt)),
    page_owned_by_host: true,
    upload_idempotency_consumed: false,
    effect_started: false
  };
}

async function closeOwnedActionPage(session, page) {
  if (!page || typeof session?.ownsActionPage !== "function" || session.ownsActionPage(page) !== true) return;
  const close = sessionMethod(session, ["closeActionPage"], "closeActionPage");
  await close(page);
}

async function reopenCreateFromVerifiedListEntry(session, page, purpose, timing) {
  try {
    const navigate = sessionMethod(session, ["navigateActionPage"], "navigateActionPage");
    await navigate({
      page,
      origin: WECHAT_CHANNELS_ORIGIN,
      url: LIST_URL,
      purpose: `${purpose}-list-recovery`
    });
    const outerAuth = await waitForOuterAuthSurface(session, page, null, LIST_URL);
    if (outerAuth.loginBlocked) fail("WECHAT_LOGIN_REQUIRED", "视频号助手会话在页面恢复时失效");
    const listFrame = await defaultFrame(session, page, {
      urlIncludes: LIST_FRAME_URL,
      purpose: `${purpose}-list-recovery`,
      timeoutMs: timing.composeFrameTimeoutMs
    });
    const list = await waitForStableListSnapshot(session, page, listFrame, null, null, timing);
    assertListAccess(list);
    const entryText = list.publishEntryText;
    if (!["发表", "发表视频", "发布视频", "发表作品", "发布作品"].includes(entryText)) {
      fail("WECHAT_OPERATOR_PERMISSION_REQUIRED", "视频号LIST页未形成唯一可绑定的发表入口文本");
    }
    const resolveEntry = sessionMethod(session, ["resolveUniqueTextClickable"], "resolveUniqueTextClickable");
    const clickEntry = sessionMethod(session, ["clickResolvedControl"], "clickResolvedControl");
    const resolved = await resolveEntry({
      page,
      frame: listFrame,
      text: entryText,
      selectorCandidates: wechatLookupParts(WX_PUBLISH_ENTRY_CANDIDATES) // Round 5 (B5): from the map
    });
    if (resolved?.candidateCount !== 1 || !resolved?.binding || resolved.visible !== true ||
        resolved.disabled !== false || resolved.textMatched !== true) {
      fail("WECHAT_OPERATOR_PERMISSION_REQUIRED", "视频号LIST页发表入口在恢复点击前不唯一或不可用");
    }
    if (!await clickEntry(resolved.binding, { expectedText: entryText })) {
      fail("WECHAT_EXPECTED_ACTION_MISSING", "视频号LIST页发表入口在原子点击前漂移");
    }
  } catch (error) {
    // LIST recovery only navigates the Host-owned page. No approved copy,
    // local file, upload idempotency key, or submit control has been touched.
    throw operationError(error, "WECHAT_COMPOSE_MICROAPP_NOT_MOUNTED", "DEFINITIVE_NOT_APPLIED");
  }
}

async function mountCreateMicroapp(session, page, purpose, timing) {
  const startedAt = timing.now();
  let reloadCount = 0;
  let reopenCount = 0;
  let frame = await tryCreateFrame(session, page, `${purpose}-initial`, timing.composeFrameTimeoutMs);
  if (frame) return { frame, reloadCount, reopenCount, startedAt };

  const reload = sessionMethod(session, ["reloadActionPage"], "reloadActionPage");
  reloadCount = 1;
  await reload({ page, origin: WECHAT_CHANNELS_ORIGIN, purpose: `${purpose}-reload` });
  const reloadedAuth = await waitForOuterAuthSurface(session, page, null, CREATE_URL);
  if (reloadedAuth.loginBlocked) fail("WECHAT_LOGIN_REQUIRED", "视频号助手会话在自有页刷新后失效");
  frame = await tryCreateFrame(session, page, `${purpose}-after-reload`, timing.composeFrameTimeoutMs);
  if (frame) return { frame, reloadCount, reopenCount, startedAt };

  reopenCount = 1;
  await reopenCreateFromVerifiedListEntry(session, page, purpose, timing);
  frame = await tryCreateFrame(session, page, `${purpose}-after-entry-reopen`, timing.composeFrameTimeoutMs);
  if (frame) return { frame, reloadCount, reopenCount, startedAt };

  const diagnostic = await composeRecoveryDiagnostic(session, page, {
    stage: "MICROAPP_MOUNT",
    reloadCount,
    reopenCount,
    startedAt,
    timing
  });
  failWithDiagnostic(
    "WECHAT_COMPOSE_MICROAPP_NOT_MOUNTED",
    "视频号发表微应用在有限恢复后仍未挂载；未开始输入、上传或提交",
    diagnostic
  );
}

async function inspectCreate(
  session,
  input,
  purpose,
  exclusive = true,
  inspectionPages = null,
  identityInspectionPages = inspectionPages,
  { mutation = false, timing } = {}
) {
  const checkIdentity = identityRequired(input, { mutation });
  const expectedAccountId = checkIdentity ? accountId(input.account ?? input.plan?.account) : null;
  const identity = checkIdentity
    ? await inspectAccountIdentity(session, expectedAccountId, purpose, identityInspectionPages)
    : { page: null, loginBlocked: false, accountIdMatched: false };
  if (checkIdentity && (identity.loginBlocked || !identity.accountIdMatched)) {
    return {
      page: identity.page,
      frame: null,
      snapshot: {
        loginBlocked: identity.loginBlocked,
        operatorBlocked: false,
        hasTitleField: false,
        hasDescriptionField: false
      },
      accountVerified: identity.accountIdMatched,
      identityRequired: true
    };
  }
  const opened = await openPage(session, { url: CREATE_URL, purpose, exclusive, inspectionPages });
  try {
    const outerAuth = await waitForOuterAuthSurface(session, opened.page, null, opened.observedUrl);
    if (outerAuth.loginBlocked) fail("WECHAT_LOGIN_REQUIRED", "视频号发表页尚未登录");
    const mounted = await mountCreateMicroapp(session, opened.page, purpose, timing);
    let stableForm = await waitForCreateForm(session, opened.page, mounted.frame, timing);
    if (stableForm.stable !== true && stableForm.snapshot?.microappNotMounted === true && mounted.reopenCount === 0) {
      // A URL-bearing iframe is not evidence of a mounted app. Re-enter once
      // through the verified LIST control, before any file or text mutation.
      mounted.reopenCount = 1;
      await reopenCreateFromVerifiedListEntry(session, opened.page, purpose, timing);
      const recoveredFrame = await tryCreateFrame(session, opened.page, `${purpose}-form-entry-reopen`, timing.composeFrameTimeoutMs);
      stableForm = await waitForCreateForm(session, opened.page, recoveredFrame, timing);
    }
    const snapshot = stableForm.snapshot;
    if (snapshot?.loginBlocked === true) fail("WECHAT_LOGIN_REQUIRED", "视频号发表微应用尚未登录");
    if (snapshot?.operatorBlocked === true) {
      fail("WECHAT_OPERATOR_PERMISSION_REQUIRED", "当前视频号账号没有发表运营权限");
    }
    if (stableForm.stable !== true || !createFormReady(snapshot)) {
      const diagnostic = await composeRecoveryDiagnostic(session, opened.page, {
        stage: "FORM_READY",
        reloadCount: mounted.reloadCount,
        reopenCount: mounted.reopenCount,
        startedAt: mounted.startedAt,
        timing,
        snapshot
      });
      failWithDiagnostic(
        "WECHAT_FORM_NOT_READY",
        "视频号发表微应用已挂载，但标题、描述或唯一空视频输入框未就绪",
        diagnostic
      );
    }
    return {
      page: opened.page,
      frame: stableForm.frame,
      snapshot,
      formStable: stableForm.stable === true,
      accountVerified: identity.accountIdMatched,
      identityRequired: checkIdentity,
      actionPageOwned: true,
      recovery: { reloadCount: mounted.reloadCount, reopenCount: mounted.reopenCount }
    };
  } catch (error) {
    await closeOwnedActionPage(session, opened.page).catch(() => {});
    throw error;
  }
}

function assertListAccess(list) {
  if (list.inspectionComplete !== true) {
    fail("WECHAT_MANAGEMENT_LIST_READ_UNCERTAIN", "视频号管理列表核验未完成", "UNCERTAIN");
  }
  if (list.loginBlocked) fail("WECHAT_LOGIN_REQUIRED", "视频号助手尚未登录");
  if (list.operatorBlocked) fail("WECHAT_OPERATOR_PERMISSION_REQUIRED", "当前视频号账号没有作品管理或发表运营权限");
  if (list.identityRequired === true && !list.accountVerified) fail("WECHAT_ACCOUNT_MISMATCH", "视频号页面未证明目标账号");
  if (!listOperatorCapabilityVerified(list)) {
    fail("WECHAT_OPERATOR_PERMISSION_REQUIRED", "视频号LIST页未形成唯一、可用且绑定CREATE的发表入口证据");
  }
}

function assertCreateAccess(created) {
  if (created.snapshot?.loginBlocked === true) fail("WECHAT_LOGIN_REQUIRED", "视频号发表页尚未登录");
  if (created.snapshot?.operatorBlocked === true) fail("WECHAT_OPERATOR_PERMISSION_REQUIRED", "当前视频号账号没有发表运营权限");
  if (created.identityRequired === true && !created.accountVerified) fail("WECHAT_ACCOUNT_MISMATCH", "视频号发表页未证明目标账号");
  if (created.formStable !== true || !createFormReady(created.snapshot)) {
    fail("WECHAT_FORM_NOT_READY", "视频号发表表单或唯一空视频输入框未就绪");
  }
}

function assertFreshDraft(snapshot) {
  if (snapshot?.draftResumeVisible === true || normalizeText(snapshot?.shortTitle) || normalizeText(snapshot?.description) || snapshot?.hasVideo === true || snapshot?.uploadBusy === true) {
    fail("WECHAT_NONEMPTY_DRAFT", "当前视频号发表页包含旧草稿或旧上传，禁止误发");
  }
}

function assertFields(snapshot, fields, checkTitleFeedback = true) {
  if (checkTitleFeedback && snapshot?.shortTitleCharacterError === true) {
    fail('WECHAT_SHORT_TITLE_CHARACTERS', '请修改视频号短标题，其中含有平台不支持的特殊字符。');
  }
  if (String(snapshot?.shortTitle ?? '').trim() !== fields.shortTitle || normalizeText(snapshot?.description) !== fields.description) {
    fail("WECHAT_FIELD_READBACK_MISMATCH", "视频号短标题/描述真实键入后未持久化", "UNCERTAIN");
  }
}

function operationRef(prefix, input) {
  const material = `${input.packageDigest}:${input.idempotencyKey}:${prefix}`;
  const suffix = createHash("sha256").update(material).digest("hex").slice(0, 24);
  const packagePart = String(input.packageDigest || "package").slice(0, 12).replace(SAFE_REF_PART, "_");
  return `wechat/${prefix}/${packagePart}/${suffix}`;
}

function optionalComposePageLifecycle(input) {
  const lifecycle = input?.composePageLifecycle;
  if (lifecycle === undefined || lifecycle === null) return null;
  if (typeof lifecycle !== "object" ||
      typeof lifecycle.recordOwned !== "function" ||
      typeof lifecycle.recordFileBound !== "function" ||
      typeof lifecycle.recordPrepared !== "function" ||
      typeof lifecycle.recordTerminal !== "function") {
    fail("WECHAT_COMPOSE_LIFECYCLE_INVALID", "视频号页面生命周期接口不完整");
  }
  if (!SAFE_RESUME_ID.test(input?.intentId ?? "") ||
      !SAFE_PACKAGE_ID.test(input?.packageId ?? "") ||
      input?.idempotencyKey !== `${input.intentId}:${WECHAT_CHANNELS_PLATFORM}:upload`) {
    fail("WECHAT_COMPOSE_LIFECYCLE_INVALID", "视频号页面生命周期缺少精确intent/package/upload操作绑定");
  }
  return lifecycle;
}

function safeDigest(value, label) {
  if (typeof value !== "string" || !HEX64.test(value)) {
    fail("WECHAT_RESUME_STATE_INVALID", `视频号恢复状态${label}不是SHA-256`);
  }
  return value;
}

function resumeCopyFieldsDigest(fields) {
  return digestText(JSON.stringify({
    short_title_sha256: digestText(fields.shortTitle),
    description_sha256: digestText(fields.description)
  }));
}

function resumeWorkMatchDigest(workMatch) {
  return digestText(JSON.stringify({
    mode: workMatch.mode,
    text_sha256: digestText(normalizeText(workMatch.text))
  }));
}

function expectedResumeFileBindingDigest(asset, mediaKind) {
  return digestText(JSON.stringify({
    mediaKind,
    selectedInputCount: 1,
    selectedFileCount: 1,
    observedName: basename(asset.path),
    observedSize: Number(asset.byteSize),
    observedSha256: asset.sha256,
    expectedName: basename(asset.path),
    expectedSize: Number(asset.byteSize),
    expectedSha256: asset.sha256
  }));
}

function previewBindingDigest(asset) {
  return digestText(JSON.stringify({schema_version:'wechat-same-origin-visible-blob-binding.v1',
    source_video_sha256:asset.sha256,source_video_size:Number(asset.byteSize)}));
}

function coverPixelBindingDigest(asset) {
  return digestText(JSON.stringify({schema_version:'wechat-cover-exact-source-rational-resample.v2',source_sha256:asset.sha256,source_size:asset.byteSize}));
}

function coverAppliedBindingDigest(asset,sourceCrop) {
  if(!HEX64.test(sourceCrop?.sha256??'') || typeof sourceCrop?.dataUrl!=='string' ||
      !sourceCrop.dataUrl.startsWith('data:image/png;base64,') ||
      bytesDigest(Buffer.from(sourceCrop.dataUrl.slice(22),'base64'))!==sourceCrop.sha256) {
    fail(WECHAT_COVER_PIXELS_UNVERIFIED,'已应用封面缺少Host验证的不可变裁剪图');
  }
  return digestText(JSON.stringify({schema_version:'wechat-applied-cover-jpeg70.v1',source_sha256:asset.sha256,
    source_size:asset.byteSize,source_crop_sha256:sourceCrop.sha256,algorithm:'canvas-jpeg-70'}));
}

async function coverCropProof(session,page,frame,asset,mode='CROP_PROOF',sourceCrop=null) {
  const bytes=await readFile(asset.path);
  if(bytes.length>8388608 || bytesDigest(bytes)!==asset.sha256) fail('WECHAT_SEALED_ASSET_DRIFT','封面像素核验输入漂移');
  const cachedCover=mode==='APPLIED_PROOF'&&typeof session.readWechatAppliedCoverResource==='function'?await session.readWechatAppliedCoverResource({page,frame}):null;
  return evaluateFrame(session,page,frame,'wechat.cover.exact-crop-proof',WECHAT_COVER_PREVIEW_DETAILS_EXPRESSION,
    {expectedSize:asset.byteSize,expectedSha256:asset.sha256,expectedDataUrl:'data:image/png;base64,'+bytes.toString('base64'),mode,cachedCover,sourceCrop});
}

async function assertAppliedCoverProof(session,page,frame,asset,sourceCrop,expectedDigest=null) {
  const bindingDigest=coverAppliedBindingDigest(asset,sourceCrop);
  const proof=await coverCropProof(session,page,frame,asset,'APPLIED_PROOF',sourceCrop);
  const entries=Array.isArray(proof?.details)?proof.details:[];
  // The private crop was already bound to the sealed source by Host evidence.
  // Require an exact browser JPEG replay, never a similarity threshold.
  const exact=entries.filter(item=>item.scaled_pixel_comparison==='EXACT_JPEG_70_REPLAY' &&
    item.scaled_pixel_algorithm==='canvas-jpeg-70' && item.source_crop_sha256===sourceCrop.sha256);
  if(proof?.verified!==true || typeof proof.previewSrc!=='string' || exact.length!==1) {
    fail(WECHAT_COVER_PIXELS_UNVERIFIED,'主封面未通过同任务裁剪图JPEG精确重放');
  }
  const digest=digestText(JSON.stringify([normalizeText(proof.previewSrc)]));
  if(expectedDigest!==null&&digest!==expectedDigest) fail('WECHAT_COMPOSE_COVER_PREVIEW_DRIFT','主封面来源在精确核验期间漂移');
  return {digest,bindingDigest};
}

function visibleCoverBindingDigest(asset,previewDigest) {
  return digestText(JSON.stringify({schema_version:'wechat-visible-cover.v1',expected_cover_sha256:asset.sha256,
    preview_sha256:previewDigest,cover_byte_identity_verified:false}));
}

async function assertVisibleAppliedCover(session,page,frame,asset,expectedDigest) {
  const snapshot=await evaluateFrame(session,page,frame,'wechat.create.snapshot',WECHAT_CREATE_SNAPSHOT_EXPRESSION);
  const digest=coverPreviewSourcesDigest(snapshot);
  if(snapshot?.coverDialogOpen!==false || snapshot?.coverApplied!==true || snapshot?.uploadReady!==true ||
      !digest || digest!==expectedDigest) fail('WECHAT_COMPOSE_COVER_PREVIEW_DRIFT','当前已应用封面预览缺失、弹窗未关闭或预览变化');
  return {digest,bindingDigest:visibleCoverBindingDigest(asset,digest)};
}

async function sealedPreviewBinding(session,page,frame,asset) {
  const proof=await evaluateFrame(session,page,frame,'wechat.video.preview',WECHAT_VIDEO_PREVIEW_EXPRESSION,
    {expectedSize:asset.byteSize,expectedSha256:asset.sha256});
  const verified=proof?.count===1 && proof?.sourceKind==='BLOB' && proof?.sha256Matched===true && proof?.reason==='SOURCE_BYTES_MATCHED';
  return {verified,digest:verified?previewBindingDigest(asset):null};
}

async function boundVisibleVideoPreview(session,page,frame,historicalDigest) {
  const proof=await evaluateFrame(session,page,frame,'wechat.video.preview',WECHAT_VIDEO_PREVIEW_EXPRESSION,{visibleOnly:true});
  const verified=HEX64.test(historicalDigest??'') && proof?.count===1 && proof?.reason==='VISIBLE_PREVIEW_READY' &&
    proof?.mediaError===false && proof?.readyState>=2 && proof?.durationMs>0 && proof?.width>0 && proof?.height>0;
  // The digest describes the already persisted file binding, not the current
  // platform transcode. Never mint a SOURCE_BYTES_MATCHED digest from pixels.
  return {verified,digest:verified?historicalDigest:null,verification_policy:'BOUND_VISIBLE_PREVIEW',current_preview_bytes_verified:false};
}

function assertExactPlainResumeState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("WECHAT_RESUME_STATE_INVALID", "视频号恢复状态必须是普通数据对象");
  }
  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Object.keys(value).length !== WECHAT_RESUME_STATE_KEYS.length ||
      !WECHAT_RESUME_STATE_KEYS.every((key) => Object.hasOwn(value, key)) ||
      Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value"))) {
    fail("WECHAT_RESUME_STATE_INVALID", "视频号恢复状态字段集合不精确");
  }
}

function assertExactFrozenPlainObject(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("WECHAT_COMPOSE_BINDING_INVALID", `视频号${label}必须是冻结的普通数据对象`);
  }
  const prototype = Object.getPrototypeOf(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if ((prototype !== Object.prototype && prototype !== null) ||
      Object.keys(value).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(value, key)) ||
      Object.values(descriptors).some((descriptor) => !Object.hasOwn(descriptor, "value")) ||
      !Object.isFrozen(value)) {
    fail("WECHAT_COMPOSE_BINDING_INVALID", `视频号${label}字段集合或不可变投影无效`);
  }
}

function resumeStateSha256(state) {
  const canonical = Object.fromEntries(
    Object.keys(state).sort().map((key) => [key, state[key]])
  );
  return digestText(`${JSON.stringify(canonical)}\n`);
}

function assertComposePageBinding(binding, { input, resumeState, sealed }) {
  assertExactFrozenPlainObject(binding, COMPOSE_PAGE_RESUME_BINDING_KEYS, "恢复绑定");
  assertExactFrozenPlainObject(binding.owner, COMPOSE_PAGE_RESUME_OWNER_KEYS, "恢复绑定owner");
  assertExactFrozenPlainObject(binding.state, COMPOSE_PAGE_RESUME_STATE_KEYS, "恢复绑定state");
  const owner = binding.owner;
  const bindingState = binding.state;
  if (binding.schema_version !== COMPOSE_PAGE_RESUME_BINDING_SCHEMA ||
      !SAFE_RESUME_ID.test(owner.intent_id ?? "") ||
      !SAFE_PACKAGE_ID.test(owner.package_id ?? "") ||
      !HEX64.test(owner.source_video_sha256 ?? "") ||
      owner.platform !== WECHAT_CHANNELS_PLATFORM ||
      !SAFE_TARGET_ID.test(owner.target_id ?? "") ||
      owner.origin !== WECHAT_CHANNELS_ORIGIN || owner.path !== "/platform/post/create" ||
      !SAFE_RESUME_ID.test(owner.upload_idempotency_key ?? "") ||
      bindingState.revision !== 2 || bindingState.state !== "PREPARED" ||
      !HEX64.test(bindingState.video_file_binding_sha256 ?? "") ||
      !HEX64.test(bindingState.resume_state_sha256 ?? "") ||
      bindingState.submit_attempt_count !== 0) {
    fail("WECHAT_COMPOSE_BINDING_INVALID", "视频号恢复绑定投影字段值无效");
  }
  const exact = {
    intent_id: resumeState.intent_id,
    package_id: resumeState.package_id,
    source_video_sha256: resumeState.video_sha256,
    platform: resumeState.platform,
    target_id: resumeState.target_id,
    origin: resumeState.origin,
    path: resumeState.path,
    upload_idempotency_key: resumeState.upload_idempotency_key
  };
  for (const [key, value] of Object.entries(exact)) {
    if (owner[key] !== value) {
      fail("WECHAT_COMPOSE_BINDING_DRIFT", `视频号恢复绑定owner.${key}与恢复状态不一致`);
    }
  }
  if (owner.intent_id !== input.intentId || owner.package_id !== input.packageId ||
      owner.source_video_sha256 !== sealed.video.sha256 ||
      owner.upload_idempotency_key !== input.idempotencyKey ||
      owner.upload_idempotency_key !== `${owner.intent_id}:${WECHAT_CHANNELS_PLATFORM}:upload` ||
      bindingState.video_file_binding_sha256 !== resumeState.video_file_binding_sha256 ||
      bindingState.resume_state_sha256 !== resumeStateSha256(resumeState)) {
    fail("WECHAT_COMPOSE_BINDING_DRIFT", "视频号恢复绑定与当前operation、密封视频或PREPARED摘要不一致");
  }
  return binding;
}

function makeWechatResumeState({
  descriptor,
  uploadRef,
  input,
  account,
  sealed,
  videoBindingDigest,
  coverBindingDigest,
  initialCoverPreviewDigest,
  selectedCoverPreviewDigest,
  coverPreviewDigest,
  boundSelfDraftIdentity,
  videoPreviewBound = false
}) {
  if (!descriptor || typeof descriptor !== "object" ||
      !SAFE_TARGET_ID.test(descriptor.target_id ?? "") ||
      descriptor.origin !== WECHAT_CHANNELS_ORIGIN || descriptor.path !== "/platform/post/create") {
    fail("WECHAT_RESUME_STATE_INVALID", "视频号恢复状态缺少精确操作页target绑定");
  }
  if (boundSelfDraftIdentity !== null && !SAFE_ROW_IDENTITY.test(boundSelfDraftIdentity)) {
    fail("WECHAT_RESUME_STATE_INVALID", "视频号恢复状态草稿行身份无效");
  }
  const state = {
    schema_version: input.retainVisibleAppliedCover ? WECHAT_CONFIRMED_RESUME_STATE_SCHEMA : input.finalizeAppliedCover ? WECHAT_APPLIED_RESUME_STATE_SCHEMA : input.finishExistingCover ? WECHAT_PIXEL_RESUME_STATE_SCHEMA : (input.resumeOwnedBinding || videoPreviewBound) ? WECHAT_PREVIEW_RESUME_STATE_SCHEMA : WECHAT_RESUME_STATE_SCHEMA,
    platform: WECHAT_CHANNELS_PLATFORM,
    intent_id: SAFE_RESUME_ID.test(input.intentId ?? "") ? input.intentId : null,
    package_id: SAFE_PACKAGE_ID.test(input.packageId ?? "") ? input.packageId : null,
    upload_idempotency_key: SAFE_RESUME_ID.test(input.idempotencyKey ?? "") ? input.idempotencyKey : null,
    target_id: descriptor.target_id,
    origin: WECHAT_CHANNELS_ORIGIN,
    path: "/platform/post/create",
    upload_ref: uploadRef,
    package_digest: input.packageDigest,
    account,
    identity_check_mode: identityCheckMode(input),
    direct_human_execution: input.directHumanExecution === true,
    aigc_disclosure: sealed.aigcDisclosure,
    aigc_disclosure_required: sealed.aigcDisclosureRequired,
    video_sha256: sealed.video.sha256,
    copy_sha256: sealed.copy.sha256,
    cover_sha256: sealed.portraitCover.sha256,
    copy_fields_sha256: resumeCopyFieldsDigest(sealed.fields),
    work_match_sha256: resumeWorkMatchDigest(input.plan.work_match),
    video_file_binding_sha256: videoBindingDigest,
    cover_file_binding_sha256: coverBindingDigest,
    initial_cover_preview_sha256: initialCoverPreviewDigest,
    selected_cover_preview_sha256: selectedCoverPreviewDigest,
    applied_cover_preview_sha256: coverPreviewDigest,
    bound_self_draft_identity: boundSelfDraftIdentity
  };
  assertExactPlainResumeState(state);
  for (const [key, value] of Object.entries(state)) {
    if (key.endsWith("_sha256") || key === "package_digest") safeDigest(value, key);
  }
  if (typeof uploadRef !== "string" || !/^wechat\/upload\/[A-Za-z0-9._-]+\/[a-f0-9]{24}$/u.test(uploadRef) ||
      typeof account !== "string" || !SAFE_ACCOUNT_ID.test(account) ||
      !(state.intent_id === null || SAFE_RESUME_ID.test(state.intent_id)) ||
      !(state.package_id === null || SAFE_PACKAGE_ID.test(state.package_id)) ||
      !(state.upload_idempotency_key === null || SAFE_RESUME_ID.test(state.upload_idempotency_key))) {
    fail("WECHAT_RESUME_STATE_INVALID", "视频号恢复状态upload_ref或账号绑定无效");
  }
  return Object.freeze(state);
}

function assertWechatResumeState(state, { input, account, sealed }) {
  assertExactPlainResumeState(state);
  if (![WECHAT_RESUME_STATE_SCHEMA,WECHAT_PREVIEW_RESUME_STATE_SCHEMA,WECHAT_PIXEL_RESUME_STATE_SCHEMA,WECHAT_APPLIED_RESUME_STATE_SCHEMA,WECHAT_VISIBLE_RESUME_STATE_SCHEMA,WECHAT_CONFIRMED_RESUME_STATE_SCHEMA].includes(state.schema_version) ||
      state.platform !== WECHAT_CHANNELS_PLATFORM ||
      !SAFE_RESUME_ID.test(state.intent_id ?? "") ||
      !SAFE_PACKAGE_ID.test(state.package_id ?? "") ||
      !SAFE_RESUME_ID.test(state.upload_idempotency_key ?? "") ||
      !SAFE_TARGET_ID.test(state.target_id ?? "") ||
      state.origin !== WECHAT_CHANNELS_ORIGIN || state.path !== "/platform/post/create" ||
      typeof state.upload_ref !== "string" || !/^wechat\/upload\/[A-Za-z0-9._-]+\/[a-f0-9]{24}$/u.test(state.upload_ref) ||
      typeof state.account !== "string" || !SAFE_ACCOUNT_ID.test(state.account) ||
      !Object.values(CREATOR_IDENTITY_CHECK_MODES).includes(state.identity_check_mode) ||
      typeof state.direct_human_execution !== "boolean" ||
      !["PLATFORM_UI_REQUIRED", "NOT_APPLICABLE_REAL_FOOTAGE"].includes(state.aigc_disclosure) ||
      typeof state.aigc_disclosure_required !== "boolean" ||
      !(state.bound_self_draft_identity === null || SAFE_ROW_IDENTITY.test(state.bound_self_draft_identity))) {
    fail("WECHAT_RESUME_STATE_INVALID", "视频号恢复状态包含无效固定字段");
  }
  for (const [key, value] of Object.entries(state)) {
    if (key.endsWith("_sha256") || key === "package_digest") safeDigest(value, key);
  }
  const exact = {
    platform: WECHAT_CHANNELS_PLATFORM,
    intent_id: input.intentId,
    package_id: input.packageId,
    upload_idempotency_key: input.idempotencyKey,
    package_digest: input.packageDigest,
    account,
    identity_check_mode: identityCheckMode(input),
    direct_human_execution: input.directHumanExecution === true,
    aigc_disclosure: sealed.aigcDisclosure,
    aigc_disclosure_required: sealed.aigcDisclosureRequired,
    video_sha256: sealed.video.sha256,
    copy_sha256: sealed.copy.sha256,
    cover_sha256: sealed.portraitCover.sha256,
    copy_fields_sha256: resumeCopyFieldsDigest(sealed.fields),
    work_match_sha256: resumeWorkMatchDigest(input.plan.work_match),
    video_file_binding_sha256: state.direct_human_execution && HEX64.test(state.video_file_binding_sha256??'')
      ? state.video_file_binding_sha256 : state.schema_version!==WECHAT_RESUME_STATE_SCHEMA
      ? previewBindingDigest(sealed.video) : expectedResumeFileBindingDigest(sealed.video, "video"),
    cover_file_binding_sha256: [WECHAT_VISIBLE_RESUME_STATE_SCHEMA,WECHAT_CONFIRMED_RESUME_STATE_SCHEMA].includes(state.schema_version) ? visibleCoverBindingDigest(sealed.portraitCover,state.applied_cover_preview_sha256) : state.schema_version===WECHAT_APPLIED_RESUME_STATE_SCHEMA ? coverAppliedBindingDigest(sealed.portraitCover,input.sourceCrop) : state.schema_version===WECHAT_PIXEL_RESUME_STATE_SCHEMA ? coverPixelBindingDigest(sealed.portraitCover) : expectedResumeFileBindingDigest(sealed.portraitCover, "image")
  };
  for (const [key, value] of Object.entries(exact)) {
    if (state[key] !== value) fail("WECHAT_RESUME_STATE_DRIFT", `视频号恢复状态${key}与当前密封输入不一致`);
  }
  if (state.selected_cover_preview_sha256 !== state.applied_cover_preview_sha256 ||
      ([WECHAT_APPLIED_RESUME_STATE_SCHEMA,WECHAT_VISIBLE_RESUME_STATE_SCHEMA].includes(state.schema_version)
        ? state.initial_cover_preview_sha256 !== state.applied_cover_preview_sha256
        : state.initial_cover_preview_sha256 === state.applied_cover_preview_sha256)) {
    fail("WECHAT_RESUME_STATE_DRIFT", "视频号恢复状态封面预览摘要关系已漂移");
  }
  return state;
}

/**
 * Creates the WeChat Channels portion of the governed adapter.
 *
 * The injected Host session owns browser/CDP connection and credential state.
 * It must expose getPage, origin, getDefaultFrameContext,
 * evaluateDefaultFrame, visibleText, typeText, setFrameFileInputFiles and
 * clickText.  All file inputs are resolved inside iframe[name=content]'s
 * default CDP execution context; the driver never imports Playwright or reads
 * cookies itself.
 */
export function createWechatChannelsDriver({ session, clock } = {}) {
  if (!session || typeof session !== "object") fail("WECHAT_SESSION_REQUIRED", "视频号适配器缺少Host CDP session");
  const timing = createClock(clock);
  const usedUploads = new Set();
  const inFlightUploads = new Set();
  const usedContinuations = new Set();
  const usedSubmits = new Set();
  const pending = new Map();

  async function withIndependentInspection(purpose, inspect, { budget = null } = {}) {
    const openInspection = sessionMethod(session, ["newInspectionPage"], "newInspectionPage");
    const closeInspection = sessionMethod(session, ["closeInspectionPage"], "closeInspectionPage");
    void openInspection;
    const pages = [];
    let result;
    let primaryError = null;
    try {
      result = await (budget ? budget.run(() => inspect(pages)) : inspect(pages));
    } catch (error) {
      primaryError = error;
    }
    budget?.stop();
    let closeError = null;
    for (const page of pages.reverse()) {
      try { await (budget ? closeInspectionBounded(session, page) : closeInspection(page)); }
      catch (error) { closeError ??= error; }
    }
    if (primaryError) throw primaryError;
    if (closeError) fail("WECHAT_INSPECTION_CLOSE_FAILED", `${purpose}的独立只读检查页未能完整关闭`);
    return result;
  }

  async function inspectCreatorOnIndependentPages(input, purpose, { mutation = false } = {}) {
    return withIndependentInspection(purpose, async (inspectionPages) => {
      const list = await inspectList(session, input, `${purpose}-list`, timing, inspectionPages, { mutation });
      return {
        list,
        accountVerified: list.accountVerified === true,
        sessionVerified: list.loginBlocked !== true,
        operatorVerified: listOperatorCapabilityVerified(list)
      };
    });
  }

  async function inspectListOnIndependentPages(input, purpose, { mutation = false } = {}) {
    return withIndependentInspection(purpose, async (inspectionPages) => {
      const list=await inspectList(session, input, purpose, timing, inspectionPages, { mutation });
      const target = input.locateWorkDraft;
      if (target && SAFE_ROW_IDENTITY.test(target.id) && typeof target.check === 'function' && list.accountVerified &&
          !list.loginBlocked && !list.operatorBlocked && list.listRootVerified && list.rowsScopedToList &&
          list.matches.length === 1 && stableWechatRowIdentity(list.matches[0]) === target.id && list.matches[0].status === 'DRAFT') {
        await target.check();
        const frame = list.page.frame({ name:'content' });
        if (frame && new URL(frame.url()).origin === WECHAT_CHANNELS_ORIGIN && new URL(frame.url()).pathname === LIST_FRAME_URL) {
          // Reveal only the already matched row. This does not click an edit or publish control.
          const revealed = await frame.evaluate(id => {
            const rows = [...document.querySelectorAll('[data-id],[id]')].filter(node => node.getAttribute('data-id') === id || node.id === id);
            if (rows.length !== 1) return false;
            rows[0].scrollIntoView({block:'center'});
            return true;
          }, target.id);
          if (revealed && inspectionPages.includes(list.page)) {
            await target.check();
            await list.page.bringToFront();
            inspectionPages.splice(inspectionPages.indexOf(list.page),1);
            list.originalDraftLocated = true;
          }
        }
      }
      // Only an explicit read-only status inspection gets pixels, while the
      // independent management page is still owned and open. Submit polling
      // and ordinary creator gates must not acquire diagnostic screenshots.
      if(input.diagnosticRead===true && !mutation && (!identityRequired(input) || list.accountVerified===true) &&
        list.loginBlocked===false && list.listRootVerified===true && list.rowsScopedToList===true &&
        typeof session.screenshotEvidence==='function') {
        try { list.managementScreenshot=await session.screenshotEvidence(list.page,'wechat-management-status-read'); }
        catch { list.managementScreenshot=null; }
        if(list.matches?.length===1 && list.rowsTruncated===false && list.rawVisibleRowCount===list.rowCount) {
          try { list.targetControls=await evaluateFrame(session,list.page,list.frame,'wechat.management.target-controls',
            WECHAT_MANAGEMENT_TARGET_CONTROLS_EXPRESSION,{expectedRowText:list.matches[0].text}); }
          catch { list.targetControls={status:'READ_UNCERTAIN',controls:[]}; }
          if(input.inspectVisibility===true&&list.targetControls?.status==='BOUND_ROW_INSPECTED') {
            let opened=null;
            try {
              const args={expectedRowText:list.matches[0].text,expectedAccountId:input.account??input.plan?.account};
              const beforeOpen=()=>evaluateFrame(session,list.page,list.frame,'wechat.management.visibility-read',WECHAT_VISIBILITY_READ_EXPRESSION,{...args,mode:'READ'});
              const canOpen=read=>read?.status==='DIALOG_NOT_UNIQUE'&&read.dialog_count===0&&read.permission_panel_count===0;
              const prior=await beforeOpen();
              if(!canOpen(prior)){list.visibilityRead={...prior,ui_inspection_click_attempted:false};return list;}
              const hover=typeof session.hoverWechatManagementVisibility==='function'
                ?await session.hoverWechatManagementVisibility({page:list.page,frame:list.frame,...args})
                :{status:'HOVER_CAPABILITY_UNAVAILABLE',hover_attempted:false};
              list.visibilityRead={status:'READ_UNCERTAIN',hover_status:hover.status,hover_attempted:hover.hover_attempted,
                hover_phase:hover.hover_phase??null,hover_candidate_count:hover.candidate_count??null,
                hover_raw_candidate_count:hover.raw_candidate_count??null,hover_candidates:hover.candidates??[],hover_points:hover.hover_points??[]};
              if(hover.status!=='HOVER_REQUESTED')return list;
              await timing.sleep(500);
              const fresh=await beforeOpen();
              if(!canOpen(fresh)){list.visibilityRead={...fresh,ui_inspection_click_attempted:false};return list;}
              opened=typeof session.openWechatManagementVisibility==='function'
                ?await session.openWechatManagementVisibility({page:list.page,frame:list.frame,...args})
                :await evaluateFrame(session,list.page,list.frame,'wechat.management.visibility-open',WECHAT_VISIBILITY_READ_EXPRESSION,{...args,mode:'OPEN'});
              list.visibilityRead={...opened,hover_status:hover.status,hover_attempted:hover.hover_attempted,hover_points:hover.hover_points??[]};
              if(opened?.status==='OPEN_REQUESTED') {
                for(let attempt=0;attempt<6;attempt++) {
                  await timing.sleep(500);
                  const observed=await evaluateFrame(session,list.page,list.frame,'wechat.management.visibility-read',WECHAT_VISIBILITY_READ_EXPRESSION,{...args,mode:'READ',openedForRow:true});
                  list.visibilityRead={...observed,ui_inspection_click_attempted:true,hover_status:hover.status,hover_attempted:hover.hover_attempted,hover_points:hover.hover_points??[]};
                  if(observed?.status==='VISIBILITY_DIALOG_READ' && observed.screenshot_safe===true) {
                    list.visibilityScreenshot=await session.screenshotEvidence(list.page,'wechat-management-visibility-read');
                    list.visibilityRead.screenshot_stage='AFTER_OPTIONAL_PANEL_OPEN';
                    break;
                  }
                  if(attempt===5&&observed?.screenshot_safe===true) {
                    list.visibilityScreenshot=await session.screenshotEvidence(list.page,'wechat-management-visibility-diagnostic');
                    list.visibilityRead.screenshot_stage='AFTER_OPTIONAL_PANEL_OPEN';
                  }
                  if(!['DIALOG_NOT_UNIQUE','DIALOG_NOT_VERIFIED'].includes(observed?.status))break;
                }
              }
            }catch{list.visibilityRead={status:'READ_UNCERTAIN',ui_inspection_click_attempted:opened?.status==='OPEN_REQUESTED'?true:null};}
          }
        }
      }
      return list;
    });
  }

  async function inspectCreateWithIndependentIdentity(input, purpose, exclusive = true) {
    return withIndependentInspection(purpose, (inspectionPages) =>
      inspectCreate(session, input, purpose, exclusive, null, inspectionPages, { mutation: true, timing }));
  }

  async function readAccountIdentity(input) {
    assertWechatInput(input, "readAccountIdentity");
    if (identityCheckMode(input) !== CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE) {
      fail("WECHAT_EXPLICIT_IDENTITY_CHECK_REQUIRED", "视频号独立账号核检只接受显式单次模式");
    }
    const expectedAccountId = accountId(input.account);
    return withIndependentInspection("wechat-account-identity-list", async (inspectionPages) => {
      const { page, observedUrl } = await openPage(session, {
        url: LIST_URL,
        purpose: "wechat-account-identity-list",
        exclusive: true,
        inspectionPages
      });
      // Standalone identity diagnostics are intentionally restricted to the
      // management surface. If its outer header cannot prove the stable ID,
      // the result is a fail-closed mismatch; HOME is never opened as fallback.
      const outerAuth = await waitForOuterAuthSurface(session, page, expectedAccountId, observedUrl);
      const sessionVerified = outerAuth.loginBlocked !== true;
      const accountVerified = sessionVerified && outerAuth.accountMatched === true;
      return {
        origin: WECHAT_CHANNELS_ORIGIN,
        account: input.account,
        accountVerified,
        sessionVerified,
        evidence: {
          kind: "wechat-channels-management-identity.v1",
          identity_check_mode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE,
          identity_check_performed: true,
          identity_surface_visited: true,
          identity_surface: "LIST_OUTER_MANAGEMENT_HEADER",
          expected_account_id: expectedAccountId,
          observed_account_id: accountVerified ? expectedAccountId : null,
          account_id_matched: accountVerified,
          login_blocked: !sessionVerified,
          management_path: "/platform/post/list",
          home_visited: false
        }
      };
    });
  }

  /**
   * Read-only census of the signed-in account's management list, with no work to match. It opens the management list
   * on an inspection page of its own, verifies the expected account once, and waits for the same stable-list evidence
   * as every other list read. It never opens a compose page, signs in, clicks a row control, or writes anything.
   * @param {{platform: string, origin: string, account: string, identityCheckMode: string}} input The expected stable
   *   account ID and the explicit single-use identity check.
   * @returns {Promise<object>} Account and login state, the rows with their visible status, and whether the list was
   *   read completely. An empty list is complete only with explicit empty-list evidence.
   */
  async function readAccountManagement(input) {
    assertWechatInput(input, "readAccountManagement");
    if (identityCheckMode(input) !== CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE) {
      fail("WECHAT_EXPLICIT_IDENTITY_CHECK_REQUIRED", "视频号账号管理页查阅只接受显式单次账号核检");
    }
    const expectedAccountId = accountId(input.account);
    let list;
    try {
      list = await inspectListOnIndependentPages({ platform: input.platform, origin: input.origin, account: input.account,
        identityCheckMode: input.identityCheckMode }, "wechat-account-management-read");
    } catch (error) {
      throw attachListRead(error, listReadRecord(false, "FULL_LIST", 0, 0, readFailureReason(error)));
    }
    const sessionVerified = list.loginBlocked !== true;
    const accountVerified = sessionVerified && list.accountVerified === true;
    const listRead = wechatListRead(list);
    const rows = accountVerified ? (list.rows ?? []) : [];
    return {
      origin: WECHAT_CHANNELS_ORIGIN,
      account: input.account,
      accountVerified,
      sessionVerified,
      loginState: !sessionVerified ? "LOGIN_REQUIRED" : accountVerified ? "SIGNED_IN" : "ACCOUNT_MISMATCH",
      observedAt: new Date(timing.now()).toISOString(),
      // Exhaustive only for an explicit empty list. A stable non-empty list proves the visible rows, not the rows behind
      // further paging.
      listComplete: accountVerified && listRead.complete === true,
      visibleRowsComplete: accountVerified && list.inspectionComplete === true && list.listRootVerified === true &&
        list.rowsTruncated === false && list.rawVisibleRowCount === list.rowCount &&
        ["EXPLICIT_EMPTY_STABLE", "NON_TARGET_ROWS_STABLE"].includes(list.negativeProof),
      rows: rows.map((row) => ({
        row_identity: stableWechatRowIdentity(row), text: row.text.slice(0, 500), text_truncated: row.text.length > 500,
        digest: row.digest, status: row.status,
        published_at_text: row.publishedAtEvidenceValid === true ? row.publishedAtText : null,
        thumbnail_present: row.thumbnailPresent === true,
      })),
      evidence: {
        kind: "wechat-channels-account-management.v1",
        identity_check_mode: CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE,
        identity_surface_visited: list.identitySurfaceVisited === true,
        expected_account_id: expectedAccountId,
        observed_account_id: accountVerified ? expectedAccountId : null,
        account_id_matched: accountVerified,
        login_blocked: !sessionVerified,
        management_path: "/platform/post/list",
        management_row_count: accountVerified ? list.rowCount : 0,
        raw_visible_row_count: accountVerified ? list.rawVisibleRowCount : null,
        rows_truncated: list.rowsTruncated === true,
        management_negative_proof: list.negativeProof ?? null,
        management_proof_samples: list.sampleCount ?? 0,
        management_proof_span_ms: list.stableSpanMs ?? 0,
        list_root_verified: list.listRootVerified === true,
        rows_scoped_to_list: list.rowsScopedToList === true,
        empty_scoped_to_list: list.emptyScopedToList === true,
        list_read: listRead,
        compose_visited: false,
        external_writes_performed: false,
      },
    };
  }

  async function readCreator(input) {
    assertWechatInput(input, "readCreator");
    let list;
    try { list = await inspectListOnIndependentPages(input, "wechat-creator-read-list"); }
    catch (error) {
      // Round 9 (B1): a read that throws never proves absence.
      throw attachListRead(error, listReadRecord(false, "FULL_LIST", 0, 0, readFailureReason(error)));
    }
    const mode = identityCheckMode(input);
    const modern = mode !== CREATOR_IDENTITY_CHECK_MODES.LEGACY_REQUIRED;
    const expectedAccountId = mode === CREATOR_IDENTITY_CHECK_MODES.SKIPPED_BY_DEFAULT
      ? null
      : accountId(input.account);
    const accountVerified = list.accountVerified === true;
    const sessionVerified = !list.loginBlocked;
    const operatorVerified = sessionVerified && listOperatorCapabilityVerified(list);
    const duplicateFound = list.matches.length > 0;
    return {
      origin: WECHAT_CHANNELS_ORIGIN,
      account: input.account,
      accountVerified,
      sessionVerified,
      operatorVerified,
      duplicateFound,
      evidence: {
        kind: "wechat-channels-cdp-dom-v1",
        ...(input.locateWorkDraft ? { original_draft_located:list.originalDraftLocated === true } : {}),
        expected_account_id: expectedAccountId,
        observed_account_id: accountVerified ? expectedAccountId : null,
        account_id_matched: accountVerified,
        ...(modern ? {
          identity_check_mode: mode,
          identity_check_performed: mode === CREATOR_IDENTITY_CHECK_MODES.EXPLICIT_SINGLE_USE,
          identity_surface_visited: list.identitySurfaceVisited === true
        } : {}),
        iframe_name: "content",
        default_execution_context: true,
        management_row_count: list.rowCount,
        raw_visible_row_count: list.rawVisibleRowCount,
        rows_truncated: list.rowsTruncated,
        management_negative_proof: duplicateFound ? null : list.negativeProof,
        management_duplicate_proof: duplicateFound ? "MATCH_LATCHED" : null,
        management_proof_samples: list.sampleCount ?? 0,
        management_proof_span_ms: list.stableSpanMs ?? 0,
        list_root_verified: list.listRootVerified === true,
        rows_scoped_to_list: list.rowsScopedToList === true,
        empty_scoped_to_list: list.emptyScopedToList === true,
        duplicate_row_digests: list.matches.map((row) => ({ digest: row.digest, status: row.status })),
        ...(input.diagnosticRead===true ? {
          // Round 5 (B3): the one matched row's text, for the canary's copy read-back (diagnostic read only; never a proof).
          management_row_text: list.matches.length === 1 ? String(list.matches[0].text ?? "").slice(0, 1200) : null,
          management_visible_evidence: visibleWechatManagementEvidence(list, input, timing.now(), Number.isFinite(input.candidate?.submittedAt) ? input.candidate.submittedAt : null),
          management_row_identity: list.matches.length === 1 && stableWechatRowIdentity(list.matches[0])
            ? `key:${stableWechatRowIdentity(list.matches[0])}` : null,
          management_row_samples:(list.rows??[]).slice(0,5).map(row=>({
            row_identity:stableWechatRowIdentity(row),text:row.text.slice(0,500),
            text_truncated:row.text.length>500,digest:row.digest,status:row.status,
            published_at_text:row.publishedAtEvidenceValid===true?row.publishedAtText:null,
            thumbnail_present:row.thumbnailPresent===true,
          })),
          management_match_samples:(list.matches??[]).slice(0,5).map(row=>({
            row_identity:stableWechatRowIdentity(row),text:row.text.slice(0,500),
            text_truncated:row.text.length>500,digest:row.digest,status:row.status,
            published_at_text:row.publishedAtEvidenceValid===true?row.publishedAtText:null,
            thumbnail_present:row.thumbnailPresent===true,match_evidence:row.matchEvidence??null,
          })),
          management_screenshot_evidence:list.managementScreenshot??null,
          management_target_controls:list.targetControls??null,
          ...(input.inspectVisibility===true?{visibility_read:list.visibilityRead??{status:'TARGET_NOT_UNIQUE'},visibility_screenshot_evidence:list.visibilityScreenshot??null}:{}),
        } : {}),
        login_blocked: !sessionVerified,
        operator_blocked: list.operatorBlocked === true,
        publish_entry_visible: list.publishEntryVisible === true,
        publish_entry_candidate_count: list.publishEntryCandidateCount,
        publish_entry_disabled: list.publishEntryDisabled === true,
        publish_entry_scope: list.publishEntryScope,
        publish_entry_path: list.publishEntryPath,
        // Round 9 (B1): whether "not found" here means "not there" (see wechatListRead).
        list_read: wechatListRead(list)
      }
    };
  }

  const ownedContinuationKey=Symbol('owned-continuation');
  async function upload(input, continuationKey=null) {
    assertPublicationModeImplemented(WECHAT_CHANNELS_PLATFORM, input?.plan);
    assertWechatInput(input, "upload");
    if(input.resumeOwnedBinding && continuationKey!==ownedContinuationKey) fail('WECHAT_COMPOSE_BINDING_INVALID','原页继续只能由独立Host入口调用');
    const directHumanExecution = input.directHumanExecution === true;
    const composePageLifecycle = optionalComposePageLifecycle(input);
    if (typeof input.idempotencyKey !== "string" || !input.idempotencyKey) fail("WECHAT_IDEMPOTENCY_KEY_REQUIRED", "upload缺少Host操作键");
    const isOwnedContinuation = continuationKey === ownedContinuationKey && Boolean(input.resumeOwnedBinding);
    const continuationOperationKey = isOwnedContinuation ? JSON.stringify([
      input.idempotencyKey, input.resumeOwnedBinding.state?.state,
      input.copyRevision ? 'COPY_REVISION' : input.selectFirstCoverInOpenDialog === true ? 'FIRST_COVER' : input.finalizeAppliedCover === true ? 'APPLIED' : input.finishExistingCover === true
        ? (input.confirmExistingCoverOnly === true ? 'CONFIRM' : 'FINISH') : input.coverContinuationVerified === true ? 'COVER' : 'FIELDS'
    ]) : null;
    // Retain the original upload claim. A Host-bound continuation has no video
    // file-selection branch and must pass the exact owner/state/CAS checks below.
    if ((!isOwnedContinuation && usedUploads.has(input.idempotencyKey)) || inFlightUploads.has(input.idempotencyKey) ||
        (isOwnedContinuation && usedContinuations.has(continuationOperationKey))) {
      fail("WECHAT_UPLOAD_ALREADY_ATTEMPTED", "同一授权的视频号上传已尝试或正在执行，禁止并发/自动重试");
    }
    inFlightUploads.add(input.idempotencyKey);
    let effectStarted = isOwnedContinuation;
    try {
    const accountClaimKey = claimedAccount(input);
    const sealed = await loadSealedPackage(input);
    if (sealed.scheduleText !== null && isOwnedContinuation) fail("WECHAT_SCHEDULE_RESUME_UNSUPPORTED", "视频号定时发表不支持原页续接；请重新准备");
    const listInput = { ...input, account: input.plan?.account, candidate: { workMatch: input.plan?.work_match } };
    const list = await inspectListOnIndependentPages(listInput, "wechat-upload-dedupe", { mutation: true });
    assertListAccess(list);
    if (list.matches.length > 0) {
      fail("WECHAT_DUPLICATE_WORK_FOUND", "视频号管理页已存在匹配作品/草稿，禁止重复上传");
    }
    const baselineMatchingRowIdentities = list.matches.map(stableWechatRowIdentity).filter(Boolean);

    const resumingOwned = Boolean(input.resumeOwnedBinding);
    let finalizeApplied=resumingOwned && input.finalizeAppliedCover===true;
    let finishExisting=resumingOwned && input.finishExistingCover===true;
    // Visible readiness alone is also true for the platform's default frame.
    if((finalizeApplied || input.retainVisibleAppliedCover===true) && !input.sourceCrop)
      fail('WECHAT_COVER_PERSISTED_PROOF_REQUIRED','恢复已应用封面需要原任务持久裁剪证据');
    let retainVisibleApplied=false;
    const firstCover=resumingOwned && input.selectFirstCoverInOpenDialog===true;
    if(firstCover && (typeof input.beforeBoundComposeMutation!=='function' || finishExisting || finalizeApplied || input.coverContinuationVerified===true))
      fail('WECHAT_COMPOSE_BINDING_INVALID','首次选图需要独立的持久消费边界');
    const copyRevision=resumingOwned && input.copyRevision;
    let copyFieldsComplete=false;
    if(copyRevision && (typeof input.beforeBoundComposeMutation!=='function' || firstCover || finishExisting || finalizeApplied || input.coverContinuationVerified===true ||
      copyRevision.proof?.schema_version!=='baishang-bound-copy-revision.v1' || copyRevision.proof.platform!==WECHAT_CHANNELS_PLATFORM ||
      copyRevision.proof.intent_id!==input.intentId || copyRevision.proof.source_video_sha256!==sealed.video.sha256 ||
      copyRevision.proof.original_revision!==1 || copyRevision.proof.original_video_binding_sha256!==input.resumeOwnedBinding.state.video_file_binding_sha256 ||
      typeof copyRevision.oldFields?.shortTitle!=='string' || typeof copyRevision.oldFields?.description!=='string'))
      fail('WECHAT_COMPOSE_BINDING_INVALID','文案修订必须绑定原字段、视频及一次持久变更边界');
    const coverOnly=resumingOwned && (firstCover || input.coverContinuationVerified===true || finishExisting || finalizeApplied);
    let created;
    if (resumingOwned) {
      const binding=input.resumeOwnedBinding;
      assertExactFrozenPlainObject(binding,COMPOSE_PAGE_RESUME_BINDING_KEYS,'原页继续绑定');
      assertExactFrozenPlainObject(binding.owner,COMPOSE_PAGE_RESUME_OWNER_KEYS,'原页继续owner');
      assertExactFrozenPlainObject(binding.state,COMPOSE_PAGE_RESUME_STATE_KEYS,'原页继续state');
      if ((firstCover||copyRevision) && binding.state.revision!==1) fail('WECHAT_COMPOSE_BINDING_INVALID','首次封面仅允许原FILE_BOUND revision1');
      if (binding.state.state!==((coverOnly||copyRevision)?'FILE_BOUND':'OWNED') || binding.state.submit_attempt_count!==0 ||
          ((coverOnly||copyRevision) ? (directHumanExecution ? !HEX64.test(binding.state.video_file_binding_sha256??'')
            : binding.state.video_file_binding_sha256!==previewBindingDigest(sealed.video)) : binding.state.video_file_binding_sha256!==null) ||
          binding.owner.intent_id!==input.intentId || binding.owner.package_id!==input.packageId ||
          binding.owner.source_video_sha256!==sealed.video.sha256 || binding.owner.platform!==WECHAT_CHANNELS_PLATFORM ||
          binding.owner.upload_idempotency_key!==input.idempotencyKey || binding.owner.origin!==WECHAT_CHANNELS_ORIGIN ||
          binding.owner.path!=='/platform/post/create' || composePageLifecycle===null) fail('WECHAT_COMPOSE_BINDING_INVALID','原页继续绑定不一致');
      const adopted=await sessionMethod(session,['adoptBoundActionPage'],'adoptBoundActionPage')(binding.owner);
      if (!adopted?.page || adopted.adopted!==true || adopted.target_id!==binding.owner.target_id ||
          adopted.origin!==binding.owner.origin || adopted.path!==binding.owner.path) fail('WECHAT_RESUME_TARGET_INVALID','原页继续target未精确采用');
      const frame=await defaultFrame(session,adopted.page,{urlIncludes:CREATE_FRAME_URL,purpose:'wechat-owned-continue'});
      const snapshot=await evaluateFrame(session,adopted.page,frame,'wechat.create.snapshot',WECHAT_CREATE_SNAPSHOT_EXPRESSION);
      if(copyRevision) {
        copyFieldsComplete=String(snapshot?.shortTitle ?? '').trim()===sealed.fields.shortTitle && normalizeText(snapshot?.description)===sealed.fields.description;
        assertFields(snapshot,copyFieldsComplete?sealed.fields:copyRevision.oldFields,copyFieldsComplete);
      }
      else if(coverOnly) assertFields(snapshot,sealed.fields);
      // A previous crop/final click can have succeeded despite a later proof
      // failure. Observe the existing page; do not reopen an applied cover.
      if(finishExisting && directHumanExecution && snapshot?.coverDialogOpen===false && snapshot?.coverApplied===true &&
          coverPreviewSourcesDigest(snapshot)) {
        if(!input.sourceCrop) fail('WECHAT_COVER_PERSISTED_PROOF_REQUIRED','封面弹窗已关闭但无原任务持久裁剪证据，禁止把默认预览当封面');
        finishExisting=false;finalizeApplied=true;
      }
      if((!coverOnly && !copyRevision && (snapshot?.description!=='' || snapshot?.shortTitle!=='')) || snapshot?.coverDialogOpen!==(finishExisting||firstCover) ||
          snapshot?.uploadReady!==true || snapshot?.coverEditReady!==true || snapshot?.loginBlocked===true || snapshot?.operatorBlocked===true) {
        fail('WECHAT_RESUME_STATE_DRIFT','原页已有字段/封面操作或视频未就绪，禁止覆盖');
      }
      created={page:adopted.page,frame,snapshot,actionPageOwned:true};
    } else created = await inspectCreateWithIndependentIdentity(
      { ...input, account: input.plan?.account },
      "wechat-upload-create"
    );
    try {
      if (!resumingOwned) { assertCreateAccess(created); assertFreshDraft(created.snapshot); }
    } catch (error) {
      if (created.actionPageOwned === true) await closeOwnedActionPage(session, created.page).catch(() => {});
      throw error;
    }

    let executionStage = 'VIDEO_BINDING';
    let composePageDescriptor = resumingOwned ? {target_id:input.resumeOwnedBinding.owner.target_id,origin:WECHAT_CHANNELS_ORIGIN,path:'/platform/post/create'} : null;
    const beginUploadMutation = async () => {
      const describeActionPage = sessionMethod(session, ["describeActionPage"], "describeActionPage");
      composePageDescriptor = await describeActionPage(created.page, {
        origin: WECHAT_CHANNELS_ORIGIN,
        path: "/platform/post/create"
      });
      if (composePageLifecycle !== null) {
        await composePageLifecycle.recordOwned(composePageDescriptor);
      }
      // Round 8 (B2, PB-09): the durable claim of the one video selection.
      // A rejecting hook leaves effectStarted false: nothing is selected.
      await emitAdapterStep(input, WECHAT_CHANNELS_PLATFORM, "FILE_SELECTED");
      effectStarted = true;
      usedUploads.add(input.idempotencyKey);
    };
    try {
      // One logical UPLOAD operation. The video and its approved custom cover
      // are each bound exactly once; no error path repeats either file input.
      // Bind the main video first in the exact iframe default CDP context. This
      // prevents an input-lookup failure from leaving an auto-saved text-only
      // draft, which was the production 0.7.9 failure mode.
      await verifySealedAsset(sealed.video, "video");
      let videoBinding;
      let videoPreviewBound = resumingOwned;
      const useBoundVisibleVideo = directHumanExecution && resumingOwned && coverOnly;
      if (resumingOwned) {
        videoBinding=useBoundVisibleVideo
          && !firstCover ? await boundVisibleVideoPreview(session,created.page,created.frame,input.resumeOwnedBinding.state.video_file_binding_sha256)
          : await sealedPreviewBinding(session,created.page,created.frame,sealed.video);
        if (!videoBinding.verified) fail('WECHAT_VIDEO_BINDING_UNVERIFIED','原绑定页没有唯一就绪视频预览或视频绑定未通过','UNCERTAIN');
        // Current byte proof strengthens this step; it does not replace the
        // original persisted FileList digest with a different preview digest.
        if(firstCover||copyRevision)videoBinding={...videoBinding,current_preview_bytes_verified:true,
          source_preview_binding_sha256:videoBinding.digest,digest:input.resumeOwnedBinding.state.video_file_binding_sha256};
      } else {
      try {
        const videoSelection = await setFile(session, created.page, created.frame, {
          path: sealed.video.path,
          kind: "video",
          expectedAsset: sealed.video,
          onBeforeMutation: beginUploadMutation
        });
        videoBinding = sealedTransportFileBinding(videoSelection, sealed.video, "video");
      } catch (error) {
        // SPA clearing the selected input is not a failed upload. This is a
        // read-only continuation of the sole file mutation, never a reselect.
        if (error?.code !== 'CDP_FILE_INPUT_BINDING_DRIFT' || !effectStarted ||
            created.actionPageOwned !== true || composePageLifecycle === null) throw error;
        const proof = await sealedPreviewBinding(session, created.page, created.frame, sealed.video);
        if (!proof.verified) throw error;
        videoBinding = proof;
        videoPreviewBound = true;
      }
      }
      executionStage = 'VIDEO_READY';
      let snapshot = await poll(
        () => evaluateFrame(session, created.page, created.frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION),
        (value) => value?.uploadReady === true && value?.coverEditReady === true,
        { clock: timing, timeoutMs: timing.uploadTimeoutMs, code: "WECHAT_VIDEO_UPLOAD_UNCERTAIN", message: "视频上传/处理未进入可编辑封面状态" }
      );
      if (!videoBinding.verified) {
        fail("WECHAT_VIDEO_BINDING_UNVERIFIED", "视频号上传后未能从命令前标记的唯一FileList精确绑定Host密封视频字节", "UNCERTAIN");
      }
      if (composePageLifecycle !== null) {
        await composePageLifecycle.recordFileBound({
          video_file_binding_sha256: videoBinding.digest
        });
      }
      // Round 8 (B2): the video finished processing and is bound on this page.
      await emitAdapterStep(input, WECHAT_CHANNELS_PLATFORM, "UPLOADED");
      if (resumingOwned) {
        usedUploads.add(input.idempotencyKey);
        // Only the branch that actually edits fields/selects a cover consumes
        // this operation. Pure proofs and confirmation stages have separate keys.
        if(!finishExisting && !finalizeApplied)usedContinuations.add(continuationOperationKey);
      }

      executionStage = 'FIELDS';
      if(copyRevision) {
        const current=await evaluateFrame(session,created.page,created.frame,'wechat.create.snapshot',WECHAT_CREATE_SNAPSHOT_EXPRESSION);
        assertFields(current,copyFieldsComplete?sealed.fields:copyRevision.oldFields,copyFieldsComplete);
        if(current.coverDialogOpen!==false || current.uploadReady!==true || current.coverEditReady!==true)
          fail('WECHAT_RESUME_STATE_DRIFT','文案修改前原页已变化');
        if(!copyFieldsComplete)await input.beforeBoundComposeMutation({stage:'copy_revision',proof_scope:'ORIGINAL_FIELDS_SOURCE_BYTES_MATCHED'});
      }
      if(!coverOnly && !copyFieldsComplete) {
      let textBinding = await typeText(session, created.page, created.frame, {
        selectorCandidates: wechatLookupParts(WX_DESCRIPTION_FIELD), // Round 5 (B5): from the map
        text: sealed.fields.description,
        kind: "description"
      }, timing);
      created.frame = textBinding.frame;
      textBinding = await typeText(session, created.page, created.frame, {
        selectorCandidates: SHORT_TITLE_INPUTS, text: sealed.fields.shortTitle, kind: "short-title"
      }, timing);
      created.frame = textBinding.frame;
      }
      snapshot = await evaluateFrame(
        session,
        created.page,
        created.frame,
        "wechat.create.snapshot",
        WECHAT_CREATE_SNAPSHOT_EXPRESSION
      );
      assertFields(snapshot, sealed.fields);

      // The platform paints a default video-frame cover asynchronously after
      // upload. Do not open the editor (and therefore do not mutate its file
      // input) until one exact preview source remains unchanged for a bounded
      // three-sample window. Missing, multiple, unreadable, or drifting
      // candidates are not a usable baseline.
      executionStage = 'COVER_BASELINE';
      const baselineCoverPreview = await waitForStableCoverPreviewDigest(
        session,
        created.page,
        created.frame,
        timing,
        {
          label: "wechat.cover.baseline.snapshot",
          initialSnapshot: snapshot,
          acceptSnapshot: (value) => value?.uploadReady === true &&
            value?.coverEditReady === true && value?.coverDialogOpen === (finishExisting||firstCover),
          code: "WECHAT_COVER_BASELINE_UNVERIFIED",
          readCode: "WECHAT_COVER_BASELINE_READ_UNCERTAIN",
          message: "视频号主表单未形成唯一稳定的默认视频帧封面基线"
        }
      );
      snapshot = baselineCoverPreview.snapshot;
      assertFields(snapshot, sealed.fields);
      const initialOuterCoverPreviewDigest = baselineCoverPreview.digest;

      executionStage = 'COVER_FINALIZATION';
      let coverBinding,selectedCoverPreviewDigest;
      let currentCropPixelVerified=false,freshCropProof=null;
      if(finalizeApplied) {
        const proof=await assertAppliedCoverProof(session,created.page,created.frame,sealed.portraitCover,input.sourceCrop,initialOuterCoverPreviewDigest);
        coverBinding={verified:true,digest:proof.bindingDigest};
        selectedCoverPreviewDigest=proof.digest;
      } else if(finishExisting) {
        let proof=await coverCropProof(session,created.page,created.frame,sealed.portraitCover,'CURRENT_CROP_PROOF');
        if(proof?.verified!==true && input.confirmExistingCoverOnly!==true) {
          const selected=await coverCropProof(session,created.page,created.frame,sealed.portraitCover,'SELECT_VERIFIED_UPLOAD');
          if(selected?.clicked!==true || selected?.selected_pixel_exact!==true) fail('WECHAT_COVER_SELECTION_UNVERIFIED','未找到唯一像素完全相同的已上传封面','UNCERTAIN');
          proof=await poll(()=>coverCropProof(session,created.page,created.frame,sealed.portraitCover),value=>value?.verified===true,
            {clock:timing,timeoutMs:timing.coverTimeoutMs,code:WECHAT_COVER_PIXELS_UNVERIFIED,message:'选择已核验封面后裁剪预览像素仍未对应'});
        }
        if(proof?.verified!==true || typeof proof?.previewSrc!=='string') fail(WECHAT_COVER_PIXELS_UNVERIFIED,'上传封面与裁剪预览未形成完全相同像素证据','UNCERTAIN');
        coverBinding={verified:true,digest:coverPixelBindingDigest(sealed.portraitCover)};
        currentCropPixelVerified=true;
        selectedCoverPreviewDigest=digestText(JSON.stringify([normalizeText(proof.previewSrc)]));
      } else {
      if(!firstCover) {
      executionStage = 'COVER_EDIT';
      await clickText(session, created.page, created.frame, "编辑", {
        assertActive: input.assertActive,
        onBeforeMutation: input.assertActive,
        selectorCandidates: [...wechatLookupParts(WX_COVER_EDIT_BUTTON), ...wechatLookupParts(WX_COVER_EDIT_BUTTON_WRAP)] // Round 5 (B5): from the map
      });
      snapshot = await poll(
        () => evaluateFrame(session, created.page, created.frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION),
        // Completed video inputs may be removed by the platform. The cover
        // file-selection path still requires one image input in one exact dialog.
        (value) => value?.coverDialogOpen === true && Number(value?.fileInputCount) >= 1,
        { clock: timing, timeoutMs: timing.coverTimeoutMs, code: "WECHAT_COVER_DIALOG_UNCERTAIN", message: "未进入真实封面上传对话框" }
      );
      }
      executionStage = 'COVER_FILE_SELECTION';
      const beforeCoverCandidates = await evaluateFrame(
        session, created.page, created.frame, "wechat.cover.candidates-before-upload",
        WECHAT_SELECT_UPLOADED_COVER_EXPRESSION, { select: false }
      );
      if (beforeCoverCandidates?.dialogCount !== 1) {
        fail(
          "WECHAT_COVER_DIALOG_UNCERTAIN",
          `视频号封面上传前的对话框不唯一(dialogs=${Number(beforeCoverCandidates?.dialogCount ?? -1)})`,
          "UNCERTAIN"
        );
      }
      await verifySealedAsset(sealed.portraitCover, "covers.portrait_3_4");
      const coverSelection = await setFile(session, created.page, created.frame, {
        path: sealed.portraitCover.path,
        kind: "cover",
        expectedAsset: sealed.portraitCover,
        onBeforeMutation:(firstCover||copyRevision||input.coverContinuationVerified===true)?async()=>{
          const current=await evaluateFrame(session,created.page,created.frame,'wechat.create.snapshot',WECHAT_CREATE_SNAPSHOT_EXPRESSION);
          assertFields(current,sealed.fields);
          const empty=await evaluateFrame(session,created.page,created.frame,'wechat.cover.empty-upload',WECHAT_EMPTY_COVER_UPLOAD_EXPRESSION);
          const actual=await sessionMethod(session,['describeActionPage'],'describeActionPage')(created.page,{origin:WECHAT_CHANNELS_ORIGIN,path:'/platform/post/create'});
          const owner=input.resumeOwnedBinding.owner;
          if(actual.target_id!==owner.target_id || actual.origin!==owner.origin || actual.path!==owner.path ||
            current?.coverDialogOpen!==true || current?.uploadReady!==true || empty?.verified!==true ||
            empty.dialog_count!==1 || empty.image_input_count!==1 || empty.selected_file_count!==0 || empty.uploaded_image_count!==0)
            fail('WECHAT_RESUME_STATE_DRIFT','选图紧前窗口或上传状态变化');
          await input.beforeBoundComposeMutation({stage:'cover_select',proof_scope:'OPEN_EMPTY_COVER_DIALOG',source_cover_sha256:sealed.portraitCover.sha256});
        }:null
      });
      executionStage = 'COVER_FINALIZATION';
      coverBinding = sealedTransportFileBinding(coverSelection, sealed.portraitCover, "image");
      if (!coverBinding.verified) {
        fail("WECHAT_COVER_BINDING_UNVERIFIED", "视频号封面选择后未能从命令前标记的唯一FileList精确绑定Host密封封面字节", "UNCERTAIN");
      }
      // The uploaded tile can render a moment after the file event. Retry only
      // while nothing was clicked and no new tile exists yet.
      let selected = null;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        selected = await evaluateFrame(
          session, created.page, created.frame, "wechat.cover.select-uploaded",
          WECHAT_SELECT_UPLOADED_COVER_EXPRESSION, {
            select: true,
            knownSources: Array.isArray(beforeCoverCandidates?.sources) ? beforeCoverCandidates.sources : []
          }
        );
        if (selected?.clicked === true || selected?.reason !== "uploaded-thumbnail-missing") break;
        await timing.sleep(Math.min(1_000, timing.pollMs));
      }
      if (selected?.dialogCount !== 1 || selected?.clicked !== true ||
          selected?.newCandidateCount !== 1 || !normalizeText(selected?.selectedSrc)) {
        failWithDiagnostic(
          "WECHAT_COVER_SELECTION_UNVERIFIED",
          `上传封面缩略图未在唯一对话框中形成可验证的新预览选择(dialogs=${Number(selected?.dialogCount ?? -1)}, reason=${String(selected?.reason ?? "none").replace(/[^a-z-]/g, "")}, new=${Number(selected?.newCandidateCount ?? -1)}, candidates=${Number(selected?.candidateCount ?? -1)})`,
          { schema_version: "wechat-cover-tile-census.v1", census: Array.isArray(selected?.census) ? selected.census : null },
          "UNCERTAIN"
        );
      }
      selectedCoverPreviewDigest = digestText(JSON.stringify([normalizeText(selected.selectedSrc)]));
      }
      if(!finalizeApplied) {
      const recheckExistingCrop=finishExisting?stage=>async()=>{
        const proof=await coverCropProof(session,created.page,created.frame,sealed.portraitCover,'CURRENT_CROP_PROOF');
        if(proof?.verified!==true || !normalizeText(proof.previewSrc)) {
          fail(WECHAT_COVER_PIXELS_UNVERIFIED,'封面确认紧前当前裁剪预览像素未匹配');
        }
        // Crop and final confirm may each re-encode the same picture. Compare
        // current pixels against the sealed cover, not a previous blob URL.
        selectedCoverPreviewDigest=digestText(JSON.stringify([normalizeText(proof.previewSrc)]));
        currentCropPixelVerified=true;
        const stageKey=JSON.stringify([input.idempotencyKey,stage]);
        if(usedContinuations.has(stageKey)) fail('WECHAT_COVER_STAGE_ALREADY_ATTEMPTED','当前封面确认步骤已经尝试，先观察下一阶段');
        if(typeof input.beforeBoundComposeMutation==='function')await input.beforeBoundComposeMutation({stage,
          proof_scope:'CURRENT_COVER_DIALOG',preview_sha256:selectedCoverPreviewDigest,source_cover_sha256:sealed.portraitCover.sha256});
        usedContinuations.add(stageKey);
      }:null;
      if (!finishExisting && directHumanExecution) {
        // Round 2 (live 13 Oct 2026): after 确认 the applied cover is a re-encoded
        // remote image, so its pixels no longer equal the sealed PNG. Prove the
        // crop pixels in the open dialog first (read-only), as the finish-existing
        // path does, so the verified confirmation path can be recorded.
        const cropProof = await coverCropProof(session, created.page, created.frame, sealed.portraitCover, 'CURRENT_CROP_PROOF');
        freshCropProof = { verified: cropProof?.verified === true, reason: typeof cropProof?.reason === 'string' ? cropProof.reason.slice(0, 60) : null };
        if (cropProof?.verified === true && normalizeText(cropProof.previewSrc)) currentCropPixelVerified = true;
      }
      const cropConfirmed = await clickText(session, created.page, created.frame, "确定", {
        optional: true,
        dialogOnly: true,
        requireUniqueDialog: true,
        requireUniqueVisible: true,
        ...(recheckExistingCrop?{onBeforeMutation:recheckExistingCrop('crop_confirm')}:{})
      });
      await timing.sleep(timing.pollMs);
      snapshot = await evaluateFrame(session, created.page, created.frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION);
      if (snapshot?.coverDialogOpen === true) {
        const finalConfirmed = await clickText(session, created.page, created.frame, "确认", {
          optional: !cropConfirmed,
          dialogOnly: true,
          requireUniqueDialog: true,
          requireUniqueVisible: true,
          ...(recheckExistingCrop?{onBeforeMutation:recheckExistingCrop('cover_confirm')}:{})
        });
        if (!cropConfirmed && !finalConfirmed) fail("WECHAT_COVER_CONFIRM_MISSING", "视频号封面对话框没有可用的确认路径", "UNCERTAIN");
      }
      }
      const appliedCoverPreview = await waitForStableCoverPreviewDigest(
        session,
        created.page,
        created.frame,
        timing,
        {
          label: "wechat.cover.applied.snapshot",
          initialSnapshot: snapshot?.coverDialogOpen === false ? snapshot : null,
          acceptSnapshot: (value) => value?.coverDialogOpen === false &&
            value?.coverApplied === true && value?.uploadReady === true,
          ...(finalizeApplied?{}:{forbiddenDigest: initialOuterCoverPreviewDigest}),
          code: "WECHAT_COVER_PREVIEW_UNVERIFIED",
          readCode: "WECHAT_COVER_PREVIEW_READ_UNCERTAIN",
          message: "视频号主表单未证明自定义封面唯一稳定且已替换默认视频帧预览"
        }
      );
      snapshot = appliedCoverPreview.snapshot;
      assertFields(snapshot, sealed.fields);
      const outerCoverPreviewDigest = appliedCoverPreview.digest;
      if (outerCoverPreviewDigest !== selectedCoverPreviewDigest) {
        const applied=await coverCropProof(session,created.page,created.frame,sealed.portraitCover,'APPLIED_PROOF');
        const appliedPixelsVerified=applied?.verified===true &&
          digestText(JSON.stringify([normalizeText(applied.previewSrc)]))===outerCoverPreviewDigest;
        if(!appliedPixelsVerified && !(directHumanExecution && currentCropPixelVerified)) {
          failWithDiagnostic(WECHAT_COVER_PIXELS_UNVERIFIED,'当前已应用封面未对应已验证封面或确认阶段',
            {schema_version:'wechat-applied-cover-diagnostic.v1',applied_verified:applied?.verified===true,
              applied_reason:typeof applied?.reason==='string'?applied.reason.slice(0,60):null,fresh_crop_proof:freshCropProof},'UNCERTAIN');
        }
        // The original target completed the verified confirm path and now has
        // one stable applied preview. Keep its actual current URL and record
        // visible-stage evidence without claiming source bytes survived encoding.
        retainVisibleApplied=true;
        coverBinding={verified:true,digest:visibleCoverBindingDigest(sealed.portraitCover,outerCoverPreviewDigest)};
        selectedCoverPreviewDigest=outerCoverPreviewDigest;
      }
      // Round 8 (B2): the custom cover is applied (dialog closed, one stable
      // main-form preview that replaced the default frame, matching pixels verified).
      await emitAdapterStep(input, WECHAT_CHANNELS_PLATFORM, "COVERS_APPLIED");

      if (sealed.aigcDisclosureRequired) {
        if(finalizeApplied && snapshot?.aigcDisclosureApplied!==true) fail('WECHAT_AIGC_DISCLOSURE_NOT_APPLIED','只读准备不得补写披露字段');
        if (snapshot?.aigcDisclosureApplied !== true && snapshot?.aigcMarkTagPresent === true) {
          await applyWechatAiMarkTag((action, value = null) => evaluateFrame(session, created.page, created.frame,
            "wechat.create.mark-tag", WECHAT_MARK_TAG_EXPRESSION, { action, value }), { pause: ms => timing.sleep(ms) });
          snapshot = await evaluateFrame(session, created.page, created.frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION);
        }
        if (snapshot?.aigcDisclosureApplied !== true) {
          const aigcClicked = await clickText(session, created.page, created.frame, "内容由AI生成", {
            optional: true,
            selectorCandidates: wechatLookupParts(WX_AIGC_CONTROLS) // Round 5 (B5): from the map
          });
          if (!aigcClicked) fail("WECHAT_AIGC_DISCLOSURE_CONTROL_MISSING", "视频号未出现可核验的AIGC披露控件", "UNCERTAIN");
          snapshot = await evaluateFrame(session, created.page, created.frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION);
        }
        if (snapshot?.aigcDisclosureApplied !== true) fail("WECHAT_AIGC_DISCLOSURE_NOT_APPLIED", "视频号AIGC披露选择未持久化", "UNCERTAIN");
      }
      if (sealed.scheduleText !== null) {
        assertScheduleLead(sealed.scheduleText, timing.now(), SCHEDULE_MIN_LEAD_AT_SET_MS, "设置定时");
        // 定时 + 发表时间, read back. 使用定时发表将无法保存草稿 (platform note).
        await applyWechatSchedule(wechatScheduleEvaluator(session, created.page, created.frame), sealed.scheduleText,
          { pause: ms => timing.sleep(ms) });
      }

      const uploadRef = operationRef("upload", input);
      let boundSelfDraftIdentity = null;
      const draftBindingList = await inspectListOnIndependentPages(listInput, "wechat-upload-draft-binding", { mutation: true });
      assertListAccess(draftBindingList);
      if (draftBindingList.matches.length > 1) {
        fail("WECHAT_UPLOAD_DRAFT_BINDING_AMBIGUOUS", "视频号upload后管理页出现多条匹配行，无法绑定本次草稿", "UNCERTAIN");
      }
      boundSelfDraftIdentity = draftBindingList.matches.length === 1
        ? stableWechatRowIdentity(draftBindingList.matches[0])
        : null;
      if (draftBindingList.matches.length === 1 &&
          (boundSelfDraftIdentity === null || draftBindingList.matches[0].status !== "DRAFT")) {
        fail("WECHAT_UPLOAD_DRAFT_BINDING_UNVERIFIED", "视频号upload后的匹配行不是可稳定跟踪的本次草稿", "UNCERTAIN");
      }
      const pendingDraft = {
        page: created.page,
        frame: created.frame,
        account: input.plan.account,
        accountClaimKey,
        identityCheckMode: identityCheckMode(input),
        directHumanExecution,
        aigcDisclosure: sealed.aigcDisclosure,
        aigcDisclosureRequired: sealed.aigcDisclosureRequired,
        scheduleText: sealed.scheduleText,
        intentId: input.intentId ?? null,
        targetId: composePageDescriptor?.target_id ?? null,
        packageDigest: input.packageDigest,
        fields: sealed.fields,
        workMatch: input.plan.work_match,
        video: sealed.video,
        videoBindingDigest: videoBinding.digest,
        videoBindingScope: videoPreviewBound ? 'SAME_ORIGIN_BLOB' : 'FILE_LIST',
        currentVideoVerificationPolicy: directHumanExecution && composePageDescriptor ? 'BOUND_VISIBLE_PREVIEW' : null,
        cover: sealed.portraitCover,
        coverBindingDigest: coverBinding.digest,
        appliedRenderProof:finalizeApplied||retainVisibleApplied,
        visibleCoverProof:retainVisibleApplied,
        sourceCrop:finalizeApplied?input.sourceCrop:null,
        initialCoverPreviewDigest: initialOuterCoverPreviewDigest,
        coverPreviewDigest: outerCoverPreviewDigest,
        selectedCoverPreviewDigest,
        baselineMatchingRowIdentities,
        draftBinding: {
          uploadRef,
          uploadIdempotencyKey: input.idempotencyKey,
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          boundSelfDraftIdentity
        }
      };
      pending.set(uploadRef, pendingDraft);
      const resumeState = makeWechatResumeState({
        descriptor: composePageDescriptor,
        uploadRef,
        input: {...input,finishExistingCover:finishExisting,finalizeAppliedCover:finalizeApplied,retainVisibleAppliedCover:retainVisibleApplied},
        account: accountClaimKey,
        sealed,
        videoBindingDigest: videoBinding.digest,
        coverBindingDigest: coverBinding.digest,
        initialCoverPreviewDigest: initialOuterCoverPreviewDigest,
        selectedCoverPreviewDigest,
        coverPreviewDigest: outerCoverPreviewDigest,
        boundSelfDraftIdentity,
        videoPreviewBound
      });
      if (composePageLifecycle !== null) {
        await composePageLifecycle.recordPrepared(resumeState);
        const retainActionPage = sessionMethod(session, ["retainActionPage"], "retainActionPage");
        await retainActionPage(created.page);
      }
      return {
        accepted: true,
        origin: WECHAT_CHANNELS_ORIGIN,
        account: accountClaimKey,
        uploadRef,
        verification_policy: pendingDraft.currentVideoVerificationPolicy,
        current_preview_bytes_verified: (firstCover||copyRevision)?true:pendingDraft.currentVideoVerificationPolicy==='BOUND_VISIBLE_PREVIEW'?false:null,
        video_file_count: 1,
        cover_file_count: 1,
        real_typing_verified: true,
        custom_cover_bound: true,
        custom_cover_default_preview_replaced: initialOuterCoverPreviewDigest !== outerCoverPreviewDigest,
        custom_cover_source_render_verified:finalizeApplied&&!retainVisibleApplied,
        cover_preview_scope:retainVisibleApplied?'VERIFIED_COVER_CONFIRMATION_PATH':'SOURCE_RENDER_PROOF',
        cover_byte_identity_verified:retainVisibleApplied?false:null,
        custom_cover_preview_digest: outerCoverPreviewDigest,
        aigc_disclosure_applied: sealed.aigcDisclosureRequired,
        resumeState
      };
    } catch (error) {
      if (!effectStarted) {
        if (created.actionPageOwned === true) await closeOwnedActionPage(session, created.page).catch(() => {});
        throw error;
      }
      if (created.actionPageOwned === true && composePageLifecycle !== null) {
        await sessionMethod(session, ["retainActionPage"], "retainActionPage")(created.page);
      }
      if (error instanceof AdapterOperationError && error.outcome === "UNCERTAIN") throw error;
      throw operationError(error, "WECHAT_UPLOAD_CALL_UNCERTAIN", "UNCERTAIN", executionStage);
    }
    } catch (error) {
      if (!effectStarted) {
        const outcome = error?.outcome === 'UNCERTAIN' ? 'UNCERTAIN' : 'DEFINITIVE_NOT_APPLIED';
        const rejected = error instanceof AdapterOperationError ? error
          : operationError(error, 'WECHAT_UPLOAD_NOT_APPLIED', outcome);
        throw markWechatBeforeFileSelectionFailure(rejected);
      }
      throw error;
    } finally {
      inFlightUploads.delete(input.idempotencyKey);
    }
  }

  async function inspectPendingCompose(draft, purpose, { bindPublishControl = false, preparedTitleRevision } = {}) {
    const getOrigin = sessionMethod(session, ["origin", "getOrigin"], "origin");
    const observedOrigin = await getOrigin({ page: draft.page });
    if (observedOrigin !== WECHAT_CHANNELS_ORIGIN) {
      fail("WECHAT_COMPOSE_ORIGIN_DRIFT", "视频号原compose页origin已漂移");
    }
    const readCurrentUrl = sessionMethod(session, ["currentUrl"], "currentUrl");
    const observedUrl = await readCurrentUrl(draft.page);
    let pathMatches = false;
    try {
      const parsed = new URL(observedUrl);
      pathMatches = parsed.origin === WECHAT_CHANNELS_ORIGIN && parsed.pathname === "/platform/post/create";
    } catch {}
    if (!pathMatches) fail("WECHAT_COMPOSE_STATE_LOST", "视频号原compose页已丢失");
    const outer = await visibleText(session, draft.page);
    if (LOGIN_MARKER.test(outer) || OPERATOR_BLOCK_MARKER.test(outer)) {
      fail("WECHAT_COMPOSE_ACCESS_DRIFT", "视频号原compose页会话或运营权限已漂移");
    }
    const frame = await defaultFrame(session, draft.page, { urlIncludes: CREATE_FRAME_URL, purpose });
    const snapshot = await evaluateFrame(session, draft.page, frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION);
    const observedTitle=String(snapshot?.shortTitle ?? '').trim();
    let pendingTitleWrite=false;
    if (preparedTitleRevision) {
      const oldTitle=preparedTitleRevision.oldFields.shortTitle;
      if (observedTitle===oldTitle) {
        pendingTitleWrite=observedTitle!==draft.fields.shortTitle;
      } else if (observedTitle && checkCopyLimits('wechat_channels', { short_title: oldTitle }).length) {
        // An operator has already repaired this field on the exact owned page.
        // Keep the visible value; every later readback checks it again.
        assertPublishCopyFields({ title: snapshot.shortTitle, description: draft.fields.description }, 'wechat_channels');
        draft.fields={...draft.fields,shortTitle:observedTitle};
      }
    }
    assertFields(snapshot, pendingTitleWrite?preparedTitleRevision.oldFields:draft.fields,!pendingTitleWrite);
    if (snapshot?.loginBlocked === true || snapshot?.operatorBlocked === true ||
        snapshot?.uploadReady !== true || snapshot?.coverApplied !== true ||
        (draft.aigcDisclosureRequired && snapshot?.aigcDisclosureApplied !== true) ||
        snapshot?.publishButton?.exists !== true ||
        snapshot.publishButton.candidateCount !== 1 ||
        (!pendingTitleWrite && snapshot.publishButton.disabled === true)) {
      fail("WECHAT_SUBMIT_NOT_READY", "视频号原compose页会话、权限、成片、封面、AIGC披露或发表按钮未就绪");
    }
    const videoBinding = draft.currentVideoVerificationPolicy==='BOUND_VISIBLE_PREVIEW'
      ? await boundVisibleVideoPreview(session,draft.page,frame,draft.videoBindingDigest)
      : draft.videoBindingScope==='SAME_ORIGIN_BLOB'
      ? await sealedPreviewBinding(session,draft.page,frame,draft.video)
      : await sealedFrameFileBinding(session, draft.page, frame, draft.video, "video");
    if (!videoBinding.verified || videoBinding.digest !== draft.videoBindingDigest) {
      fail("WECHAT_COMPOSE_VIDEO_BINDING_DRIFT", "视频号原compose页不再唯一绑定Host密封视频字节");
    }
    const currentCoverPreviewDigest = coverPreviewSourcesDigest(snapshot);
    if (currentCoverPreviewDigest !== draft.coverPreviewDigest ||
        (!draft.appliedRenderProof && currentCoverPreviewDigest === draft.initialCoverPreviewDigest)) {
      fail("WECHAT_COMPOSE_COVER_PREVIEW_DRIFT", "视频号原compose页封面预览已漂移");
    }
    if(draft.visibleCoverProof) await assertVisibleAppliedCover(session,draft.page,frame,draft.cover,currentCoverPreviewDigest);
    else if(draft.appliedRenderProof) await assertAppliedCoverProof(session,draft.page,frame,draft.cover,draft.sourceCrop,currentCoverPreviewDigest);
    if (draft.scheduleText) {
      assertScheduleLead(draft.scheduleText, timing.now(), SCHEDULE_MIN_LEAD_AT_CLICK_MS, "发表前");
      const schedule = await readWechatSchedule(wechatScheduleEvaluator(session, draft.page, frame));
      if (schedule.timed !== true || schedule.value !== draft.scheduleText) {
        fail("WECHAT_SCHEDULE_DRIFT", `视频号定时发表已漂移（回读「${schedule.value ?? ""}」，应为「${draft.scheduleText}」）`);
      }
    }
    if (!bindPublishControl) return { frame, snapshot, pendingTitleWrite, publishControlBinding: null };
    if (typeof session.resolveUniqueTextClickable !== "function" || typeof session.clickResolvedControl !== "function") {
      fail("WECHAT_SUBMIT_CONTROL_UNRESOLVABLE", "Host transport缺少视频号严格发表控件解析契约");
    }
    const resolved = await session.resolveUniqueTextClickable({
      page: draft.page,
      frame,
      text: "发表",
      selectorCandidates: wechatPublishCandidates()
    });
    if (resolved?.candidateCount !== 1 || !resolved?.binding || resolved.visible !== true ||
        resolved.disabled !== false || resolved.textMatched !== true) {
      fail("WECHAT_SUBMIT_CONTROL_AMBIGUOUS", "视频号原compose页未且仅出现一个可用发表控件");
    }
    return { frame, snapshot, publishControlBinding: resolved.binding };
  }

  async function resumeCompose(input) {
    assertPublicationModeImplemented(WECHAT_CHANNELS_PLATFORM, input?.plan);
    assertWechatInput(input, "resumeCompose");
    const sealed = await loadSealedPackage(input);
    if (sealed.scheduleText !== null) fail("WECHAT_SCHEDULE_RESUME_UNSUPPORTED", "视频号定时发表不支持原页恢复；请重新准备");
    const accountClaimKey = claimedAccount(input);
    const revision=input.preparedTitleRevision;
    if (revision && revision.oldFields.description!==sealed.fields.description)
      fail("WECHAT_RESUME_STATE_DRIFT","原页正文与短标题修订不一致");
    const state = assertWechatResumeState(input.resumeState, {
      input:revision?{...input,packageDigest:revision.oldPackageDigest,plan:{...input.plan,work_match:revision.oldWorkMatch}}:input,
      account: accountClaimKey,
      sealed:revision?{...sealed,fields:revision.oldFields,copy:{...sealed.copy,sha256:revision.oldCopySha256}}:sealed
    });
    assertComposePageBinding(input.composePageBinding, {
      input,
      resumeState: state,
      sealed
    });
    // Old visible-only PREPARED states cannot bypass the same recovery proof.
    if(state.schema_version===WECHAT_VISIBLE_RESUME_STATE_SCHEMA && !input.sourceCrop)
      fail('WECHAT_COVER_PERSISTED_PROOF_REQUIRED','旧可见封面状态恢复需要原任务持久裁剪证据');
    if (pending.has(state.upload_ref)) {
      fail("WECHAT_RESUME_ALREADY_ACTIVE", "视频号恢复状态已在当前driver中激活");
    }
    let adoptedPage = null;
    try {
      const adoptBoundActionPage = sessionMethod(session, ["adoptBoundActionPage"], "adoptBoundActionPage");
      const adopted = await adoptBoundActionPage({
        target_id: state.target_id,
        origin: state.origin,
        path: state.path
      });
      const ownsActionPage = sessionMethod(session, ["ownsActionPage"], "ownsActionPage");
      if (!adopted?.page || adopted.target_id !== state.target_id ||
          adopted.origin !== state.origin || adopted.path !== state.path ||
          adopted.adopted !== true || ownsActionPage(adopted.page) !== true) {
        fail("WECHAT_RESUME_TARGET_INVALID", "视频号恢复页未精确采用原target与路径");
      }
      adoptedPage = adopted.page;
      const draft = {
        page: adopted.page,
        frame: null,
        account: input.plan.account,
        accountClaimKey,
        identityCheckMode: identityCheckMode(input),
        directHumanExecution: input.directHumanExecution === true,
        aigcDisclosure: sealed.aigcDisclosure,
        aigcDisclosureRequired: sealed.aigcDisclosureRequired,
        packageDigest: input.packageDigest,
        fields: sealed.fields,
        workMatch: input.plan.work_match,
        video: sealed.video,
        videoBindingDigest: state.video_file_binding_sha256,
        videoBindingScope: state.schema_version!==WECHAT_RESUME_STATE_SCHEMA?'SAME_ORIGIN_BLOB':'FILE_LIST',
        currentVideoVerificationPolicy: input.directHumanExecution===true?'BOUND_VISIBLE_PREVIEW':null,
        cover: sealed.portraitCover,
        coverBindingDigest: state.cover_file_binding_sha256,
        appliedRenderProof:[WECHAT_APPLIED_RESUME_STATE_SCHEMA,WECHAT_VISIBLE_RESUME_STATE_SCHEMA,WECHAT_CONFIRMED_RESUME_STATE_SCHEMA].includes(state.schema_version),
        visibleCoverProof:state.schema_version===WECHAT_CONFIRMED_RESUME_STATE_SCHEMA,
        sourceCrop:[WECHAT_APPLIED_RESUME_STATE_SCHEMA,WECHAT_VISIBLE_RESUME_STATE_SCHEMA].includes(state.schema_version)?input.sourceCrop:null,
        initialCoverPreviewDigest: state.initial_cover_preview_sha256,
        coverPreviewDigest: state.applied_cover_preview_sha256,
        selectedCoverPreviewDigest: state.selected_cover_preview_sha256,
        baselineMatchingRowIdentities: [],
        draftBinding: {
          uploadRef: state.upload_ref,
          uploadIdempotencyKey: state.upload_idempotency_key,
          assetSha256: sealed.video.sha256,
          workMatch: input.plan.work_match,
          boundSelfDraftIdentity: state.bound_self_draft_identity
        }
      };

      const creatorInput = {
        ...input,
        account: input.plan.account,
        candidate: { workMatch: input.plan.work_match }
      };
      const requireIdentity = identityRequired(input, { mutation: true });
      const attestation = await inspectCreatorOnIndependentPages(
        creatorInput,
        "wechat-resume-management-readonly",
        { mutation: true }
      );
      if ((requireIdentity && !attestation.accountVerified) ||
          !attestation.sessionVerified || !attestation.operatorVerified) {
        fail("WECHAT_RESUME_CREATOR_RECHECK_UNVERIFIED", "视频号恢复时未充分验证会话、运营权限及适用账号策略");
      }
      const matches = attestation.list.matches ?? [];
      const boundIdentity = state.bound_self_draft_identity;
      if ((boundIdentity === null && matches.length !== 0) ||
          (boundIdentity !== null &&
           (matches.length !== 1 || stableWechatRowIdentity(matches[0]) !== boundIdentity ||
            matches[0].status !== "DRAFT"))) {
        fail("WECHAT_RESUME_DRAFT_BINDING_DRIFT", "视频号恢复时管理页草稿不再精确绑定原upload");
      }
      if (revision) await revision.assertCurrent();
      const compose=await inspectPendingCompose(draft,"wechat-resume-compose-readonly",{preparedTitleRevision:revision});
      draft.frame=compose.frame;
      if (compose.pendingTitleWrite) {
        const binding=await typeText(session,draft.page,draft.frame,{
          selectorCandidates:SHORT_TITLE_INPUTS,
          text:draft.fields.shortTitle,kind:"short-title"
        },timing);
        draft.frame=binding.frame;
        await inspectPendingCompose(draft,"wechat-resume-short-title-readback");
      }
      pending.set(state.upload_ref, draft);
      return {
        accepted: true,
        origin: WECHAT_CHANNELS_ORIGIN,
        account: accountClaimKey,
        uploadRef: state.upload_ref,
        resumed: true,
        ...(revision?{short_title_readback:draft.fields.shortTitle}:{}),
        verification_policy: draft.currentVideoVerificationPolicy,
        current_preview_bytes_verified: draft.currentVideoVerificationPolicy==='BOUND_VISIBLE_PREVIEW'?false:null,
        custom_cover_bound: true,
        custom_cover_default_preview_replaced:
          state.initial_cover_preview_sha256 !== state.applied_cover_preview_sha256,
        custom_cover_preview_digest: state.applied_cover_preview_sha256,
        custom_cover_source_render_verified:state.schema_version===WECHAT_APPLIED_RESUME_STATE_SCHEMA,
        cover_preview_scope:state.schema_version===WECHAT_CONFIRMED_RESUME_STATE_SCHEMA?'VERIFIED_COVER_CONFIRMATION_PATH':'SOURCE_RENDER_PROOF',
        cover_byte_identity_verified:state.schema_version===WECHAT_CONFIRMED_RESUME_STATE_SCHEMA?false:null,
        resumeState: state
      };
    } catch (error) {
      if (adoptedPage !== null) {
        // PREPARED readback can temporarily fail after a platform re-render.
        // Keep the existing compose and uploaded media available; a diagnostic
        // failure is not permission to close it and create a replacement page.
        await sessionMethod(session,["retainActionPage"],"retainActionPage")(adoptedPage).catch(() => {});
      }
      throw operationError(error, "WECHAT_RESUME_NOT_APPLIED", "DEFINITIVE_NOT_APPLIED");
    }
  }

  async function assertWechatSubmitCoverGuard(draft, frame, outcome) {
    const snapshot = await evaluateFrame(
      session,
      draft.page,
      frame,
      "wechat.create.snapshot",
      WECHAT_CREATE_SNAPSHOT_EXPRESSION
    );
    assertFields(snapshot, draft.fields);
    const currentDigest = coverPreviewSourcesDigest(snapshot);
    if (snapshot?.coverDialogOpen === true || snapshot?.coverApplied !== true || snapshot?.uploadReady !== true ||
        currentDigest === null || currentDigest !== draft.coverPreviewDigest ||
        currentDigest !== draft.selectedCoverPreviewDigest || (!draft.appliedRenderProof && currentDigest === draft.initialCoverPreviewDigest)) {
      fail(
        "WECHAT_COMPOSE_COVER_PREVIEW_DRIFT",
        "视频号发表动作紧前的封面预览已漂移或不再绑定本次选中的自定义封面",
        outcome
      );
    }
    if(draft.visibleCoverProof) await assertVisibleAppliedCover(session,draft.page,frame,draft.cover,currentDigest);
    else if(draft.appliedRenderProof) await assertAppliedCoverProof(session,draft.page,frame,draft.cover,draft.sourceCrop,currentDigest);
  }

  async function preflightSubmit(input) {
    assertPublicationModeImplemented(WECHAT_CHANNELS_PLATFORM, input?.plan);
    assertWechatInput(input,'submit');
    const draft=pending.get(input.uploadRef);
    if(!draft||draft.packageDigest!==input.packageDigest||draft.account!==input.plan?.account||
      draft.accountClaimKey!==claimedAccount(input)||draft.identityCheckMode!==identityCheckMode(input)||
      draft.directHumanExecution!==(input.directHumanExecution===true)||draft.aigcDisclosure!==input.plan?.aigc_disclosure)
      fail('WECHAT_UPLOAD_BINDING_MISSING','只读提交预检未绑定原准备状态');
    let stage='COMPOSE_PROOF',ready=null;
    try {
      await inspectPendingCompose(draft,'wechat-submit-preflight-compose');
      stage='CREATOR_ATTESTATION';
      const creatorInput={...input,account:input.plan.account,candidate:{workMatch:draft.workMatch}};
      const attestation=await inspectCreatorOnIndependentPages(creatorInput,'wechat-submit-preflight-creator',{mutation:true});
      if((identityRequired(input,{mutation:true})&&!attestation.accountVerified)||!attestation.sessionVerified||!attestation.operatorVerified)
        fail('WECHAT_SUBMIT_CREATOR_RECHECK_UNVERIFIED','提交预检账号、会话或运营权限未验证');
      stage='DRAFT_BINDING';
      const matches=attestation.list.matches??[],bound=draft.draftBinding?.boundSelfDraftIdentity??null;
      if(bound===null?matches.length!==0:matches.length!==1||stableWechatRowIdentity(matches[0])!==bound||matches[0].status!=='DRAFT')
        fail('WECHAT_SUBMIT_DUPLICATE_RECHECK_BLOCKED','提交预检草稿匹配漂移');
      stage='CONTROL_BINDING';
      const compose = await inspectPendingCompose(draft,'wechat-submit-preflight-control');
      const control = await session.resolveUniqueTextClickable({page:draft.page,frame:compose.frame,text:'发表',
        selectorCandidates:wechatPublishCandidates(),inspectOnly:true});
      if(control?.readOnly!==true || control.binding!==null || control.candidateCount!==1 ||
        control.visible!==true || control.disabled!==false || control.textMatched!==true)
        fail('WECHAT_SUBMIT_CONTROL_AMBIGUOUS','只读发表控件检查未证明唯一就绪');
      // inspectPendingCompose above read the 定时 value back (fails on drift).
      ready={ready:true,external_writes_performed:false,
        ...(draft.scheduleText ? { publicationModeEvidence: publicationModeEvidence({ platform: WECHAT_CHANNELS_PLATFORM, plan: input.plan,
          phase: 'PRE_SUBMIT', intentId: input.intentId, packageDigest: input.packageDigest, sourceVideoSha256: draft.video?.sha256,
          targetId: draft.targetId, uploadRef: input.uploadRef, visibility: 'PUBLIC', scheduleVerified: true, observedAt: timing.now() }) } : {})};
    } catch(error) {
      const wrapped=new AdapterOperationError('视频号只读提交预检失败',{code:error instanceof AdapterOperationError?error.code:'WECHAT_SUBMIT_CREATOR_RECHECK_UNVERIFIED',outcome:'DEFINITIVE_NOT_APPLIED'});
      wrapped.receiptDiagnostic={schema_version:'wechat-submit-preflight-diagnostic.v1',stage,
        underlying_code:typeof error?.code==='string'?error.code:'UNCLASSIFIED',actual_click_attempted:false};
      throw wrapped;
    }
    // Round 8 (B2): description, short title, cover, AIGC declaration and 定时
    // read back on the bound page. Outside the try: a hook failure is UNCERTAIN.
    await emitAdapterStep(input, WECHAT_CHANNELS_PLATFORM, "FORM_FILLED");
    return ready;
  }

  async function submit(input) {
    assertPublicationModeImplemented(WECHAT_CHANNELS_PLATFORM, input?.plan);
    assertWechatInput(input, "submit");
    const directHumanExecution = input.directHumanExecution === true;
    if (typeof input.idempotencyKey !== "string" || !input.idempotencyKey) fail("WECHAT_IDEMPOTENCY_KEY_REQUIRED", "submit缺少Host操作键");
    if (usedSubmits.has(input.idempotencyKey)) fail("WECHAT_SUBMIT_ALREADY_ATTEMPTED", "同一授权的视频号发表已尝试，禁止自动重试");
    const accountClaimKey = claimedAccount(input);
    const draft = pending.get(input.uploadRef);
    if (!draft || draft.packageDigest !== input.packageDigest || draft.account !== input.plan?.account ||
        draft.accountClaimKey !== accountClaimKey || draft.identityCheckMode !== identityCheckMode(input) ||
        draft.directHumanExecution !== directHumanExecution ||
        draft.aigcDisclosure !== input.plan?.aigc_disclosure) {
      fail("WECHAT_UPLOAD_BINDING_MISSING", "submit未绑定当前Host密封包的视频号上传会话");
    }
    usedSubmits.add(input.idempotencyKey);
    let clickMayHaveBeenSent = false;
    let submitStage='COMPOSE_PROOF';
    try {
      await inspectPendingCompose(draft, "wechat-submit-compose-initial");
      submitStage='CREATOR_ATTESTATION';
      const creatorInput = { ...input, account: input.plan.account, candidate: { workMatch: draft.workMatch } };
      const requireIdentity = identityRequired(input, { mutation: true });
      const attestation = await inspectCreatorOnIndependentPages(creatorInput, "wechat-submit-precheck", { mutation: true });
      if ((requireIdentity && !attestation.accountVerified) || !attestation.sessionVerified || !attestation.operatorVerified) {
        fail("WECHAT_SUBMIT_CREATOR_RECHECK_UNVERIFIED", "视频号最终点击前未充分验证会话、运营权限及适用的账号策略");
      }
      const preSubmitMatches = attestation.list.matches ?? [];
      submitStage='DRAFT_BINDING';
      const boundSelfDraftIdentity = draft.draftBinding?.boundSelfDraftIdentity ?? null;
      if ((boundSelfDraftIdentity === null && preSubmitMatches.length !== 0) ||
          (boundSelfDraftIdentity !== null &&
           (preSubmitMatches.length !== 1 || stableWechatRowIdentity(preSubmitMatches[0]) !== boundSelfDraftIdentity ||
            preSubmitMatches[0].status !== "DRAFT"))) {
        fail("WECHAT_SUBMIT_DUPLICATE_RECHECK_BLOCKED", "视频号最终点击前出现无法绑定到本次upload的匹配作品或草稿");
      }
      submitStage='CONTROL_BINDING';
      const finalCompose = await inspectPendingCompose(draft, "wechat-submit-compose-final", { bindPublishControl: true });
      let submittedAt = null;
      const clicked = await session.clickResolvedControl(finalCompose.publishControlBinding, {
        expectedText: "发表",
        assertActive: input.assertActive,
        onBeforeMutation: async () => {
          submitStage='FINAL_COVER_GUARD';
          await assertWechatSubmitCoverGuard(draft, finalCompose.frame, "DEFINITIVE_NOT_APPLIED");
          await input.assertActive?.();
          // Round 8 (B2, PB-09): durable claim before the first submit click (发表);
          // the 直接发表 dialog click below emits nothing. A rejecting hook stops
          // here, so no click is dispatched.
          try { await emitAdapterStep(input, WECHAT_CHANNELS_PLATFORM, "SUBMIT_CLICKED"); }
          catch (error) { submitStage = 'SUBMIT_STEP_CLAIM'; throw error; }
          submittedAt = timing.now();
          clickMayHaveBeenSent = true;
        }
      });
      if (!clicked) {
        clickMayHaveBeenSent = false;
        fail("WECHAT_SUBMIT_CLICK_MISSING", "视频号发表按钮在原子点击前漂移");
      }
      await timing.sleep(timing.pollMs);
      let snapshot = await evaluateFrame(session, draft.page, finalCompose.frame, "wechat.create.snapshot", WECHAT_CREATE_SNAPSHOT_EXPRESSION);
      if (snapshot?.directPublishVisible === true) {
        const directControl = await session.resolveUniqueTextClickable({
          page: draft.page,
          frame: finalCompose.frame,
          text: "直接发表",
          selectorCandidates: wechatDialogButtons()
        });
        if (directControl?.candidateCount !== 1 || !directControl?.binding || directControl.visible !== true ||
            directControl.disabled !== false || directControl.textMatched !== true) {
          fail("WECHAT_DIRECT_PUBLISH_CONTROL_AMBIGUOUS", "视频号直接发表确认控件不唯一或不可用", "UNCERTAIN");
        }
        const directClicked = await session.clickResolvedControl(directControl.binding, {
          expectedText: "直接发表",
          assertActive: input.assertActive,
          onBeforeMutation: async () => {
            await assertWechatSubmitCoverGuard(draft, finalCompose.frame, "UNCERTAIN");
            await input.assertActive?.();
            clickMayHaveBeenSent = true;
          }
        });
        if (!directClicked) fail("WECHAT_DIRECT_PUBLISH_CONTROL_DRIFT", "视频号直接发表控件点击紧前已漂移", "UNCERTAIN");
      } else if (snapshot?.originalityDecisionVisible === true) {
        fail("WECHAT_ORIGINALITY_DECISION_REQUIRED", "平台要求原创权益/同意选择，当前密封包未授权适配器代选", "UNCERTAIN");
      }

      const baselineIdentities = new Set(draft.baselineMatchingRowIdentities ?? []);
      const targetRows = (value) => {
        const matches = value?.matches ?? [];
        return matches.filter((row) => {
          const identity = stableWechatRowIdentity(row);
          return identity === null || !baselineIdentities.has(identity);
        });
      };
      // One managed inspection scope owns one LIST page (and, only under the
      // legacy explicit identity policy, one HOME page). Polls refresh these
      // pages instead of multiplying tabs. A present target is a result to
      // classify once, not a reason to keep waiting for hidden row IDs/status.
      const postcheckDeadline = timing.now() + Math.min(60_000, timing.submitTimeoutMs);
      const postcheckBudget = createReadonlyInspectionBudget(timing, Math.min(60_000, timing.submitTimeoutMs));
      const list = await withIndependentInspection("wechat-submit-list-verify", async (inspectionPages) => {
        const reuse = new Map();
        let last = null;
        for (let attempt = 0; attempt < 3 && timing.now() < postcheckDeadline; attempt += 1) {
          try {
            last = await inspectList(session, creatorInput, "wechat-submit-list-verify", timing, inspectionPages,
              { mutation: true, reuse, deadline: postcheckDeadline, budget: postcheckBudget });
          } catch (error) {
            if (error?.code === "WECHAT_MANAGEMENT_LIST_READ_UNCERTAIN") break;
            throw error;
          }
          if (timing.now() > postcheckDeadline) break;
          if (targetRows(last).length > 0 || last?.loginBlocked === true || last?.operatorBlocked === true ||
              (requireIdentity && last?.accountVerified !== true)) return last;
          if (attempt < 2 && timing.now() < postcheckDeadline) {
            await postcheckBudget.run(() => timing.sleep(Math.min(timing.pollMs, postcheckDeadline - timing.now())));
          }
        }
        fail("WECHAT_SUBMISSION_UNCONFIRMED", "发表后短时核验未找到当前作品行；保留提交事实，不自动重试", "UNCERTAIN");
      }, { budget: postcheckBudget });
      assertListAccess(list);
      const verifiedRows = targetRows(list);
      if (verifiedRows.length !== 1) fail("WECHAT_AMBIGUOUS_MANAGEMENT_ROWS", "发表后管理页未唯一识别本轮新增作品行", "UNCERTAIN");
      const verifiedRow = verifiedRows[0];
      const observedIdentity = stableWechatRowIdentity(verifiedRow);
      const visibleEvidence = preSubmitMatches.length === 0
        ? visibleWechatManagementEvidence(list, creatorInput, timing.now(), submittedAt,
          attestation.list.inspectionComplete === true && attestation.list.listRootVerified === true &&
          attestation.list.rowsScopedToList === true && attestation.list.rowsTruncated === false &&
          attestation.list.rawVisibleRowCount === attestation.list.rowCount) : null;
      const processing = visibleEvidence?.proof_scope === 'SUBMITTED_PROCESSING_ROW';
      // A 定时 post: the one new row (no match before the click) shows exactly
      // the scheduled time that was read back before the click.
      const scheduledLabel = draft.scheduleText ? wechatScheduledRowLabel(draft.scheduleText) : null;
      const scheduledRow = scheduledLabel !== null && preSubmitMatches.length === 0 && verifiedRow.status === "SCHEDULED" &&
        wechatRowShowsSchedule(verifiedRow.text, draft.scheduleText);
      if (draft.scheduleText && !scheduledRow) {
        // Never report success for a 定时 plan whose row is not the scheduled
        // one (e.g. the platform ignored 定时 and published at once).
        fail("WECHAT_SCHEDULE_MODE_UNCONFIRMED", `视频号发表后管理行未显示「${scheduledLabel}」，定时未确认`, "UNCERTAIN");
      }
      if ((observedIdentity === null && visibleEvidence === null && !scheduledRow) ||
          (boundSelfDraftIdentity !== null && observedIdentity !== boundSelfDraftIdentity)) {
        fail("WECHAT_MANAGEMENT_ROW_IDENTITY_UNCONFIRMED", "视频号发表后管理行未绑定到本次可跟踪行", "UNCERTAIN");
      }
      const observedState = verifiedRow.status;
      const submittedPresent = observedState === "UNKNOWN" && visibleEvidence !== null;
      if (!["PUBLISHED", "UNDER_REVIEW", "REJECTED"].includes(observedState) && !submittedPresent && !scheduledRow) {
        fail("WECHAT_SUBMISSION_STATE_UNCONFIRMED", `管理页目标行仍为${observedState}，不得自动重试`, "UNCERTAIN");
      }
      if (!verifiedRow.thumbnailPresent) {
        fail("WECHAT_MANAGEMENT_THUMBNAIL_UNCONFIRMED", "视频号管理行没有可见封面缩略图证据", "UNCERTAIN");
      }
      // Keep the original ID-based envelope untouched. A DOM without a hidden
      // platform ID gets a separate visible-row proof, never a synthetic ID.
      const finalManagement = observedIdentity !== null && !submittedPresent && !scheduledRow && !processing
        ? finalWechatManagementEnvelope(verifiedRow, observedState) : {};
      const submissionRef = operationRef("submit", input);
      await closeOwnedActionPage(session, draft.page).catch(() => {});
      pending.delete(input.uploadRef);
      return {
        accepted: true,
        origin: WECHAT_CHANNELS_ORIGIN,
        account: accountClaimKey,
        state: "SUBMITTED",
        submissionRef,
        platformState: observedState,
        managementRowDigest: finalManagement.managementRow?.digest ?? verifiedRow.digest,
        managementStatus: observedState,
        managementThumbnailPresent: true,
        ...finalManagement,
        ...(visibleEvidence ? { visibleManagementEvidence: visibleEvidence } : {}),
        ...(submittedPresent ? { submissionPresenceConfirmed: true, code: "WECHAT_SUBMITTED_PRESENT" } : {}),
        ...(scheduledRow ? { scheduleReadback: { row_label: scheduledLabel, verified: true },
          publicationModeEvidence: publicationModeEvidence({ platform: WECHAT_CHANNELS_PLATFORM, plan: input.plan, phase: "MANAGEMENT",
            intentId: input.intentId, packageDigest: input.packageDigest, sourceVideoSha256: draft.video?.sha256, targetId: draft.targetId,
            uploadRef: input.uploadRef, visibility: "PUBLIC", scheduleVerified: true, observedAt: timing.now() }) } : {}),
        finalPublicationVerified: false
      };
    } catch (error) {
      if (!clickMayHaveBeenSent) {
        const correctTitle = error?.code === 'WECHAT_SHORT_TITLE_CHARACTERS';
        if (!correctTitle) {
          await closeOwnedActionPage(session, draft.page).catch(() => {});
          pending.delete(input.uploadRef);
        }
        const wrapped=new AdapterOperationError(
          `视频号发布点击前重验未形成充分证据: ${String(error?.message || error)}`,
          // Round 8 (B2): a refused SUBMIT_CLICKED claim keeps its own code.
          { code: correctTitle || isAdapterStepHookFailure(error) ? error.code : "WECHAT_SUBMIT_CREATOR_RECHECK_UNVERIFIED", outcome: "DEFINITIVE_NOT_APPLIED" }
        );
        wrapped.receiptDiagnostic={schema_version:'wechat-submit-preflight-diagnostic.v1',stage:submitStage,
          underlying_code:typeof error?.code==='string'?error.code:'UNCLASSIFIED',actual_click_attempted:false};
        throw wrapped;
      }
      if (error instanceof AdapterOperationError) {
        throw new AdapterOperationError(error.message, { code: error.code, outcome: "UNCERTAIN" });
      }
      throw new AdapterOperationError(
        `视频号发表结果不确定: ${String(error?.message || error)}`,
        { code: "WECHAT_SUBMIT_RESULT_UNCERTAIN", outcome: "UNCERTAIN" }
      );
    }
  }

  async function inspectUploadReadiness(input) {
    assertWechatInput(input, "inspectUploadReadiness");
    const created = await inspectCreateWithIndependentIdentity(input, "wechat-readonly-compose-preflight");
    try {
      assertCreateAccess(created);
      assertFreshDraft(created.snapshot);
      return { form_ready: true, video_candidate_count: created.snapshot.videoFileInputCount,
        empty_video_candidate_count: created.snapshot.emptyVideoFileInputCount,
        file_selection_attempted: false, submit_attempted: false };
    } finally { if (created.actionPageOwned) await closeOwnedActionPage(session, created.page); }
  }

  async function inspectBoundCompose(input) {
    assertWechatInput(input, 'inspectBoundCompose');
    const readBound = sessionMethod(session,['readBoundActionPage'],'readBoundActionPage');
    const resolved = await readBound(input.composePageBinding);
    const frame = await defaultFrame(session,resolved.page,{urlIncludes:CREATE_FRAME_URL,purpose:'wechat-bound-compose-readonly'});
    const snapshot = await evaluateFrame(session,resolved.page,frame,'wechat.create.snapshot',WECHAT_CREATE_SNAPSHOT_EXPRESSION);
    if(input.inspectCoverContinuation===true) {
      const dialogCountExpression=`(() => {const dialogs=Array.from(document.querySelectorAll('${WX.dialog}')).filter(n=>{
        const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&
          /(编辑封面|上传封面|裁剪封面图)/.test(n.innerText||n.textContent||'');});
        return dialogs.filter(n=>!dialogs.some(other=>other!==n&&n.contains(other))).length;})`;
      const firstCount=await evaluateFrame(session,resolved.page,frame,'wechat.cover.resume-dialog-count',dialogCountExpression);
      await timing.sleep(250);
      const second=await evaluateFrame(session,resolved.page,frame,'wechat.create.snapshot',WECHAT_CREATE_SNAPSHOT_EXPRESSION);
      const secondCount=await evaluateFrame(session,resolved.page,frame,'wechat.cover.resume-dialog-count',dialogCountExpression);
      const after=await readBound(input.composePageBinding);
      if(after.page!==resolved.page)fail('WECHAT_COMPOSE_STATE_LOST','封面只读取样期间原页面已替换');
      const firstProof=coverPreviewProof(snapshot),secondProof=coverPreviewProof(second);
      const access=[snapshot,second].every(s=>s?.microappNotMounted!==true&&s?.loginBlocked===false&&s.operatorBlocked===false&&s.uploadReady===true);
      const open=firstCount===1&&secondCount===1&&snapshot?.coverDialogOpen===true&&second?.coverDialogOpen===true;
      const closed=firstCount===0&&secondCount===0&&snapshot?.coverDialogOpen===false&&second?.coverDialogOpen===false&&
        snapshot?.coverApplied===true&&second?.coverApplied===true&&firstProof.candidateCount===1&&secondProof.candidateCount===1&&
        firstProof.digest!==null&&firstProof.digest===secondProof.digest;
      const emptyUpload=open?await evaluateFrame(session,resolved.page,frame,'wechat.cover.empty-upload',WECHAT_EMPTY_COVER_UPLOAD_EXPRESSION):null;
      return {bound_page_verified:true,cover_resume_state:{empty_upload:emptyUpload,dialog_open:typeof second?.coverDialogOpen==='boolean'?second.coverDialogOpen:null,
        dialog_count:Number.isSafeInteger(secondCount)?secondCount:null,applied_preview_count:secondProof.candidateCount,
        applied_preview_sha256:secondProof.digest,stable:access&&(open||closed)},publication_or_retry_permission:false};
    }
    const publishControl = typeof session.resolveUniqueTextClickable==='function'
      ? await session.resolveUniqueTextClickable({page:resolved.page,frame,text:'发表',selectorCandidates:wechatPublishCandidates(),inspectOnly:true}) : null;
    const coverControl = typeof session.resolveUniqueTextClickable==='function'
      ? await session.resolveUniqueTextClickable({page:resolved.page,frame,text:'编辑',
        selectorCandidates:[...wechatLookupParts(WX_COVER_EDIT_BUTTON),...wechatLookupParts(WX_COVER_EDIT_BUTTON_WRAP)],inspectOnly:true}) : null;
    const file = await evaluateFrame(session,resolved.page,frame,'wechat.file.binding',WECHAT_FILE_BINDING_EXPRESSION,{mediaKind:'video'});
    const preview = await evaluateFrame(session,resolved.page,frame,'wechat.video.preview',WECHAT_VIDEO_PREVIEW_EXPRESSION,
      {expectedSize:input.sourceVideo.byteSize,expectedSha256:input.sourceVideo.sha256});
    const cover=await evaluateFrame(session,resolved.page,frame,'wechat.file.binding',WECHAT_FILE_BINDING_EXPRESSION,{mediaKind:'image'});
    const thumbnails=await evaluateFrame(session,resolved.page,frame,'wechat.cover.readonly-candidates',WECHAT_SELECT_UPLOADED_COVER_EXPRESSION,{select:false});
    const cachedCover=snapshot?.coverDialogOpen===false&&typeof session.readWechatAppliedCoverResource==='function'
      ?await session.readWechatAppliedCoverResource({page:resolved.page,frame}):null;
    const details=input.sourceCover?await evaluateFrame(session,resolved.page,frame,'wechat.cover.readonly-preview-bytes',WECHAT_COVER_PREVIEW_DETAILS_EXPRESSION,
      {expectedSize:input.sourceCover.byteSize,expectedSha256:input.sourceCover.sha256,expectedDataUrl:input.sourceCover.dataUrl??null,
        mode:snapshot?.coverDialogOpen===true?'READ_ARTIFACTS':'READ_APPLIED_ARTIFACTS',cachedCover,sourceCrop:input.sourceCrop??null}):[];
    const after = await readBound(input.composePageBinding);
    if (after.page !== resolved.page) fail('WECHAT_COMPOSE_STATE_LOST','只读检查期间原页面已替换');
    let coverScreenshot=null,coverViewAdjusted=false;
    if(snapshot?.coverDialogOpen===false && snapshot?.uploadReady===true && snapshot?.loginBlocked===false && snapshot?.operatorBlocked===false &&
      typeof session.screenshotEvidence==='function') {
      try {
        coverViewAdjusted=await evaluateFrame(session,resolved.page,frame,'wechat.cover.screenshot-position',`(() => {
          const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
          const nodes=Array.from(document.querySelectorAll('${WX.verticalCoverImage}')).filter(visible);
          if(nodes.length!==1)return false;nodes[0].scrollIntoView({block:'center',inline:'nearest'});return true;
        })`);
        coverScreenshot=await session.screenshotEvidence(resolved.page,'wechat-bound-applied-cover');
      }catch{}
    }
    return {bound_page_verified:true,cover_control_observation:coverControl?.readOnly===true?{...coverControl.observation,action_key:'compose.cover_edit_button',selector_keys:['cover_edit_button','cover_edit_button_wrap']}:null,publish_control_observation:publishControl?.readOnly===true?publishControl.observation:null,microapp_mounted:snapshot?.microappNotMounted !== true,
      upload_ready:snapshot?.uploadReady === true,cover_edit_ready:snapshot?.coverEditReady === true,
      selected_video_file_count:Number.isSafeInteger(file?.selectedFileCount)?file.selectedFileCount:null,
      video_sha256_matched:file?.observedSha256 === input.sourceVideo.sha256 && file?.observedSize === input.sourceVideo.byteSize,
      preview_video_count:preview?.count,preview_source_kind:preview?.sourceKind,preview_reason:preview?.reason,
      preview_sha256_matched:preview?.sha256Matched===true,
      preview_duration_ms:preview?.durationMs,preview_width:preview?.width,preview_height:preview?.height,
      description_present:typeof snapshot?.description === 'string' && snapshot.description.length>0,
      short_title_present:typeof snapshot?.shortTitle === 'string' && snapshot.shortTitle.length>0,
      cover_dialog_open:snapshot?.coverDialogOpen===true,
      selected_cover_file_count:cover?.selectedFileCount,
      cover_file_sha256_matched:Boolean(input.sourceCover && cover?.observedSha256===input.sourceCover.sha256 && cover?.observedSize===input.sourceCover.byteSize),
      cover_dialog_count:thumbnails?.dialogCount,cover_thumbnail_count:thumbnails?.candidateCount,
      cover_preview_details:details,
      cover_resource_diagnostic:cachedCover?{status:cachedCover.status,stage:cachedCover.stage,transport:cachedCover.transport,
        source_host:cachedCover.source_host,remote_read_attempted:cachedCover.remote_read_attempted===true,resource_count:cachedCover.resource_count,matching_count:cachedCover.matching_count}:null,
      cover_screenshot_evidence:coverScreenshot,
      cover_view_adjusted:coverViewAdjusted===true,
      publish_button_count:Number.isSafeInteger(snapshot?.publishButton?.candidateCount)?snapshot.publishButton.candidateCount:null,
      publish_button_enabled:snapshot?.publishButton?.exists===true && snapshot.publishButton.disabled===false,
      login_blocked:snapshot?.loginBlocked===true,operator_blocked:snapshot?.operatorBlocked===true,
      publication_or_retry_permission:false};
  }

  async function completeBoundCompose(input) {
    assertPublicationModeImplemented(WECHAT_CHANNELS_PLATFORM, input?.plan);
    if(input?.composePageBinding?.state?.state!=='OWNED' && !(input?.composePageBinding?.state?.state==='FILE_BOUND' && (input.copyRevision || input.selectFirstCoverInOpenDialog===true || input.coverContinuationVerified===true || input.finishExistingCover===true || input.finalizeAppliedCover===true))) fail('WECHAT_COMPOSE_BINDING_INVALID','只允许有Host证据的未准备原页继续');
    return upload({...input,resumeOwnedBinding:input.composePageBinding},ownedContinuationKey);
  }
  // PB-08: read-only login / account / permission check of an open page.
  const preflight = createPreflightReader(WECHAT_CHANNELS_PLATFORM, { clock: typeof clock === 'function' ? clock : undefined });
  // Round 3 (PB-02): WeChat lookups now come from its map, so its receipts carry selector evidence too.
  const selectorMark = () => ({ driver: WECHAT_SELECTORS.mark(), module: 0 });
  const selectorEvidence = (since = null) => WECHAT_SELECTORS.evidence({ since: since?.driver ?? null });
  return Object.freeze({ readAccountIdentity, readAccountManagement, readCreator, inspectUploadReadiness, inspectBoundCompose, completeBoundCompose, upload, resumeCompose, preflightSubmit, submit, preflight, selectorMark, selectorEvidence });
}
