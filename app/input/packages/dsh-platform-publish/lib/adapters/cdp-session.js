import { PLATFORM_ORIGINS } from "../platform-registry.js";
import { WX } from "./wechat-selectors.js";
import { selectorRuntimeFor } from "./selector-map.js";
import { PREFLIGHT_PAGES } from "./preflight.js";
import { consoleErrorsSince, networkErrorsSince, recordPageConsole } from './failure-bundle.js';
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";

const FIXED_ENDPOINT = "http://127.0.0.1:9333";
const SUBMIT_TOKEN_PROPERTY = "__baishangSubmitToken";
const TEXT_TOKEN_PROPERTY = "__baishangTextToken";
const FILE_INPUT_TOKEN_PROPERTY = "__baishangFileInputToken";
const DIALOG_TOKEN_PROPERTY = "__baishangDialogToken";
const DIALOG_CONTROL_TOKEN_PROPERTY = "__baishangDialogControlToken";
const DIALOG_CONTROL_MARKER_ATTRIBUTE = "data-baishang-dialog-control";
const WECHAT_SCREENSHOT_POLICY = "WECHAT_EMPTY_CREATE_NO_SENSITIVE_VISUALS_V1";
const HEX64 = /^[0-9a-f]{64}$/;
export const DOUYIN_EXISTING_DRAFT_READ_EXPRESSION = `(({mode})=>{
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const visible=n=>{if(!n?.isConnected)return false;const r=n.getBoundingClientRect(),s=getComputedStyle(n);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0';};
  const body=norm(document.body?.innerText);
  if(/扫码登录|请登录|验证码|重新登录|是否保存|确认离开|确定放弃|丢弃更改/.test(body))return {status:'BLOCKED_UI'};
  // Round 8 (owner, 14 Oct): the old-draft check never clicks 继续编辑 (that opened the draft
  // in an editor). It reads only what the upload page shows: the one old-draft prompt.
  if(mode==='PROMPT') {
    const prompts=(body.match(/你还有上次未发布的视频，是否继续编辑[？?]/g)||[]).length;
    if(prompts!==1)return {status:'PROMPT_NOT_UNIQUE',prompt_count:prompts};
    const nodes=Array.from(document.querySelectorAll('button,a,span,div'));
    if(nodes.length>2000)return {status:'NODE_LIMIT'};
    const controls=nodes.filter(n=>visible(n)&&norm(n.innerText||n.textContent)==='继续编辑'&&
      !Array.from(n.children).some(c=>norm(c.innerText||c.textContent)==='继续编辑'));
    return {status:'DRAFT_PROMPT_READ',prompt_count:1,continue_control_count:controls.length,title_candidates:[],description_candidates:[],videos:[],
      source_bytes_verified:false,publication_or_retry_permission:false};
  }
  if(mode!=='READ')return {status:'MODE_INVALID'};
  const titles=Array.from(document.querySelectorAll('input:not([type]),input[type="text"],textarea')).filter(visible)
    .filter(n=>/标题/.test(n.getAttribute('placeholder')||n.getAttribute('aria-label')||''));
  const editors=Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(visible);
  const videos=Array.from(document.querySelectorAll('video')).filter(visible);
  return {status:'DRAFT_SURFACE_READ',title_candidates:titles.slice(0,4).map(n=>String(n.value||'').slice(0,100)),
    description_candidates:editors.slice(0,4).map(n=>norm(n.innerText||n.textContent).slice(0,2000)),
    videos:videos.slice(0,4).map(n=>({duration:Number.isFinite(n.duration)?n.duration:null,width:n.videoWidth||null,height:n.videoHeight||null})),
    source_bytes_verified:false,publication_or_retry_permission:false};
})`;
// Round 3 (PB-02): management-reader lookups compiled from the selector maps.
// Each call records which map strategies the reader used (selector evidence).
// Round 5 (B5): `as` "list" gives the parts; "verbatim" gives the CSS exactly as
// written in the map (for lists whose page code and fake documents compare text).
function managementCss(platform, entries) {
  const rt = selectorRuntimeFor(platform);
  const out = {};
  for (const [key, [target, options, as]] of Object.entries(entries)) {
    const lookup = rt.compiled("management", target, options ?? {});
    rt.note("management", target, lookup);
    out[key] = as === "verbatim" ? rt.verbatim("management", target) : as ? [...lookup.parts] : lookup.css;
  }
  return out;
}
const douyinManagementCss = () => managementCss("douyin", {
  listRoot: ["list_root"], listBody: ["list_body"], rowV2: ["row", { indexes: [2] }], rowV1: ["row_v1", null, true],
  titleV2: ["row_title", { indexes: [0] }], titleV1: ["row_title", { indexes: [1] }], descriptionV1: ["row_description_v1"],
  status: ["row_status"], time: ["row_time"], privacyMark: ["row_privacy_mark"],
  // Round 5 (B5)
  searchInput: ["search_input"], totalCount: ["total_count", null, "verbatim"], emptyCandidates: ["empty_candidates", null, "verbatim"],
  listContainers: ["list_containers", null, "verbatim"], pageError: ["page_error", null, "verbatim"], coverThumb: ["row_cover_thumb", null, "verbatim"],
});
// Round 5 (B5): the 作品管理 search and list-shell lookups of the Douyin filter.
const douyinFilterCss = () => managementCss("douyin", {
  searchInput: ["search_input"], listRoot: ["list_root"], listScroll: ["list_scroll"], rowV2: ["row", { indexes: [2] }],
});
const singleClassName = css => /^\.([A-Za-z_][\w-]*)$/.exec(css)?.[1] ?? (() => { throw new Error(`not one class selector: ${css}`); })();
const kuaishouManagementCss = () => {
  const css = managementCss("kuaishou", {
    worksRoot: ["works_root"], list: ["list"], row: ["row"], emptyRegion: ["empty_region"], emptyTips: ["empty_tips"], privacyLabel: ["row_privacy_label"],
    // Round 5 (B5)
    searchBox: ["search_box"], activeTab: ["active_tab"], dateInputs: ["date_range_inputs"],
    status: ["row_status"], time: ["row_date"],
  });
  return { ...css, rowClass: singleClassName(css.row) };
};
// Round 5 (B5): the shared AIGC disclosure read runs on Douyin and Kuaishou; each map holds the same census.
const aigcControlsCss = page => {
  const platform = pageOrigin(page) === PLATFORM_ORIGINS.kuaishou ? "kuaishou" : "douyin";
  return selectorRuntimeFor(platform).compiled("compose", "aigc_controls").parts.join(",");
};

export const WECHAT_MANAGEMENT_HOVER_EXPRESSION = `(({expectedRowText,phase='MENU',viewport,coordinateSpace='FRAME'})=>{
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const rect=n=>coordinateSpace==='TOP'?Element.prototype.getBoundingClientRect.call(n):n.getBoundingClientRect();
  const owner=n=>coordinateSpace==='TOP'?Object.getOwnPropertyDescriptor(Node.prototype,'ownerDocument').get.call(n):n.ownerDocument;
  const visible=n=>{if(!n?.isConnected)return false;const r=rect(n);if(r.width<=0||r.height<=0)return false;
    for(let p=n,depth=0;p&&depth<32;p=p.parentElement||p.getRootNode?.()?.host,depth++){const s=getComputedStyle(p);if(p.hidden||s.display==='none'||s.visibility==='hidden'||s.opacity==='0')return false;}return true;};
  const roots=[document];
  if(coordinateSpace==='TOP') {
    if(location.href!=='https://channels.weixin.qq.com/platform/post/list')return {status:'HOVER_TOP_ROUTE_DRIFT'};
    for(let i=0;i<roots.length;i++) {
      const nodes=Array.from(roots[i].querySelectorAll('*'));
      if(nodes.length>4000||roots.length>32)return {status:'HOVER_ROOT_CENSUS_LIMIT'};
      for(const n of nodes)if(n.shadowRoot&&!roots.includes(n.shadowRoot))roots.push(n.shadowRoot);
    }
  }
  const lists=roots.flatMap(root=>Array.from(root.querySelectorAll('${WX.listBody}'))).filter(visible);
  if(lists.length!==1)return {status:'LIST_NOT_UNIQUE',list_count:lists.length};
  const rows=Array.from(lists[0].children).filter(n=>n.classList.contains('${WX.rowClass}')&&visible(n)&&norm(n.innerText||n.textContent)===expectedRowText);
  if(rows.length!==1)return {status:'ROW_NOT_UNIQUE'};
  const point=(target,x,y)=>{
    if(coordinateSpace==='TOP') {
      if(owner(target)!==document||!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=viewport.width||y>=viewport.height)return {status:'HOVER_TOP_GEOMETRY_UNVERIFIED',owner_document_matches:owner(target)===document,point:{x,y},viewport};
      let hit=Document.prototype.elementFromPoint.call(document,x,y);
      for(let depth=0;hit?.shadowRoot&&depth<32;depth++){const inner=ShadowRoot.prototype.elementFromPoint.call(hit.shadowRoot,x,y);if(!inner||inner===hit)break;hit=inner;}
      if(!hit||!(hit===target||Node.prototype.contains.call(target,hit)))return {status:'HOVER_TOP_HIT_TEST_FAILED',
        candidates:[{rect:{left:x,top:y,width:0,height:0},ancestors:hit?[{tag:hit.tagName,classes:String(hit.className||'').slice(0,160)}]:[]}]};
    }
    return {status:'HOVER_POINT_BOUND',x,y,coordinate_space:coordinateSpace,root_count:roots.length};
  };
  if(phase==='ROW') {
    rows[0].scrollIntoView({block:'nearest',inline:'nearest'});
    const r=rect(rows[0]);
    const x=Math.max(r.left+2,Math.min(r.left+20,viewport.width-2));
    const y=Math.max(r.top+2,Math.min(r.top+20,viewport.height-2));
    if(x>=r.right||y>=r.bottom)return {status:'HOVER_POINT_OUTSIDE_VIEWPORT'};
    return point(rows[0],x,y);
  }
  if(phase!=='MENU')return {status:'HOVER_PHASE_INVALID'};
  const raw=Array.from(rows[0].querySelectorAll('${WX.popoverTarget}'));
  const candidates=raw.filter(visible);
  if(candidates.length!==1)return {status:'HOVER_CONTROL_NOT_UNIQUE',candidate_count:candidates.length,raw_candidate_count:raw.length,
    candidates:raw.slice(0,4).map(n=>{const r=n.getBoundingClientRect();const chain=[];
      for(let p=n,depth=0;p&&depth<12;p=p.parentElement,depth++){const s=getComputedStyle(p);chain.push({tag:p.tagName,classes:String(p.className||'').slice(0,160),display:s.display,visibility:s.visibility,opacity:s.opacity,hidden:p.hidden===true});}
      return {rect:{left:r.left,top:r.top,width:r.width,height:r.height},ancestors:chain};})};
  const target=candidates[0];target.scrollIntoView({block:'nearest',inline:'nearest'});
  if(!visible(target))return {status:'HOVER_CONTROL_NOT_VISIBLE'};
  const r=rect(target);
  return point(target,r.left+r.width/2,r.top+r.height/2);
})`;
export const WECHAT_CONTROL_EXPRESSION = `(({action,text,selectors,dialogOnly,marker,pointer})=>{
  const property='__baishangDefaultControl';
  const attribute='data-baishang-cover-control';
  const norm=v=>String(v||'').replace(/\\s+/g,' ').trim();
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected===true && !n.hidden && s.display!=='none' && s.visibility!=='hidden' && r.width>0 && r.height>0;};
  const enabled=n=>n.disabled!==true && n.getAttribute?.('aria-disabled')!=='true' && !/(?:^|\\s)disabled(?:\\s|$)/i.test(String(n.className||''));
  const dialogs=dialogOnly?Array.from(document.querySelectorAll('${WX.dialog}')).filter(visible):[];
  if(dialogOnly && dialogs.length!==1) return {candidateCount:0,dialogCount:dialogs.length,valid:false};
  const root=dialogOnly?dialogs[0]:document;
  const nodes=Array.from(root.querySelectorAll(selectors.join(',')));
  // The live editor has 86 buttons, most belonging to unrelated formatting
  // controls. Bound the raw census separately from the exact-text target set.
  if(nodes.length>256) return {candidateCount:nodes.length,totalCount:nodes.length,matchedCount:null,markerConflict:false,reason:'CANDIDATE_LIMIT',valid:false};
  const eligible=nodes.filter(n=>visible(n)&&enabled(n)&&norm(n.innerText||n.textContent)===text);
  const result={candidateCount:eligible.length,totalCount:nodes.length,matchedCount:nodes.filter(n=>norm(n.innerText||n.textContent)===text).length,
    markerConflict:eligible.some(n=>Object.hasOwn(n,property)),reason:eligible.length===1?'UNIQUE':eligible.length>1?'AMBIGUOUS':'NO_ELIGIBLE',dialogCount:dialogs.length,valid:false};
  if(action==='INSPECT') {
    const matched=nodes.filter(n=>norm(n.innerText||n.textContent)===text),only=matched.length===1?matched[0]:null;
    result.selectorCounts=selectors.map(selector=>root.querySelectorAll(selector).length);
    result.visible=only?visible(only):null;result.enabled=only?enabled(only):null;
    result.markerConflict=only?Object.hasOwn(only,property)||pointer&&only.hasAttribute(attribute):false;
    result.pointerHit=null;result.pointerSurface=null;
    if(pointer&&only&&visible(only)&&enabled(only)) {
      const target=only.closest('.vertical-img-wrap'),r=only.getBoundingClientRect(),surface=target?.getRootNode?.()??document;
      result.pointerSurface=surface===document?'DOCUMENT':'SHADOW_ROOT';
      if(target&&typeof surface.elementFromPoint==='function') {const hit=surface.elementFromPoint(r.left+r.width/2,r.top+r.height/2);result.pointerHit=!!hit&&target.contains(hit);}
    }
    result.reason=eligible.length!==1?result.reason:result.markerConflict?'MARKER_CONFLICT':pointer&&result.pointerHit===null?'HIT_TEST_UNAVAILABLE':pointer&&!result.pointerHit?'POINTER_OBSCURED':'UNIQUE';
    result.valid=result.reason==='UNIQUE';return result;
  }
  if(action==='CLEANUP') {for(const n of nodes) if(n[property]===marker) {delete n[property];if(n.getAttribute(attribute)===marker)n.removeAttribute(attribute);}return result;}
  if(eligible.length!==1) return result;
  const node=eligible[0];
  if(action==='INSPECT') {result.valid=!result.markerConflict;if(result.markerConflict)result.reason='MARKER_CONFLICT';return result;}
  if(action==='BIND') {
    if(Object.hasOwn(node,property) || pointer && node.hasAttribute(attribute)) return result;
    Object.defineProperty(node,property,{value:marker,configurable:true});
    if(pointer) node.setAttribute(attribute,marker);
  } else if(node[property]!==marker) return result;
  if(pointer) {
    if(node.getAttribute(attribute)!==marker) return result;
    if(action==='CHECK') {
      // The platform label is pointer-events:none; its cover parent owns the real hit area.
      const target=node.closest('.vertical-img-wrap'),r=node.getBoundingClientRect(),root=target?.getRootNode?.();
      if(!target)return result;
      const hit=(typeof root?.elementFromPoint==='function'?root:document).elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      if(!hit || !target.contains(hit)) return result;
    }
  }
  result.valid=true;
  if(action==='CLICK') {delete node[property];node.click();result.clicked=true;}
  return result;
})`;
const ALLOWED_ORIGINS = new Set(Object.values(PLATFORM_ORIGINS));

function bridgeError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.outcome = "DEFINITIVE_NOT_APPLIED";
  return error;
}

function bridgeUncertainError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.outcome = "UNCERTAIN";
  return error;
}

function timedOut(error) {
  return error?.name === "TimeoutError" || error?.code === "ETIMEDOUT";
}

function navigationFailure(error) {
  // Raw transport errors can contain private URLs. Navigation may already have
  // changed the page; classify without retaining the message or replaying it.
  if (timedOut(error)) return bridgeUncertainError("CDP_NAVIGATION_TIMEOUT", "页面导航超时；保留原任务，只读核对当前页面，不自动重放操作");
  if (error?.name === "TargetClosedError" || /(?:target|page|context|browser).*(?:closed|disconnected)|connection closed/iu.test(String(error?.message ?? ""))) {
    return bridgeUncertainError("CDP_NAVIGATION_DISCONNECTED", "页面或浏览器连接已关闭；恢复连接后沿原任务核验，不自动重放操作");
  }
  return bridgeUncertainError("CDP_NAVIGATION_FAILED", "页面导航未确认；只读核对原任务页面，不自动重放操作");
}

function assertNavigationTarget(page, target, loginLanding) {
  const expected = new URL(target);
  if (!alive(page)) throw bridgeUncertainError("CDP_NAVIGATION_DISCONNECTED", "导航后页面已关闭；保留原任务，不自动重放操作");
  let current;
  try { current = new URL(page.url()); } catch { throw navigationFailure(null); }
  if (current.origin !== expected.origin) throw bridgeUncertainError("CDP_NAVIGATION_ORIGIN_DRIFT", "导航结果不在预期平台来源，尚未判定登录状态");
  if (loginLanding !== undefined && current.href === loginLanding) return;
  if (current.pathname !== expected.pathname || current.search !== expected.search || current.hash !== expected.hash || current.username || current.password) {
    throw bridgeUncertainError("CDP_NAVIGATION_ROUTE_DRIFT", "导航结果不在预期页面，尚未判定登录状态；保留原任务并只读核验");
  }
}

function wechatTextBindingError(code, message, {
  candidateCount = -1,
  eligibleCount = -1,
  reason = "READ_FAILED"
} = {}) {
  const error = bridgeError(code, message);
  Object.defineProperty(error, "wechatTextBindingObservation", {
    value: Object.freeze({
      candidate_count: Number.isSafeInteger(candidateCount) ? Math.min(Math.max(candidateCount, -1), 65) : -1,
      eligible_count: Number.isSafeInteger(eligibleCount) ? Math.min(Math.max(eligibleCount, -1), 65) : -1,
      reason
    }),
    enumerable: false,
    configurable: false,
    writable: false
  });
  return error;
}

function safeTarget(origin, url) {
  if (!ALLOWED_ORIGINS.has(origin)) throw bridgeError("CDP_ORIGIN_BLOCKED", "平台origin不在固定白名单");
  let parsed;
  try { parsed = new URL(url); } catch { throw bridgeError("CDP_URL_INVALID", "平台URL无效"); }
  if (parsed.origin !== origin || parsed.username || parsed.password || parsed.protocol !== "https:") {
    throw bridgeError("CDP_URL_BLOCKED", "平台URL与固定origin不一致");
  }
  return parsed.href;
}

async function secureUploadPath(path) {
  if (typeof path !== "string" || !isAbsolute(path)) throw bridgeError("UPLOAD_PATH_INVALID", "上传路径必须是Host密封绝对路径");
  const info = await lstat(path).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink()) {
    throw bridgeError("UPLOAD_PATH_INVALID", "上传路径必须是非链接常规文件");
  }
  const actual = await realpath(path);
  if (actual !== path) throw bridgeError("UPLOAD_PATH_INVALID", "上传路径必须是已规范化的Host密封路径");
  return actual;
}

function alive(page) {
  return page && !page.isClosed();
}

function normalized(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function pageOrigin(page) {
  try { return new URL(page.url()).origin; } catch { return "INVALID_ORIGIN"; }
}

const NO_DIALOG_SHOWING = /(?:Page\.)?handleJavaScriptDialog:\s*No dialog is showing/iu;

function requestShape(first, second) {
  if (typeof first === "string") return { origin: first, url: second, returnPageOnly: true, exclusive: false };
  if (!first || typeof first !== "object") throw new TypeError("getPage request is required");
  return { ...first, returnPageOnly: first.purpose === undefined && first.exclusive === undefined };
}

function frameTarget(frame) {
  const target = frame?.frame ?? frame;
  if (!target || typeof target.locator !== "function") throw bridgeError("FRAME_CONTEXT_INVALID", "iframe default context无效");
  return target;
}

async function firstExistingLocator(target, selectorCandidates, { index = 0, preserveCollection = false } = {}) {
  if (!Array.isArray(selectorCandidates) || selectorCandidates.length === 0) throw new TypeError("selectorCandidates are required");
  for (const selector of selectorCandidates) {
    if (typeof selector !== "string" || !selector.trim()) continue;
    const all = target.locator(selector);
    const count = await all.count();
    if (count === 0) continue;
    if (preserveCollection) return all;
    if (index === "last") return all.last();
    if (Number.isInteger(index) && index >= 0 && index < count) return all.nth(index);
    return all.first();
  }
  return null;
}

async function bindUniqueWechatTextHandle(target, selectorCandidates, semanticRole) {
  if (!["WECHAT_SHORT_TITLE", "WECHAT_DESCRIPTION"].includes(semanticRole)) {
    throw new TypeError("unsupported WeChat editor semantic role");
  }
  if (!Array.isArray(selectorCandidates) || selectorCandidates.length === 0) {
    throw new TypeError("selectorCandidates are required");
  }
  const selectors = selectorCandidates.filter((selector) => typeof selector === "string" && selector.trim());
  if (selectors.length === 0) throw new TypeError("selectorCandidates are required");
  const token = randomUUID();
  const candidates = target.locator(selectors.join(","));
  let handles;
  try {
    handles = await candidates.elementHandles();
  } catch {
    throw wechatTextBindingError(
      "TEXT_INPUT_MISSING",
      "视频号文本输入框候选集无法读取",
      { reason: "CANDIDATE_READ_FAILED" }
    );
  }
  const disposeAll = async (except = null) => Promise.all(handles.map(async (handle) => {
    if (handle !== except && typeof handle?.dispose === "function") await handle.dispose().catch(() => {});
  }));
  if (handles.length > 64) {
    await disposeAll();
    throw wechatTextBindingError(
      "TEXT_INPUT_AMBIGUOUS",
      "视频号目标文本输入框候选过多，禁止猜测目标",
      { candidateCount: handles.length, reason: "TOO_MANY_CANDIDATES" }
    );
  }
  const states = await Promise.all(handles.map(async (handle) => {
    try {
      return await handle.evaluate((node, role) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        const visible = node.isConnected === true && node.hidden !== true &&
          node.getAttribute?.("aria-hidden") !== "true" && style.display !== "none" &&
          style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        const enabled = node.disabled !== true && node.readOnly !== true &&
          node.hasAttribute?.("disabled") !== true && node.hasAttribute?.("readonly") !== true &&
          node.getAttribute?.("aria-disabled") !== "true";
        const editable = role === "WECHAT_SHORT_TITLE"
          ? ["INPUT", "TEXTAREA"].includes(String(node.tagName || "").toUpperCase())
          : (node.isContentEditable === true || node.getAttribute?.("contenteditable") === "true");
        return { eligible: visible && enabled && editable };
      }, semanticRole);
    } catch {
      return { eligible: false, readFailed: true };
    }
  }));
  const eligibleIndexes = states.map((state, index) => state.eligible === true ? index : -1).filter((index) => index >= 0);
  const readFailed = states.some((state) => state.readFailed === true);
  if (readFailed || eligibleIndexes.length !== 1) {
    await disposeAll();
    throw wechatTextBindingError(
      !readFailed && eligibleIndexes.length > 1 ? "TEXT_INPUT_AMBIGUOUS" : "TEXT_INPUT_MISSING",
      readFailed
        ? "视频号文本输入框候选集未能完整读取"
        : eligibleIndexes.length > 1
        ? "视频号目标文本输入框不唯一，禁止猜测目标"
        : "视频号唯一可见可编辑文本输入框未出现",
      {
        candidateCount: handles.length,
        eligibleCount: eligibleIndexes.length,
        reason: readFailed ? "CANDIDATE_READ_FAILED" : (eligibleIndexes.length > 1 ? "AMBIGUOUS" : "NO_ELIGIBLE")
      }
    );
  }
  const handle = handles[eligibleIndexes[0]];
  const markerState = await handle.evaluate((node, { marker, property }) => {
    if (node.isConnected !== true) return "DETACHED_BEFORE_BIND";
    if (Object.prototype.hasOwnProperty.call(node, property)) return "MARKER_CONFLICT";
    Object.defineProperty(node, property, { value: marker, configurable: true, enumerable: false, writable: false });
    return node[property] === marker ? "BOUND" : "MARKER_WRITE_FAILED";
  }, { marker: token, property: TEXT_TOKEN_PROPERTY }).catch(() => "READ_FAILED");
  if (markerState !== "BOUND") {
    await disposeAll();
    throw wechatTextBindingError(
      "TEXT_INPUT_MISSING",
      "视频号文本输入框在绑定前已失效",
      { candidateCount: handles.length, eligibleCount: 1, reason: markerState }
    );
  }
  await disposeAll(handle);
  return {
    handle,
    token,
    semanticRole,
    candidates
  };
}

async function assertUniqueWechatTextCandidateSet(candidates, semanticRole, token) {
  let handles;
  try {
    handles = await candidates.elementHandles();
  } catch {
    throw wechatTextBindingError(
      "TEXT_INPUT_BINDING_DRIFT",
      "视频号文本输入框候选集在首次变更前无法读取",
      { reason: "CANDIDATE_READ_FAILED" }
    );
  }
  const disposeAll = async () => Promise.all(handles.map(async (handle) => {
    if (typeof handle?.dispose === "function") await handle.dispose().catch(() => {});
  }));
  if (handles.length > 64) {
    await disposeAll();
    throw wechatTextBindingError(
      "TEXT_INPUT_BINDING_DRIFT",
      "视频号文本输入框候选集在首次变更前不再唯一",
      { candidateCount: handles.length, reason: "TOO_MANY_CANDIDATES" }
    );
  }
  const states = await Promise.all(handles.map(async (handle) => {
    try {
      return await handle.evaluate((node, { role, marker, property }) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        const visible = node.isConnected === true && node.hidden !== true &&
          node.getAttribute?.("aria-hidden") !== "true" && style.display !== "none" &&
          style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        const enabled = node.disabled !== true && node.readOnly !== true &&
          node.hasAttribute?.("disabled") !== true && node.hasAttribute?.("readonly") !== true &&
          node.getAttribute?.("aria-disabled") !== "true";
        const editable = role === "WECHAT_SHORT_TITLE"
          ? ["INPUT", "TEXTAREA"].includes(String(node.tagName || "").toUpperCase())
          : (node.isContentEditable === true || node.getAttribute?.("contenteditable") === "true");
        return { eligible: visible && enabled && editable, marked: node[property] === marker };
      }, { role: semanticRole, marker: token, property: TEXT_TOKEN_PROPERTY });
    } catch {
      return { eligible: false, marked: false, readFailed: true };
    }
  }));
  const readFailed = states.some((state) => state.readFailed === true);
  const eligibleIndexes = states.map((state, index) => state.eligible === true ? index : -1).filter((index) => index >= 0);
  const markedEligible = eligibleIndexes.length === 1 && states[eligibleIndexes[0]].marked === true;
  await disposeAll();
  if (readFailed) {
    throw wechatTextBindingError(
      "TEXT_INPUT_BINDING_DRIFT",
      "视频号文本输入框候选集在首次变更前未能完整读取",
      { candidateCount: handles.length, eligibleCount: eligibleIndexes.length, reason: "CANDIDATE_READ_FAILED" }
    );
  }
  if (eligibleIndexes.length !== 1) {
    throw wechatTextBindingError(
      "TEXT_INPUT_BINDING_DRIFT",
      eligibleIndexes.length > 1
        ? "视频号文本输入框候选集在首次变更前不再唯一"
        : "视频号文本输入框在首次变更前已不可用",
      {
        candidateCount: handles.length,
        eligibleCount: eligibleIndexes.length,
        reason: eligibleIndexes.length > 1 ? "AMBIGUOUS" : "NO_ELIGIBLE"
      }
    );
  }
  if (!markedEligible) {
    throw wechatTextBindingError(
      "TEXT_INPUT_BINDING_DRIFT",
      "视频号文本输入框在首次变更前已替换标记节点",
      { candidateCount: handles.length, eligibleCount: 1, reason: "TOKEN_DRIFT" }
    );
  }
}

async function firstVisibleTextLocator(target, text, { exact = true, selectorCandidates = null, strictSelectorCandidates = false } = {}) {
  const scope = target;
  if (Array.isArray(selectorCandidates)) {
    for (const selector of selectorCandidates) {
      const candidates = scope.locator(selector);
      const count = await candidates.count();
      for (let index = count - 1; index >= 0; index -= 1) {
        const candidate = candidates.nth(index);
        if (!await candidate.isVisible().catch(() => false)) continue;
        const observed = normalized(await candidate.innerText().catch(() => candidate.textContent().catch(() => "")));
        if ((exact && observed === text) || (!exact && observed.includes(text))) return candidate;
      }
    }
    if (strictSelectorCandidates) return null;
  }
  const candidates = scope.getByText(text, { exact });
  const count = await candidates.count();
  for (let index = count - 1; index >= 0; index -= 1) {
    const candidate = candidates.nth(index);
    if (await candidate.isVisible().catch(() => false)) return candidate;
  }
  return null;
}

async function dialogTextControlTurn(dialogs, {
  action,
  text,
  exact,
  selectorCandidates,
  strictSelectorCandidates,
  token
}) {
  return dialogs.evaluateAll((dialogNodes, options) => {
    const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
    const visible = (node) => {
      if (!node || node.isConnected !== true || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };
    const enabled = (node) => node.disabled !== true && node.hasAttribute?.("disabled") !== true &&
      node.getAttribute?.("aria-disabled") !== "true" &&
      !/(?:^|\s)disabled(?:\s|$)/i.test(String(node.className || ""));
    const defaultSelectors = options.defaultSelectors;
    const selectors = Array.isArray(options.selectorCandidates)
      ? options.selectorCandidates.filter((selector) => typeof selector === "string" && selector.trim())
      : [];
    const matchesText = (node) => {
      const observed = normalize(node.innerText || node.textContent || node.value || "");
      const expected = normalize(options.text);
      return options.exact ? observed === expected : observed.includes(expected);
    };
    const controlsFor = (dialog, requestedSelectors) => {
      const result = [];
      for (const selector of requestedSelectors) {
        let candidates;
        try {
          candidates = dialog.querySelectorAll(selector);
        } catch {
          return { invalid: true, nodes: [] };
        }
        for (const candidate of candidates) {
          if (!result.includes(candidate)) result.push(candidate);
        }
      }
      return { invalid: false, nodes: result };
    };
    const allDescendants = (dialog) => {
      try { return Array.from(dialog.querySelectorAll("*")); }
      catch { return []; }
    };

    if (options.action === "CLEANUP") {
      for (const dialog of dialogNodes) {
        if (dialog[options.dialogProperty] === options.token) delete dialog[options.dialogProperty];
        for (const node of [dialog, ...allDescendants(dialog)]) {
          if (node[options.property] === options.token) delete node[options.property];
          if (node.getAttribute?.(options.markerAttribute) === options.token) node.removeAttribute(options.markerAttribute);
        }
      }
      return { code: "CLEANED" };
    }

    const visibleDialogs = dialogNodes.filter(visible);
    if (visibleDialogs.length !== 1) {
      return { code: "DIALOG_NOT_UNIQUE", visibleDialogCount: visibleDialogs.length, eligibleControlCount: 0 };
    }
    const dialog = visibleDialogs[0];
    let queried = controlsFor(dialog, selectors.length > 0 ? selectors : defaultSelectors);
    if (queried.invalid) return { code: "SELECTOR_INVALID", visibleDialogCount: 1, eligibleControlCount: 0 };
    let eligible = queried.nodes.filter((node) => visible(node) && enabled(node) && matchesText(node));
    if (selectors.length > 0 && eligible.length === 0 && options.strictSelectorCandidates !== true) {
      queried = controlsFor(dialog, defaultSelectors);
      if (queried.invalid) return { code: "SELECTOR_INVALID", visibleDialogCount: 1, eligibleControlCount: 0 };
      eligible = queried.nodes.filter((node) => visible(node) && enabled(node) && matchesText(node));
    }
    if (eligible.length !== 1) {
      return { code: "CONTROL_NOT_UNIQUE", visibleDialogCount: 1, eligibleControlCount: eligible.length };
    }
    const control = eligible[0];
    if (options.action === "BIND") {
      if (Object.prototype.hasOwnProperty.call(dialog, options.dialogProperty) ||
          Object.prototype.hasOwnProperty.call(control, options.property) ||
          control.hasAttribute?.(options.markerAttribute)) {
        return { code: "MARKER_CONFLICT", visibleDialogCount: 1, eligibleControlCount: 1 };
      }
      Object.defineProperty(dialog, options.dialogProperty, {
        value: options.token,
        configurable: true,
        enumerable: false,
        writable: false
      });
      Object.defineProperty(control, options.property, {
        value: options.token,
        configurable: true,
        enumerable: false,
        writable: false
      });
      control.setAttribute(options.markerAttribute, options.token);
      return dialog[options.dialogProperty] === options.token &&
        control[options.property] === options.token &&
        control.getAttribute(options.markerAttribute) === options.token
        ? { code: "BOUND", visibleDialogCount: 1, eligibleControlCount: 1 }
        : { code: "MARKER_WRITE_FAILED", visibleDialogCount: 1, eligibleControlCount: 1 };
    }
    if (options.action !== "CLICK" || dialog[options.dialogProperty] !== options.token ||
        control[options.property] !== options.token ||
        control.getAttribute?.(options.markerAttribute) !== options.token) {
      return { code: "TOKEN_DRIFT", visibleDialogCount: 1, eligibleControlCount: 1 };
    }
    // This is the final page-side turn: dialog cardinality, control cardinality,
    // exact-node token, enabled state, and click have no await between them.
    control.click();
    return { code: "CLICKED", visibleDialogCount: 1, eligibleControlCount: 1 };
  }, {
    action,
    text,
    exact,
    selectorCandidates,
    strictSelectorCandidates,
    token,
    dialogProperty: DIALOG_TOKEN_PROPERTY,
    property: DIALOG_CONTROL_TOKEN_PROPERTY,
    markerAttribute: DIALOG_CONTROL_MARKER_ATTRIBUTE,
    defaultSelectors: [...WX.dialogDefaultControls] // Round 5 (B5): from selectors/wechat_channels.v1.json
  });
}

export async function readPublicWechatCoverImage(source,fetchImpl=globalThis.fetch) {
  let url;try{url=new URL(source);}catch{return {status:'COVER_RESOURCE_URL_BLOCKED'};}
  if(url.protocol!=='https:' || url.username || url.password || (url.port&&url.port!=='443') ||
    !(url.hostname==='finder.video.qq.com'||['qpic.cn','qlogo.cn','gtimg.cn'].some(domain=>url.hostname===domain||url.hostname.endsWith('.'+domain))))return {status:'COVER_RESOURCE_URL_BLOCKED',source_host:url.hostname};
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),15000);
  try {
    const response=await fetchImpl(url.href,{method:'GET',redirect:'error',credentials:'omit',headers:{Accept:'image/png,image/jpeg,image/webp'},signal:control.signal});
    if(!response.ok || !response.body) return {status:'COVER_RESOURCE_READ_FAILED',remote_read_attempted:true};
    const reader=response.body.getReader(),chunks=[];let size=0;
    for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8388608){await reader.cancel();return {status:'COVER_RESOURCE_TOO_LARGE',remote_read_attempted:true};}chunks.push(part.value);}
    const bytes=Buffer.concat(chunks);let mime=null;
    if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))mime='image/png';
    else if(bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))mime='image/jpeg';
    else if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')mime='image/webp';
    if(!mime)return {status:'COVER_RESOURCE_NOT_IMAGE',remote_read_attempted:true};
    return {status:'BOUND',transport:'HTTPS_CURRENT_COVER',remote_read_attempted:true,dataUrl:'data:'+mime+';base64,'+bytes.toString('base64')};
  }catch{return {status:'COVER_RESOURCE_READ_FAILED',remote_read_attempted:true};}finally{clearTimeout(timer);}
}

