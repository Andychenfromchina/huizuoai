import { isDeepStrictEqual } from 'node:util';
import { sameIdentity } from './same-identity.js';
import { validProductionRecord } from './production-record.js';
import { isAbsolute } from 'node:path';
import { DeliveryResultError, createDeliveryFileAccess } from "./files.js";
import { deliveryProjectionRecordFromEvent, validContentBinding, isUnverifiedCover } from "./projection.js";
import { validVideoIdentity } from "./video-identity.js";

export const DELIVERY_META_KIND = "baishang.delivery-result.v1";
export const TOOL_NAME = "delivery_result";

// Keep the report's publication binding attached to issued file grants.
function reportAccess(access, reportAuthority) {
  if (!reportAuthority) return access;
  return { ...access, workspaceRoot: reportAuthority.workspaceRoot ?? access.workspaceRoot,
    check() { access.check(); reportAuthority.check?.(); },
    async assertCurrent() {
      await access.assertCurrent();
      await reportAuthority.assertCurrent();
      access.check();
    }
  };
}

const requiredStrings = (...names) => Object.fromEntries(names.map((name) => [name, { type: "string" }]));

const platformProperties = requiredStrings("name", "status", "account", "observed_at", "detail");
const platformSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...platformProperties,
    account_id: { oneOf: [{ type: "string" }, { type: "null" }] },
    account_nickname: { oneOf: [{ type: "string" }, { type: "null" }] },
    published_at: { oneOf: [{ type: "string" }, { type: "null" }] },
    submitted_video_sha256: { type: "string" },
    cover: {
      type: "object", additionalProperties: false,
      properties: { ...requiredStrings("status", "reason"), evidence_ref: { type: "null" } },
      required: ["status", "reason", "evidence_ref"]
    }
  },
  required: Object.keys(platformProperties)
};

const outputFileProperties = {
  ...requiredStrings("label", "path", "name", "kind", "sha256", "mime", "icon", "token"),
  size: { type: "integer" },
  mtimeMs: { type: "integer" }
  ,identity: {type:'object',additionalProperties:false,properties:requiredStrings('dev','ino','size','mtimeNs','ctimeNs','mode','uid','nlink'),required:['dev','ino','size','mtimeNs','ctimeNs']}
};
const outputFileSchema = {
  type: "object",
  additionalProperties: false,
  properties: outputFileProperties,
  required: Object.keys(outputFileProperties).filter(key=>key!=='identity')
};

const outputProperties = {
  ...requiredStrings("schema_version", "source_input_path", "source_input_sha256", "headline", "summary", "status"),
  platforms: { type: "array", items: platformSchema },
  files: { type: "array", items: outputFileSchema }
};
const videoIdentitySchema = {
  // rc.2 enforces only its declared JSON Schema subset. Exact object shapes
  // make these three branches disjoint; value bounds and cross-field equality
  // remain enforced by the pinned validator and validVideoIdentity below.
  oneOf: [
    { type: "null" },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...requiredStrings("id", "source_sha256", "date"),
        duration_seconds: { type: "integer", description: "Whole seconds, 1..604800; validated by the pinned validator." }
      },
      required: ["id", "source_sha256", "date", "duration_seconds"]
    },
    {
      type: "object",
      additionalProperties: false,
      properties: {
        ...requiredStrings("id", "source_sha256", "date", "video_sha256"),
        duration_seconds: { type: "integer", description: "Final edited whole seconds, 1..604800; not original-video duration." },
        sequence: { type: "integer", description: "1..999999. Sequence 1 has no suffix; otherwise id ends in the same -sequence. Validated before registration." }
      },
      required: ["id", "source_sha256", "date", "duration_seconds", "video_sha256", "sequence"]
    }
  ]
};

function exactInput(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new DeliveryResultError("INVALID_TOOL_INPUT", "delivery_result 输入必须是对象");
  }
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== "inputPath" || typeof args.inputPath !== "string") {
    throw new DeliveryResultError("INVALID_TOOL_INPUT", "delivery_result 只允许字符串字段 inputPath");
  }
  return args.inputPath;
}