export async function readDouyinBrowserPreviewBytes({expectedSize,expectedSha256}) {
  const empty={network_read_attempted:false,transport:'BROWSER_CURRENT_VIDEO',sha256_matched:false,size_matched:false};
  const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
  const read=()=>Array.from(document.querySelectorAll('video')).filter(visible);
  const nodes=read();
  if(location.origin!=='https://creator.douyin.com'||location.pathname!=='/creator-micro/content/post/video'||nodes.length!==1||
    !Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>268435456||!/^[a-f0-9]{64}$/.test(expectedSha256??''))return {...empty,status:'PREVIEW_URL_BLOCKED'};
  const node=nodes[0],source=String(node.currentSrc||node.src||'');
  let u;try{u=new URL(source);}catch{return {...empty,status:'PREVIEW_URL_BLOCKED'};}
  if(u.protocol!=='https:'||u.hostname!=='video-cn.douyin.com'||u.username||u.password||(u.port&&u.port!=='443'))return {...empty,status:'PREVIEW_URL_BLOCKED'};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  const result={...empty,network_read_attempted:true,http_status:null};
  try {
    // Normal page-origin CORS request. Do not export cookies, spoof identity,
    // disable browser security, navigate, reload, or reselect any media.
    const response=await fetch(source,{method:'GET',credentials:'omit',redirect:'error',mode:'cors',signal:controller.signal,headers:{Range:`bytes=0-${expectedSize-1}`}});
    result.http_status=response.status;
    if(!response.ok||!response.body?.getReader)return {...result,status:'PREVIEW_READ_UNAVAILABLE'};
    const declaredRange=response.headers.get('content-range');
    result.range_header_visible=declaredRange!==null;
    // CORS may hide Content-Range. Exact body size + full SHA still prove
    // completeness; never accept a partial body merely because HTTP is 206.
    if(response.status===206&&declaredRange!==null&&declaredRange!==`bytes 0-${expectedSize-1}/${expectedSize}`)
      return {...result,status:'PREVIEW_PARTIAL_RANGE'};
    const reader=response.body.getReader(),chunks=[];let size=0;
    for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>expectedSize){await reader.cancel();return {...result,status:'PREVIEW_BYTES_DIFFER'};}chunks.push(part.value);}
    if(size!==expectedSize)return {...result,status:'PREVIEW_BYTES_DIFFER',observed_size:size};
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    const after=read();if(after.length!==1||after[0]!==node||String(node.currentSrc||node.src||'')!==source)return {...result,status:'SOURCE_DRIFT'};
    return {...result,status:digest===expectedSha256?'SOURCE_BYTES_MATCHED':'PREVIEW_BYTES_DIFFER',size_matched:true,sha256_matched:digest===expectedSha256,observed_size:size};
  }catch{return {...result,status:'BROWSER_PREVIEW_CORS_OR_NETWORK_UNAVAILABLE'};}finally{clearTimeout(timer);}
}