function deliveryRecord(payload, files) {
  if (Object.hasOwn(payload, "video_identity") && payload.video_identity !== null
      && !validVideoIdentity(payload.video_identity)) {
    throw new DeliveryResultError("VALIDATOR_SCHEMA_MISMATCH", "video_identity 编号、日期、SHA、时长或序号无效");
  }
  if (!validContentBinding(payload)) throw new DeliveryResultError("CONTENT_BINDING_MISMATCH", "交付内容绑定无效");
  return {
    schema_version: payload.schema_version,
    source_input_path: payload.source_input_path,
    source_input_sha256: payload.source_input_sha256,
    headline: payload.headline,
    summary: payload.summary,
    status: payload.status,
    ...(typeof payload.task_id === "string" ? {task_id:payload.task_id} : {}),
    ...(Object.hasOwn(payload, "video_identity") ? { video_identity: payload.video_identity } : {}),
    ...(Object.hasOwn(payload, "content") ? { content: payload.content } : {}),
    ...(payload.publication_observations ? {publication_observations:payload.publication_observations} : {}),
    platforms: payload.platforms,
    files: files.map((file) => ({
      label: file.label,
      path: file.relativePath,
      name: file.name,
      kind: file.kind,
      sha256: file.sha256,
      mime: file.mime,
      icon: file.icon,
      size: file.size,
      mtimeMs: file.mtimeMs,
      ...(file.identity === undefined ? {} : {identity:file.identity}),
      token: file.token
    }))
  };
}

// Latest Host publication observations may advance while the validated original report stays identical.
function recordIdentity({ seq, files, platforms, publication_observations, ...record }, previous = null) {
  return {
    ...record,
    platforms: platforms.map(platform => {
      const old = previous?.platforms.find(item => item.name === platform.name);
      // A pinned revalidation may add only the safe default to pre-cover history.
      // Every other field, and cover on new records, still compares exactly.
      if (old && !Object.hasOwn(old, "cover") && isUnverifiedCover(platform.cover)) {
        const { cover, ...legacy } = platform;
        return legacy;
      }
      return platform;
    }),
    files: files.map(({ token, mtimeMs, ...file }) => {
      const old=previous?.files.find(item=>item.path===file.path);
      if(old && old.identity===undefined){const {identity,...legacy}=file;return legacy;}
      return file;
    })
  };
}