export async function readCurrentDouyinPreviewBytes(source,{expectedSize,expectedSha256},fetchImpl=globalThis.fetch) {
  let u;try{u=new URL(source);}catch{return {status:'PREVIEW_URL_BLOCKED',network_read_attempted:false};}
  if(u.protocol!=='https:'||u.hostname!=='video-cn.douyin.com'||u.username||u.password||(u.port&&u.port!=='443')||
    !Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>268435456||!HEX64.test(expectedSha256??''))
    return {status:'PREVIEW_URL_BLOCKED',network_read_attempted:false};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  const result={network_read_attempted:true,transport:'HTTPS_CURRENT_VIDEO',sha256_matched:false,size_matched:false,http_status:null,read_stage:'FETCH',redirect_blocked:false};
  try {
    const response=await fetchImpl(u.href,{method:'GET',credentials:'omit',redirect:'error',signal:controller.signal,headers:{Accept:'video/mp4,application/octet-stream',Referer:'https://creator.douyin.com/'}});
    result.http_status=Number.isInteger(response.status)?response.status:null;result.read_stage='BODY';
    if(!response.ok||!response.body)return {...result,status:'PREVIEW_READ_UNAVAILABLE'};
    const reader=response.body.getReader(),hash=createHash('sha256');let size=0;
    for(;;){const p=await reader.read();if(p.done)break;size+=p.value.byteLength;if(size>expectedSize){await reader.cancel();return {...result,status:'PREVIEW_BYTES_DIFFER',observed_size:size};}hash.update(p.value);}
    result.observed_size=size;result.size_matched=size===expectedSize;
    result.sha256_matched=result.size_matched&&hash.digest('hex')===expectedSha256;
    return {...result,status:result.sha256_matched?'SOURCE_BYTES_MATCHED':'PREVIEW_BYTES_DIFFER'};
  }catch(error){return {...result,status:'PREVIEW_READ_UNAVAILABLE',redirect_blocked:error?.cause?.message==='unexpected redirect',
    network_error:['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','ENOTFOUND','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(error?.cause?.code)?error.cause.code:null};}finally{clearTimeout(timer);}
}

export async function waitForBrowserRead(work, signal) {
  if (!signal) return work;
  let onAbort;
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function createCdpSession({
  endpoint = FIXED_ENDPOINT,
  connectTimeoutMs = 30_000,
  chromiumProvider = null,
  managedProfileDirectory = null,
  identityOwnerSignal = null,
  screenshotEvidenceDirectory = null,
  currentCoverFetch = globalThis.fetch,
  currentVideoFetch = globalThis.fetch
} = {}) {
  if (endpoint !== null && endpoint !== FIXED_ENDPOINT) throw new TypeError("CDP endpoint must be null or fixed loopback http://127.0.0.1:9333");
  if (!Number.isInteger(connectTimeoutMs) || connectTimeoutMs < 1_000 || connectTimeoutMs > 120_000) throw new TypeError("connectTimeoutMs out of range");
  if (chromiumProvider !== null && typeof chromiumProvider !== "function") throw new TypeError("chromiumProvider must be a function");
  if (screenshotEvidenceDirectory !== null &&
      (typeof screenshotEvidenceDirectory !== "string" || !isAbsolute(screenshotEvidenceDirectory))) {
    throw new TypeError("screenshotEvidenceDirectory must be an absolute path or null");
  }
  const screenshotEvidenceRoot = screenshotEvidenceDirectory === null
    ? null
    : resolve(screenshotEvidenceDirectory);
  let browserPromise = null;
  let managedContext = null;
  let managedOpening = null;
  let identityGeneration = null;
  let identityClosed = false;
  const identityBindings = new WeakMap();
  if (identityOwnerSignal !== null && !(identityOwnerSignal instanceof AbortSignal)) {
    throw new TypeError("identityOwnerSignal must be an AbortSignal or null");
  }

  function invalidateBrowserIdentity() {
    const current = identityGeneration;
    identityGeneration = null;
    current?.controller.abort();
  }

  const inspectionPages = new WeakSet();
  const inspectionTargets = new WeakMap();
  const visibilityInspectionClickedPages = new WeakSet();
  const actionPages = new WeakSet();
  const liveActionPages = new Set();
  const retainedActionPages = new Set();
  const douyinManagementFilterBindings = new WeakMap();
  const kuaishouManagementFilterBindings = new WeakMap();
  const wechatDefaultFrameBindings = new WeakMap();
  // PB-03: pages this session opened or adopted, newest last, for failure bundles.
  const recentPages = [];
  const lastClosedByOrigin = new Map();
  function notePage(page) {
    if (!page) return;
    recordPageConsole(page);
    if (!recentPages.includes(page)) {
      // A step often closes its own page in a finally block before the failure
      // reaches the adapter; keep that page's URL (origin + path) and console errors.
      try {
        page.once?.('close', () => {
          try {
            const url = new URL(page.url());
            lastClosedByOrigin.set(url.origin, { url: `${url.origin}${url.pathname}`, console: consoleErrorsSince(page), network: networkErrorsSince(page), closed_at: new Date().toISOString() });
          } catch { /* about:blank etc. */ }
        });
      } catch { /* pages without events */ }
    }
    const index = recentPages.indexOf(page);
    if (index >= 0) recentPages.splice(index, 1);
    recentPages.push(page);
    if (recentPages.length > 32) recentPages.shift();
  }
  // Only a page this session opened or adopted, on the failing platform's origin.
  // Never another platform's page and never an operator-owned tab.
  function failurePage({ origin } = {}) {
    const live = recentPages.filter(page => { try { return !page.isClosed(); } catch { return false; } });
    return live.filter(page => { try { return new URL(page.url()).origin === origin; } catch { return false; } }).at(-1) ?? null;
  }
  function failureClosedPage({ origin } = {}) {
    return lastClosedByOrigin.get(origin) ?? null;
  }

  function matchingWechatChildFrames(page, { expectedName, expectedOrigin, expectedPath }) {
    const mainFrame = page.mainFrame();
    const matches = [];
    for (const candidate of page.frames()) {
      if (candidate === mainFrame) continue;
      let candidateName;
      try {
        candidateName = candidate.name();
      } catch {
        throw new Error("wechat child frame name metadata unreadable");
      }
      if (typeof candidateName !== "string") {
        throw new Error("wechat child frame name metadata invalid");
      }
      // Once a child has a readable non-target name, its URL cannot affect the
      // target-frame census and need not be touched. An unreadable target URL,
      // however, makes the entire census non-authoritative.
      if (candidateName !== expectedName) continue;
      let candidateUrl;
      try {
        candidateUrl = new URL(candidate.url());
      } catch {
        throw new Error("wechat target frame URL metadata unreadable");
      }
      if (candidateUrl.origin === expectedOrigin &&
          candidateUrl.pathname === expectedPath &&
          candidateUrl.username === "" && candidateUrl.password === "" &&
          candidateUrl.protocol === "https:") {
        matches.push(candidate);
      }
    }
    return matches;
  }

  function boundWechatFrameTarget(page, wrapper) {
    const binding = wrapper && typeof wrapper === "object"
      ? wechatDefaultFrameBindings.get(wrapper)
      : null;
    if (!binding) return frameTarget(wrapper);
    if (page !== binding.page || pageOrigin(page) !== binding.expectedOrigin) {
      throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe default context与原页面绑定失配");
    }
    let matches;
    try {
      matches = matchingWechatChildFrames(page, binding);
    } catch {
      throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe default context集合无法读取");
    }
    if (matches.length > 1) {
      throw bridgeError("WECHAT_CONTENT_FRAME_AMBIGUOUS", "视频号同名iframename与路径的default context不唯一");
    }
    if (matches.length !== 1 || matches[0] !== binding.frame) {
      throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe default context已失效或被替换");
    }
    return frameTarget(binding.frame);
  }

  function isBoundWechatFrame(wrapper) {
    return Boolean(wrapper && typeof wrapper === "object" && wechatDefaultFrameBindings.has(wrapper));
  }

  function supportsDirectWechatCdp(page) {
    try {
      return typeof page?.context?.().newCDPSession === "function";
    } catch {
      return false;
    }
  }

  async function typeWechatTextInDefaultCdpContext({
    page,
    frame,
    selectorCandidates,
    semanticRole,
    text,
    delayMs,
    onBeforeMutation
  }) {
    const binding = wechatDefaultFrameBindings.get(frame);
    if (!binding || page !== binding.page) {
      throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe default context与原页面绑定失配");
    }
    // Keep the Playwright frame identity fence even though the field census and
    // real keyboard transport use the target's default CDP execution context.
    // This closes the observed split where Frame.evaluate can see a complete
    // micro-app while Frame.locator().elementHandles() returns an empty set.
    boundWechatFrameTarget(page, frame);
    const selectors = Array.isArray(selectorCandidates)
      ? selectorCandidates.filter((selector) => typeof selector === "string" && selector.trim())
      : [];
    if (selectors.length === 0) throw new TypeError("selectorCandidates are required");
    const token = randomUUID();
    const contextEvents = new Map();
    let cdp = null;
    let frameId = null;
    let contextId = null;
    let markerInstalled = false;

    const onContextCreated = (event) => {
      const context = event?.context;
      if (Number.isInteger(context?.id)) contextEvents.set(context.id, context);
    };
    const onContextDestroyed = (event) => {
      if (Number.isInteger(event?.executionContextId)) contextEvents.delete(event.executionContextId);
    };
    const onContextsCleared = () => contextEvents.clear();

    const frameMatches = (candidate) => {
      try {
        const parsed = new URL(candidate?.url);
        return candidate?.name === binding.expectedName &&
          parsed.origin === binding.expectedOrigin && parsed.pathname === binding.expectedPath &&
          parsed.username === "" && parsed.password === "" && parsed.protocol === "https:";
      } catch {
        return false;
      }
    };
    const matchingFrameIds = (frameTree) => {
      const matches = [];
      const visit = (tree) => {
        if (!tree || typeof tree !== "object") return;
        if (frameMatches(tree.frame)) matches.push(tree.frame.id);
        for (const child of tree.childFrames ?? []) visit(child);
      };
      visit(frameTree);
      return matches;
    };
    const resolveExactFrameId = async ({ expectedId = null } = {}) => {
      let tree;
      try {
        ({ frameTree: tree } = await cdp.send("Page.getFrameTree"));
      } catch {
        throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号CDP frame tree无法读取");
      }
      const matches = matchingFrameIds(tree);
      if (matches.length > 1) {
        throw bridgeError("WECHAT_CONTENT_FRAME_AMBIGUOUS", "视频号CDP同名同路径default context不唯一");
      }
      if (matches.length !== 1 || (expectedId !== null && matches[0] !== expectedId)) {
        throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号CDP default context已失效或被替换");
      }
      return matches[0];
    };
    const resolveDefaultContextId = (expectedFrameId) => {
      const matches = [...contextEvents.values()].filter((context) =>
        context?.auxData?.isDefault === true &&
        context?.auxData?.frameId === expectedFrameId &&
        context.origin === binding.expectedOrigin
      );
      if (matches.length > 1) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_AMBIGUOUS", "视频号CDP default execution context不唯一");
      }
      if (matches.length !== 1) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context未出现");
      }
      return matches[0].id;
    };
    const evaluate = async (expression, { returnByValue = true } = {}) => {
      let response;
      try {
        response = await cdp.send("Runtime.evaluate", {
          expression,
          contextId,
          returnByValue,
          awaitPromise: false,
          silent: true
        });
      } catch {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context读取失败");
      }
      if (response?.exceptionDetails || !response?.result) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context表达式失败");
      }
      return response.result;
    };
    const censusExpression = ({ mode, requireFocus = false }) => `(() => {
      try {
        const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selectors.join(","))}));
        if (nodes.length > 64) return { code: "TOO_MANY_CANDIDATES", candidateCount: nodes.length, eligibleCount: -1, reason: "TOO_MANY_CANDIDATES" };
        const role = ${JSON.stringify(semanticRole)};
        const property = ${JSON.stringify(TEXT_TOKEN_PROPERTY)};
        const marker = ${JSON.stringify(token)};
        const eligible = nodes.filter((node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          const visible = node.isConnected === true && node.hidden !== true &&
            node.getAttribute?.("aria-hidden") !== "true" && style.display !== "none" &&
            style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          const enabled = node.disabled !== true && node.readOnly !== true &&
            node.hasAttribute?.("disabled") !== true && node.hasAttribute?.("readonly") !== true &&
            node.getAttribute?.("aria-disabled") !== "true";
          const editable = role === "WECHAT_SHORT_TITLE"
            ? ["INPUT", "TEXTAREA"].includes(String(node.tagName || "").toUpperCase())
            : (node.isContentEditable === true || node.getAttribute?.("contenteditable") === "true");
          return visible && enabled && editable;
        });
        if (eligible.length !== 1) return {
          code: eligible.length > 1 ? "AMBIGUOUS" : "NO_ELIGIBLE",
          candidateCount: nodes.length,
          eligibleCount: eligible.length,
          reason: eligible.length > 1 ? "AMBIGUOUS" : "NO_ELIGIBLE"
        };
        const node = eligible[0];
        if (${JSON.stringify(mode)} === "BIND") {
          if (Object.prototype.hasOwnProperty.call(node, property)) return {
            code: "MARKER_CONFLICT", candidateCount: nodes.length, eligibleCount: 1, reason: "MARKER_CONFLICT"
          };
          Object.defineProperty(node, property, { value: marker, configurable: true, enumerable: false, writable: false });
        }
        if (node[property] !== marker) return {
          code: "TOKEN_DRIFT", candidateCount: nodes.length, eligibleCount: 1, reason: "TOKEN_DRIFT"
        };
        if (${requireFocus ? "true" : "false"}) {
          const active = document.activeElement;
          if (!(active === node || (active && typeof node.contains === "function" && node.contains(active)))) {
            return { code: "FOCUS_DRIFT", candidateCount: nodes.length, eligibleCount: 1, reason: "FOCUS_DRIFT" };
          }
        }
        return { code: ${JSON.stringify(mode === "BIND" ? "BOUND" : "READY")}, candidateCount: nodes.length, eligibleCount: 1, reason: ${JSON.stringify(mode === "BIND" ? "BOUND" : "READY")} };
      } catch {
        return { code: "READ_FAILED", candidateCount: -1, eligibleCount: -1, reason: "CANDIDATE_READ_FAILED" };
      }
    })()`;
    const observationFrom = (remote) => {
      const value = remote?.value;
      if (!value || typeof value !== "object") {
        return { code: "READ_FAILED", candidateCount: -1, eligibleCount: -1, reason: "CANDIDATE_READ_FAILED" };
      }
      return value;
    };
    const assertRawBinding = async ({ requireFocus = false } = {}) => {
      boundWechatFrameTarget(page, frame);
      await resolveExactFrameId({ expectedId: frameId });
      if (resolveDefaultContextId(frameId) !== contextId) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context已替换");
      }
      const observation = observationFrom(await evaluate(censusExpression({ mode: "VALIDATE", requireFocus })));
      if (observation.code !== "READY") {
        throw wechatTextBindingError(
          "TEXT_INPUT_BINDING_DRIFT",
          `视频号文本输入框在首次变更前绑定失效: ${observation.reason}`,
          {
            candidateCount: observation.candidateCount,
            eligibleCount: observation.eligibleCount,
            reason: observation.reason
          }
        );
      }
    };
    const resolveMarkedObjectId = async () => {
      const remote = await evaluate(`(() => {
        const nodes = Array.from(document.querySelectorAll(${JSON.stringify(selectors.join(","))}));
        const property = ${JSON.stringify(TEXT_TOKEN_PROPERTY)};
        const marker = ${JSON.stringify(token)};
        const marked = nodes.filter((node) => node[property] === marker);
        return marked.length === 1 ? marked[0] : null;
      })()`, { returnByValue: false });
      if (remote.subtype === "null" || typeof remote.objectId !== "string") {
        throw wechatTextBindingError(
          "TEXT_INPUT_BINDING_DRIFT",
          "视频号文本输入框在首次变更前标记节点已替换",
          { reason: "TOKEN_DRIFT" }
        );
      }
      return remote.objectId;
    };
    const sendKey = async ({ key, code, keyCode, modifiers = 0, commands = [] }) => {
      // Do not provide nativeVirtualKeyCode. Chromium can redispatch an
      // unhandled event with a nonzero native key code to the browser's native
      // menus. Windows virtual key codes are not macOS hardware key codes.
      // Match Playwright's renderer-only transport and explicit Mac editing
      // commands instead of synthesizing a Cocoa shortcut.
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown", key, code, modifiers,
        windowsVirtualKeyCode: keyCode,
        commands
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp", key, code, modifiers,
        windowsVirtualKeyCode: keyCode
      });
    };

    try {
      try {
        cdp = await page.context().newCDPSession(page);
        if (typeof cdp?.on !== "function") throw new Error("CDP event transport unavailable");
        cdp.on("Runtime.executionContextCreated", onContextCreated);
        cdp.on("Runtime.executionContextDestroyed", onContextDestroyed);
        cdp.on("Runtime.executionContextsCleared", onContextsCleared);
        await cdp.send("Page.enable");
        await cdp.send("DOM.enable");
        await cdp.send("Runtime.enable");
      } catch {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context无法建立");
      }
      frameId = await resolveExactFrameId();
      contextId = resolveDefaultContextId(frameId);
      const initial = observationFrom(await evaluate(censusExpression({ mode: "BIND" })));
      if (initial.code !== "BOUND") {
        const ambiguous = ["AMBIGUOUS", "TOO_MANY_CANDIDATES"].includes(initial.code);
        throw wechatTextBindingError(
          ambiguous ? "TEXT_INPUT_AMBIGUOUS" : "TEXT_INPUT_MISSING",
          ambiguous ? "视频号目标文本输入框不唯一，禁止猜测目标" : "视频号唯一可见可编辑文本输入框未出现",
          {
            candidateCount: initial.candidateCount,
            eligibleCount: initial.eligibleCount,
            reason: initial.reason
          }
        );
      }
      markerInstalled = true;
      await assertRawBinding();
      const objectId = await resolveMarkedObjectId();
      try {
        await cdp.send("DOM.focus", { objectId });
      } catch {
        throw wechatTextBindingError(
          "TEXT_INPUT_BINDING_DRIFT",
          "视频号文本输入框在首次变更前无法聚焦",
          { reason: "FOCUS_BEFORE_MUTATION_FAILED" }
        );
      } finally {
        await cdp.send("Runtime.releaseObject", { objectId }).catch(() => {});
      }
      await assertRawBinding({ requireFocus: true });
      onBeforeMutation?.();
      await assertRawBinding({ requireFocus: true });
      const selectionModifiers = process.platform === "darwin" ? 4 : 2;
      await sendKey({ key: "a", code: "KeyA", keyCode: 65, modifiers: selectionModifiers,
        commands: process.platform === "darwin" ? ["selectAll"] : [] });
      await assertRawBinding({ requireFocus: true });
      await sendKey({ key: "Backspace", code: "Backspace", keyCode: 8,
        commands: process.platform === "darwin" ? ["deleteBackward"] : [] });
      await assertRawBinding({ requireFocus: true });
      for (const character of text) {
        await cdp.send("Input.insertText", { text: character });
        if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      await assertRawBinding({ requireFocus: true });
      return { typed: true };
    } finally {
      if (cdp) {
        if (markerInstalled && Number.isInteger(contextId)) {
          await cdp.send("Runtime.evaluate", {
            expression: `(() => {
              for (const node of document.querySelectorAll(${JSON.stringify(selectors.join(","))})) {
                if (node[${JSON.stringify(TEXT_TOKEN_PROPERTY)}] === ${JSON.stringify(token)}) {
                  delete node[${JSON.stringify(TEXT_TOKEN_PROPERTY)}];
                }
              }
            })()`,
            contextId,
            returnByValue: true,
            silent: true
          }).catch(() => {});
        }
        const removeListener = typeof cdp.off === "function"
          ? cdp.off.bind(cdp)
          : (typeof cdp.removeListener === "function" ? cdp.removeListener.bind(cdp) : null);
        removeListener?.("Runtime.executionContextCreated", onContextCreated);
        removeListener?.("Runtime.executionContextDestroyed", onContextDestroyed);
        removeListener?.("Runtime.executionContextsCleared", onContextsCleared);
        await cdp.detach?.().catch(() => {});
      }
    }
  }

  async function setWechatFileInDefaultCdpContext({
    page,
    frame,
    files,
    kind,
    expectedFile,
    onBeforeMutation = null,
    onAfterMutation = null,
    requireUnique = true,
    requireEmpty = true,
    captureBinding = true
  }) {
    if (!Array.isArray(files) || files.length !== 1) {
      throw bridgeError("UPLOAD_FILE_COUNT_INVALID", "每个视频号文件动作只允许绑定一个密封文件");
    }
    if (!["video", "cover"].includes(kind)) {
      throw new TypeError("kind must be video or cover");
    }
    if (onBeforeMutation !== null && typeof onBeforeMutation !== "function") {
      throw new TypeError("onBeforeMutation must be a function");
    }
    if (onAfterMutation !== null && typeof onAfterMutation !== "function") {
      throw new TypeError("onAfterMutation must be a function");
    }
    if (requireUnique !== true || requireEmpty !== true || captureBinding !== true) {
      throw new TypeError("governed WeChat file binding requires unique, empty and captured proof");
    }
    if (!expectedFile || typeof expectedFile !== "object" ||
        typeof expectedFile.name !== "string" || !expectedFile.name ||
        !Number.isSafeInteger(expectedFile.size) || expectedFile.size < 0 ||
        !HEX64.test(expectedFile.sha256 ?? "")) {
      throw new TypeError("expectedFile must bind name, size and sha256");
    }
    const path = await secureUploadPath(files[0]);
    const pathInfo = await lstat(path);
    if (expectedFile.name !== basename(path) || expectedFile.size !== pathInfo.size) {
      throw bridgeError("UPLOAD_FILE_BINDING_INVALID", "视频号预期文件名或字节数未绑定Host密封路径");
    }
    const binding = wechatDefaultFrameBindings.get(frame);
    if (!binding || page !== binding.page) {
      throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe default context与原页面绑定失配");
    }
    const assertCreateRoute = () => {
      let current;
      try { current = new URL(page.url()); } catch {}
      if (!current || current.origin !== binding.expectedOrigin ||
          current.pathname !== "/platform/post/create" ||
          binding.expectedPath !== "/micro/content/post/create") {
        throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号文件绑定页或iframe路径已漂移");
      }
    };
    assertCreateRoute();
    boundWechatFrameTarget(page, frame);

    const token = randomUUID();
    const contextEvents = new Map();
    let cdp = null;
    let frameId = null;
    let contextId = null;
    let markerInstalled = false;
    let markedObjectId = null;

    const onContextCreated = (event) => {
      const context = event?.context;
      if (Number.isInteger(context?.id)) contextEvents.set(context.id, context);
    };
    const onContextDestroyed = (event) => {
      if (Number.isInteger(event?.executionContextId)) contextEvents.delete(event.executionContextId);
    };
    const onContextsCleared = () => contextEvents.clear();
    const frameMatches = (candidate) => {
      try {
        const parsed = new URL(candidate?.url);
        return candidate?.name === binding.expectedName &&
          parsed.origin === binding.expectedOrigin && parsed.pathname === binding.expectedPath &&
          parsed.username === "" && parsed.password === "" && parsed.protocol === "https:";
      } catch {
        return false;
      }
    };
    const matchingFrameIds = (frameTree) => {
      const matches = [];
      const visit = (tree) => {
        if (!tree || typeof tree !== "object") return;
        if (frameMatches(tree.frame)) matches.push(tree.frame.id);
        for (const child of tree.childFrames ?? []) visit(child);
      };
      visit(frameTree);
      return matches;
    };
    const resolveExactFrameId = async ({ expectedId = null } = {}) => {
      let tree;
      try {
        ({ frameTree: tree } = await cdp.send("Page.getFrameTree"));
      } catch {
        throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号CDP frame tree无法读取");
      }
      const matches = matchingFrameIds(tree);
      if (matches.length > 1) {
        throw bridgeError("WECHAT_CONTENT_FRAME_AMBIGUOUS", "视频号CDP同名同路径default context不唯一");
      }
      if (matches.length !== 1 || (expectedId !== null && matches[0] !== expectedId)) {
        throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号CDP default context已失效或被替换");
      }
      return matches[0];
    };
    const resolveDefaultContextId = (expectedFrameId) => {
      const matches = [...contextEvents.values()].filter((context) =>
        context?.auxData?.isDefault === true &&
        context?.auxData?.frameId === expectedFrameId &&
        context.origin === binding.expectedOrigin
      );
      if (matches.length > 1) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_AMBIGUOUS", "视频号CDP default execution context不唯一");
      }
      if (matches.length !== 1) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context未出现");
      }
      return matches[0].id;
    };
    const assertContext = async () => {
      assertCreateRoute();
      boundWechatFrameTarget(page, frame);
      await resolveExactFrameId({ expectedId: frameId });
      if (resolveDefaultContextId(frameId) !== contextId) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context已替换");
      }
    };
    const evaluate = async (expression, { returnByValue = true, awaitPromise = false } = {}) => {
      let response;
      try {
        response = await cdp.send("Runtime.evaluate", {
          expression,
          contextId,
          returnByValue,
          awaitPromise,
          silent: true
        });
      } catch {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context读取失败");
      }
      if (response?.exceptionDetails || !response?.result) {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context表达式失败");
      }
      return response.result;
    };
    const censusExpression = ({ mode, includeDigest = false }) => `(${includeDigest ? "async " : ""}() => {
      try {
        const property = ${JSON.stringify(FILE_INPUT_TOKEN_PROPERTY)};
        const marker = ${JSON.stringify(token)};
        const role = ${JSON.stringify(kind)};
        const visible = (node) => {
          if (!node || node.isConnected !== true || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const accepts = (node, expected) => {
          const accept = String(node.getAttribute?.("accept") || "").toLowerCase();
          if (expected === "video") return accept.includes("video");
          return accept.includes("image") || /(?:^|[,\\s])\\.(?:png|jpe?g|webp)(?:$|[,\\s])/.test(accept);
        };
        const dialogs = Array.from(new Set([
          ...document.querySelectorAll(${JSON.stringify(WX.dialog)})
        ])).filter(visible);
        let nodes;
        if (role === "video") {
          nodes = Array.from(document.querySelectorAll('input[type="file"]')).filter((node) => accepts(node, "video"));
        } else {
          if (dialogs.length !== 1) return {
            code: dialogs.length > 1 ? "AMBIGUOUS" : "NOT_FOUND",
            dialogCount: dialogs.length,
            candidateCount: 0,
            reason: dialogs.length > 1 ? "DIALOG_AMBIGUOUS" : "DIALOG_MISSING"
          };
          nodes = Array.from(dialogs[0].querySelectorAll('input[type="file"]')).filter((node) => accepts(node, "cover"));
        }
        if (nodes.length !== 1) return {
          code: nodes.length > 1 ? "AMBIGUOUS" : "NOT_FOUND",
          dialogCount: role === "cover" ? 1 : 0,
          candidateCount: nodes.length,
          reason: nodes.length > 1 ? "INPUT_AMBIGUOUS" : "INPUT_MISSING"
        };
        const node = nodes[0];
        // Upload handlers may disable this same input after selection. The
        // post-command read still requires its marker and exact sealed file;
        // only the pre-command BIND/VALIDATE modes require it to be enabled.
        const enabled = node.isConnected === true && String(node.tagName || "").toUpperCase() === "INPUT" &&
          String(node.type || node.getAttribute?.("type") || "").toLowerCase() === "file" &&
          (${JSON.stringify(mode)} === "READ_BOUND_FILE" || (node.disabled !== true && node.hasAttribute?.("disabled") !== true &&
          node.getAttribute?.("aria-disabled") !== "true"));
        if (!enabled) return { code: "INVALID", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1, reason: "INPUT_INVALID" };
        const files = Array.from(node.files || []);
        if (${JSON.stringify(mode)} === "BIND") {
          if (files.length !== 0) return { code: "NOT_EMPTY", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1, reason: "INPUT_NOT_EMPTY" };
          if (Object.prototype.hasOwnProperty.call(node, property)) return { code: "INVALID", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1, reason: "MARKER_CONFLICT" };
          Object.defineProperty(node, property, { value: marker, configurable: true, enumerable: false, writable: false });
          // Round 2 (live 13 Oct 2026): the WeChat cover dialog empties FileList
          // in its own change handler. Witness the trusted selection event on
          // this exact node (capture listeners at the target run first) and keep
          // the immutable File it carried; a second or different file is never
          // accepted.
          const witness = { events: 0, files: [], digest: null };
          const observe = (event) => {
            if (event.target !== node || event.isTrusted !== true) return;
            witness.events += 1;
            const current = Array.from(node.files || []);
            if (current.length === 1 && !witness.files.includes(current[0])) witness.files.push(current[0]);
            if (witness.files.length === 1 && witness.digest === null) {
              witness.digest = witness.files[0].arrayBuffer().then((bytes) => crypto.subtle.digest("SHA-256", bytes))
                .then((bytes) => Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, "0")).join(""))
                .catch(() => null);
            }
          };
          if (typeof node.addEventListener === "function") {
            node.addEventListener("input", observe, true);
            node.addEventListener("change", observe, true);
            Object.defineProperty(node, property + "Witness", { value: witness, configurable: true, enumerable: false, writable: false });
          }
        }
        if (node[property] !== marker) return { code: "DRIFT", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1, reason: "TOKEN_DRIFT" };
        if (${JSON.stringify(mode)} === "VALIDATE_EMPTY" && files.length !== 0) {
          return { code: "NOT_EMPTY", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1, reason: "INPUT_NOT_EMPTY" };
        }
        ${includeDigest ? `const witness = node[property + "Witness"];
        if (files.length === 0 && witness && witness.events >= 1 && witness.files.length === 1 && witness.digest) {
          const witnessed = witness.files[0];
          const witnessedSha256 = await witness.digest;
          if (typeof witnessedSha256 === "string") return {
            code: "BOUND_FILE", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1,
            selectedFileCount: 1, observedName: String(witnessed.name || ""),
            observedSize: Number(witnessed.size), observedSha256: witnessedSha256, reason: "BOUND_FILE",
            proof: "TRUSTED_SELECTION_EVENT"
          };
        }
        if (files.length !== 1) return {
          code: "FILE_COUNT_MISMATCH", dialogCount: role === "cover" ? 1 : 0,
          candidateCount: 1, selectedFileCount: files.length, reason: "FILE_COUNT_MISMATCH"
        };
        const file = files[0];
        const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
        const sha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
        return {
          code: "BOUND_FILE", dialogCount: role === "cover" ? 1 : 0, candidateCount: 1,
          selectedFileCount: 1, observedName: String(file.name || ""),
          observedSize: Number(file.size), observedSha256: sha256, reason: "BOUND_FILE"
        };` : `return {
          code: ${JSON.stringify(mode === "BIND" ? "BOUND" : "READY")},
          dialogCount: role === "cover" ? 1 : 0, candidateCount: 1,
          selectedFileCount: files.length, reason: ${JSON.stringify(mode === "BIND" ? "BOUND" : "READY")}
        };`}
      } catch {
        return { code: "READ_FAILED", dialogCount: -1, candidateCount: -1, reason: "READ_FAILED" };
      }
    })()`;
    const observationFrom = (remote) => remote?.value && typeof remote.value === "object"
      ? remote.value
      : { code: "READ_FAILED", dialogCount: -1, candidateCount: -1, reason: "READ_FAILED" };
    const throwForObservation = (observation, { afterMutation = false } = {}) => {
      const uncertain = afterMutation === true;
      const makeError = uncertain ? bridgeUncertainError : bridgeError;
      if (observation.code === "NOT_FOUND") {
        throw makeError("CDP_FILE_INPUT_NOT_FOUND", "视频号default CDP context内未找到唯一文件输入框");
      }
      if (observation.code === "AMBIGUOUS") {
        throw makeError("CDP_FILE_INPUT_AMBIGUOUS", "视频号default CDP context内文件输入框或封面对话框不唯一");
      }
      if (observation.code === "NOT_EMPTY") {
        throw makeError("CDP_FILE_INPUT_NOT_EMPTY", "视频号default CDP context内目标FileList不为空");
      }
      if (observation.code === "DRIFT") {
        throw makeError("CDP_FILE_INPUT_BINDING_DRIFT", "视频号default CDP context内目标节点已替换");
      }
      throw makeError("CDP_FILE_INPUT_INVALID", `视频号default CDP context文件输入框无效: ${observation.reason}`);
    };
    const assertReady = async (mode = "VALIDATE_EMPTY") => {
      await assertContext();
      const observation = observationFrom(await evaluate(censusExpression({ mode })));
      if (observation.code !== (mode === "BIND" ? "BOUND" : "READY")) throwForObservation(observation);
      return observation;
    };
    const resolveMarkedObjectId = async () => {
      const remote = await evaluate(`(() => {
        const property = ${JSON.stringify(FILE_INPUT_TOKEN_PROPERTY)};
        const marker = ${JSON.stringify(token)};
        const all = Array.from(document.querySelectorAll('input[type="file"]'));
        const marked = all.filter((node) => node[property] === marker);
        return marked.length === 1 ? marked[0] : null;
      })()`, { returnByValue: false });
      if (remote.subtype === "null" || typeof remote.objectId !== "string") {
        throw bridgeError("CDP_FILE_INPUT_BINDING_DRIFT", "视频号default CDP context中已标记文件节点失效");
      }
      return remote.objectId;
    };

    try {
      try {
        cdp = await page.context().newCDPSession(page);
        if (typeof cdp?.on !== "function") throw new Error("CDP event transport unavailable");
        cdp.on("Runtime.executionContextCreated", onContextCreated);
        cdp.on("Runtime.executionContextDestroyed", onContextDestroyed);
        cdp.on("Runtime.executionContextsCleared", onContextsCleared);
        await cdp.send("Page.enable");
        await cdp.send("DOM.enable");
        await cdp.send("Runtime.enable");
      } catch {
        throw bridgeError("WECHAT_DEFAULT_CONTEXT_MISSING", "视频号CDP default execution context无法建立");
      }
      frameId = await resolveExactFrameId();
      contextId = resolveDefaultContextId(frameId);
      await assertReady("BIND");
      markerInstalled = true;
      markedObjectId = await resolveMarkedObjectId();
      let requested;
      try {
        requested = await cdp.send("DOM.describeNode", { objectId: markedObjectId, depth: 0 });
      } catch {
        throw bridgeError("CDP_FILE_INPUT_RESOLUTION_FAILED", "视频号文件输入节点在命令前无法解析");
      }
      if (!Number.isInteger(requested?.node?.backendNodeId) || requested.node.backendNodeId <= 0 ||
          requested.node.nodeType !== 1 || requested.node.nodeName !== 'INPUT') {
        throw bridgeError("CDP_FILE_INPUT_RESOLUTION_FAILED", "视频号文件输入节点在命令前无法唯一解析");
      }
      // Wujie projects the real node into a shadow root. Its protocol frontend
      // nodeId may be zero when no DOM tree has been requested. Resolve ONLY
      // our marked object to its stable backend id; never scan another root.
      const backendNodeId = requested.node.backendNodeId;
      await assertReady();
      await onBeforeMutation?.();
      await assertReady();
      const finalObjectId = await resolveMarkedObjectId();
      let finalRequested;
      try {
        finalRequested = await cdp.send("DOM.describeNode", { objectId: finalObjectId, depth: 0 });
      } catch {
        throw bridgeError("CDP_FILE_INPUT_RESOLUTION_FAILED", "视频号文件输入节点在命令前无法重新解析");
      } finally {
        if (finalObjectId !== markedObjectId) await cdp.send("Runtime.releaseObject", { objectId: finalObjectId }).catch(() => {});
      }
      if (finalRequested?.node?.backendNodeId !== backendNodeId || finalRequested.node.nodeType !== 1 || finalRequested.node.nodeName !== 'INPUT') {
        throw bridgeError("CDP_FILE_INPUT_BINDING_DRIFT", "视频号文件输入节点在命令前已替换");
      }
      await assertContext();
      try {
        await cdp.send("DOM.setFileInputFiles", { files: [path], backendNodeId });
      } catch {
        throw bridgeUncertainError("CDP_FILE_INPUT_SET_UNCONFIRMED", "视频号文件输入命令已发送但结果不确定");
      }
      try {
        await onAfterMutation?.();
        await assertContext();
      } catch {
        throw bridgeUncertainError("CDP_FILE_INPUT_POST_GUARD_UNCONFIRMED", "视频号文件输入命令后上下文校验未通过");
      }
      let observed;
      try {
        observed = observationFrom(await evaluate(censusExpression({
          mode: "READ_BOUND_FILE",
          includeDigest: true
        }), { awaitPromise: true }));
      } catch {
        throw bridgeUncertainError(
          "CDP_FILE_BINDING_READ_FAILED",
          "视频号文件输入命令后无法从同一节点读回FileList"
        );
      }
      if (observed.code !== "BOUND_FILE") throwForObservation(observed, { afterMutation: true });
      const fileBinding = {
        schema_version: "cdp-file-input-binding.v1",
        proof_scope: "WECHAT_DEFAULT_CDP_EXACT_NODE_POST_DOM_SET",
        candidate_input_count: observed.candidateCount,
        selected_input_count: observed.selectedFileCount === 1 ? 1 : 0,
        selected_file_count: observed.selectedFileCount,
        observed_name: observed.observedName,
        observed_size: observed.observedSize,
        observed_sha256: observed.observedSha256,
        captured: true,
        read_error_code: null
      };
      if (observed.selectedFileCount !== 1 || observed.observedName !== expectedFile.name ||
          observed.observedSize !== expectedFile.size || observed.observedSha256 !== expectedFile.sha256) {
        const mismatch = bridgeUncertainError(
          "CDP_FILE_INPUT_BINDING_MISMATCH",
          "视频号FileList未精确绑定Host密封文件的名称、大小与SHA-256"
        );
        Object.defineProperty(mismatch, "fileBinding", {
          value: Object.freeze({ ...fileBinding }),
          enumerable: false,
          configurable: false,
          writable: false
        });
        throw mismatch;
      }
      return { accepted: true, fileBinding };
    } finally {
      if (cdp) {
        if (markerInstalled && Number.isInteger(contextId)) {
          await cdp.send("Runtime.evaluate", {
            expression: `(() => {
              for (const node of document.querySelectorAll('input[type="file"]')) {
                if (node[${JSON.stringify(FILE_INPUT_TOKEN_PROPERTY)}] === ${JSON.stringify(token)}) {
                  delete node[${JSON.stringify(FILE_INPUT_TOKEN_PROPERTY)}];
                }
              }
            })()`,
            contextId,
            returnByValue: true,
            silent: true
          }).catch(() => {});
        }
        if (markedObjectId) await cdp.send("Runtime.releaseObject", { objectId: markedObjectId }).catch(() => {});
        const removeListener = typeof cdp.off === "function"
          ? cdp.off.bind(cdp)
          : (typeof cdp.removeListener === "function" ? cdp.removeListener.bind(cdp) : null);
        removeListener?.("Runtime.executionContextCreated", onContextCreated);
        removeListener?.("Runtime.executionContextDestroyed", onContextDestroyed);
        removeListener?.("Runtime.executionContextsCleared", onContextsCleared);
        await cdp.detach?.().catch(() => {});
      }
    }
  }

  async function persistScreenshotEvidence(bytes, label) {
    await mkdir(screenshotEvidenceRoot, { recursive: true, mode: 0o700 });
    const directoryInfo = await lstat(screenshotEvidenceRoot).catch(() => null);
    if (!directoryInfo || !directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
      throw bridgeError("SCREENSHOT_EVIDENCE_DIR_INVALID", "截图证据目录必须是非链接私有目录");
    }
    await chmod(screenshotEvidenceRoot, 0o700);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const path = join(screenshotEvidenceRoot, `${label}-${randomUUID()}.png`);
      let handle;
      try {
        handle = await open(path, "wx", 0o600);
      } catch (error) {
        if (error?.code === "EEXIST") continue;
        throw bridgeError("SCREENSHOT_EVIDENCE_WRITE_FAILED", "无法创建私有截图证据文件");
      }
      try {
        await handle.writeFile(bytes);
        await handle.sync();
        await handle.chmod(0o400);
        await handle.close();
        return path;
      } catch {
        await handle.close().catch(() => {});
        await unlink(path).catch(() => {});
        throw bridgeError("SCREENSHOT_EVIDENCE_WRITE_FAILED", "无法完整写入私有截图证据文件");
      }
    }
    throw bridgeError("SCREENSHOT_EVIDENCE_COLLISION", "无法分配无覆盖截图证据文件名");
  }

  function checkConnection(signal) {
    signal?.throwIfAborted();
    if (identityClosed || identityOwnerSignal?.aborted)
      throw bridgeError("CDP_TARGET_IDENTITY_UNAVAILABLE", "原CDP所有者已关闭");
  }

  function connectBrowser(signal) {
    checkConnection(signal);
    invalidateBrowserIdentity();
    const pending = Promise.resolve().then(() => {
        checkConnection(signal);
        return chromiumProvider ? chromiumProvider()
          : import("playwright-core").then(({ chromium }) => chromium);
      }).then((chromium) => {
        // Provider/import may complete after cancellation. Do not dispatch a
        // new connection then; an already dispatched connection is still awaited.
        checkConnection(signal);
        const managed = managedContext?.browser();
        if (managed?.isConnected()) return managed;
        if (endpoint === null) throw bridgeError("CDP_CONNECT_FAILED", "请从作品卡打开发布浏览器");
        return chromium.connectOverCDP(endpoint, { timeout: connectTimeoutMs });
      })
        .then((instance) => {
          const controller = new AbortController();
          const generation = {
            instance, pending, controller, context: null,
            signal: identityOwnerSignal === null ? controller.signal
              : AbortSignal.any([controller.signal, identityOwnerSignal]),
          };
          if (browserPromise === pending && !identityClosed) identityGeneration = generation;
          else controller.abort();
          const clearDisconnectedInstance = () => {
            controller.abort();
            if (identityGeneration === generation) identityGeneration = null;
            if (browserPromise === pending) browserPromise = null;
          };
          if (typeof instance.once === "function") instance.once("disconnected", clearDisconnectedInstance);
          else if (typeof instance.on === "function") instance.on("disconnected", clearDisconnectedInstance);
          return instance;
        })
        .catch((error) => {
          // A rejected promise must not be cached forever. The operator may
          // start the dedicated Chrome after the first attempt; the next
          // governed call should be able to reconnect without restarting DSH.
          if (browserPromise === pending) browserPromise = null;
          checkConnection(signal);
          if (timedOut(error)) throw bridgeError("CDP_CONNECT_TIMEOUT", "连接受治理Chrome超时；未开始页面操作");
          throw bridgeError("CDP_CONNECT_FAILED", "无法连接受治理Chrome CDP");
        });
    browserPromise = pending;
    return pending;
  }

  // Only the local desktop button can start this dedicated persistent Chrome.
  // Playwright owns the persistent profile's private transport.
  async function openManagedBrowser({ signal } = {}) {
    checkConnection(signal);
    if (!managedProfileDirectory || !isAbsolute(managedProfileDirectory)) throw bridgeError("PUBLISH_BROWSER_NOT_CONFIGURED", "尚未配置汇作发布浏览器");
    if (managedContext?.browser()?.isConnected()) return;
    if (!managedOpening) managedOpening = (async () => {
      const chromium = chromiumProvider ? await chromiumProvider() : (await import("playwright-core")).chromium;
      checkConnection(signal);
      const context = await chromium.launchPersistentContext(managedProfileDirectory, {
        channel: "chrome", headless: false, chromiumSandbox: true, viewport: null, timeout: connectTimeoutMs,
      });
      if (signal?.aborted || identityClosed || identityOwnerSignal?.aborted) {
        await context.close();
        checkConnection(signal);
      }
      managedContext = context;
      context.once("close", () => { if (managedContext === context) managedContext = null; });
    })().finally(() => { managedOpening = null; });
    await managedOpening;
    checkConnection(signal);
  }

  async function cachedBrowser(signal) {
    checkConnection(signal);
    const pending = browserPromise ?? connectBrowser(signal);
    const instance = await pending;
    checkConnection(signal);
    return { instance, pending };
  }

  async function browser(signal) {
    let { instance, pending } = await cachedBrowser(signal);
    if (!instance.isConnected()) {
      // A stale Browser object is safe to replace before any platform page
      // operation begins. Reconnect exactly once here; platform actions are
      // never retried by this transport recovery path.
      if (browserPromise === pending) browserPromise = null;
      ({ instance, pending } = await cachedBrowser(signal));
      if (!instance.isConnected()) {
        if (browserPromise === pending) browserPromise = null;
        throw bridgeError("CDP_DISCONNECTED", "专用Chrome CDP连接已断开");
      }
    }
    return instance;
  }

  async function context(signal) {
    const instance = await browser(signal);
    checkConnection(signal);
    const contexts = instance.contexts();
    if (contexts.length !== 1) throw bridgeError("CDP_CONTEXT_AMBIGUOUS", "专用Chrome必须恰有一个浏览器上下文");
    return contexts[0];
  }

  async function getPage(first, second) {
    const request = requestShape(first, second);
    const target = safeTarget(request.origin, request.url);
    const targetUrl = new URL(target);
    const ctx = await context();
    const sameOrigin = ctx.pages().filter((candidate) => alive(candidate) && pageOrigin(candidate) === request.origin);
    const exactPages = sameOrigin.filter((candidate) => {
      try {
        const current = new URL(candidate.url());
        return current.pathname === targetUrl.pathname && current.search === targetUrl.search;
      } catch { return false; }
    });
    if (exactPages.length > 1) throw bridgeError("CDP_PAGE_AMBIGUOUS", "目标页面不唯一；保留现有标签，通过原intent绑定解析操作页");
    // A management read must not redirect an unrelated, possibly filled compose
    // tab. Mutation/recovery callers use newActionPage/adoptBoundActionPage.
    const page = exactPages[0] ?? await ctx.newPage();
    // An existing operator tab is reused read-only here; it is not ours to snapshot.
    if (exactPages.length === 0) notePage(page);
    if (exactPages.length === 0) {
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90_000 }).catch((error) => { throw navigationFailure(error); });
    }
    assertNavigationTarget(page, target);
    if (request.returnPageOnly) return page;
    return {
      page,
      purpose: typeof request.purpose === "string" ? request.purpose : "platform-page",
      competingCreatePages: request.exclusive ? Math.max(0, exactPages.length - 1) : 0
    };
  }

  function inspectionTimeout(value = 15_000) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 90_000) {
      throw new TypeError("inspection timeout must be between 1 and 90000 milliseconds");
    }
    return value;
  }

  async function newInspectionPage({ origin, url, purpose, timeoutMs, signal, setReadWindow } = {}) {
    signal?.throwIfAborted();
    const target = safeTarget(origin, url);
    const timeout = inspectionTimeout(timeoutMs);
    if (typeof purpose !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(purpose)) {
      throw new TypeError("inspection purpose must be a safe kebab-case identifier");
    }
    // Only registered login inspection may follow its exact login landing; DOM evidence still decides login status.
    const loginLanding = Object.entries(PREFLIGHT_PAGES).find(([platform, entry]) => entry.origin === origin
      && (purpose === `${platform.replace(/_/g, "-")}-preflight` && target === entry.url
        || purpose === `${platform.replace(/_/g, "-")}-login` && target === entry.loginUrl))?.[1].loginUrl;
    const readSignal = setReadWindow ? signal : undefined;
    const ctx = await waitForBrowserRead(context(signal), readSignal);
    checkConnection(signal);
    // Uncertain-outcome inspection must never navigate an operator-owned tab:
    // opening a dedicated page prevents an existing compose surface from
    // being destroyed or autosaved while we read HOME/MANAGE/UPLOAD.
    const page = await waitForBrowserRead(Promise.resolve(ctx.newPage()).then(async created => {
      if (readSignal?.aborted) {
        // newPage cannot be cancelled. Release only its late result before any navigation.
        await created.close({ runBeforeUnload: false }).catch(() => {});
        readSignal.throwIfAborted();
      }
      return created;
    }), readSignal);
    notePage(page);
    inspectionPages.add(page);
    inspectionTargets.set(page, { origin, path: new URL(target).pathname });
    try {
      signal?.throwIfAborted();
      setReadWindow?.(timeout);
      await waitForBrowserRead(page.goto(target, { waitUntil: "domcontentloaded", timeout }).catch(error => { throw navigationFailure(error); }), readSignal);
      signal?.throwIfAborted();
      assertNavigationTarget(page, target, loginLanding);
      return { page, purpose, createdForInspection: true };
    } catch (error) {
      inspectionPages.delete(page);
      inspectionTargets.delete(page);
      await waitForBrowserRead(page.close({ runBeforeUnload: false }), readSignal).catch(() => {});
      signal?.throwIfAborted();
      throw error;
    }
  }

  async function refreshInspectionPage({ page, origin, url, purpose, timeoutMs } = {}) {
    const target = safeTarget(origin, url);
    const timeout = inspectionTimeout(timeoutMs);
    const owned = inspectionTargets.get(page);
    if (!inspectionPages.has(page) || !alive(page) || !owned || owned.origin !== origin ||
        owned.path !== new URL(target).pathname || pageOrigin(page) !== origin ||
        new URL(page.url()).pathname !== owned.path) {
      throw bridgeError("INSPECTION_PAGE_OWNERSHIP_INVALID", "只能刷新本session同平台同路径的只读检查页");
    }
    if (typeof purpose !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(purpose)) {
      throw new TypeError("inspection purpose must be a safe kebab-case identifier");
    }
    // Refresh the one inspection surface. Never discover or replace it with
    // an operator's compose page, including when navigation fails.
    await page.goto(target, { waitUntil: "domcontentloaded", timeout }).catch((error) => { throw navigationFailure(error); });
    assertNavigationTarget(page, target);
    return { page, purpose, createdForInspection: true, reused: true };
  }

  async function closeInspectionPage(page) {
    if (!page || !inspectionPages.has(page)) {
      throw bridgeError("INSPECTION_PAGE_OWNERSHIP_INVALID", "只能关闭本session新建的只读检查页");
    }
    inspectionPages.delete(page);
    inspectionTargets.delete(page);
    await page.close({ runBeforeUnload: false });
  }

  async function hoverWechatManagementVisibility({page,frame,expectedRowText}) {
    const binding=wechatDefaultFrameBindings.get(frame);
    const valid=()=>inspectionPages.has(page)&&alive(page)&&page.url()==='https://channels.weixin.qq.com/platform/post/list'&&
      binding?.page===page&&binding.expectedPath==='/micro/content/post/list'&&binding.expectedName==='content'&&
      matchingWechatChildFrames(page,binding).length===1&&matchingWechatChildFrames(page,binding)[0]===binding.frame;
    if(!valid())throw bridgeError('INSPECTION_PAGE_OWNERSHIP_INVALID','权限读取悬停仅限本session独立管理检查页');
    let hoverAttempted=false;const hoverPoints=[];
    if(typeof page.locator==='function') {
      let phase='ROW';
      try {
        // Use Playwright's isolated-world locator and protocol geometry on the
        // actual rendered shadow tree. Page main-world rect/point methods can
        // both be patched by Wujie, even when called via their prototypes.
        for(phase of ['ROW','MENU']) {
          const rows=page.locator(`${WX.listBody} > ${WX.row}`);
          const indexes=await rows.evaluateAll((nodes,expected)=>nodes.length>100?[]:nodes.flatMap((n,i)=>
            n.isConnected&&String(n.innerText||n.textContent||'').replace(/\s+/g,' ').trim()===expected?[i]:[]),expectedRowText);
          if(indexes.length!==1)return {status:'HOVER_ROW_NOT_UNIQUE',candidate_count:indexes.length,hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
          const row=rows.nth(indexes[0]);
          const target=phase==='ROW'?row:row.locator(WX.popoverTarget);
          const count=await target.count();
          if(count!==1||!await target.isVisible())return {status:'HOVER_CONTROL_NOT_UNIQUE',candidate_count:count,hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
          const handle=await target.elementHandle();
          if(!handle)return {status:'HOVER_NODE_DETACHED',hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
          try {
            if(!valid())return {status:'HOVER_BINDING_DRIFT',hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
            const bound=await handle.evaluate((n,{expected,rowCss})=>n.isConnected&&String(n.closest(rowCss)?.innerText||'').replace(/\s+/g,' ').trim()===expected,{expected:expectedRowText,rowCss:WX.row});
            if(!bound)return {status:'HOVER_ROW_BINDING_DRIFT',hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
            hoverAttempted=true;await handle.hover({timeout:3000});
            const box=await handle.boundingBox();
            hoverPoints.push({phase,coordinate_space:'DRIVER_PROTOCOL',x:null,y:null,protocol_box:box});
          }finally{await handle.dispose();}
          if(phase==='ROW')await pause(350);
        }
        return {status:'HOVER_REQUESTED',hover_attempted:true,hover_points:hoverPoints};
      }catch{return {status:'HOVER_DRIVER_READ_UNCERTAIN',hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};}
    }
    for(const phase of ['ROW','MENU']) {
      const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      // Wujie may project the actual row into the top document's shadow tree
      // while its execution iframe has no visible geometry. Bind that actual
      // top-document row and hit-test it; never infer a zero iframe offset.
      const top=await page.evaluate(`(${WECHAT_MANAGEMENT_HOVER_EXPRESSION})(${JSON.stringify({expectedRowText,phase,viewport,coordinateSpace:'TOP'})})`);
      if(top?.status==='HOVER_POINT_BOUND'&&top.coordinate_space==='TOP') {
        if(!valid())return {status:'HOVER_BINDING_DRIFT',hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
        await page.mouse.move(top.x,top.y);hoverAttempted=true;
        hoverPoints.push({phase,x:top.x,y:top.y,viewport,coordinate_space:'TOP',root_count:top.root_count,hit_test_verified:true});
        if(phase==='ROW')await pause(350);
        continue;
      }
      if(top?.status!=='LIST_NOT_UNIQUE'||top.list_count!==0)return {...top,hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
      const observed=await evaluateDefaultFrame({page,frame,expression:WECHAT_MANAGEMENT_HOVER_EXPRESSION,args:{expectedRowText,phase,viewport}});
      if(observed?.status!=='HOVER_POINT_BOUND')return {...observed,hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
      // The expression returns child-document client coordinates, while
      // Playwright mouse coordinates belong to the outer page viewport.
      // A live, untransformed content iframe is required; hidden Wujie backing
      // frames must not be treated as a zero-offset fallback.
      const element=await binding.frame.frameElement();
      let box,geometry;
      try {box=await element.boundingBox();geometry=await element.evaluate(n=>({left:n.clientLeft,top:n.clientTop,width:n.clientWidth,height:n.clientHeight,
        outerWidth:n.offsetWidth,outerHeight:n.offsetHeight,transform:getComputedStyle(n).transform}));}
      finally{await element.dispose();}
      if(!box||!geometry||![box.x,box.y,box.width,box.height,geometry.left,geometry.top,geometry.width,geometry.height,geometry.outerWidth,geometry.outerHeight].every(Number.isFinite)||
        geometry.width<=0||geometry.height<=0||!['none','matrix(1, 0, 0, 1, 0, 0)'].includes(geometry.transform)||
        Math.abs(box.width-geometry.outerWidth)>0.5||Math.abs(box.height-geometry.outerHeight)>0.5||
        observed.x<0||observed.y<0||observed.x>=geometry.width||observed.y>=geometry.height)
        return {status:'HOVER_FRAME_GEOMETRY_UNVERIFIED',hover_attempted:hoverAttempted,hover_phase:phase,hover_points:hoverPoints};
      const x=box.x+geometry.left+observed.x,y=box.y+geometry.top+observed.y;
      if(!valid()||!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=viewport.width||y>=viewport.height)
        return {status:'HOVER_POINT_OUTSIDE_VIEWPORT',hover_attempted:hoverAttempted,hover_phase:phase};
      // Hover only. Row hover first reveals controls hidden by row CSS.
      await page.mouse.move(x,y);hoverAttempted=true;hoverPoints.push({phase,x,y,viewport,frame_offset:{x:box.x+geometry.left,y:box.y+geometry.top},child_point:{x:observed.x,y:observed.y}});
      if(phase==='ROW')await pause(350);
    }
    return {status:'HOVER_REQUESTED',hover_attempted:true,hover_points:hoverPoints};
  }

  async function openWechatManagementVisibility({page,frame,expectedRowText}) {
    const binding=wechatDefaultFrameBindings.get(frame);
    const valid=()=>inspectionPages.has(page)&&alive(page)&&page.url()==='https://channels.weixin.qq.com/platform/post/list'&&
      binding?.page===page&&binding.expectedPath==='/micro/content/post/list'&&binding.expectedName==='content'&&
      matchingWechatChildFrames(page,binding).length===1&&matchingWechatChildFrames(page,binding)[0]===binding.frame;
    if(!valid())throw bridgeError('INSPECTION_PAGE_OWNERSHIP_INVALID','可见权限查看只允许自有管理检查页');
    if(visibilityInspectionClickedPages.has(page))return {status:'OPEN_ALREADY_ATTEMPTED',ui_inspection_click_attempted:false};
    let handle=null,attempted=false;
    try {
      const rows=page.locator(`${WX.listBody} > ${WX.row}`);
      const indexes=await rows.evaluateAll((nodes,expected)=>nodes.length>100?[]:nodes.flatMap((n,i)=>n.isConnected&&
        String(n.innerText||n.textContent||'').replace(/\s+/g,' ').trim()===expected?[i]:[]),expectedRowText);
      if(indexes.length!==1)return {status:'ROW_NOT_UNIQUE',ui_inspection_click_attempted:false};
      const allControls=rows.nth(indexes[0]).locator(WX.rowAction);
      const controlIndexes=await allControls.evaluateAll(nodes=>nodes.length>64?[]:nodes.flatMap((n,i)=>
        n.isConnected&&String(n.innerText||n.textContent||'').replace(/\s+/g,' ').trim()==='可见权限'?[i]:[]));
      if(controlIndexes.length!==1)return {status:'CONTROL_NOT_UNIQUE',control_candidate_count:controlIndexes.length,ui_inspection_click_attempted:false};
      const controls=allControls.nth(controlIndexes[0]);
      if(!await controls.isVisible())return {status:'CONTROL_NOT_VISIBLE',control_candidate_count:1,ui_inspection_click_attempted:false};
      handle=await controls.elementHandle();
      if(!handle||!valid()||!await handle.evaluate((n,{expected,rowCss})=>n.isConnected&&String(n.innerText||'').trim()==='可见权限'&&
        n.getAttribute('aria-disabled')!=='true'&&String(n.closest(rowCss)?.innerText||'').replace(/\s+/g,' ').trim()===expected,{expected:expectedRowText,rowCss:WX.row}))
        return {status:'CONTROL_BINDING_DRIFT',control_candidate_count:1,ui_inspection_click_attempted:false};
      visibilityInspectionClickedPages.add(page);attempted=true;
      await handle.click({timeout:3000});
      return {status:'OPEN_REQUESTED',ui_inspection_click_attempted:true};
    }catch{return {status:'READ_UNCERTAIN',ui_inspection_click_attempted:attempted};}
    finally{await handle?.dispose?.().catch(()=>{});}
  }

  async function inspectDouyinExistingDraft(page) {
    const valid=()=>inspectionPages.has(page)&&alive(page)&&pageOrigin(page)==='https://creator.douyin.com'&&
      ['/creator-micro/content/upload','/creator-micro/content/post/video'].includes(new URL(page.url()).pathname);
    if(!valid()||new URL(page.url()).pathname!=='/creator-micro/content/upload')
      throw bridgeError('INSPECTION_PAGE_OWNERSHIP_INVALID','旧草稿查看只允许本session新建的独立上传检查页');
    // Round 8 (owner): read only. No click, so the draft's own fields are not read; the
    // result says whether the one old-draft prompt (and its 继续编辑 control) is shown.
    const observed=await page.evaluate(`(${DOUYIN_EXISTING_DRAFT_READ_EXPRESSION})({mode:"PROMPT"})`);
    return {...observed,navigation_click_attempted:false,page_path:new URL(page.url()).pathname};
  }

  async function runOwnedActionNavigation(page, { origin, url, reload = false } = {}) {
    if (!page || !actionPages.has(page)) {
      throw bridgeError("ACTION_PAGE_OWNERSHIP_INVALID", "只能导航Host为本次操作新建的页面");
    }
    const target = safeTarget(origin, url);
    const expected = new URL(target);
    let realDialogObserved = false;
    let dialogHandlingError = null;
    const dialogTasks = [];
    const onDialog = (dialog) => {
      realDialogObserved = true;
      const task = Promise.resolve().then(() => dialog.dismiss()).catch((error) => {
        // Playwright may deliver a real dialog event after the page has
        // already closed that dialog.  This exact race is harmless only in
        // this pre-mutation, Host-owned navigation boundary.
        if (!NO_DIALOG_SHOWING.test(String(error?.message || error))) dialogHandlingError ??= error;
      });
      dialogTasks.push(task);
    };
    if (typeof page.on === "function") page.on("dialog", onDialog);
    let navigationError = null;
    try {
      if (reload && typeof page.reload === "function") {
        await page.reload({ waitUntil: "domcontentloaded", timeout: 90_000 });
      } else {
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90_000 });
      }
    } catch (error) {
      navigationError = error;
    } finally {
      if (typeof page.off === "function") page.off("dialog", onDialog);
      else if (typeof page.removeListener === "function") page.removeListener("dialog", onDialog);
    }
    await Promise.all(dialogTasks);
    if (dialogHandlingError) throw navigationFailure(dialogHandlingError);

    let observed = null;
    try { observed = new URL(page.url()); } catch { /* handled below */ }
    const postcondition = alive(page) && observed?.origin === origin && observed.pathname === expected.pathname;
    const benignDialogRaceIgnored = navigationError !== null && realDialogObserved &&
      NO_DIALOG_SHOWING.test(String(navigationError?.message || navigationError)) && postcondition;
    if (navigationError && !benignDialogRaceIgnored) throw navigationFailure(navigationError);
    assertNavigationTarget(page, target);
    return { page, realDialogObserved, benignDialogRaceIgnored };
  }

  async function newActionPage({ origin, url, purpose } = {}) {
    const target = safeTarget(origin, url);
    if (typeof purpose !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(purpose)) {
      throw new TypeError("action purpose must be a safe kebab-case identifier");
    }
    const ctx = await context();
    // Mutation work receives its own Host-owned page. Never reuse or navigate
    // an operator-owned tab, and keep its ownership distinct from inspection.
    const page = await ctx.newPage();
    notePage(page);
    actionPages.add(page);
    liveActionPages.add(page);
    try {
      const navigation = await runOwnedActionNavigation(page, { origin, url: target });
      return { page, purpose, createdForAction: true, ...navigation };
    } catch (error) {
      try {
        await page.close({ runBeforeUnload: false });
        actionPages.delete(page);
        liveActionPages.delete(page);
      } catch {
        // Retain ownership so session.close() can make one later cleanup pass.
      }
      throw error;
    }
  }

  async function closeActionPage(page) {
    if (!page || !actionPages.has(page)) {
      throw bridgeError("ACTION_PAGE_OWNERSHIP_INVALID", "只能关闭本session新建的操作页");
    }
    if (alive(page)) await page.close({ runBeforeUnload: false });
    actionPages.delete(page);
    liveActionPages.delete(page);
    retainedActionPages.delete(page);
  }

  function retainActionPage(page) {
    if (!page || !actionPages.has(page) || !liveActionPages.has(page) || !alive(page)) {
      throw bridgeError("ACTION_PAGE_OWNERSHIP_INVALID", "只能保留当前session持有的存活操作页");
    }
    retainedActionPages.add(page);
    return true;
  }

  function exactActionPageRoute({ origin, path } = {}) {
    if (typeof path !== "string" || !path.startsWith("/") ||
        path.includes("?") || path.includes("#") || /[\u0000-\u001f\u007f]/u.test(path)) {
      throw bridgeError("ACTION_PAGE_BINDING_ROUTE_INVALID", "操作页绑定path必须是无查询参数的绝对路径");
    }
    const href = safeTarget(origin, `${origin}${path}`);
    const parsed = new URL(href);
    if (parsed.pathname !== path || parsed.search || parsed.hash || href !== `${origin}${path}`) {
      throw bridgeError("ACTION_PAGE_BINDING_ROUTE_INVALID", "操作页绑定origin/path不是精确平台URL");
    }
    return Object.freeze({ origin, path, href });
  }

  async function targetInfoForPage(page, signal) {
    if (!alive(page) || typeof page?.context !== "function") {
      throw bridgeError("ACTION_PAGE_BINDING_TARGET_UNREADABLE", "操作页target不可读取");
    }
    let cdp = null;
    try {
      const pageContext = page.context();
      if (!pageContext || typeof pageContext.newCDPSession !== "function") {
        throw bridgeError("ACTION_PAGE_BINDING_TARGET_UNREADABLE", "操作页不支持独立CDP target核验");
      }
      signal?.throwIfAborted();
      const attaching = pageContext.newCDPSession(page);
      if (signal) {
        void attaching.then((session) => {
          if (signal.aborted) void session.detach().catch(() => {});
        }, () => {});
      }
      cdp = await waitForBrowserRead(attaching, signal);
      signal?.throwIfAborted();
      const response = await waitForBrowserRead(cdp.send("Target.getTargetInfo"), signal);
      const targetInfo = response?.targetInfo;
      if (!targetInfo || typeof targetInfo.targetId !== "string" ||
          !/^[A-Za-z0-9_-]{1,128}$/u.test(targetInfo.targetId) ||
          typeof targetInfo.url !== "string") {
        throw bridgeError("ACTION_PAGE_BINDING_TARGET_UNREADABLE", "操作页target metadata无效");
      }
      return Object.freeze({
        targetId: targetInfo.targetId,
        url: targetInfo.url,
        type: typeof targetInfo.type === "string" ? targetInfo.type : null
      });
    } catch (error) {
      if (typeof error?.code === "string" && error.code.startsWith("ACTION_PAGE_BINDING_")) throw error;
      throw bridgeError("ACTION_PAGE_BINDING_TARGET_UNREADABLE", "操作页target metadata读取失败");
    } finally {
      const detached = cdp?.detach?.().catch(() => {});
      if (detached) await waitForBrowserRead(detached, signal).catch(() => {});
    }
  }

  // Host-only: the input cannot select an endpoint, context, URL or CDP command.
  async function verifyPageTarget(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some((key) => !["targetId", "signal", "expectedBinding"].includes(key)) ||
        typeof input.targetId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(input.targetId) ||
        !(input.signal instanceof AbortSignal)) {
      throw bridgeError("CDP_TARGET_IDENTITY_INVALID", "目标核验参数无效");
    }
    const { targetId, signal, expectedBinding } = input;
    signal.throwIfAborted();
    if (identityClosed || identityOwnerSignal?.aborted) {
      throw bridgeError("CDP_TARGET_IDENTITY_UNAVAILABLE", "原CDP所有者已关闭");
    }
    const previous = expectedBinding === undefined ? undefined : identityBindings.get(expectedBinding);
    if (expectedBinding !== undefined && (previous === undefined || previous.targetId !== targetId)) {
      throw bridgeError("CDP_TARGET_IDENTITY_STALE", "目标核验绑定无效");
    }
    // Only the first verification can use normal lazy connection/recovery.
    if (previous === undefined) await waitForBrowserRead(browser(), identityOwnerSignal === null
      ? signal : AbortSignal.any([signal, identityOwnerSignal]));
    const generation = previous?.generation ?? identityGeneration;
    const ensureCurrent = () => {
      signal.throwIfAborted();
      if (identityClosed || !generation || generation !== identityGeneration ||
          generation.pending !== browserPromise || generation.signal.aborted ||
          !generation.instance.isConnected()) {
        throw bridgeError("CDP_TARGET_IDENTITY_STALE", "原CDP连接代次已失效");
      }
      const contexts = generation.instance.contexts();
      if (contexts.length !== 1 || (generation.context !== null && contexts[0] !== generation.context)) {
        generation.controller.abort();
        throw bridgeError("CDP_CONTEXT_AMBIGUOUS", "专用Chrome上下文已改变或不唯一");
      }
      generation.context ??= contexts[0];
      if (previous && previous.context !== generation.context) {
        throw bridgeError("CDP_TARGET_IDENTITY_STALE", "原CDP上下文绑定已失效");
      }
      return generation.context;
    };
    const allowedContext = ensureCurrent();
    const readSignal = AbortSignal.any([signal, generation.signal]);
    const matches = [];
    // ponytail: query the allowed context's current pages; no target cache can
    // outlive a browser generation or replace this independent native read.
    for (const page of allowedContext.pages()) {
      ensureCurrent();
      const info = await waitForBrowserRead(targetInfoForPage(page, readSignal), readSignal);
      ensureCurrent();
      if (info.targetId === targetId) {
        if (info.type !== "page" || !alive(page) || page.context() !== allowedContext) {
          throw bridgeError("CDP_TARGET_IDENTITY_STALE", "目标不是当前上下文的存活page");
        }
        matches.push(page);
      }
    }
    ensureCurrent();
    if (matches.length !== 1 || !allowedContext.pages().includes(matches[0]) || !alive(matches[0]) ||
        (previous && previous.page !== matches[0])) {
      throw bridgeError("CDP_TARGET_IDENTITY_STALE", "page目标不存在、不唯一或已替换");
    }
    if (expectedBinding !== undefined) return expectedBinding;
    const binding = Object.freeze({
      targetId,
      signal: generation.signal,
      allowsOrdinaryInteraction: () => {
        try {
          ensureCurrent();
          const page = matches[0];
          if (!alive(page) || !allowedContext.pages().includes(page) || typeof page.frames !== 'function') return false;
          return [page, ...page.frames()].every(frame => {
            const url = new URL(frame.url());
            return ['https:', 'http:'].includes(url.protocol) && !ALLOWED_ORIGINS.has(url.origin);
          });
        } catch { return false; }
      },
      isCurrent: () => {
        if (identityClosed || identityOwnerSignal?.aborted || generation !== identityGeneration ||
            generation.pending !== browserPromise || generation.signal.aborted || !generation.instance.isConnected()) return false;
        const contexts = generation.instance.contexts();
        return contexts.length === 1 && contexts[0] === allowedContext;
      },
    });
    identityBindings.set(binding, { targetId, generation, context: allowedContext, page: matches[0] });
    return binding;
  }

  function targetInfoMatchesRoute(page, targetInfo, route) {
    if (!alive(page) || page.url() !== targetInfo.url) return false;
    try {
      const current = new URL(targetInfo.url);
      const knownComposeEntry=route.origin==='https://creator.douyin.com'&&route.path==='/creator-micro/content/post/video'&&
        current.search==='?enter_from=publish_page';
      return current.origin === route.origin && current.pathname === route.path &&
        (current.search === ""||knownComposeEntry) && current.hash === "" &&
        current.username === "" && current.password === "";
    } catch {
      return false;
    }
  }

  async function describeActionPage(page, routeRequest = {}) {
    if (!page || !actionPages.has(page) || !alive(page)) {
      throw bridgeError("ACTION_PAGE_OWNERSHIP_INVALID", "只能描述当前session持有的存活操作页");
    }
    const route = exactActionPageRoute(routeRequest);
    const targetInfo = await targetInfoForPage(page);
    if (!targetInfoMatchesRoute(page, targetInfo, route)) {
      throw bridgeError("ACTION_PAGE_BINDING_DRIFT", "操作页target或精确URL已漂移");
    }
    return Object.freeze({
      target_id: targetInfo.targetId,
      origin: route.origin,
      path: route.path
    });
  }

  async function describeExistingDouyinCompose(page) {
    // Read-only target inventory. Ownership is created by the Host CAS store,
    // not by this descriptor or by whichever browser tab happens to be active.
    const route={origin:'https://creator.douyin.com',path:'/creator-micro/content/post/video'};
    const ctx=await context();
    if(!alive(page)||!ctx.pages().includes(page)||inspectionPages.has(page))
      throw bridgeError('ACTION_PAGE_OWNERSHIP_INVALID','候选必须为当前浏览器真实编辑页，不能采用只读检查页');
    const info=await targetInfoForPage(page);
    if(!targetInfoMatchesRoute(page,info,route))throw bridgeError('ACTION_PAGE_BINDING_DRIFT','候选编辑页地址发生变化');
    return Object.freeze({target_id:info.targetId,origin:route.origin,path:route.path});
  }

  async function readBoundActionPage({ target_id: targetId, origin, path } = {}) {
    if (typeof targetId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(targetId)) {
      throw bridgeError("ACTION_PAGE_BINDING_TARGET_INVALID", "操作页绑定target_id无效");
    }
    const route = exactActionPageRoute({ origin, path });
    const ctx = await context();
    const targetMatches = [];
    for (const page of ctx.pages().filter(alive)) {
      const targetInfo = await targetInfoForPage(page);
      if (targetInfo.targetId === targetId) targetMatches.push({ page, targetInfo });
    }
    if (targetMatches.length === 0) {
      throw bridgeError("ACTION_PAGE_BINDING_NOT_FOUND", "未找到绑定的存活操作页target");
    }
    if (targetMatches.length !== 1) {
      throw bridgeError("ACTION_PAGE_BINDING_AMBIGUOUS", "绑定的操作页target不唯一");
    }
    const [{ page, targetInfo }] = targetMatches;
    if (inspectionPages.has(page)) {
      throw bridgeError("ACTION_PAGE_BINDING_OWNERSHIP_CONFLICT", "只读检查页不得提升为恢复操作页");
    }
    if (!targetInfoMatchesRoute(page, targetInfo, route)) {
      throw bridgeError("ACTION_PAGE_BINDING_DRIFT", "绑定的操作页target或精确URL已漂移");
    }
    return Object.freeze({
      page,
      target_id: targetInfo.targetId,
      origin: route.origin,
      path: route.path,
      adopted: false
    });
  }

  async function adoptBoundActionPage(input = {}) {
    const result = await readBoundActionPage(input);
    notePage(result.page);
    actionPages.add(result.page);
    liveActionPages.add(result.page);
    retainedActionPages.add(result.page);
    return Object.freeze({...result,adopted:true});
  }

  async function navigateActionPage({ page, origin, url, purpose } = {}) {
    if (typeof purpose !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(purpose)) {
      throw new TypeError("action navigation purpose must be a safe kebab-case identifier");
    }
    return runOwnedActionNavigation(page, { origin, url });
  }

  async function reloadActionPage({ page, origin, purpose } = {}) {
    if (typeof purpose !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(purpose)) {
      throw new TypeError("action reload purpose must be a safe kebab-case identifier");
    }
    return runOwnedActionNavigation(page, { origin, url: page?.url?.(), reload: true });
  }

  async function inspectWechatComposeSurface({ page } = {}) {
    if (!page || !actionPages.has(page)) {
      throw bridgeError("ACTION_PAGE_OWNERSHIP_INVALID", "只能检查Host为本次操作新建的视频号页面");
    }
    if (pageOrigin(page) !== "https://channels.weixin.qq.com") {
      throw bridgeError("CDP_NAVIGATION_ORIGIN_DRIFT", "视频号操作页离开固定origin");
    }
    const safePath = (value) => {
      try {
        const parsed = new URL(value);
        return parsed.origin === "https://channels.weixin.qq.com" ? parsed.pathname : "/origin-drift";
      } catch { return "/unreadable"; }
    };
    const frames = typeof page.frames === "function" ? page.frames() : [];
    const contentFrames = frames.filter((frame) => {
      try { return typeof frame.name === "function" && frame.name() === "content"; }
      catch { return false; }
    });
    const iframePaths = [...new Set(contentFrames.map((frame) => {
      try { return safePath(frame.url()); } catch { return "/unreadable"; }
    }))].sort().slice(0, 8);
    const createFrames = contentFrames.filter((frame) => {
      try { return safePath(frame.url()) === "/micro/content/post/create"; }
      catch { return false; }
    });
    let fileInputCount = 0;
    let videoFileInputCount = 0;
    let titleFieldCount = 0;
    let descriptionFieldCount = 0;
    try {
      for (const frame of createFrames) {
        const fileState = await frame.locator('input[type="file"]').evaluateAll((nodes) => {
          const compact = (value) => String(value || "").toLowerCase();
          return {
            total: nodes.length,
            video: nodes.filter((node) => {
              const accept = compact(node.getAttribute?.("accept"));
              return accept.includes("video") || /(?:^|[,\s])\.(?:mp4|mov|m4v|avi|webm)(?:$|[,\s])/.test(accept);
            }).length
          };
        });
        fileInputCount += fileState.total;
        videoFileInputCount += fileState.video;
        titleFieldCount += await frame.locator([
          'input[placeholder="概括视频主要内容，字数建议6-16个字符"]',
          'input[placeholder="填写短标题有机会获得更多流量"]'
        ].join(",")).count();
        descriptionFieldCount += await frame.locator(WX.descriptionField).count();
      }
    } catch {
      fileInputCount = -1;
      videoFileInputCount = -1;
      titleFieldCount = -1;
      descriptionFieldCount = -1;
    }
    const ctx = await context();
    const originPages = ctx.pages().filter((candidate) => alive(candidate) &&
      pageOrigin(candidate) === "https://channels.weixin.qq.com");
    const createPageCount = originPages.filter((candidate) => {
      try { return new URL(candidate.url()).pathname === "/platform/post/create"; }
      catch { return false; }
    }).length;
    const hostOwnedActionPageCount = originPages.filter((candidate) => actionPages.has(candidate)).length;
    const iframeState = iframePaths.includes("/micro/content/post/create") ? "CREATE_MOUNTED"
      : (iframePaths.length === 0 ? "MISSING"
        : (iframePaths.every((path) => path === "/empty.html") ? "EMPTY" : "OTHER"));
    return {
      outer_path: safePath(page.url()),
      iframe_state: iframeState,
      iframe_paths: iframePaths,
      content_frame_count: contentFrames.length,
      create_page_count: createPageCount,
      host_owned_action_page_count: hostOwnedActionPageCount,
      file_input_count: fileInputCount,
      video_file_input_count: videoFileInputCount,
      title_field_count: titleFieldCount,
      description_field_count: descriptionFieldCount
    };
  }

  async function navigate(page, url, origin = new URL(url).origin) {
    const target = safeTarget(origin, url);
    await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90_000 }).catch((error) => { throw navigationFailure(error); });
    assertNavigationTarget(page, target);
    return page;
  }

  const wechatControlBindings=new WeakMap();
  async function resolveWechatControl({page,frame,text,selectorCandidates,dialogOnly=false,inspectOnly=false,pointer=false}) {
    if(inspectOnly)pointer=text==='编辑'&&!dialogOnly&&selectorCandidates?.some(selector=>selector.includes('.edit-btn'));
    const args={text,selectors:Array.isArray(selectorCandidates)&&selectorCandidates.length?selectorCandidates:['button','[role="button"]','a','label'],dialogOnly,marker:randomUUID(),pointer};
    const state=await evaluateDefaultFrame({page,frame,expression:WECHAT_CONTROL_EXPRESSION,args:{...args,action:inspectOnly?'INSPECT':'BIND'},label:inspectOnly?'wechat.control.inspect':'wechat.control.bind'});
    if(inspectOnly) return {binding:null,readOnly:true,candidateCount:state?.candidateCount??null,
      connected:state?.valid===true,visible:state?.valid===true,disabled:state?.valid!==true,textMatched:state?.valid===true,
      observation:{total_count:state?.totalCount??null,matched_count:state?.matchedCount??null,eligible_count:state?.candidateCount??null,
        marker_conflict:state?.markerConflict===true,reason:state?.reason??'UNAVAILABLE',
        default_context_verified:true,frame_name:wechatDefaultFrameBindings.get(frame)?.expectedName??null,frame_path:wechatDefaultFrameBindings.get(frame)?.expectedPath??null,
        selector_counts:state?.selectorCounts??null,visible:state?.visible??null,enabled:state?.enabled??null,
        pointer_hit:state?.pointerHit??null,pointer_surface:state?.pointerSurface??null,first_failed_check:state?.valid===true?null:state?.reason??'UNAVAILABLE'}};
    if(state?.valid!==true) return {binding:null,candidateCount:state?.candidateCount??0,connected:false,visible:false,disabled:true,textMatched:false};
    const binding=Object.freeze({});wechatControlBindings.set(binding,{page,frame,args});
    return {binding,candidateCount:1,connected:true,visible:true,disabled:false,textMatched:true};
  }

  async function clickText(first, second, third = {}) {
    let page;
    let target;
    let text;
    let options;
    if (first && typeof first === "object" && first.page) {
      ({ page, text } = first);
      options = first;
      target = first.frame ? boundWechatFrameTarget(page, first.frame) : page;
    } else {
      page = first;
      target = page;
      text = second;
      options = third ?? {};
    }
    if (typeof text !== "string" || !text.trim()) throw new TypeError("text is required");
    if(first?.frame && isBoundWechatFrame(first.frame) && supportsDirectWechatCdp(page)) {
      const pointer=text==='编辑' && options.dialogOnly!==true && options.selectorCandidates?.some(selector=>selector.includes('.edit-btn'));
      const resolved=await resolveWechatControl({...options,page,frame:first.frame,text,pointer});
      if(!resolved.binding) return false;
      return clickResolvedControl(resolved.binding,{expectedText:text,onBeforeMutation:options.onBeforeMutation??null,assertActive:options.assertActive??null});
    }
    const onBeforeMutation = options?.onBeforeMutation ?? null;
    if (onBeforeMutation !== null && typeof onBeforeMutation !== "function") {
      throw new TypeError("onBeforeMutation must be a function");
    }
    if (options?.dialogOnly === true) {
      const dialogs = target.locator(WX.dialog);
      const token = randomUUID();
      const exact = options?.exact !== false;
      const selectorCandidates = Array.isArray(options?.selectorCandidates)
        ? options.selectorCandidates.filter((selector) => typeof selector === "string" && selector.trim())
        : [];
      const strictSelectorCandidates = options?.strictSelectorCandidates === true;
      const markerLocator = target.locator(`[${DIALOG_CONTROL_MARKER_ATTRIBUTE}="${token}"]`);
      const assertUnambiguousDialogState = (state) => {
        if (state?.code === "DIALOG_NOT_UNIQUE" && state.visibleDialogCount > 1) {
          throw bridgeError("CDP_DIALOG_AMBIGUOUS", "平台同时出现多个可见对话框，禁止猜测点击目标");
        }
        if (state?.code === "CONTROL_NOT_UNIQUE" && state.eligibleControlCount > 1) {
          throw bridgeError("CDP_DIALOG_CONTROL_AMBIGUOUS", "唯一可见对话框内的同名可用控件不唯一");
        }
        if (["SELECTOR_INVALID", "MARKER_CONFLICT", "MARKER_WRITE_FAILED"].includes(state?.code)) {
          throw bridgeError("CDP_DIALOG_BINDING_FAILED", "对话框控件无法安全绑定");
        }
        return state;
      };
      let initialHandles = [];
      let freshHandles = [];
      try {
        const bound = assertUnambiguousDialogState(await dialogTextControlTurn(dialogs, {
          action: "BIND",
          text,
          exact,
          selectorCandidates,
          strictSelectorCandidates,
          token
        }));
        if (bound?.code !== "BOUND") return false;
        initialHandles = await markerLocator.elementHandles().catch(() => []);
        if (initialHandles.length > 1) {
          throw bridgeError("CDP_DIALOG_CONTROL_AMBIGUOUS", "对话框绑定标记在点击前不唯一");
        }
        if (initialHandles.length !== 1) return false;
        const [initialHandle] = initialHandles;
        if (first?.frame && isBoundWechatFrame(first.frame)) boundWechatFrameTarget(page, first.frame);
        await onBeforeMutation?.();
        if (first?.frame && isBoundWechatFrame(first.frame)) boundWechatFrameTarget(page, first.frame);
        freshHandles = await markerLocator.elementHandles().catch(() => []);
        if (freshHandles.length > 1) {
          throw bridgeError("CDP_DIALOG_CONTROL_AMBIGUOUS", "对话框绑定标记在点击紧前不唯一");
        }
        if (freshHandles.length !== 1) return false;
        const sameNode = await freshHandles[0].evaluate((node, priorNode) => node === priorNode, initialHandle).catch(() => false);
        if (!sameNode) return false;
        if (first?.frame && isBoundWechatFrame(first.frame)) boundWechatFrameTarget(page, first.frame);
        const clicked = assertUnambiguousDialogState(await dialogTextControlTurn(dialogs, {
          action: "CLICK",
          text,
          exact,
          selectorCandidates,
          strictSelectorCandidates,
          token
        }));
        return clicked?.code === "CLICKED";
      } finally {
        await Promise.all(initialHandles.map(async (handle) => {
          await handle.evaluate((node, { marker, property, markerAttribute }) => {
            if (node[property] === marker) delete node[property];
            if (node.getAttribute?.(markerAttribute) === marker) node.removeAttribute(markerAttribute);
          }, {
            marker: token,
            property: DIALOG_CONTROL_TOKEN_PROPERTY,
            markerAttribute: DIALOG_CONTROL_MARKER_ATTRIBUTE
          }).catch(() => {});
        }));
        await dialogTextControlTurn(dialogs, {
          action: "CLEANUP",
          text,
          exact,
          selectorCandidates,
          strictSelectorCandidates,
          token
        }).catch(() => {});
        const disposable = [...new Set([...initialHandles, ...freshHandles])];
        await Promise.all(disposable.map(async (handle) => {
          if (typeof handle?.dispose === "function") await handle.dispose().catch(() => {});
        }));
      }
    }
    const candidate = await firstVisibleTextLocator(target, text, options);
    if (!candidate) return false;
    // Resolve and validate the exact visible control before crossing the click
    // mutation boundary. Callers use this hook to distinguish a definitely
    // not-applied lookup failure from a click whose transport result is unknown.
    if (first?.frame && isBoundWechatFrame(first.frame)) boundWechatFrameTarget(page, first.frame);
    await onBeforeMutation?.();
    if (first?.frame && isBoundWechatFrame(first.frame)) boundWechatFrameTarget(page, first.frame);
    await candidate.click({ timeout: 10_000 });
    return true;
  }

  async function resolvedClickableState(handle, expectedText, hitTest = false) {
    if (!handle || typeof handle.evaluate !== "function") {
      return { connected: false, visible: false, disabled: true, textMatched: false };
    }
    try {
      return await handle.evaluate((node, { expected, hitTest }) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        const observed = String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
        const state = {
          connected: node.isConnected === true,
          visible: style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0,
          disabled: node.disabled === true || node.getAttribute?.("aria-disabled") === "true" ||
            /(?:^|[\s_-])disabled(?:[\s_-]|$)/i.test(String(node.className || "")),
          textMatched: observed === expected
        };
        if (!hitTest) return state;
        // A control can look enabled and still be unreachable: an overlay, or pointer-events:none,
        // sends the real pointer somewhere else. The hit target at the control's own centre must be
        // the control itself or one of its descendants.
        const view = node.ownerDocument?.defaultView;
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        const hit = Number.isFinite(x) && Number.isFinite(y) && view && x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight
          ? (node.getRootNode?.() ?? node.ownerDocument).elementFromPoint?.(x, y) : null;
        return { ...state, hitTested: true, occluded: !(hit && (hit === node || node.contains(hit))) };
      }, { expected: expectedText, hitTest });
    } catch {
      return { connected: false, visible: false, disabled: true, textMatched: false };
    }
  }

  async function resolveUniqueClickable(locator, { expectedText, inspectOnly = false, hitTest = false } = {}) {
    if (!locator || typeof locator.elementHandles !== "function" || typeof expectedText !== "string" || !expectedText.trim()) {
      throw new TypeError("unique clickable locator and expectedText are required");
    }
    const handles = await locator.elementHandles();
    if (handles.length !== 1) {
      await Promise.all(handles.map(async (handle) => {
        if (typeof handle?.dispose === "function") await handle.dispose().catch(() => {});
      }));
      return { binding: null, candidateCount: handles.length, connected: false, visible: false, disabled: true, textMatched: false };
    }
    const handle = handles[0];
    const state = await resolvedClickableState(handle, expectedText, hitTest);
    if (!state.connected || !state.visible || state.disabled || !state.textMatched || state.occluded === true) {
      if (typeof handle.dispose === "function") await handle.dispose().catch(() => {});
      return { binding: null, candidateCount: 1, ...state };
    }
    if (inspectOnly) {
      if (typeof handle.dispose === 'function') await handle.dispose().catch(() => {});
      return { binding: null, candidateCount: 1, ...state, readOnly: true };
    }
    const token = randomUUID();
    const marked = await handle.evaluate((node, { marker, property }) => {
      if (node.isConnected !== true || Object.prototype.hasOwnProperty.call(node, property)) return false;
      Object.defineProperty(node, property, { value: marker, configurable: true, enumerable: false, writable: false });
      return node[property] === marker;
    }, { marker: token, property: SUBMIT_TOKEN_PROPERTY }).catch(() => false);
    if (!marked) {
      if (typeof handle.dispose === "function") await handle.dispose().catch(() => {});
      return { binding: null, candidateCount: 1, connected: false, visible: false, disabled: true, textMatched: false };
    }
    return { binding: { locator, handle, token, hitTest }, candidateCount: 1, ...state };
  }

  async function resolveUniqueTextClickable({ page, frame = null, text, selectorCandidates, inspectOnly = false } = {}) {
    if (!page || typeof text !== "string" || !text.trim() || !Array.isArray(selectorCandidates) || selectorCandidates.length === 0) {
      throw new TypeError("page, text and selectorCandidates are required");
    }
    const governedWechatFrame = frame && isBoundWechatFrame(frame) ? frame : null;
    if(governedWechatFrame && supportsDirectWechatCdp(page)) return resolveWechatControl({page,frame,text,selectorCandidates,inspectOnly});
    if(inspectOnly) throw bridgeError('WECHAT_SUBMIT_CONTROL_UNRESOLVABLE','只读发表控件检查需要固定default CDP context');
    const target = frame ? boundWechatFrameTarget(page, frame) : page;
    const selectors = selectorCandidates.filter((selector) => typeof selector === "string" && selector.trim());
    if (selectors.length === 0) throw new TypeError("selectorCandidates are required");
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const locator = target.locator(selectors.join(",")).filter({ hasText: new RegExp(`^\\s*${escaped}\\s*$`) });
    const resolved = await resolveUniqueClickable(locator, { expectedText: text });
    if (!governedWechatFrame) return resolved;
    try {
      boundWechatFrameTarget(page, governedWechatFrame);
    } catch (error) {
      if (resolved.binding) {
        const { handle, token } = resolved.binding;
        await handle.evaluate((node, { marker, property }) => {
          if (node[property] === marker) delete node[property];
        }, { marker: token, property: SUBMIT_TOKEN_PROPERTY }).catch(() => {});
        if (typeof handle.dispose === "function") await handle.dispose().catch(() => {});
      }
      throw error;
    }
    if (resolved.binding) {
      Object.defineProperties(resolved.binding, {
        page: { value: page, enumerable: true, configurable: false, writable: false },
        frame: { value: governedWechatFrame, enumerable: true, configurable: false, writable: false }
      });
    }
    return resolved;
  }

  async function clickWechatCoverPointer({ page, frame, marker, expectedText, onBeforeMutation, assertActive }) {
    const binding = wechatDefaultFrameBindings.get(frame);
    if (!binding || binding.page !== page) return false;
    const contexts = new Map();
    const created = event => { if (Number.isInteger(event?.context?.id)) contexts.set(event.context.id, event.context); };
    const destroyed = event => contexts.delete(event?.executionContextId);
    const cleared = () => contexts.clear();
    const cdp = await page.context().newCDPSession(page);
    let objectId = null;
    try {
      cdp.on('Runtime.executionContextCreated', created);
      cdp.on('Runtime.executionContextDestroyed', destroyed);
      cdp.on('Runtime.executionContextsCleared', cleared);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('DOM.enable');
      const tree = await cdp.send('Page.getFrameTree');
      const frames = [];
      const visit = node => {
        if (!node) return;
        const url = new URL(node.frame.url);
        if (node.frame.name === binding.expectedName && url.origin === binding.expectedOrigin && url.pathname === binding.expectedPath && !url.username && !url.password) frames.push(node.frame.id);
        for (const child of node.childFrames ?? []) visit(child);
      };
      visit(tree.frameTree);
      const candidates = frames.length === 1 ? [...contexts.values()].filter(context => context.auxData?.isDefault === true && context.auxData.frameId === frames[0] && context.origin === binding.expectedOrigin) : [];
      if (candidates.length !== 1) return false;
      const selector = `[data-baishang-cover-control="${marker}"]`;
      const resolved = await cdp.send('Runtime.evaluate', {
        expression: `document.querySelector(${JSON.stringify(selector)})`,
        contextId: candidates[0].id, returnByValue: false,
      });
      if (typeof resolved.result?.objectId !== 'string') return false;
      objectId = resolved.result.objectId;
      await cdp.send('DOM.scrollIntoViewIfNeeded', { objectId });
      const read = async () => {
        const response = await cdp.send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: `function({ marker, text }) {
            const rect = this.getBoundingClientRect(), style = getComputedStyle(this), target = this.closest('.vertical-img-wrap');
            if (!target) return { valid: false };
            const root = target.getRootNode?.() ?? document;
            const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
            const hit = root.elementFromPoint?.(x, y), view = this.ownerDocument.defaultView;
            const valid = this.isConnected === true && this.__baishangDefaultControl === marker
              && this.getAttribute('data-baishang-cover-control') === marker
              && String(this.innerText || this.textContent || '').replace(/\s+/g, ' ').trim() === text
              && this.disabled !== true && this.getAttribute('aria-disabled') !== 'true'
              && style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
              && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight
              && Boolean(hit && target.contains(hit));
            return { valid, x, y };
          }`,
          arguments: [{ value: { marker, text: expectedText } }], returnByValue: true,
        });
        return response.result?.value;
      };
      const initial = await read();
      if (initial?.valid !== true) return false;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: initial.x, y: initial.y });
      await onBeforeMutation?.();
      await assertActive?.();
      boundWechatFrameTarget(page, frame);
      const held = await read();
      if (held?.valid !== true) return false;
      await assertActive?.();
      boundWechatFrameTarget(page, frame);
      try {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: held.x, y: held.y, button: 'left', buttons: 1, clickCount: 1 });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: held.x, y: held.y, button: 'left', buttons: 0, clickCount: 1 });
      } catch (error) {
        throw bridgeUncertainError('WECHAT_CONTROL_CLICK_UNCERTAIN', '原页控件点击结果未确认');
      }
      return true;
    } finally {
      if (objectId) await cdp.send('Runtime.releaseObject', { objectId }).catch(() => {});
      cdp.off?.('Runtime.executionContextCreated', created);
      cdp.off?.('Runtime.executionContextDestroyed', destroyed);
      cdp.off?.('Runtime.executionContextsCleared', cleared);
      await cdp.detach?.().catch(() => {});
    }
  }

  async function clickResolvedControl(binding, { expectedText, onBeforeMutation = null, assertActive = null } = {}) {
    if (onBeforeMutation !== null && typeof onBeforeMutation !== "function") throw new TypeError("onBeforeMutation must be a function");
    if (assertActive !== null && typeof assertActive !== "function") throw new TypeError("assertActive must be a function");
    if (typeof expectedText !== "string" || !expectedText.trim()) throw new TypeError("expectedText is required");
    const raw=wechatControlBindings.get(binding);
    if(raw) {
      wechatControlBindings.delete(binding);
      const turn=action=>evaluateDefaultFrame({page:raw.page,frame:raw.frame,expression:WECHAT_CONTROL_EXPRESSION,
        args:{...raw.args,action},label:'wechat.control.'+action.toLowerCase(),
        ...(action === 'CLICK' ? { assertActive } : {})});
      let clickStarted=false;
      const handles=[];
      try {
        // Validate the bound node before hover scrolls it into view; hit-test after hover.
        if(expectedText!==raw.args.text || (await turn(raw.args.pointer?'CHECK_BINDING':'CHECK'))?.valid!==true) return false;
        if(raw.args.pointer) {
          return await clickWechatCoverPointer({ page: raw.page, frame: raw.frame,
            marker: raw.args.marker, expectedText, onBeforeMutation, assertActive });
        }
        await onBeforeMutation?.();
        clickStarted=true;
        return (await turn('CLICK'))?.clicked===true;
      } catch(error) {
        if(clickStarted) throw bridgeUncertainError('WECHAT_CONTROL_CLICK_UNCERTAIN','原页控件点击结果未确认');
        throw error;
      } finally {
        await turn('CLEANUP').catch(()=>{});
        await Promise.all(handles.map(handle=>handle.dispose().catch(()=>{})));
      }
    }
    if (!binding?.locator || !binding?.handle || typeof binding.token !== "string") return false;
    const { locator, handle, token } = binding;
    const governedWechatFrame = binding.frame && isBoundWechatFrame(binding.frame) ? binding.frame : null;
    const observedHandles = [];
    const validateExactBinding = async () => {
      const freshHandles = await locator.elementHandles();
      observedHandles.push(...freshHandles);
      if (freshHandles.length !== 1) return false;
      const [freshHandle] = freshHandles;
      const sameNode = await freshHandle.evaluate((node, priorNode) => node === priorNode, handle).catch(() => false);
      if (!sameNode) return false;
      const state = await resolvedClickableState(freshHandle, expectedText, binding.hitTest === true);
      return state.connected && state.visible && !state.disabled && state.textMatched && state.occluded !== true;
    };
    try {
      if (governedWechatFrame) boundWechatFrameTarget(binding.page, governedWechatFrame);
      if (!await validateExactBinding()) return false;
      if (governedWechatFrame) boundWechatFrameTarget(binding.page, governedWechatFrame);
      await onBeforeMutation?.();
      if (governedWechatFrame) boundWechatFrameTarget(binding.page, governedWechatFrame);
      if (!await validateExactBinding()) return false;
      if (governedWechatFrame) boundWechatFrameTarget(binding.page, governedWechatFrame);
      // The cover hook and final binding reads can yield. Recheck Host authority
      // immediately before dispatch; an already dispatched click is not revoked.
      if (assertActive) {
        await assertActive();
        if (governedWechatFrame) boundWechatFrameTarget(binding.page, governedWechatFrame);
      }
      // Re-resolve, validate, and click in one page-side JavaScript turn.  The
      // non-enumerable expando is not inherited by a clone/replacement, and no
      // await exists between final cardinality validation and HTMLElement.click.
      return await locator.evaluateAll((nodes, { marker, property, text, hitTest }) => {
        const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
        const eligible = nodes.filter((node) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          const visible = node.isConnected === true && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          const disabled = node.disabled === true || node.getAttribute?.("aria-disabled") === "true" ||
            /(?:^|[\s_-])disabled(?:[\s_-]|$)/i.test(String(node.className || ""));
          if (!visible || disabled || normalize(node.innerText || node.textContent || "") !== text) return false;
          if (!hitTest) return true;
          const view = node.ownerDocument?.defaultView;
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          const hit = Number.isFinite(x) && Number.isFinite(y) && view && x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight
            ? (node.getRootNode?.() ?? node.ownerDocument).elementFromPoint?.(x, y) : null;
          return Boolean(hit && (hit === node || node.contains(hit)));
        });
        if (eligible.length !== 1 || eligible[0][property] !== marker) return false;
        eligible[0].click();
        return true;
      }, { marker: token, property: SUBMIT_TOKEN_PROPERTY, text: expectedText, hitTest: binding.hitTest === true });
    } finally {
      await handle.evaluate((node, { marker, property }) => {
        if (node[property] === marker) delete node[property];
      }, { marker: token, property: SUBMIT_TOKEN_PROPERTY }).catch(() => {});
      await Promise.all([...new Set(observedHandles)].map(async (freshHandle) => {
        if (freshHandle !== handle && typeof freshHandle?.dispose === "function") await freshHandle.dispose().catch(() => {});
      }));
      if (typeof handle.dispose === "function") await handle.dispose().catch(() => {});
    }
  }

  async function typeText(first, second, third, fourth = {}) {
    let page;
    let locator;
    let text;
    let delayMs = 18;
    let onBeforeMutation = null;
    let markedEditorLocator = null;
    let markedEditorToken = null;
    let markedEditorSemanticRole = null;
    let markedWechatEditorHandle = null;
    let markedWechatCandidateLocator = null;
    let governedWechatFrame = null;
    let governedWechatCdpTextRequest = null;
    if (first && typeof first === "object" && first.page) {
      page = first.page;
      text = first.text;
      delayMs = Number.isInteger(first.delayMs) ? first.delayMs : delayMs;
      onBeforeMutation = first.onBeforeMutation ?? null;
      governedWechatFrame = first.frame && isBoundWechatFrame(first.frame) ? first.frame : null;
      const target = first.frame ? boundWechatFrameTarget(page, first.frame) : page;
      const semanticRole = first.semanticRole ?? null;
      if (![null, "WECHAT_SHORT_TITLE", "WECHAT_DESCRIPTION"].includes(semanticRole)) {
        throw new TypeError("unsupported editor semantic role");
      }
      if (semanticRole === null) {
        locator = await firstExistingLocator(target, first.selectorCandidates, { index: first.index ?? 0 });
        if (!locator) throw bridgeError("TEXT_INPUT_MISSING", `${first.kind ?? "text"}输入框未出现`);
      } else if (governedWechatFrame && supportsDirectWechatCdp(page)) {
        governedWechatCdpTextRequest = {
          page,
          frame: governedWechatFrame,
          selectorCandidates: first.selectorCandidates,
          semanticRole
        };
      } else {
        const binding = await bindUniqueWechatTextHandle(target, first.selectorCandidates, semanticRole);
        locator = binding.handle;
        markedWechatEditorHandle = binding.handle;
        markedWechatCandidateLocator = binding.candidates;
        markedEditorToken = binding.token;
        markedEditorSemanticRole = binding.semanticRole;
      }
    } else {
      page = first;
      text = third;
      delayMs = Number.isInteger(fourth?.delayMs) ? fourth.delayMs : delayMs;
      onBeforeMutation = fourth?.onBeforeMutation ?? null;
      const requireUniqueVisible = fourth?.requireUniqueVisible === true;
      const semanticRole = fourth?.semanticRole ?? null;
      if (![null, "DOUYIN_CAPTION"].includes(semanticRole)) throw new TypeError("unsupported editor semantic role");
      if (typeof second === "string" && requireUniqueVisible) {
        const candidates = page.locator(second);
        if (semanticRole === "DOUYIN_CAPTION") {
          const token = `bs-editor-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
          const allowUniqueVisibleComposeFallback = (() => {
            try {
              const current = new URL(page.url());
              return current.origin === "https://creator.douyin.com" &&
                /^\/creator-micro\/content\/(?:upload|post\/video)(?:\/|$)/.test(current.pathname);
            } catch {
              return false;
            }
          })();
          const resolution = await candidates.evaluateAll((nodes, { marker, allowUniqueVisibleComposeFallback }) => {
            const visible = (node) => {
              if (!node || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
              const style = getComputedStyle(node);
              const rect = node.getBoundingClientRect();
              return node.isConnected === true && style.display !== "none" && style.visibility !== "hidden" &&
                rect.width > 0 && rect.height > 0;
            };
            const semanticCaption = (node) => {
              const english = /(?:^|[-_\s])(?:video[-_\s]?)?(?:caption|description|desc)(?:$|[-_\s])/i;
              const chinese = /作品描述|视频描述|作品简介|视频简介|添加作品描述|添加视频描述/;
              let current = node;
              for (let depth = 0; current && depth < 5; depth += 1) {
                const tokens = [
                  current.getAttribute?.("placeholder"), current.getAttribute?.("data-placeholder"),
                  current.getAttribute?.("aria-label"), current.getAttribute?.("data-e2e"),
                  current.getAttribute?.("data-testid"), current.id, current.className
                ].map((value) => String(value ?? "")).join(" ");
                if (english.test(tokens) || chinese.test(tokens)) return true;
                if (depth > 0) {
                  const ownText = String(node.innerText ?? node.textContent ?? "");
                  const contextText = String(current.innerText ?? current.textContent ?? "")
                    .replace(ownText, "").replace(/\s+/g, " ").trim().slice(0, 300);
                  if (chinese.test(contextText)) return true;
                }
                current = current.parentElement ?? current.getRootNode?.()?.host ?? null;
              }
              return false;
            };
            if (nodes.length > 64) return { candidateCount: nodes.length, eligibleCount: 65, code: "AMBIGUOUS" };
            const visibleNodes = nodes.filter(visible);
            const semanticNodes = visibleNodes.filter(semanticCaption);
            // Douyin currently renders the unique visible description editor
            // with its field label in a sibling outside the bounded semantic
            // ancestor chain. On the fixed creator compose routes, a single
            // selector candidate that is also the single geometrically visible
            // contenteditable remains a deterministic binding, not a guess.
            const eligible = semanticNodes.length === 1
              ? semanticNodes
              : (semanticNodes.length === 0 && allowUniqueVisibleComposeFallback &&
                 nodes.length === 1 && visibleNodes.length === 1 ? visibleNodes : semanticNodes);
            if (eligible.length !== 1) {
              return { candidateCount: nodes.length, eligibleCount: eligible.length, code: eligible.length === 0 ? "MISSING" : "AMBIGUOUS" };
            }
            eligible[0].setAttribute("data-baishang-editor-binding", marker);
            return { candidateCount: nodes.length, eligibleCount: 1, code: "BOUND" };
          }, { marker: token, allowUniqueVisibleComposeFallback })
            .catch(() => ({ candidateCount: -1, eligibleCount: -1, code: "MISSING" }));
          if (resolution.code !== "BOUND") {
            throw bridgeError(
              resolution.code === "AMBIGUOUS" ? "TEXT_INPUT_AMBIGUOUS" : "TEXT_INPUT_MISSING",
              resolution.code === "AMBIGUOUS" ? "平台作品描述编辑器不唯一，禁止猜测目标" : "平台作品描述编辑器未出现"
            );
          }
          markedEditorToken = token;
          markedEditorLocator = page.locator(`[data-baishang-editor-binding="${token}"]`);
          markedEditorSemanticRole = semanticRole;
          locator = markedEditorLocator;
        } else {
          const count = await candidates.count();
          if (count > 64) throw bridgeError("TEXT_INPUT_AMBIGUOUS", "平台可编辑输入框候选过多，禁止猜测目标");
          const visibleIndexes = [];
          for (let index = 0; index < count; index += 1) {
            if (await candidates.nth(index).isVisible().catch(() => false)) visibleIndexes.push(index);
          }
          if (visibleIndexes.length !== 1) {
            throw bridgeError(
              visibleIndexes.length === 0 ? "TEXT_INPUT_MISSING" : "TEXT_INPUT_AMBIGUOUS",
              visibleIndexes.length === 0 ? "平台没有唯一可见文案输入框" : "平台存在多个可见文案输入框，禁止猜测目标"
            );
          }
          locator = candidates.nth(visibleIndexes[0]);
        }
      } else {
        locator = typeof second === "string" ? page.locator(second).first() : second;
      }
    }
    if (onBeforeMutation !== null && typeof onBeforeMutation !== "function") {
      throw new TypeError("onBeforeMutation must be a function");
    }
    if (typeof text !== "string" || !text.trim() || (!locator && !governedWechatCdpTextRequest)) {
      throw bridgeError("TEXT_INPUT_INVALID", "平台文案或输入框无效");
    }
    if (governedWechatCdpTextRequest) {
      return typeWechatTextInDefaultCdpContext({
        ...governedWechatCdpTextRequest,
        text,
        delayMs,
        onBeforeMutation
      });
    }
    const assertMarkedEditorBinding = async () => {
      if ((!markedEditorLocator && !markedWechatEditorHandle) || !markedEditorToken) return;
      if (markedWechatEditorHandle) {
        const state = await markedWechatEditorHandle.evaluate((node, { token, property, semanticRole }) => {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          const root = node.getRootNode?.();
          const active = root?.activeElement ?? null;
          const focusBound = active === node || (active && typeof node.contains === "function" && node.contains(active));
          const visible = node.isConnected === true && node.hidden !== true &&
            node.getAttribute?.("aria-hidden") !== "true" && style.display !== "none" &&
            style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          const enabled = node.disabled !== true && node.readOnly !== true &&
            node.hasAttribute?.("disabled") !== true && node.hasAttribute?.("readonly") !== true &&
            node.getAttribute?.("aria-disabled") !== "true";
          const editable = semanticRole === "WECHAT_SHORT_TITLE"
            ? ["INPUT", "TEXTAREA"].includes(String(node.tagName || "").toUpperCase())
            : (node.isContentEditable === true || node.getAttribute?.("contenteditable") === "true");
          return {
            bound: visible && enabled && editable && focusBound && node[property] === token,
            reason: !visible ? "DETACHED_OR_HIDDEN"
              : (!enabled || !editable ? "NOT_EDITABLE" : (!focusBound ? "FOCUS_DRIFT" : "TOKEN_DRIFT"))
          };
        }, {
          token: markedEditorToken,
          property: TEXT_TOKEN_PROPERTY,
          semanticRole: markedEditorSemanticRole
        }).catch(() => ({ bound: false, reason: "READ_FAILED" }));
        if (state.bound !== true) {
          throw wechatTextBindingError(
            "TEXT_INPUT_BINDING_DRIFT",
            `平台文本编辑器绑定失效: ${state.reason}`,
            { reason: state.reason }
          );
        }
        return;
      }
      const state = await markedEditorLocator.evaluateAll((nodes, { token, semanticRole }) => {
        if (nodes.length !== 1) return { bound: false, reason: nodes.length === 0 ? "DETACHED" : "AMBIGUOUS" };
        const node = nodes[0];
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        const root = node.getRootNode?.();
        const active = root?.activeElement ?? null;
        const focusBound = active === node || (active && typeof node.contains === "function" && node.contains(active));
        const visible = node.isConnected === true && node.hidden !== true &&
          node.getAttribute?.("aria-hidden") !== "true" &&
          style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        const enabled = node.disabled !== true && node.readOnly !== true &&
          node.hasAttribute?.("disabled") !== true && node.hasAttribute?.("readonly") !== true &&
          node.getAttribute?.("aria-disabled") !== "true";
        const editable = semanticRole === "WECHAT_SHORT_TITLE"
          ? ["INPUT", "TEXTAREA"].includes(String(node.tagName || "").toUpperCase())
          : (node.isContentEditable === true || node.getAttribute?.("contenteditable") === "true");
        return {
          bound: visible && enabled && editable && focusBound && node.getAttribute?.("data-baishang-editor-binding") === token,
          reason: !visible ? "DETACHED_OR_HIDDEN"
            : (!enabled || !editable ? "NOT_EDITABLE" : (!focusBound ? "FOCUS_DRIFT" : "MARKER_DRIFT"))
        };
      }, { token: markedEditorToken, semanticRole: markedEditorSemanticRole })
        .catch(() => ({ bound: false, reason: "READ_FAILED" }));
      if (state.bound !== true) {
        throw bridgeError("TEXT_INPUT_BINDING_DRIFT", `平台文本编辑器绑定失效: ${state.reason}`);
      }
    };
    try {
      if (markedWechatEditorHandle && markedWechatCandidateLocator) {
        await assertUniqueWechatTextCandidateSet(
          markedWechatCandidateLocator,
          markedEditorSemanticRole,
          markedEditorToken
        );
      }
      if (governedWechatFrame) boundWechatFrameTarget(page, governedWechatFrame);
      try {
        await locator.click({ timeout: 10_000 });
      } catch (error) {
        if (markedWechatEditorHandle) {
          throw wechatTextBindingError(
            "TEXT_INPUT_BINDING_DRIFT",
            "视频号文本输入框在首次变更前无法聚焦",
            { reason: "CLICK_BEFORE_MUTATION_FAILED" }
          );
        }
        throw error;
      }
      if (markedEditorLocator || markedWechatEditorHandle) {
        // Every keyboard operation is dispatched through the exact marked
        // locator and followed by a focus/connectivity check. A replaced SPA
        // node or focus-stealing widget therefore cannot receive approved copy.
        await assertMarkedEditorBinding();
        if (markedWechatEditorHandle && markedWechatCandidateLocator) {
          await assertUniqueWechatTextCandidateSet(
            markedWechatCandidateLocator,
            markedEditorSemanticRole,
            markedEditorToken
          );
        }
        if (governedWechatFrame) boundWechatFrameTarget(page, governedWechatFrame);
        onBeforeMutation?.();
        if (governedWechatFrame) boundWechatFrameTarget(page, governedWechatFrame);
        const markedTarget = markedWechatEditorHandle ?? markedEditorLocator;
        await markedTarget.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
        await assertMarkedEditorBinding();
        if (governedWechatFrame) boundWechatFrameTarget(page, governedWechatFrame);
        await markedTarget.press("Backspace");
        await assertMarkedEditorBinding();
        if (governedWechatFrame) boundWechatFrameTarget(page, governedWechatFrame);
        await markedTarget.type(text, { delay: delayMs });
        await assertMarkedEditorBinding();
      } else {
        onBeforeMutation?.();
        await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
        await page.keyboard.press("Backspace");
        await page.keyboard.type(text, { delay: delayMs });
      }
      return { typed: true };
    } finally {
      if (markedEditorLocator && markedEditorToken) {
        await markedEditorLocator.evaluateAll((nodes, token) => {
          for (const node of nodes) {
            if (node.getAttribute?.("data-baishang-editor-binding") === token) {
              node.removeAttribute("data-baishang-editor-binding");
            }
          }
        }, markedEditorToken).catch(() => {});
      }
      if (markedWechatEditorHandle && markedEditorToken) {
        await markedWechatEditorHandle.evaluate((node, { token, property }) => {
          if (node[property] === token) delete node[property];
        }, { token: markedEditorToken, property: TEXT_TOKEN_PROPERTY }).catch(() => {});
        if (typeof markedWechatEditorHandle.dispose === "function") {
          await markedWechatEditorHandle.dispose().catch(() => {});
        }
      }
    }
  }

  async function setFileInput(page, locator, rawPath, {
    onBeforeMutation = null,
    onAfterMutation = null,
    requireUnique = false,
    requireEmpty = false,
    captureBinding = false,
    assertTargetLive = null
  } = {}) {
    if (onBeforeMutation !== null && typeof onBeforeMutation !== "function") {
      throw new TypeError("onBeforeMutation must be a function");
    }
    if (onAfterMutation !== null && typeof onAfterMutation !== "function") {
      throw new TypeError("onAfterMutation must be a function");
    }
    if (typeof requireUnique !== "boolean" || typeof requireEmpty !== "boolean" || typeof captureBinding !== "boolean") {
      throw new TypeError("file input binding options must be boolean");
    }
    if (assertTargetLive !== null && typeof assertTargetLive !== "function") {
      throw new TypeError("assertTargetLive must be a function");
    }
    const path = await secureUploadPath(rawPath);
    assertTargetLive?.();
    const marker = `bs-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let binding;
    try {
      binding = await locator.evaluateAll((nodes, options) => {
        if (options.requireUnique && nodes.length !== 1) {
          return { code: nodes.length === 0 ? "NOT_FOUND" : "AMBIGUOUS" };
        }
        const node = nodes.at(-1);
        if (!node) return { code: "NOT_FOUND" };
        const connected = node.isConnected === true;
        const tagName = String(node.tagName ?? "").toUpperCase();
        const type = String(node.type ?? node.getAttribute?.("type") ?? "").toLowerCase();
        const fileCount = Number.isInteger(node.files?.length) ? node.files.length : null;
        if (!connected || tagName !== "INPUT" || type !== "file" || node.disabled === true) {
          return { code: "INVALID" };
        }
        if (options.requireEmpty && fileCount !== 0) return { code: "NOT_EMPTY" };
        if (Object.prototype.hasOwnProperty.call(node, options.property)) return { code: "MARKER_CONFLICT" };
        try {
          node.setAttribute("data-baishang-cdp-upload", options.marker);
          Object.defineProperty(node, options.property, {
            value: options.marker,
            configurable: true,
            enumerable: false,
            writable: false
          });
          return node.getAttribute?.("data-baishang-cdp-upload") === options.marker &&
            node[options.property] === options.marker
            ? { code: "BOUND" }
            : { code: "MARKER_WRITE_FAILED" };
        } catch (error) {
          if (node.getAttribute?.("data-baishang-cdp-upload") === options.marker) {
            node.removeAttribute("data-baishang-cdp-upload");
          }
          if (node[options.property] === options.marker) delete node[options.property];
          throw error;
        }
      }, { marker, requireUnique, requireEmpty, property: FILE_INPUT_TOKEN_PROPERTY });
    } catch {
      throw bridgeError("CDP_FILE_INPUT_DETACHED", "目标文件输入框在命令发送前已脱离页面");
    }
    if (binding?.code === "NOT_FOUND") {
      throw bridgeError("CDP_FILE_INPUT_NOT_FOUND", "目标文件输入框在命令发送前已消失");
    }
    if (binding?.code === "AMBIGUOUS") {
      throw bridgeError("CDP_FILE_INPUT_AMBIGUOUS", "平台出现多个候选文件输入框，禁止猜测目标");
    }
    if (binding?.code === "INVALID") {
      throw bridgeError("CDP_FILE_INPUT_INVALID", "目标节点不是已连接且可用的文件输入框");
    }
    if (binding?.code === "NOT_EMPTY") {
      throw bridgeError("CDP_FILE_INPUT_NOT_EMPTY", "目标文件输入框在命令发送前不是明确空状态");
    }
    if (binding?.code !== "BOUND") throw bridgeError("CDP_FILE_INPUT_INVALID", "目标文件输入框绑定结果无效");
    // Keep every pre-command assertion and post-command FileList read in the
    // locator's original page/frame context. A Page locator cannot see through
    // an iframe, so rebuilding this locator from `page` would lose the exact
    // node selected inside 视频号 iframe[name=content].
    const markedLocator = locator;
    let cdp;
    let fileBinding = null;
    let inputHandles = [], exactInputHandle = null;
    try {
      try {
        cdp = await page.context().newCDPSession(page);
        await cdp.send("DOM.enable");
      } catch {
        throw bridgeError("CDP_FILE_INPUT_PREPARE_FAILED", "文件输入CDP上下文在命令发送前不可用");
      }
      const resolveMarkedBackendNode = async () => {
        let nodes;
        try {
          ({ nodes } = await cdp.send("DOM.getFlattenedDocument", { depth: -1, pierce: true }));
        } catch {
          throw bridgeError("CDP_FILE_INPUT_RESOLUTION_FAILED", "文件输入节点在命令发送前无法解析");
        }
        const matchingNodes = nodes.filter((entry) => {
          const attributes = entry.attributes ?? [];
          for (let index = 0; index < attributes.length; index += 2) {
            if (attributes[index] === "data-baishang-cdp-upload" && attributes[index + 1] === marker) return true;
          }
          return false;
        });
        if (matchingNodes.length === 0 || !matchingNodes[0]?.backendNodeId) {
          throw bridgeError("CDP_FILE_INPUT_NOT_FOUND", "CDP未找到目标文件输入框");
        }
        if (matchingNodes.length !== 1) {
          throw bridgeError("CDP_FILE_INPUT_AMBIGUOUS", "CDP目标文件输入框不唯一");
        }
        return matchingNodes[0];
      };
      const readMarkedInputState = () => markedLocator.evaluateAll((candidateNodes, options) => {
        if (options.requireUnique && candidateNodes.length !== 1) {
          return { code: candidateNodes.length === 0 ? "NOT_FOUND" : "AMBIGUOUS" };
        }
        const markedNodes = candidateNodes.filter((node) =>
          node.getAttribute?.("data-baishang-cdp-upload") === options.marker &&
          node[options.property] === options.marker
        );
        if (markedNodes.length !== 1) return { code: markedNodes.length === 0 ? "NOT_FOUND" : "AMBIGUOUS" };
        const marked = markedNodes[0];
        if (marked.isConnected !== true || String(marked.tagName ?? "").toUpperCase() !== "INPUT" ||
            String(marked.type ?? marked.getAttribute?.("type") ?? "").toLowerCase() !== "file" || marked.disabled === true) {
          return { code: "INVALID" };
        }
        const fileCount = Number.isInteger(marked.files?.length) ? marked.files.length : null;
        if (options.emptyRequired && fileCount !== 0) return { code: "NOT_EMPTY" };
        return { code: "READY" };
      }, {
        marker,
        emptyRequired: requireEmpty,
        requireUnique,
        property: FILE_INPUT_TOKEN_PROPERTY
      }).catch(() => ({ code: "NOT_FOUND" }));
      const assertMarkedInputReady = (state) => {
        if (state.code === "NOT_FOUND") throw bridgeError("CDP_FILE_INPUT_NOT_FOUND", "目标文件输入框在命令发送前已消失");
        if (state.code === "AMBIGUOUS") throw bridgeError("CDP_FILE_INPUT_AMBIGUOUS", "目标文件输入框在命令发送前不唯一");
        if (state.code === "NOT_EMPTY") throw bridgeError("CDP_FILE_INPUT_NOT_EMPTY", "目标文件输入框在命令发送前不再为空");
        if (state.code !== "READY") throw bridgeError("CDP_FILE_INPUT_INVALID", "目标文件输入框在命令发送前失效");
      };

      const initiallyResolvedNode = await resolveMarkedBackendNode();
      assertMarkedInputReady(await readMarkedInputState());
      if (captureBinding) {
        inputHandles = await markedLocator.elementHandles();
        const exact = [];
        for (const handle of inputHandles) {
          if (await handle.evaluate((node, options) => node.isConnected === true &&
              node.getAttribute?.("data-baishang-cdp-upload") === options.marker &&
              node[options.property] === options.marker,
            { marker, property: FILE_INPUT_TOKEN_PROPERTY })) exact.push(handle);
        }
        if (exact.length !== 1) throw bridgeError("CDP_FILE_INPUT_BINDING_DRIFT", "目标文件输入框的原节点引用已漂移");
        exactInputHandle = exact[0];
      }
      await onBeforeMutation?.();
      assertTargetLive?.();
      const finallyResolvedNode = await resolveMarkedBackendNode();
      if (finallyResolvedNode.backendNodeId !== initiallyResolvedNode.backendNodeId) {
        throw bridgeError("CDP_FILE_INPUT_BINDING_DRIFT", "目标文件输入框在命令发送前已替换");
      }
      assertTargetLive?.();
      // Keep the exact marked-node/cardinality/empty-state check as the last
      // awaited page operation before dispatching DOM.setFileInputFiles.
      assertMarkedInputReady(await readMarkedInputState());
      assertTargetLive?.();
      try {
        await cdp.send("DOM.setFileInputFiles", { files: [path], backendNodeId: finallyResolvedNode.backendNodeId });
      } catch {
        throw bridgeUncertainError("CDP_FILE_INPUT_SET_UNCONFIRMED", "文件输入命令已发送但平台确认结果不确定");
      }
      try {
        await onAfterMutation?.();
      } catch {
        throw bridgeUncertainError("CDP_FILE_INPUT_POST_GUARD_UNCONFIRMED", "文件输入命令已发送但后置校验未通过");
      }
      if (captureBinding) {
        const readBinding = async (candidates, options) => {
          const candidateNodes = Array.isArray(candidates) ? candidates : [candidates];
          const markedNodes = candidateNodes.filter((node) =>
            node.getAttribute?.("data-baishang-cdp-upload") === options.marker &&
            node[options.property] === options.marker
          );
          if ((options.requireUnique && candidateNodes.length !== 1) || markedNodes.length !== 1) {
            return {
              schema_version: "cdp-file-input-binding.v1",
              proof_scope: "EXACT_MARKED_NODE_POST_DOM_SET",
              candidate_input_count: candidateNodes.length,
              selected_input_count: 0,
              selected_file_count: 0,
              observed_name: null,
              observed_size: null,
              observed_sha256: null,
              captured: false,
              read_error_code: candidateNodes.length > 1 || markedNodes.length > 1
                ? "CDP_FILE_BINDING_AMBIGUOUS"
                : "CDP_FILE_BINDING_DETACHED"
            };
          }
          const marked = markedNodes[0];
          const files = Array.from(marked.files || []);
          const selectedInputCount = files.length > 0 ? 1 : 0;
          const file = files.length === 1 ? files[0] : null;
          let sha256 = null;
          if (file) {
            const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
            sha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
          }
          return {
            schema_version: "cdp-file-input-binding.v1",
            proof_scope: "EXACT_MARKED_NODE_POST_DOM_SET",
            candidate_input_count: candidateNodes.length,
            selected_input_count: selectedInputCount,
            selected_file_count: files.length,
            observed_name: file ? String(file.name || "") : null,
            observed_size: file && Number.isFinite(Number(file.size)) ? Number(file.size) : null,
            observed_sha256: sha256,
            // `captured` means the exact marked node was read successfully,
            // not that its FileList passed the caller's binding policy.  An
            // observed empty or multi-file list is authoritative negative
            // evidence and must not be replaced by a later broad scan.
            captured: true,
            read_error_code: null
          };
        };
        const options = { marker, requireUnique, property: FILE_INPUT_TOKEN_PROPERTY };
        const unread = () => ({
          schema_version: "cdp-file-input-binding.v1",
          proof_scope: "EXACT_MARKED_NODE_POST_DOM_SET",
          candidate_input_count: 0,
          selected_input_count: 0,
          selected_file_count: 0,
          observed_name: null,
          observed_size: null,
          observed_sha256: null,
          captured: false,
          read_error_code: "CDP_FILE_BINDING_READ_FAILED"
        });
        fileBinding = await markedLocator.evaluateAll(readBinding, options).catch(unread);
        // A SPA may remove the selected input synchronously. Only the exact
        // pre-command node can supply its retained FileList; an observed empty,
        // multiple or ambiguous list never acquires a replacement proof.
        if (exactInputHandle && fileBinding.captured === false &&
            ["CDP_FILE_BINDING_DETACHED", "CDP_FILE_BINDING_READ_FAILED"].includes(fileBinding.read_error_code)) {
          const replacementsEmpty = await markedLocator.evaluateAll(nodes => nodes.length <= 1 &&
            nodes.every(node => node.files?.length === 0)).catch(() => false);
          if (replacementsEmpty) fileBinding = await exactInputHandle.evaluate(readBinding, options).catch(unread);
        }
      }
    } finally {
      await Promise.all(inputHandles.map(async (handle) => {
        try {
          await handle.evaluate((node, options) => {
            if (node.getAttribute?.("data-baishang-cdp-upload") === options.marker) node.removeAttribute("data-baishang-cdp-upload");
            if (node[options.property] === options.marker) delete node[options.property];
          }, { marker, property: FILE_INPUT_TOKEN_PROPERTY });
        } catch { /* Cleanup cannot turn an unconfirmed selection into success. */ }
        finally { await handle.dispose().catch(() => {}); }
      }));
      await markedLocator.evaluateAll((nodes, options) => {
        for (const node of nodes) {
          if (node.getAttribute?.("data-baishang-cdp-upload") === options.marker) {
            node.removeAttribute("data-baishang-cdp-upload");
          }
          if (node[options.property] === options.marker) delete node[options.property];
        }
      }, { marker, property: FILE_INPUT_TOKEN_PROPERTY }).catch(() => {});
      await cdp?.detach().catch(() => {});
    }
    return captureBinding ? { accepted: true, fileBinding } : { accepted: true, path };
  }

  async function uploadFile(page, selector, rawPath, {
    onBeforeMutation = null,
    onAfterMutation = null,
    requireUnique = false,
    requireEmpty = false,
    captureBinding = false,
    timeoutMs = 30_000,
    intervalMs = 250
  } = {}) {
    if (typeof selector !== "string" || !selector.trim()) throw new TypeError("file input selector is required");
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000 ||
        !Number.isInteger(intervalMs) || intervalMs < 10 || intervalMs > 5_000) {
      throw new TypeError("invalid file input wait");
    }
    if (typeof requireUnique !== "boolean" || typeof requireEmpty !== "boolean" || typeof captureBinding !== "boolean") {
      throw new TypeError("file input binding options must be boolean");
    }
    const deadline = performance.now() + timeoutMs;
    let candidates;
    let count = 0;
    do {
      candidates = page.locator(selector);
      count = await candidates.count();
      if (count > 0) break;
      if (performance.now() >= deadline) break;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, Math.min(intervalMs, Math.max(0, deadline - performance.now()))));
    } while (true);
    if (count === 0) throw bridgeError("CDP_FILE_INPUT_NOT_FOUND", "平台文件输入框在受限等待窗口内未出现");
    const result = await setFileInput(page, candidates, rawPath, {
      onBeforeMutation, onAfterMutation, requireUnique, requireEmpty, captureBinding
    });
    return captureBinding ? result : true;
  }

  async function setFrameFileInputFiles({
    page,
    frame,
    selectorCandidates,
    files,
    kind,
    expectedFile = null,
    index = 0,
    onBeforeMutation = null,
    onAfterMutation = null,
    requireUnique = false,
    requireEmpty = false,
    captureBinding = false
  }) {
    if (!Array.isArray(files) || files.length !== 1) throw bridgeError("UPLOAD_FILE_COUNT_INVALID", "每个适配器动作只允许绑定一个密封文件");
    if (onBeforeMutation !== null && typeof onBeforeMutation !== "function") {
      throw new TypeError("onBeforeMutation must be a function");
    }
    if (onAfterMutation !== null && typeof onAfterMutation !== "function") {
      throw new TypeError("onAfterMutation must be a function");
    }
    const governedWechatFrame = isBoundWechatFrame(frame) ? frame : null;
    if (governedWechatFrame) {
      // Do not fall back to Playwright Frame.locator() for the governed WeChat
      // micro-app. The browser's real frame tree/default execution context can
      // expose the input even when Playwright's attached Frame reports zero
      // candidates (the production incident fixed in 0.8.3).
      return setWechatFileInDefaultCdpContext({
        page,
        frame: governedWechatFrame,
        files,
        kind,
        expectedFile,
        onBeforeMutation,
        onAfterMutation,
        requireUnique,
        requireEmpty,
        captureBinding
      });
    }
    const assertTargetLive = governedWechatFrame
      ? () => boundWechatFrameTarget(page, governedWechatFrame)
      : null;
    const locator = await firstExistingLocator(boundWechatFrameTarget(page, frame), selectorCandidates, {
      index,
      preserveCollection: requireUnique
    });
    if (!locator) throw bridgeError("CDP_FILE_INPUT_NOT_FOUND", "iframe内未找到目标文件输入框");
    assertTargetLive?.();
    const guardedOnBeforeMutation = assertTargetLive
      ? async () => {
          assertTargetLive();
          await onBeforeMutation?.();
          assertTargetLive();
        }
      : onBeforeMutation;
    const guardedOnAfterMutation = assertTargetLive
      ? async () => {
          assertTargetLive();
          await onAfterMutation?.();
          assertTargetLive();
        }
      : onAfterMutation;
    return setFileInput(page, locator, files[0], {
      onBeforeMutation: guardedOnBeforeMutation,
      onAfterMutation: guardedOnAfterMutation,
      requireUnique,
      requireEmpty,
      captureBinding,
      assertTargetLive
    });
  }

  async function waitForCondition(_target, predicate, { timeoutMs = 30_000, intervalMs = 500 } = {}) {
    if (typeof predicate !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 0 || !Number.isInteger(intervalMs) || intervalMs < 50) throw new TypeError("invalid wait condition");
    const deadline = Date.now() + timeoutMs;
    do {
      if (await predicate()) return true;
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    } while (true);
    return false;
  }

  async function getDefaultFrameContext({ page, frameName, frameUrlIncludes, timeoutMs = 45_000 }) {
    if (!page || typeof page.frames !== "function" || typeof page.mainFrame !== "function") {
      throw new TypeError("page with frame access is required");
    }
    if (typeof frameName !== "string" || !frameName.trim()) {
      throw new TypeError("exact frameName is required");
    }
    if (typeof frameUrlIncludes !== "string" || !frameUrlIncludes.startsWith("/")) {
      throw new TypeError("exact frame pathname is required");
    }
    let expectedPath;
    try {
      const expected = new URL(frameUrlIncludes, "https://channels.weixin.qq.com");
      if (expected.origin !== "https://channels.weixin.qq.com" || expected.pathname !== frameUrlIncludes ||
          expected.search || expected.hash) {
        throw new Error("not an exact same-origin pathname");
      }
      expectedPath = expected.pathname;
    } catch {
      throw new TypeError("exact same-origin frame pathname is required");
    }
    const deadline = Date.now() + timeoutMs;
    do {
      if (pageOrigin(page) !== "https://channels.weixin.qq.com") {
        throw bridgeError("WECHAT_PAGE_ORIGIN_DRIFT", "视频号页面origin漂移");
      }
      let matchingFrames;
      try {
        matchingFrames = matchingWechatChildFrames(page, {
          expectedName: frameName,
          expectedOrigin: "https://channels.weixin.qq.com",
          expectedPath
        });
      } catch {
        throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe metadata无法完整读取");
      }
      if (matchingFrames.length > 1) {
        throw bridgeError("WECHAT_CONTENT_FRAME_AMBIGUOUS", "视频号同名iframename与路径的default context不唯一");
      }
      if (matchingFrames.length === 1) {
        const [frame] = matchingFrames;
        const wrapper = Object.freeze({
          isDefault: true,
          name: frameName,
          url: frame.url(),
          frame,
          expectedName: frameName,
          expectedOrigin: "https://channels.weixin.qq.com",
          expectedPath,
          page
        });
        wechatDefaultFrameBindings.set(wrapper, Object.freeze({
          frame,
          page,
          expectedName: frameName,
          expectedOrigin: "https://channels.weixin.qq.com",
          expectedPath
        }));
        return wrapper;
      }
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } while (true);
    throw bridgeError("WECHAT_CONTENT_FRAME_MISSING", "视频号iframe[name=content]默认context未出现");
  }

  async function readDouyinCachedVideoResource({binding,expectedSize,expectedSha256,allowCurrentResourceRead=false}) {
    const resolved=await readBoundActionPage(binding),page=resolved.page;
    if(binding.origin!=='https://creator.douyin.com'||binding.path!=='/creator-micro/content/post/video'||
      !Number.isSafeInteger(expectedSize)||expectedSize<1||expectedSize>268435456||!HEX64.test(expectedSha256??''))
      throw bridgeError('DOUYIN_CACHE_SOURCE_INVALID','缓存核验仅限固定原页和封存视频');
    const read=()=>page.evaluate(()=>{
      const nodes=Array.from(document.querySelectorAll('video')).filter(n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';});
      if(nodes.length!==1)return null;const source=String(nodes[0].currentSrc||nodes[0].src||'');
      let u;try{u=new URL(source);}catch{return null;}if(u.protocol!=='https:'||u.username||u.password)return null;
      return {source,duration_ms:Number.isFinite(nodes[0].duration)?Math.round(nodes[0].duration*1000):null};
    });
    const before=await read();
    if(!before)return {status:'REF_UNAVAILABLE',network_read_attempted:false};
    const result={status:'UNAVAILABLE',source_host:new URL(before.source).hostname,network_read_attempted:false,
      sha256_matched:false,size_matched:false,duration_ms:before.duration_ms};
    let cdp;
    try {
      cdp=await page.context().newCDPSession(page);await cdp.send('Page.enable');
      const tree=await cdp.send('Page.getResourceTree'),matches=[];let visited=0;
      const visit=n=>{if(!n||++visited>64)return;for(const r of (n.resources??[]).slice(0,4096))if(r.url===before.source&&r.type==='Media'&&!r.failed&&!r.canceled&&/^video\/(mp4|webm|quicktime)$/.test(r.mimeType??''))matches.push({frameId:n.frame.id});for(const c of n.childFrames??[])visit(c);};
      visit(tree.frameTree);result.matching_count=matches.length;
      if(matches.length===0&&allowCurrentResourceRead===true&&visited<=64) {
        const observed=await page.evaluate(readDouyinBrowserPreviewBytes,{expectedSize,expectedSha256});
        const after=await read(),boundAfter=await readBoundActionPage(binding);
        if(boundAfter.page!==page||JSON.stringify(before)!==JSON.stringify(after))return {...result,status:'SOURCE_DRIFT',network_read_attempted:observed.network_read_attempted===true};
        return {...result,...observed};
      }
      if(matches.length!==1||visited>64)return {...result,status:matches.length===0?'RESOURCE_NOT_FOUND':'RESOURCE_NOT_UNIQUE'};
      const raw=await cdp.send('Page.getResourceContent',{frameId:matches[0].frameId,url:before.source});
      if(raw?.base64Encoded!==true||typeof raw.content!=='string'||raw.content.length>Math.ceil(268435456/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw.content))return {...result,status:'BODY_UNAVAILABLE'};
      const bytes=Buffer.from(raw.content,'base64');
      const after=await read(),boundAfter=await readBoundActionPage(binding);
      if(boundAfter.page!==page||JSON.stringify(before)!==JSON.stringify(after))return {...result,status:'SOURCE_DRIFT'};
      result.observed_size=bytes.length;result.size_matched=bytes.length===expectedSize;
      result.sha256_matched=result.size_matched&&createHash('sha256').update(bytes).digest('hex')===expectedSha256;
      return {...result,status:result.sha256_matched?'SOURCE_BYTES_MATCHED':'CACHED_BYTES_DIFFER'};
    }catch{return {...result,status:'CACHE_READ_UNAVAILABLE'};}
    finally{await cdp?.detach?.().catch(()=>{});}
  }

  async function readWechatAppliedCoverResource({page,frame}) {
    if(wechatDefaultFrameBindings.get(frame)?.expectedPath!=='/micro/content/post/create' ||
      new URL(page.url()).pathname!=='/platform/post/create')return {status:'NOT_APPLIED_SURFACE'};
    const expression=`(() => {
      const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return n.isConnected&&s.display!=='none'&&s.visibility!=='hidden'&&r.width>0&&r.height>0;};
      if(Array.from(document.querySelectorAll('${WX.dialog}')).some(n=>visible(n)&&/(编辑封面|上传封面|裁剪封面图)/.test(n.innerText||n.textContent||''))) return null;
      const roots=Array.from(document.querySelectorAll('${WX.verticalCoverWrap}')).filter(visible);if(roots.length!==1)return null;
      const images=Array.from(roots[0].querySelectorAll('img')).filter(visible);if(images.length!==1||!images[0].complete)return null;
      const source=String(images[0].currentSrc||images[0].src||'');let url;try{url=new URL(source);}catch{return null;}
      if(url.protocol!=='https:'||url.username||url.password)return null;
      return {source,width:images[0].naturalWidth,height:images[0].naturalHeight};
    })`;
    const read=()=>evaluateDefaultFrame({page,frame,expression,label:'wechat.cover.applied-resource-ref'});
    const before=await read();if(!before?.source || !isBoundWechatFrame(frame) || !supportsDirectWechatCdp(page))return {status:'REF_UNAVAILABLE'};
    let cdp,stage='SESSION',resourceCount=0,matchingCount=0;
    try {
      cdp=await page.context().newCDPSession(page);await cdp.send('Page.enable');
      stage='RESOURCE_TREE';const tree=await cdp.send('Page.getResourceTree'),matches=[];
      const visit=node=>{if(!node)return;for(const r of node.resources??[]) {resourceCount++;if(r.url===before.source&&r.type==='Image'&&!r.failed&&!r.canceled&&['image/png','image/jpeg','image/webp'].includes(r.mimeType))matches.push({frameId:node.frame.id,mimeType:r.mimeType});}for(const child of node.childFrames??[])visit(child);};
      visit(tree.frameTree);matchingCount=matches.length;
      if(matches.length===0) {
        const publicImage=await readPublicWechatCoverImage(before.source,currentCoverFetch);
        const after=await read();if(JSON.stringify(before)!==JSON.stringify(after))return {status:'SOURCE_DRIFT',remote_read_attempted:publicImage.remote_read_attempted===true};
        return {...publicImage,source:publicImage.status==='BOUND'?before.source:undefined,resource_count:resourceCount,matching_count:matchingCount};
      }
      if(matches.length!==1)return {status:'RESOURCE_NOT_UNIQUE',resource_count:resourceCount,matching_count:matchingCount};
      stage='RESOURCE_CONTENT';
      const resource=await cdp.send('Page.getResourceContent',{frameId:matches[0].frameId,url:before.source});
      if(resource?.base64Encoded!==true || typeof resource.content!=='string' || resource.content.length>11200000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(resource.content))return {status:'BODY_UNAVAILABLE'};
      stage='POSTCHECK';const after=await read();if(JSON.stringify(before)!==JSON.stringify(after))return {status:'SOURCE_DRIFT'};
      return {status:'BOUND',transport:'CDP_LOADED_RESOURCE',remote_read_attempted:false,source:before.source,dataUrl:'data:'+matches[0].mimeType+';base64,'+resource.content};
    }catch{return {status:'CDP_ERROR',stage,resource_count:resourceCount,matching_count:matchingCount};}finally{await cdp?.detach?.().catch(()=>{});}
  }

  async function evaluateDefaultFrame({ page, frame, expression, args = {}, label = '', timeoutMs = 15_000, assertActive = null }) {
    if (assertActive !== null && typeof assertActive !== 'function') throw new TypeError('assertActive must be a function');
    const evaluationTimeout = inspectionTimeout(timeoutMs);
    if (pageOrigin(page) !== "https://channels.weixin.qq.com") throw bridgeError("WECHAT_PAGE_ORIGIN_DRIFT", "视频号页面origin漂移");
    if (typeof expression !== "string" || expression.length > 100_000) throw bridgeError("FRAME_EXPRESSION_INVALID", "iframe表达式无效");
    const target = boundWechatFrameTarget(page, frame);
    if (isBoundWechatFrame(frame) && supportsDirectWechatCdp(page)) {
      const binding = wechatDefaultFrameBindings.get(frame);
      const contexts = new Map();
      const created = event => { if (Number.isInteger(event?.context?.id)) contexts.set(event.context.id, event.context); };
      const destroyed = event => contexts.delete(event?.executionContextId);
      const cleared = () => contexts.clear();
      let cdp;
      try {
        cdp = await page.context().newCDPSession(page);
        cdp.on('Runtime.executionContextCreated', created);
        cdp.on('Runtime.executionContextDestroyed', destroyed);
        cdp.on('Runtime.executionContextsCleared', cleared);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        const census = async () => {
          boundWechatFrameTarget(page, frame);
          const tree = await cdp.send('Page.getFrameTree');
          const matches = [];
          const visit = node => {
            if (!node) return;
            try {
              const url = new URL(node.frame.url);
              if (node.frame.name === binding.expectedName && url.origin === binding.expectedOrigin &&
                  url.pathname === binding.expectedPath && !url.username && !url.password) matches.push(node.frame.id);
            } catch {}
            for (const child of node.childFrames ?? []) visit(child);
          };
          visit(tree.frameTree);
          if (matches.length > 1) throw bridgeError('WECHAT_CONTENT_FRAME_AMBIGUOUS', '默认上下文 frame 不唯一');
          if (matches.length !== 1) throw bridgeError('WECHAT_CONTENT_FRAME_MISSING', '默认上下文 frame 缺失');
          const candidates = [...contexts.values()].filter(context => context.auxData?.isDefault === true &&
            context.auxData.frameId === matches[0] && context.origin === binding.expectedOrigin);
          if (candidates.length > 1) throw bridgeError('WECHAT_DEFAULT_CONTEXT_AMBIGUOUS', '默认 execution context 不唯一');
          if (candidates.length !== 1) throw bridgeError('WECHAT_DEFAULT_CONTEXT_MISSING', '默认 execution context 缺失');
          return {frameId: matches[0], contextId: candidates[0].id};
        };
        const before = await census();
        // Only the submit CLICK caller supplies this guard. CHECK/CLEANUP and
        // post-click evidence reads must still finish after cancellation.
        if (assertActive) {
          await assertActive();
          boundWechatFrameTarget(page, frame);
        }
        const response = await cdp.send('Runtime.evaluate', {expression: `(${expression})(${JSON.stringify(args)})`,
          contextId: before.contextId, returnByValue: true, awaitPromise: true, silent: true, timeout: evaluationTimeout});
        const after = await census();
        if (before.frameId !== after.frameId || before.contextId !== after.contextId) {
          throw bridgeError('WECHAT_DEFAULT_CONTEXT_MISSING', '表达式执行期间默认上下文已替换');
        }
        if (response.exceptionDetails || !response.result || !Object.hasOwn(response.result, 'value')) {
          const firstLine = response.exceptionDetails?.exception?.description?.split('\n')[0];
          if (['Error: 此报错可以忽略，iframe主动中断主应用代码在子应用运行',
            'LogicError: 此报错可以忽略，iframe主动中断主应用代码在子应用运行'].includes(firstLine)) {
            throw bridgeError('WECHAT_MICROAPP_NOT_MOUNTED', '视频号微应用 document 容器尚未挂载');
          }
          const name = response.exceptionDetails?.exception?.className;
          const safeName = ['TypeError','ReferenceError','SyntaxError','EvalError','SecurityError'].includes(name) ? name : 'Error';
          const error = bridgeError('WECHAT_DEFAULT_CONTEXT_EVALUATION_FAILED', `${safeName} in fixed Host expression`);
          const stages = ['wechat.list.snapshot','wechat.create.snapshot','wechat.file.binding','wechat.cover.baseline.snapshot','wechat.cover.applied.snapshot'];
          const raw = typeof firstLine === 'string' ? firstLine : '';
          const excerpt = /cookie|token|password|secret|authorization|api.?key/i.test(raw) ? '[REDACTED_SENSITIVE_ERROR]' : raw
            .replace(/https?:[^\s]+/g,'[URL]').replace(/\/(?:Users|private|var|tmp)\/[^\s]+/g,'[PATH]')
            .replace(/[A-Za-z0-9_+-]{20,}/g,'[OPAQUE]').slice(0,160);
          error.receiptDiagnostic = {schema_version:'wechat-expression-diagnostic.v1',
            expression_stage:stages.includes(label)?label:'OTHER_FIXED_EXPRESSION',error_class:safeName,
            exception_present:Boolean(response.exceptionDetails),result_type:['undefined','object','string','number','boolean','function'].includes(response.result?.type)?response.result.type:'UNKNOWN',
            result_has_value:Boolean(response.result && Object.hasOwn(response.result,'value')),redacted_error:excerpt};
          throw error;
        }
        return response.result.value;
      } finally {
        if (cdp) {
          cdp.off?.('Runtime.executionContextCreated', created);
          cdp.off?.('Runtime.executionContextDestroyed', destroyed);
          cdp.off?.('Runtime.executionContextsCleared', cleared);
          await cdp.detach?.().catch(() => {});
        }
      }
    }
    try {
      // Let the browser automation transport evaluate the fixed Host function.
      // Calling the page's own eval adds an unnecessary second execution layer
      // and can fail in a micro-app even while ordinary DOM inspection works.
      // Arguments remain JSON data; no page script, CSP, or browser setting is
      // changed, and the exact governed frame binding is retained.
      if (assertActive) {
        await assertActive();
        boundWechatFrameTarget(page, frame);
      }
      return await target.evaluate(`(${expression})(${JSON.stringify(args)})`);
    } catch (error) {
      if (isBoundWechatFrame(frame)) {
        // Playwright can surface a raw execution-context error when the SPA
        // replaces the frame after the pre-evaluate census. Revalidate the
        // governed wrapper so that this specific race becomes a deterministic
        // pre-mutation frame-missing/ambiguous result. If the wrapper is still
        // exact, preserve the original expression error.
        boundWechatFrameTarget(page, frame);
      }
      throw error;
    }
  }

  async function prepareKuaishouManagementFilter(page,needle) {
    // The creator search may return zero for an exact caption containing
    // punctuation. Keep a contiguous word from the sealed copy, not a joined
    // or invented keyword. Search absence still cannot override an initial
    // positive management-row observation.
    // Round 4 (live, 13 Oct): a caption that starts with a short tag such as 【测试】 made the
    // first word "测试", which matches many works and never gives a complete result. Take the
    // first word of at least 4 characters; only without one, the first of at least 2.
    const words=String(needle??'').trim().match(/[\p{Letter}\p{Number}]{2,}/gu)??[];
    const query=[...(words.find(word=>[...word].length>=4)??words[0]??'')].slice(0,12).join('');
    const valid=()=>inspectionPages.has(page)&&alive(page)&&pageOrigin(page)==='https://cp.kuaishou.com'&&new URL(page.url()).pathname==='/article/manage/video';
    if(!valid()||query.length<2)throw bridgeError('KUAISHOU_MANAGEMENT_FILTER_INVALID','搜索仅限独立自有管理检查页及源文案');
    // Round 5 (B5): the filter lookups come from selectors/kuaishou.v1.json.
    const css=managementCss('kuaishou',{worksRoot:['works_root'],activeTab:['active_tab'],dateInputs:['date_range_inputs'],searchBoxInRoot:['search_box_in_root']});
    const scope=await page.evaluate(css=>{
      const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
      const roots=Array.from(document.querySelectorAll(css.worksRoot)).filter(visible);if(roots.length!==1)return false;
      const active=Array.from(roots[0].querySelectorAll(css.activeTab)).filter(visible);
      const dates=Array.from(roots[0].querySelectorAll(css.dateInputs)).filter(visible);
      return active.length===1&&String(active[0].innerText||'').trim()==='全部作品'&&dates.length===2&&dates.every(n=>n.value==='')&&String(roots[0].innerText||'').includes('365天');
    },css);
    if(scope!==true)throw bridgeError('KUAISHOU_MANAGEMENT_FILTER_SCOPE_INVALID','全部作品及365天无自定义日期范围未确认');
    const inputs=page.locator(css.searchBoxInRoot);
    if(await inputs.count()!==1||!await inputs.isVisible()||!await inputs.isEditable())
      throw bridgeError('KUAISHOU_MANAGEMENT_FILTER_INPUT_INVALID','搜索输入框不唯一或不可编辑');
    if(String(await inputs.inputValue())!=='')throw bridgeError('KUAISHOU_MANAGEMENT_FILTER_INPUT_INVALID','新建检查页搜索框不是空值');
    await inputs.fill(query);if(!valid()||await inputs.count()!==1||await inputs.inputValue()!==query)
      throw bridgeError('KUAISHOU_MANAGEMENT_FILTER_INPUT_INVALID','搜索词或检查页漂移');
    await inputs.press('Enter');
    kuaishouManagementFilterBindings.set(page,{needle:String(needle),query});
    return {query_bound:true};
  }

  async function kuaishouManagementRows(target, needle = null) {
    let current;
    try { current = new URL(target.url()); }
    catch { throw bridgeError("KUAISHOU_MANAGEMENT_ROUTE_INVALID", "快手作品管理页URL无效"); }
    if (current.origin !== "https://cp.kuaishou.com" || current.pathname !== "/article/manage/video") {
      throw bridgeError("KUAISHOU_MANAGEMENT_ROUTE_INVALID", "快手作品管理读取只允许固定官方作品管理路径");
    }
    const matchNeedle = typeof needle === "string" && needle.trim() ? needle.replace(/\s+/g, " ").trim() : null;
    const filter=kuaishouManagementFilterBindings.get(target);
    // Round 3 (PB-02): list, row and row-label lookups come from selectors/kuaishou.v1.json.
    const css = kuaishouManagementCss();
    const wrapper = await target.evaluate(({expectedNeedle,filterQuery,css}) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const visible = (node) => {
        if (!node || typeof node.getBoundingClientRect !== "function") return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0" &&
          rect.width > 0 && rect.height > 0;
      };
      const classTokens = (node) => String(node?.className || "").split(/\s+/).filter(Boolean);
      const exactRow = (node) => {
        const classes = classTokens(node);
        // The observed current works-management component exposes every
        // authoritative direct row with both exact tokens. Unknown status
        // variants need fresh DOM evidence; they must not enter this census by
        // substring or generic-card fallback.
        return classes.includes(css.rowClass) && classes.includes("video-item--published");
      };
      const worksRoots = Array.from(document.querySelectorAll(css.worksRoot)).filter(visible);
      const mainLists = Array.from(document.querySelectorAll(css.list)).filter(visible);
      const visibleVideoItems = Array.from(document.querySelectorAll(css.row))
        .filter(visible).filter((node) => classTokens(node).includes(css.rowClass));
      const worksRoot = worksRoots.length === 1 ? worksRoots[0] : null;
      const directLists = worksRoot === null ? [] : mainLists.filter((node) => node.parentElement === worksRoot);
      const listRoot = mainLists.length === 1 && directLists.length === 1 ? directLists[0] : null;
      const visibleDirectChildren = listRoot === null
        ? []
        : Array.from(listRoot.children || []).filter(visible);
      const directRows = visibleDirectChildren.filter(exactRow);
      // The current creator list ends with one inert 365-day scope notice.
      // Only that exact trailing leaf is exempt from the complete row census.
      const scopeNotices = visibleDirectChildren.filter((node, index) =>
        index === visibleDirectChildren.length - 1 && node.tagName === "DIV" &&
        classTokens(node).length === 0 && node.children.length === 0 &&
        normalize(node.innerText || node.textContent || "") === "展示最近365天发布的所有作品" &&
        !node.hasAttribute("role") && !node.hasAttribute("tabindex") &&
        !node.hasAttribute("onclick") && !node.hasAttribute("contenteditable"));
      const membershipComplete = listRoot !== null && directRows.length > 0 &&
        directRows.length + scopeNotices.length === visibleDirectChildren.length &&
        visibleVideoItems.length === directRows.length &&
        visibleVideoItems.every((node) => directRows.includes(node));
      const rowEvidenceComplete = membershipComplete && directRows.every((node) => {
        const image = node.querySelector("img");
        return normalize(node.innerText || node.textContent || "").length > 0 &&
          Boolean(image && (image.currentSrc || image.getAttribute("src")));
      });
      const rootText=normalize(worksRoot?.innerText||'');
      const totals=[...rootText.matchAll(/共\s*(\d+)\s*个作品/g)].map(m=>Number(m[1]));
      const search=worksRoot?Array.from(worksRoot.querySelectorAll(css.searchBox)).filter(visible):[];
      const activeTabs=worksRoot?Array.from(worksRoot.querySelectorAll(css.activeTab)).filter(visible):[];
      const dateInputs=worksRoot?Array.from(worksRoot.querySelectorAll(css.dateInputs)).filter(visible):[];
      const allStatusScope=activeTabs.length===1&&normalize(activeTabs[0].innerText)==='全部作品'&&dateInputs.length===2&&
        dateInputs.every(n=>n.value==='')&&rootText.includes('365天');
      const queryBound=typeof filterQuery==='string'&&filterQuery.length>=2&&search.length===1&&search[0].value===filterQuery&&allStatusScope;
      const fullListScope=filterQuery===null&&search.length===1&&search[0].value===''&&allStatusScope;
      const emptyRegions=worksRoot?Array.from(worksRoot.querySelectorAll(css.emptyRegion)).filter(visible).filter(n=>n.parentElement===worksRoot):[];
      const emptyTips=emptyRegions.length===1?Array.from(emptyRegions[0].querySelectorAll(css.emptyTips)).filter(visible):[];
      const explicitScopedEmpty=(queryBound||fullListScope)&&totals.length===1&&totals[0]===0&&visibleVideoItems.length===0&&
        worksRoots.length===1&&mainLists.length===0&&emptyRegions.length===1&&emptyTips.length===1&&
        normalize(emptyTips[0].innerText||emptyTips[0].textContent)==='暂无相关搜索结果';
      const structureVerified = explicitScopedEmpty||(worksRoots.length === 1 && mainLists.length === 1 &&
        membershipComplete && rowEvidenceComplete);
      const scopedNodes = structureVerified ? directRows : [];
      const allRows = scopedNodes.map((node, index) => {
        const text = normalize(node.innerText || node.textContent || "");
        const link = node.querySelector("a[href]");
        const href = link?.getAttribute("href") || "";
        const image = node.querySelector("img");
        // A leading 00:24 is video duration, not the publication clock. Only
        // dated/today labels count; conflicting timestamps remain ambiguous.
        const dateNodes = Array.from(node.querySelectorAll(css.time)).filter(visible);
        const statusNodes = Array.from(node.querySelectorAll(css.status)).filter(visible);
        const timeText = dateNodes.length ? dateNodes.map(n => normalize(n.innerText || n.textContent)).join(' ') : statusNodes.length ? '' : text;
        const times = [...timeText.matchAll(/\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?\s+\d{1,2}:\d{2}(?::\d{2})?|(?:今天|昨日|昨天)\s+\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}/gu)];
        const publishedAtText = times.length === 1 ? times[0][0] : '';
        let beforeTime = times.length === 1 ? text.slice(0, text.indexOf(publishedAtText)).trimEnd() : '';
        if (dateNodes.length === 1 && statusNodes.length === 0) {
          const beforeDate = document.createRange();
          beforeDate.selectNodeContents(node);
          beforeDate.setEndBefore(dateNodes[0]);
          beforeTime = normalize(beforeDate.toString());
        }
        const statusText = statusNodes.length ? (statusNodes.length === 1 ? normalize(statusNodes[0].innerText || statusNodes[0].textContent) : '')
          : beforeTime.match(/(?:^|\s)(审核未通过|发布失败|已下架|已发布|已发表|审核中|处理中|待审核|原创审核中|草稿)$/u)?.[1] ?? '';
        return {
          rowKey: node.getAttribute("data-id") || node.id || href.split("?")[0] || `row-${index + 1}`,
          title: text,
          description: text,
          statusText,
          statusSource: statusText ? (statusNodes.length ? 'ROW_STATUS_ELEMENT' : 'PUBLISH_TIME_ADJACENT_LABEL') : null,
          publishedAtText,
          publishedAtTexts: times.map(match => match[0]),
          publishedAtCandidateCount: times.length,
          thumbnailPresent: Boolean(image && (image.currentSrc || image.getAttribute("src"))),
          hrefPath: href.split("?")[0],
          // Round 2: the row's own privacy label (an exact leaf such as 私密),
          // never a word inside the caption.
          // Only the row's status slot (video-item__detail__row__photoStatus), never caption nodes.
          privacyTexts: Array.from(node.querySelectorAll(css.privacyLabel)).filter(leaf => visible(leaf) && /^(?:仅自己可见|私密|好友可见)$/.test(String(leaf.textContent || "").trim()) &&
            Array.from(leaf.children).every(child => !String(child.textContent || "").trim())).map(leaf => String(leaf.textContent).trim()),
          text: text.slice(0, 1200)
        };
      });
      const rows = allRows.slice(0, 100);
      if (expectedNeedle && allRows.length > 100) {
        for (const match of allRows.slice(100).filter((row) => row.text.includes(expectedNeedle)).slice(0, 3)) {
          rows.push(match);
        }
      }
      const bodyText = normalize(document.body?.innerText || document.body?.textContent || "");
      const listSurfaceText = normalize(listRoot?.innerText || listRoot?.textContent || "");
      const loginBlocked = /验证码登录|手机号登录|请登录|扫码登录/.test(bodyText);
      const operatorBlocked = /暂无发布权限|无发布权限|没有发布权限|不是该账号运营者|权限不足/.test(bodyText);
      const errorVisible = /网络异常|系统繁忙|加载失败|请求失败|服务异常|页面不存在/.test(listSurfaceText);
      const loadingVisible = /(?:^|\s)(?:加载中|正在加载|数据加载中)(?:…|\.\.\.|\s|$)/.test(listSurfaceText);
      return {
        rowLevel: true,
        listRootVerified: structureVerified,
        rowsScopedToList: structureVerified,
        emptyScopedToList: explicitScopedEmpty,
        rowDomMounted: structureVerified && scopedNodes.length > 0,
        emptyStateVisible: explicitScopedEmpty,
        // Search can match tokens rather than a contiguous phrase. Census
        // completeness describes the scoped rows, not the search semantics.
        resultSetComplete:totals.length===1&&totals[0]===directRows.length&&structureVerified&&(queryBound||fullListScope),
        full_list_scope_verified:fullListScope,
        total_result_count:totals.length===1?totals[0]:null,
        filter_query_bound:queryBound,
        loginBlocked,
        operatorBlocked,
        errorVisible,
        loadingVisible,
        loadingOrErrorVisible: loadingVisible || errorVisible,
        listReady: structureVerified && !loginBlocked && !operatorBlocked && !errorVisible,
        raw_visible_row_count: structureVerified ? scopedNodes.length : visibleVideoItems.length,
        rows_truncated: structureVerified && scopedNodes.length > 100,
        rows
      };
    }, {expectedNeedle:matchNeedle,filterQuery:filter?.needle===needle?filter.query:null,css});
    return wrapper;
  }

  function unboundDouyinManagementFilter(reason='UNCLASSIFIED') {
    return {
      filter_query_bound: false,
      applied_filter_query: null,
      filtered_results_exhausted: false,
      filtered_empty_state_visible: false,
      diagnostic_reason:reason
    };
  }

  async function prepareDouyinManagementFilter(page, workText, run = operation => operation()) {
    // The account-only reader may supply its existing total budget; ordinary callers execute directly.
    let current;
    try { current = new URL(page?.url?.()); }
    catch { throw bridgeError("DOUYIN_MANAGEMENT_FILTER_ROUTE_INVALID", "抖音作品筛选页URL无效"); }
    if (current.origin !== "https://creator.douyin.com" || current.pathname !== "/creator-micro/content/manage") {
      throw bridgeError("DOUYIN_MANAGEMENT_FILTER_ROUTE_INVALID", "抖音作品筛选只允许固定官方作品管理路径");
    }

    const trimmedWorkText = typeof workText === "string" ? workText.trim() : "";
    const workCharacters = Array.from(trimmedWorkText);
    if (workCharacters.length < 2) {
      throw bridgeError("DOUYIN_MANAGEMENT_FILTER_QUERY_INVALID", "抖音作品筛选词必须来自至少两个字符的目标作品文本");
    }
    // Use a bounded suffix so a long title/caption cannot turn the search into
    // an unbounded UI action. The live SPA may rerender and detach the input
    // after the first few typed characters; the final observed value is the
    // authority only when it equals the complete requested query.
    const requestedQuery = workCharacters.slice(-12).join("");
    if (Array.from(requestedQuery).length < 2 || !trimmedWorkText.includes(requestedQuery)) {
      throw bridgeError("DOUYIN_MANAGEMENT_FILTER_QUERY_INVALID", "抖音作品筛选词没有精确绑定目标作品文本");
    }

    douyinManagementFilterBindings.delete(page);
    const css = douyinFilterCss(); // Round 5 (B5): from selectors/douyin.v1.json
    let candidates = null;
    let visibleIndexes = [];
    for (let attempt = 0; attempt < 60; attempt += 1) {
      candidates = page.locator(css.searchInput);
      const candidateCount = await run(() => candidates.count().catch(() => -1));
      if (!Number.isInteger(candidateCount) || candidateCount < 0 || candidateCount > 64) {
        return unboundDouyinManagementFilter('INPUT_CENSUS_INVALID');
      }
      visibleIndexes = [];
      for (let index = 0; index < candidateCount; index += 1) {
        if (await run(() => candidates.nth(index).isVisible().catch(() => false))) visibleIndexes.push(index);
      }
      if (visibleIndexes.length === 1) {
        const managementSurfaceReady = await run(() => page.evaluate((css) => {
          const visible = (node) => {
            const style = getComputedStyle(node);
            const rect = node.getBoundingClientRect();
            return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
          };
          const classes = (node) => String(node?.className || "").split(/\s+/).filter(Boolean);
          const shells = Array.from(document.querySelectorAll(css.listRoot))
            .filter(visible).filter((node) => classes(node).some((name) => name.startsWith("manage-v2-list-")));
          if (shells.length !== 1) return false;
          const scrolls = Array.from(shells[0].querySelectorAll(css.listScroll))
            .filter(visible).filter((node) => classes(node).some((name) => name.startsWith("list-scroll-")));
          return scrolls.length === 1;
        }, css).catch(() => false));
        if (managementSurfaceReady === true) break;
      }
      if (visibleIndexes.length > 1) return unboundDouyinManagementFilter('INPUT_AMBIGUOUS');
      if (attempt < 59) {
        if (typeof page.waitForTimeout === "function") await run(() => page.waitForTimeout(250));
        else await run(() => new Promise((resolvePromise) => setTimeout(resolvePromise, 250)));
      }
    }
    if (visibleIndexes.length !== 1 || candidates === null) return unboundDouyinManagementFilter('INPUT_NOT_READY');

    let settledInputAmbiguous = false;
    const settledInput = async expectedValue => {
      settledInputAmbiguous = false;
      for(let sample=0;sample<6;sample++) {
        const nodes=page.locator(css.searchInput);
        const count=await run(() => nodes.count().catch(()=>-1));
        if(count>1) { settledInputAmbiguous = true; return null; }
        if(count<0)return null;
        // A controlled input can briefly unmount or hide during a render.
        // Reacquire it without replaying the previous keystroke.
        if(count===1) {
          const node=nodes.nth(0);
          if(await run(() => node.isVisible().catch(()=>false)) &&
              await run(() => node.inputValue().catch(()=>null))===expectedValue)return node;
        }
        if(sample<5) {
          if(typeof page.waitForTimeout==='function')await run(() => page.waitForTimeout(100));
          else await run(() => new Promise(resolvePromise=>setTimeout(resolvePromise,100)));
        }
      }
      return null;
    };
    try {
      // Fill the complete value in one existing Playwright action. Per-character
      // typing can race a controlled-input rerender and lose part of the query.
      // Reacquire and prove the complete exact value before the sole Enter.
      const fillInputs = page.locator(css.searchInput);
      if (await run(() => fillInputs.count().catch(() => -1)) !== 1 ||
          !await run(() => fillInputs.nth(0).isVisible().catch(() => false))) {
        return unboundDouyinManagementFilter('LIVE_INPUT_NOT_UNIQUE');
      }
      await run(() => fillInputs.nth(0).fill(requestedQuery, { timeout: 10_000 }));
      // Commit through the uniquely bound native search input. Cosmetic icon
      // markup can change independently of this control. A keypress is never
      // proof of filtering: exact query and exhausted list checks remain below.
      const commitInput = await run(() => settledInput(requestedQuery));
      if (!commitInput) return unboundDouyinManagementFilter(
        settledInputAmbiguous ? 'LIVE_INPUT_NOT_UNIQUE' : 'COMPLETED_INPUT_DRIFT'
      );
      await run(() => commitInput.press("Enter"));
    } catch {
      return unboundDouyinManagementFilter('SEARCH_ACTION_ERROR');
    }
    if (typeof page.waitForTimeout === "function") await run(() => page.waitForTimeout(500));
    else await run(() => new Promise((resolvePromise) => setTimeout(resolvePromise, 500)));
    const reboundInputs = page.locator(css.searchInput);
    const reboundCount = await run(() => reboundInputs.count().catch(() => -1));
    if (reboundCount !== 1 || !await run(() => reboundInputs.nth(0).isVisible().catch(() => false))) {
      return unboundDouyinManagementFilter('REBOUND_INPUT_NOT_UNIQUE');
    }
    const observedValue = await run(() => reboundInputs.nth(0).inputValue().catch(() => null));
    const applied = typeof observedValue === "string" ? observedValue.trim() : "";
    if (observedValue !== requestedQuery || Array.from(applied).length < 2 || !trimmedWorkText.includes(applied)) {
      return unboundDouyinManagementFilter('REBOUND_QUERY_DRIFT');
    }

    const maximumObservations = 40;
    const diagnosticObservations = [];
    for (let attempt = 0; attempt < maximumObservations; attempt += 1) {
      const observation = await run(() => page.evaluate(({ expectedQuery, css }) => {
        const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
        const visible = (node) => {
          if (!node || typeof node.getBoundingClientRect !== "function") return false;
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const classTokens = (node) => String(node?.className || "").split(/\s+/).filter(Boolean);
        const hasClassPrefix = (node, prefix) => classTokens(node).some((name) => name.startsWith(prefix));
        const inputs = Array.from(document.querySelectorAll(css.searchInput)).filter(visible);
        if (inputs.length !== 1 || String(inputs[0].value || "") !== expectedQuery) {
          return { inputCount: inputs.length, inputBound: false, listRootVerified: false, exhausted: false, empty: false };
        }
        const shells = Array.from(document.querySelectorAll(css.listRoot))
          .filter(visible).filter((node) => hasClassPrefix(node, "manage-v2-list-"));
        if (shells.length !== 1) {
          return { inputCount: inputs.length, shellCount: shells.length, inputBound: true, listRootVerified: false, exhausted: false, empty: false };
        }
        const shell = shells[0];
        const scrolls = Array.from(shell.querySelectorAll(css.listScroll))
          .filter(visible).filter((node) => hasClassPrefix(node, "list-scroll-"));
        if (scrolls.length !== 1) {
          return { inputCount: inputs.length, shellCount: shells.length, scrollCount: scrolls.length, inputBound: true, listRootVerified: false, exhausted: false, empty: false };
        }
        const expectedEmptyText = `没有“${expectedQuery}”相关作品`;
        const markerNodes = Array.from(shell.querySelectorAll("*")).filter(visible);
        const empty = markerNodes.some((node) => normalize(node.innerText || node.textContent || "") === expectedEmptyText);
        const noMore = markerNodes.some((node) => normalize(node.innerText || node.textContent || "") === "没有更多作品");
        const visibleCards = Array.from(document.querySelectorAll(css.rowV2))
          .filter((node) => shell.contains(node)).filter(visible)
          .filter((node) => classTokens(node).some((name) => name.startsWith("video-card-v2-")));
        const matchingCardCount = visibleCards.filter((node) =>
          normalize(node.innerText || node.textContent || "").includes(expectedQuery)
        ).length;
        const filteredRowsMatch = visibleCards.length > 0 && matchingCardCount === visibleCards.length;
        // Only fixed counts, flags and pre-scroll geometry leave the page.
        // They diagnose failed proof; they never establish a search binding.
        const scroll = scrolls[0];
        const documentScroll = document.scrollingElement;
        const geometry = {
          scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
          documentScrollTop: documentScroll?.scrollTop, documentScrollHeight: documentScroll?.scrollHeight,
          documentClientHeight: documentScroll?.clientHeight
        };
        if (!empty && !noMore) {
          const nextTop = Number.isFinite(Number(scroll.scrollHeight)) ? Number(scroll.scrollHeight) : 0;
          if (typeof scroll.scrollTo === "function") scroll.scrollTo({ top: nextTop, behavior: "auto" });
          else scroll.scrollTop = nextTop;
        }
        return {
          inputBound: true,
          listRootVerified: true,
          exhausted: empty || (noMore && filteredRowsMatch),
          empty, noMore, filteredRowsMatch, scrollAttempted: !empty && !noMore,
          inputCount: inputs.length, shellCount: shells.length, scrollCount: scrolls.length,
          cardCount: visibleCards.length, matchingCardCount,
          ...Object.fromEntries(Object.entries(geometry).filter(([, value]) => Number.isFinite(value) && value >= 0))
        };
      }, { expectedQuery: applied, css }).catch(() => ({ evaluationFailed: true, inputBound: false, listRootVerified: false, exhausted: false, empty: false })));
      // Keep the first and last observation, even when forty samples fail.
      diagnosticObservations[attempt === 0 ? 0 : 1] = { sample: attempt + 1, ...observation };

      if (observation.inputBound !== true) break;
      if (observation.listRootVerified === true && observation.exhausted === true) {
        const binding = Object.freeze({
          applied,
          empty: observation.empty === true,
          exhausted: true
        });
        douyinManagementFilterBindings.set(page, binding);
        return {
          filter_query_bound: true,
          applied_filter_query: applied,
          filtered_results_exhausted: true,
          filtered_empty_state_visible: binding.empty
        };
      }
      if (attempt < maximumObservations - 1) {
        if (typeof page.waitForTimeout === "function") await run(() => page.waitForTimeout(250));
        else await run(() => new Promise((resolvePromise) => setTimeout(resolvePromise, 250)));
      }
    }

    douyinManagementFilterBindings.delete(page);
    return { ...unboundDouyinManagementFilter('RESULTS_NOT_EXHAUSTED'), diagnostic_observations: diagnosticObservations };
  }

  async function managementRows(target, needle = null) {
    const expectedNeedle = typeof needle === "string" && needle.trim() ? needle.trim() : null;
    const filterBinding = douyinManagementFilterBindings.get(target) ?? null;
    // Round 3 (PB-02): the list, row and row-field lookups come from selectors/douyin.v1.json.
    const css = douyinManagementCss();
    const wrapper = await target.evaluate(({ expectedNeedle, filterBinding, css }) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const classTokens = (node) => String(node?.className || "").split(/\s+/).filter(Boolean);
      const hasClassPrefix = (node, prefix) => classTokens(node).some((name) => name.startsWith(prefix));
      const v2Shells = Array.from(document.querySelectorAll(css.listRoot))
        .filter(visible).filter((node) => hasClassPrefix(node, "manage-v2-list-"));
      const v2Bodies = v2Shells.flatMap((shell) => Array.from(shell.querySelectorAll(css.listBody))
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
      const v2Shell = v2Shells.length === 1 ? v2Shells[0] : null;
      const visibleSearchInputs = Array.from(document.querySelectorAll(css.searchInput)).filter(visible);
      const appliedFilter = typeof filterBinding?.applied === "string" ? filterBinding.applied : null;
      const targetContainsFilter = expectedNeedle !== null && appliedFilter !== null &&
        Array.from(appliedFilter).length >= 2 && expectedNeedle.includes(appliedFilter);
      const filterInputBound = targetContainsFilter && visibleSearchInputs.length === 1 &&
        String(visibleSearchInputs[0].value || "") === appliedFilter;
      const filterMarkerNodes = v2Shell
        ? Array.from(v2Shell.querySelectorAll("*")).filter(visible)
        : [];
      const exactFilteredEmptyText = appliedFilter === null ? null : `没有“${appliedFilter}”相关作品`;
      const filteredEmptyStateVisible = filterInputBound && exactFilteredEmptyText !== null &&
        filterMarkerNodes.some((node) => normalize(node.innerText || node.textContent || "") === exactFilteredEmptyText);
      const filteredNoMoreVisible = filterInputBound &&
        filterMarkerNodes.some((node) => normalize(node.innerText || node.textContent || "") === "没有更多作品");
      const filteredMarkerExhausted = filterInputBound && filterBinding?.exhausted === true &&
        (filteredEmptyStateVisible || filteredNoMoreVisible);
      let filteredResultsExhausted = false;
      let filterQueryBound = false;
      const structuredTotalCandidates = Array.from(document.querySelectorAll(css.totalCount)).filter(visible);
      const structuredTotals = structuredTotalCandidates.map((node) => {
        const text = normalize(node.innerText || node.textContent || "");
        const textMatch = text.match(/^(?:全部作品|作品总数|全部|作品)\s*[（(]?\s*(\d{1,9})\s*[）)]?$/);
        const attribute = node.getAttribute?.("data-total-count");
        const attributeMatch = typeof attribute === "string" && /^\d{1,9}$/.test(attribute) ? Number(attribute) : null;
        if (textMatch && attributeMatch !== null && Number(textMatch[1]) !== attributeMatch) return null;
        if (textMatch) return Number(textMatch[1]);
        return attributeMatch;
      }).filter((value) => Number.isSafeInteger(value) && value >= 0);
      const totalWorkCount = structuredTotals.length === 1
        ? structuredTotals[0]
        : null;
      const selectors = css.rowV1;
      const nodes = [];
      if (v2ListRoot) {
        for (const node of v2ListRoot.querySelectorAll(css.rowV2)) {
          if (visible(node) && hasClassPrefix(node, "video-card-v2-") && !nodes.includes(node)) nodes.push(node);
        }
      } else {
        for (const selector of selectors) {
          for (const node of document.querySelectorAll(selector)) if (visible(node) && !nodes.includes(node)) nodes.push(node);
        }
      }
      const leafNodes = v2ListRoot
        ? nodes.filter((candidate) => !nodes.some((other) => other !== candidate && other.contains(candidate)))
        : nodes.filter((candidate) => !nodes.some((other) => other !== candidate && candidate.contains(other)));
      const filteredRowsMatch = appliedFilter !== null && leafNodes.length > 0 && leafNodes.every((node) =>
        normalize(node.innerText || node.textContent || "").includes(appliedFilter)
      );
      filteredResultsExhausted = filteredMarkerExhausted &&
        (filteredEmptyStateVisible || filteredRowsMatch);
      filterQueryBound = filteredResultsExhausted;
      const bodyText = normalize(document.body?.innerText || document.body?.textContent || "");
      const emptyCandidates = Array.from(document.querySelectorAll(css.emptyCandidates)).filter(visible);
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
      const listContainers = Array.from(document.querySelectorAll(css.listContainers)).filter(visible).filter(authoritativeListRoot)
        .filter((node) => !nodes.includes(node));
      const uniqueListContainers = [...new Set(listContainers)];
      const listRoots = uniqueListContainers.filter((candidate) =>
        !uniqueListContainers.some((other) => other !== candidate && candidate.contains(other))
      );
      const listRoot = v2ListRoot || (v2Shells.length === 0 && listRoots.length === 1 ? listRoots[0] : null);
      const allV2Cards = Array.from(document.querySelectorAll(css.rowV2))
        .filter(visible).filter((node) => hasClassPrefix(node, "video-card-v2-"));
      const v2CardsScoped = !v2ListRoot || (allV2Cards.length === leafNodes.length && allV2Cards.every((node) => v2ListRoot.contains(node)));
      const rowsScopedToList = listRoot !== null && v2CardsScoped && leafNodes.every((node) => listRoot.contains(node));
      const ambiguousEmptyVisible = listRoot !== null && emptyCandidates.some((node) =>
        listRoot.contains(node) && !authoritativeEmptyMarker(node) &&
        !(filterQueryBound && normalize(node.innerText || node.textContent || "") === exactFilteredEmptyText)
      );
      const genericEmptyScopedToList = listRoot !== null && emptyNodes.length > 0 &&
        emptyNodes.every((node) => listRoot.contains(node)) && !ambiguousEmptyVisible;
      const emptyScopedToList = genericEmptyScopedToList ||
        (v2ListRoot !== null && filterQueryBound && filteredEmptyStateVisible);
      const scopedNodes = rowsScopedToList ? leafNodes : [];
      const scopedEmptyNodes = genericEmptyScopedToList ? emptyNodes : [];
      const rows = scopedNodes.slice(0, 100).map((node, index) => {
        const text = normalize(node.innerText || node.textContent || "");
        const titleNode = node.querySelector(v2ListRoot ? css.titleV2 : css.titleV1);
        const descriptionNode = v2ListRoot
          ? titleNode
          : node.querySelector(css.descriptionV1);
        const link = node.querySelector('a[href]');
        const href = link?.getAttribute("href") || "";
        const image = node.querySelector("img");
        const statusCandidates = v2ListRoot
          ? Array.from(node.querySelectorAll(css.status))
            .filter(visible)
            .filter((candidate) => classTokens(candidate).some((name) => name.startsWith("info-status-")))
          : [];
        const exactStatusPattern = /^(?:审核中|处理中|待审核|原创审核中|已发布|已发表|审核未通过|发布失败|已下架|草稿|流量减少)$/;
        const exactStatusNodes = statusCandidates.filter((candidate) =>
          exactStatusPattern.test(normalize(candidate.innerText || candidate.textContent || ""))
        );
        const statusText = v2ListRoot
          ? (statusCandidates.length === 1 && exactStatusNodes.length === 1
            ? normalize(exactStatusNodes[0].innerText || exactStatusNodes[0].textContent || "")
            : "")
          : (text.match(/审核中|处理中|待审核|原创审核中|已发布|已发表|审核未通过|发布失败|已下架|草稿/) || [""])[0];
        const timeCandidates = v2ListRoot
          ? Array.from(node.querySelectorAll(css.time))
            .filter(visible)
            .filter((candidate) => classTokens(candidate).some((name) => name.startsWith("info-time-")))
          : [];
        const exactPublishedTimePattern = /^(?:今天\s*)?\d{1,2}:\d{2}$|^\d{4}[年/-]\d{1,2}[月/-]\d{1,2}(?:日)?(?:\s+\d{1,2}:\d{2})?$|^\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?$/;
        const exactTimeNodes = timeCandidates.filter((candidate) =>
          exactPublishedTimePattern.test(normalize(candidate.innerText || candidate.textContent || ""))
        );
        const publishedAtText = v2ListRoot
          ? (timeCandidates.length === 1 && exactTimeNodes.length === 1
            ? normalize(exactTimeNodes[0].innerText || exactTimeNodes[0].textContent || "")
            : "")
          : (text.match(/(?:今天\s*)?\d{1,2}:\d{2}|\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2})?|\d{1,2}月\d{1,2}日(?:\s+\d{1,2}:\d{2})?/) || [""])[0];
        const thumbnailSource = (() => {
          const imageSource = image && (image.currentSrc || image.getAttribute("src"));
          if (imageSource) return String(imageSource);
          const coverCandidates = [node, ...(typeof node.querySelectorAll === "function"
            ? Array.from(node.querySelectorAll(css.coverThumb))
            : [])];
          for (const candidate of coverCandidates) {
            const background = String(getComputedStyle(candidate)?.backgroundImage || "").trim();
            if (!background || background === "none") continue;
            const match = background.match(/^url\((?:["']?)(.*?)(?:["']?)\)$/i);
            if (match?.[1]) return match[1];
          }
          return "";
        })();
        const thumbnailToken = thumbnailSource.split(/[?#]/, 1)[0];
        // Round 2 (PB-12, recorded 13 Oct 2026): a 仅自己可见 post shows its own
        // 私密 label on the cover instead of a status. Exact visible leaf only.
        // Only the cover's private mark (class prefix private-mark-), never title or caption nodes.
        const privacyLabels = [...new Set((typeof node.querySelectorAll === "function" ? Array.from(node.querySelectorAll(css.privacyMark)) : []).filter((leaf) => visible(leaf) &&
          /^(?:仅自己可见|私密|好友可见)$/.test(normalize(leaf.textContent)) &&
          Array.from(leaf.children).every((child) => !normalize(child.textContent))).map((leaf) => normalize(leaf.textContent)))];
        return {
          rowKey: node.getAttribute("data-id") || node.id || href.split("?")[0] || `row-${index + 1}`,
          title: normalize(titleNode?.textContent || ""),
          description: normalize(descriptionNode?.textContent || ""),
          statusText,
          ...(privacyLabels.length === 1 ? { privacyText: privacyLabels[0] } : {}),
          ...(v2ListRoot ? { statusNodeCount: statusCandidates.length } : {}),
          publishedAtText,
          thumbnailPresent: Boolean(thumbnailToken),
          thumbnailToken,
          hrefPath: href.split("?")[0],
          text: text.slice(0, 1200)
        };
      });
      const rowsMounted = rows.some((row) => row.hrefPath || row.thumbnailPresent || row.statusText ||
        row.publishedAtText || (!/^row-\d+$/.test(row.rowKey) && (row.title || row.description)));
      const emptyStateVisible = filteredEmptyStateVisible ||
        scopedEmptyNodes.some((node) => emptyTextPattern.test(normalize(node.innerText || node.textContent || "")));
      const loginBlocked = /验证码登录|手机号登录|请登录|扫码登录/.test(bodyText);
      const operatorBlocked = /暂无发布权限|无发布权限|没有发布权限|不是该账号运营者|权限不足/.test(bodyText);
      const listSurfaceText = listRoot ? normalize(listRoot.innerText || listRoot.textContent || "") : "";
      const errorPattern = /网络异常|系统繁忙|加载失败|请求失败|服务异常|页面不存在/;
      const explicitPageErrorVisible = Array.from(document.querySelectorAll(css.pageError)).filter(visible).some((node) => errorPattern.test(normalize(node.innerText || node.textContent || "")));
      const errorVisible = errorPattern.test(listSurfaceText) || explicitPageErrorVisible;
      const loadingVisible = /(?:^|\s)(?:加载中|正在加载|数据加载中)(?:…|\.\.\.|\s|$)/.test(listSurfaceText);
      const evidenceConflict = (rowsMounted && emptyStateVisible) || ambiguousEmptyVisible ||
        (listRoot !== null && leafNodes.length > 0 && !rowsScopedToList);
      return {
        rowLevel: true,
        listRootVerified: listRoot !== null,
        rowsScopedToList: rowsScopedToList && !evidenceConflict,
        emptyScopedToList: emptyScopedToList && !evidenceConflict,
        rowDomMounted: rowsMounted,
        emptyStateVisible,
        loginBlocked,
        operatorBlocked,
        errorVisible,
        loadingVisible,
        loadingOrErrorVisible: loadingVisible || errorVisible,
        listReady: !loginBlocked && !operatorBlocked && !errorVisible && listRoot !== null && !evidenceConflict,
        raw_visible_row_count: scopedNodes.length,
        rows_truncated: scopedNodes.length > 100,
        filter_query_bound: filterQueryBound,
        applied_filter_query: filterQueryBound ? appliedFilter : null,
        filtered_results_exhausted: filteredResultsExhausted,
        filtered_empty_state_visible: filteredEmptyStateVisible,
        total_work_count: totalWorkCount,
        rows
      };
    }, { expectedNeedle, filterBinding, css });
    return wrapper;
  }

  async function findFileInput(target, kind) {
    const inputs = target.locator('input[type="file"]');
    const count = await inputs.count();
    for (let index = 0; index < count; index += 1) {
      const input = inputs.nth(index);
      const accept = await input.getAttribute("accept");
      if (kind === "image" && /image/i.test(accept ?? "")) return input;
      if (kind === "video" && /video/i.test(accept ?? "")) return input;
    }
    return null;
  }

  async function visibleText(first) {
    const target = first && typeof first === "object" && first.page
      ? (first.frame ? frameTarget(first.frame) : first.page)
      : first;
    // Some creator surfaces use a micro-frontend/shadow host that exposes more
    // than one `body` to Playwright's locator engine.  Reading `locator("body")`
    // is therefore strict-mode ambiguous even though the active document still
    // has exactly one authoritative `document.body`.  Evaluate in the selected
    // Page/Frame's default context so outer-page and iframe reads stay scoped to
    // the intended document without weakening locator strictness elsewhere.
    return normalized(await target.evaluate(() => document.body?.innerText ?? ""));
  }

  async function readValue(page, selector) {
    return page.locator(selector).first().inputValue();
  }

  async function readEditorText(page, selector) {
    const locator = page.locator(selector).first();
    return normalized(await locator.innerText().catch(() => locator.textContent().catch(() => "")));
  }

  async function readEditorSnapshot(page, selector, { semanticRole = null } = {}) {
    if (typeof selector !== "string" || !selector.trim()) throw new TypeError("editor selector is required");
    if (![null, "DOUYIN_CAPTION"].includes(semanticRole)) throw new TypeError("unsupported editor semantic role");
    const allowUniqueVisibleComposeFallback = semanticRole === "DOUYIN_CAPTION" && (() => {
      try {
        const current = new URL(page.url());
        return current.origin === "https://creator.douyin.com" &&
          /^\/creator-micro\/content\/(?:upload|post\/video)(?:\/|$)/.test(current.pathname);
      } catch {
        return false;
      }
    })();
    try {
      return await page.locator(selector).evaluateAll((nodes, { role, allowUniqueVisibleComposeFallback }) => {
        const visible = (node) => {
          if (!node || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return node.isConnected === true && node.getAttribute?.("contenteditable") === "true" &&
            style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
        };
        const semanticCaption = (node) => {
          const english = /(?:^|[-_\s])(?:video[-_\s]?)?(?:caption|description|desc)(?:$|[-_\s])/i;
          const chinese = /作品描述|视频描述|作品简介|视频简介|添加作品描述|添加视频描述/;
          let current = node;
          for (let depth = 0; current && depth < 5; depth += 1) {
            const tokens = [
              current.getAttribute?.("placeholder"), current.getAttribute?.("data-placeholder"),
              current.getAttribute?.("aria-label"), current.getAttribute?.("data-e2e"),
              current.getAttribute?.("data-testid"), current.id, current.className
            ].map((value) => String(value ?? "")).join(" ");
            if (english.test(tokens) || chinese.test(tokens)) return true;
            if (depth > 0) {
              const ownText = String(node.innerText ?? node.textContent ?? "");
              const contextText = String(current.innerText ?? current.textContent ?? "")
                .replace(ownText, "").replace(/\s+/g, " ").trim().slice(0, 300);
              if (chinese.test(contextText)) return true;
            }
            current = current.parentElement ?? current.getRootNode?.()?.host ?? null;
          }
          return false;
        };
        const visibleNodes = nodes.filter(visible);
        const semanticNodes = role === "DOUYIN_CAPTION" ? visibleNodes.filter(semanticCaption) : visibleNodes;
        const eligibleNodes = role === "DOUYIN_CAPTION" && semanticNodes.length === 0 &&
            allowUniqueVisibleComposeFallback && nodes.length === 1 && visibleNodes.length === 1
          ? visibleNodes
          : semanticNodes;
        const editor = eligibleNodes.length === 1 ? eligibleNodes[0] : null;
        return {
          schema_version: "cdp-editor-snapshot.v1",
          candidate_count: nodes.length,
          visible_candidate_count: eligibleNodes.length,
          accepted: editor !== null,
          text: editor ? String(editor.innerText ?? editor.textContent ?? "").slice(0, 10_000) : null,
          read_error_code: editor !== null ? null : (eligibleNodes.length === 0
            ? (visibleNodes.length === 0 ? "EDITOR_NOT_VISIBLE" : "EDITOR_SEMANTIC_MISSING")
            : "EDITOR_AMBIGUOUS")
        };
      }, { role: semanticRole, allowUniqueVisibleComposeFallback });
    } catch {
      return {
        schema_version: "cdp-editor-snapshot.v1",
        candidate_count: 0,
        visible_candidate_count: 0,
        accepted: false,
        text: null,
        read_error_code: "EDITOR_SNAPSHOT_READ_FAILED"
      };
    }
  }

  async function evaluate(page, expression, args) {
    return page.evaluate(expression, args);
  }

  async function pagesForOrigin({ origin, pathPrefixes = [] } = {}) {
    if (!ALLOWED_ORIGINS.has(origin)) throw bridgeError("CDP_ORIGIN_BLOCKED", "平台origin不在固定白名单");
    if (!Array.isArray(pathPrefixes) || pathPrefixes.some((prefix) =>
      typeof prefix !== "string" || !prefix.startsWith("/") || prefix.length > 500 || /[\u0000-\u001f\u007f\\]/.test(prefix)
    )) throw new TypeError("pathPrefixes must contain safe absolute URL path prefixes");
    const ctx = await context();
    return ctx.pages().filter((candidate) => {
      if (!alive(candidate) || pageOrigin(candidate) !== origin) return false;
      if (pathPrefixes.length === 0) return true;
      try {
        const current = new URL(candidate.url());
        return pathPrefixes.some((prefix) => current.pathname.startsWith(prefix));
      } catch { return false; }
    });
  }

  async function inspectDouyinUploadSurface(page, { workText } = {}) {
    if (pageOrigin(page) !== "https://creator.douyin.com") {
      throw bridgeError("DOUYIN_INSPECTION_ORIGIN_DRIFT", "抖音只读检查页离开固定origin");
    }
    if (typeof workText !== "string" || !workText.trim() || workText.length > 300 || /[\u0000-\u001f\u007f]/.test(workText)) {
      throw new TypeError("workText must be a safe non-empty string");
    }
    const pageUrl = page.url();
    const coverPattern = /设置竖封面|设置横封面|竖封面3:4|横封面4:3|封面效果检测通过|封面检测通过|编辑封面|更换封面|封面检测中/;
    const submitPattern = /发布成功|提交成功|审核中|处理中|待审核|原创审核中|已发布|审核未通过|发布失败/;
    const loginPattern = /验证码登录|手机号登录|请登录|扫码登录/;
    const loadingOrErrorPattern = /页面加载中|正在加载页面|网络异常|系统繁忙|加载失败/;

    async function anyVisibleText(pattern) {
      // Playwright's text locator reads rendered structure through open shadow
      // roots.  A detached/failed read is intentionally allowed to throw so the
      // recovery caller fails closed instead of converting it to `false`.
      const candidates = page.getByText(pattern, { exact: false });
      const count = await candidates.count();
      for (let index = 0; index < count; index += 1) {
        if (await candidates.nth(index).isVisible()) return true;
      }
      return false;
    }

    // Playwright's CSS locator traverses open shadow roots, unlike
    // document.querySelectorAll.  Douyin mounts the real file input inside a
    // micro-frontend/shadow subtree on some builds.  FileList evidence and the
    // empty-uploader marker therefore start from the same video input locator;
    // unrelated body copy can never prove an empty upload surface.
    const videoFileState = await page.locator('input[type="file"]').evaluateAll((nodes) => {
      const compact = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
      const emptyPattern = /点击上传(?:视频)?|将视频拖拽到此|直接将视频文件拖入此区域|拖拽视频到此|选择视频文件|请选择视频文件|请上传视频文件|本地上传视频/;
      const visible = (node) => {
        if (!node || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
        const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
        if (style && (style.display === "none" || style.visibility === "hidden")) return false;
        const rects = typeof node.getClientRects === "function" ? node.getClientRects() : null;
        return !rects || rects.length > 0;
      };
      const nextAssociatedAncestor = (node) => {
        if (node?.parentElement) return node.parentElement;
        const root = node?.getRootNode?.();
        return root?.host ?? null;
      };
      const videoInputs = nodes.filter((node) => {
        const accept = compact(node.getAttribute?.("accept") ?? "");
        return accept.includes("video") || /(?:^|[,\s])\.(?:mp4|mov|m4v|avi|webm)(?:$|[,\s])/.test(accept);
      });
      let filesKnown = videoInputs.length > 0;
      let filesSelected = 0;
      let emptyUploaderMarker = false;
      const uploadFailureRegions = new Set();
      for (const input of videoInputs) {
        const length = input?.files?.length;
        if (!Number.isInteger(length) || length < 0) filesKnown = false;
        else filesSelected += length;
        let current = input;
        let closestUploadFailureRegion = null;
        // Stop well before document.body: the prompt must be structurally tied
        // to this video input, including when both live in an open shadow root.
        for (let depth = 0; depth < 6; depth += 1) {
          current = nextAssociatedAncestor(current);
          if (!current || /^(?:BODY|HTML)$/.test(String(current.tagName ?? ""))) break;
          const text = String(current.innerText ?? current.textContent ?? "").replace(/\s+/g, " ").trim();
          const tag = String(current.tagName ?? "");
          const role = String(current.getAttribute?.("role") ?? "");
          const testHook = [current.getAttribute?.("data-e2e"), current.getAttribute?.("data-testid")]
            .map((value) => String(value ?? "")).join(" ");
          const className = String(current.getAttribute?.("class") ?? current.className ?? "");
          // The current Douyin uploader renders the video input directly under
          // `div.container-drag-<hash>[role=presentation]`. Keep this signal
          // deliberately narrow: both the presentation role and the bounded
          // container-drag/container_drop class token are required, and the
          // prompt still has to live in this input ancestor.
          const presentationDragContainer = /^presentation$/i.test(role) &&
            className.split(/\s+/).some((token) =>
              /^container[-_](?:drag|drop)(?:[-_][a-z0-9_-]+)?$/i.test(token)
            );
          const uploadControl = /^(?:LABEL|BUTTON)$/i.test(tag) || /^button$/i.test(role) ||
            /upload|uploader|dragger|file-select/i.test(testHook) ||
            /uploader|upload[-_ ]?(?:drag|drop|area|box|select|widget)|upload(?:Drag|Drop|Area|Box|Select|Widget)|file[-_ ]?select/i.test(className) ||
            presentationDragContainer;
          if (closestUploadFailureRegion === null && visible(current) && uploadControl &&
              /上传失败/.test(text) && /重新上传/.test(text)) {
            // Traversal starts at the input, so the first match is the nearest
            // authoritative failure component. Do not count its matching
            // wrapper ancestors as separate failures.
            closestUploadFailureRegion = current;
          }
          if (visible(current) && uploadControl && emptyPattern.test(text)) {
            emptyUploaderMarker = true;
          }
        }
        if (closestUploadFailureRegion !== null) uploadFailureRegions.add(closestUploadFailureRegion);
      }
      return {
        video_file_inputs: videoInputs.length,
        video_files_selected: filesKnown ? filesSelected : null,
        empty_uploader_marker: emptyUploaderMarker,
        upload_failure_visible: uploadFailureRegions.size === 1,
        upload_failure_region_count: uploadFailureRegions.size
      };
    });

    // The upload result card is a sibling of the original file input on the
    // current Douyin SPA and may outlive a replaced input. Detect the nearest
    // visible video-file card independently so an explicit platform failure
    // cannot be masked by the still-mounted compose/cover shell.
    const independentFailureCardState = await page.locator("div, section, article, li").evaluateAll((nodes) => {
      const visible = (node) => {
        if (!node || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return node.isConnected === true && style.display !== "none" && style.visibility !== "hidden" &&
          rect.width > 0 && rect.height > 0;
      };
      const composedDescendantOf = (node, ancestor) => {
        let current = node;
        for (let depth = 0; current && depth < 24; depth += 1) {
          if (current === ancestor) return true;
          const root = current.getRootNode?.();
          current = current.parentElement ?? root?.host ?? null;
        }
        return false;
      };
      const videoFile = /[^\s/\\]{1,160}\.(?:mp4|mov|m4v|avi|webm|flv|mkv|mpeg|mpg|ts)/i;
      const candidates = nodes.filter((node) => {
        const text = String(node.innerText ?? node.textContent ?? "").replace(/\s+/g, " ").trim();
        return visible(node) && text.length > 0 && text.length <= 600 && videoFile.test(text) &&
          /上传失败/.test(text) && /重新上传/.test(text);
      });
      const nearest = candidates.filter((candidate) => !candidates.some((other) =>
        other !== candidate && composedDescendantOf(other, candidate)
      ));
      return { region_count: nearest.length };
    });

    // Upload activity must come from one structurally identified video upload
    // card/progress component. Full-page text is explicitly inadmissible: the
    // creator page permanently renders a help popover containing the words
    // "上传中", which used to keep a completed upload in a false active state.
    const uploadActivityState = await page.locator(
      'div, section, article, li, progress, [role="progressbar"]'
    ).evaluateAll((nodes) => {
      const visible = (node) => {
        if (!node || node.isConnected !== true || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" &&
          style.opacity !== "0" && rect.width > 0 && rect.height > 0;
      };
      const nextAncestor = (node) => {
        if (node?.parentElement) return node.parentElement;
        const root = node?.getRootNode?.();
        return root?.host ?? null;
      };
      const excluded = (node) => {
        let current = node;
        for (let depth = 0; current && depth < 12; depth += 1) {
          const role = String(current.getAttribute?.("role") || "").toLowerCase();
          const classes = String(current.getAttribute?.("class") || current.className || "").split(/\s+/);
          if (role === "tooltip" || classes.includes("semi-popover-content") ||
              classes.some((name) => /^(?:help|helper|tooltip|popover|guide|instruction|tips?)(?:[-_]|$)/i.test(name))) {
            return true;
          }
          current = nextAncestor(current);
        }
        return false;
      };
      const hookText = (node) => [
        node.getAttribute?.("class"), node.getAttribute?.("data-e2e"),
        node.getAttribute?.("data-testid"), node.getAttribute?.("data-role")
      ].map((value) => String(value || "")).join(" ");
      const structuralCard = (node) => /(?:^|[-_\s])(?:video[-_]?(?:upload|card|item)|upload(?:er|ing)?|transcod(?:e|ing)|progress)(?:[-_\s]|$)/i.test(hookText(node));
      const boundToVideo = (node) => {
        const hooks = hookText(node);
        const text = String(node.innerText ?? node.textContent ?? "").replace(/\s+/g, " ").trim();
        if (/(?:^|[-_\s])video(?:[-_\s]|$)/i.test(hooks) ||
            /[^\s/\\]{1,160}\.(?:mp4|mov|m4v|avi|webm|flv|mkv|mpeg|mpg|ts)(?:\s|$)/i.test(text)) {
          return true;
        }
        const descendants = Array.from(node.querySelectorAll?.('video,input[type="file"]') || []);
        return descendants.some((candidate) => {
          if (String(candidate.tagName || "").toUpperCase() === "VIDEO") return true;
          return String(candidate.getAttribute?.("accept") || "").toLowerCase().includes("video");
        });
      };
      const nearestCard = (node) => {
        let current = node;
        for (let depth = 0; current && depth < 10; depth += 1) {
          if (visible(current) && !excluded(current) && structuralCard(current) && boundToVideo(current)) return current;
          current = nextAncestor(current);
        }
        return null;
      };
      const percentValues = (text) => {
        const values = new Set();
        for (const match of String(text || "").matchAll(/(?:^|[^\d])((?:100|[1-9]?\d))\s*[%％](?!\d)/g)) {
          const value = Number(match[1]);
          if (Number.isInteger(value) && value >= 0 && value <= 100) values.add(value);
        }
        return [...values];
      };
      const regions = new Set();
      for (const node of nodes) {
        if (!visible(node) || excluded(node)) continue;
        const text = String(node.innerText ?? node.textContent ?? "").replace(/\s+/g, " ").trim();
        const tag = String(node.tagName || "").toUpperCase();
        const role = String(node.getAttribute?.("role") || "").toLowerCase();
        const progressElement = tag === "PROGRESS" || role === "progressbar";
        const activeStatus = /(?:正在上传|上传中|取消上传)/.test(text) || /转码中|预审中/.test(text);
        const hasPercent = percentValues(text).length > 0;
        if (!progressElement && !activeStatus && !hasPercent) continue;
        const card = nearestCard(node);
        if (card) regions.add(card);
      }
      const regionList = [...regions];
      if (regionList.length !== 1) {
        return { region_count: regionList.length, active: false };
      }
      const region = regionList[0];
      const regionText = String(region.innerText ?? region.textContent ?? "").replace(/\s+/g, " ").trim();
      const descendants = [region, ...Array.from(region.querySelectorAll?.('progress, [role="progressbar"]') || [])]
        .filter((node) => visible(node) && !excluded(node));
      const progressBarVisible = descendants.some((node) =>
        String(node.tagName || "").toUpperCase() === "PROGRESS" ||
        String(node.getAttribute?.("role") || "").toLowerCase() === "progressbar"
      );
      const values = new Set(percentValues(regionText));
      for (const node of descendants) {
        const ariaRaw = node.getAttribute?.("aria-valuenow");
        const ariaValue = ariaRaw === null || ariaRaw === undefined || String(ariaRaw).trim() === ""
          ? null
          : Number(ariaRaw);
        if (Number.isInteger(ariaValue) && ariaValue >= 0 && ariaValue <= 100) values.add(ariaValue);
      }
      const uploading = /(?:正在上传|上传中|取消上传)/.test(regionText);
      const transcoding = /转码中|预审中/.test(regionText);
      const valueList = [...values];
      const signalKind = valueList.length === 1
        ? "UNIQUE_PERCENT"
        : (progressBarVisible ? "PROGRESS_BAR" : ((uploading || transcoding) ? "BOUND_STATUS" : null));
      return {
        region_count: 1,
        active: signalKind !== null,
        signal_kind: signalKind,
        progress_bar_visible: progressBarVisible,
        progress_value_count: valueList.length,
        progress_percent: valueList.length === 1 ? valueList[0] : null,
        bound_status: uploading ? "UPLOADING" : (transcoding ? "TRANSCODING" : null)
      };
    });

    const composeState = await page.locator([
      'input[placeholder*="作品标题"]', 'input[placeholder*="填写标题"]',
      'textarea[placeholder*="作品标题"]', '[contenteditable="true"]',
      'textarea[placeholder*="作品描述"]', 'textarea[placeholder*="视频描述"]'
    ].join(",")).evaluateAll((nodes, needle) => {
      const compact = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
      const visible = (node) => {
        if (!node || node.hidden === true || node.getAttribute?.("aria-hidden") === "true") return false;
        const style = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
        if (style && (style.display === "none" || style.visibility === "hidden")) return false;
        const rects = typeof node.getClientRects === "function" ? node.getClientRects() : null;
        return !rects || rects.length > 0;
      };
      const values = nodes.filter(visible).map((node) => compact(node?.value ?? node?.innerText ?? node?.textContent ?? ""));
      return {
        compose_content_present: values.some((value) => value.length > 0),
        work_marker_in_compose: values.some((value) => value.includes(needle))
      };
    }, workText.trim());

    const [workTextVisible, coverStatePresent, submitStatePresent, loginBlocked, loadingOrErrorVisible,oldDraftPrompt] =
      await Promise.all([
        anyVisibleText(new RegExp(workText.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))),
        anyVisibleText(coverPattern),
        anyVisibleText(submitPattern),
        anyVisibleText(loginPattern),
        anyVisibleText(loadingOrErrorPattern),
        anyVisibleText(/你还有上次未发布的视频[，,]?\s*是否继续编辑[？?]?/)
      ]);

    let currentOperationPage = false;
    try {
      const current = new URL(pageUrl);
      currentOperationPage = current.origin === "https://creator.douyin.com" &&
        ["/creator-micro/content/upload", "/creator-micro/content/post/video"]
          .some((prefix) => current.pathname.startsWith(prefix));
    } catch {}
    const uploadActivityRegionCount = Number.isInteger(uploadActivityState?.region_count) &&
      uploadActivityState.region_count >= 0
      ? uploadActivityState.region_count
      : 0;
    const structuredUploadActive = uploadActivityState?.active === true &&
      uploadActivityRegionCount === 1 && currentOperationPage;
    const uploadActivityStateName = !currentOperationPage
      ? "AMBIGUOUS"
      : structuredUploadActive
        ? "ACTIVE"
        : uploadActivityRegionCount === 0
          ? "INACTIVE"
          : "AMBIGUOUS";
    // Always emit a typed envelope, including the clean inactive state. A
    // missing envelope is itself ambiguous to the adapter and must never be
    // used to infer that an creator-page help copy is upload progress.
    const uploadActivityEvidence = {
      schema_version: "douyin-upload-activity-evidence.v1",
      state: uploadActivityStateName,
      region_count: uploadActivityRegionCount,
      current_operation_page: currentOperationPage,
      help_text_excluded: true,
      ...(structuredUploadActive ? {
        bound_to_current_video_card: true,
        signal_kind: uploadActivityState.signal_kind,
        ...(uploadActivityState.signal_kind === "PROGRESS_BAR"
          ? { progress_bar_visible: true }
          : uploadActivityState.signal_kind === "UNIQUE_PERCENT"
            ? { progress_value_count: 1 }
            : { bound_status: uploadActivityState.bound_status })
      } : {})
    };

    const inputAssociatedFailureCount = videoFileState.upload_failure_region_count;
    const independentFailureCount = Number.isInteger(independentFailureCardState?.region_count)
      ? independentFailureCardState.region_count
      : 0;
    // Both detectors can point at the same card, so do not add their counts.
    // Preserve the larger count so either detector can still surface ambiguity.
    const uploadFailureRegionCount = Math.max(independentFailureCount, inputAssociatedFailureCount);

    return {
      page_url: pageUrl,
      video_file_inputs: videoFileState.video_file_inputs,
      video_files_selected: videoFileState.video_files_selected,
      compose_content_present: composeState.compose_content_present === true,
      cover_state_present: coverStatePresent,
      submit_state_present: submitStatePresent,
      progress_state_present: structuredUploadActive,
      active_upload_state_present: structuredUploadActive,
      upload_progress_percent: structuredUploadActive && uploadActivityState.signal_kind === "UNIQUE_PERCENT"
        ? uploadActivityState.progress_percent
        : null,
      upload_activity_evidence: uploadActivityEvidence,
      work_marker_visible: composeState.work_marker_in_compose === true || workTextVisible,
      old_draft_prompt:oldDraftPrompt,
      empty_uploader_marker: videoFileState.empty_uploader_marker === true,
      upload_failure_visible: uploadFailureRegionCount === 1,
      upload_failure_region_count: uploadFailureRegionCount,
      login_blocked: loginBlocked,
      loading_or_error_visible: loadingOrErrorVisible
    };
  }

  function douyinUploadInspectionState(surface) {
    if (!surface || typeof surface !== "object") return "INCOMPLETE";
    const selectedFiles = Number.isInteger(surface.video_files_selected) && surface.video_files_selected >= 0
      ? surface.video_files_selected
      : null;
    const completeFileList = Number.isInteger(surface.video_file_inputs) && surface.video_file_inputs > 0 &&
      selectedFiles !== null;
    const remoteStateVisible = (selectedFiles ?? 0) > 0 || surface.compose_content_present === true ||
      surface.cover_state_present === true || surface.submit_state_present === true ||
      surface.progress_state_present === true || surface.work_marker_visible === true || surface.old_draft_prompt===true;
    const explicitBlockedState = surface.login_blocked === true || surface.loading_or_error_visible === true;
    const cleanEmptyUploader = completeFileList && selectedFiles === 0 && surface.empty_uploader_marker === true &&
      !remoteStateVisible && !explicitBlockedState;
    if (remoteStateVisible) return "REMOTE_EFFECT_PRESENT";
    if (explicitBlockedState) return "BLOCKED";
    if (cleanEmptyUploader) return "CLEAN_EMPTY";
    return "INCOMPLETE";
  }

  async function waitForDouyinUploadSurface(page, {
    workText,
    timeoutMs = 20_000,
    intervalMs = 1_000
  } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000 ||
        !Number.isInteger(intervalMs) || intervalMs < 50 || intervalMs > 5_000) {
      throw new TypeError("invalid Douyin upload inspection wait");
    }
    const minimumStableSamples = 3;
    const minimumStableSpanMs = 2_000;
    const maxAttempts = Math.floor(timeoutMs / intervalMs) + 1;
    let latest = null;
    const observationStartedAt = performance.now();
    let stableEmptySamples = 0;
    let stableEmptyStartedAt = null;
    let stableEmptySignature = null;
    // This wait is deliberately observation-only.  In particular, it does not
    // click the upload surface or bind a file while the SPA is still painting.
    // A negative result requires three consecutive identical clean samples
    // spanning at least two seconds. Positive remote evidence latches on the
    // first observation and can never be erased by a later empty SPA shell.
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        latest = await inspectDouyinUploadSurface(page, { workText });
      } catch(error) {
        return {
          surface: null,
          outcome: "READ_FAILED",
          readFailure:{stage:'UPLOAD_SURFACE',error_type:['TypeError','ReferenceError','SyntaxError'].includes(error?.name)?error.name:'Error',
            source_locations:[...new Set(String(error?.stack??'').match(/(?:cdp-session|douyin)\.js:\d+:\d+/g)??[])].slice(0,6)},
          samples: attempt,
          stableEmptySamples: 0,
          stableEmptySpanMs: 0
        };
      }
      const state = douyinUploadInspectionState(latest);
      if (state === "REMOTE_EFFECT_PRESENT" || state === "BLOCKED") {
        return {
          surface: latest,
          outcome: state,
          samples: attempt + 1,
          stableEmptySamples,
          stableEmptySpanMs: stableEmptyStartedAt === null ? 0 : Math.floor(performance.now() - stableEmptyStartedAt)
        };
      }
      if (state === "CLEAN_EMPTY") {
        const signature = JSON.stringify([
          latest.page_url, latest.video_file_inputs, latest.video_files_selected,
          latest.compose_content_present, latest.cover_state_present, latest.submit_state_present,
          latest.progress_state_present, latest.work_marker_visible, latest.empty_uploader_marker,
          latest.login_blocked, latest.loading_or_error_visible
        ]);
        if (signature === stableEmptySignature) stableEmptySamples += 1;
        else {
          stableEmptySignature = signature;
          stableEmptySamples = 1;
          stableEmptyStartedAt = performance.now();
        }
        const stableSpanMs = Math.floor(performance.now() - stableEmptyStartedAt);
        if (stableEmptySamples >= minimumStableSamples && stableSpanMs >= minimumStableSpanMs) {
          return {
            surface: latest,
            outcome: "CLEAN_EMPTY_STABLE",
            samples: attempt + 1,
            stableEmptySamples,
            stableEmptySpanMs: stableSpanMs
          };
        }
      } else {
        stableEmptySamples = 0;
        stableEmptyStartedAt = null;
        stableEmptySignature = null;
      }
      if (attempt === maxAttempts - 1) break;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, intervalMs));
    }
    return {
      surface: latest,
      outcome: "TIMEOUT",
      samples: maxAttempts,
      stableEmptySamples,
      stableEmptySpanMs: stableEmptyStartedAt === null ? 0 : Math.floor(performance.now() - stableEmptyStartedAt),
      elapsedMs: Math.floor(performance.now() - observationStartedAt)
    };
  }

  function exactWechatCreateFrameForScreenshot(page) {
    let outer;
    try { outer = new URL(page.url()); } catch { return null; }
    if (outer.href !== "https://channels.weixin.qq.com/platform/post/create") return null;
    let matches;
    try {
      matches = matchingWechatChildFrames(page, {
        expectedName: "content",
        expectedOrigin: "https://channels.weixin.qq.com",
        expectedPath: "/micro/content/post/create"
      });
    } catch {
      return null;
    }
    return matches.length === 1 ? matches[0] : null;
  }

  async function noSensitiveWechatScreenshotSurface(target) {
    const state = await target.evaluate(() => {
      if (!document.body || typeof document.querySelectorAll !== "function") {
        return { readable: false, sensitiveSignal: true, visibleVisualCount: -1 };
      }
      const visible = (node) => {
        if (!node || node.isConnected !== true || node.hidden === true ||
            node.getAttribute?.("aria-hidden") === "true" ||
            typeof node.getBoundingClientRect !== "function") return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0" &&
          rect.width > 0 && rect.height > 0;
      };
      const sensitiveTextPattern = /(?:扫码|登录|二维码|验证码|安全验证|身份验证|风险验证|风控|\bqr(?:[-_\s]*code)?\b|\bcaptcha\b|\bchallenge\b|\brisk(?:[-_\s]+verification)?\b|\bauth(?:entication)?\b|\bverif(?:y|ication)\b|\blog[-_\s]?in\b|\bsign[-_\s]?in\b)/iu;
      const sensitiveAttributePattern = /(?:扫码|登录|二维码|验证码|安全验证|身份验证|风险验证|风控|(?:^|[^a-z0-9])(?:qr(?:code)?|captcha|challenge|risk|login|signin|auth(?:entication)?|verify|verification|password|one[-_\s]?time[-_\s]?code)(?:$|[^a-z0-9]))/iu;
      const bodyText = `${String(document.body.innerText ?? "")} ${String(document.body.textContent ?? "")}`
        .replace(/\s+/g, " ").trim();
      const attributeNames = [
        "id", "class", "role", "aria-label", "aria-describedby", "title", "alt",
        "name", "type", "autocomplete", "data-e2e", "data-testid", "src", "href", "action", "data-url"
      ];
      const allNodes = Array.from(document.querySelectorAll("*"));
      const sensitiveAttribute = allNodes.some((node) => attributeNames.some((name) =>
        sensitiveAttributePattern.test(String(node.getAttribute?.(name) ?? ""))
      ));
      const visibleVisualCount = Array.from(document.querySelectorAll("img,canvas,video")).filter(visible).length;
      return {
        readable: true,
        sensitiveSignal: sensitiveTextPattern.test(bodyText) || sensitiveAttribute,
        visibleVisualCount
      };
    });
    return state?.readable === true && state?.sensitiveSignal === false && state?.visibleVisualCount === 0;
  }

  async function screenshotEvidence(page, label, policyOrOptions = null) {
    if (typeof label !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(label)) {
      throw new TypeError("screenshot label must be a safe kebab-case identifier");
    }
    let policy = null;
    if (typeof policyOrOptions === "string") {
      policy = policyOrOptions;
    } else if (policyOrOptions !== null && policyOrOptions !== undefined) {
      if (typeof policyOrOptions !== "object" || Array.isArray(policyOrOptions) ||
          typeof policyOrOptions.policy !== "string") {
        throw new TypeError("screenshot evidence policy must be a fixed policy string");
      }
      policy = policyOrOptions.policy;
    }
    if (policy !== null && policy !== WECHAT_SCREENSHOT_POLICY) {
      throw new TypeError("unsupported screenshot evidence policy");
    }
    const origin = pageOrigin(page);
    if (origin === "INVALID_ORIGIN" || !ALLOWED_ORIGINS.has(origin)) {
      if (policy === WECHAT_SCREENSHOT_POLICY) return null;
      throw bridgeError("SCREENSHOT_ORIGIN_BLOCKED", "截图页origin不在固定白名单");
    }
    if (policy === WECHAT_SCREENSHOT_POLICY) {
      const inspectedFrame = exactWechatCreateFrameForScreenshot(page);
      if (!inspectedFrame) return null;
      let outerSafe;
      let frameSafe;
      try {
        [outerSafe, frameSafe] = await Promise.all([
          noSensitiveWechatScreenshotSurface(page),
          noSensitiveWechatScreenshotSurface(inspectedFrame)
        ]);
      } catch {
        return null;
      }
      if (!outerSafe || !frameSafe) return null;
      // Re-resolve at the last synchronous boundary before invoking screenshot.
      // A replacement or duplicate frame that appeared during DOM inspection
      // cannot inherit the earlier safe-surface decision.
      if (exactWechatCreateFrameForScreenshot(page) !== inspectedFrame) return null;
    }
    const bytes = await page.screenshot({ type: "png" });
    const result = {
      label,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      observedAt: new Date().toISOString()
    };
    if (screenshotEvidenceRoot === null) return result;
    return { ...result, path: await persistScreenshotEvidence(bytes, label) };
  }

  async function aigcDisclosureState(page) {
    return page.evaluate((controlsCss) => {
      const normalize = (value) => String(value || "").replace(/\s+/g, " ").trim();
      const visible = (node) => {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      };
      const nodes = Array.from(document.querySelectorAll(controlsCss))
        .filter((node) => visible(node) && /(内容由AI生成|AI生成内容|含AI生成内容)/.test(normalize(node.innerText || node.textContent)));
      const applied = nodes.some((node) => {
        const input = node.matches("input") ? node : node.querySelector("input");
        return input?.checked === true || node.getAttribute("aria-checked") === "true" || /(?:checked|selected|active)/i.test(String(node.className || ""));
      });
      return { controlVisible: nodes.length > 0, applied };
    }, aigcControlsCss(page)); // Round 5 (B5): from the map
  }

  async function close() {
    identityClosed = true;
    invalidateBrowserIdentity();
    let firstError = null;
    const ownedPages = [...liveActionPages];
    for (const page of ownedPages) {
      try {
        // A PREPARED compose page is deliberately retained across a
        // Host/plugin restart. Relinquish this session's ownership so a fresh
        // session can adopt the exact persisted target; do not destroy it.
        if (!retainedActionPages.has(page) && alive(page)) {
          await page.close({ runBeforeUnload: false });
        }
        actionPages.delete(page);
        liveActionPages.delete(page);
        retainedActionPages.delete(page);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (managedOpening) await managedOpening.catch(() => {});
    if (managedContext) await managedContext.close();
    if (firstError) throw firstError;
  }

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    endpoint,
    openManagedBrowser,
    managedBrowserConnected: () => !!managedContext?.browser()?.isConnected(),
    verifyPageTarget,
    getPage,
    newInspectionPage,
    refreshInspectionPage,
    closeInspectionPage,
    newActionPage,
    closeActionPage,
    retainActionPage,
    describeActionPage,
    describeExistingDouyinCompose,
    adoptBoundActionPage,
    ownsActionPage: (page) => Boolean(page && actionPages.has(page)),
    navigateActionPage,
    reloadActionPage,
    inspectWechatComposeSurface,
    navigate,
    origin: async ({ page }) => pageOrigin(page),
    getOrigin: async ({ page }) => pageOrigin(page),
    currentUrl: async (page) => page.url(),
    clickText,
    resolveUniqueClickable,
    resolveUniqueTextClickable,
    clickResolvedControl,
    typeText,
    readValue,
    readEditorText,
    readEditorSnapshot,
    uploadFile,
    setFileInput,
    setFrameFileInputFiles,
    setWechatFileInDefaultCdpContext,
    waitForCondition,
    getDefaultFrameContext,
    evaluateDefaultFrame,
    readWechatAppliedCoverResource,
    readDouyinCachedVideoResource,
    prepareKuaishouManagementFilter,
    readBoundActionPage,
    evaluateFrame: evaluateDefaultFrame,
    hoverWechatManagementVisibility,
    openWechatManagementVisibility,
    inspectDouyinExistingDraft,
    prepareDouyinManagementFilter,
    managementRows,
    kuaishouManagementRows,
    pagesForOrigin,
    findFileInput,
    evaluate,
    inspectDouyinUploadSurface,
    waitForDouyinUploadSurface,
    screenshotEvidence,
    aigcDisclosureState,
    pause,
    wait: pause,
    visibleText,
    isConnected: async () => (await browser()).isConnected(),
    failurePage,
    failureClosedPage,
    // Close only still-owned action pages. This adapter attaches to the user's
    // dedicated logged-in Chrome and must never terminate it.
    close
  };
}

export const CDP_ENDPOINT = FIXED_ENDPOINT;
export const PLATFORM_ORIGIN_ALLOWLIST = Object.freeze([...ALLOWED_ORIGINS]);