// Restore only a genuine result in its owning Session. The browser never supplies
// a cwd, report path, report hash, or file list for this operation.
export function createDeliveryResultRefresher(registry, validateDeliveryInput, readEvent, {captureAuthority,pathPolicy}={}) {
  const {resolveDeliveryFile,sha256File} = createDeliveryFileAccess(pathPolicy);
  return async ({ sessionId, seq }, signal) => {
    if(typeof captureAuthority!=='function')throw new DeliveryResultError('AUTHORITY_REQUIRED','交付恢复需要当前会员授权',403);
    const authority=captureAuthority(signal);
    signal?.throwIfAborted();
    let source;
    try {
      source = await readEvent({ sessionId, seq, before: 0, after: 0 }, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (["SESSION_QUERY_SESSION_NOT_FOUND", "SESSION_QUERY_EVENT_NOT_FOUND"].includes(error?.code)) {
        throw new DeliveryResultError("DELIVERY_RECORD_NOT_FOUND", "原会话或交付事件已不存在", 404);
      }
      throw error;
    }
    signal?.throwIfAborted();
    authority.check();
    const previous = deliveryProjectionRecordFromEvent(source?.target);
    if (!previous || previous.seq !== seq || source.session?.id !== sessionId ||
        !Number.isSafeInteger(source.inheritedEventCount) || source.inheritedEventCount < 0 ||
        seq < source.inheritedEventCount) {
      throw new DeliveryResultError("DELIVERY_RECORD_NOT_OWNED", "请在生成此交付结果的原会话中恢复文件", 409);
    }
    const access=await authority.forRecord(source.session,previous);
    await access.assertCurrent();
    if (validProductionRecord(previous)) {
      const files = [];
      for (const file of previous.files) {
        signal?.throwIfAborted();
        const actual = await resolveDeliveryFile(access.workspaceRoot??source.session.cwd, file.path, file.kind, file.label);
        await access.assertCurrent();
        const sha256 = await sha256File(actual.realPath);
        await access.assertCurrent();
        if (sha256 !== file.sha256) throw new DeliveryResultError('DELIVERY_RECORD_CHANGED', '交付文件内容已改变', 409);
        files.push({...actual, sha256});
      }
      signal?.throwIfAborted();
      await access.assertCurrent();
      return {...previous, files:registry.registerMany(files,access).map(file=>({label:file.label,path:file.relativePath,
        name:file.name,kind:file.kind,sha256:file.sha256,mime:file.mime,icon:file.icon,size:file.size,
        mtimeMs:file.mtimeMs,...(file.identity===undefined?{}:{identity:file.identity}),token:file.token})), seq};
    }
    const { payload, files, reportAuthority } = await validateDeliveryInput(
      source.session.cwd, previous.source_input_path,
      { signal, authorizeReport: (report,root) => authority.forReport(source.session, report,root) }
    );
    const validatedAccess = reportAccess(access, reportAuthority);
    await validatedAccess.assertCurrent();
    if(files.some(file=>!isAbsolute(file.relativePath)&&file.cwdReal!==(validatedAccess.workspaceRoot??source.session.cwd)))throw new DeliveryResultError('DELIVERY_WORKSPACE_MISMATCH','交付文件与原任务授权工作区不一致',403);
    signal?.throwIfAborted();
    const current = deliveryRecord(payload, files);
    if (!sameIdentity(recordIdentity(current, previous),recordIdentity(previous))) {
      throw new DeliveryResultError("DELIVERY_RECORD_CHANGED", "原交付报告或文件身份已改变，请重新生成交付结果", 409);
    }
    // No await may separate the final cancellation check from registration.
    signal?.throwIfAborted();
    return { ...deliveryRecord(payload, registry.registerMany(files,validatedAccess)), seq };
  };
}

export function createDeliveryResultTool(registry, validateDeliveryInput, prepareDeliveryInput = null, {captureAuthority}={}) {
  if (typeof validateDeliveryInput !== "function") {
    throw new TypeError("delivery_result requires a fixed validator runner");
  }
  return {
    name: TOOL_NAME,
    description: (prepareDeliveryInput ? "Host prepares a new immutable run report before validation. No trusted capture-date authority is connected: supplied video identity is omitted, a NUMBERING_NOT_APPLICABLE receipt records the blocked numbering capability, and original reports remain unchanged. " : "") + "Validate and register an existing local delivery report. inputPath is a canonical absolute path, or a canonical path relative to the session cwd. Absolute reports resolve relative artifact paths against the report directory; relative reports retain the session cwd base. Do not guess another directory or infer a missing task/work identity. The pinned validator derives status and files. Video PASS requires a structured baishang-video-content-qc.v1 report binding the final video SHA and actual subtitle SHA; technical PASS cannot imply subtitle sync PASS. Multiple different videos require final_video_sha256 to identify the local final. For SUBMITTED/UNDER_REVIEW, or UNKNOWN/VERIFICATION_BLOCKED retaining an original submission, use the original Host receipt path/SHA and submission.intent_id. submission.package_id (default task_id) must match the receipt and manifest; the originally submitted video must remain a separate verified artifact. Missing receipt history is not proof of NOT_SUBMITTED. Status-read evidence additionally uses submission.direct_receipt {path,sha256} for the existing Host task association. Populate these from existing receipts, never ask the user for another approval or invent evidence. Cover acceptance is derived by the pinned validator, not report/tool input. The current publisher has no trusted final-cover comparison receipt, so each platform remains NOT_VERIFIED; publication success, compose previews and thumbnails cannot establish a correct final cover. publishReceiptRoot is Host configuration, not report/tool input. next_steps is Markdown report input only; [] means no next step. A BLOCKED summary retains the task stop reason without claiming publication.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        inputPath: {
          type: "string",
          description: "Canonical absolute or session-cwd-relative path to a baishang-delivery-report.v1 JSON file. An absolute report uses its own directory as the base for relative artifact paths."
        }
      },
      required: ["inputPath"]
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { ...outputProperties, publication_observations:{
          type:'array',items:{type:'object',additionalProperties:false,properties:requiredStrings('platform','text'),required:['platform','text']}
        }, task_id: {type:"string"}, video_identity: videoIdentitySchema, content: {
          type: "object", additionalProperties: false,
          properties: { ...requiredStrings("version", "video_sha256", "qc_status", "technical_status", "subtitle_sync_status"),
            subtitle_sha256: { oneOf: [{ type: "string" }, { type: "null" }] } },
          required: ["version", "video_sha256", "subtitle_sha256", "qc_status", "technical_status", "subtitle_sync_status"]
        } },
        required: Object.keys(outputProperties)
      },
      render: (_args, value) => [{
        type: "text",
        text: `Pinned validator accepted ${value.source_input_path} and registered ${value.files.length} verified delivery file${value.files.length === 1 ? "" : "s"}. The delivery card is the authoritative presentation for this tool result.`
      }],
      presentationMeta: (_args, value) => ({
        kind: DELIVERY_META_KIND,
        record: value
      })
    },
    async execute(args, exec) {
      if (!exec.agent) throw new Error("delivery_result requires an owning agent session");
      if(typeof captureAuthority!=='function')throw new DeliveryResultError('AUTHORITY_REQUIRED','交付需要当前会员授权',403);
      const authority=captureAuthority(exec.agent.session.id);
      const inputPath = exactInput(args);
      const cwd = exec.agent.session.header.cwd;
      const { payload, files, reportAuthority } = await (prepareDeliveryInput ?? validateDeliveryInput)(cwd, inputPath,
        { signal: exec.signal, authorizeReport: (report,root) => authority.forReport(exec.agent.session.header, report,root) });
      authority.check();
      deliveryRecord(payload, files);
      exec.signal?.throwIfAborted();
      const access=reportAccess(await authority.forRecord(exec.agent.session.header,payload),reportAuthority);
      await access.assertCurrent();
      if(files.some(file=>!isAbsolute(file.relativePath)&&file.cwdReal!==(access.workspaceRoot??cwd)))throw new DeliveryResultError('DELIVERY_WORKSPACE_MISMATCH','交付文件与原任务授权工作区不一致',403);
      exec.signal?.throwIfAborted();
      return deliveryRecord(payload, registry.registerMany(files,access));
    },
    presentCall: (args) => {
      const inputPath = typeof args?.inputPath === "string" ? args.inputPath : undefined;
      return {
        card: "generic",
        title: prepareDeliveryInput ? "Prepare and validate delivery report" : "Validate delivery report",
        kind: prepareDeliveryInput ? "write" : "read",
        rawInput: { inputPath },
        locations: inputPath ? [{ path: inputPath }] : []
      };
    }
  };
}

// Commands use the session's normal command/run and command/done events. Rendering
// a saved edit does not need a model turn. Publication consumes the new receipt.
export function createProofreadCommand(works) {
  return { name:'proofread-video', description:'制作视频卡中已保存的修正',
    recordInput(rawInput) {
      try {
        const { request, publish, focusId, displayId } = JSON.parse(rawInput);
        if (!['repair', 'reviseSubtitle'].includes(request?.action) || !request.operationId
          || typeof publish !== 'boolean' || !Number.isSafeInteger(request.version)
          || typeof focusId !== 'string' || !/^[a-f\d-]{36}$/i.test(focusId)) return;
        return JSON.stringify({ focusId, version: request.version, publish,
          ...(typeof displayId === 'string' && /^\d{12}$/.test(displayId) ? { displayId } : {}) });
      } catch { return; }
    },
    async handler({agent,commandId,rawInput,signal}) {
      // The command registry mints commandId for this user invocation. Neither
      // model tool calls nor saved request fields can provide its admission time.
      const proofreadStartedAt=typeof commandId==='string'&&commandId.length?Date.now():undefined;
      if(!rawInput.trim())return {kind:'error',text:'请从视频卡校对页开始制作。'};
      const {request,publish}=JSON.parse(rawInput);
      if(!['repair','reviseSubtitle'].includes(request?.action)||typeof publish!=='boolean'||!request.operationId)
        throw new Error('INVALID_REQUEST');
      const {workId,version,ownerEpoch,operationId}=request;
      const caller={sessionId:agent.session.id};
      const source=await works.call({action:'sourceConversation',workId,version,ownerEpoch},caller,signal);
      if(source.ownerEpoch!==ownerEpoch||source.sourceConversation?.status!=='available'||source.sourceConversation.sessionId!==caller.sessionId)
        throw new Error('SOURCE_BINDING_INVALID');
      const original=await works.getBoundExecution(workId,version,caller,signal);
      if(original.task.sessionId!==caller.sessionId)throw new Error('SOURCE_BINDING_INVALID');
      const detail=await works.call({action:'detail',projection:'basic',workId,version,ownerEpoch},caller,signal);
      const operations=detail.work?.identities.workOperations;
      if(!Array.isArray(operations)||detail.work.selectedVersion!==version)throw new Error('OPERATION_HISTORY_UNAVAILABLE');
      const previous=operations.find(op=>op.operationId===operationId);
      const {ownerEpoch:_epoch,...fields}=request;
      if(previous&&!isDeepStrictEqual(previous.request,fields))throw new Error('OPERATION_CONFLICT');
      if(operations.some(op=>op.baseVersion===version&&op.operationId!==operationId&&!['COMPLETED','FAILED'].includes(op.status))
          ||detail.work.versions.some(v=>v.version>version&&!['COMPLETED','FAILED'].includes(v.status)&&!operations.some(op=>op.resultVersion===v.version)))
        throw new Error('OPERATION_HISTORY_UNCERTAIN');
      // Previously observed operations must recover their receipt. On first
      // admission the renderer also checks the durable operation before work.
      const {result:receipt}=await works.call(previous?{...request,recoveryOnly:true}:request,caller,signal,{proofreadStartedAt});
      if(receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.session_id!==caller.sessionId
        ||receipt.task_id!==original.task.taskId||receipt.work_id!==workId||receipt.operation_id!==operationId
        ||receipt.redo_of_version!==version||!Number.isSafeInteger(receipt.version)||receipt.version<=version||!receipt.display_id)
        throw new Error('RECEIPT_MISMATCH');
      const bindings=publish?(original.identities.publications??[]):[];
      // Only a single original publication intent with one known account per
      // platform can supply targets. Cover targets are independent.
      const known=bindings.length>0&&new Set(bindings.map(b=>b.rootIntentId)).size===1
        &&bindings.every(b=>b.rootIntentId&&b.account&&['douyin','wechat_channels','kuaishou'].includes(b.platform)
          &&bindings.every(other=>other.platform!==b.platform||other.account===b.account));
      const platforms=known?[...new Set(bindings.map(b=>b.platform))]:[];
      return {kind:'success',text:JSON.stringify({workId,version:receipt.version,baseVersion:version,displayId:receipt.display_id,
        sessionId:caller.sessionId,ownerKey:source.ownerKey,operationId,status:'COMPLETED',platforms,
        publication:publish?(known?'READY':'SELECT_PLATFORMS'):'NONE'})};
    }};
}
