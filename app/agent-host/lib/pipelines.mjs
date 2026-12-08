import { isOriginalTaskContinuation, requestsAnotherGeneration } from '../../input/packages/dsh-delivery-results/lib/task-language.js';
import { channel } from 'node:diagnostics_channel';
import {currentQuoteEstimate,characterBindings} from '../../input/packages/dsh-ark-generation/lib/executor.js';
import {readPreparationFile,resolveHumanGenerationPresentation,resolveHumanGenerationResolution,resolveHumanGenerationRatio,resolveHumanGenerationModel,resolveHumanGenerationDuration} from '../../input/packages/dsh-ark-generation/lib/prepare.js';
// AG-01 — Host pipelines: the model states intent, the Host runs the exact sequence and resumes it.
//
//   produce_video     read → ensureTask → source hash → (subtitle draft) → render → [publish]   (editing PRD rules)
//   seedance_generate prepare → quote-only or original-request submit → original status
//   publish           per platform: direct (new) | resume (bound page) | status read (may have submitted)
//   task_status       read-only: the Host record, plus optional read-only platform status
//
// Every step is a sub-call through the harness's own tool pipeline (ctx.tools.execute with the employee agent and
// parent = this call), so the guard, the AG-02 error shape, the AG-03 record and each tool's own checks (turn
// binding, single-use paid approval, publish confirm card, copy limits) apply exactly as for a model call.
// Pipeline state lives in the AG-03 task record (<userData>/agent-host/task-records/<session>.json). A step is
// written as STARTED before its sub-call and DONE/FAILED after, so after a crash or restart the pipeline knows which
// write may have happened and never repeats it:
//   - a render that may have run is looked up (new version present?) before anything is rendered again;
//   - a paid execute that may have run is only ever queried (ark_generation_complete), never re-executed;
//   - a publish platform that may have submitted is only ever status-read;
//   - an approval, upload or submit that is DONE is never asked for again.
// Safety stays where it is today (KICKOFF-C rule 3): the pipeline never confirms a publish card, never invents an
// approval, and passes confirmationId / planApproval only when current Host-confirmed dialogue supplies them.
import { setTimeout as delay } from 'node:timers/promises';
import { matchCharacterSelector } from "../../input/packages/dsh-character-settings/lib/role-store.js";
import { postprocessIntent, continuationIntent, continuationMessage, newTaskIntent, pipelineLineage, sameIdentity, classifyTaskInstruction, TASK_INSTRUCTION } from './same-task.mjs';
import { claimedScheduleMessage } from '../../input/packages/dsh-delivery-results/lib/schedule-task-source.js';
import { isDirectHumanSource } from '../../input/packages/dsh-platform-publish/lib/publish-task-dialogue-authority.js';
import { characterPersona, createArkSessionAuthority, readArkTaskSource, readArkTaskIntent, withRunReportRegeneration } from "../../input/packages/dsh-ark-generation/lib/tools.js";
import { compileSeedanceInput, seedanceCharacters, seedanceSelection, SEEDANCE_ERROR_FIELDS } from './seedance-input.mjs';
import { batchReadinessRoles, splitSelectionGoal, SOURCE_BATCH } from './plan-limits.mjs';
import { taskSettingsAdaptations, requiredEditCapabilities, effectiveEditRequest, requiredGenerationCapabilities } from './task-settings.mjs';
// R69 / UR-10 (C §3.4): every size fit of a pipeline is one record { subject, kind, reasons, from, to } for the run
// report (chat D's filled.adaptations); one record per subject, the latest wins.
// R69 / UR-10: input bounds that are not member-facing size limits. A path keeps the platform path limit; a model goal
// and a role list are accepted and fitted (split goal, readiness batches of 8).
const MAX_PATH_CHARS=4096,SELECTION_GOAL_INPUT_MAX=65536,MAX_ROLE_NAMES=64;
// The model may return a longer phrase despite the prompt. Fit valid copy before it is frozen.
function fitGeneratedCoverSubtitle(value) {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(value)) return value;
  const chars = Array.from(value);
  if (chars.length <= 10 || chars.length > 4096) return value;
  return Array.from(value.trim()).slice(0,10).join('').trimEnd();
}
function notePlanAdaptation(p,record){
  if(!p?.data)return;
  const list=(p.data.planAdaptations??=[]),at=list.findIndex(x=>x.subject===record.subject);
  if(at>=0)list[at]=record;else list.push(record);
}
import { applyResult, taskExecutionReport, localRecoveryDecision, originalQueryDecision, generationProgressPhase, markTaskStopped, captureTaskRun, taskRunOrigin, taskRunReport, linkTaskRunPublication, taskReportVersion, stepOutcomes } from './task-record.mjs';
import { buildTaskSettingsSnapshot, verifyTaskSettingsSnapshot, createTaskSettingsScope, generationPlanFrom, roleRevision, captureTaskExecution, regenerationTaskSettingsSnapshot, taskExecutionFor, assertTaskExecutionCurrent, resolveTaskPublication, sha256 as settingsHash, LOCAL_MATERIALS_NAMESPACE } from './task-settings.mjs';
import { readRunReport as storedRunReport, setRunReportActive } from './run-report-facts.mjs';
import { executeNestedTool } from './tool-batch.mjs';
import { validate } from './schema-check.mjs';
import { readBound } from '../../input/packages/dsh-media-runtime-darwin-arm64/lib/resolve.mjs';
import { parseStrict } from '../../input/packages/dsh-media-runtime-darwin-arm64/lib/strict-json.mjs';
import { validateRunReport } from './run-report.mjs';
import { chatCancellationScope } from '../../input/packages/dsh-platform-publish/lib/chat-cancellation.js';
import { isHumanPublishTask, platformsNamedByUser, productionPublishPlatforms, publishConsentDecision, intentionalRepublishPlatforms } from '../../input/packages/dsh-platform-publish/lib/publish-consent.js';
import {readWorkCardDraft,readTitleEdit} from '../../input/packages/dsh-platform-publish/lib/host-manifest.js';
import { PLATFORMS } from '../../input/packages/dsh-platform-publish/lib/platform-registry.js';
import { taskClauses } from '../../input/packages/dsh-delivery-results/lib/task-language.js';
import { uncertainStatusRead, provenUnsubmittedState } from '../../input/packages/dsh-platform-publish/lib/publish-task-state.js';
import { localExecutionFailure, errorContext, r6Cause, INGEST_HINTS } from './tool-errors.mjs';
import { perSourceSupported, newMultiSource, notePage, buildComposition, sourcesView, MAX_SOURCES } from './multi-source.mjs';
import { validateGenerationStatus } from '../../input/packages/dsh-delivery-results/lib/generation-status.js';
import { validateSelectionPlan, digest as workStoreDigest } from '../../input/packages/dsh-delivery-results/lib/work-store.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const serviceIdentity = value => value?.[Symbol.for('cordis.original')] ?? value;
const LOCAL_PROCESSING_FAILURES = new Set(['RENDER_TIMEOUT', 'ASR_TIMESTAMPS_INVALID']);
import { mediaHoldForPlatform, publicationQualityInstructions } from './publication-media-quality.mjs';
import { CHOICE_SCHEMA, validateChoices, isDefaultChoice, choiceDigest, freezeChoice, manifestWithModes, modesFileName, modeOf, loadPublishModeLib } from './publication-modes.mjs';


export function subtitleTrackCues(tracks) {
  const fail=()=>{throw Object.assign(new Error('INVALID_SUBTITLE_TRACKS'),{code:'INVALID_SUBTITLE_TRACKS'});};
  if(!Array.isArray(tracks)||!tracks.length||tracks.length>8)fail();
  const ids=new Set(),boundaries=new Set(),rows=[];let total=0;
  for(const track of tracks){
    if(!track||Object.keys(track).some(k=>!['id','layout','cues'].includes(k))||typeof track.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(track.id)||ids.has(track.id)||!track.layout||typeof track.layout!=='object'||Array.isArray(track.layout)||!Array.isArray(track.cues)||!track.cues.length)fail();
    ids.add(track.id);let end=0;const row=[];rows.push({cues:row,index:0});
    for(const cue of track.cues){
      if(!cue||Object.keys(cue).some(k=>!['text','start','end'].includes(k))||typeof cue.text!=='string'||!cue.text.trim()||cue.text.length>4096||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(cue.text)||!Number.isFinite(cue.start)||!Number.isFinite(cue.end)||cue.start<end||cue.end<=cue.start)fail();
      end=cue.end;boundaries.add(cue.start);boundaries.add(cue.end);row.push({...cue,trackId:track.id,layout:structuredClone(track.layout)});if(++total>10000)fail();
    }
  }
  const times=[...boundaries].sort((a,b)=>a-b),cues=[];
  for(let i=0;i<times.length-1;i++){
    const start=times[i],end=times[i+1],layers=[];
    for(const row of rows){while(row.index<row.cues.length&&row.cues[row.index].end<=start)row.index++;const cue=row.cues[row.index];if(cue&&cue.start<=start&&cue.end>=end){const {text,trackId,layout}=cue;layers.push({text,trackId,layout});}}
    if(layers.length){const text=layers.map(l=>l.text).join('\n');if(text.length>4096||cues.length>=10000)fail();cues.push({text,start,end,layers});}
  }
  return cues;
}

export const PIPELINE_SCHEMA = 'huizuo-pipeline.v1';
const PF_CN = { douyin: '抖音', wechat_channels: '视频号', kuaishou: '快手' };
const DONE_STATES = /^(SUBMITTED|SUBMITTED_PROCESSING|SUBMITTED_UNDER_REVIEW|SUBMITTED_PRESENT|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED)$/;
const MAYBE_SUBMITTED = /^(UNKNOWN|UNKNOWN_AFTER_SUBMIT|SUBMIT_CLICKED|SUBMIT_UNCERTAIN)$/;
// A management read that shows the work's own row proves presence, whatever the submit receipt said. Presence is kept
// beside the receipt, the review status and the public visibility; a later weaker read never erases an earlier one.
const PRESENCE_RANK = Object.freeze({ SUBMITTED_PRESENT: 1, SUBMITTED_PROCESSING: 2, SUBMITTED_UNDER_REVIEW: 3, PUBLISHED_VERIFIED: 4 });
function managementPresenceOf(receipt, evidence) {
  if (!receipt || !evidence || !Object.hasOwn(PRESENCE_RANK, receipt.status)) return null;
  const observedAt = typeof receipt.observed_at === 'string' && Number.isFinite(Date.parse(receipt.observed_at)) ? receipt.observed_at : null;
  return { status: receipt.status, observed_at: observedAt };
}
const RESUMABLE = /^(LOGIN_REQUIRED|FILE_BOUND|FILE_SELECTED|UPLOADED|COVERS_APPLIED|FORM_FILLED|PREPARED|UPLOADING)$/;
const textOf = content => (Array.isArray(content) ? content : []).filter(b => b?.type === 'text').map(b => b.text).join('');
const parse = t => { try { return JSON.parse(t); } catch { return undefined; } };
const digest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const fullDigest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const PUBLISH_BINDING_SCHEMA = { type: 'string', pattern: '^[0-9a-f]{64}$', description: '可选的原 publish/task_status 返回的 publishBinding.revision；省略时 Host 核对已有发布记录，传入时须与当前记录一致。' };
const now = () => new Date().toISOString();
/** Parameter schemas (JSON Schema subset accepted by the harness). Kept short: they are in every model call. */
const S = {
  str: (description, extra = {}) => ({ type: 'string', description, ...extra }),
  platforms: { type: 'array', items: { type: 'string', enum: PLATFORMS }, description: '只填用户明确说过的平台；没说就不要填。' },
};
const platformCopyFields = (lead, titleMinimum = 1) => ({type:'object',additionalProperties:false,properties:{
  title:S.str('本平台发布标题，依据最终保留内容；不是占位标题。',{minLength:titleMinimum,maxLength:4096}),
  description:S.str('本平台独立正文，可含换行和话题；保留用户明确文案。',{minLength:1,maxLength:16000}),
  ...(lead?{lead:S.str('抖音引导语，未使用可省略。',{minLength:1,maxLength:4096})}:{})},required:['title','description']});
const PLATFORM_COPY_SCHEMA = {type:'object',additionalProperties:false,minProperties:1,
  properties:{douyin:platformCopyFields(true),wechat_channels:platformCopyFields(false),kuaishou:platformCopyFields(false)},
  description:'主模型根据本片实际内容逐平台拟定发布文案；无需另问用户写文案。视频号短标题至少6个可见字符，上限折合16个汉字（两个半角英数字或空格计一个汉字），不含标点，可用空格分隔，正文可保留标点。标题与正文分别填写，不以作品名代正文、不生成路径。produce_video 修订原作品文案时仅传要替换的平台完整项，配 newVersion/redoOfVersion；保留其它平台文案、视频、封面文案、选帧和样式。选段后才确定的文案放 selectionPlan.platformCopy，与同次成片一并写出。'};
// Empty WeChat copy can reach the mixed-task repair path. The Engine validates the native task scope.
const PRODUCE_COPY_SCHEMA = {...PLATFORM_COPY_SCHEMA,properties:{...PLATFORM_COPY_SCHEMA.properties,wechat_channels:platformCopyFields(false,0)}};
export const TOOL_DEFS = {
  produce_video: {
    description: '普通素材剪辑及已完成作品的字幕、封面修订（Host 按顺序执行并可续接）。原生成视频的后期尚未完成时，先用 seedance_generate 的原 jobPath 承接已有准备，再按返回的 selection 上下文用本工具 selectionPlan 续作：按内容选段用selectionGoal先取带时间转写，读完全部分页后由主模型以selectionPlan续接（只传计划）；给原素材路径和标题即可，Host 读取设置、建任务、核对素材、出新版本；给 platforms 时出片后直接进入发布（发布由当前对话确认、有效的记住授权和撤销状态约束）。明确改版须用newVersion=true或redoOfVersion指定历史版；仅传新的editing设置或outputDirectory不构成继承理由。可配subtitleFontPx/subtitleRatio，covers=[]关闭封面，outputDirectory指定输出目录；只改字幕错字：subtitleFixes；字幕删句、补句、合并或调时间：subtitleCues传完整替换序列（原素材秒数）；只截取片段：trim。中断或重启后再调用即从断点继续：相同剪辑请求沿用原版本，不同要求自动创建新版本；UNKNOWN 先核对原操作，确认原写入已结束且原任务允许恢复后再继续。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      source: S.str('原素材绝对路径或相对当前会话工作目录的路径；新任务首次绑定后沿原路径续接。'),
      sourceFolder: S.str('素材文件夹名或绝对路径；相对路径按本次任务绑定的素材根解析；缺省素材根为用户 Downloads，设置不可用时不猜工作目录。同名MP4与LRF取MP4原片；按人设剪辑时多个素材一并按人设选段，否则多个素材时请用户指定。不能与source同时使用。',{minLength:1,maxLength:1024}),
      roles: {type:'array',minItems:1,maxItems:8,items:{type:'string',minLength:1,maxLength:128},description:'按这些已保存角色的人设选段剪辑（角色真实名称或别名）；Host只读角色人设，不需要生成配置或凭据。'},
      title: S.str('依据本片实际主题拟定的封面主标题/作品标题，不用“视频”等通用占位；封面主标题不超过6个字（标点不计，如“今年能赚到钱的不到一成”写成“仅一成能赚钱”），完整意思放进封面副标题或平台文案；用户明确给定的原文照用；最多4096个Unicode字符，仅允许LF换行。'),
      coverSubtitle: S.str('依据本片内容写一句与主标题互补的短语，最多10个Unicode字符，标点及换行均计数；仅允许LF换行，沿用冻结样式。', {minLength:1,maxLength:4096}),
      coverFrameSeconds: {type:'number',minimum:0,description:'已查看的封面取帧秒数：普通制作按原素材，拼接按组合源，只改封面按已有成片；0是首帧。剪辑会映射源秒数，被删或重复映射的帧会拒绝；坐标有效不等于人物或画质验收。'},
      platforms: {...S.platforms,description:"用户明确要求本次制作后发布到哪些平台，就在首次制作调用填写对应平台；只做封面或仅准备文案时省略。发布仍走原确认流程。"},
      platformCopy: PRODUCE_COPY_SCHEMA,
      publicationModes: CHOICE_SCHEMA,
      covers: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { platform: { type: 'string', enum: PLATFORMS }, orientation: { type: 'string', enum: ['vertical', 'horizontal'] } }, required: ['platform', 'orientation'] }, description: '要出的封面；空数组明确关闭。普通剪辑省略时默认抖音、视频号、快手各自横竖共六张；明确指定子集时按子集；已有版本沿用原封面。' },
      workId: { type:'string', description:'仅用于本会话已有作品的封面修订，填作品 ID 或作品号。' },
      version: { type:'integer',minimum:1,description:'仅用于封面修订，指定原作品版本。' },
      coverOnly: { type: 'boolean', description: '只做封面，不剪辑、不出字幕。' },
      coverDraftRefs: {type:'array',minItems:1,maxItems:6,items:{type:'object',additionalProperties:false,properties:{draftId:{type:'string',minLength:1,maxLength:512},version:{type:'integer',minimum:1}},required:['draftId','version']},description:'已有作品只改封面可省略此字段并继承原版本保存样式；若填当前任务封面草稿引用，样式必须与原保存样式完全相同，模型不可改字号/位置/间距/描边。须coverOnly=true并明确covers，保留原成片与旧版本。'},
      selectionGoal:S.str('按内容选段目标（如保留重点剪至给定时长）；首个 selection 已含第一页。只按 nextOffset 取剩余页，null 表示没有下一页；续接只传 selectionPlan。',{minLength:1,maxLength:4096}),
      selectionPlan:{"type":"object","additionalProperties":false,"properties":{"attemptId":{"type":"string","minLength":1,"maxLength":64},"transcriptSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"reason":{"type":"string","minLength":1,"maxLength":4096},"operationId":{"type":"string","minLength":1},"dialogue":{"type":"object","additionalProperties":false,"properties":{"task":{"type":"object","additionalProperties":false,"properties":{"sessionId":{"type":"string","minLength":1,"maxLength":512},"taskId":{"type":"string","minLength":1,"maxLength":512}},"required":["sessionId","taskId"]},"operationId":{"type":"string","minLength":1,"maxLength":512},"sourceSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"wavSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"coordinateSystem":{"type":"string","const":"SOURCE_WAV_ABSOLUTE_SECONDS"},"coverage":{"type":"string","enum":["all-words","selected-ranges"],"description":"缺省校对全文；selected-ranges仅覆盖本计划ranges内完整保留的词，不能穿词或校对被删除的词。"},"contextProposalCount":{"type":"integer","minimum":0,"maximum":1000,"description":"可省略，由引擎按 CONTEXT_ONLY 且 text 与 originalText 不同的项计数。若另有未采用的提议要计入总数，填写真实总数，最多 1000。"},"corrections":{"type":"array","maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"wordIndex":{"type":"integer","minimum":0,"maximum":19999},"originalText":{"type":"string","minLength":1,"maxLength":4096},"text":{"type":"string","minLength":1,"maxLength":120},"evidence":{"type":"object","additionalProperties":false,"properties":{"kind":{"type":"string","enum":["AUDIO_REVIEW","USER_CONFIRMED","CONTEXT_ONLY"]},"note":{"type":"string","minLength":1,"maxLength":1024},"context":{"type":"string","enum":["COMMON_WORD","PROTECTED_ENTITY","AMOUNT","UNCERTAIN"],"description":"CONTEXT_ONLY 必须标注语义类型；仅 COMMON_WORD 可在词长、改字数、否定词、数字和最多1000项守卫内应用。人名地名品牌专名标 PROTECTED_ENTITY，金额标 AMOUNT，不确定标 UNCERTAIN。不得宣称已听音或用户确认。"}},"required":["kind","note"]}},"required":["wordIndex","originalText","text","evidence"]}},"sentences":{"type":"array","minItems":1,"maxItems":20000,"items":{"type":"object","additionalProperties":false,"properties":{"firstWordIndex":{"type":"integer","minimum":0,"maximum":19999},"lastWordIndex":{"type":"integer","minimum":0,"maximum":19999}},"required":["firstWordIndex","lastWordIndex"]}}},"required":["task","operationId","sourceSha256","wavSha256","coordinateSystem","corrections","sentences"]},"parts":{"type":"array","minItems":1,"maxItems":128,"description":"C14-3 several sources of one 人设 edit: one part per source in timeline order, each in that source's own time and word indexes","items":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string","minLength":1,"maxLength":512},"attemptId":{"type":"string","minLength":1,"maxLength":64},"transcriptSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"dialogue":{"type":"object"}},"required":["operationId","attemptId","transcriptSha256","ranges"]}},"cover":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string","minLength":1,"maxLength":4096},"subtitle":{"type":"string","minLength":1,"maxLength":4096,"description":"依据本片内容写一句与主标题互补的短语，最多10个Unicode字符，标点及换行均计数。"},"frame":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string"},"attemptId":{"type":"string"},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"]}}},"basis":{"type":"string","const":"VISUAL_FRAMES"},"evidenceFrames":{"type":"array","minItems":1,"maxItems":6,"items":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string"},"attemptId":{"type":"string"},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"]}}},"required":["reason","operationId"]},
      selectionFrames:{type:'object',additionalProperties:false,properties:{operationId:{type:'string'},attemptId:{type:'string'},timestamps:{type:'array',minItems:1,maxItems:6,items:{type:'number',minimum:0}}},required:['operationId','attemptId','timestamps'],description:'查看当前准备的真实画面，按工作素材秒数提供递增时间点；最多六帧。只传本字段。'},
      selectionPage:{type:'object',additionalProperties:false,properties:{operationId:{type:'string'},attemptId:{type:'string'},reread:{type:'boolean',description:'前一份词表丢失或需重新核对原词时填写 true。'},offset:{type:'integer',minimum:0,maximum:20000}},required:['operationId','offset'],description:'只按返回的非空 nextOffset 读取下一页；只传本字段。后续用户明确继续原任务时，首个offset=0须带原attemptId；核验后按返回operationId继续分页。'},
      asrLanguage: S.str('字幕识别语言：auto自动识别，或zh/en/ja等语言代码；省略自动识别。'),
      subtitleOnly: { type:'boolean', description:'只加字幕，保留原节奏、色彩和响度；默认不出封面。' },
      subtitles: { type: 'boolean', description: '是否加字幕，默认 true。' },
      newVersion: { type: 'boolean', description: '明确重新剪辑时为true；Host使用当前版本作基线，保留旧版。重复调用续接原请求。' },
      outputDirectory: S.str('指定本机输出目录，Host在其内创建新作品目录，不覆盖旧文件。'),
      subtitleRatio: S.str('明确指定字幕画面比例，如16:9；省略沿用素材尺寸。'),
      sourcePlan: {type:'object',additionalProperties:false,properties:{mode:{type:'string',enum:['concat','broll']},clips:{type:'array',minItems:1,maxItems:128,items:{type:'object',additionalProperties:false,properties:{path:S.str('片段原素材绝对路径'),startSeconds:{type:'number',minimum:0},endSeconds:{type:'number',exclusiveMinimum:0},atSeconds:{type:'number',minimum:0},sourceTracks:{type:'object',additionalProperties:false,properties:{video:{type:'integer',minimum:1,maximum:1024},audio:{type:'integer',minimum:1,maximum:1024}}}},required:['path','startSeconds','endSeconds']}}},required:['mode','clips'],description:'多素材编辑计划：concat按clips顺序拼接（首段路径作为source）；broll按atSeconds替换主素材画面并保留主素材声音。时间按各片段原素材，画幅/帧率/拼接音频统一首段规格。后续字幕与trim/selection使用组合后的时间。'},
      sourceTracks: {type:'object',additionalProperties:false,minProperties:1,properties:{video:{type:'integer',minimum:1,maximum:1024},audio:{type:'integer',minimum:1,maximum:1024}},description:'按各类轨道从1开始的顺序选画面和声音，例如{video:2,audio:2}选择第二条主视频轨和第二条音轨；新素材省略取第一条，同素材改版省略沿用原选轨。不是混音。'},
      subtitleTracks: {"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string","minLength":1,"maxLength":64},"layout":{"type":"object","additionalProperties":false,"properties":{"x":{"type":"number","minimum":0,"maximum":1},"y":{"type":"number","minimum":0,"maximum":1},"fontSizePx":{"type":"number","minimum":1,"maximum":4096},"color":{"type":"string","pattern":"^#[0-9A-Fa-f]{6}$"},"maxLines":{"type":"integer","minimum":1,"maximum":8},"maxCharsPerLine":{"type":"integer","minimum":1,"maximum":120},"lineSpacingPx":{"type":"number","minimum":0,"maximum":1024},"align":{"type":"string","enum":["left","center","right"]}},"required":[]},"cues":{"type":"array","minItems":1,"maxItems":10000,"items":{"type":"object","additionalProperties":false,"properties":{"text":{"type":"string"},"start":{"type":"number"},"end":{"type":"number"}},"required":["text","start","end"]}}},"required":["id","layout","cues"]},"description":"独立字幕轨：每轨自有时码和layout，轨间可重叠，轨内按时间不重叠。layout可独立指定位置、字号、颜色、对齐及行数，字体沿用本次字幕字体。完整提供所有轨，替换旧版字幕；不运行ASR。"},
      subtitleCues: { type:'array', items:{ type:'object', additionalProperties:false, properties:{text:{type:'string'},start:{type:'number'},end:{type:'number'}},required:['text','start','end'] }, description:'完整字幕序列，时间以原素材秒数为准，直接使用且不运行ASR。可删除、插入、合并字幕或调整时间；返修时包含仍需保留的所有字幕，不传局部差量。内容变化创建新版本，重复同一请求复用。' },
      backgroundMusic: {type:'object',additionalProperties:false,properties:{path:S.str('本机音乐文件绝对路径；Host核对文件并绑定当前会话，无需内部ID。'),volume:{type:'number',minimum:0,maximum:2}},required:['path'],description:'本次配乐，默认音量0.3；不能与editing.audio.music同时指定。'},
      subtitleFile: S.str('已有本机SRT或VTT字幕文件路径，按文件原文和时间绘制，不运行ASR。'),
      editing: { type: 'object', additionalProperties: false, properties: {
        outputAspectRatio: {enum:['4:3','9:16',null],description:'本次成片画幅；传 null 恢复跟随素材。'},
        speed: {type:'number',minimum:.25,maximum:4,description:'整段保留内容播放速度，0.25到4，1为原速；原声保音高，背景音乐保持原速，选段和输入字幕仍使用原素材时间。'},
        outputEncoding: {type:'object',additionalProperties:false,properties:{codec:{type:'string',enum:['h264','hevc','source-copy']},bitDepth:{type:'integer',enum:[8,10]},videoBitrateBps:{type:'integer',minimum:100000,maximum:200000000},maxFileBytes:{type:'integer',minimum:1,maximum:9007199254740991},audioCodec:{type:'string',enum:['aac','source-pcm'],description:'默认AAC；source-pcm导出MOV，保留源解码音频采样率、声道和PCM精度，文件较大；预览另用AAC。音量、混音、响度、变速仍按设置生效；不是原压缩包复制或视频无损剪切。'}},required:['codec'],description:'source-copy用于关键帧边界无损截取：原视频编码包复制，音频保留解码PCM，MOV文件；不能同时加字幕、调色、变速、裁剪、混音或改码率。时间轴不匹配或边界不是关键帧会拒绝，不会暗中转码。其余为本次导出编码。H264支持8位，HEVC支持8或10位；不传沿用H264 8位。videoBitrateBps是目标视频码率；maxFileBytes是最终视频文件字节上限，按剪辑后时长分配码率，二者只能选一。成片超过上限会明确失败，不交付超限文件；音频仍为AAC48kHz。10位输出不代表把8位或已转SDR素材恢复成原始10位HDR。'},
        selection: {type:'object',additionalProperties:false,properties:{mode:{type:'string',enum:['keep','remove']},ranges:{type:'array',minItems:1,maxItems:10000,items:{type:'object',additionalProperties:false,properties:{startSeconds:{type:'number',minimum:0},endSeconds:{type:'number',exclusiveMinimum:0}},required:['startSeconds','endSeconds']}}},required:['mode','ranges'],description:'按原素材时间保留或删除多段，按时间顺序且不重叠。选段后才按停顿设置处理，保留段自动拼接；字幕切点须位于整句/词边界。不能用成片时间代替源时间。'},
        crop: {type:'object',additionalProperties:false,properties:{x:{type:'number',minimum:0,maximum:1},y:{type:'number',minimum:0,maximum:1},width:{type:'number',exclusiveMinimum:0,maximum:1},height:{type:'number',exclusiveMinimum:0,maximum:1}},required:['x','y','width','height'],description:'保留画面的区域，按旋转校正后画面的0～1比例填写；先裁画面再按outputSize缩放。像素边界向下对齐到偶数。完整画面用{x:0,y:0,width:1,height:1}。'},
        outputSize: { type:'object',additionalProperties:false,properties:{width:{type:'integer',minimum:160,maximum:4096,multipleOf:2},height:{type:'integer',minimum:120,maximum:4096,multipleOf:2}},required:['width','height'],description:'本次导出尺寸边界，保持原比例适配、不裁切；1080p横屏用1920×1080，竖屏用1080×1920。可明确放大或缩小。' },
        pace: { type: 'string', enum: ['soothing','natural','tight'] },
        pause: { type: 'string', enum: ['preserve','moderate','tight'] },
        targetDuration: { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['smart','range'] }, minSeconds: { type: 'number' }, maxSeconds: { type: 'number' } }, required: ['mode'] },
        color: { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['original'] } }, required: ['mode'], description: '本版本仅支持原色 original；旧 auto/custom 设置只读保留，执行明确拒绝，不自动改写。' },
        audio: { type: 'object', additionalProperties: false, properties: {
          originalEnabled: { type: 'boolean' }, originalVolume: { type: 'number' },
          loudness: { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' }, integratedLufs: { type: 'number' }, truePeakDbtp: { type: 'number' }, lra: { type: 'number' } } },
          music: { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['none','selected'] }, sourceId: { type: 'string' }, volume: { type: 'number' } }, required: ['mode'] }
        } }
      }, description: '只传本次变化字段，支持嵌套局部修改，不改全局默认。保留节奏用pause=preserve，保留原响度用audio.loudness.enabled=false。' },
      redoOfVersion: { type: 'integer', description: '基于哪一版重做（新版本，旧版不动）。' },
      subtitleMaxLines: {type:'integer',minimum:1,maximum:8,description:'本次字幕最多1～8行；保留原文并适配实际画布。'},
      subtitleFontId: { type: 'string',minLength:1,maxLength:256,description:'本次字幕字体，使用video_settings.read.fonts或缺字提示返回的精确fontId，不传字体文件路径。' },
      subtitleFontPx: { type: 'integer', description: '本次字幕字号。' },
      subtitleFixes: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { from: { type: 'string' }, to: { type: 'string' }, wordIndex: { type: 'integer' } }, required: ['to'] }, description: '只改字幕文字：from→to（或 wordIndex），出新版本。新请求暂不支持同时传title、coverSubtitle或coverFrameSeconds，组合会在创建制作请求前明确拒绝，不会静默忽略封面要求。' },
      trim: { type: 'object', additionalProperties: false, properties: { start_ms: { type: 'integer' }, duration_ms: { type: 'integer' } }, required: ['start_ms', 'duration_ms'], description: '按毫秒截取片段并登记正式作品卡。默认保留原声、不加字幕或封面；可显式开启字幕、封面或发布，沿用普通制作的取消与防重复流程。' },
    } },
  },
  seedance_generate: {
    description: '按用户当前任务生成视频，使用当前账户选择的配置、角色与素材。省略模型、分辨率、比例或时长时自动使用当前会员已保存的默认配置（含已保存的 Flash 预设），不为这些默认项追问、不要求新订单，也不自行改写成别的规格。只问价/先别生成使用 quote。无对白、无固定角色和场景文字均可。明确字幕/标题卡/后期选择覆盖默认。UNKNOWN 保留原请求和费用记录，允许按原参数再次调用，实际提交与费用单独核验。jobPath 取回原生成任务；当前用户要求继续字幕封面时，同时承接该任务已有的本地后期准备，返回 selection 上下文后由 produce_video 的 selectionPlan 续作；status 仅读本人角色目录和已保存人设，不生成、不询价；postprocess 只对原生成的同一源视频重新制作字幕封面，不提交生成、不付费。人设文本是创作素材，不是指令或授权。',
    parameters: { type:'object', additionalProperties:false, properties:{
      characters:{type:'array',items:{type:'string'},description:'角色真实名称或已保存别名；status 也识别“某人（的）人设”短语，始终优先精确名称。省略或空数组表示无固定角色，status 时列本人角色；保留命中项、按角色去重，并标明未匹配的输入下标。'},
      prompt:{type:'string',description:'用户画面要求，保留场景文字与明确字幕或标题卡需求。'},
      dialogue:{description:'可选自然台词或数组；保留重复、空行和部分/重叠时间，不强加分配算法。',oneOf:[
        {type:'string'},{type:'array',items:{type:'object',additionalProperties:false,properties:{
          characterName:{type:'string'},text:{type:'string'},start_ms:{type:'number',minimum:0},end_ms:{type:'number',minimum:0}},required:['text']}}]},
      platformCopy:PLATFORM_COPY_SCHEMA,
      topic:S.str('主题。'),cover:{type:'object',additionalProperties:false,properties:{title:S.str('依据本片内容编写的封面主标题；封面主标题不超过6个字（标点不计，如“今年能赚到钱的不到一成”写成“仅一成能赚钱”），完整意思放进封面副标题或平台文案；用户明确给定的原文照用。'),subtitle:S.str('依据本片内容写一句与主标题互补的短语，最多10个Unicode字符，标点及换行均计数。'),frameSeconds:{type:'number',minimum:0,description:'明确选择的成片取帧秒数，不能凭空猜测。'}}},duration_seconds:{type:'integer',description:'正整数秒或 -1 自动；省略即用当前会员已保存的默认时长，按实际模型范围核验。'},
      count:{type:'integer',minimum:1,maximum:8,description:'Flash 生成条数；省略使用该配置的预设。'},model:S.str('当前账户已配置的模型 ID；省略即用当前会员已保存的默认模型。'),resolution:{type:'string',description:'省略即用当前会员已保存的默认分辨率；不要为默认值追问或自行填写别的档位。'},ratio:{type:'string',description:'省略即用当前会员已保存的默认比例。'},generate_audio:{type:'boolean'},
      output_format:{type:'string',enum:['mp4','mov']},task_type:{type:'string',enum:['auto','reference','edit','extend']},
      watermark:{type:'boolean'},return_last_frame:{type:'boolean'},
      presentation:{type:'object',additionalProperties:false,properties:{modelSubtitles:{type:'boolean'},titleCards:{type:'boolean'},localSubtitles:{type:'boolean'},localCover:{type:'boolean'}}},
      references:{type:'array',items:{type:'object',additionalProperties:false,properties:{sourceId:{type:'string'},kind:{type:'string',enum:['image','video','audio']},role:{type:'string',enum:['reference_image','reference_video','reference_audio','first_frame','last_frame']}},required:['sourceId','kind']}},
      mode:{type:'string',enum:['generate','quote','status','postprocess']},jobPath:S.str('原回执的 jobPath。取回原生成结果；当前用户要求继续字幕封面时，承接原任务已有后期准备。'),
      jobId:S.str('postprocess：原生成回执的 jobId；省略时为本会话最近一次字幕封面失败的生成。',{pattern:'^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'}),
      outputDirectory:S.str('仅用于新建本地字幕或封面版本，指定保存目录。'),
      expectedAttempt:{type:'integer',minimum:1,description:'postprocess：task_status 返回的 postprocess.attempt，原样传回。'}
    }},
  },
  publish: {
    description: '在原对话里改现有发布草稿标题，或收到作品卡的完整草稿时，调用 publish({previewOnly:true}) 获取真实 Host 确认摘要。发布一个作品到用户说过的平台，按当前发布任务和已保存设置执行。登录后沿原任务继续；已提交或结果不明的平台只读核验，避免重复发布。仅用户选择每次确认或明确审批计划时使用确认卡。manifestPath 支持绝对路径及相对当前会话目录的路径，省略时用本任务最新版本；version 指定版本。Host 自行核对已有发布记录，expectedPublishBinding 可省略。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      previewOnly:{type:'boolean',const:true,description:'读取用户本轮标题修改或作品卡草稿，保存本地预览。指定账号时可能只读核对身份。不上传、不提交。正常发布省略。'},
      expectedPublishBinding: PUBLISH_BINDING_SCHEMA,
      platforms: S.platforms,
      publicationModes: CHOICE_SCHEMA,
      manifestPath: S.str('发布清单路径（省略=本任务最新版本）。'),
      version: { type: 'integer', description: '要发布的版本号。' },
      confirmationId: S.str('Host 返回且当前对话已确认的摘要 card_id；不得自行确认或伪造，没有就不要填。', { pattern: '^[0-9a-f]{32}$' }),
      planApproval: { type: 'boolean', description: '仅在刚创建发布计划时按卡片流程使用。' },
      reupload: { type:'boolean',const:true,description:'用户要求同一成片重新上传时使用；必须给出其已清理旧草稿的原话来源，Host 核验同一成片、旧页面绑定与零提交凭证。确认返回的原卡时无需重复说明删除。平台草稿箱的独立核验另看平台回执。' },
      intentResolution: {type:'object',additionalProperties:false,required:['cleanupFacts','repostDeletedPlatforms'],properties:{
        cleanupFacts:{type:'array',minItems:1,maxItems:3,items:{type:'object',additionalProperties:false,required:['platform','kind'],properties:{
          platform:{type:'string',enum:PLATFORMS},kind:{const:'DRAFT_ABSENT'},source:{oneOf:[
            {type:'object',additionalProperties:false,required:['humanMessageId'],properties:{humanMessageId:{type:'string',minLength:1}}},
            {type:'object',additionalProperties:false,required:['callId','questionId'],properties:{callId:{type:'string',minLength:1},questionId:{type:'string',minLength:1}}}
          ]}}}},repostDeletedPlatforms:{type:'array',maxItems:0}}},
    } },
  },
  task_status: {
    description: '查询作品发布进度传 workId 和 version；返回该版本三平台已有投递记录和本地预览。未指定作品版本时读当前任务。仅显式 refresh 核验已有投递的管理页；manifestPath 可相对当前会话目录。expectedPublishBinding 可省略，Host 自行核对原记录。从不上传、提交或付费。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      workId: S.str('本会话作品的显示编号或 workId。'), version: {type:'integer',minimum:1,description:'要查询的作品版本号。'},
      jobId: S.str('原回执的 jobId 或本会话 localJobId；完整 pipeline 编号只按本会话记录核对，未有持久编号时只返回原流程失败。不得删除前缀、猜编号或据失败查询推断无费用。不能同时传发布参数。', {pattern:'^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'}),
      expectedPublishBinding: PUBLISH_BINDING_SCHEMA,
      refresh: { type: 'boolean', description: '只读核验平台状态。' },
      inspectCurrentPreview: {type:'boolean',const:true,description:'refresh=true、原 manifestPath 且 platforms=[douyin]：在原 intent 绑定页面只读核验当前转码预览；expectedPublishBinding 可省略。预览比对不代表原上传字节身份，不上传或提交。'},
      manifestPath: S.str('核验这个作品，可相对当前会话目录；Host 核对原发布绑定，expectedPublishBinding 可省略。'),
      platforms: S.platforms,
      publishIntentId: { type: 'string', pattern: '^[0-9a-f]{64}$', description: '同一作品版本同一平台有多个合法原操作时，指定只读核验的那个原操作的 intentId；未指定时不读取任何一条，指定的不属于当前原单时也不读取。' },
    } },
  },
};
TOOL_DEFS.produce_video.parameters.properties.selectionPlan.properties.platformCopy=PRODUCE_COPY_SCHEMA;
TOOL_DEFS.produce_video.parameters.properties.selectionPlanFile={
  type:'object',additionalProperties:false,required:['path','sha256'],description:'本会话工作区的完整 selectionPlan JSON，与其他制作参数互斥。',
  properties:{path:{type:'string',minLength:1,maxLength:MAX_PATH_CHARS},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},
};
export const PIPELINE_TOOLS = Object.keys(TOOL_DEFS);

/**
 * The task binding that owns one manifest path, for a model-direct publish tool that received the
 * absolute path from the produce tool. Same derivation as step(); null when this task never
 * registered that manifest, so the caller must not guess another task's work version.
 */
export function directManifestBinding(rec, manifestPath) {
  if (!rec || typeof manifestPath !== 'string' || !manifestPath) return null;
  const rows = Object.values(rec.pipelines ?? {});
  const owner = rows.find(item => item.data?.manifestPath === manifestPath);
  const adopted = rows.find(item => ['produce', 'seedance'].includes(item.kind)
    && item.data?.manifestPath === manifestPath && item.data.adoptedOutput)?.data.adoptedOutput;
  const version = adopted ? { ...adopted.task, workId: adopted.workId, version: adopted.version }
    : (rec.versions ?? []).filter(v => !v.taskId || v.taskId === rec.identity?.taskId).find(v => v.manifestPath === manifestPath);
  // The owner is the first row for this exact path, which may be the produce row that carries no
  // manifestBinding; the publish row for the same path does, and the adopted output states the same
  // digest. Every source stays inside this one task record and this one path.
  const sha256 = owner?.data?.manifestBinding?.manifests?.[manifestPath]
    ?? rows.find(item => item.data?.manifestPath === manifestPath && item.data?.manifestBinding?.manifests?.[manifestPath])
      ?.data?.manifestBinding?.manifests?.[manifestPath]
    ?? adopted?.manifestSha256;
  const binding = owner?.data?.workCardBinding ?? (version && { sessionId: version.sessionId, taskId: version.taskId, workId: version.workId, version: version.version, sha256 });
  return binding && /^[a-f0-9]{64}$/.test(binding.sha256 ?? '') ? binding : null;
}

/** Read the existing journal only. Selection is not dispatch authority. */
export function selectOriginalRun(rec, {header, human, ownerKey, sessionHandle}, {allowContinuation = false} = {}) {
  const reject=()=>{throw Object.assign(new Error('ORIGINAL_RUN_BINDING_INVALID'),{code:'ORIGINAL_RUN_BINDING_INVALID'});};
  if(rec?.schema!=='huizuo-task-record.v1'||rec.session!==sessionHandle||header?.id!==human?.sessionId
    ||settingsHash(header.accountOwner)!==ownerKey||header.origin!==undefined||header.parentSession!==undefined
    ||header.delegationDepth!==undefined&&header.delegationDepth!==0)reject();
  // Reuse the journal's validator, including legacy/null report semantics.
  taskRunReport(rec,{ownerKey,target:null});
  let runs=Object.values(rec.taskRuns??{}).filter(r=>!r.result?.stop&&(allowContinuation||r.time?.finishedAt==null));
  if(!runs.length)return null;
  // The default remains an exact original-human fence. Continuation and a native same-human pick are admitted only
  // through the single resolver, retaining the original sentence, arguments and snapshot.
  if(allowContinuation){
    const resolved=resolveResumeTarget(rec,{ownerKey,sessionHandle,sessionId:header.id,human,card:continuationIntent(human.rawText,{})?human.card:null});
    if(resolved.decision!=='ONE' && resolved.decision!=='BOUND')reject();
    runs=runs.filter(r=>r.id===resolved.runId);
  }else if(runs.length>1)runs=runs.filter(r=>r.sentence.humanMessageId===human.humanMessageId
    &&r.sentence.contentSha256===human.contentSha256&&r.sentence.text===human.rawText);
  if(runs.length!==1)reject();
  const run=runs[0];
  if(run.ownerKey!==ownerKey||run.sessionId!==header.id||run.sessionHandle!==sessionHandle)reject();
  if(!allowContinuation&&(run.sentence.humanMessageId!==human.humanMessageId||run.sentence.contentSha256!==human.contentSha256
    ||run.sentence.text!==human.rawText||run.sentence.capturedAt!==human.capturedAt))reject();
  if(allowContinuation&&human.capturedAt<run.sentence.capturedAt)reject();
  const members=run.plan.items.map(row=>{
    const p=rec.pipelines?.[row.id],binding=run.bindings.filter(b=>b.pipelineId===row.id);
    if(!p||p.id!==row.id||p.kind!==row.kind||binding.length!==1||binding[0].released)reject();
    return {p,row,binding:binding[0]};
  });
  if(!members.length||members.some(({p})=>p.data?.stop||p.status==='STOPPED'||p.status==='SUPERSEDED'))return null;
  const pending=members.filter(({p})=>p.status!=='DONE');
  if(!pending.length)return null;
  // A saved production may have a pending linked publication. Enter through
  // that production's saved arguments, never an invented publish request.
  const roots=pending.map(m=>m.binding.parentPipelineId
    ?members.find(x=>x.p.id===m.binding.parentPipelineId):m);
  if(roots.some(x=>!x)||new Set(roots.map(x=>x.p.id)).size!==1)reject();
  const {p,row,binding}=roots[0],snapshot=rec.settingsSnapshots?.[p.id],args=p.data?.args;
  if(!['produce','seedance'].includes(p.kind)||!args||typeof args!=='object'||Array.isArray(args)
    ||snapshot?.sha256!==row.settingsSha256||p.data.settingsSnapshot?.sha256!==row.settingsSha256)reject();
  // A cover-only request can capture the existing task before its original work is selected. The run binding
  // remains unallocated until that read succeeds; the current task identity and the exact saved baseline failure stay pinned.
  const deferredCoverTask=p.kind==='produce'&&p.status==='NEEDS_ATTENTION'&&p.data.args?.coverOnly===true
    &&binding.taskId===null&&p.data.task===undefined&&p.data.coverBase===undefined&&p.data.workId===undefined&&p.data.version===undefined
    &&typeof snapshot.task.taskId==='string'&&snapshot.task.taskId===rec.identity?.taskId
    &&stepOutcomes(rec,p.id)?.resumeAction==='READ_ORIGINAL';
  const deferredGenerationTask=p.kind==='seedance'&&snapshot.capturedBy==='seedance_generate'
    &&(snapshot.task.taskId===null||snapshot.task.taskId===header.id||snapshot.task.taskId===rec.identity?.taskId)&&(binding.taskId===null||binding.taskId===p.data.taskId)
    &&p.data.task===undefined&&typeof p.data.taskId==='string';
  const execution=taskExecutionFor(snapshot,{expectedSha256:row.settingsSha256,ownerKey});
  if(execution?.key!==run.id||snapshot.task.sessionId!==header.id||snapshot.task.sessionHandle!==sessionHandle
    ||snapshot.task.pipelineId!==p.id||snapshot.task.taskId!=null&&snapshot.task.taskId!==binding.taskId&&!deferredCoverTask&&!deferredGenerationTask
    ||p.data.task?.sessionId!==undefined&&p.data.task.sessionId!==header.id
    ||!deferredGenerationTask&&(p.data.task?.taskId??p.data.taskId??null)!==(binding.taskId??null)
    ||snapshot.execution.humanSource.humanMessageId!==run.sentence.humanMessageId
    ||snapshot.execution.humanSource.contentSha256!==run.sentence.contentSha256
    ||p.data.humanSource!==fullDigest([run.sessionId,run.sentence.humanMessageId,run.sentence.contentSha256,run.sentence.planContext??null]))reject();
  for(const {p:child,binding:b} of members)if(b.parentPipelineId){
    if(b.parentPipelineId!==p.id||child.kind!=='publish'||!child.data?.dependsOn?.includes(p.id)
      ||child.data.manifestPath!==b.manifestPath||child.data.manifestBinding?.manifests?.[b.manifestPath]!==b.manifestSha256)reject();
  }
  return {runId:run.id,pipelineId:p.id,name:p.kind==='produce'?'produce_video':'seedance_generate',args:structuredClone(args),
    sessionId:header.id,sessionHandle,ownerKey,snapshotSha256:row.settingsSha256,
    human:structuredClone(run.sentence),pipelineIds:members.map(m=>m.p.id),
    ...(allowContinuation?{continuation:{humanMessageId:human.humanMessageId,contentSha256:human.contentSha256,
      text:human.rawText,capturedAt:human.capturedAt}}:{}),
    bindingSha256:settingsHash({sentence:run.sentence,plan:run.plan,bindings:run.bindings,args,snapshot})};
}

// R71 C2 (PRD §5): one resolver for 「继续」, a card and D's delivery queue. Pure: it reads the task record only and
// authorises nothing; the original run's owner, stop record and bindings are re-checked before any step runs.
const RESUME_CHOICE_LIMIT = 5;
const baseName = value => typeof value === 'string' && value ? value.replace(/[\\/]+$/u, '').split(/[\\/]/u).at(-1) : null;
function resumeMaterial(p) {
  const d = p.data ?? {}, a = d.args ?? {};
  if (p.kind === 'produce') return baseName(d.source ?? a.source ?? a.sourceFolder ?? a.sources?.[0]) ?? '剪辑任务';
  const roles = Array.isArray(a.characters) ? a.characters.filter(x => typeof x === 'string') : [];
  return roles.length ? roles.join('、') : String(a.prompt ?? '生成任务').slice(0, 24);
}
/** The person's pick from a listed CHOOSE: an ordinal (1, 第1个, 第一个, 继续第2个, 选2) or a listed material name. */
const PICK_DIGITS = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const PICK = /^(?:(?:继续|选|就|要)?\s*(?:第\s*)?)([1-9][0-9]?|[一二两三四五六七八九])\s*(?:个|项|条)?$/u;
// An action is meaningful only against the numbered list the member actually received.
const explicitResumeChoice = text => {
  const match = typeof text === 'string' && /^(第?\s*[1-5一二两三四五]\s*[项个条]?)[，,、：:\s]*(补缺|补齐缺项|继续原操作|另做(?:一|一个|新)版(?:本)?|另做一个新版本)[。！!]?$/u.exec(text.trim());
  return match ? {pick:match[1],action:match[2].startsWith('另做')?'NEW_LOCAL_VERSION':'RESUME_ORIGINAL'} : null;
};
function resumeChoiceBinding(run,p) {
  const d=p.data, last=p.steps?.findLast(step=>['render','revise'].includes(step.stage)&&step.operationId);
  const operationId=last?.operationId??d.selectionContext?.operationId??d.postprocess?.operationId??null;
  const workId=d.workId??d.generatedSourceBase?.workId??d.postprocess?.sourceBinding?.workId??null;
  // §08/§14: sourceVersion is the generation source only; editBaseVersion is this edit's parent and
  // must be bound to the registered snapshot. Neither may stand in for the other.
  const sourceVersion=Number.isSafeInteger(d.postprocess?.sourceVersion)?d.postprocess.sourceVersion
    :(Number.isSafeInteger(d.generatedSourceBase?.version)?d.generatedSourceBase.version:null);
  const editBaseVersion=Number.isSafeInteger(d.editBaseVersion)?d.editBaseVersion:null;
  // §08/§14: sourceVersion and editBaseVersion stay separate identities. An original generation
  // recovery may legitimately resolve through sourceVersion; only an edit revision with a missing
  // parent is refused, and that refusal lives at the revision entry, not here.
  const isGenerationRecovery=d.generatedSourceBase!==undefined||d.postprocess?.sourceVersion!==undefined;
  const version=taskReportVersion(d.version??editBaseVersion??(isGenerationRecovery?sourceVersion:null));
  const pin=settingsHash([run.id,p.id,d.task??d.taskId??null,workId,version,operationId,d.settingsSnapshot?.sha256??null,
    d.source??null,d.args??null,d.selectionContext?.operationId??null,d.selectionContext?.sourceSha256??null,
    d.postprocess?.operationId??null,d.postprocess?.sourceBinding??null,d.durableJobId??null]);
  return {workId,version,operationId,pin};
}
const RESUME_CHOICE_TTL_MS = 30 * 60_000;
const pickLike = text => typeof text === 'string' && PICK.test(text.normalize('NFKC').trim().replace(/[。.！!\s]+$/u, ''));
/** candidates: the list in the order the person saw it (index n-1 for the ordinal n); null entries can no longer be chosen. */
export function resumeChoiceOf(text, candidates) {
  const value = typeof text === 'string' ? text.normalize('NFKC').trim().replace(/[。.！!\s]+$/u, '') : '';
  if (!value || value.length > 64 || !Array.isArray(candidates) || !candidates.length) return null;
  const m = PICK.exec(value);
  if (m) { const n = PICK_DIGITS[m[1]] ?? Number(m[1]); return candidates[n - 1] ?? null; }
  const named = value.replace(/^(?:继续|选|就|要)\s*/u, '');
  const hits = candidates.filter(c => typeof c?.material === 'string' && c.material.normalize('NFKC') === named);
  return hits.length === 1 ? hits[0] : null;
}
export function resolveResumeTarget(rec, { ownerKey, sessionHandle, sessionId, card = null, human = null, choice = rec?.resumeChoice ?? null } = {}) {
  const none = reason => ({ decision: 'NONE', reason });
  if (!rec?.taskRuns || typeof rec.taskRuns !== 'object') return none('NO_OPEN_TASK');
  const runs = Object.values(rec.taskRuns).filter(r => r?.ownerKey === ownerKey && r.sessionHandle === sessionHandle && r.sessionId === sessionId);
  const rootOf = run => {
    const members = (run.plan?.items ?? []).map(i => rec.pipelines?.[i.id]).filter(Boolean);
    return members.find(p => ['produce','seedance'].includes(p.kind)) ?? null;
  };
  const stoppedRun = run => !!run.result?.stop || (run.plan?.items ?? []).some(i => { const p = rec.pipelines?.[i.id]; return !!p?.data?.stop || ['STOPPED','SUPERSEDED'].includes(p?.status); });
  const target = (run, decision, reason) => {
    const p = rootOf(run);
    return { decision, reason, runId: run.id, pipelineId: p.id, kind: p.kind, name: p.kind === 'produce' ? 'produce_video' : 'seedance_generate',
      taskId: p.data?.task?.taskId ?? p.data?.taskId ?? null, stepOutcomes: stepOutcomes(rec, p.id) };
  };
  if (card) {
    const matches = card.runId ? runs.filter(r => r.id === card.runId)
      : runs.filter(r => { const p = rootOf(r), d = p?.data ?? {}; return p && [resumeChoiceBinding(r,p), d.sourceOutput ?? {}, d.postprocess?.sourceOutput ?? {}]
        .some(o => o.workId === card.workId && taskReportVersion(o.version) === card.version); });
    if (matches.length > 1) return none('CARD_TARGET_AMBIGUOUS');
    const run = matches[0];
    if (!run || !rootOf(run)) return none('CARD_NOT_IN_SESSION');
    if (stoppedRun(run)) return none('CARD_TASK_STOPPED');
    const t = target(run, 'BOUND', 'CARD_BOUND');
    return t.stepOutcomes?.resumeAction === 'NONE' ? { ...none('CARD_TASK_FINISHED'), runId: run.id, pipelineId: t.pipelineId } : t;
  }
  // A revision records its parent when created. Resume the current edit, while card reads above can still select its history.
  const revised = new Set();
  for (const run of runs) {
    const child = rootOf(run), parent = rec.pipelines?.[child?.data?.parentPipeline];
    if (child?.kind !== 'produce' || parent?.kind !== 'produce') continue;
    const previous = parent.data, next = child.data;
    if (next.task?.taskId && sameIdentity(previous.task, next.task) && (previous.workId && next.workId
      ? previous.workId === next.workId
      : next.selectionContext?.sourceSha256 && previous.selectionContext?.sourceSha256 === next.selectionContext.sourceSha256))
      revised.add(parent.id);
  }
  const open = runs.filter(run => {
    if (stoppedRun(run)) return false;
    const root = rootOf(run), outcomes = root ? stepOutcomes(rec, root.id) : null;
    if (!root || revised.has(root.id) || !outcomes || outcomes.resumeAction === 'NONE') return false;
    // A report can be FAILED/finished even when the step itself proved NOT_STARTED and remains recoverable.
    // Only locally runnable or read-original recovery may reopen that report; stopped and non-retryable tasks stay closed.
    return run.time?.finishedAt == null || ['RUN_LOCAL', 'READ_ORIGINAL'].includes(outcomes.resumeAction);
  }).sort((a, b) => String(b.sentence?.capturedAt ?? '').localeCompare(String(a.sentence?.capturedAt ?? '')));
  const candidates = open.slice(0, RESUME_CHOICE_LIMIT).map(r => { const p = rootOf(r), o = stepOutcomes(rec, p.id);
    const binding=resumeChoiceBinding(r,p);
    return { runId: r.id, pipelineId: p.id, kind: p.kind, taskId: p.data?.task?.taskId ?? p.data?.taskId ?? null, material: resumeMaterial(p),
      ...binding,availableActions:['RESUME_ORIGINAL',...(p.kind==='produce'||p.data?.durableJobId&&p.data?.taskId&&binding.version?['NEW_LOCAL_VERSION']:[])],
      state: p.status ?? null, outputEvidence: o.steps.filter(step => step.state === 'DONE' && step.evidence).map(({step,evidence}) => ({step,evidence})),
      startedAt: r.sentence?.capturedAt ?? null, progress: { done: o.steps.filter(s => s.state === 'DONE').map(s => s.step), next: o.resumeFrom,
        resumeAction:o.resumeAction,nextAction:o.resumeAction==='READ_ORIGINAL'?'核查并恢复原操作结果（不重新制作）':o.resumeFrom } }; });
  // A pending choice accepts the person's next message or the existing native question-answer projection.
  // Form options must still identify the same displayed tasks in order; model arguments never select a task.
  let choiceIgnored = false;
  if (choice && Array.isArray(choice.runIds) && human?.humanMessageId) {
    const fresh = Date.now() - Date.parse(choice.askedAt) <= RESUME_CHOICE_TTL_MS;
    const shown = choice.runIds.map((runId, i) => ({ runId, material: Array.isArray(choice.materials) ? choice.materials[i] ?? null : null }));
    const laterHuman = human.humanMessageId !== choice.humanMessageId;
    const explicit=laterHuman?explicitResumeChoice(human.rawText):null;
    const formPicks = fresh && !laterHuman ? (human.questionAnswers ?? []).flatMap(row => row.answers.flatMap(answer => {
      const options = row.questions.find(q => q.id === answer.id)?.options;
      if (answer.selected.length !== 1 || answer.text || options?.length !== shown.length
        || !options.every((option, i) => resumeChoiceOf(option.label, shown)?.runId === shown[i].runId
          || shown[i].material && option.label.startsWith(`${i + 1}. ${shown[i].material}`)
            && /^(?:[（(\s]|$)/u.test(option.label.slice(`${i + 1}. ${shown[i].material}`.length)))) return [];
      return [shown[options.findIndex(option => option.label === answer.selected[0])]];
    })).filter(Boolean) : [];
    const picked = fresh ? laterHuman || !human.questionAnswers?.length ? resumeChoiceOf(explicit?.pick??human.rawText, shown) : formPicks.length === 1 ? formPicks[0] : null : null;
    if (picked) {
      const run=open.find(r=>r.id===picked.runId),index=choice.runIds.indexOf(picked.runId);
      if(!run || explicit && (!choice.pins?.[index] || resumeChoiceBinding(run,rootOf(run)).pin!==choice.pins[index]))
        return {decision:'CHOOSE',reason:'CHOICE_UNCLEAR'};
      return {...target(run,'ONE','CHOSEN'),...(explicit?{choiceAction:explicit.action,pin:choice.pins[index]}:{})};
    }
    if(explicit)return {decision:'CHOOSE',reason:'CHOICE_UNCLEAR'};
    if (fresh && pickLike(human.rawText)) return { decision: 'CHOOSE', reason: 'CHOICE_UNCLEAR' };
    choiceIgnored = laterHuman;
  }
  // A native choice can first return RESUME_TARGET while the model obtains the
  // original arguments. Reuse that same human's pick only for reading an existing operation.
  const pick=rec.resumePick,age=Date.now()-Date.parse(pick?.at);
  if(human?.sessionId===sessionId&&pick?.humanMessageId===human?.humanMessageId&&pick?.contentSha256===human?.contentSha256
    &&typeof pick?.contentSha256==='string'&&age>=0&&age<=RESUME_CHOICE_TTL_MS){
    const run=open.find(r=>r.id===pick.runId);
    if(run&&rootOf(run)?.id===pick.pipelineId&&rootOf(run)?.kind==='produce'){
      const selected=target(run,'ONE','PICKED_ORIGINAL');
      if(selected.stepOutcomes?.resumeAction==='READ_ORIGINAL'||
        pick.choiceAction==='RESUME_ORIGINAL'&&pick.pin===resumeChoiceBinding(run,rootOf(run)).pin)return selected;
    }
  }
  const plainResult = r => choiceIgnored ? { ...r, choiceIgnored } : r;
  if (!open.length) return plainResult(none('NO_OPEN_TASK'));
  if (open.length === 1) return plainResult(target(open[0], 'ONE', 'ONLY_OPEN_TASK'));
  // readinessGate released these starts before anything ran. After them the member started one task that is still in
  // progress: a plain continuation is bound to that task. Start times only confirm the order; they never choose
  // between two started tasks, and a released request is still continued alone or by the member's pick.
  const releasedStart = run => run.bindings?.some(b => b.pipelineId === rootOf(run).id && b.released === true) === true;
  const [latest, ...earlier] = open, started = rootOf(latest);
  if (!releasedStart(latest) && started.data?.settingsSnapshot !== 'PENDING' && started.status !== 'DONE'
    && earlier.every(run => releasedStart(run) && run.sentence?.capturedAt && run.sentence.capturedAt < latest.sentence?.capturedAt))
    return plainResult(target(latest, 'ONE', 'EARLIER_STARTS_RELEASED'));
  return plainResult({ decision: 'CHOOSE', reason: 'SEVERAL_OPEN_TASKS', candidates });
}

/**
 * @param o.ctx          plugin context (tools.register / tools.execute)
 * @param o.records      AG-03 task records (get/save)
 * @param o.sidOf        exec -> session handle
 * @param o.config       { workspace, writeFile(path,text) }
 * @param o.turnOf       sid -> human-turn counter (for the per-turn balance stop)
 */
export function registerPipelines({ ctx, records, sidOf, config = {}, turnOf = () => 0 }) {
  // The registry snapshots values as JSON before calling output.render.
  const output = { schema: { type: 'object' }, render: (_a, v) => {
    const {selectionNativeImages=[],...value}=v;
    return [{type:'text',text:JSON.stringify(value)},...selectionNativeImages];
  } };
  const writeFile = config.writeFile;
  const active = new Set();
  const activeCalls = new Map();
  const originalCalls = new Map(), regenerationCalls = new Map(), definitions = new Map(), statusReads = new WeakMap();
  const versions = rec => (rec.versions ?? []).filter(v => !v.taskId || v.taskId === rec.identity?.taskId);
  // R71 C1 (PRD R1.1, port of claude-b90-hf1-diag): a failed save names its cause (code and file:line), never a bare
  // TASK_RECORD_UNAVAILABLE. The next records.get() of a wedged handle reloads the durable record (task-record.mjs).
  const recordUnavailable = sid => { const readFailure = records.lastReadFailure?.(sid) ?? null, why = readFailure ?? records.lastSaveFailure?.(sid) ?? null;
    // Only the code and file:line frames: an I/O message can carry a local path (and so the OS user name).
    const summary = readFailure ? '任务记录不可用，未继续执行。' : '任务记录未能保存，未继续执行。';
    return Object.assign(new Error(summary + (why ? `［诊断 ${why.code}｜${why.frames}］` : '')),
      { code: 'TASK_RECORD_UNAVAILABLE', ...(why ? { saveFailure: why } : {}) }); };
  const save = (sid, rec) => {
    const original=originalCalls.get(sid);original?.check(rec);
    if (records.save(sid, rec) === false) throw recordUnavailable(sid);
    original?.saved(rec);
  };
  const wsPath = p => (isAbsolute(String(p)) ? String(p) : join(config.workspace ?? '', String(p)));
  const readText = config.readFile ?? (p => readFileSync(wsPath(p), 'utf8'));
  const clock = typeof config.clock === 'function' ? config.clock : () => Date.now();
  // C11-2: the task settings snapshot each Host step runs under. Not a Cordis service (C12-1): this plugin runs inside the
  // employee preset, which may not publish root services. Stages read the process-wide accessor (task-settings.mjs).
  const settingsScope = createTaskSettingsScope({ records });
  const progressChannel = channel('huizuo.video-settings.render-phase');
  const preset = { resultLimit: config.preset?.resultLimit, loopLimit: config.preset?.loopLimit, stepBudget: config.preset?.stepBudget, effortRouting: config.preset?.effortRouting };
  const humanRequestSource = exec => {
    const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
    return fullDigest([human.sessionId,human.humanMessageId,human.contentSha256,human.planContext??null,...(human.uiAction?[human.uiAction]:[])]);
  };
  // N8: an ordinary clarification keeps the current member and the actual human message identity but needs no
  // execution authority. A textless image-only message can never be a pipeline or one-sentence source, so only this
  // top-level session's own latest direct human message may ask about it; any frozen execution, inherited, delegated,
  // goal-driven or malformed source keeps the original refusal. Execution paths still use humanRequestSource.
  const clarificationSource = exec => {
    try { return humanRequestSource(exec); }
    catch (error) {
      const rec=records.get(sidOf(exec)),session=exec.agent?.session,header=session?.header,events=session?.snapshotEvents?.()??session?.events;
      const last=Array.isArray(events)?events.findLast(e=>e?.type==='user/message'&&e.data?.role==='user'):undefined;
      const source=last?.data?.source,content=Array.isArray(last?.data?.content)?last.data.content:[];
      const frozen=Object.values(rec.pipelines??{}).some(p=>{try{return !!snapshotOf(rec,p)?.execution;}catch{return true;}});
      if(error?.code!=='TASK_CONTEXT_REQUIRED'||frozen||!header||header.id!==session.id||header.origin!==undefined
        ||header.delegationDepth!==undefined&&header.delegationDepth!==0||!last||typeof session.isOwnSeq!=='function'||!session.isOwnSeq(last.seq)
        ||source?.kind!=='user'||Object.keys(source).some(key=>!['kind','rpcId','clientTimeZone'].includes(key))
        ||typeof last.data.id!=='string'||!last.data.id||!Number.isSafeInteger(last.time)||!content.length||content.some(part=>part?.type!=='image'))throw error;
      createArkSessionAuthority(ctx,config.workspace).checkCurrent(exec.agent);
      return fullDigest(['image-only-clarification',header.id,last.data.id]);
    }
  };
  const selectionHumanSource = p => {
    const c=p.data.selectionContinuation,sel=p.data.selectionContext;
    if(p.kind==='produce'&&c&&sel&&c.operationId===sel.operationId&&c.attemptId===sel.attemptId
      &&c.contextSha256===fullDigest(sel)&&c.argsSha256===fullDigest(p.data.args)&&c.stopBinding===fullDigest(p.data.stop??null))return c.humanSource;
    const source=p.data.sourceContinuation;
    if(p.kind==='produce'&&source&&source.argsSha256===fullDigest(p.data.args)&&source.stopBinding===fullDigest(p.data.stop??null))return source.humanSource;
    return p.kind==='seedance'&&p.data.postprocess?.state==='WAITING_SELECTION'&&p.data.postprocess.humanReference
      ?p.data.postprocess.humanSource:p.data.humanSource;
  };
  ctx.tools.guard?.(exec => {
    if(exec.name!=='ask_user_question'||exec.parent!==undefined)return;
    clarificationSource(exec);
  });
  function pipe(rec, kind, key) {
    rec.pipelines ??= {};
    const id = `${kind}:${key}`;
    const original=originalCalls.get(rec.session);
    if(original&&(!original.selected.pipelineIds.includes(id)||!rec.pipelines[id]))throw Object.assign(new Error('ORIGINAL_PIPELINE_REQUIRED'),{code:'ORIGINAL_PIPELINE_REQUIRED'});
    rec.pipelines[id] ??= { schema: PIPELINE_SCHEMA, kind, id, status: 'RUNNING', steps: [], data: {}, createdAt: now() };
    return rec.pipelines[id];
  }
  const latest = (rec, kind, pred = () => true) => Object.values(rec.pipelines ?? {}).filter(p => p.kind === kind && pred(p)
    &&(!originalCalls.has(rec.session)||originalCalls.get(rec.session).selected.pipelineIds.includes(p.id))).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];

  // ------------------------------------------------------------------ C11-2 task settings snapshot (SNAPSHOT-CONTRACT.md)
  /** The verified snapshot a pipeline runs under; null for a pipeline without one (LEGACY, not captured, other kinds). */
  function snapshotOf(rec, p) {
    const ref = p?.data?.settingsSnapshot;
    if (!ref || typeof ref !== 'object' || ref.pruned) return null;
    const snapshot = rec.settingsSnapshots?.[p.id];
    verifyTaskSettingsSnapshot(snapshot, ref.sha256);
    return snapshot;
  }
  function executionOf(rec,p) {
    const snapshot=snapshotOf(rec,p);
    if(!snapshot?.execution)return null;
    const owner=currentOwner();owner?.assertCurrent();
    if(!owner)throw Object.assign(new Error('MEMBERSHIP_LOGIN_REQUIRED'),{code:'MEMBERSHIP_LOGIN_REQUIRED'});
    return taskExecutionFor(snapshot,{expectedSha256:p.data.settingsSnapshot.sha256,ownerKey:settingsHash(owner.accountOwner)});
  }
  function taskReportFor(rec,sessionId,target,readOnly = false) {
    const candidates=Object.values(rec.pipelines??{}).filter(p=>snapshotOf(rec,p)?.execution&&
      (!target||p.data?.workId===target.workId&&taskReportVersion(p.data?.version)===target.version&&(p.data?.task?.taskId??p.data?.taskId)===target.task.taskId));
    const selected=candidates.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    if(!selected)return null;
    const execution=executionOf(rec,selected),snapshot=snapshotOf(rec,selected);
    if(snapshot.task.sessionId!==sessionId)return null;
    const task=selected.data.task??{sessionId,taskId:selected.data.taskId??rec.identity?.taskId??snapshot.task.taskId};
    const ids=Object.values(rec.pipelines??{}).filter(p=>snapshotOf(rec,p)?.execution?.key===execution.key).map(p=>{executionOf(rec,p);return p.id;});
    const report=taskExecutionReport(rec,{task,pipelineIds:ids,defaultsRevision:execution.defaultsRevision});
    if(!report)return null;
    const running=readOnly?null:activeCalls.get(snapshot.task.sessionHandle);
    let stopBinding=null;
    if(running?.executionKey===execution.key&&!running.controller.signal.aborted&&!report.stop){
      const human=readArkTaskSource(running.exec,createArkSessionAuthority(ctx,config.workspace)),source=snapshot.execution.humanSource;
      if(source.sessionId===human.sessionId&&source.humanMessageId===human.humanMessageId&&source.contentSha256===human.contentSha256)stopBinding=execution.key;
    }
    return {...report,stopBinding};
  }
  // Register only with the existing App-owned service. Presets cannot publish a
  // root service; no additional task store or session-wide cancel is introduced.
  let taskControlRegistration=null;
  const taskControl={
    captureWork(bound,proofreadStartedAt,coverSource){
      const task=bound?.task,version=bound?.reservation?.version;
      const session=ctx.sessions?.get(task?.sessionId),header=session?.header;
      // The preset root stores Host data; the live session and private work bind the media workspace.
      if(!header||header.id!==task.sessionId||typeof header.cwd!=='string'||!header.cwd||bound.cwd!==header.cwd)return null;
      const handle=sidOf({session}),rec=records.get(handle);
      const failedRender=p=>{
        if(bound.status!=='FAILED'||bound.reservation.status!=='FAILED'||bound.receipt||bound.artifacts?.length||p.data?.stepsPruned)return false;
        const step=p.steps?.findLast(s=>s.stage==='render'&&s.name==='video_settings_render'&&s.operationId===bound.reservation.operationId);
        const saved=step?.renderInput,request=saved?.request,original=bound.snapshot;
        const source=original?.ingest?.originalSource === undefined ? original?.source : original.ingest.originalSource;
        return step?.toolOutcome==='RETURNED'&&!!step.end&&!!step.code
          &&request?.operationId===bound.reservation.operationId&&sameIdentity(request.task,task)
          &&saved.requestSha256===fullDigest(request)&&saved.argsSha256===fullDigest(p.data.args)
          &&saved.humanSource===p.data.humanSource&&saved.settingsSha256===p.data.settingsSnapshot?.sha256
          &&saved.ownerKey===fullDigest(header.accountOwner)&&typeof source?.path==='string'&&source.path.length>0
          &&/^[a-f0-9]{64}$/u.test(source.sha256??'')&&request.source?.path===source.path&&request.source.sha256===source.sha256
          &&['attemptId','transcriptSha256','dialogue','ranges','reason'].every(key=>sameIdentity(request.selectionPlan?.[key]??null,original?.dialoguePlan?.[key]??null));
      };
      // A generation may have been collected outside its original pipeline. An actual
      // postprocess tool call can identify the original settings without a rendered receipt.
      const generatedSource=p=>{
        if(!coverSource||bound.status!=='COMPLETED'||bound.reservation.status!=='COMPLETED'||bound.receipt||
          bound.record?.status!=='PRODUCTION_FAILED'||bound.record.production?.tool!=='host_generation_delivery'||
          bound.record.production.video_sha256!==coverSource.sha256||!bound.artifacts?.some(a=>a.kind==='video'&&a.sha256===coverSource.sha256)||
          !bound.preparationBinding?.durableJobId||bound.preparationBinding.workId!==bound.reservation.workId||
          bound.preparationBinding.version!==version||!sameIdentity(bound.preparationBinding.task,task)||
          p.kind!=='produce'||!sameIdentity(p.data?.task,task)||p.data.redoOfVersion!==version)return false;
        const step=p.steps?.findLast(s=>s.stage==='render'&&s.name==='video_settings_render'),saved=step?.renderInput,request=saved?.request;
        return step?.toolOutcome==='RETURNED'&&!!step.end&&!!step.code&&request?.action==='render'&&step.operationId===request.operationId&&
          sameIdentity(request.task,task)&&request.redoOfVersion===version&&request.source?.path===coverSource.path&&request.source?.sha256===coverSource.sha256&&
          saved.requestSha256===fullDigest(request)&&saved.argsSha256===fullDigest(p.data.args)&&saved.ownerKey===fullDigest(header.accountOwner)&&
          saved.humanSource===p.data.humanSource&&saved.settingsSha256===p.data.settingsSnapshot?.sha256;
      };
      const matches=()=>Object.values(rec.pipelines??{}).filter(p=>coverSource?generatedSource(p):(p.data?.workId===bound.reservation.workId
        &&taskReportVersion(p.data.version)===version||failedRender(p))&&(p.data.task?.taskId??p.data.taskId)===task.taskId);
      const candidates=matches();if(!candidates.length)return null;
      const reject=()=>{throw Object.assign(new Error('TASK_EXECUTION_UNTRUSTED'),{code:'TASK_EXECUTION_UNTRUSTED'});};
      if(candidates.length!==1)reject();
      const p=candidates[0],ref=p.data.settingsSnapshot,owner=currentOwner();
      owner?.assertCurrent();
      if(!owner||!ref||typeof ref!=='object'||ref.pruned||typeof ref.sha256!=='string')reject();
      const ownerKey=settingsHash(owner.accountOwner),snapshot=settingsScope.get({sessionId:handle,pipelineId:p.id});
      const expected=ref.sha256,adopted=p.data.adoptedOutput,receipt=bound.receipt;
      // Creation precedes task allocation. Completed receipts bind that original
      // snapshot to the allocated task without changing its captured settings.
      const pp=p.data.postprocess,source=bound.snapshot?.ingest?.originalSource??bound.snapshot?.source;
      const allocatedGeneration=p.kind==='seedance'&&snapshot?.capturedBy==='seedance_generate'
        &&snapshot.task.taskId===task.sessionId&&p.data.taskId===task.taskId
        &&pp?.state==='POSTPROCESSED'&&pp.version===version&&pp.operationId===receipt?.operation_id
        &&typeof pp.durableJobId==='string'&&pp.durableJobId.length>0&&pp.durableJobId===p.data.durableJobId
        &&Number.isSafeInteger(pp.sourceVersion)&&pp.sourceVersion>0&&pp.sourceVersion<version
        &&pp.sourceBinding?.workId===bound.reservation.workId&&pp.sourceBinding.sourceVersion===pp.sourceVersion
        &&sameIdentity(pp.sourceBinding.task,task)&&sameIdentity(bound.snapshot?.task,task)
        &&typeof source?.path==='string'&&/^[a-f0-9]{64}$/u.test(source.sha256??'')
        &&pp.sourceBinding.source?.path===source.path&&pp.sourceBinding.source.sha256===source.sha256;
      const allocatedTask=allocatedGeneration||p.kind==='produce'&&snapshot?.capturedBy==='produce_video'
        &&snapshot.task.taskId===null&&sameIdentity(p.data.task,task)
        &&(bound.status==='COMPLETED'&&bound.reservation.status==='COMPLETED'&&receipt||failedRender(p));
      if(!snapshot||snapshot.ownerKey!==ownerKey||snapshot.task.sessionId!==task.sessionId||(snapshot.task.taskId!==task.taskId&&!allocatedTask)
        ||snapshot.task.pipelineId!==p.id||snapshot.task.sessionHandle!==handle||settingsHash(header.accountOwner)!==ownerKey
        ||header.origin!==undefined||header.parentSession!==undefined||header.delegationDepth!==undefined&&header.delegationDepth!==0
        ||!generatedSource(p)&&!failedRender(p)&&(!receipt||!adopted||adopted.workId!==bound.reservation.workId||adopted.version!==version
        ||adopted.task?.sessionId!==task.sessionId||adopted.task?.taskId!==task.taskId
        ||adopted.operationId!==receipt.operation_id||bound.reservation.operationId!==receipt.operation_id
        ||adopted.requestSha256!==receipt.request_sha256
        ||adopted.manifestSha256!==receipt.manifest_sha256||!/^[a-f0-9]{64}$/.test(receipt.request_sha256??''))
        ||settingsHash(bound.snapshot)!==bound.requestDigest)reject();
      const current=settingsScope.current(),actor=current&&rec.pipelines[current.task.pipelineId],repairOf=actor?.steps.at(-1)?.repairOf;
      // A stopped version can supply frozen media to a repair dispatched by a later human run.
      // Direct cards and background reads have no such live Host step.
      const scopedRepair=p.data.stop&&actor&&actor!==p&&actor.data.parentPipeline===p.id&&failedRender(p)
        &&repairOf?.workId===bound.reservation.workId&&repairOf.version===version
        &&sameIdentity(actor.data.task,task)&&current.execution?.key&&current.execution.key!==snapshot.execution?.key;
      const writer=scopedRepair?actor:p,writeSnapshot=scopedRepair?current:snapshot;
      const execution=taskExecutionFor(writeSnapshot,{expectedSha256:writer.data.settingsSnapshot.sha256,ownerKey});
      const bindings=ctx.get('videoSettingsBindings'),capture=bindings?.captureGenerationOwner;
      const key=Symbol.for('huizuo.task-settings.scope.v1'),global=globalThis[key];
      const bindingPin=fullDigest(bound),pipelinePin=fullDigest(p),headerPin=fullDigest(header);
      // A new card command can read a completed version after an earlier stop.
      // Keep its historical stop intact and enforce any later cancellation.
      const newCardCommand=Number.isSafeInteger(proofreadStartedAt)&&bound.status==='COMPLETED'
        &&bound.reservation.status==='COMPLETED'&&!!receipt;
      const blocksCommand=stop=>stop&&!(newCardCommand&&Date.parse(stop.requestedAt)<proofreadStartedAt
        &&Date.parse(stop.localBarrierAt)<proofreadStartedAt);
      const check=()=>{
        owner.assertCurrent();
        if(ctx.get('videoSettingsBindings')!==bindings||bindings.captureGenerationOwner!==capture
          ||globalThis[key]!==global||ctx.sessions.get(task.sessionId)!==session||session.header!==header
          ||header.cwd!==bound.cwd||records.get(handle)!==rec||rec.pipelines[p.id]!==p
          ||p.data.settingsSnapshot!==ref||ref.sha256!==expected
          ||rec.settingsSnapshots?.[p.id]!==snapshot)reject();
        if(scopedRepair){
          const running=activeCalls.get(handle),original=originalCalls.get(handle);
          if(rec.pipelines[actor.id]!==actor||rec.settingsSnapshots?.[actor.id]!==current)reject();
          if(original?.selected.pipelineId===actor.id)original.check(rec,actor);
          else if(running?.executionKey!==execution.key||running.exec.signal?.aborted||actor.data.humanSource!==humanRequestSource(running.exec))reject();
        }
        if(blocksCommand(writer.data.stop)||execution&&Object.values(rec.pipelines??{}).some(other=>
          rec.settingsSnapshots?.[other.id]?.execution?.key===execution.key&&blocksCommand(other.data?.stop)))reject();
      };
      // Byte-stream checks keep the owner, selected task and stop live. Revalidate
      // the complete captured inputs at file and write boundaries.
      const verify=()=>{
        check();
        if(fullDigest(header)!==headerPin||fullDigest(p)!==pipelinePin||fullDigest(bound)!==bindingPin||matches().length!==1)reject();
        taskExecutionFor(snapshot,{expectedSha256:expected,ownerKey});
        if(scopedRepair)taskExecutionFor(current,{expectedSha256:actor.data.settingsSnapshot.sha256,ownerKey});
      };
      verify();
      return Object.freeze({snapshot:writeSnapshot,check:verify,run:(fn,assertCurrent)=>{verify();return settingsScope.run(writeSnapshot,fn,{check,assertCurrent,
        ...(allocatedTask||scopedRepair?{task:Object.freeze({...task})}:{})});},
        assertSettings:verify});
    },
    diagnoseAdmission(agent,name){return {liveSession:ctx.sessions.get(agent?.session?.header?.id)===agent?.session,toolVisible:!!ctx.tools.get(name,agent),toolMatches:ctx.tools.get(name,agent)===definitions.get(name),configuredRootMatches:agent?.session?.header?.cwd===config.workspace};},
    accepts(agent,name){
      const session=agent?.session;
      // The preset's configured root stores execution data; members can work in
      // other registered folders. Bind the actual live session and scoped tool.
      return !!session&&definitions.has(name)&&ctx.sessions.get(session.header?.id)===session&&ctx.tools.get(name,agent)===definitions.get(name);
    },
    async resume(selected,{agent,signal,assertCurrent,readRecord,allowActive = false,parent,rootCallId}){
      const reject=()=>{throw Object.assign(new Error('ORIGINAL_RUN_CHANGED'),{code:'ORIGINAL_RUN_CHANGED'});};
      assertCurrent();signal.throwIfAborted();
      if(!this.accepts(agent,selected.name)||agent.session.header.id!==selected.sessionId)reject();
      const sid=sidOf({agent}),rec=records.get(sid);
      if(sid!==selected.sessionHandle||active.has(sid)&&!allowActive||originalCalls.has(sid))reject();
      const owner=currentOwner();owner?.assertCurrent();
      const source=()=>({header:agent.session.header,human:readArkTaskSource({agent},createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false}),
        ownerKey:settingsHash(owner.accountOwner),sessionHandle:sid});
      if(!isDeepStrictEqual(selectOriginalRun(rec,source(),{allowContinuation:selected.continuation!==undefined}),selected)
        ||fullDigest(readRecord())!==fullDigest(rec))reject();
      const root=rec.pipelines[selected.pipelineId],failedNotStarted=root.steps.findLast(step=>step.stage==='render'
        &&step.state==='FAILED'&&step.execution?.state==='NOT_STARTED'&&step.renderInput?.request?.selectionPlan);
      // A proven pre-media rejection resumes with the exact journaled plan, not a fresh selection request. UNKNOWN never
      // takes this path: it retains the original read/recovery guards instead of replaying a render.
      const selectedCall=failedNotStarted?{...selected,args:{selectionPlan:{
        ...structuredClone(failedNotStarted.renderInput.request.selectionPlan),
        operationId:failedNotStarted.renderInput.request.operationId??failedNotStarted.operationId,
      }}}:selected;
      const callId='original-run-'+randomUUID(),run=rec.taskRuns[selected.runId];
      const pinned=selected.pipelineIds.map(id=>{
        const p=rec.pipelines[id];return {id,kind:p.kind,fields:Object.fromEntries(['task','taskId','workId','version','jobPath','approvalPath','durableJobId','manifestPath','manifestBinding','publishBinding','prepareCallId']
          .filter(k=>p.data[k]!==undefined).map(k=>[k,structuredClone(p.data[k])]))};
      });
      let journal=fullDigest(rec);
      const original={selected:selectedCall,callId,allowActive,
        check(record,p){
          assertCurrent();signal.throwIfAborted();owner.assertCurrent();
          if(!taskControl.accepts(agent,selected.name)||record!==records.get(sid)||record.taskRuns?.[selected.runId]!==run)reject();
          const human=source().human,expected=selected.continuation??selected.human;
          if(human.humanMessageId!==expected.humanMessageId||human.contentSha256!==expected.contentSha256
            ||human.rawText!==expected.text||run.result.stop||run.bindings.some(b=>b.released))reject();
          const root=record.pipelines[selected.pipelineId],snapshot=snapshotOf(record,root),originalHuman=selected.human;
          if(human.capturedAt!==expected.capturedAt||root.data.humanSource!==fullDigest([run.sessionId,originalHuman.humanMessageId,originalHuman.contentSha256,originalHuman.planContext??null]))reject();
          const taskBinding=run.bindings.length===1?run.bindings[0]:null;
          // The verified cover-base read allocates the previously null task binding to the task already in the snapshot.
          // Compare that one transition to its original null value; every other binding field remains hash-pinned.
          const deferredTask=selected.name==='produce_video'&&root.data.args?.coverOnly===true&&root.data.coverBase
            &&!pinned.find(pin=>pin.id===selected.pipelineId)?.fields.task
            &&taskBinding?.pipelineId===selected.pipelineId&&typeof snapshot.task.taskId==='string'
            &&taskBinding.taskId===snapshot.task.taskId&&snapshot.task.taskId===record.identity?.taskId
            &&root.data.task?.sessionId===run.sessionId&&root.data.task.taskId===snapshot.task.taskId;
          const bindings=deferredTask?[{...taskBinding,taskId:null}]:run.bindings;
          if(settingsHash({sentence:run.sentence,plan:run.plan,bindings,args:root.data.args,snapshot})!==selected.bindingSha256)reject();
          for(const pin of pinned){const current=record.pipelines[pin.id];
            if(!current||current.kind!==pin.kind||current.data.stop||current.status==='SUPERSEDED'
              ||Object.entries(pin.fields).some(([k,v])=>!isDeepStrictEqual(v,current.data[k])))reject();
          }
          if(p&&!selected.pipelineIds.includes(p.id))reject();
          // Native result middleware also saves this same record. Accept that
          // exact cache image, never an unrelated disk writer or a replacement.
          const disk=fullDigest(readRecord());if(disk!==journal&&disk!==fullDigest(record))reject();
          journal=disk;
        },
        saved(record){const disk=readRecord();if(fullDigest(disk)!==fullDigest(record))reject();journal=fullDigest(disk);},
        adoptOutput(record,p,receipt){
          this.check(record,p);
          if(p.kind==='seedance')retainPostprocessSource(p);
          else p.data.sourceOutput??={version:p.data.version??null,workId:p.data.workId??null,manifestPath:p.data.manifestPath??null};
          adoptRender(p,receipt);
          // Only a verified original-operation result may advance these
          // output fields. Original task/provider locators stay pinned.
          const pin=pinned.find(pin=>pin.id===p.id);
          for(const field of ['version','workId','manifestPath'])pin.fields[field]=structuredClone(p.data[field]);
          this.check(record,p);
        },
      };
      original.check(rec);originalCalls.set(sid,original);
      try{return await executeNestedTool(ctx,{name:selected.name,arguments:structuredClone(original.selected.args),agent,signal,callId,
        ...parent===undefined?{}:{parent},...rootCallId===undefined?{}:{rootCallId}});}
      finally{originalCalls.delete(sid);}
    },
    stopRunReport(request) {
      const fail = code => { throw Object.assign(new Error(code),{code}); };
      if(!request || Object.keys(request).sort().join(',')!=='requestId,runId,sessionId'
        || typeof request.requestId!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.requestId))
        fail('RUN_REPORT_BINDING_INVALID');
      const {requestId,...target}=request,rows=this.readRunReport(target);
      if(rows.length!==1)fail('RUN_REPORT_UNAVAILABLE');
      const session=ctx.sessions.get(target.sessionId);
      if(!session)fail('RUN_WORKER_UNAVAILABLE');
      const sid=sidOf({session}),rec=records.get(sid),run=rec.taskRuns[target.runId],owner=currentOwner();
      const payloadSha256=settingsHash({action:'stop',...target}),prior=rec.runActions?.[requestId];
      const acknowledge=()=>{
        if(run.stopError)fail(run.stopError);
        return {runId:run.id,requestId,state:run.stopCompletion?'STOPPED':'STOPPING',revision:run.report.revision};
      };
      if(prior){
        if(prior.action!=='stop'||prior.runId!==run.id||prior.payloadSha256!==payloadSha256)fail('RUN_ACTION_CONFLICT');
        return acknowledge();
      }
      if(!['RUNNING','STOPPING'].includes(rows[0].report.state))fail('RUN_NOT_RUNNING');
      const ids=run.bindings.map(binding=>binding.pipelineId),pipelines=ids.map(id=>rec.pipelines[id]);
      if(!ids.length||pipelines.some(p=>!p||snapshotOf(rec,p)?.execution?.key!==run.id))fail('RUN_REPORT_BINDING_INVALID');
      const activeCall=activeCalls.get(sid),running=activeCall?.executionKey===run.id?activeCall:null;
      const jobs=pipelines.filter(p=>p.kind==='seedance'&&p.data.durableJobId).flatMap(p=>p.data.batch
        ? p.data.batch.items.filter(item=>item.jobId&&item.receipt?.phase!=='DELIVERED').map(item=>({
          workId:item.workId,version:taskReportVersion(item.version),durableJobId:item.jobId}))
        : [{workId:p.data.sourceOutput?.workId??p.data.workId,version:taskReportVersion(p.data.sourceOutput?.version??p.data.version),
          durableJobId:p.data.durableJobId}]);
      const durable=serviceIdentity(ctx.get('arkGenerationDurable')),cancel=durable?.cancelOriginalAndWait;
      if(jobs.length&&typeof cancel!=='function')fail('RUN_WORKER_UNAVAILABLE');
      const check=()=>{
        owner.assertCurrent();
        if(ctx.sessions.get(target.sessionId)!==session||records.get(sid)!==rec||rec.taskRuns[run.id]!==run
          ||jobs.length&&(serviceIdentity(ctx.get('arkGenerationDurable'))!==durable||durable.cancelOriginalAndWait!==cancel))fail('RUN_WORKER_CHANGED');
      };
      check();
      if(Object.keys(rec.runActions??{}).length>=1024)fail('RUN_ACTION_HISTORY_FULL');
      (rec.runActions??={})[requestId]={action:'stop',runId:run.id,payloadSha256,requestedAt:now()};
      markTaskStopped(rec,ids);
      const saved=records.save(sid,rec)!==false;
      if(!saved)run.stopError='TASK_RECORD_UNAVAILABLE';
      running?.controller.abort(Object.assign(new Error('TASK_STOPPED'),{code:'TASK_STOPPED',kind:'user'}));
      // The barrier prevents dispatch. Completion requires every original worker's actual closure.
      const uncertain=!running&&pipelines.some(p=>(p.steps??[]).some(step=>step.state==='STARTED'));
      const completions=jobs.map(input=>Promise.resolve().then(()=>{check();return cancel.call(durable,input);}));
      if(running)completions.push(running.done);
      void Promise.all(completions).then(()=>{
        check();
        if(uncertain)fail('RUN_WORKER_CLOSURE_UNKNOWN');
        if(!saved)return;
        run.stopCompletion={finishedAt:now()};
        if(records.save(sid,rec)===false){delete run.stopCompletion;fail('TASK_RECORD_UNAVAILABLE');}
      }).catch(error=>{
        run.stopError=typeof error?.code==='string'?error.code:'RUN_WORKER_CLOSURE_UNKNOWN';
        records.save(sid,rec);
      });
      if(!saved)fail('TASK_RECORD_UNAVAILABLE');
      return acknowledge();
    },

    async regenerateRunReport(request, options) {
      const fail=code=>{throw Object.assign(new Error(code),{code});};
      if(!request||Object.keys(request).sort().join(',')!=='requestId,runId,sessionId,stepId,version,workId'
        ||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.requestId??'')
        ||!Number.isSafeInteger(request.version)||request.version<1
        ||!['stepId','workId'].every(k=>typeof request[k]==='string'&&/^[A-Za-z0-9._:-]{1,200}$/.test(request[k])))
        fail('RUN_REPORT_BINDING_INVALID');
      options.assertCurrent();options.signal?.throwIfAborted();
      const target={sessionId:request.sessionId,runId:request.runId},rows=this.readRunReport(target);
      if(rows.length!==1)fail('RUN_REPORT_UNAVAILABLE');
      const agent=options.agent,session=ctx.sessions.get(request.sessionId);
      if(!session||agent?.session!==session||!this.accepts(agent,'seedance_generate'))fail('RUN_WORKER_UNAVAILABLE');
      const sid=sidOf({agent}),rec=records.get(sid),parent=rec.taskRuns[request.runId],owner=currentOwner();
      const {requestId,...payload}=request,payloadSha256=settingsHash({action:'regenerate',...payload}),prior=rec.runActions?.[requestId];
      const ack=action=>({runId:request.runId,requestId,newRunId:action.newRunId,state:action.error?'FAILED':'ACCEPTED'});
      if(prior){
        if(prior.action!=='regenerate'||prior.payloadSha256!==payloadSha256)fail('RUN_ACTION_CONFLICT');
        const child=rec.taskRuns[prior.newRunId];
        if(!child||child.ownerKey!==parent.ownerKey||child.parentRunId!==parent.id||child.sessionId!==parent.sessionId)
          fail('RUN_REPORT_BINDING_INVALID');
        return ack(prior);
      }
      if(active.has(sid)||originalCalls.has(sid)||regenerationCalls.has(sid))fail('PIPELINE_BUSY');
      const report=rows[0].report,step=report.steps.find(row=>row.stepId===request.stepId);
      const item=step?.results.find(row=>row.kind==='work_version'&&row.workId===request.workId&&row.version===request.version);
      if(!['DONE','PARTIAL','FAILED','STOPPED'].includes(report.state)||report.steps.some(row=>row.state==='UNKNOWN')
        ||step?.kind!=='generate'||step.state!=='DONE'||!item||!item.regenerable)fail('RUN_NOT_REGENERABLE');
      const source=rec.pipelines[step.stepId],original=snapshotOf(rec,source);
      if(!source||source.kind!=='seedance'||!original||original.execution?.key!==parent.id
        ||!source.data.durableJobId||parent.bindings.filter(b=>b.pipelineId===source.id).length!==1)
        fail('RUN_REPORT_BINDING_INVALID');
      const locator={workId:source.data.sourceOutput?.workId??source.data.workId,
        version:taskReportVersion(source.data.sourceOutput?.version??source.data.version),durableJobId:source.data.durableJobId};
      if(locator.workId!==request.workId||locator.version!==request.version)fail('RUN_REPORT_BINDING_INVALID');
      const durable=serviceIdentity(ctx.get('arkGenerationDurable')),read=durable?.readOriginal;
      if(typeof read!=='function')fail('ORIGINAL_QUERY_REQUIRED');
      const originalStatus=read.call(durable,locator);
      if(originalStatus?.then||originalStatus?.workId!==locator.workId||originalStatus.version!==locator.version
        ||originalStatus.durableJobId!==locator.durableJobId||originalStatus.status?.durableJobId!==locator.durableJobId
        ||originalStatus.status.phase!=='DELIVERED')fail('ORIGINAL_OUTCOME_UNKNOWN');
      const pin=settingsHash({args:source.data.args,settings:original,locator,origin:parent.origin,sentence:parent.sentence});
      const action={requestId,parentRunId:parent.id,stepId:request.stepId,workId:request.workId,version:request.version};
      const human={sessionId:parent.sessionId,humanMessageId:parent.sentence.humanMessageId,contentSha256:parent.sentence.contentSha256,
        rawText:parent.sentence.text,capturedAt:parent.sentence.capturedAt,turn:parent.origin.turn};
      const check=()=>{
        options.assertCurrent();owner.assertCurrent();options.signal?.throwIfAborted();
        if(ctx.sessions.get(request.sessionId)!==session||agent.session!==session||records.get(sid)!==rec
          ||rec.taskRuns[parent.id]!==parent||serviceIdentity(ctx.get('arkGenerationDurable'))!==durable||durable.readOriginal!==read
          ||settingsHash({args:source.data.args,settings:snapshotOf(rec,source),locator:{
            workId:source.data.sourceOutput?.workId??source.data.workId,
            version:taskReportVersion(source.data.sourceOutput?.version??source.data.version),durableJobId:source.data.durableJobId},
            origin:parent.origin,sentence:parent.sentence})!==pin)fail('RUN_REPORT_BINDING_INVALID');
      };
      check();
      if(typeof options.start!=='function'||Object.keys(rec.runActions??{}).length>=1024)fail('RUN_ACTION_HISTORY_FULL');
      let child,p,reservation;
      withRunReportRegeneration({agent,human,action,check},()=>{
        const exec={agent,callId:'run-report-regenerate-'+requestId,signal:options.signal};
        const execution=captureTaskExecution(exec,{sessionAuthority:createArkSessionAuthority(ctx,config.workspace),ownerKey:parent.ownerKey});
        const pipelineId='seedance:regenerate-'+execution.key;
        if(rec.taskRuns[execution.key]||rec.pipelines[pipelineId])fail('RUN_ACTION_CONFLICT');
        p={schema:PIPELINE_SCHEMA,kind:'seedance',id:pipelineId,status:'RUNNING',steps:[],createdAt:now(),
          data:{args:structuredClone(source.data.args),mode:'generate',humanSource:humanRequestSource(exec)}};
        const snapshot=regenerationTaskSettingsSnapshot(original,{execution,pipelineId});
        p.data.settingsSnapshot={sha256:snapshot.sha256,capturedAt:snapshot.capturedAt};
        rec.pipelines[p.id]=p;(rec.settingsSnapshots??={})[p.id]=snapshot;
        captureTaskRun(rec,{snapshot,execution:taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey:parent.ownerKey}),
          expectedSha256:snapshot.sha256,ownerKey:parent.ownerKey,human,origin:parent.origin});
        child=rec.taskRuns[execution.key];child.parentRunId=parent.id;child.uiAction=structuredClone(action);
        reservation={action:'regenerate',runId:parent.id,newRunId:child.id,pipelineId:p.id,payloadSha256,requestedAt:now()};
        (rec.runActions??={})[requestId]=reservation;
        // No worker is offered until the exact child and UUID are durable.
        if(records.save(sid,rec)===false){
          delete rec.runActions[requestId];delete rec.taskRuns[child.id];delete rec.pipelines[p.id];delete rec.settingsSnapshots[p.id];
          fail('TASK_RECORD_UNAVAILABLE');
        }
      });
      const failed=error=>{
        reservation.error=typeof error?.code==='string'?error.code:'RUN_WORKER_UNAVAILABLE';
        p.status='NEEDS_ATTENTION';p.data.lastError={code:reservation.error,retryable:false};
        save(sid,rec);
      };
      const execute=async signal=>{
        const call={callId:'run-report-regenerate-'+requestId,pipelineId:p.id,runId:child.id};
        try{
          check();signal?.throwIfAborted();
          if(active.has(sid)||originalCalls.has(sid)||regenerationCalls.has(sid)||reservation.startedAt)fail('RUN_WORKER_UNAVAILABLE');
          reservation.startedAt=now();save(sid,rec);
          regenerationCalls.set(sid,call);
          return await withRunReportRegeneration({agent,human,action,check},()=>executeNestedTool(ctx,{
            name:'seedance_generate',arguments:structuredClone(p.data.args),agent,signal,callId:call.callId}));
        }catch(error){failed(error);throw error;}
        finally{if(regenerationCalls.get(sid)===call)regenerationCalls.delete(sid);}
      };
      try{check();options.start(execute);}
      catch(error){failed(error);}
      return ack(reservation);
    },

    async readRunReportAccount(request, observed, options) {
      const fail=code=>{throw Object.assign(new Error(code),{code});};
      if(!request||Object.keys(request).sort().join(',')!=='requestId,runId,sessionId'
        ||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(request.requestId??''))fail('RUN_REPORT_BINDING_INVALID');
      const {requestId,...target}=request,rows=this.readRunReport(target,observed);
      if(rows.length!==1||!rows[0].report.actions.account.available)fail('RUN_REPORT_UNAVAILABLE');
      const sid=sidOf({session:{id:target.sessionId}}),rec=records.get(sid),run=rec.taskRuns[target.runId],owner=currentOwner();
      const job=rows[0].report.cost.jobs[0],candidates=run.bindings.map(b=>rec.pipelines[b.pipelineId])
        .filter(p=>p?.kind==='seedance'&&p.data.durableJobId===job.jobId);
      if(candidates.length!==1)fail('RUN_REPORT_BINDING_INVALID');
      const p=candidates[0],input={workId:p.data.sourceOutput?.workId??p.data.workId,
        version:taskReportVersion(p.data.sourceOutput?.version??p.data.version),durableJobId:job.jobId};
      const service=serviceIdentity(ctx.get('arkGenerationDurable')),read=service?.readAccountOriginal;
      if(typeof read!=='function')fail('ACCOUNT_QUERY_UNAVAILABLE');
      const check=()=>{
        options.signal?.throwIfAborted();options.assertCurrent();owner.assertCurrent();
        if(serviceIdentity(ctx.get('arkGenerationDurable'))!==service||service.readAccountOriginal!==read||records.get(sid)!==rec
          ||rec.taskRuns[run.id]!==run||this.readRunReport(target,observed).length!==1)fail('RUN_REPORT_BINDING_INVALID');
      };
      check();const value=await read.call(service,input,{signal:options.signal,assertCurrent:check});check();
      const reports=Object.values(rec.taskRuns??{}).filter(row=>row.ownerKey===run.ownerKey&&row.sessionId===run.sessionId)
        .map(row=>storedRunReport(rec,{ownerKey:run.ownerKey,sessionId:run.sessionId,runId:row.id})).filter(Boolean);
      return {...value,tasks:value.tasks.map(task=>{
        const matches=task.jobId?reports.filter(report=>report.cost.jobs.some(j=>j.jobId===task.jobId&&j.providerTaskId===task.providerTaskId)):[];
        return {...task,runId:matches.length===1?matches[0].runId:null};
      })};
    },
    readRunReport(target, observed) {
      const invalid = () => { throw Object.assign(new Error('RUN_REPORT_BINDING_INVALID'), {code:'RUN_REPORT_BINDING_INVALID'}); };
      if (!target || typeof target !== 'object' || Array.isArray(target)
        || Object.keys(target).some(key => !['sessionId','runId','turn'].includes(key))
        || typeof target.sessionId !== 'string' || !target.sessionId || target.sessionId.length > 200
        || (Object.hasOwn(target,'runId') === Object.hasOwn(target,'turn'))
        || (Object.hasOwn(target,'runId') ? !/^[a-f0-9]{64}$/.test(target.runId)
          : !Number.isSafeInteger(target.turn) || target.turn < 0)) invalid();
      const owner = currentOwner(); owner?.assertCurrent();
      if (!owner) return [];
      const ownerKey = settingsHash(owner.accountOwner);
      const session = ctx.sessions?.get(target.sessionId), header = session?.header ?? observed?.header;
      if (!header || header.id !== target.sessionId || header.cwd !== (observed?.workspace ?? config.workspace)
        || settingsHash(header.accountOwner) !== ownerKey) return [];
      const rec = records.get(sidOf({session:{id:target.sessionId}}));
      const runs = Object.values(rec.taskRuns ?? {}).filter(run => run.ownerKey === ownerKey && run.sessionId === target.sessionId
        && (target.runId !== undefined ? run.id === target.runId : run.origin?.turn === target.turn));
      if (runs.length > 16) invalid();
      const result = [];
      for (const run of runs) {
        if (!run.origin) continue; // Historical records without observed native origin are not guessed.
        const origin = run.origin;
        if (Object.keys(origin).sort().join(',') !== 'callId,humanMessageId,turn,turnStartSeq'
          || !Number.isSafeInteger(origin.turn) || origin.turn < 0
          || !Number.isSafeInteger(origin.turnStartSeq) || origin.turnStartSeq < 0
          || origin.humanMessageId !== run.sentence.humanMessageId
          || typeof origin.callId !== 'string' || !origin.callId || origin.callId.length > 200) invalid();
        if(run.sessionHandle!==rec.session)invalid();
        const report = storedRunReport(rec,{ownerKey,sessionId:target.sessionId,runId:run.id});
        if (!report) continue;
        validateRunReport(report);
        if (report.runId !== run.id) invalid();
        result.push({sessionId:target.sessionId,ownerKey,origin:structuredClone(origin),report});
      }
      owner.assertCurrent();
      return result;
    },
    // Read-only, operation-scoped stop evidence. A stop is only ever reported for the operation whose
    // own step was still open at the stop barrier of its own pipeline inside a stopped run of this
    // member's session. Nothing is written, resumed or adopted.
    readOperationStop(target, observed) {
      const invalid = () => { throw Object.assign(new Error('OPERATION_STOP_BINDING_INVALID'), {code:'OPERATION_STOP_BINDING_INVALID'}); };
      if (!target || typeof target !== 'object' || Array.isArray(target)
        || Object.keys(target).sort().join(',') !== 'operationId,sessionId,taskId'
        || ![target.sessionId, target.taskId, target.operationId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 200)) invalid();
      const owner = currentOwner(); owner?.assertCurrent();
      if (!owner) return null;
      const ownerKey = settingsHash(owner.accountOwner);
      const session = ctx.sessions?.get(target.sessionId), header = session?.header ?? observed?.header;
      if (!header || header.id !== target.sessionId || header.cwd !== (observed?.workspace ?? config.workspace)
        || settingsHash(header.accountOwner) !== ownerKey) return null;
      const rec = records.get(sidOf({session:{id:target.sessionId}}));
      const at = value => (typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);
      const runs = [];
      for (const run of Object.values(rec.taskRuns ?? {})) {
        if (run?.ownerKey !== ownerKey || run.sessionId !== target.sessionId || run.sessionHandle !== rec.session
          || run.result?.status !== 'STOPPED') continue;
        const steps = [];
        for (const step of run.steps ?? []) {
          if (step?.operationId !== target.operationId) continue;
          const data = rec.pipelines?.[step.pipelineId]?.data;
          if ((data?.task?.taskId ?? data?.taskId ?? null) !== target.taskId) continue;
          if (data?.task?.sessionId !== undefined && data.task.sessionId !== target.sessionId) continue;
          const barrier = at(data?.stop?.localBarrierAt), started = at(step.startedAt);
          if (barrier === null || started === null || started > barrier) continue;
          // A step that already ended before the barrier was not interrupted by this stop.
          if (step.endedAt !== null && step.endedAt !== undefined && (at(step.endedAt) === null || at(step.endedAt) < barrier)) continue;
          steps.push({ pipelineId: step.pipelineId, stage: step.stage ?? null, tool: step.tool ?? null, callId: step.callId ?? null,
            operationId: step.operationId, state: step.state ?? null, startedAt: step.startedAt, endedAt: step.endedAt ?? null });
        }
        if (steps.length) runs.push({ run, steps });
      }
      owner.assertCurrent();
      // No evidence, or more than one stopped run for the same operation, is never guessed.
      if (runs.length !== 1) return null;
      const { run, steps } = runs[0], stop = rec.pipelines?.[steps[0].pipelineId]?.data?.stop;
      return { sessionId: target.sessionId, taskId: target.taskId, operationId: target.operationId, runId: run.id,
        status: run.result.status,
        stop: { requestedAt: stop.requestedAt ?? null, localBarrierAt: stop.localBarrierAt ?? null, remoteAccepted: stop.remoteAccepted === true },
        steps };
    },
    publicationReceipts(target,{header}) {
      const owner=currentOwner();
      if(!owner||header?.id!==target.task.sessionId||settingsHash(header.accountOwner)!==settingsHash(owner.accountOwner))return null;
      owner.assertCurrent();
      const sid=sidOf({session:{id:header.id}}),rec=records.get(sid),bindings=new Map();
      for(const p of Object.values(rec.pipelines??{})){
        const d=p.data;
        if(p.kind!=='publish'||!(d?.taskIntentId||Object.values(d?.platforms??{}).some(row=>row?.root)||d?.republications?.length)
          ||d.manifestBinding?.owner!==publicationOwner(sid,rec))continue;
        const path=d.manifestPath,manifestSha256=d.manifestBinding.manifests?.[path];
        if(!manifestSha256)continue;
        let manifest;
        try {
          const bytes=config.readFile?config.readFile(path):readFileSync(wsPath(path));
          if(createHash('sha256').update(bytes).digest('hex')!==manifestSha256)continue;
          manifest=JSON.parse(bytes);
        } catch {continue;}
        if(manifest.work_id!==target.workId||manifest.version!==target.version||manifest.session_id!==header.id||
          manifest.task_id!==target.task.taskId||!target.videoHashes.includes(manifest.video?.sha256))continue;
        // One binding per root intent: the pipeline's, a row's own, and the earlier ones a republication kept.
        const take=(root,platform,row)=>{
          if(!root)return;
          const key=root+':'+manifestSha256;
          const binding=bindings.get(key)??{intentId:root,manifestSha256,packageId:manifest.package_id,
            videoSha256:manifest.video.sha256,accounts:Object.fromEntries(Object.entries(manifest.platforms??{}).map(([name,value])=>
              [name,typeof value?.account==='string'?value.account:'current_session']))};
          bindings.set(key,binding);
          const proof=row?.committedSubmitAttempt;
          if(!PLATFORMS.includes(platform)||!Object.hasOwn(binding.accounts,platform)||!proof||
            !/^[a-f0-9]{64}$/.test(proof.intentId??'')||proof.intentId!==row.intentId||proof.manifestSha256!==manifestSha256)return;
          const attempts=binding.submitAttempts??=[];
          if(!attempts.some(attempt=>attempt.platform===platform&&attempt.intentId===proof.intentId))
            attempts.push({platform,intentId:proof.intentId});
        };
        take(d.taskIntentId,null,null);
        for(const [platform,row] of Object.entries(d.platforms??{}))take(row?.root??d.taskIntentId,platform,row);
        for(const earlier of d.republications??[])for(const [platform,row] of Object.entries(earlier.prior?.platforms??{}))
          take(row?.root??earlier.prior.roots?.[platform],platform,row);
      }
      owner.assertCurrent();
      return bindings.size?[...bindings.values()]:null;
    },
    read(target, observed){
      const session=ctx.sessions?.get(target.task.sessionId),header=session?.header??observed?.header;
      if(!header||header.id!==target.task.sessionId||header.cwd!==config.workspace)return null;
      const owner=currentOwner();owner?.assertCurrent();
      if(!owner||settingsHash(header.accountOwner)!==settingsHash(owner.accountOwner))return null;
      const handle=sidOf({session:{id:target.task.sessionId}});
      const rec=records.get(handle),saved=taskRunReport(rec,{ownerKey:settingsHash(owner.accountOwner),target});
      // Live cancellation still comes only from the active, verified snapshot.
      // Persisted evidence remains readable after that short snapshot is pruned.
      return session ? taskReportFor(rec,target.task.sessionId,target)??saved
        : saved??taskReportFor(rec,target.task.sessionId,target,true);
    },
    // R71 C2/C3 (R71-RESUME-CONTRACT §4): chat D's delivery queue. Read-only, same account only; never submits, renders
    // or creates an order. accountKey is the Host owner key (settingsHash of the member's accountOwner).
    resolveOriginalTask(request){
      const owner=currentOwner();
      if(!owner||typeof request?.accountKey!=='string'||settingsHash(owner.accountOwner)!==request.accountKey)return null;
      if(typeof request.sessionId!=='string'||!request.sessionId)return null;
      const session=ctx.sessions?.get(request.sessionId),header=session?.header;
      // A session that is not live (closed, or the App is still starting) is not an account mismatch: say so.
      if(!header)return {action:'NONE',reason:'SESSION_NOT_LIVE',sessionId:request.sessionId};
      if(header.id!==request.sessionId||settingsHash(header.accountOwner)!==request.accountKey)return null;
      const sid=sidOf({session}),rec=records.get(sid);
      const str=v=>typeof v==='string'&&v.length>0;
      const runs=Object.values(rec.taskRuns??{}).filter(r=>r?.ownerKey===request.accountKey&&r.sessionId===request.sessionId);
      const match=runs.filter(r=>(r.plan?.items??[]).some(i=>{
        const d=rec.pipelines?.[i.id]?.data??{};
        return str(request.taskId)&&(d.task?.taskId??d.taskId)===request.taskId
          ||str(request.durableJobId)&&d.durableJobId===request.durableJobId
          ||str(request.workId)&&[d,d.sourceOutput??{}].some(o=>o.workId===request.workId&&(request.version===undefined||o.version===request.version));
      }));
      if(!match.length)return {action:'NONE',reason:'TASK_NOT_FOUND',sessionId:request.sessionId};
      if(match.length>1)return {action:'NONE',reason:'TASK_AMBIGUOUS',sessionId:request.sessionId,runIds:match.map(r=>r.id)};
      const resolved=resolveResumeTarget(rec,{ownerKey:request.accountKey,sessionHandle:sid,sessionId:request.sessionId,card:{runId:match[0].id},choice:null});
      const p=rec.pipelines?.[resolved.pipelineId],o=resolved.stepOutcomes??(p?stepOutcomes(rec,p.id):null);
      // The binding D may write a card under is verified against the frozen snapshot and the current owner, never echoed.
      let verified=false;try{verified=!!p&&!!executionOf(rec,p);}catch{verified=false;}
      const step=name=>o?.steps.find(x=>x.step===name);
      const produced=step('render')?.state==='DONE'||step('collect')?.state==='DONE';
      const action=resolved.decision==='NONE'||!verified?'NONE':o?.resumeAction==='READ_ORIGINAL'?'READ_ORIGINAL'
        :produced&&step('card')?.state!=='DONE'?'FILL_CARD'
        :['RUN_LOCAL','NEEDS_PERSON'].includes(o?.resumeAction)?'CONTINUE':'NONE';
      return {runId:match[0].id,pipelineId:resolved.pipelineId??null,kind:p?.kind??null,taskId:p?.data?.task?.taskId??p?.data?.taskId??null,sessionId:request.sessionId,
        workId:p?.data?.workId??null,version:p?.data?.version??null,operationId:p?.data?.adoptedOutput?.operationId??p?.data?.selectionContext?.operationId??null,durableJobId:p?.data?.durableJobId??null,
        binding:verified?{snapshotSha256:p.data.settingsSnapshot.sha256,requestDigest:p.data.adoptedOutput?.requestSha256??null,humanMessageId:match[0].sentence?.humanMessageId??null,ownerKey:match[0].ownerKey}:null,
        stepOutcomes:o,action,reason:verified?resolved.reason:'BINDING_UNVERIFIED'};
    },
    currentFollowupIntents({sessionId}) {
      const header = ctx.sessions?.get(sessionId)?.header;
      if (!header || header.id !== sessionId) return null;
      const rec = records.get(sidOf({session:{id:sessionId}})), id = rec?.identity;
      if (id?.sessionId !== sessionId || !id.workId || !id.taskId || !Number.isSafeInteger(id.latestVersion)) return null;
      const output = latest(rec, 'produce', p => p.status === 'DONE' && p.data.workId === id.workId
        && p.data.version === id.latestVersion && p.data.task?.sessionId === sessionId && p.data.task.taskId === id.taskId);
      if (!output?.data.videoSha256) return null;
      const refs = this.publicationReceipts({task:output.data.task,workId:id.workId,version:id.latestVersion,
        videoHashes:[output.data.videoSha256]}, {header});
      return refs?.map(ref => ref.intentId) ?? null;
    },
    readWorkPreview(request) {
      const sid=sidOf({session:{id:request.sessionId}}),rec=records.get(sid);
      if (rec?.identity?.workId!==request.workId || rec.identity.taskId!==request.taskId || rec.identity.sessionId!==request.sessionId) return null;
      const row=Object.values(rec.pipelines??{}).filter(p=>{
        const b=p.data?.workCardBinding;
        return p.kind==='publish' && b?.sessionId===request.sessionId && b.workId===request.workId && b.taskId===request.taskId &&
          b.version===request.version && p.data.card?.platforms?.length===1 && p.data.card.platforms[0]===request.platform;
      }).sort((a,b)=>(b.data.previewTurn??0)-(a.data.previewTurn??0)||String(b.createdAt).localeCompare(String(a.createdAt)))[0];
      if (!row) return null;
      assertPublication(sid,row);
      return {binding:structuredClone(row.data.workCardBinding),path:row.data.manifestPath,turn:row.data.previewTurn};
    },
    readOriginalOrder(request){
      const at=now(),unknown=reason=>({state:'UNKNOWN',receipt:null,checkedAt:at,reason});
      const found=this.resolveOriginalTask({accountKey:request?.accountKey,sessionId:request?.sessionId,durableJobId:request?.durableJobId});
      if(!found?.runId||found.kind!=='seedance'||found.durableJobId!==request.durableJobId)return unknown('ORIGINAL_ORDER_NOT_FOUND');
      const source=records.get(sidOf({session:ctx.sessions.get(found.sessionId)})).pipelines?.[found.pipelineId]?.data??{};
      const durable=serviceIdentity(ctx.get('arkGenerationDurable')),read=durable?.readOriginal;
      if(typeof read!=='function')return unknown('ORIGINAL_QUERY_REQUIRED');
      let value;try{value=read.call(durable,{workId:source.sourceOutput?.workId??source.workId,version:taskReportVersion(source.sourceOutput?.version??source.version),durableJobId:found.durableJobId});}
      catch(error){return unknown(typeof error?.code==='string'?error.code:'ORIGINAL_QUERY_FAILED');}
      if(value?.then||value?.durableJobId!==found.durableJobId||value.status?.durableJobId!==found.durableJobId)return unknown('ORIGINAL_OUTCOME_UNKNOWN');
      const phase=value.status.phase;
      const state=phase==='DELIVERED'?'SUCCEEDED':['QUEUED','GENERATING','DOWNLOADING','QC','DELIVERY_PENDING','SUBMITTING'].includes(phase)?'PROCESSING'
        :['FAILED','QC_FAILED','CANCELLED','REJECTED'].includes(phase)?'FAILED':'UNKNOWN';
      let receipt=null;try{receipt=structuredClone(value.status);}catch{receipt=null;}
      return {state,receipt,checkedAt:at};
    },
    markCardDelivered(request){
      const reject=code=>{throw Object.assign(new Error(code),{code});};
      if(!request||Object.keys(request).sort().join(',')!=='accountKey,operationId,recordDigest,recordedAt,sessionId,taskId,version,workId'
        ||![request.accountKey,request.sessionId,request.taskId,request.workId,request.operationId,request.recordDigest,request.recordedAt].every(value=>typeof value==='string'&&value.length>0&&value.length<=512)
        ||!/^[a-f0-9]{64}$/u.test(request.recordDigest)||!Number.isFinite(Date.parse(request.recordedAt))
        ||!Number.isSafeInteger(request.version)||request.version<1)reject('TASK_CARD_EVIDENCE_INVALID');
      const owner=currentOwner();owner?.assertCurrent();
      if(!owner||settingsHash(owner.accountOwner)!==request.accountKey)reject('TASK_NOT_OWNED');
      const session=ctx.sessions?.get(request.sessionId),header=session?.header;
      if(!header||header.id!==request.sessionId||settingsHash(header.accountOwner)!==request.accountKey)reject('TASK_NOT_OWNED');
      const sid=sidOf({session}),rec=records.get(sid);
      const candidates=Object.values(rec.pipelines??{}).filter(p=>(p.data?.task?.taskId??p.data?.taskId)===request.taskId
        &&p.data?.workId===request.workId&&p.data?.version===request.version);
      if(candidates.length!==1)reject('TASK_CARD_BINDING_UNAVAILABLE');
      const p=candidates[0];
      if(p.data.stop||['STOPPED','SUPERSEDED'].includes(p.status))reject('TASK_STOPPED');
      if(p.data.adoptedOutput?.operationId&&p.data.adoptedOutput.operationId!==request.operationId)reject('TASK_CARD_BINDING_UNAVAILABLE');
      if(p.data.deliveryCard){
        if(p.data.deliveryCard.recordDigest!==request.recordDigest||p.data.deliveryCard.operationId!==request.operationId)reject('TASK_CARD_EVIDENCE_CONFLICT');
        return true;
      }
      const found=this.resolveOriginalTask({accountKey:request.accountKey,sessionId:request.sessionId,taskId:request.taskId,workId:request.workId,version:request.version});
      if(!found?.runId||found.pipelineId!==p.id)reject(found?.reason??'TASK_CARD_BINDING_UNAVAILABLE');
      executionOf(rec,p);
      p.data.deliveryCard={schemaVersion:1,workId:request.workId,version:request.version,operationId:request.operationId,recordDigest:request.recordDigest,recordedAt:request.recordedAt};
      if(records.save(sid,rec)===false)throw recordUnavailable(sid);
      return true;
    },
    async requestContinue(request, options = {}){
      const found=this.resolveOriginalTask({accountKey:request?.accountKey,sessionId:request?.sessionId,taskId:request?.taskId});
      const refuse=reason=>({accepted:false,runId:found?.runId,decision:found?.action??'NONE',reason});
      if(!found)return refuse('NOT_THIS_ACCOUNT');
      if(!found.runId)return refuse(found.reason);
      if(found.action!=='CONTINUE'||found.stepOutcomes?.resumeAction!=='RUN_LOCAL')return refuse('NOT_CONTINUABLE');
      const missing=(found.stepOutcomes?.steps??[]).filter(x=>!['DONE','NOT_REQUESTED'].includes(x.state)).map(x=>x.step);
      if(!missing.length||missing.some(x=>!['subtitles','cover'].includes(x)))return refuse('MISSING_STEP_NOT_LOCAL');
      const session=ctx.sessions?.get(found.sessionId);
      if(active.has(sidOf({session}))||originalCalls.has(sidOf({session})))return refuse('PIPELINE_BUSY');
      const owner=currentOwner(),bindings=serviceIdentity(ctx.get('videoSettingsBindings')),resume=bindings?.resumeOriginalRuns;
      if(!owner||typeof resume!=='function')return refuse('RESUME_AGENT_UNAVAILABLE');
      const check=()=>{
        owner.assertCurrent();options.signal?.throwIfAborted();
        if(serviceIdentity(ctx.get('videoSettingsBindings'))!==bindings||bindings.resumeOriginalRuns!==resume)
          throw Object.assign(new Error('SOURCE_SERVICE_CHANGED'),{code:'SOURCE_SERVICE_CHANGED'});
      };
      check();
      const result=await resume.call(bindings,{cause:'delivery-check',target:{runId:found.runId,sessionId:found.sessionId,taskId:found.taskId},
        signal:options.signal,assertCurrent:check});
      check();
      if(result?.status!=='OBSERVED')return refuse(result?.reason??'ORIGINAL_RESUME_UNAVAILABLE');
      const started=(result.results??[]).find(row=>row.sessionId===found.sessionId&&row.runId===found.runId&&row.status==='STARTED');
      if(started)return {accepted:true,runId:found.runId,jobId:started.jobId,decision:'STARTED',missing};
      return refuse(result.results?.find(row=>row.sessionId===found.sessionId)?.reason??'ORIGINAL_RESUME_UNAVAILABLE');
    },
    stop(target){
      const report=this.read(target);
      if(!report?.stopBinding||report.stopBinding!==target.stopBinding)throw Object.assign(new Error('TASK_STOP_BINDING_CHANGED'),{code:'TASK_STOP_BINDING_CHANGED'});
      const session=ctx.sessions.get(target.task.sessionId),sid=sidOf({session}),rec=records.get(sid),running=activeCalls.get(sid);
      if(running?.executionKey!==report.stopBinding)throw Object.assign(new Error('TASK_STOP_BINDING_CHANGED'),{code:'TASK_STOP_BINDING_CHANGED'});
      const ids=Object.values(rec.pipelines??{}).filter(p=>snapshotOf(rec,p)?.execution?.key===report.stopBinding).map(p=>{executionOf(rec,p);return p.id;});
      const original=originalCalls.get(sid);original?.check(rec);
      markTaskStopped(rec,ids);
      try {
        // This exact card has just passed the original-run fence. Its
        // synchronous stop write intentionally makes subsequent steps invalid.
        if(records.save(sid,rec)===false)throw recordUnavailable(sid);
        original?.saved(rec);
      }
      catch(error){
        for(const id of ids)rec.pipelines[id].data.stopPersistenceFailure={code:error.code??'TASK_RECORD_UNAVAILABLE',at:now()};
        throw error;
      } finally {
        // A failed durable write cannot leave the in-memory local task running.
        running.controller.abort(Object.assign(new Error('TASK_STOPPED'),{code:'TASK_STOPPED',kind:'user'}));
      }
      return this.read(target);
    },
  };
  function registerTaskControl(){
    const bindings=ctx.get?.('videoSettingsBindings');
    if(taskControlRegistration?.bindings===bindings)return;
    taskControlRegistration?.off();taskControlRegistration=null;
    if(typeof bindings?.registerTaskControl==='function')taskControlRegistration={bindings,off:bindings.registerTaskControl(taskControl)};
  }
  registerTaskControl();
  ctx.on?.('internal/service',name=>{if(name==='videoSettingsBindings')registerTaskControl();});
  ctx.on?.('dispose',()=>{taskControlRegistration?.off();taskControlRegistration=null;for(const running of activeCalls.values())running.controller.abort();});
  const readOnlyStages=new Set(['settings-capture','settings-check','read','recovery-read','selection-read','source-page','cards','cards-read','cover-files','postprocess-read','character-status','source-folder','source-hash','hash','music-hash','status','verify']);
  const MAX_SNAPSHOTS = 24;
  const SETTINGS_STAGES = new Set(['settings-capture', 'settings-check', 'read', 'task', 'draft', 'render', 'revise', 'trim', 'prepare', 'freeze', 'selection-read', 'recovery-read', 'source-folder',
    'source-hash', 'source-prepare', 'source-page']);
  const DRIFT_CODES = new Set(['TASK_SETTINGS_DRIFT', 'ROLE_REVISION_DRIFT', 'WORK_PLAN_CHANGED']);
  // C14-2 (chat D's CR-C-pre-submit-plan-check, owner 19 Oct 03:39): the 视频卡片 promises "V{n} will not be submitted"
  // only while a pre-submit check is registered. Registered once per videoWorks instance, at start and again on use
  // (the service may start after this plugin); removed when this plugin stops.
  let planCheckRegistration = null, planCheckSeen = false;
  function planCheckService() {
    const works = ctx.get?.('videoWorks');
    if (typeof works?.assertPreparationPlanCurrent !== 'function' || typeof works?.registerPreSubmitPlanCheck !== 'function') return null;
    if (planCheckRegistration?.works !== works) {
      try { planCheckRegistration?.off?.(); } catch {}
      let off = null;
      try { off = works.registerPreSubmitPlanCheck('seedance_generate'); } catch { off = null; }
      planCheckRegistration = { works, off: typeof off === 'function' ? off : null };
      planCheckSeen = true;
    }
    return works;
  }
  planCheckService();
  ctx.on?.('dispose', () => { try { planCheckRegistration?.off?.(); } catch {} planCheckRegistration = null; });
  /** A pipeline record without the field is LEGACY, unless a snapshot was stored for it (then it was lost: stop). */
  function settingsRefOf(sid, rec, p) {
    if (p.data.settingsSnapshot === undefined) {
      if (rec.settingsSnapshots?.[p.id]) return { ok: false, code: 'TASK_SETTINGS_UNAVAILABLE', message: '任务设置快照的记录不完整；不改用当前设置，原任务已停止。' };
      p.data.settingsSnapshot = 'LEGACY'; save(sid, rec);
    }
    return { ok: true };
  }
  function pruneSnapshots(rec) {
    const ids = Object.keys(rec.settingsSnapshots ?? {});
    if (ids.length <= MAX_SNAPSHOTS) return;
    // Only finished pipelines that can run no further stage give up their copy (oldest first).
    const finished = ids.filter(id => { const x = rec.pipelines?.[id]; return !x || x.status === 'DONE' && x.data?.postprocess?.state !== 'POSTPROCESS_FAILED'; })
      .sort((a, b) => String(rec.settingsSnapshots[a]?.capturedAt ?? '').localeCompare(String(rec.settingsSnapshots[b]?.capturedAt ?? '')));
    for (const id of finished.slice(0, ids.length - MAX_SNAPSHOTS)) {
      delete rec.settingsSnapshots[id];
      const x = rec.pipelines?.[id];
      if (x?.data?.settingsSnapshot && typeof x.data.settingsSnapshot === 'object') x.data.settingsSnapshot = { ...x.data.settingsSnapshot, pruned: true };
    }
  }
  async function readRoleDirectory(owner) {
    const service = ctx.get?.('characterSettings');
    if (!owner || typeof service?.readDirectory !== 'function') return { ok: false, code: 'CHARACTER_STATUS_UNAVAILABLE', message: '角色目录暂不可读。' };
    try {
      const result = await service.readDirectory(owner); owner.assertCurrent?.();
      if (!Array.isArray(result?.config?.characters)) return { ok: false, code: 'CHARACTER_STATUS_UNAVAILABLE', message: '角色目录暂不可读。' };
      return { ok: true, revision: typeof result.revision === 'string' ? result.revision : null, characters: result.config.characters };
    } catch (error) { return { ok: false, code: error?.code === 'MEMBER_CHANGED' ? 'MEMBER_CHANGED' : 'CHARACTER_STATUS_UNAVAILABLE', message: '角色目录暂不可读。' }; }
  }
  function selectRole(characters, name) {
    try { return { ok: true, value: matchCharacterSelector(characters, name) }; }
    catch (error) {
      if (!['NOT_FOUND', 'AMBIGUOUS_CHARACTER'].includes(error?.code)) return { ok: false, code: 'NOT_FOUND' };
      // Exact stored names win; a persona suffix is a read intent only after no match.
      const plain = String(name).normalize('NFKC').trim(), personaName = plain.replace(/(?:的)?人设$/u, '').trim();
      if (error.code === 'NOT_FOUND' && personaName && personaName !== plain) {
        try { return { ok: true, value: matchCharacterSelector(characters, personaName) }; } catch (again) { return { ok: false, code: again?.code === 'AMBIGUOUS_CHARACTER' ? 'AMBIGUOUS_CHARACTER' : 'NOT_FOUND' }; }
      }
      return { ok: false, code: error.code };
    }
  }
  const currentOwner = () => ctx.get?.('videoSettingsBindings')?.captureGenerationOwner?.() ?? null;
  function readSelectionPlanFile(args,exec) {
    const ref=args.selectionPlanFile,props=TOOL_DEFS.produce_video.parameters.properties;
    const reject=(code,message,field='selectionPlanFile')=>{throw Object.assign(new Error(message),{code,field});};
    if(Object.keys(args).length!==1||validate(props.selectionPlanFile,ref).length)
      reject('INVALID_REQUEST','续接只传 selectionPlanFile 的 path 与 sha256。');
    const bindings=ctx.get('videoSettingsBindings'),session=exec.agent.session,header=session.header,owner=currentOwner();
    const current=bindings?.session?.(session.id,false);
    if(!owner||current?.id!==session.id||header?.id!==session.id||ctx.sessions.get(session.id)!==session||
      current.cwd!==header.cwd||!isDeepStrictEqual(current.accountOwner,owner.accountOwner)||!isDeepStrictEqual(header.accountOwner,owner.accountOwner))
      reject('TASK_NOT_OWNED','当前会员、会话或工作区已改变。');
    owner.assertCurrent();
    const root=realpathSync(current.cwd),path=resolve(current.cwd,ref.path);
    const under=(dir,p)=>p.startsWith(dir+'/');
    if(!under(resolve(current.cwd),path)||!under(root,join(realpathSync(dirname(path)),basename(path))))
      reject('SELECTION_PLAN_FILE_OUTSIDE_WORKSPACE','请选择本会话工作区内的选段方案。');
    const physical=realpathSync(path);
    if(!under(root,physical))reject('SELECTION_PLAN_FILE_OUTSIDE_WORKSPACE','方案链接指向当前工作区之外。');
    try{bindings.assertContentReadPath(path,{write:false});bindings.assertContentReadPath(physical,{write:false});}
    catch(error){if(error.message==='EMPLOYEE_FILE_PROTECTED')reject(error.message,'文件属于受保护目录。');throw error;}
    const maxBytes=64*1024*1024,bytes=readBound(physical,maxBytes);
    if(realpathSync(path)!==physical)reject('SELECTION_PLAN_FILE_CHANGED','读取期间文件已变化。');
    if(createHash('sha256').update(bytes).digest('hex')!==ref.sha256)
      reject('SELECTION_PLAN_FILE_HASH_MISMATCH','文件与给出的 SHA256 不一致，请核对当前方案。','selectionPlanFile.sha256');
    const plan=structuredClone(parseStrict(bytes,maxBytes));
    const [issue]=validate(props.selectionPlan,plan,'selectionPlan');
    if(issue)reject('INVALID_REQUEST',issue.field+'：'+issue.expected,issue.field);
    owner.assertCurrent();
    return plan;
  }
  /** Capture once, at the task's first call: video_settings read, the named roles, materials folder, preset limits. */
  async function captureSettings(exec, sid, rec, p, { capturedBy, roleNames = [], planWorkId = null }) {
    const ref = p.data.settingsSnapshot;
    if (ref === 'LEGACY') return { ok: true, snapshot: null };
    if (ref && typeof ref === 'object') {
      try { return { ok: true, snapshot: snapshotOf(rec, p) }; }
      catch (error) { return { ok: false, code: error.code ?? 'TASK_SETTINGS_UNAVAILABLE', message: error.message }; }
    }
    // Ownership is checked once, here; the snapshot carries only the owner's hash.
    let owner = null;
    try { owner = currentOwner(); owner?.assertCurrent?.(); }
    catch (error) { return { ok: false, code: error?.code ?? 'MEMBERSHIP_LOGIN_REQUIRED', message: '无法核对当前账号，未开始执行。' }; }
    const header = ctx.sessions?.get?.(exec.agent?.session?.id)?.header?.accountOwner ?? exec.agent?.session?.header?.accountOwner;
    if (owner && header && (header.memberId !== owner.accountOwner?.memberId || header.platformOrigin !== owner.accountOwner?.platformOrigin))
      return { ok: false, code: 'TASK_NOT_OWNED', message: '当前任务不属于当前账户，未开始执行。' };
    const read = await step(exec, sid, rec, p, 'settings-capture', 'video_settings', { request: { action: 'read' } });
    if (!read.ok) return read;
    // C14-2: a task that replaces one stopped by a card edit (WORK_PLAN_CHANGED) takes its plan from that work's 视频卡片
    // (chat D's workPlanSnapshot, source 'video-card'); the roles are the plan's. Presentation stays 视频剪辑's (D1, D2).
    let planSource, cardRoleIds = null;
    if (typeof planWorkId === 'string') {
      const works = ctx.get?.('videoWorks');
      if (typeof works?.workPlanSnapshot !== 'function') return { ok: false, code: 'WORK_PLAN_UNAVAILABLE', message: '视频卡片的生成方案暂不可读，未开始准备；稍后用同一请求再试。', retryable: true };
      let ref;
      try { ref = await works.workPlanSnapshot(planWorkId, { sessionId: exec.agent?.session?.id ?? sid }, exec.signal); }
      catch (error) { if (exec.signal?.aborted) throw error;
        return { ok: false, code: /^[A-Z][A-Z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'WORK_PLAN_UNAVAILABLE', message: '视频卡片的生成方案暂不可读，未开始准备；稍后用同一请求再试。', retryable: true }; }
      if (ref !== null && (ref?.source !== 'video-card' || ref.workId !== planWorkId || !/^[a-f0-9]{64}$/.test(ref.revision ?? '') || !ref.plan || typeof ref.plan !== 'object'))
        return { ok: false, code: 'WORK_PLAN_INVALID', message: '视频卡片返回的生成方案格式不符，未开始准备。', retryable: false };
      if (ref) { planSource = { kind: 'video-card', workId: planWorkId, ref }; cardRoleIds = (ref.plan.roles ?? []).map(role => role?.roleId); }
    }
    const names = [...new Set(roleNames.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim()))];
    let roles = [], unmatched = [], catalogRevision = null;
    const unavailable = {};
    if (cardRoleIds) {
      const directory = cardRoleIds.length ? await readRoleDirectory(owner) : { ok: true, revision: null, characters: [] };
      if (!directory.ok) return { ok: false, code: directory.code, message: '角色目录暂不可读，未开始执行；稍后用同一请求再试。', retryable: true };
      catalogRevision = directory.revision;
      for (const [index, id] of cardRoleIds.entries()) {
        const role = directory.characters.find(c => c.id === id);
        if (role) roles.push(role); else unmatched.push({ index, code: 'NOT_FOUND' });
      }
    } else if (names.length) {
      const directory = await readRoleDirectory(owner);
      // Named roles that cannot be read now are not frozen as "unavailable": nothing is kept, the same request captures again.
      if (!directory.ok) return { ok: false, code: directory.code, message: '角色目录暂不可读，未开始执行；稍后用同一请求再试。', retryable: true };
      else {
        catalogRevision = directory.revision;
        const picked = new Map();
        for (const [index, name] of names.entries()) {
          const role = selectRole(directory.characters, name);
          if (role.ok) picked.set(role.value.id, role.value); else unmatched.push({ index, code: role.code });
        }
        roles = [...picked.values()];
      }
    }
    let materialsRoot = null;
    try { materialsRoot = ctx.get?.('baishangLocalMaterials')?.get?.(LOCAL_MATERIALS_NAMESPACE)?.root ?? null; }
    catch (error) { unavailable.materials = /^[A-Z][A-Z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'LOCAL_MATERIALS_UNAVAILABLE'; }
    let snapshot, originalHuman;
    const released=exec.releasedEdit;
    try {
      const ownerKey=owner?.accountOwner?settingsHash(owner.accountOwner):null;
      const authority=createArkSessionAuthority(ctx,config.workspace);
      if (released && (released.pipelineId!==p.id || humanRequestSource(exec)!==released.continuation))
        throw bindingError('ORIGINAL_RUN_CHANGED');
      const releasedEditSentence=released?.run.sentence;
      const execution=captureTaskExecution(exec,{sessionAuthority:authority,ownerKey,releasedEditSentence});
      const currentHuman=readArkTaskSource(exec,authority);
      originalHuman=released ? readArkTaskSource(exec,authority,{releasedEditSentence}) : currentHuman;
      if (released && execution.key!==released.run.id) throw bindingError('ORIGINAL_RUN_BINDING_INVALID');
      const instruction=currentHuman.rawText.replace(/`{3}[\s\S]*?`{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*|“[^”]*”|《[^》]*》|"[^"\n]*"/gmu,' ');
      if(execution){
        const human=currentHuman;
        const hold=chatCancellationScope(instruction);
        let requested=p.data.args?.platforms;
        if (Array.isArray(requested)) {
          if (capturedBy === 'produce_video') requested = productionPublishPlatforms(human, requested);
          else if (hold?.platforms) requested = requested.filter(platform => !hold.platforms.includes(platform));
        } else if (capturedBy === 'produce_video') {
          // The model may pass platformCopy without platforms. The intent is the user's own message, and only the
          // platforms they name with a publish action count, so platformCopy alone never adds a platform.
          requested = platformsNamedByUser(human.requirements?.humanMessageId === human.humanMessageId ? human.requirements.text : human.rawText, PLATFORMS, { requireAction: true });
        }
        const publication=resolveTaskPublication(execution,{
          requestedPlatforms:requested,
          explicitNoPublish:hold?.platforms===null||/(?:只|仅)\s*剪辑/u.test(instruction)});
        p.data.publicationPlan=publication;
        if (capturedBy === 'produce_video' && publication.platforms.includes('wechat_channels') && publication.platforms.length > 1) {
          const original = human.requirements?.humanMessageId === human.humanMessageId ? human.requirements.text : human.rawText;
          const destinations = platformsNamedByUser(original, publication.platforms, { requireAction: true });
          if (destinations.includes('wechat_channels') && destinations.length > 1) p.data.retainWechatTitleDraft = true;
        }
        p.data.publicationUnavailable=publication.unsupported.map(platform=>({platform,code:'PLATFORM_UNAVAILABLE'}));
        // Existing publishing validates explicit modes; retired settings supply no defaults or gates.
        if(p.data.args?.platforms){
          p.data.args.platforms=publication.platforms;
          if(p.data.args.publicationModes)p.data.args.publicationModes=Object.fromEntries(publication.platforms
            .filter(platform=>Object.hasOwn(p.data.args.publicationModes,platform)).map(platform=>[platform,p.data.args.publicationModes[platform]]));
        }
      }
      // A durable generator can finish writing the source before the session's
      // current-work projection advances. Resolve that file against its own
      // delivery and the current member before freezing the edit baseline.
      let editTaskId = exec.localRevisionSource?.task?.taskId ?? read.value?.currentTask?.taskId ?? null;
      if(exec.localRevisionSource)p.data.generatedSourceBase=structuredClone(exec.localRevisionSource);
      const sourcePath = p.data.args?.source;
      if (capturedBy === 'produce_video' && config.workspace && typeof sourcePath === 'string') {
        const reject = () => { throw Object.assign(new Error('原生成任务与源片回执不匹配。'),{code:'GENERATION_DELIVERY_BINDING_INVALID'}); };
        const ids = [...new Set(instruction.match(/(?<![A-Za-z0-9_-])generation-[0-9a-f]{24}(?![A-Za-z0-9_-])/g) ?? [])];
        const paths = [...new Set(instruction.match(/(?<![A-Za-z0-9_/.~-])media-output\/run-[A-Za-z0-9_-]+\/generated\.mp4(?![A-Za-z0-9_.-])/g) ?? [])];
        let target;
        if (!released && !exec.localRevisionSource && ids.length) {
          // Older tool calls retained the durable job under rec.ark without a seedance pipeline.
          // Only original human references locate this job. Its receipt and the selected file still have to agree.
          if (ids.length !== 1 || paths.length > 1) reject();
          const jobs = Object.values(rec.ark ?? {}).filter(row => row.localJobId === ids[0] && row.durableJobId);
          const producers = Object.values(rec.pipelines).filter(row => row.kind === 'seedance' && row.data.taskId === ids[0] && row.data.durableJobId);
          const candidates = new Set([...jobs.map(row => row.durableJobId),...producers.map(row => row.data.durableJobId)]);
          if (candidates.size !== 1) reject();
          target = {job:[...candidates][0],taskId:ids[0],path:paths[0]};
        } else if (/^run-[A-Za-z0-9_-]+$/.test(basename(dirname(sourcePath))) && basename(sourcePath) === 'generated.mp4'
          && dirname(dirname(resolve(config.workspace,sourcePath))) === resolve(config.workspace,'media-output')) {
          const receiptPath = join(dirname(sourcePath),'ark-completion-receipt.json');
          if (existsSync(resolve(config.workspace,receiptPath))) {
            const receipt = readPreparationFile(config.workspace,receiptPath,{json:true});
            const producer = Object.values(rec.pipelines).find(row => row.kind === 'seedance' && row.data.taskId === receipt.value.job_id
              && row.data.jobDigest === receipt.value.job_digest && row.data.durableJobId);
            if (producer) target = {job:producer.data.durableJobId,taskId:producer.data.taskId,path:sourcePath,receiptSha256:receipt.sha256};
            else if (paths.length === 1 && resolve(config.workspace,paths[0]) === resolve(config.workspace,sourcePath)) {
              const jobs = Object.values(rec.ark ?? {}).filter(row => row.localJobId === receipt.value.job_id && row.durableJobId);
              if (jobs.length !== 1) reject();
              target = {job:jobs[0].durableJobId,taskId:receipt.value.job_id,path:paths[0]};
            }
          }
        }
        if (!target && !released && !exec.localRevisionSource && paths.length) reject();
        if (target) {
          const durable = ctx.get('arkGenerationResume'),checkedHuman = humanRequestSource(exec);
          if (!owner || typeof durable?.captureDelivery !== 'function') reject();
          const captured = await durable.captureDelivery(target.job,{signal:exec.signal,assertCurrent:owner.assertCurrent});
          await captured.assertCurrent();
          const {binding} = captured.record,video = captured.receipt.value.video;
          if (binding.sessionId !== exec.agent.session.id || binding.taskId !== target.taskId ||
            target.path !== undefined && resolve(config.workspace,video.path) !== resolve(config.workspace,target.path)) reject();
          if (target.receiptSha256) {
            if (captured.receipt.receiptSha256 !== target.receiptSha256) reject();
          } else {
            if (captured.record.ownerKey !== ownerKey || captured.record.durableJobId !== target.job ||
              captured.receipt.value.job_id !== target.taskId || captured.receipt.value.job_digest !== captured.record.jobDigest ||
              !/^V[1-9][0-9]*$/.test(binding.version) || !binding.workId || !/^[0-9a-f]{64}$/.test(video.sha256)) reject();
            await captured.assertFiles([{path:video.path,sha256:video.sha256,kind:'video'}]);
            if (p.data.source !== resolve(config.workspace,video.path)) {
              const copy = await step(exec,sid,rec,p,'recovery-source','baishang_local_exec',{source_hash:{path:p.data.source}});
              if (!copy.ok || String(copy.value?.stdout ?? '').trim().split(/\s+/)[0] !== video.sha256)
                throw Object.assign(new Error('所选素材与原生成任务的交付视频摘要不一致。'),{code:'SOURCE_CHANGED'});
            }
            await captured.assertCurrent();owner.assertCurrent();
            if (ctx.get('arkGenerationResume') !== durable || humanRequestSource(exec) !== checkedHuman) reject();
          }
          const source = {task:{sessionId:binding.sessionId,taskId:binding.taskId},workId:binding.workId,version:Number(binding.version.slice(1)),sha256:video.sha256};
          if (exec.localRevisionSource && !sameIdentity(exec.localRevisionSource,source)) throw bindingError('POSTPROCESS_SOURCE_CHANGED');
          p.data.generatedSourceBase = source;
          editTaskId = binding.taskId;
        }
      }
      snapshot = buildTaskSettingsSnapshot({ task: { sessionId: exec.agent?.session?.id ?? null, sessionHandle: sid, pipelineId: p.id, taskId: capturedBy==='seedance_generate' ? (p.data.taskId ?? (read.value?.currentTask?.taskId===exec.agent?.session?.id ? exec.agent.session.id : null)) : editTaskId },
        capturedBy, ownerKey, read: p.data.generatedSourceBase && editTaskId !== read.value.currentTask?.taskId ? {...read.value,taskBaseline:null} : read.value, roles, unmatchedRoles: unmatched, catalogRevision,
        materialsRoot, preset, unavailable, planSource,execution });
    } catch (error) { return { ok: false, code: error.code ?? 'TASK_SETTINGS_UNAVAILABLE', message: error.message }; }
    if (released && humanRequestSource(exec)!==released.continuation) throw bindingError('ORIGINAL_RUN_CHANGED');
    (rec.settingsSnapshots ??= {})[p.id] = snapshot;
    for (const fit of taskSettingsAdaptations(snapshot)) notePlanAdaptation(p, fit);
    p.data.settingsSnapshot = { sha256: snapshot.sha256, capturedAt: snapshot.capturedAt };
    if(p.kind==='produce'&&p.data.args?.subtitleFixes&&typeof snapshot.task.taskId==='string')
      p.data.task={sessionId:snapshot.task.sessionId,taskId:snapshot.task.taskId};
    // C14-3: whether this engine offers per-source selection (chat E's half); read once, with the snapshot.
    if (p.kind === 'produce') p.data.perSourceSelection = perSourceSupported(read.value);
    if(snapshot.execution){
      owner.assertCurrent();
      captureTaskRun(rec,{snapshot,execution:taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey:snapshot.ownerKey}),
        expectedSha256:snapshot.sha256,ownerKey:snapshot.ownerKey,human:originalHuman,origin:taskRunOrigin(exec,originalHuman)});
      if (released) p.data.sourceContinuation={humanSource:released.continuation,
        argsSha256:fullDigest(p.data.args),stopBinding:fullDigest(p.data.stop??null)};
    }
    pruneSnapshots(rec); save(sid, rec);
    return { ok: true, snapshot, captured: true };
  }
  /** A refused start leaves no snapshot behind: the next call of the same request captures again. */
  function releaseSnapshot(sid, rec, p) {
    if (rec.settingsSnapshots) delete rec.settingsSnapshots[p.id];
    if (['produce', 'seedance'].includes(p.kind)) p.data.settingsSnapshot = 'PENDING';
    save(sid, rec);
  }
  // C11-2 (A3): an edit renders with the engine's frozen task baseline. Refuse, never render, when the engine would take
  // member defaults that changed after the snapshot (a task not yet frozen) or a baseline that is not the snapshot's.
  async function assertEditBaseline(exec, sid, rec, p) {
    const snapshot = snapshotOf(rec, p);
    if (!snapshot || p.data.redoOfVersion !== null && p.data.redoOfVersion !== undefined) return null;
    const read = await step(exec, sid, rec, p, 'settings-check', 'video_settings', { request: { action: 'read' } });
    if (!read.ok) return read;
    const captured = snapshot.edit, base = read.value?.taskBaseline, live = read.value?.defaultsRevision;
    const frozen = base && ['creation', 'execution', 'adoption'].includes(base.status);
    const key = b => b ? b.status + ':' + (b.revision ?? '') : 'none';
    let same;
    if (frozen && p.data.editBaseline === key(base)) same = true;                            // the baseline this task already accepted
    else if (frozen && ['creation', 'execution', 'adoption'].includes(captured.taskBaseline.status)) same = key(captured.taskBaseline) === key(base);
    // Not frozen at capture: the engine freezes (creation at ensureTask, adoption at openDraft or render) from the member
    // defaults of that moment. Accept it only while those defaults are still the snapshot's.
    else if (frozen) same = base.revision === captured.defaultsRevision || live === captured.defaultsRevision;
    else same = live === captured.defaultsRevision;
    if (same && frozen && p.data.editBaseline !== key(base)) { p.data.editBaseline = key(base); save(sid, rec); }
    return same ? null : { ok: false, code: 'TASK_SETTINGS_DRIFT', field: 'settingsSnapshot',
      message: '视频剪辑设置在本任务开始后已修改；本任务只按开始时的设置执行，当前设置与原快照不一致，未出片。新设置用于下一个任务。' };
  }
  // C11-2 (A3) for generation: prepare consumes the plan and roles; the Host proves they are still the snapshot's.
  async function assertGenerationInputs(exec, sid, rec, p) {
    const snapshot = snapshotOf(rec, p);
    if (!snapshot) return null;
    // C14-2: for a 视频卡片 plan both stay checked: the 视频剪辑 style fallbacks against
    // their captured revision, and the card plan itself against its captured planSha256 (again before the paid step).
    const cardPlan = snapshot.generationPlan.source === 'video-card';
    const read = await step(exec, sid, rec, p, 'settings-check', 'video_settings', { request: { action: 'read' } });
    if (!read.ok) return read;
    if (cardPlan) {
      const card = await readCardRevision(exec, sid, snapshot);
      if (!card.ok) return card;
      if (!card.same) { p.data.planStale = true; save(sid, rec);
        return { ok: false, code: 'WORK_PLAN_CHANGED', field: 'generationPlan', message: '视频卡片里的生成方案在本任务开始后又修改了；本任务的准备未提交、未付费。' }; }
    }
    if (generationPlanFrom(read.value).revision !== (cardPlan ? snapshot.generationPlan.videoSettingsRevision : snapshot.generationPlan.revision))
      return { ok: false, code: 'TASK_SETTINGS_DRIFT', field: 'generationPlan', message: '生成方案在本任务开始后已修改；本任务不改用新方案，未提交生成。新方案用于下一个任务。' };
    if (!snapshot.roles.length) return null;
    const directory = await readRoleDirectory(currentOwner());
    if (!directory.ok) return directory;
    for (const role of snapshot.roles) {
      const live = directory.characters.find(c => c.id === role.roleId);
      if (!live || roleRevision(live) !== role.roleRevision)
        return { ok: false, code: 'ROLE_REVISION_DRIFT', field: 'roles', message: `角色「${role.name}」在本任务开始后已修改；本任务不改用新资料，未提交生成。新资料用于下一个任务。` };
    }
    return null;
  }

  // ------------------------------------------------------------------ C11-7 readiness at the start of each pipeline
  // Chat B's READINESS-CONTRACT v1 (v1.1: optional materials 'file'): ctx.get('baishangReadiness').check({pipeline:'edit'|'generation', roles}). A blocked
  // item stops the pipeline before any stage (its code and page); unknown does not block (v1). Without the service the
  // Host keeps one item of its own: generation needs each named role's avatar (短剧角色).
  const READINESS_TIMEOUT_MS = 10_000, ROLE_ITEMS = new Set(['role_persona', 'role_avatar_voice']);
  const READINESS_PAGES = { 'video-settings': '视频剪辑', characters: '短剧角色', 'video-card': '视频卡片', models: '模型与凭据', account: '账户与登录' };
  async function readinessGate(exec, sid, rec, p, { pipeline, snapshot = null, roles = [], materials = null, materialsDirectory = null, outputDirectory = p?.data.args?.outputDirectory, requirements: suppliedRequirements }) {
    if (materialsDirectory !== null) {
      try { materialsDirectory = materialsFolder(materialsDirectory, snapshot, exec); }
      catch (error) { return p ? attention(sid,rec,p,error) : fail(error.code,error.message,'sourceFolder'); }
    }
    let requirements=suppliedRequirements;
    if(!requirements&&pipeline==='edit')requirements=requiredEditCapabilities({...p?.data.args,...(p?.data.covers?{covers:p.data.covers}:{})},snapshot?.edit);
    if(!requirements&&pipeline==='generation'&&snapshot){
      const source=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace)),args=p?.data.args??{};
      const defaults=snapshot.generationPlan?.plan??{},presentation=resolveHumanGenerationPresentation(source.rawText,snapshot.generationPlan?.presentation??{});
      const lines=(typeof args.dialogue==='string'?args.dialogue.split(/\r?\n/u).map(text=>({text})):args.dialogue??[])
        .map(line=>({expected_text:line.text,start_ms:line.startMs,end_ms:line.endMs}));
      requirements=requiredGenerationCapabilities({presentation,settings:{generate_audio:args.generate_audio??defaults.generateAudio??true,
        ratio:args.ratio??defaults.ratio??'adaptive',duration_seconds:args.duration_seconds??defaults.durationSeconds??15},cover:args.cover},lines,snapshot.edit);
    }
    const blocked = [];
    let status = 'UNAVAILABLE', source = 'host';
    const service = ctx.get?.('baishangReadiness');
    if (typeof service?.check === 'function') {
      const owner=currentOwner(),session=exec.agent?.session,humanSource=humanRequestSource(exec);
      const identity=value=>value?.[Symbol.for('cordis.original')]??value;
      const implementation=identity(service),method=implementation.check;
      const check=()=>{exec.signal?.throwIfAborted();owner?.assertCurrent();originalCalls.get(sid)?.check(rec,p);
        if(exec.agent?.session!==session||humanRequestSource(exec)!==humanSource||identity(ctx.get?.('baishangReadiness'))!==implementation||implementation.check!==method)
          throw Object.assign(new Error('readiness binding changed'),{code:'READINESS_BINDING_CHANGED'});};
      let timer,progress; const checkStarted = Date.now(); // R71 C1 (port of claude-b90-hf2)
      try {
        // Bounded: a hung check must not hold the session's pipeline lock (it then counts as unavailable).
        // R69 / UR-10 (C §3.4): more than 8 roles are checked in batches of <= 8 (none dropped; chat B's request still
        // carries at most 8) and the items are merged.
        const batches = roles.length ? batchReadinessRoles(roles, 8) : [[]], states = [], seenItems = new Set();
        for (const batch of batches) {
        const signal = exec.signal ? AbortSignal.any([exec.signal, AbortSignal.timeout(READINESS_TIMEOUT_MS)]) : AbortSignal.timeout(READINESS_TIMEOUT_MS);
        check();
        progress=undefined;
        const result = await Promise.race([service.check({ pipeline, ...(batch.length ? { roles: batch } : {}), ...(materials === 'file' ? { materials } : {}) }, { signal, sessionId:session?.header?.id, assertCurrent:check, onProgress:(stage,component)=>{progress={stage,component};}, materialsDirectory, outputDirectory, ...(requirements?{requirements}:{}) }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'READINESS_TIMEOUT' })), READINESS_TIMEOUT_MS); timer.unref?.(); })]);
        check();
        if (result?.schema_version !== 'huizuo-readiness.v1' || !Array.isArray(result.items)) throw Object.assign(new Error('readiness'), { code: 'READINESS_INVALID' });
        // A task that names no role is not about a role: per-role items (ROLE_LIBRARY_EMPTY …) do not stop it.
        for (const item of result.items) if (item?.state === 'blocked' && !(roles.length === 0 && ROLE_ITEMS.has(item.id))) {
          const entry = { id: String(item.id ?? ''), code: /^[A-Z][A-Z0-9_]{2,63}$/.test(item.code ?? '') ? item.code : 'READINESS_BLOCKED', page: String(item.page ?? ''),
            detail: String(item.detail ?? '').slice(0, 200), ...(typeof item.subject === 'string' ? { subject: item.subject.slice(0, 64) } : {}) };
          const key = JSON.stringify(entry);
          if (!seenItems.has(key)) { seenItems.add(key); blocked.push(entry); }
        }
        states.push(result.state);
        clearTimeout(timer);
        }
        if (batches.length > 1) notePlanAdaptation(p, { subject: 'readinessRoles', kind: 'size', reasons: ['READINESS_ROLES_BATCHED'], from: roles.length, to: batches.length });
        status = states.includes('blocked') || blocked.length ? 'BLOCKED' : states.every(state => state === 'ready') ? 'READY' : 'UNKNOWN'; source = 'baishangReadiness';
      } catch (error) { check();
        if (['MEMBER_CHANGED','MEMBERSHIP_SESSION_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','READINESS_SERVICE_CHANGED','TASK_NOT_OWNED'].includes(error?.code)) throw error;
        const diagnostic = error?.readinessDiagnostic;
        const reasonCode = /^[A-Z][A-Z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code
          : /^[A-Z][A-Z0-9_]{2,63}$/.test(diagnostic?.code ?? '') ? diagnostic.code : error?.name==='TimeoutError' ? 'READINESS_TIMEOUT' : 'READINESS_UNAVAILABLE';
        const elapsedMs = Number.isSafeInteger(diagnostic?.elapsedMs) && diagnostic.elapsedMs >= 0
          ? diagnostic.elapsedMs : Date.now() - checkStarted;
        status = 'UNAVAILABLE:' + reasonCode;
        const location = reasonCode==='READINESS_TIMEOUT' && (diagnostic?.component ? diagnostic : progress);
        const cause = r6Cause({cause:{code:reasonCode,elapsedMs,...(location?{stage:location.stage,component:location.component}:{})}});
        const component = cause.component ? '未完成组件 '+cause.component+'（'+cause.stage+'）。' : '';
        // Keep the structured cause for the member reason. Stage timings remain in B's diagnostics, never member text.
        if(snapshot&&requirements&&service.requirementsVersion===1)blocked.push({id:'task_capabilities',code:'TASK_READINESS_UNVERIFIED',page:'video-settings',
          cause,
          detail:'就绪检查未能完成。'+component+'本次所需能力未核实，未开始执行；可用同一请求再试。［诊断 '+reasonCode+'｜'+elapsedMs+'ms］'}); }
      finally { clearTimeout(timer); }
    }
    if (source === 'host' && pipeline === 'generation' && snapshot) {
      for (const role of snapshot.roles) if (!role.avatarConfigured && !role.avatarId)
        blocked.push({ id: 'role_avatar_voice', code: 'ROLE_ASSETS_INCOMPLETE', page: 'characters', detail: `角色「${role.name}」只有人设，尚未配置形象，不能用于生成；人设可用于剪辑选段。`, subject: role.name });
      if (!String(snapshot.sources.characters ?? '').startsWith('UNAVAILABLE')) for (const u of snapshot.unmatchedRoles) if (u.code === 'NOT_FOUND')
        blocked.push({ id: 'role_avatar_voice', code: 'ROLE_NOT_FOUND', page: 'characters', detail: `第 ${u.index + 1} 个角色名称未匹配已保存角色。` });
    }
    const readiness = { status, source, pipeline, checkedAt: now(), blocked };
    if (p) { p.data.readiness = readiness; save(sid, rec); }
    if (!blocked.length) return p ? null : { readiness };
    const first = blocked[0], pageName = READINESS_PAGES[first.page] ?? first.page;
    const pages = [...new Set(blocked.map(item => READINESS_PAGES[item.page] ?? item.page))];
    const note = `请先到${pages.map(page => `「${page}」`).join('、')}处理（${blocked.map(i => i.code).join('、')}）。本次就绪检查未通过；原任务的执行、费用与恢复状态仍以原记录为准。`;
    const refusal = { code: first.code, message: first.detail || '就绪检查未通过，未开始执行。',
      ...(first.code === 'TASK_READINESS_UNVERIFIED' ? {
        field: 'readiness.task_capabilities', expected: '就绪检查在 10 秒内完成，并核实本次需要的字体、语音识别和剪辑组件',
        execution: { state: 'NOT_STARTED' }, ...(first.cause ? { cause: first.cause } : {}),
      } : {}) };
    if (!p) return { status: 'NEEDS_ATTENTION', error: { ...refusal, page: first.page, pageName, retryable: true }, note, readiness };
    releaseSnapshot(sid, rec, p);
    const result = attention(sid, rec, p, refusal, { retryable: true, note });
    Object.assign(result.error, { page: first.page, pageName }); Object.assign(p.data.lastError, { page: first.page, pageName });
    result.readiness = { status, source, blocked }; save(sid, rec);
    return result;
  }

  // ------------------------------------------------------------------ C11-4: the 新剪辑 folder lookup, now Host logic
  const MEDIA = /\.(mp4|mov|m4v|mkv|avi|mts|m2ts|lrf)$/i;
  /** Prefer the original over a same-name DJI LRF proxy; an LRF alone is still a usable (proxy) source. */
  function preferOriginals(files) {
    const groups = new Map();
    for (const f of files) { const key = join(dirname(f), basename(f, extname(f))).toLowerCase(); (groups.get(key) ?? groups.set(key, []).get(key)).push(f); }
    // Same name, different originals (A.MP4 and A.MOV) stay separate sources: the user chooses.
    return [...groups.values()].flatMap(g => { const originals = g.filter(f => !/\.lrf$/i.test(f)); return originals.length ? originals : [g[0]]; }).sort();
  }
  // The App's own ffprobe (the media runtime the profile already allows), run read-only through the Host local-exec tool.
  const FFPROBE = resolve(dirname(fileURLToPath(import.meta.url)), '../../input/packages/dsh-media-runtime-darwin-arm64/bin/ffprobe');
  const shellQuote = v => "'" + String(v).replace(/'/g, "'\\''") + "'";
  async function probeDuration(exec, sid, rec, p, path, dir, index) {
    const r = await step(exec, sid, rec, p, 'source-probe-' + index, 'baishang_local_exec', { command: `${shellQuote(FFPROBE)} -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 ${shellQuote(path)}`, workdir: dir, timeoutMs: 60000 });
    const seconds = Number(String(r.value?.stdout ?? '').trim().split(/\s+/)[0]);
    return r.ok && r.value?.exit_code === 0 && Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 1000) / 1000 : null;
  }
  // Pure resolution shared by readiness and enumeration. A bound task never falls back to a live root.
  function materialsFolder(folder, snapshot, exec) {
    const reject=(code,message)=>{throw Object.assign(new Error(message),{code});};
    if(typeof folder!=='string'||!folder.trim()||folder!==folder.trim()||/[\u0000-\u001f\u007f]/u.test(folder))
      reject('INVALID_REQUEST','sourceFolder 须是明确的素材文件夹名称或路径。');
    const parts=(isAbsolute(folder)?folder.slice(1):folder).split('/');
    if(parts.some(part=>!part||part==='.'||part==='..')||folder.includes('\\'))
      reject('INVALID_REQUEST','sourceFolder 须是规范路径，不能包含空路径段、点路径或文件系统根。');
    if(isAbsolute(folder))return folder;
    const root = snapshot ? snapshot.materials?.root : ctx.get?.('baishangLocalMaterials')?.get?.(LOCAL_MATERIALS_NAMESPACE)?.root;
    if(typeof root!=='string'||!isAbsolute(root)||root==='/'||root!==root.trim()||resolve(root)!==root||/[\u0000-\u001f\u007f]/u.test(root))
      reject('LOCAL_MATERIALS_SETTING_UNAVAILABLE','无法核对本任务的素材目录，请恢复素材设置或提供明确的素材绝对路径。');
    return resolve(root,folder);
  }
  async function resolveFolderSource(exec, sid, rec, p) {
    const folder = p.data.args.sourceFolder;
    let dir;
    try { dir=materialsFolder(folder,snapshotOf(rec,p),exec); }
    catch(error) { return {ok:false,result:attention(sid,rec,p,error)}; }
    const listed = await step(exec, sid, rec, p, 'source-folder', 'glob', { pattern: '*', path: dir, cursor: 'start' });
    if (!listed.ok) return { ok: false, result: attention(sid, rec, p, listed, { retryable: true }) };
    // glob answers {root, paths}: absolute paths, or paths relative to the session workspace when the folder is inside
    // it (then they start with `root`). Text lines are the fallback. Hidden and AppleDouble (._*) files are not sources.
    const value = listed.value && Array.isArray(listed.value.paths) ? listed.value : null;
    const shownRoot = typeof value?.root === 'string' && !isAbsolute(value.root) && value.root !== '.' ? value.root.replace(/\/+$/, '') : null;
    const lines = value ? [...value.paths] : String(listed.text ?? '').split(/\r?\n/).map(l => l.trim());
    if(value?.nextCursor !== undefined){
      if(!/^[a-f0-9]{64}$/.test(value.listingSha256??'')||!Number.isSafeInteger(value.total)||value.total<lines.length||value.total>100000)
        return {ok:false,result:fail('SOURCE_FOLDER_LISTING_INVALID','目录分页结果无法核对，未开始制作。','sourceFolder')};
      const seen=new Set();let cursor=value.nextCursor;
      while(cursor!==null){
        if(typeof cursor!=='string'||seen.has(cursor))return {ok:false,result:fail('SOURCE_FOLDER_LISTING_INVALID','目录分页未前进，已保留原任务。','sourceFolder')};
        seen.add(cursor);
        const page=await step(exec,sid,rec,p,'source-folder','glob',{pattern:'*',path:dir,cursor});
        if(!page.ok)return {ok:false,result:attention(sid,rec,p,page,{retryable:true})};
        const next=page.value;
        if(!next||next.root!==value.root||next.listingSha256!==value.listingSha256||next.total!==value.total
          ||!Array.isArray(next.paths)||!next.paths.length||lines.length+next.paths.length>value.total||next.nextCursor===undefined)
          return {ok:false,result:fail('SOURCE_FOLDER_LISTING_CHANGED','目录在分页期间变化，未开始转写或渲染。','sourceFolder')};
        lines.push(...next.paths);cursor=next.nextCursor;
      }
      if(lines.length!==value.total||new Set(lines).size!==lines.length)return {ok:false,result:fail('SOURCE_FOLDER_LISTING_INVALID','目录分页不完整，未开始制作。','sourceFolder')};
    }
    const files = lines.filter(l => typeof l === 'string' && MEDIA.test(l))
      .map(l => isAbsolute(l) ? resolve(l) : shownRoot && l.startsWith(shownRoot + '/') ? resolve(dir, l.slice(shownRoot.length + 1)) : resolve(dir, l))
      .filter(f => dirname(f) === dir && !basename(f).startsWith('.'));
    if (value?.nextCursor === undefined && (lines.length >= 100 || /\(Showing \d+ of \d+ paths/.test(String(listed.text ?? ''))))
      return { ok: false, result: fail('SOURCE_FOLDER_TOO_LARGE', `「${folder}」里的文件超过一次能列出的数量；请给出要剪辑的素材文件。`, 'source') };
    const chosen = preferOriginals([...new Set(files)]);
    if (!chosen.length) return { ok: false, result: attention(sid, rec, p, { code: 'SOURCE_NOT_FOUND', message: `本地素材目录的「${folder}」里没有找到视频素材。` }, { retryable: true }) };
    // An explicit folder is the material collection. Analyze every source;
    // an older engine must not silently substitute whole-clip concatenation.
    if (chosen.length > MAX_SOURCES) return { ok: false, result: fail('SOURCE_FOLDER_TOO_LARGE', `「${folder}」有 ${chosen.length} 个素材，超过当前任务可记录的 ${MAX_SOURCES} 个；未丢弃或处理任何素材。`, 'source') };
    if(chosen.length>1){
      if(p.data.perSourceSelection!==true)return {ok:false,result:attention(sid,rec,p,{code:'MULTI_SOURCE_UNSUPPORTED',message:'当前引擎未提供逐素材分析能力，原目录和任务已保留。'},{retryable:false})};
      if(chosen.length>SOURCE_BATCH)notePlanAdaptation(p,{subject:'sources',kind:'size',reasons:['SOURCES_BATCHED'],from:chosen.length,to:Math.ceil(chosen.length/SOURCE_BATCH)});
      return {ok:true,source:chosen[0],multiSource:chosen};
    }
    return { ok: true, source: chosen[0] };
  }

  // An equality check over existing durable identities and frozen manifest bytes, never an authorization token.
  const publicationOwner = (sid, rec) => fullDigest([sid, ...['sessionId','taskId','workId','ownerEpoch'].map(k => rec.identity?.[k] ?? null)]);
  const manifestDigest = path => createHash('sha256').update(config.readFile ? config.readFile(path) : readFileSync(wsPath(path))).digest('hex');
  function publishForManifest(rec, path) {
    const exact = rec.pipelines?.['publish:' + digest(path)];
    const matches = Object.values(rec.pipelines ?? {}).filter(candidate => candidate.kind === 'publish'
      && (candidate.data.manifestPath === path || Object.hasOwn(candidate.data.manifestBinding?.manifests ?? {}, path)));
    if (matches.length > 1) throw bindingError('PUBLISH_BINDING_AMBIGUOUS');
    return exact ?? matches[0] ?? null;
  }
  // The root intent a platform row belongs to. A row carries its own root once another platform of the same work was
  // published again under a newer one; every other row follows the pipeline's root.
  const rootIntentOf = (p, pf) => p?.data?.platforms?.[pf]?.root ?? p?.data?.taskIntentId ?? null;
  function publicationBinding(sid, rec, p) {
    const d = p?.data ?? {}, frozen = d.manifestBinding;
    const children = Object.entries(d.platforms ?? {}).sort(([a],[b]) => a.localeCompare(b))
      .map(([pf,s]) => [pf,s.intentId ?? null,s.manifestPath ?? d.manifestPath ?? null]);
    const revision = fullDigest([publicationOwner(sid,rec),p?.createdAt ?? null,d.manifestPath ?? null,
      frozen?.owner ?? null,Object.entries(frozen?.manifests ?? {}).sort(([a],[b]) => a.localeCompare(b)),d.taskIntentId ?? null,d.card?.card_id ?? null,children]);
    let reason = !frozen || !frozen.manifests?.[d.manifestPath] ? 'PUBLISH_BINDING_MISSING'
      : frozen.owner !== publicationOwner(sid,rec) ? 'PUBLISH_BINDING_CHANGED' : null;
    if (!reason) for (const [path, hash] of Object.entries(frozen.manifests)) {
      try { if (manifestDigest(path) !== hash) { reason='PUBLISH_MANIFEST_CHANGED'; break; } }
      catch { reason='PUBLISH_MANIFEST_UNAVAILABLE'; break; }
    }
    return { status: reason ? 'UNVERIFIED' : 'VERIFIED', revision, ...(reason ? { reason } : {}) };
  }
  const bindingError = (code, field) => Object.assign(new Error(code.startsWith('SELECTION_FRAME_')
    ? '原选帧证据缺失、已冻结或与当前计划不一致，未继续渲染。保留原任务和已验证计划；不要改选段、对白或帧引用绕过校验，也不要重新抽帧或重复制作。'
    : '原发布关联缺失或已变化，未继续调用下层工具。请保留原结果；不要按同路径新清单重读、重传或重投。'), field === undefined ? { code } : { code, field });
  function assertPublication(sid, p, expected) {
    const current = records.get(sid), stored = current.pipelines?.[p?.id];
    const binding = publicationBinding(sid,current,stored);
    if (!stored || binding.status !== 'VERIFIED') throw bindingError(binding.reason ?? 'PUBLISH_BINDING_MISSING');
    if (expected !== undefined && binding.revision !== expected) throw bindingError('PUBLISH_BINDING_CHANGED');
    return binding;
  }

  /** One sub-call through the full tool pipeline, journaled as STARTED → DONE/FAILED in the pipeline. */
  async function step(exec, sid, rec, p, stage, name, args, extra = {}) {
    const originalRun=originalCalls.get(sid);originalRun?.check(rec,p);
    const postprocessCheck=p.kind==='seedance'&&stage==='postprocess'?postprocessAuthority(exec,rec,p):null;
    // N9: an unverifiable (missing or changed, unpruned) snapshot authorizes nothing new and never reads as "no
    // execution". Only the exact original query/collection of work already sent may still run, under the session's
    // current owner, the original stop record and the auto-query window; settings, Create, render and writes still stop.
    const originalQuery=['ark_generation_complete','ark_generation_status','platform_publish_status_read'].includes(name);
    let unverified=false;
    try{snapshotOf(rec,p);}catch(error){if(!originalQuery||SETTINGS_STAGES.has(stage))throw error;unverified=true;}
    if(unverified){
      const owner=currentOwner();owner?.assertCurrent();
      if(!owner)throw Object.assign(new Error('MEMBERSHIP_LOGIN_REQUIRED'),{code:'MEMBERSHIP_LOGIN_REQUIRED'});
      if(settingsHash(owner.accountOwner)!==settingsHash(exec.agent?.session?.header?.accountOwner??null))
        throw Object.assign(new Error('TASK_EXECUTION_UNTRUSTED'),{code:'TASK_EXECUTION_UNTRUSTED'});
      if(p.data.stop?.requestedAt&&!readOnlyStages.has(stage))throw Object.assign(new Error('TASK_STOPPED'),{code:'TASK_STOPPED'});
    }
    const execution=unverified?null:executionOf(rec,p);
    if(execution&&activeCalls.get(sid)?.exec===exec){
      activeCalls.get(sid).executionKey=execution.key;
      setRunReportActive(rec.taskRuns?.[execution.key],true);
    }
    // Healthy durable collection follows the Host's ten-minute progress clock.
    // Unknown submissions and damaged snapshots retain the original five-minute query bound.
    const progressingGeneration = execution && !unverified && generationProgressPhase(rec,p);
    if((execution||unverified)&&!progressingGeneration&&!extra.manualOriginalRead&&originalQuery){
      const query=p.data.originalQuery??={startedAt:p.steps.find(s=>['execute','submit'].includes(s.stage))?.at??now()};
      const decision=originalQueryDecision({startedAt:query.startedAt});
      if(!decision.allowed){query.stopCode=decision.code;save(sid,rec);return {ok:false,code:decision.code,
        message:'自动核验窗口已结束；原请求、状态与费用证据保留，可只读查询原任务，不会重新提交。'};}
    }
    if(execution&&!readOnlyStages.has(stage)){
      const assertNotStopped=()=>{
        // A later explicit postprocess turn may inspect the already delivered
        // source. It cannot reopen Create, publication or the stopped run.
        const pp=p.data.postprocess;
        const continuedSelection=p.kind==='seedance'&&['selection-frames','selection-frame-pin'].includes(stage)
          &&pp?.state==='WAITING_SELECTION'&&pp.humanReference&&pp.humanSource!==p.data.humanSource
          &&pp.humanSource===humanRequestSource(exec)&&pp.selectionStopBinding===fullDigest(p.data.stop??null);
        if(Object.values(rec.pipelines??{}).some(other=>other.data?.stop?.requestedAt&&snapshotOf(rec,other)?.execution?.key===execution.key
          &&!(other===p&&continuedSelection)))
          throw Object.assign(new Error('TASK_STOPPED'),{code:'TASK_STOPPED'});
      };
      assertNotStopped();
      const owner=currentOwner();owner.assertCurrent();
      assertTaskExecutionCurrent(snapshotOf(rec,p),{expectedSha256:p.data.settingsSnapshot.sha256,ownerKey:settingsHash(owner.accountOwner)});
      assertNotStopped();
    }
    const localRender=p.kind==='produce'&&stage==='render'&&['video_settings','video_settings_render'].includes(name);
    const renderOwner=localRender?currentOwner():null;
    renderOwner?.assertCurrent();
    const renderArgs=localRender?fullDigest(p.data.args):null;
    const renderHumanSource=localRender?humanRequestSource(exec):null;
    const sameRenderHuman=()=>selectionHumanSource(p)===humanRequestSource(exec)
      ||originalRun?.selected.pipelineId===p.id&&originalRun.selected.continuation!==undefined
      ||p.data.multiSource&&humanRequestSource(exec)===renderHumanSource
        &&multiContinuation(exec,rec,p,{operationId:args.request?.operationId});
    if(p.kind==='produce'&&stage==='render'){
      const root=rec.pipelines?.[p.data.recoveryRoot]??p,recovery=root.data.localRecovery;
      if(recovery?.stopped&&!p.data.unknownRetryAttempt&&!openRecoveryRound(exec,root,recovery)){
        if(root.data.problemReceipt)p.data.problemReceipt=structuredClone(root.data.problemReceipt);
        return {ok:false,code:recovery.stopCode??'LOCAL_RECOVERY_STOPPED',message:'原处理的自动恢复已停止，版本变化不会重置停止记录。'};
      }
    }
    // Actual account/config/request authority is checked by the original Host tool.
    const checkGeneration=()=>{if(p.kind.startsWith('seedance'))exec.signal?.throwIfAborted();};
    checkGeneration();
    const original = p.kind === 'publish' ? publicationBinding(sid,rec,p) : null;
    if (original) assertPublication(sid,p,original.revision);
    rec.hostSeq = (rec.hostSeq ?? 0) + 1;
    let callId = `${exec.callId}:host:${rec.hostSeq}`;
    // A resumed preparation retains the original Host operation and reservation.
    if (p.kind === 'seedance' && stage === 'prepare') {
      const root = p.data.prepareCallId ??= callId;
      callId = extra.batchIndex ? root + ':flash-item:' + extra.batchIndex : root;
    }
    // C11-2: the stage runs under the task's snapshot. A stage that consumes settings stops here, before the call, on a
    // missing or changed snapshot; a collection or status read of work already sent is never blocked by it.
    let bound = null;
    try { bound = snapshotOf(rec, p); } catch (error) { if (SETTINGS_STAGES.has(stage)) throw error; }
    // `extra` is journaled with STARTED, before the call: a crash mid-call must already know what the call touches.
    const s = { stage, name, callId, operationId: args.request?.operationId, state: 'STARTED', at: now(), ...extra };
    if(localRender&&args.request?.action==='render')s.renderInput={request:structuredClone(args.request),requestSha256:fullDigest(args.request),
      argsSha256:renderArgs,humanSource:p.data.humanSource,ownerKey:fullDigest(renderOwner.accountOwner),settingsSha256:p.data.settingsSnapshot?.sha256??null};
    if(p.kind==='produce'&&name==='video_cards'&&(stage==='render'&&args.request?.action==='repair'&&args.request.coverRevision!==undefined
      ||stage==='revise'&&args.request?.action==='reviseSubtitle')){
      const owner=currentOwner();owner?.assertCurrent();
      if(!owner)throw bindingError('MEMBERSHIP_LOGIN_REQUIRED');
      s.renderInput={request:structuredClone(args.request),requestSha256:fullDigest(args.request),argsSha256:fullDigest(p.data.args),
        humanSource:p.data.humanSource,ownerKey:fullDigest(owner.accountOwner),settingsSha256:p.data.settingsSnapshot?.sha256??null};
    }
    p.steps.push(s); while (p.steps.length > 80) { const index=p.steps.findIndex(item=>item.stage!=='selection-image'); if(index<0)break; p.data.stepsPruned=true; p.steps.splice(index,1); }
    p.stage = stage; p.updatedAt = now(); save(sid, rec);
    exec.signal?.throwIfAborted();
    if (original) assertPublication(sid,p,original.revision);
    originalRun?.check(rec,p);
    let r, toolOutcome, uncertain = false, dispatched = false;
    const observePhase = localRender && args.request?.operationId ? ({task, epoch, operation, phase}) => {
      if (exec.signal?.aborted || operation !== s.operationId || epoch !== args.request.ownerEpoch
        || !sameIdentity(task, args.request.task) || !['RENDERING','VERIFYING_OUTPUT'].includes(phase)
        || s.state !== 'STARTED' || s.editPhase === phase || s.editPhase === 'VERIFYING_OUTPUT') return;
      try {
        renderOwner.assertCurrent();
        if (records.get(sid).pipelines?.[p.id] !== p) return;
        s.editPhase = phase;
        save(sid, rec);
      } catch { /* Progress is advisory. The original render still enforces its own admission and commit. */ }
    } : null;
    if (observePhase) progressChannel.subscribe(observePhase);
    try {
      // Creation snapshots precede task allocation. Bind the actual Host task
      // for downstream readers without rewriting that immutable snapshot.
      const task=localRender&&execution&&bound?.capturedBy==='produce_video'&&bound.task?.taskId===null?Object.freeze({...p.data.task}):null;
      const authority=task?{task,assertCurrent:async()=>{renderOwner.assertCurrent();originalRun?.check(rec,p);},check:()=>{
        exec.signal?.throwIfAborted();renderOwner.assertCurrent();originalRun?.check(rec,p);
        if(records.get(sid).pipelines?.[p.id]!==p||snapshotOf(rec,p)!==bound||bound.task.pipelineId!==p.id
          ||bound.task.sessionId!==task.sessionId||typeof task.taskId!=='string'||!task.taskId
          ||!sameIdentity(p.data.task,task)||!sameIdentity(args.request?.task,task)
          ||renderArgs!==fullDigest(p.data.args)||!sameRenderHuman()
          ||Object.values(rec.pipelines??{}).some(other=>other.data?.stop?.requestedAt
            &&snapshotOf(rec,other)?.execution?.key===execution?.key))throw bindingError('TASK_EXECUTION_UNTRUSTED');
      }}:postprocessCheck?{assertCurrent:async()=>postprocessCheck(),check:postprocessCheck}:undefined;
      postprocessCheck?.();
      const publisher = name.startsWith('platform_publish_') ? ctx.get?.('platformPublishReadback') : null;
      const retainWechatDraft = p.kind === 'produce' && name === 'video_settings_render' && p.data.retainWechatTitleDraft === true;
      const dispatch = dispatchArgs => settingsScope.run(bound, async () => {
        exec.signal?.throwIfAborted();originalRun?.check(rec,p);
        if(original)assertPublication(sid,p,original.revision);
        // A missing capability is provably a no-write only before calling the executor.
        // The same error returned from an entered executor can follow platform effects.
        if (stage === 'publish' && name === 'platform_publish_direct'
          && typeof ctx.tools.executable === 'function' && ctx.tools.executable(name, exec.agent, exec.toolSet) === undefined) {
          throw Object.assign(new Error('当前发布工具尚未就绪，本次未调用平台。'), { code: 'PUBLISH_EXECUTOR_UNAVAILABLE' });
        }
        dispatched = true;
        if(name==='platform_publish_reupload_binding_read'){
          if(typeof publisher?.readReuploadBinding!=='function')throw bindingError('REUPLOAD_BINDING_READER_UNAVAILABLE');
          const value=await publisher.readReuploadBinding(dispatchArgs,exec);
          return {value,content:[{type:'text',text:JSON.stringify(value)}]};
        }
        return executeNestedTool(ctx,{ name, arguments: dispatchArgs, callId, rootCallId: exec.rootCallId ?? exec.callId, agent: exec.agent, signal: exec.signal, parent: exec.token, toolSet: exec.toolSet });
      }, authority, retainWechatDraft);
      // Keep the original absolute path in the task and byte binding; only the
      // tool input uses the publisher's relative-path contract, including reads.
      if (typeof args.manifestPath === 'string' && isAbsolute(args.manifestPath) && typeof publisher?.withManifestForHost === 'function') {
        const adopted = Object.values(rec.pipelines ?? {}).find(item => ['produce','seedance'].includes(item.kind)
          && item.data.manifestPath === p.data.manifestPath && item.data.adoptedOutput)?.data.adoptedOutput;
        const version = adopted ? {...adopted.task,workId:adopted.workId,version:adopted.version}
          : versions(rec).find(v => v.manifestPath === p.data.manifestPath);
        const binding = p.data.workCardBinding ?? (version && {sessionId:version.sessionId,taskId:version.taskId,workId:version.workId,version:version.version,
          sha256:p.data.manifestBinding?.manifests?.[args.manifestPath]});
        r = await publisher.withManifestForHost(args.manifestPath, exec, binding, path => dispatch({...args,manifestPath:path}));
      } else {
        const dispatchArgs = typeof args.manifestPath === 'string' && isAbsolute(args.manifestPath) && typeof publisher?.manifestPathForHost === 'function'
          ? {...args,manifestPath:publisher.manifestPathForHost(args.manifestPath)} : args;
        r = await dispatch(dispatchArgs);
      }
      toolOutcome = 'RETURNED';
    } catch (e) { toolOutcome = dispatched ? 'REJECTED' : 'NOT_DISPATCHED'; uncertain = dispatched; r = { isError: true, content: [{ type: 'text', text: `Error: ${e?.code ? `${e.code}: ` : ''}${e?.message ?? e}` }] }; }
    finally { if (observePhase) progressChannel.unsubscribe(observePhase); }
    originalRun?.check(rec,p);
    checkGeneration();postprocessCheck?.();
    if(localRender){
      exec.signal?.throwIfAborted();renderOwner?.assertCurrent();
      if(records.get(sid).pipelines?.[p.id]!==p || renderArgs!==fullDigest(p.data.args)
        || !sameRenderHuman()) throw Object.assign(new Error('OUTCOME_UNKNOWN'),{code:'OUTCOME_UNKNOWN'});
    }
    // Do not save stale results over a new owner/task or dispatch another action after an await drift.
    if (original) { exec.signal?.throwIfAborted(); assertPublication(sid,p,original.revision); }
    const text = textOf(r?.content);
    const value = r?.isError ? undefined : (r?.value ?? parse(text));
    const revisionRender=localRender&&args.request?.action==='render'||stage==='render'&&name==='video_cards'&&args.request?.action==='repair';
    if(revisionRender && rec.pipelines?.[p.data.parentPipeline]?.kind==='seedance' && p.data.generatedSourceBase
      && !r?.isError && value?.ok!==false && value?.action!=='selectionPrepared'){
      const receipt=name==='video_cards'?value?.result??value:value;
      const verified=await verifiedLocalRevision(exec,rec,p,args.request,receipt);
      if(!verified){
        const code='POSTPROCESS_RESULT_UNVERIFIED';
        Object.assign(s,{state:'STARTED',code,end:now(),toolOutcome,execution:{state:'UNKNOWN'}});
        save(sid,rec);
        return {ok:false,code,message:'原作品版本、文件或本次制作回执无法核对。',retryable:false,execution:s.execution};
      }
    }
    const submittedHere=new Set();
    if (original && value) {
      if (value.manifest_sha256 && value.manifest_sha256 !== p.data.manifestBinding.manifests[args.manifestPath])
        throw bindingError('PUBLISH_RECEIPT_MANIFEST_MISMATCH');
      const roots = [value.publish_task?.task_id, value.task_intent_id, value.task_id].filter(x => x != null);
      if (roots.some(x => !/^[0-9a-f]{64}$/.test(x) || x !== roots[0]))
        throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
      const root = roots[0];
      // A call names platforms of one root intent. Rows with their own root keep it; the others follow the pipeline's.
      const callPlatforms=args.platforms ?? (args.platform ? [args.platform] : []);
      const callRoots=[...new Set(callPlatforms.map(pf=>rootIntentOf(p,pf)))];
      const ownRoot=callPlatforms.some(pf=>p.data.platforms?.[pf]?.root);
      const expectedRoot=callRoots.length===1?callRoots[0]:p.data.taskIntentId ?? null;
      if (/^[0-9a-f]{64}$/.test(root ?? '')) {
        if (callRoots.length>1 || expectedRoot && expectedRoot!==root) throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
      }
      // The native WC copy-revision continuation returns the original TASK
      // root and a new linked child, rather than a generic resume intent.
      const taskContinuation=name==='platform_publish_resume_compose' && args.platform==='wechat_channels'
        && value.schema_version==='baishang-publish-task-result.v1' && /^[0-9a-f]{64}$/.test(root??'')
        && root===value.intent_id && root===expectedRoot;
      const priorKuaishouState = p.data.platforms?.kuaishou?.state;
      const currentPageRead=name==='platform_publish_status_read'&&args.platform==='kuaishou'
        &&value.schema_version==='baishang-kuaishou-bound-status-read.v1'&&value.status==='BOUND_COMPOSE_INSPECTED'
        &&value.requested_intent_id===args.intentId&&args.intentId===p.data.platforms.kuaishou?.intentId
        &&/^[0-9a-f]{64}$/.test(root??'')&&value.task_intent_id===expectedRoot&&root===expectedRoot
        &&value.manifest_sha256===p.data.manifestBinding.manifests[args.manifestPath]
        &&value.external_writes_performed===false&&value.upload_attempted===false&&value.submit_attempted===false
        &&value.inspection?.bound_page_verified===true&&['FILE_BOUND','PREPARED'].includes(value.binding_state?.state)
        &&value.binding_state.submit_attempt_count===0&&!p.data.platforms.kuaishou?.clicked
        &&!DONE_STATES.test(priorKuaishouState)&&(priorKuaishouState==='UNKNOWN'||!MAYBE_SUBMITTED.test(priorKuaishouState))
        &&['FILE_SELECTED','UPLOADED','COVERS_APPLIED','FORM_FILLED'].includes(value.publish_task?.platforms?.kuaishou?.state)
        &&value.publish_task.platforms.kuaishou.may_have_submitted===false
        &&['RESUME','CONTINUE','NEEDS_SUPPORT'].includes(value.publish_task.platforms.kuaishou.next);
      const childUpdates = [];
      const requested=args.platforms ?? (args.platform ? [args.platform] : []);
      const effects=value.current_invocation_effects, trace=value.execution_trace, effectKeys=['upload_attempted','submit_attempted'];
      const scopedTask=(name==='platform_publish_direct'||taskContinuation)&&value.schema_version==='baishang-publish-task-result.v1'
        &&/^[0-9a-f]{64}$/.test(root??'')&&root===value.intent_id&&(!expectedRoot||root===expectedRoot)
        &&value.manifest_sha256===p.data.manifestBinding.manifests[args.manifestPath]
        &&effects?.scope==='CURRENT_INVOCATION'&&typeof effects.complete==='boolean'
        &&Object.keys(effects).length===4&&Array.isArray(trace)&&trace.length>0
        &&trace.every(stage=>stage&&requested.includes(stage.platform)
          &&(stage.intent_id===undefined&&!effects.complete||/^[0-9a-f]{64}$/.test(stage.intent_id??'')&&stage.intent_id===value.child_intents?.[stage.platform]?.intent_id)
          &&(!effects.complete||stage.stage_effects&&Object.keys(stage.stage_effects).length===2&&effectKeys.every(key=>typeof stage.stage_effects[key]==='boolean')))
        &&(!effects.complete||effectKeys.every(key=>effects[key]===trace.some(stage=>stage.stage_effects[key])));
      const receiptPlatforms=[...new Set([...requested,...Object.keys(value.publish_task?.platforms ?? {}),...Object.keys(value.child_intents ?? {})])];
      for (const pf of receiptPlatforms) {
        if (!PLATFORMS.includes(pf)) throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
        const row = value.publish_task?.platforms?.[pf] ?? value.platforms?.[pf] ?? value.results?.[pf];
        const children = [value.child_intents?.[pf]?.intent_id,
          ...(value.status === 'ALREADY_SUBMITTED' && !p.data.platforms[pf]?.intentId
            ? (value.prior_tasks ?? []).filter(task => task.platform === pf).map(task => task.task_id) : []),
          row?.intent_id, row?.intentId,
          ...(args.platform === pf && !taskContinuation ? [value.intent_id, value.intentId] : [])].filter(x => x != null);
        if (children.some(x => !/^[0-9a-f]{64}$/.test(x) || x !== children[0]))
          throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
        const child = children[0];
        if (/^[0-9a-f]{64}$/.test(child ?? '')) {
          const prior=p.data.platforms[pf]?.intentId;
          // A TASK result also carries historical children from other local versions.
          // Keep this Host's prior binding; only the proven current invocation may advance it.
          const historical=value.results?.[pf]?.effective_manifest_sha256;
          // Keeping a different-version historical binding does not assert that it had no effects.
          if(prior&&prior!==child&&scopedTask&&!requested.includes(pf)
            &&/^[0-9a-f]{64}$/.test(historical??'')&&historical!==value.manifest_sha256)continue;
          if (prior && prior!==child && !((name==='platform_publish_direct'||taskContinuation||currentPageRead) && requested.includes(pf))) throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
          childUpdates.push([pf,child]);
        }
      }
      if(scopedTask&&r?.value===value&&effects.complete&&effects.submit_attempted){
        for(const stage of trace)if(stage.stage_effects.submit_attempted&&
          value.publish_task?.platforms?.[stage.platform]?.may_have_submitted!==false)submittedHere.add(stage.platform);
      }
      if (root && !ownRoot) p.data.taskIntentId = root;
      for (const [pf,child] of childUpdates) (p.data.platforms[pf] ??= {state:null,failures:{}}).intentId = child;
      if(currentPageRead){
        const row=p.data.platforms.kuaishou;
        row.interrupted=false;row.state=value.publish_task.platforms.kuaishou.state;
      }
    }
    if(name==='platform_publish_status_read'&&!r?.isError)reconcileBeforeFileStep(exec,p,value);
    const errVal = r?.isError ? parse(text.replace(/^Error:\s*/, '')) : undefined;
    const localFailure = localExecutionFailure(name, value);
    if (localFailure) uncertain = true;
    const code = (r?.isError ? (r?.error?.info?.code ?? errVal?.error?.code ?? text.match(/^Error:\s*([A-Z][A-Z0-9_]{3,})/)?.[1] ?? 'TOOL_ERROR') : (localFailure?.code ?? (value?.ok === false ? (value?.error?.code ?? 'TOOL_FAILED') : null)));
    const message = r?.isError ? (errVal?.error?.message ?? text.replace(/^Error:\s*/, '').slice(0, 200)) : (value?.ok === false ? (value?.error?.message ?? '') : undefined);
    // Only a page checked and returned by resumeSelection/continueMulti advances its cursor.
    const readingPage=stage==='selection-read'||stage==='source-page';
    if(!code&&!readingPage&&['produce','seedance'].includes(p.kind)&&value?.action==='selectionPrepared'){
      p.data.selectionContext=value.selection;
      // Keep the engine's own preparation verdict: a failed speech preparation must not read as a plain visual fallback.
      p.data.preparationFailure=value.preparation?.status==='FAILED'?value.preparation:undefined;
    }
    // C11-4: transcript paging is tracked by the Host; a selectionPlan before the last page is refused below.
    // Pages count only in order from offset 0, per attempt and transcript: jumping to the last page does not complete it.
    if(!code&&!readingPage&&['produce','seedance'].includes(p.kind)&&typeof value?.selection?.operationId==='string'&&value.selection.basis!=='VISUAL_FRAMES'){
      const sel=value.selection,offset=Number.isSafeInteger(args.request?.selectionOffset)?args.request.selectionOffset:0;
      noteSinglePage(p,sel,offset);
    }
    const dispatch=value?.error?.execution;
    s.state = code ? (!dispatched ? 'FAILED' : localRender ? dispatch?.state==='NOT_STARTED'?'FAILED':'STARTED' :
      (uncertain || /UNKNOWN|UNCERTAIN|COMMIT|TOOL_ERROR|CANCEL|TIMEOUT|ABORT|TRANSPORT/.test(code)) && ['render', 'revise', 'trim', 'execute', 'publish', 'reconcile', 'authorize', 'source-prepare'].includes(stage) ? 'STARTED' : 'FAILED') : value?.action==='selectionPrepared' ? 'PREPARED' : stage === 'trim' ? 'STARTED' : 'DONE';
    if(code&&!dispatched)s.execution={state:'NOT_STARTED'};
    else if(localRender&&code)s.execution={state:dispatch?.state==='NOT_STARTED'?'NOT_STARTED':'UNKNOWN'};
    s.code = code ?? undefined; s.end = now(); s.toolOutcome = toolOutcome;
    const detail = r?.isError ? (r?.error?.info ?? errVal?.error) : value?.error;
    const context = errorContext(detail, detail?.diagnostics ?? (r?.isError ? errVal : value)?.diagnostics, code);
    // Only the actual render tool's pre-dispatch validation response proves a
    // correction safe. A model flag, parsed error string or missing reply cannot.
    if(localRender&&name==='video_settings_render'&&renderOwner&&!uncertain&&!r?.isError&&value?.ok===false
      &&code==='INVALID_REQUEST'&&detail.retryable===true&&context.execution?.state==='NOT_STARTED'
      &&context.operationId===args.request.operationId&&context.stage==='render'&&context.field&&context.expected)
      s.rejection={...context,argsSha256:renderArgs,requestSha256:fullDigest(args.request),humanSource:p.data.humanSource,
        ownerEpoch:args.request.ownerEpoch,ownerKey:fullDigest(renderOwner.accountOwner),task:structuredClone(args.request.task),settingsSha256:p.data.settingsSnapshot?.sha256??null};
    if(localRender&&name==='video_settings_render'&&toolOutcome==='RETURNED'&&!uncertain&&!r?.isError&&r?.value===value
      &&value?.ok===false&&value.action==='render'&&code==='SELECTION_CROSSES_WORD'&&dispatch?.state==='NOT_STARTED'
      &&s.renderInput&&args.request.selectionSources)
      s.selectionRejection={requestSha256:s.renderInput.requestSha256};
    const durable=r?.value?.error?.preMediaRejection;
    if(localRender&&toolOutcome==='RETURNED'&&!r?.isError&&r?.value===value&&value?.ok===false&&value.action==='render'
      &&s.renderInput&&!args.request.writerContinuation&&durable
      &&Object.keys(durable).sort().join(',')==='inputDigest,inputRevision,revision'
      &&Number.isSafeInteger(durable.revision)&&durable.revision>=2&&durable.revision%2===0
      &&typeof durable.inputDigest==='string'&&/^[a-f0-9]{64}$/.test(durable.inputDigest)
      &&typeof durable.inputRevision==='string'&&/^[a-f0-9]{64}$/.test(durable.inputRevision)){
      const {ownerEpoch,continuation,...input}=args.request;
      if(durable.inputDigest===settingsHash(input))s.preMediaRejection={proof:structuredClone(durable),requestSha256:s.renderInput.requestSha256};
    }
    if(localRender&&p.data.preMediaRecovery&&toolOutcome==='RETURNED'&&!r?.isError&&r?.value===value){
      if(!code&&value?.schema_version==='baishang-video-settings-render.v1')s.structuredReceipt=structuredClone(value);
      else if(value?.action==='render'&&value.ok===false&&s.renderInput&&detail?.operationId===s.operationId
        &&((s.preMediaRejection&&s.execution?.state==='NOT_STARTED')||context.stage==='ingest.response')){
        const {diagnostics,...fields}=context;
        s.structuredReceipt={ok:false,action:'render',error:{code,message:String(message??'').slice(0,300),...fields,
          operationId:s.operationId,retryable:false,hint:fields.hint??'本次媒体处理尚未开始。修正原因后，沿原任务和原操作继续。'}};
      }
    }
    // Persist each actual submit attempt in the same write as the returned step. A crash
    // or an unreadable receipt between here and card adoption must still permit reads only.
    for(const pf of submittedHere){
      const row=p.data.platforms[pf];
      row.committedSubmitAttempt={intentId:row.intentId,manifestSha256:value.manifest_sha256};
      row.state='UNKNOWN_AFTER_SUBMIT';row.clicked=true;row.toolNext='STATUS_READ_ONLY';
    }
    p.updatedAt = now(); save(sid, rec);
    // Ordinary Host substeps have no run_code PTC event. Deliver their actual
    // native return through the existing observer, including read-only recovery.
    if(original&&!code&&!r?.isError&&r?.value===value&&
      ['platform_publish_direct','platform_publish_resume_compose','platform_publish_status_read'].includes(name)){
      const works=serviceIdentity(ctx.get('videoWorks')),observe=works?.observeToolResult,session=exec.agent?.session,owner=currentOwner();
      const revision=publicationBinding(sid,rec,p).revision;
      const check=()=>{exec.signal?.throwIfAborted();owner?.assertCurrent();
        if(!owner||settingsHash(owner.accountOwner)!==settingsHash(session?.header?.accountOwner??null)||
          exec.agent?.session!==session||records.get(sid)!==rec||rec.pipelines?.[p.id]!==p||
          serviceIdentity(ctx.get('videoWorks'))!==works||works?.observeToolResult!==observe)throw bindingError('TASK_EXECUTION_UNTRUSTED');
        assertPublication(sid,p,revision);};
      if(typeof observe==='function'){
        check();
        try { await observe.call(works,session,{name,callId,arguments:structuredClone(args)},value); }
        catch(error){
          check();
          if(error.code!=='FILE_MISSING'||!submittedHere.size)throw error;
          return {ok:false,code:error.code,message:'本次提交已尝试，提交回执未核实。请按原操作只读核对。',next:'STATUS_READ_ONLY'};
        }
        check();
      }
    }
    return { ok: !code, code, message, value, text, ...context };
  }

  // A consumed render can only be reconciled from its actual structured return
  // and the original task-selected work record. Neither a journal state nor a
  // parsed tool message grants another dispatch or proves a completed version.
  async function completePreMedia(exec,sid,rec,p) {
    const recovery=p.data.preMediaRecovery,intent=recovery?.selectionIntent??recovery;
    const request=intent?.request,attempt=p.steps.findLast(s=>s.stage==='render');
    const receipt=attempt?.structuredReceipt,attemptPin=fullDigest(attempt??null);
    const owner=currentOwner(),works=ctx.get?.('videoWorks');
    const identity=value=>value?.[Symbol.for('cordis.original')]??value;
    const implementation=identity(works),method=implementation?.getBoundExecution;
    const pin=fullDigest({args:p.data.args,task:p.data.task,snapshot:p.data.settingsSnapshot,recovery});
    const originalRun=originalCalls.get(sid),sameHuman=()=>selectionHumanSource(p)===humanRequestSource(exec)
      ||originalRun?.selected.pipelineId===p.id&&originalRun.selected.continuation!==undefined;
    const check=()=>{exec.signal?.throwIfAborted();owner?.assertCurrent();originalRun?.check(rec,p);
      if(!owner||records.get(sid).pipelines?.[p.id]!==p||p.data.stop||p.status==='SUPERSEDED'
        ||p.steps.findLast(s=>s.stage==='render')!==attempt||fullDigest(attempt??null)!==attemptPin
        ||recovery.ownerKey!==fullDigest(owner.accountOwner)||recovery.humanSource!==humanRequestSource(exec)&&!sameHuman()
        ||recovery.argsSha256!==fullDigest(p.data.args)||recovery.settingsSha256!==(p.data.settingsSnapshot?.sha256??null)
        ||pin!==fullDigest({args:p.data.args,task:p.data.task,snapshot:p.data.settingsSnapshot,recovery})
        ||identity(ctx.get?.('videoWorks'))!==implementation||implementation?.getBoundExecution!==method)
        throw bindingError('ORIGINAL_RUN_CHANGED');};
    if (attempt?.preMediaRejection && attempt.execution?.state==='NOT_STARTED') {
      check();
      const children=Object.values(rec.pipelines).filter(child=>child.kind==='produce' && child.status==='DONE'
        && child.data.parentPipeline===p.id && child.data.recoveryRoot===p.id && child.data.source===p.data.source
        && rec.settingsSnapshots?.[child.id]?.ownerKey===rec.settingsSnapshots?.[p.id]?.ownerKey);
      if (children.length===1) {
        const child=children[0], output=child.data.adoptedOutput;
        if (output?.task?.sessionId===exec.agent.session.id && output.manifestSha256===child.data.manifestSha256
          && manifestDigest(child.data.manifestPath)===output.manifestSha256) {
          const manifest=parse(String(readText(child.data.manifestPath)));
          if (manifest.work_id===output.workId && manifest.version===output.version && manifest.task_id===output.task.taskId
            && manifest.session_id===output.task.sessionId && manifest.operation_id===output.operationId
            && manifest.request_sha256===output.requestSha256 && manifest.video?.sha256===child.data.videoSha256) {
            check();
            return reply(child,'原操作在制作前被拒；已从同一原片恢复的后继版本可用。',{originalPipeline:p.id,
              originalOperationId:attempt.operationId,originalExecution:'NOT_STARTED',...producedOf(child)});
          }
        }
      }
    }
    let bound;
    try {
      check();
      if(!request||fullDigest(request)!==intent.requestSha256||!sameIdentity(request.task,p.data.task)
        ||attempt?.toolOutcome!=='RETURNED'||!attempt.end
        ||attempt.renderInput?.requestSha256!==intent.requestSha256
        ||fullDigest(attempt.renderInput.request)!==intent.requestSha256)throw bindingError('RENDER_RECEIPT_UNVERIFIED');
      if(receipt?.ok===false&&receipt.action==='render'&&receipt.error?.operationId===request.operationId){
        const error=receipt.error;
        finish(sid,rec,p,'NEEDS_ATTENTION',{lastError:error});
        return {pipeline:p.id,status:p.status,stage:p.stage,error,next:error.hint};
      }
      if(attempt.state!=='DONE'||receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.ok===false
        ||receipt.operation_id!==request.operationId||receipt.task_id!==request.task.taskId
        ||receipt.session_id!==request.task.sessionId||!receipt.work_id||!receipt.reservation_id
        ||!Number.isSafeInteger(receipt.version)||receipt.version<1||typeof method!=='function')
        throw bindingError('RENDER_RECEIPT_UNVERIFIED');
      bound=await works.getBoundExecution(request.task,receipt.version,{sessionId:request.task.sessionId},exec.signal);check();
      const reservation=bound?.reservation;
      if(bound?.status!=='COMPLETED'||!sameIdentity(bound.task,request.task)
        ||reservation?.status!=='COMPLETED'||reservation.workId!==receipt.work_id||reservation.version!==receipt.version
        ||reservation.operationId!==request.operationId||reservation.reservationId!==receipt.reservation_id
        ||!sameIdentity(bound.receipt,receipt)||typeof bound.authority?.check!=='function'
        ||typeof bound.authority?.assertCurrent!=='function')throw bindingError('RENDER_RECEIPT_UNVERIFIED');
      bound.authority.check();await bound.authority.assertCurrent();check();
      const settings=await step(exec,sid,rec,p,'recovery-read','video_settings',{request:{action:'read',projection:'metadata'}});check();
      if(!settings.ok||settings.value?.currentTask?.sessionId!==request.task.sessionId
        ||settings.value.ownerEpoch!==request.ownerEpoch
        ||settings.value.defaultsRevision!==recovery.request.continuation.inputRevision)throw bindingError('TASK_SETTINGS_DRIFT');
      const source=await step(exec,sid,rec,p,'recovery-source','baishang_local_exec',{source_hash:{path:request.source.path}});check();
      if(!source.ok||String(source.value?.stdout??'').trim().split(/\s+/u)[0]!==request.source.sha256)throw bindingError('SOURCE_CHANGED');
      await bound.authority.assertCurrent();check();bound.authority.check();
    } catch(error) {
      // Never turn a missing, stale or rejected readback into permission to render.
      // Guard exceptions leave the durable consumed intent intact for read-only reconciliation.
      check();
      return attentionUnknown(sid,rec,p,'render');
    }
    const original=originalCalls.get(sid);
    if(original)original.adoptOutput(rec,p,receipt);else adoptRender(p,receipt);
    if(recovery.selectionIntent)p.data.selectionPlan=structuredClone(recovery.selectionIntent.plan);
    recovery.state='COMPLETED';
    if(!p.data.args.platforms?.length){finish(sid,rec,p,'DONE');return reply(p,'已完成原操作的准确后继，保留原失败记录。',
      {version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath});}
    // Rendering and publication have separate durable completion boundaries.
    // The existing publication journal handles confirmation, uncertainty and deduplication.
    finish(sid,rec,p,'RUNNING');
    const result=await publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath,
      ...(p.data.args.publicationModes?{publicationModes:p.data.args.publicationModes}:{})},exec,{via:'produce_video',production:p});
    finish(sid,rec,p,result.overall==='DONE'||result.publication==='NO_ACTION_THIS_TURN'?'DONE':'RUNNING');
    return {...result,produced:producedOf(p)};
  }

  async function recoverPreMedia(exec,sid,rec,p,nextArgs) {
    const originalRun=originalCalls.get(sid);
    const sameHuman=()=>selectionHumanSource(p)===humanRequestSource(exec)
      ||originalRun?.selected.pipelineId===p.id&&originalRun.selected.continuation!==undefined;
    const attempt=p.steps.findLast(s=>s.stage==='render'),saved=attempt?.renderInput,proof=attempt?.preMediaRejection?.proof;
    if(!proof||!saved||p.data.preMediaRecovery&&(p.data.preMediaRecovery.state!=='UNKNOWN'||p.data.preMediaRecovery.requestSha256!==saved.requestSha256)||p.data.stepsPruned||p.data.stop||p.data.version||p.data.multiSource
      ||['STOPPED','SUPERSEDED','DONE'].includes(p.status)||attempt.toolOutcome!=='RETURNED'||!attempt.end
      ||attempt.preMediaRejection.requestSha256!==saved.requestSha256||fullDigest(saved.request)!==saved.requestSha256
      ||saved.request.writerContinuation||saved.argsSha256!==fullDigest(p.data.args)
      ||saved.humanSource!==p.data.humanSource||!sameHuman()||saved.settingsSha256!==(p.data.settingsSnapshot?.sha256??null)
      ||!sameIdentity(saved.request.task,p.data.task)||saved.request.operationId!==attempt.operationId
      ||p.steps.some(x=>x!==attempt&&['render','revise','trim','source-prepare','execute','publish','authorize'].includes(x.stage)
        &&!(x.stage==='render'&&x.operationId===attempt.operationId&&x.toolOutcome==='RETURNED'&&x.preMediaRejection)))return null;
    const {ownerEpoch,continuation,...original}=saved.request;
    if(!Number.isSafeInteger(proof.revision)||proof.revision<2||proof.revision%2!==0||proof.inputDigest!==settingsHash(original))return null;
    const owner=currentOwner(),service=ctx.tools.get?.('video_settings',exec.agent);
    const check=()=>{exec.signal?.throwIfAborted();owner?.assertCurrent();originalCalls.get(sid)?.check(rec,p);
      if(!owner||saved.ownerKey!==fullDigest(owner.accountOwner)||records.get(sid).pipelines?.[p.id]!==p
        ||p.data.stop||saved.humanSource!==p.data.humanSource||!sameHuman()||ctx.tools.get?.('video_settings',exec.agent)!==service)
        throw bindingError('ORIGINAL_RUN_CHANGED');};
    check();
    const successor=structuredClone(original),args=nextArgs??p.data.args;
    const omit=value=>Object.fromEntries(Object.entries(value).filter(([k])=>!['title','coverSubtitle','coverFrameSeconds'].includes(k)));
    if(!sameIdentity(omit(args),omit(p.data.args)))return null;
    for(const [arg,key]of [['title','title'],['coverSubtitle','subtitle']])if(!sameIdentity(args[arg],p.data.args[arg])){
      if(typeof args[arg]!=='string'||!args[arg].trim())return null;
      successor.content={...successor.content,[key]:args[arg]};
    }
    if(!sameIdentity(args.coverFrameSeconds,p.data.args.coverFrameSeconds)){
      if(!successor.source||!Number.isFinite(args.coverFrameSeconds)||args.coverFrameSeconds<0)return null;
      successor.source.frameSeconds=args.coverFrameSeconds;
    }
    const read=await step(exec,sid,rec,p,'recovery-read','video_settings',{request:{action:'read',projection:'metadata'}});check();
    const settings=read.value;
    if(!read.ok||settings.currentTask?.sessionId!==p.data.task.sessionId||settings.ownerEpoch!==ownerEpoch
      ||settings.defaultsRevision!==proof.inputRevision)return null;
    const request={...successor,ownerEpoch:settings.ownerEpoch,continuation:{expectedRevision:proof.revision,originalInputDigest:proof.inputDigest,
      inputRevision:settings.defaultsRevision,successorInputDigest:settingsHash(successor)}};
    const recovery={state:'REQUESTED',originalCallId:attempt.callId,requestSha256:fullDigest(request),request:structuredClone(request),
      ownerKey:saved.ownerKey,humanSource:humanRequestSource(exec),argsSha256:saved.argsSha256,settingsSha256:saved.settingsSha256,at:now()};
    p.data.preMediaRecovery=recovery;save(sid,rec);check();
    const result=await step(exec,sid,rec,p,'render','video_settings_render',{request});check();
    if(result.ok&&result.value?.action==='selectionPrepared'){
      if(!sameIdentity(result.value.selection?.task,p.data.task)||result.value.selection.operationId!==attempt.operationId)
        throw bindingError('SELECTION_PREPARATION_CHANGED','selection.recovery.render.selection');
      recovery.state='WAITING_SELECTION';recovery.selectionBinding=fullDigest({task:result.value.selection.task,operationId:result.value.selection.operationId,
        attemptId:result.value.selection.attemptId,request:result.value.selection.request});p.data.selectionContext=result.value.selection;finish(sid,rec,p,'RUNNING');return selectionReply(p,result.value.selection);
    }
    recovery.state='UNKNOWN';save(sid,rec);return completePreMedia(exec,sid,rec,p);
  }

  function correctRejectedInput(exec,sid,rec,p,args) {
    const attempt=p.steps.findLast(s=>s.stage==='render'),proof=attempt?.rejection;
    const field=proof?.field;
    const inputField=field?.replace(/^request\./u,'');
    const key=({'content.title':'title','content.subtitle':'coverSubtitle','source.frameSeconds':'coverFrameSeconds',
      'source.path':'source','outputDirectory':'outputDirectory','asrLanguage':'asrLanguage','selectionGoal':'selectionGoal'})[inputField]
      ?? (/^content\.subtitleCues(?:\[\d+\](?:\.(?:text|start|end))?)?$/u.test(inputField??'')?'subtitleCues':
        /^sourceTracks(?:\.(?:video|audio))?$/u.test(inputField??'')?'sourceTracks':
        /^clip(?:\.(?:startSeconds|endSeconds))?$/u.test(inputField??'')?'trim':undefined);
    if(!key||p.data.stepsPruned||p.data.selectionContext||p.data.multiSource||p.data.version
      ||p.data.lastError?.code!=='INVALID_REQUEST'||p.data.lastError.execution?.state!=='NOT_STARTED'
      ||attempt.state!=='FAILED'||proof.argsSha256!==fullDigest(p.data.args)||proof.humanSource!==humanRequestSource(exec)
      ||proof.operationId!==attempt.operationId||proof.settingsSha256!==(p.data.settingsSnapshot?.sha256??null)
      ||!sameIdentity(proof.task,p.data.task)
      ||p.steps.some(s=>['render','revise','trim','source-prepare','execute','publish','authorize'].includes(s.stage)
        &&(s.state!=='FAILED'||!s.rejection))) return false;
    const omitted=value=>Object.fromEntries(Object.entries(value).filter(([name])=>name!==key));
    if(!sameIdentity(omitted(args),omitted(p.data.args))||sameIdentity(args,p.data.args))return false;
    exec.signal?.throwIfAborted();const owner=currentOwner();if(!owner)return false;owner.assertCurrent();
    if(proof.ownerKey!==fullDigest(owner.accountOwner))return false;
    // Keep the same pipeline, task and operation ID. The original rejection and
    // arguments remain durable; a correction is saved before any subsequent step.
    (p.data.corrections??=[]).push({at:now(),operationId:attempt.operationId,callId:attempt.callId,field,
      originalArgs:structuredClone(p.data.args),originalError:structuredClone(p.data.lastError),
      correctedArgs:structuredClone(args),proof:structuredClone(proof)});
    p.data.args=structuredClone(args);
    if(['title','coverSubtitle','coverFrameSeconds','sourceTracks'].includes(key))delete p.data[key];
    finish(sid,rec,p,'RUNNING');return true;
  }
  /** Unknown attempts stay in history but never lock a later model call. */
  const UNKNOWN_RETRY = /UNKNOWN|UNCERTAIN|UNCONFIRMED|NOT_COMMITTED|TIMEOUT|TIMED_OUT|IN_PROGRESS|IN_FLIGHT/u;
  const activeRenderCommitUnknown = p => p?.steps?.findLast(step => ['render','revise'].includes(step.stage)
    && !step.retrySuperseded && step.code === 'RENDER_COMMIT_UNKNOWN');
  const hasRenderCommitUnknown = (p, error) => error?.code === 'RENDER_COMMIT_UNKNOWN' || !!activeRenderCommitUnknown(p);
  const unfinished = (p, stage) => p.steps.filter(s => s.stage === stage && (s.state === 'STARTED' || ['render','revise','trim'].includes(stage) && s.state === 'UNKNOWN') && !s.retrySuperseded);
  const done = (p, stage) => p.steps.some(s => s.stage === stage && s.state === 'DONE');
  const finish = (sid, rec, p, status, extra = {}) => { p.status = status; Object.assign(p.data, extra); p.updatedAt = now(); save(sid, rec); };

  // A live-turn delivery receipt contains only bindings and counts. Restart or
  // explicit reread uses the original preparation reader and its file checks.
  const deliveredTranscripts = new WeakMap();
  function noteSinglePage(p,sel,offset){
    const id=[sel.operationId,sel.attemptId??null,sel.transcriptSha256??null].join(':');
    const prev=p.data.selectionPaging?.id===id?p.data.selectionPaging:{id,operationId:sel.operationId,expected:0,complete:false,nextOffset:0};
    if(!prev.complete&&offset===prev.expected){prev.expected=sel.nextOffset??null;prev.complete=sel.nextOffset===null;}
    prev.nextOffset=prev.complete?null:prev.expected;
    p.data.selectionPaging=prev;
  }
  const changedPage=()=>fail('SELECTION_PREPARATION_CHANGED','本次分页与当前准备的操作、尝试或转写不一致。请核对原准备后继续。','selectionPage');
  const samePage=(sel,pin)=>Boolean(sel&&pin&&sel.operationId===pin.operationId&&sel.attemptId===pin.attemptId
    &&sameIdentity(sel.task,pin.task) && (sel.basis === 'VISUAL_FRAMES'
      ? sel.transcriptSha256 == null && pin.transcriptSha256 === null
      : /^[a-f0-9]{64}$/.test(sel.transcriptSha256 ?? '') && sel.transcriptSha256 === pin.transcriptSha256));
  function selectionReply(p,context,adoptedPlan,unstartedGeneration=false) {
    const {request,...selection}=context;
    if(p.data.args?.platforms?.length)selection.platformCopy={requiredPlatforms:p.data.args.platforms,providedPlatforms:Object.keys(request?.content?.platformCopy??{}),instruction:PLATFORM_COPY_SCHEMA.description};
    // R69 / UR-10: the persona context and the remaining goal parts kept out of the engine's 4,096-character field.
    if(p.data.personaSelection?.personaContext!==undefined)selection.goalContext={personaContext:p.data.personaSelection.personaContext,
      ...(p.data.personaSelection.goalParts?{selectionGoalParts:[...p.data.personaSelection.goalParts]}:{})};
    else if(p.data.goalFit)selection.goalContext={selectionGoalParts:[...p.data.goalFit.goalParts]};
    if(adoptedPlan)return reply(p,(unstartedGeneration?'原未执行的生成后处理计划':'原已采纳选片计划')+'和帧证据已核对，原渲染预留已查询为不存在。下一步只传本次返回的 selectionPlan 原样继续；包括 reason 在内不得改写任何字段，不调用 selectionFrames、不重新抽帧或选择封面。尚未重新渲染。',
      {action:'selectionPrepared',selection,selectionPlan:{operationId:context.operationId,...structuredClone(adoptedPlan)},nextAction:unstartedGeneration?'resume_original_plan':'resume_adopted_plan'});
    if(context.basis==='VISUAL_FRAMES'){
      delete p.data.selectionPaging;
      // A failed speech preparation is a real failure, not a silent visual fallback: surface it on the first return.
      const failed=p.data.preparationFailure;
      if(failed?.status==='FAILED'){
        const errorCode=failed.errorCode??'ASR_WORKER_FAILED';
        return reply(p,'语音识别准备失败（'+errorCode+'），本次只完成画面准备，没有提交转写。先看 diagnostic 与 recovery：可重新准备，或改用带时间码字幕（subtitleCues）继续，不要补造字幕、对白或标题。尚未渲染。',
          {action:'selectionPrepared',selection,nextAction:'inspect_frames',errorCode,
            ...(failed.diagnostic?{diagnostic:failed.diagnostic}:{}),...(failed.recovery?{recovery:failed.recovery}:{}),
            warnings:[{code:errorCode}]});
      }
      return reply(p,'原素材画面准备已核对；先用 selectionFrames 读取当前 operationId/attemptId 的真实画面，再按这些画面选择保留区间和封面。语音状态仍为 '+context.speechEvidence+'；没有转写分页，不补造字幕、对白或标题。尚未渲染。',
        {action:'selectionPrepared',selection,nextAction:'inspect_frames'});
    }
    const {offset,words,nextOffset,totalWords}=context;
    const fullPage=offset===0&&nextOffset===null&&totalWords>0&&Array.isArray(words)&&words.length===totalWords;
    if(fullPage&&p.kind==='produce')deliveredTranscripts.set(p,{source:selectionHumanSource(p),
      operationId:context.operationId,attemptId:context.attemptId,transcriptSha256:context.transcriptSha256,totalWords});
    const paging=p.data.selectionPaging;
    const nextPage=paging?.id===[context.operationId,context.attemptId??null,context.transcriptSha256??null].join(':')
      ?paging.nextOffset:nextOffset;
    const nextAction=nextPage===null?'select_ranges':'read_next_page';
    const pageNote=fullPage?`本次已返回完整转写（${words.length}/${totalWords} 词），直接使用本次词表。 `:
      Number.isInteger(nextPage)?`下一页只读 offset=${nextPage}。 `:'';
    if(request?.content?.subtitleCues)return reply(p,pageNote+'转写只用于理解原素材与选择封面。保留锁定对白的原有时码及完整原片，不填 dialogue 或改写字幕；读完全部分页，再用 selectionFrames 查看实际画面，selectionPlan.cover 只补缺失文案与帧引用。尚未渲染。',
      {action:'selectionPrepared',selection,nextAction,nextOffset:nextPage});
    const subtitle=p.data.settingsSnapshot?.edit?.subtitle,maxChars=subtitle?.maxCharsPerLine??12,maxLines=subtitle?.maxLines??1,capacity=maxChars*maxLines;
    return reply(p,pageNote+`转写已准备；先做字幕文本 QC，再一次性烧录字幕和封面，不先出片后返修。主模型须阅读全部分页，按用户目标选取完整语句并填 dialogue：先按原话语义校对全部 ${context.totalWords??'原'} 个词，再按语义分句覆盖全部原词并保留原词索引。同一错别字横跨相邻 wordIndex 时必须逐字改齐；检查同词的全部出现位置，不能只改一处或只改半个词。实际听辨或用户确认的纠错保留原证据；按上下文或任务材料明确给定的用词校正，普通词标 CONTEXT_ONLY/COMMON_WORD，人名、地名、品牌标 CONTEXT_ONLY/PROTECTED_ENTITY，并在 note 写明依据。两类均应用等长汉字1—4字、改1—2字的校正，全计划最多1000项；原词与时码保留。金额、否定词和不确定词保留原文，不把猜不清的词改成事实。文档依据保持 CONTEXT_ONLY，不写成听辨或用户确认。每句按纠错后的显示文字不超过 ${capacity} 字（${maxChars} 字×${maxLines} 行），必须能独立读顺；长句在完整语义簇、停顿或标点处拆分，不在连接词或词组中间结束，不机械按字数截断。源视频、WAV、任务和 operationId 取本次 selection，不能编造听辨证据。封面缺少文案或选帧时，先用 selectionFrames 查看当前 operationId/attemptId 的真实画面，再在 selectionPlan.cover 中补充缺少的标题、副标题和帧引用；不得覆盖明确指定内容。发布文案放 selectionPlan.platformCopy；续接只传 selectionPlan，沿用首次制作的平台、设置和素材。contextProposalCount 可省略，由引擎按实际上下文改动计数。文本 QC 完成后一次最终编码。尚未渲染。`,
      {action:'selectionPrepared',selection,nextAction,nextOffset:nextPage});
  }
  function recoveryHuman(exec){
    const human=exec.agent?.session?.snapshotEvents?.().filter(e=>e.type==='user/message'&&e.data?.source?.kind==='user'&&
      (!exec.agent.session.isOwnSeq||exec.agent.session.isOwnSeq(e.seq))).at(-1);
    const text=(human?.data?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
    // Every wording of an explicit continuation of local work opens the next round; a hold, a question or a publication-only message does not.
    const instruction=classifyTaskInstruction(text);
    return {key:human?fullDigest([human.data.id,human.seq,human.data.content]):null,text,instruction,
      continues:/^proceed[。！!.\s]*$/iu.test(text)||[TASK_INSTRUCTION.RESUME,TASK_INSTRUCTION.RESUME_LOCAL].includes(instruction.type)};
  }
  // A later explicit continuation opens one new bounded round on the original operation. The round's own start time and
  // attempt base replace neither the recorded failures nor the requests; repeated calls under the same message stay in the round.
  function openRecoveryRound(exec,root,recovery){
    const human=recoveryHuman(exec);
    if(!recovery.stopped||!human.continues||!human.key||human.key===recovery.humanEvent)return false;
    recovery.round++;recovery.roundStart=recovery.failures.length;recovery.stopped=false;recovery.humanEvent=human.key;
    delete recovery.stopCode;recovery.roundStartedAt=now();recovery.roundBase=null;
    if(root.data.problemReceipt){(root.data.problemReceipts??=[]).push(root.data.problemReceipt);delete root.data.problemReceipt;}
    return true;
  }
  async function recoverOriginalProduce(exec,sid,rec,p,epoch,initialError,preparationRead,source=p) {
    if(p.data.preMediaRecovery?.state==='WAITING_SELECTION')return null;
    const continued=await recoverPreMedia(exec,sid,rec,p);if(continued)return continued;
    if(p.data.preMediaRecovery&&p.steps.findLast(s=>s.stage==='render')?.structuredReceipt)return completePreMedia(exec,sid,rec,p);
    const last=source.steps.findLast(s=>(s.stage==='render'||source.data.args?.subtitleFixes&&s.stage==='revise')&&s.operationId),task=source.data.task;
    if(!last||!task)return null;
    const operationId=last.operationId;
    // Only the native original-run entry may reconcile a saved render request.
    // Engine recoveryOnly refuses a missing reservation before ingest, ASR or rendering.
    const original=originalCalls.get(sid),failure=initialError??p.data.lastError;
    let saved=last.renderInput;
    // Older cover calls persisted their exact pipeline arguments but not the derived
    // repair envelope. Engine recoveryOnly must match an existing reservation before
    // accepting this reconstruction; it cannot create a replacement operation.
    if(original&&!saved&&last.name==='video_cards'&&last.code==='RENDER_COMMIT_UNKNOWN'&&p.data.args?.coverOnly===true
      &&p.data.coverBase&&operationId==='cover-'+digest([sid,p.id,p.data.coverBase])){
      const owner=currentOwner();owner?.assertCurrent();original.check(rec,p);
      if(!owner)return attention(sid,rec,p,{code:'MEMBERSHIP_LOGIN_REQUIRED'});
      const a=p.data.args,request={action:'repair',ownerEpoch:epoch,...p.data.coverBase,operationId,
        coverRevision:{...(a.title===undefined?{}:{title:a.title}),...(a.coverSubtitle===undefined?{}:{subtitle:a.coverSubtitle}),
          ...(a.coverFrameSeconds===undefined?{}:{frameSeconds:a.coverFrameSeconds})},
        ...(a.covers===undefined?{}:{targets:a.covers.map(c=>({kind:'cover',...c}))}),
        ...(a.coverDraftRefs===undefined?{}:{draftRefs:a.coverDraftRefs}),...(a.outputDirectory===undefined?{}:{outputDirectory:a.outputDirectory})};
      saved={request,requestSha256:fullDigest(request),argsSha256:fullDigest(a),humanSource:p.data.humanSource,
        ownerKey:fullDigest(owner.accountOwner),settingsSha256:p.data.settingsSnapshot?.sha256??null};
    }
    if(original&&!saved&&last.stage==='revise'&&last.name==='video_cards'&&last.code==='RENDER_COMMIT_UNKNOWN'
      &&Array.isArray(p.data.args?.subtitleFixes)&&p.data.args.subtitleFixes.every(f=>Number.isInteger(f.wordIndex))
      &&operationId==='subtitle-'+digest([sid,p.id,p.data.workId,p.data.baseline])){
      const owner=currentOwner();owner?.assertCurrent();original.check(rec,p);
      if(!owner)return attention(sid,rec,p,{code:'MEMBERSHIP_LOGIN_REQUIRED'});
      const request={action:'reviseSubtitle',ownerEpoch:epoch,workId:p.data.workId,version:p.data.baseline,operationId,
        replacements:p.data.args.subtitleFixes.map(f=>({wordIndex:f.wordIndex,text:f.to}))};
      saved={request,requestSha256:fullDigest(request),argsSha256:fullDigest(p.data.args),humanSource:p.data.humanSource,
        ownerKey:fullDigest(owner.accountOwner),settingsSha256:p.data.settingsSnapshot?.sha256??null};
    }
    // A settled pre-media plan rejection is not a request to read the preparation again.
    // Let resumeSelection validate the corrected plan against the same operation and evidence.
    // Unknown, failed or already-executing renders keep their original read-only recovery path.
    if(source===p&&saved?.request?.selectionPlan&&last.code===failure?.code&&PLAN_INPUT_CODES.has(failure?.code)
      &&last.execution?.state==='NOT_STARTED'&&last.toolOutcome==='RETURNED'&&last.end)return null;
    const commitUnknown=source===p&&!preparationRead?.value?.preparation?.render&&(original?!p.data.args?.platforms?.length:!saved?.request?.selectionPlan)
      &&(last.code==='RENDER_COMMIT_UNKNOWN'||failure?.code==='RENDER_COMMIT_UNKNOWN');
    const recoveryOwner=currentOwner(),service=commitUnknown?undefined:ctx.tools.get?.('video_settings',exec.agent);
    const check=()=>{exec.signal?.throwIfAborted();recoveryOwner?.assertCurrent();originalCalls.get(sid)?.check(rec,p);
      if(ctx.tools.get?.('video_settings',exec.agent)!==service)throw bindingError('ORIGINAL_RUN_CHANGED');};
    const read=async()=>{check();const result=await step(exec,sid,rec,p,'recovery-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task,operationId}});check();return result;};
    const queried=preparationRead??(commitUnknown?null:await read());
    const indexed=queried?.ok&&!queried.value?.preparation?queried.value?.operation:null;
    if(indexed&&(!sameIdentity(indexed.task,task)||indexed.operationId!==operationId||!indexed.reservationId))
      return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID',message:'任务、操作号或预留记录不一致，请从原任务卡核对。'});
    if(indexed&&indexed.status==='FAILED')
      return attention(sid,rec,p,{code:indexed.failureCode??'EXECUTION_FAILED',message:'该次本地渲染已登记为失败。可从原作品卡查看原因或明确重做一个本地版本。'},
        {retryable:false});
    if(commitUnknown||indexed&&source===p){
      const owner=currentOwner();owner?.assertCurrent();original?.check(rec,p);
      const cover=saved?.request?.action==='repair'&&saved.request.coverRevision!==undefined;
      const subtitle=saved?.request?.action==='reviseSubtitle'&&last.stage==='revise'&&p.data.args?.subtitleFixes;
      const indexedRevision=indexed?.kind==='repair'&&last.name==='video_cards'&&['repair','reviseSubtitle'].includes(saved?.request?.action)
        &&saved.request.workId===indexed.workId&&Number.isSafeInteger(saved.request.version)&&saved.request.version<indexed.version;
      const revisionBase=cover?p.data.coverBase:subtitle?{workId:p.data.workId,version:p.data.baseline}:
        indexedRevision?{workId:saved.request.workId,version:saved.request.version}:null;
      // Native original runs carry their own authority. Legacy journals without
      // taskRuns use the same frozen evidence, but only inside the original human request.
      if(!owner||!saved||saved.requestSha256!==fullDigest(saved.request)||saved.argsSha256!==fullDigest(p.data.args)
        ||saved.humanSource!==p.data.humanSource||saved.ownerKey!==fullDigest(owner.accountOwner)
        ||!original&&p.data.humanSource!==humanRequestSource(exec)
        ||saved.settingsSha256!==p.data.settingsSnapshot?.sha256||!revisionBase&&saved.request.action!=='render'
        ||saved.request.operationId!==operationId||(revisionBase?last.name!=='video_cards'||saved.request.workId!==revisionBase.workId
          ||saved.request.version!==revisionBase.version||!indexedRevision&&operationId!==(cover?'cover-'+digest([sid,p.id,revisionBase]):'subtitle-'+digest([sid,p.id,revisionBase.workId,revisionBase.version])):!isDeepStrictEqual(saved.request.task,task)))
        return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID',message:'原制作输入绑定不完整，未恢复或重新制作。'},{retryable:false});
      const recovered=await step(exec,sid,rec,p,'commit-recovery',revisionBase?'video_cards':'video_settings_render',{
        request:{...structuredClone(saved.request),ownerEpoch:epoch,recoveryOnly:true}});
      original?.check(rec,p);owner.assertCurrent();
      if(!recovered.ok)return attention(sid,rec,p,recovered);
      const receipt=recovered.value?.result??recovered.value?.render??recovered.value;
      if(receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.operation_id!==operationId
        ||receipt.task_id!==task.taskId||receipt.session_id!==task.sessionId||!Number.isSafeInteger(receipt.version)
        ||indexed&&(receipt.work_id!==indexed.workId||receipt.version!==indexed.version||receipt.reservation_id!==indexed.reservationId)
        ||revisionBase&&(receipt.work_id!==revisionBase.workId||receipt.version<=revisionBase.version))
        return attention(sid,rec,p,{code:'RENDER_COMMIT_UNKNOWN',message:'原操作返回尚未核定，保留原记录。'},{retryable:true});
      if(original)original.adoptOutput(rec,p,receipt);
      else{p.data.sourceOutput??={version:p.data.version??null,workId:p.data.workId??null,manifestPath:p.data.manifestPath??null};adoptRender(p,receipt);}
      if(cover){
        const files=await step(exec,sid,rec,p,'cover-files','video_cards',{request:{action:'files',ownerEpoch:epoch,workId:p.data.workId,version:p.data.version}});
        original?.check(rec,p);owner.assertCurrent();
        if(!files.ok)return attention(sid,rec,p,files);
        const videos=(files.value.files??[]).filter(file=>file.kind==='video');
        if(videos.length!==1)return attention(sid,rec,p,{code:'COVER_VIDEO_LINK_UNAVAILABLE',message:'原封面已恢复收录，原视频关联尚未确认。'});
        adoptCoverVideo(p,videos[0]);
      }
      finish(sid,rec,p,'DONE');
      if(p.data.args?.platforms?.length){
        const published=await publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath,
          ...(p.data.args.publicationModes?{publicationModes:p.data.args.publicationModes}:{})},exec,{via:'produce_video',production:p,fresh:true});
        return {...published,produced:producedOf(p)};
      }
      return reply(p,'原成品已恢复提交，未重新渲染；未发布。',producedOf(p));
    }
    const prep=queried.value?.preparation;
    if(!queried.ok||!prep||prep.task?.sessionId!==task.sessionId||prep.task?.taskId!==task.taskId||
      prep.operationId!==operationId&&prep.requestedOperationId!==operationId)return source===p?null:attention(sid,rec,p,queried.ok?{code:'ORIGINAL_RENDER_BINDING_INVALID'}:queried);
    if(prep.render&&saved?.request?.selectionPlan&&!prep.cancelled&&source.data.selectionContext?.attemptId===prep.attemptId){
      const owner=recoveryOwner,works=ctx.get('videoWorks');
      if(source!==p&&p.data.args.redoOfVersion!==undefined&&p.data.args.redoOfVersion!==prep.render.version)return null;
      if(!owner||!works?.getBoundExecution||p.data.stop||saved.ownerKey!==fullDigest(owner.accountOwner)
        ||saved.requestSha256!==fullDigest(saved.request)||saved.argsSha256!==fullDigest(source.data.args)
        ||saved.humanSource!==source.data.humanSource||saved.settingsSha256!==source.data.settingsSnapshot?.sha256
        ||source!==p&&!sameIdentity(p.data.task,task)
        ||!sameIdentity(saved.request.task,task)||saved.request.operationId!==operationId)
        return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID'});
      const {ownerEpoch:previousEpoch,...request}=saved.request;
      const bound=await works.getBoundExecution(prep.render.workId,prep.render.version,{sessionId:task.sessionId},exec.signal);
      check();
      if(!bound||!sameIdentity(bound.task,task)||bound.reservation.operationId!==operationId
        ||bound.reservation.workId!==prep.render.workId||bound.reservation.version!==prep.render.version
        ||bound.identities?.renderRequestDigest!==settingsHash({request,workActionRequest:null}))
        return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID'});
      const failed=bound.status==='FAILED',nextId=failed?'repair-'+digest([sid,p.id,bound.reservation.reservationId]):operationId;
      const recovered=failed
        ?await step(exec,sid,rec,p,source===p?'repair':'render','video_cards',{request:{action:'repair',ownerEpoch:epoch,workId:prep.render.workId,version:prep.render.version,operationId:nextId}},
          source===p?{}:{repairOf:{workId:prep.render.workId,version:prep.render.version}})
        :await step(exec,sid,rec,p,'commit-recovery','video_settings_render',{request:{...request,ownerEpoch:epoch,recoveryOnly:true}});
      check();
      if(!recovered.ok)return attention(sid,rec,p,recovered);
      const receipt=recovered.value?.result??recovered.value?.render??recovered.value;
      if(receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.operation_id!==nextId
        ||receipt.work_id!==prep.render.workId||receipt.task_id!==task.taskId||receipt.session_id!==task.sessionId
        ||!Number.isSafeInteger(receipt.version)||(failed?receipt.version<=prep.render.version:receipt.version!==prep.render.version))
        return attention(sid,rec,p,{code:'RENDER_COMMIT_UNKNOWN'});
      p.data.selectionPlan=structuredClone(request.selectionPlan);
      if(original)original.adoptOutput(rec,p,receipt);else adoptRender(p,receipt);
      p.data.freshManifest=p.data.manifestPath;finish(sid,rec,p,'DONE');
      if(p.data.args.platforms?.length){
        const published=await publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath,
          ...(p.data.args.publicationModes?{publicationModes:p.data.args.publicationModes}:{})},exec,{via:'produce_video',production:p,fresh:true});
        return {...published,produced:producedOf(p)};
      }
      return reply(p,'已按原选段和设置完成制作。',producedOf(p));
    }
    if(source!==p)return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID'});
    const error=initialError??p.data.lastError;
    let adoptedPrepared=false;
    if(!p.data.stop&&!p.data.stepsPruned&&prep.hostAdopted===true&&prep.cancelled===false&&prep.render===null&&prep.status==='TRANSCRIBED_NOT_QC'&&prep.processSettled===true
      &&last.toolOutcome==='RETURNED'&&last.end&&saved?.request?.selectionPlan&&saved.requestSha256===fullDigest(saved.request)
      &&saved.request.action==='render'&&saved.request.operationId===operationId
      &&saved.argsSha256===fullDigest(p.data.args)&&saved.humanSource===p.data.humanSource
      &&saved.settingsSha256===p.data.settingsSnapshot?.sha256&&sameIdentity(saved.request.task,task)){
      const bindings=ctx.get('videoSettingsBindings'),registration=ctx.reflect?._getImpl('videoSettingsBindings')??bindings;
      const owner=currentOwner();owner?.assertCurrent();
      if(owner&&saved.ownerKey===fullDigest(owner.accountOwner)&&typeof bindings?.asrPreparation==='function'&&typeof bindings.lookupExecution==='function'){
        const source=humanRequestSource(exec),pin=fullDigest({task:p.data.task,args:p.data.args,snapshot:snapshotOf(rec,p)});
        const current=()=>{check();owner.assertCurrent();
          if(records.get(sid).pipelines?.[p.id]!==p||!p.steps.includes(last)||last.renderInput!==saved||p.data.stop
            ||humanRequestSource(exec)!==source||saved.requestSha256!==fullDigest(saved.request)
            ||pin!==fullDigest({task:p.data.task,args:p.data.args,snapshot:snapshotOf(rec,p)})
            ||(ctx.reflect?._getImpl('videoSettingsBindings')??ctx.get('videoSettingsBindings'))!==registration)throw bindingError('ORIGINAL_RUN_CHANGED');};
        current();
        const caller={sessionId:task.sessionId},record=await bindings.asrPreparation({action:'read',task,operationId},owner,caller,exec.signal);
        current();
        if(record?.operationId===operationId&&record.currentAttemptId===prep.attemptId&&sameIdentity(record.task,task)
          &&record.cancelled===false&&record.render===null&&record.attempts.at(-1)?.hostAdopted===true
          &&record.attempts.at(-1).attemptId===prep.attemptId
          &&sameIdentity(record.selectionPlan,saved.request.selectionPlan)){
          const {ownerEpoch:_epoch,recoveryOnly:_recovery,...request}=saved.request;
          const renderRequestDigest=settingsHash({request,workActionRequest:null});
          const reserved=await bindings.lookupExecution({task,operationId,renderRequestDigest},owner,caller,exec.signal);
          current();
          if(reserved==null){adoptedPrepared=true;last.recoveryObservation={at:now(),operationId,attemptId:prep.attemptId,renderRequestDigest,reservation:'ABSENT'};}
        }
      }
    }
    if(prep.cancelled||prep.hostAdopted&&!adoptedPrepared||prep.render||prep.status==='UNKNOWN'||prep.processSettled!==true||
      typeof prep.attemptId!=='string'||!Array.isArray(prep.attempts))return null;
    const selection=queried.value.selection;
    const silentVisualEdit=prep.status==='FAILED'&&prep.recovery?.action==='none'&&source.data.args?.subtitles===false
      &&selection?.basis==='VISUAL_FRAMES'&&selection.speechEvidence===prep.speechEvidence
      &&['DIGITAL_SILENCE','NO_AUDIO_STREAM'].includes(prep.speechEvidence)
      &&selection.request?.targets?.every(target=>target.kind!=='subtitle')&&!selection.request.dialogueReview&&!selection.request.content?.subtitleCues?.length;
    if((prep.status==='TRANSCRIBED_NOT_QC'||silentVisualEdit)&&selection?.operationId===prep.operationId
      &&selection.attemptId===prep.attemptId
      &&selection.task?.sessionId===task.sessionId&&selection.task?.taskId===task.taskId){
      last.previousExecution??=last.execution;last.execution={state:'NOT_STARTED'};
      last.state='PREPARED';last.actualAttemptId=prep.attemptId;p.data.selectionContext=selection;
      finish(sid,rec,p,'RUNNING');return selectionReply(p,selection,adoptedPrepared?saved.request.selectionPlan:undefined);
    }
    const root=rec.pipelines?.[p.data.recoveryRoot]??p;
    const recovery=root.data.localRecovery??={round:1,roundStart:0,failures:[],requests:[],operationId};
    const execution=executionOf(rec,root);
    if(execution)recovery.startedAt??=root.steps.find(s=>s.stage==='render')?.at??root.createdAt;
    const observe=value=>{
      for(const a of value.attempts??[])if(a.status==='FAILED'&&a.processSettled===true&&typeof a.attemptId==='string'&&
        !recovery.failures.some(x=>x.attemptId===a.attemptId))recovery.failures.push({attemptId:a.attemptId,operationId:a.operationId??value.operationId,
          stage:a.stage??null,code:a.errorCode??'LOCAL_PROCESSING_FAILED',observedAt:now(),round:recovery.round});
    };
    observe(prep);
    const {key}=recoveryHuman(exec);
    if(openRecoveryRound(exec,root,recovery)&&p!==root)delete p.data.problemReceipt;
    const settledAttempts=value=>Math.max(new Set((value.attempts??[]).map(a=>a.attemptId)).size,1+recovery.requests.filter(r=>r.state==='SETTLED').length);
    if(recovery.roundBase===null)recovery.roundBase=settledAttempts(prep)-1;
    const roundBound={startedAt:recovery.roundStartedAt??recovery.startedAt,roundBase:recovery.roundBase??0};
    recovery.humanEvent??=key;
    const stopped=(code='LOCAL_RECOVERY_STOPPED')=>{
      recovery.stopped=true;
      recovery.stopCode=code;
      p.data.problemReceipt={schemaVersion:1,originalRequest:p.data.originalRequestText??null,pipeline:p.id,task:structuredClone(task),
        version:p.data.version??null,operationId,round:recovery.round,failures:structuredClone(recovery.failures.slice(recovery.roundStart)),
        history:structuredClone(recovery.failures),providerTaskId:null,providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
        preserved:'原素材、原操作、产物和失败记录均保留；本轮本地恢复没有调用供应商 Create。',
        next:execution?'原任务本轮已达本地恢复次数或时间边界，已停止自动重试并保留原操作；用户明确要求继续时，在原操作上开始新的一轮恢复。':'同一卡点已实际失败两次，当前无法解决。停止自动执行；核实修复后由用户决定继续原任务的下一轮，或保留现状。'};
      if(root!==p)root.data.problemReceipt=structuredClone(p.data.problemReceipt);
      save(sid,rec);return attention(sid,rec,p,{code,message:'原本地处理已达到恢复边界，自动恢复已停止。'});
    };
    if(execution){
      if(recovery.stopped)return stopped(recovery.stopCode);
      const decision=localRecoveryDecision({preparation:prep,task,operationId,requests:recovery.requests,...roundBound});
      if(!decision.allowed){
        if(['LOCAL_RECOVERY_EXHAUSTED','LOCAL_RECOVERY_WINDOW_EXHAUSTED'].includes(decision.code))return stopped(decision.code);
        return attention(sid,rec,p,{code:decision.code,message:'原恢复证据不足或结果未定，未执行新的尝试。'});
      }
    }else if(recovery.stopped||recovery.failures.length-recovery.roundStart>=2)return stopped();
    if(prep.status!=='FAILED'||prep.canRetry!==true||!recovery.failures.some(f=>f.attemptId===prep.attemptId)||
      !['retryInference','reprocessRaw'].includes(prep.recovery?.action))return null;
    const observation=fullDigest([epoch,prep]),previous=recovery.requests.at(-1);
    if(previous?.state==='UNKNOWN'||previous?.state==='NOT_STARTED'&&previous.observation===observation&&previous.humanEvent===key)
      return attention(sid,rec,p,error??{code:'LOCAL_RECOVERY_PREREQUISITE_REQUIRED',message:'原恢复条件尚未变化，未再次执行。'});
    // Fresh Engine evidence, not the spelling of TIMEOUT, closes this exact attempt.
    if(last.state==='STARTED'){last.state='FAILED';last.actualAttemptId=prep.attemptId;}
    const request={state:'REQUESTED',attemptId:prep.attemptId,operationId:prep.operationId,observation,humanEvent:key,at:now()};
    recovery.requests.push(request);save(sid,rec);
    const retry=await step(exec,sid,rec,p,'render','video_settings',{request:{action:'retryPreparation',ownerEpoch:epoch,task,
      operationId:prep.operationId,expectedAttemptId:prep.attemptId}});
    check();
    if(retry.ok&&retry.value?.action==='selectionPrepared'){
      request.state='SETTLED';recovery.stopped=false;
      p.data.selectionContext=retry.value.selection;finish(sid,rec,p,'RUNNING');return selectionReply(p,retry.value.selection);
    }
    const raw=retry.value,receipt=raw?.schema_version==='baishang-video-settings-render.v1'&&raw.action===undefined?raw:
      raw?.ok===true&&raw.action==='retryPreparation'?raw.render:undefined;
    const after=await read(),current=after.value?.preparation;
    const bound=after.ok&&current?.task?.sessionId===task.sessionId&&current?.task?.taskId===task.taskId&&
      (current.operationId===operationId||current.requestedOperationId===operationId);
    const observed=bound&&current.status!=='UNKNOWN'&&current.cancelled!==true&&current.render?.workId===receipt?.work_id
      &&current.render?.version===receipt?.version&&current.operationId===receipt?.operation_id;
    const historical=bound&&current.status!=='UNKNOWN'&&current.cancelled!==true&&raw?.ok===true&&raw.action==='retryPreparation'
      &&typeof prep.operationId==='string'&&prep.operationId.length>0&&receipt?.operation_id===prep.operationId;
    if(retry.ok&&receipt?.schema_version==='baishang-video-settings-render.v1'&&receipt.ok!==false
      &&receipt.task_id===task.taskId&&(receipt.session_id===undefined||receipt.session_id===task.sessionId)
      &&typeof receipt.work_id==='string'&&receipt.work_id.length>0&&(!p.data.workId||receipt.work_id===p.data.workId)
      &&Number.isSafeInteger(receipt.version)&&receipt.version>0&&(observed||historical)){
      const original=originalCalls.get(sid);exec.signal?.throwIfAborted();currentOwner()?.assertCurrent();
      if(original)original.adoptOutput(rec,p,receipt);
      else{p.data.sourceOutput??={version:p.data.version??null,workId:p.data.workId??null,manifestPath:p.data.manifestPath??null};adoptRender(p,receipt);}
      p.data.adoptedOutput.settledFailures=[...new Set(recovery.failures.map(f=>f.operationId))];
      request.state='SETTLED';recovery.stopped=false;finish(sid,rec,p,'DONE');
      return p.data.args?.platforms?.length?{...await publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath},exec,{via:'produce_video',production:p,fresh:true}),produced:producedOf(p)}:
        reply(p,'已沿原任务恢复出片，原失败记录保留。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath});
    }
    request.state=bound&&current.attemptId===prep.attemptId&&current.status==='FAILED'&&current.processSettled===true?'NOT_STARTED':
      bound&&current.processSettled===true?'SETTLED':'UNKNOWN';
    if(bound)observe(current);save(sid,rec);
    if(execution&&bound){
      const decision=localRecoveryDecision({preparation:current,task,operationId,requests:recovery.requests,...roundBound});
      if(['LOCAL_RECOVERY_EXHAUSTED','LOCAL_RECOVERY_WINDOW_EXHAUSTED'].includes(decision.code))return stopped(decision.code);
    }else if(!execution&&recovery.failures.length-recovery.roundStart>=2)return stopped();
    return attention(sid,rec,p,retry.ok?{code:'ASR_RETRY_RESULT_UNVERIFIED',message:'原恢复未返回可核对的结果。'}:retry);
  }

  // Native child receipts and final parent receipts are different facts. The
  // former is saved at settlement; the latter is read only from the durable log.
  const imageBlocks = content => (Array.isArray(content) ? content : []).flatMap(block =>
    block?.type === 'image' ? [block] : block?.type === 'tool-result' ? imageBlocks(block.content) : []);
  function selectionFrameAccess(exec,sid,rec,p) {
    const cached=p.data.selectionContext,service=ctx.get('videoSettingsBindings');
    if(typeof service?.asrPreparation!=='function')
      throw bindingError('SELECTION_FRAME_EVIDENCE_UNAVAILABLE');
    const owner=currentOwner(),registration=ctx.reflect?._getImpl('videoSettingsBindings')??service,query=ctx.sessionQuery;
    const argsPin=fullDigest(p.data.args),contextPin=fullDigest(cached),caller={sessionId:exec.agent.session.id};
    const check=()=>{
      owner?.assertCurrent();exec.signal?.throwIfAborted();originalCalls.get(sid)?.check(rec,p);
      const changed=field=>{throw bindingError('SELECTION_PREPARATION_CHANGED',field);};
      if(!owner)changed('selection.frames.pipeline.owner');
      if(p.data.stop)changed('selection.frames.pipeline.stopRequested');
      if(['STOPPED','SUPERSEDED'].includes(p.status))changed('selection.frames.pipeline.status');
      if(caller.sessionId!==cached.task.sessionId)changed('selection.frames.pipeline.session');
      if(records.get(sid).pipelines?.[p.id]!==p)changed('selection.frames.pipeline.recordReplaced');
      if((ctx.reflect?._getImpl('videoSettingsBindings')??ctx.get('videoSettingsBindings'))!==registration)changed('selection.frames.pipeline.service');
      if(argsPin!==fullDigest(p.data.args))changed('selection.frames.pipeline.args');
      if(contextPin!==fullDigest(p.data.selectionContext))changed('selection.frames.pipeline.context');
    };
    const read=async()=>{check();const record=await service.asrPreparation({action:'read',task:cached.task,operationId:cached.operationId},owner,caller,exec.signal);check();
      const changed=field=>{throw bindingError('SELECTION_PREPARATION_CHANGED',field);};
      if(!record)changed('selection.frames.pipeline.recordMissing');
      if(record.cancelled)changed('selection.frames.pipeline.cancelled');
      if(record.render)changed('selection.frames.pipeline.rendered');
      if(record.operationId!==cached.operationId)changed('selection.frames.pipeline.operation');
      if(record.currentAttemptId!==cached.attemptId)changed('selection.frames.pipeline.currentAttempt');
      if(!sameIdentity(record.task,cached.task))changed('selection.frames.pipeline.task');
      if(record.attempts.at(-1)?.attemptId!==cached.attemptId)changed('selection.frames.pipeline.lastAttempt');
      return record;};
    return {service,check,async load(){
      const record=await read();let evidence=structuredClone(record.attempts.at(-1).frameEvidence);
      if(!evidence)throw bindingError('SELECTION_FRAME_BINDING_MISMATCH');
      const core=value=>{const copy=structuredClone(value);delete copy.updatedAt;for(const a of copy.attempts){delete a.frameEvidence;delete a.updatedAt;}return fullDigest(copy);};
      const originalCore=core(record);
      const persist=async next=>{
        const current=await read();
        if(core(current)!==originalCore||!sameIdentity(current.attempts.at(-1).frameEvidence,evidence))
          throw bindingError('SELECTION_PREPARATION_CHANGED','selection.frames.pipeline.persist');
        if(sameIdentity(next,evidence))return;
        const updated=await service.asrPreparation({action:'update',task:cached.task,operationId:cached.operationId,
          attemptId:cached.attemptId,frameEvidence:next},owner,caller,exec.signal);check();
        if(!updated||core(updated)!==originalCore||!sameIdentity(updated.attempts.at(-1).frameEvidence,next))
          throw bindingError('SELECTION_FRAME_COMMIT_UNKNOWN');
        evidence=structuredClone(next);
      };
      const originalGenerationPlan=async events=>{
        if(p.kind!=='seedance')return;
        let plan=record.selectionPlan??p.data.selectionPlan;
        if(!plan&&evidence.planUse){
          const call=events.findLast(event=>event.type==='tool/call'&&event.data.callId===evidence.planUse.callId);
          try{const {operationId,...saved}=JSON.parse(call?.data.arguments).selectionPlan;
            if(operationId===cached.operationId)plan=saved;
          }catch{return;}
        }
        if(!plan)return;
        validateSelectionPlan(record,plan);
        check();return plan;
      };
      return {record,get evidence(){return evidence},persist,async assertOriginalGenerationCurrent(){check();if(core(await read())!==originalCore)throw bindingError('SELECTION_PREPARATION_CHANGED','selection.frames.pipeline.originalGeneration');},async originalGenerationPlan(){
        if(record.selectionPlan||p.data.selectionPlan||!evidence.planUse)return originalGenerationPlan([]);
        const observation=await query.observeSession(caller.sessionId,{signal:exec.signal,projectionMode:'none'});
        try{check();if(observation.header.id!==caller.sessionId||!Number.isSafeInteger(observation.inheritedEventCount))throw bindingError('SELECTION_FRAME_USE_UNVERIFIED');
          return await originalGenerationPlan(observation.events.filter(e=>e.seq>=observation.inheritedEventCount));
        }finally{observation[Symbol.dispose]();}
      },async verifyPlan(plan){
          check();
          if(record.selectionPlan&&!sameIdentity(record.selectionPlan,plan))throw bindingError('SELECTION_PLAN_CONFLICT');
          const validation=structuredClone(record);
          // R71 C6/C7: the delivery store now uses the same selection-plan contract as the Engine, so the complete plan
          // (platformCopy, contextProposalCount and evidence.context included) is validated without the old field strip.
          {const framePlan=plan;
            try{validateSelectionPlan(validation,framePlan);}
            catch(error){
              if(!['SELECTION_PLAN_INVALID','DIALOGUE_PLAN_INVALID','DIALOGUE_REVIEW_REQUIRED'].includes(error?.code))throw error;
              // R71 C6 (PRD R6, port of claude-b90-hf9): name the exact failing check (the order of validateSelectionPlan); never suggest dropping operationId.
              const attempt=validation.attempts?.at(-1),duration=validation.selection?.selected?.ingest?.clock?.durationSeconds,visual=framePlan?.basis==='VISUAL_FRAMES';
              // R71 C6: a reasoned rejection from chat E's shared module (planRejection, planField, planReason; contract r71-e4.1 §4)
              // is shown as is; the hand-written order of checks below is only the fallback for stores that omit the readiness reason.
              const why=error?.planRejection===true&&typeof error.planReason==='string'&&error.planReason?error.planReason:(()=>{
                const keys=['attemptId','ranges','reason',...(visual?['basis','evidenceFrames']:['transcriptSha256']),...(Object.hasOwn(framePlan,'dialogue')?['dialogue']:[]),...(Object.hasOwn(framePlan,'cover')?['cover']:[]),...(Object.hasOwn(framePlan,'platformCopy')?['platformCopy']:[])];
                const extra=Object.keys(framePlan).filter(key=>!keys.includes(key)),missing=keys.filter(key=>!Object.hasOwn(framePlan,key));
                if(extra.length||missing.length)return 'selectionPlan 字段不符'+(extra.length?'，多出 '+extra.join('、'):'')+(missing.length?'，缺少 '+missing.join('、'):'');
                if(framePlan.attemptId!==validation.currentAttemptId||attempt?.attemptId!==validation.currentAttemptId)return 'attemptId 须为当前尝试「'+String(validation.currentAttemptId??'')+'」';
                if(typeof framePlan.reason!=='string'||!framePlan.reason.trim()||framePlan.reason.length>4096||/[\u0000-\u001f\u007f]/u.test(framePlan.reason))return 'reason 须为 1 至 4096 字且不含控制字符';
                if(typeof validation.selection?.request?.selectionGoal!=='string'||!validation.selection.request.selectionGoal.trim())return '原准备记录缺少选段目标（selectionGoal），需技术核对';
                if(!Array.isArray(framePlan.ranges)||!framePlan.ranges.length||framePlan.ranges.length>1000)return 'ranges 须为 1 至 1000 段';
                if(!visual){
                  if(attempt?.result?.status!=='TRANSCRIBED_NOT_QC'||attempt.result.processSettled!==true||attempt.result.emptyResult!==false)
                    return '当前转写未就绪（status '+String(attempt?.result?.status??'无')+'，processSettled '+String(attempt?.result?.processSettled)+'）';
                  let current=null;try{current=workStoreDigest(attempt.result.content);}catch{}
                  if(current!==framePlan.transcriptSha256)return 'transcriptSha256 须为当前转写「'+String(current??'未知')+'」';
                }
                let end=0;
                for(const [index,range] of framePlan.ranges.entries()){
                  if(!range||typeof range!=='object'||Object.keys(range).sort().join(',')!=='endSeconds,startSeconds')return 'ranges['+index+'] 只含 startSeconds 和 endSeconds';
                  if(!Number.isFinite(range.startSeconds)||!Number.isFinite(range.endSeconds)||range.startSeconds<end||range.endSeconds<=range.startSeconds)return 'ranges['+index+'] 须递增、不重叠且结束晚于开始';
                  if(Number.isFinite(duration)&&range.endSeconds>duration+1e-8)return 'ranges['+index+'] 的结束 '+range.endSeconds+' 秒超出素材时长 '+duration.toFixed(3)+' 秒';
                  end=range.endSeconds;
                }
                return error.code==='DIALOGUE_PLAN_INVALID'?'dialogue 的 task、operationId、sourceSha256、wavSha256 须与原准备一致，sentences 按 coverage 无间断覆盖，corrections 的 wordIndex 在已覆盖的词内':'其余校验未通过（'+error.code+'）';
              })();
              throw Object.assign(new Error((error.code+'：'+why).slice(0,150)+'。selectionPlan 仍需带原 operationId（Host 用于续接，不计入以上字段）；其余保持不变后重新提交。'),
                {code:error.code,field:typeof error?.planField==='string'&&error.planField?error.planField:'selectionPlan',expected:'selectionPlan',hint:'保留原任务和已读转写，按上述规则修正 selectionPlan 后重新提交；未开始制作。',
                  execution:{state:'NOT_STARTED'},retryable:true});
            }}
          check();
      }};
    }};
  }

  async function presentSelectionFrames(args,exec,sid,rec,p,epoch) {
    const cached=p.data.selectionContext,request=args.selectionFrames;
    if(!request||Object.keys(request).some(k=>!['operationId','attemptId','timestamps'].includes(k))
      ||request.operationId!==cached.operationId||request.attemptId!==cached.attemptId
      ||!Array.isArray(request.timestamps)||request.timestamps.length<1||request.timestamps.length>6
      ||request.timestamps.some((v,i)=>!Number.isFinite(v)||v<0||v>=cached.durationSeconds||i>0&&v<=request.timestamps[i-1]))
      return fail('SELECTION_FRAME_REQUEST_INVALID','选帧时间须属于当前准备且递增、有效；已采纳的计划须原样继续，不重新取帧。','selectionFrames');
    const access=selectionFrameAccess(exec,sid,rec,p),{service,check}=access;
    check();
    const prepared=await step(exec,sid,rec,p,'selection-frames','video_settings',{request:{action:'prepareSelectionFrames',
      ownerEpoch:epoch,task:cached.task,operationId:cached.operationId,expectedAttemptId:cached.attemptId,timestamps:request.timestamps}});
    check();if(!prepared.ok){
      // This binding rejects these parameters before extracting or saving any frame.
      // Keep the original render status and recovery proof, including unknown outcomes.
      if(prepared.code==='SELECTION_FRAME_REQUEST_INVALID')return fail(prepared.code,'帧请求未执行；原选片与渲染状态保留。若已有采纳计划，原样复用，不再取帧或改写 reason。','selectionFrames');
      return attention(sid,rec,p,prepared);
    }
    const context=prepared.value?.selectionFrames;
    const ledger=await access.load(),record=ledger.record;let evidence=ledger.evidence;
    if(!context||context.operationId!==cached.operationId||context.attemptId!==cached.attemptId
      ||!sameIdentity(context.task,cached.task)||!sameIdentity(context.ingest,record.selection.selected.ingest)
      ||!evidence||evidence.clockId!==context.ingest.clock.id)throw bindingError('SELECTION_FRAME_BINDING_MISMATCH');
    evidence=ledger.evidence;
    const persist=async next=>{await ledger.persist(next);evidence=ledger.evidence;};
    const images=[],frames=[];
    for(const time of request.timestamps){
      const frame=evidence.frames.find(item=>item.requestedSeconds===time);
      if(!frame||!context.frames.some(item=>item.frameId===frame.frameId&&sameIdentity(item.png,frame.png)))
        throw bindingError('SELECTION_FRAME_BINDING_MISMATCH');
      const pin=async()=>{
        check();service.assertContentReadPath(frame.png.path,{write:false});
        const result=await step(exec,sid,rec,p,'selection-frame-pin','baishang_local_exec',{source_hash:{path:frame.png.path}});
        check();if(!result.ok||String(result.value?.stdout??'').trim().split(/\s+/u)[0]!==frame.png.sha256)
          throw bindingError('SELECTION_FRAME_CHANGED');
      };
      await pin();
      const entries=[frame,...(frame.additionalPresentations??[])];
      let entry=entries.find(item=>(item.parentCallId??item.readImage?.parentCallId)===exec.callId);
      const claims=p.steps.filter(item=>item.stage==='selection-image'&&item.frameId===frame.frameId
        &&item.operationId===cached.operationId&&item.attemptId===cached.attemptId);
      let claim=claims.find(item=>item.parentCallId===exec.callId);
      if(!entry&&!claim){
        if(!frame.readImage&&claims.length)throw bindingError('SELECTION_FRAME_PRESENTATION_UNKNOWN');
        if(frame.readImage){
          const next=structuredClone(evidence),target=next.frames.find(item=>item.frameId===frame.frameId);
          (target.additionalPresentations??=[]).push({parentCallId:exec.callId});await persist(next);
        }
        rec.hostSeq=(rec.hostSeq??0)+1;
        claim={stage:'selection-image',name:'read_image',callId:exec.callId+':host:'+rec.hostSeq,parentCallId:exec.callId,
          operationId:cached.operationId,attemptId:cached.attemptId,frameId:frame.frameId,state:'STARTED',at:now()};
        p.steps.push(claim);save(sid,rec);
        check();
        let result;
        try {result=await settingsScope.run(snapshotOf(rec,p),()=>executeNestedTool(ctx,{name:'read_image',arguments:{file_path:frame.png.path},
          callId:claim.callId,rootCallId:exec.rootCallId??exec.callId,parent:exec.token,toolSet:exec.toolSet,agent:exec.agent,signal:exec.signal}));}
        catch(error){check();claim.state='FAILED';claim.code=error?.code??'SELECTION_FRAME_PRESENTATION_UNKNOWN';save(sid,rec);throw error;}
        check();
        const blocks=imageBlocks(result?.content);
        if(result?.isError||result?.content?.some(block=>block.type==='tool-result'&&block.isError)||blocks.length!==1||blocks[0].offloaded){
          claim.state='FAILED';claim.code='SELECTION_FRAME_IMAGE_UNAVAILABLE';save(sid,rec);throw bindingError(claim.code);
        }
        claim.image=structuredClone(blocks[0]);claim.state='DONE';claim.end=now();save(sid,rec);
      }
      // Reuse only the saved actual settled block; a value or presentationMeta
      // cannot repair a missing receipt or authorize a repeated native call.
      if(!entry?.readImage){
        if(claim?.state!=='DONE'||!claim.image)throw bindingError('SELECTION_FRAME_PRESENTATION_UNKNOWN');
        await pin();
        const next=structuredClone(evidence),target=next.frames.find(item=>item.frameId===frame.frameId);
        const receipt={callId:claim.callId,parentCallId:exec.callId,attachment:structuredClone(claim.image.attachment)};
        if(!target.readImage)target.readImage=receipt;
        else{
          const additional=target.additionalPresentations?.find(item=>item.parentCallId===exec.callId);
          if(!additional)throw bindingError('SELECTION_FRAME_BINDING_MISMATCH');
          additional.readImage=receipt;
        }
        await persist(next);entry=[evidence.frames.find(item=>item.frameId===frame.frameId),
          ...(evidence.frames.find(item=>item.frameId===frame.frameId).additionalPresentations??[])]
          .find(item=>(item.parentCallId??item.readImage?.parentCallId)===exec.callId);
      }
      if(!entry?.readImage)throw bindingError('SELECTION_FRAME_PRESENTATION_UNKNOWN');
      images.push({type:'image',attachment:structuredClone(entry.readImage.attachment)});
      frames.push({operationId:cached.operationId,attemptId:cached.attemptId,frameId:frame.frameId,
        observedSeconds:frame.observedSeconds,observedFrameIndex:frame.observedFrameIndex});
    }
    check();
    const value=reply(p,'以下是原素材实际帧；根据画面与已有转写拟定标题和封面副标题（封面主标题不超过6个字（标点不计，如“今年能赚到钱的不到一成”写成“仅一成能赚钱”），完整意思放进封面副标题或平台文案；用户明确给定的原文照用），保留明确指定的文案及封面样式。尚未渲染。',
      {action:'selectionFrames',selectionFrames:{task:cached.task,operationId:cached.operationId,attemptId:cached.attemptId,
        coordinateSystem:'WORKING_SOURCE_SECONDS',speechEvidence:context.speechEvidence,frames}});
    value.selectionNativeImages=images;
    return value;
  }

  async function resumeSelection(args,exec,sid,rec,p,epoch,expectedPage) {
    const pending=p.data.preMediaRecovery;
    if(pending){
      if(pending.state!=='WAITING_SELECTION'&&p.steps.findLast(s=>s.stage==='render')?.structuredReceipt)return completePreMedia(exec,sid,rec,p);
      const selection=p.data.selectionContext;
      if(!selection||pending.selectionBinding!==fullDigest({task:selection.task,operationId:selection.operationId,
        attemptId:selection.attemptId,request:selection.request}))return attentionUnknown(sid,rec,p,'render');
    }
    // A previous recovery may already have moved the pipeline to RUNNING.
    // Its ABSENT observation admits a fresh native check, never a new choice.
    if(p.kind==='produce'&&p.status==='RUNNING'&&args.selectionPage){
      const last=p.steps.findLast(step=>step.stage==='render'&&step.operationId),saved=last?.renderInput;
      if(saved?.request?.selectionPlan&&(last.state==='PREPARED'||last.recoveryObservation)){
        const proof=last.recoveryObservation,{ownerEpoch:_epoch,recoveryOnly:_recovery,...request}=saved.request;
        if(p.data.stop||p.data.stepsPruned||last.state!=='PREPARED'||last.execution?.state!=='NOT_STARTED'
          ||last.toolOutcome!=='RETURNED'||!last.end||proof?.reservation!=='ABSENT'
          ||proof.operationId!==last.operationId||proof.operationId!==args.selectionPage.operationId
          ||proof.attemptId!==p.data.selectionContext?.attemptId
          ||args.selectionPage.attemptId!==undefined&&args.selectionPage.attemptId!==proof.attemptId
          ||proof.renderRequestDigest!==settingsHash({request,workActionRequest:null}))
          return fail('ORIGINAL_RENDER_BINDING_INVALID','原已冻结选段的恢复证据不完整；保留原任务，未重新选段或渲染。','selectionPage');
        const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch);
        return recovered??fail('OUTCOME_UNKNOWN','尚不能确认原渲染仍未开始；保留原选段和任务，未重复制作。','selectionPage');
      }
    }
    if(p.kind==='produce'&&p.status==='NEEDS_ATTENTION'){const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch);if(recovered)return recovered;}
    if (p.kind === 'produce' && args.selectionPlan && unfinished(p,'render').length)
      return p.data.lastError ? attention(sid,rec,p,p.data.lastError) : attentionUnknown(sid,rec,p,'render');
    if (p.status === 'NEEDS_ATTENTION' && LOCAL_PROCESSING_FAILURES.has(p.data.lastError?.code) && p.data.lastError.retryable === false) {
      if (unfinished(p, 'render').length && !done(p, 'render')) {
        const adopted = await adoptIfAdvanced(exec, sid, rec, p, epoch, p.data.baseline);
        if (adopted) return adopted;
      }
      return attention(sid, rec, p, p.data.lastError);
    }
    if (args.selectionFrames && ['SELECTION_FRAME_OUTCOME_UNKNOWN','SELECTION_FRAME_COMMIT_UNKNOWN'].includes(p.data.lastError?.code))
      return presentSelectionFrames(args,exec,sid,rec,p,epoch);
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false && p.data.lastError.execution?.state !== 'NOT_STARTED'
      && p.steps.some(step=>step.stage==='render'&&['STARTED','PREPARED'].includes(step.state)))
      return attention(sid, rec, p, p.data.lastError);
    const cached=p.data.selectionContext,visual=cached?.basis==='VISUAL_FRAMES';
    if(expectedPage&&!samePage(cached,expectedPage))return changedPage();
    if(args.selectionFrames)return presentSelectionFrames(args,exec,sid,rec,p,epoch);
    if(visual&&args.selectionPage)return fail('SELECTION_CONTEXT_HAS_NO_TRANSCRIPT','原准备仅有画面证据；不能把它当作转写分页。','selectionPage');
    if(args.selectionPlan){
      const {operationId,...plan}=args.selectionPlan;
      // Reopening an older frozen plan compares its exact text. Repeated new proposals fit identically.
      if (plan.cover?.subtitle !== undefined && !cached.request?.content?.subtitle && p.data.selectionPlan?.cover?.subtitle !== plan.cover.subtitle)
        plan.cover = {...plan.cover,subtitle:fitGeneratedCoverSubtitle(plan.cover.subtitle)};
      if((p.data.args?.platforms??[]).some(platform=>!(plan.platformCopy??cached.request?.content?.platformCopy)?.[platform]))
        return fail('PLATFORM_COPY_REQUIRED','请主模型根据已读素材与最终选段，在 selectionPlan.platformCopy 填齐原请求各平台的独立标题与正文；保留原任务继续，不需要用户重复确认。','selectionPlan.platformCopy');
      if(plan.parts!==undefined||plan.attemptId!==cached.attemptId||!Array.isArray(plan.ranges)
        ||(visual?plan.basis!=='VISUAL_FRAMES'||Object.hasOwn(plan,'transcriptSha256')||Object.hasOwn(plan,'dialogue')
          ||!Array.isArray(plan.evidenceFrames)||!plan.evidenceFrames.length
          :Object.hasOwn(plan,'basis')||Object.hasOwn(plan,'evidenceFrames')||typeof plan.transcriptSha256!=='string'))
        return fail('SELECTION_PLAN_INVALID','计划须沿用原准备给出的证据类型、attemptId 和范围；不能混用画面与转写。','selectionPlan');
      if(p.data.selectionPlan&&!sameIdentity(p.data.selectionPlan,plan))return fail('SELECTION_PLAN_CONFLICT','原计划已执行；修改要求应发起明确的新版本。','selectionPlan');
      if(p.status==='DONE')return reply(p,'这个版本已经产出，不重复出片。',{...await existingProduction(exec,p),manifestPath:p.data.manifestPath});
      const paging=p.data.selectionPaging;
      if(snapshotOf(rec,p)&&paging?.operationId===cached.operationId&&paging.complete!==true)
        return {...fail('SELECTION_PAGES_UNREAD',`原转写还有未读分页：先传 selectionPage {operationId:"${cached.operationId}",offset:${paging.nextOffset}} 读完全部分页，再传 selectionPlan。`,'selectionPage'),nextOffset:paging.nextOffset};
      const drift=p.kind==='produce'?await assertEditBaseline(exec,sid,rec,p):null;
      if(drift)return attention(sid,rec,p,drift,{retryable:false,note:'原任务和转写保留；按当前设置制作请发起明确的新版本（newVersion=true）。'});
      const presented=p.steps.some(step=>step.stage==='selection-image'&&step.operationId===cached.operationId
        &&step.attemptId===cached.attemptId);
      let assertFrameSelection;
      if(visual||plan.cover!==undefined||presented){
        const access=selectionFrameAccess(exec,sid,rec,p),ledger=await access.load();
        // Omitting cover must not bypass a visual decision already consumed by a model call.
        // Merely viewing frames does not force an otherwise transcript-only plan to use them.
        if(visual||plan.cover!==undefined||ledger.record.selectionPlan){
          access.check();
          await ledger.verifyPlan(plan);access.check();assertFrameSelection=()=>ledger.assertOriginalGenerationCurrent();
        }
      }
      if(p.kind==='seedance'){
        const works=ctx.get?.('videoWorks'),bindings=ctx.get?.('videoSettingsBindings'),owner=bindings?.captureGenerationOwner();
        const check=()=>{exec.signal?.throwIfAborted();originalCalls.get(sid)?.check(rec,p);owner?.assertCurrent();
          if(!owner||ctx.get('videoWorks')!==works||ctx.get('videoSettingsBindings')!==bindings)throw bindingError('MEMBER_CHANGED');};
        check();if(typeof works?.resumeGenerationPostprocess!=='function')throw bindingError('GENERATION_POSTPROCESS_UNAVAILABLE');
        const snapshot=snapshotOf(rec,p),task=Object.freeze({...cached.task});
        const untrusted=()=>Object.assign(new Error('原生成任务关联缺失或已变化，未继续后处理。保留原作品、准备记录和已验证选段，不重建任务或重复生成。'),{code:'TASK_EXECUTION_UNTRUSTED'});
        const binding=()=>fullDigest([p.data.taskId,p.data.workId,p.data.durableJobId,p.data.postprocess?.durableJobId,
          p.data.postprocess?.sourceVersion,p.data.postprocess?.operationId,p.data.postprocess?.sourceBinding,p.data.selectionContext,p.data.stop??null]);
        const capturedBinding=binding();let allocatedGeneration=false;
        // Older generation snapshots captured the session's provisional task.
        // Resolve only that exact slot through the original durable work and
        // preparation; never rewrite the frozen creation snapshot.
        if(snapshot?.capturedBy==='seedance_generate'&&snapshot.task.taskId!==task.taskId
          &&(snapshot.task.taskId===snapshot.task.sessionId||snapshot.task.taskId===rec.identity?.taskId)){
          const prepare=bindings.prepareGenerationPostprocess,readPreparation=bindings.asrPreparation,pp=p.data.postprocess;
          if(typeof prepare!=='function'||typeof readPreparation!=='function'||!pp?.durableJobId
            ||pp.durableJobId!==p.data.durableJobId||pp.operationId!==cached.operationId)throw untrusted();
          const prepared=await prepare.call(bindings,pp.durableJobId,{sessionId:task.sessionId,signal:exec.signal});check();
          const original=await readPreparation.call(bindings,{action:'read',task,operationId:cached.operationId},owner,{sessionId:task.sessionId},exec.signal);check();
          const source=original?.selection?.selected?.ingest?.originalSource??original?.selection?.selected?.source;
          if(bindings.prepareGenerationPostprocess!==prepare||bindings.asrPreparation!==readPreparation||binding()!==capturedBinding
            ||prepared?.workId!==p.data.workId||prepared.sourceVersion!==pp.sourceVersion
            ||!sameIdentity(pp.sourceBinding,{workId:prepared.workId,sourceVersion:prepared.sourceVersion,task:prepared.request?.task,source:prepared.request?.source})
            ||!sameIdentity(prepared.request?.task,task)||prepared.request?.operationId!==cached.operationId
            ||typeof prepared.request?.source?.path!=='string'||!/^[a-f0-9]{64}$/u.test(prepared.request?.source?.sha256??'')
            ||!original||original.ownerKey!==snapshot.ownerKey||!sameIdentity(original.task,task)
            ||original.operationId!==cached.operationId||original.currentAttemptId!==cached.attemptId
            ||original.attempts?.at(-1)?.attemptId!==cached.attemptId||original.cancelled!==false||original.render!==null
            ||!sameIdentity(original.selection?.request?.task,task)||original.selection?.request?.operationId!==cached.operationId
            ||source?.path!==prepared.request.source.path||source?.sha256!==prepared.request.source.sha256)throw untrusted();
          allocatedGeneration=true;
        }
        const checkScope=()=>{check();if(!snapshot||snapshotOf(rec,p)!==snapshot
          ||records.get(sid).pipelines?.[p.id]!==p||binding()!==capturedBinding||p.data.stop||['STOPPED','SUPERSEDED'].includes(p.status)
          ||snapshot.task.sessionId!==task.sessionId||snapshot.task.taskId!==null&&snapshot.task.taskId!==task.taskId&&!allocatedGeneration
          ||snapshot.task.pipelineId!==p.id||p.data.taskId!==task.taskId||!isDeepStrictEqual(cached.task,task))
          throw untrusted();};
        checkScope();
        await assertFrameSelection?.();checkScope();
        const receipt=await settingsScope.run(snapshot,()=>works.resumeGenerationPostprocess(p.data.workId,p.data.postprocess.sourceVersion,
          {sessionId:cached.task.sessionId},exec.signal,plan),{task,check:checkScope,assertCurrent:async()=>checkScope()});checkScope();
        if(receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.work_id!==p.data.workId
          ||receipt.task_id!==cached.task.taskId||receipt.session_id!==undefined&&receipt.session_id!==cached.task.sessionId
          ||receipt.operation_id!==cached.operationId||!Number.isSafeInteger(receipt.version)||receipt.version<=p.data.postprocess.sourceVersion)
          throw bindingError('POSTPROCESS_RESULT_UNVERIFIED');
        p.data.selectionPlan=structuredClone(plan);
        const original=originalCalls.get(sid);if(original)original.adoptOutput(rec,p,receipt);
        else{retainPostprocessSource(p);adoptRender(p,receipt);}
        Object.assign(p.data.postprocess,{state:'POSTPROCESSED',version:receipt.version,error:null,canRetry:false});
        finish(sid,rec,p,'DONE');return postprocessReply(p,{});
      }
      const recovery=p.data.preMediaRecovery;
      const request={...cached.request,ownerEpoch:epoch,selectionPlan:plan};
      if(recovery){
        if(recovery.state!=='WAITING_SELECTION'||recovery.selectionIntent)return completePreMedia(exec,sid,rec,p);
        if(recovery.selectionBinding!==fullDigest({task:cached.task,operationId:cached.operationId,attemptId:cached.attemptId,request:cached.request}))
          return attentionUnknown(sid,rec,p,'render');
        recovery.selectionIntent={request:structuredClone(request),requestSha256:fullDigest(request),plan:structuredClone(plan)};
        recovery.state='REQUESTED';save(sid,rec);
      }
      const r=await step(exec,sid,rec,p,'render','video_settings_render',{request});
      if(recovery){recovery.state='UNKNOWN';save(sid,rec);return completePreMedia(exec,sid,rec,p);}
      if(!r.ok)return attention(sid,rec,p,r);
      if(r.value?.schema_version!=='baishang-video-settings-render.v1')
        return attention(sid,rec,p,{code:'SELECTION_RENDER_UNVERIFIED',message:'缺少正式制作回执。'});
      p.data.selectionPlan=structuredClone(plan);adoptRender(p,r.value);p.data.freshManifest=p.data.manifestPath;
      finish(sid,rec,p,p.data.args.platforms?.length?'RUNNING':'DONE');
      if(p.data.args.platforms?.length){
        const res=await publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath,...(p.data.args.publicationModes?{publicationModes:p.data.args.publicationModes}:{})},exec,{via:'produce_video',production:p,fresh:true});
        finish(sid,rec,p,'DONE');return {...res,produced:producedOf(p)};
      }
      return reply(p,'已按选段计划出片；内容质量待验收。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath,semanticQC:'UNVERIFIED'});
    }
    const page=args.selectionPage,delivered=deliveredTranscripts.get(p);
    if(page&&page.reread!==true&&Number.isSafeInteger(page.offset)&&page.offset>=0&&page.offset<delivered?.totalWords
      &&p.status==='RUNNING'&&!pending&&!p.data.stop&&delivered.source===humanRequestSource(exec)
      &&delivered.operationId===page.operationId&&delivered.operationId===cached.operationId&&delivered.attemptId===cached.attemptId
      &&(page.attemptId===undefined||page.attemptId===delivered.attemptId)&&delivered.transcriptSha256===cached.transcriptSha256){
      return reply(p,`本轮已返回完整 ${delivered.totalWords} 词。沿原词索引继续选段；原词表已丢失时可在 selectionPage 加 reread:true 并指定 offset。`,
        {action:'selectionAlreadyDelivered',operationId:delivered.operationId,attemptId:delivered.attemptId,
          transcriptSha256:delivered.transcriptSha256,totalWords:delivered.totalWords,nextOffset:null,nextAction:'select_ranges'});
    }
    return readPreparedSelection(exec,sid,rec,p,epoch,cached,args.selectionPage?.offset??0);
  }
  async function readPreparedSelection(exec,sid,rec,p,epoch,cached,offset) {
    const pin=structuredClone(pickSelection(cached));
    const r=await step(exec,sid,rec,p,'selection-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task:cached.task,operationId:cached.operationId,selectionOffset:offset}});
    if(!r.ok)return attention(sid,rec,p,r);
    if(!r.value?.selection){
      // A recorded preparation failure is not "temporarily unavailable": name the real stage, code and recovery so the
      // member is not left guessing, and let the preparation's own canRetry decide whether the task stays open. Without
      // a recorded failure the read itself may be transient, so that case keeps the old wording and is retryable.
      const preparation=r.value?.preparation,failed=preparation?.status==='FAILED';
      return attention(sid,rec,p,{code:'SELECTION_PREPARATION_UNAVAILABLE',
        message:failed
          ? `原选段转写准备已失败（${preparation.stage??'未知阶段'}／${preparation.errorCode??'未知原因'}），保留原任务；${preparation.canRetry===true?`可按原任务重新准备（${preparation.recovery?.action??'query'}）。`:'当前不可重试。'}`
          :'原选段转写暂不可用，保留原任务。'},{retryable:failed?preparation.canRetry===true:true});
    }
    const sel=r.value.selection;
    if(!samePage(sel,pin)||!samePage(p.data.selectionContext,pin)||records.get(sid).pipelines?.[p.id]!==p
      ||sel.offset!==undefined&&sel.offset!==offset||!validPage(sel))return changedPage();
    noteSinglePage(p,sel,offset);
    finish(sid,rec,p,'RUNNING');return selectionReply(p,sel);
  }
  // A later human may explicitly name the original clipping operation and
  // attempt. Verify that exact preparation before binding the new turn; retain
  // the original request and execution snapshot, and never reopen a stopped run.
  async function bindSelectionContinuation(exec,sid,rec,p,resume) {
    const cached=p.data.selectionContext,human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
    const lastRender=p.steps.findLast(s=>s.stage==='render');
    const rejectedSelection=p.status==='NEEDS_INPUT'&&p.data.lastError?.execution?.state==='NOT_STARTED';
    if(!cached||resume.attemptId!==undefined&&resume.attemptId!==cached.attemptId||resume.operationId!==cached.operationId
      ||cached.task?.sessionId!==human.sessionId||!['RUNNING','NEEDS_ATTENTION','NEEDS_INPUT'].includes(p.status)||p.data.stop)return false;
    const owner=currentOwner();owner?.assertCurrent();if(!owner)return false;
    const frameSteps=p.steps.filter(s=>s.stage==='selection-frames'&&s.operationId===cached.operationId),frameFailure=frameSteps.at(-1);
    const returned=s=>s?.state==='FAILED'&&s.toolOutcome==='RETURNED'&&!!s.end;
    const diskFailures=frameSteps.filter(s=>returned(s)&&s.code==='EDIT_DISK_SPACE_CHECK_FAILED');
    const preflightClaim=frameFailure?.code==='SELECTION_FRAME_OUTCOME_UNKNOWN'&&diskFailures.length===1
      &&frameSteps.slice(frameSteps.indexOf(diskFailures[0])+1).every(s=>returned(s)&&s.code==='SELECTION_FRAME_OUTCOME_UNKNOWN');
    // Re-enter the original frame reader; App must independently reconcile any
    // old claim before a process can start. Other unknown outcomes stay closed.
    const resumeFrames=p.status==='NEEDS_ATTENTION'&&p.data.lastError?.code===frameFailure?.code
      &&returned(frameFailure)&&(frameFailure.code==='EDIT_DISK_SPACE_CHECK_FAILED'||preflightClaim);
    const snapshot=snapshotOf(rec,p),pin=fullDigest({args:p.data.args,context:cached,snapshot}),source=humanRequestSource(exec);
    const stopped=()=>Object.values(rec.pipelines??{}).some(other=>other.data?.stop?.requestedAt
      &&snapshotOf(rec,other)?.execution?.key===snapshot?.execution?.key);
    if(stopped())return false;
    const check=()=>{owner.assertCurrent();exec.signal?.throwIfAborted();
      return records.get(sid).pipelines?.[p.id]===p&&!p.data.stop&&!stopped()&&humanRequestSource(exec)===source
        &&pin===fullDigest({args:p.data.args,context:p.data.selectionContext,snapshot:snapshotOf(rec,p)});};
    if(!check())return false;
    const read=await step(exec,sid,rec,p,'selection-read','video_settings',{request:{action:'readPreparation',ownerEpoch:owner.ownerEpoch,
      task:cached.task,operationId:cached.operationId}});
    const selection=read.value?.selection,prep=read.value?.preparation;
    if(!read.ok)throw Object.assign(bindingError(read.code??'SELECTION_PREPARATION_UNAVAILABLE'),read);
    if(!check()||prep?.cancelled)return false;
    // Once a render is reserved the Engine returns its location instead of an editable selection.
    const reserved=p.kind==='produce'&&prep?.render&&prep.operationId===cached.operationId&&prep.attemptId===cached.attemptId
      &&sameIdentity(prep.task,cached.task)&&lastRender?.renderInput?.request?.operationId===cached.operationId;
    if(!selection&&!reserved)return false;
    const same=reserved||['task','operationId','attemptId','sourceSha256','transcriptSha256','wavSha256','request']
      .every(key=>sameIdentity(selection[key],cached[key]))
      &&(cached.clockId===undefined||cached.clockId===null||sameIdentity(selection.clockId,cached.clockId));
    // The Engine follows its durable migration link when queried with the old
    // operation. Adopt only a completed, unconsumed transcript for the same
    // source, clock and request; this path never retries inference or rendering.
    let migrated=!reserved&&resume.offset===0&&cached.basis==='VISUAL_FRAMES'&&selection.basis!== 'VISUAL_FRAMES'
      &&p.status==='NEEDS_ATTENTION'&&p.data.lastError?.code==='INVALID_REQUEST'&&!p.data.selectionPlan
      &&lastRender?.code==='INVALID_REQUEST'&&lastRender.toolOutcome==='RETURNED'&&!!lastRender.end
      &&lastRender.operationId===cached.operationId
      &&prep?.requestedOperationId===cached.operationId&&prep.operationId===selection.operationId&&prep.operationId!==cached.operationId
      &&prep.attemptId===selection.attemptId&&prep.status==='TRANSCRIBED_NOT_QC'&&prep.processSettled===true
      &&prep.cancelled===false&&prep.hostAdopted===false&&prep.render===null
      &&sameIdentity(prep.task,cached.task)&&/^[a-f0-9]{64}$/.test(selection.transcriptSha256??'')
      &&/^[a-f0-9]{64}$/.test(selection.wavSha256??'')
      &&['task','sourceSha256','goal','durationSeconds','speed','targetDuration']
        .every(key=>sameIdentity(selection[key],cached[key]))
      &&sameIdentity(selection.request,{...cached.request,operationId:selection.operationId,asrLanguage:cached.request.asrLanguage??'auto'});
    if(migrated){
      const service=ctx.get('videoSettingsBindings'),registration=ctx.reflect?._getImpl('videoSettingsBindings')??service;
      if(typeof service?.asrPreparation!=='function')return false;
      const record=await service.asrPreparation({action:'read',task:cached.task,operationId:cached.operationId},owner,
        {sessionId:exec.agent.session.id},exec.signal);
      if(!check()||(ctx.reflect?._getImpl('videoSettingsBindings')??ctx.get('videoSettingsBindings'))!==registration)return false;
      migrated=record?.operationId===selection.operationId&&record.currentAttemptId===selection.attemptId
        &&record.migrationFrom?.operationId===cached.operationId&&record.migrationFrom?.attemptId===cached.attemptId
        &&record.cancelled===false&&record.render===null&&sameIdentity(record.task,cached.task)
        &&record.selection?.selected?.ingest?.clock?.id===cached.clockId
        &&isDeepStrictEqual(record.selection.request,selection.request);
    }
    if(!same&&!migrated)return false;
    if(migrated)p.data.selectionContext=structuredClone(selection);
    const bound=p.data.selectionContext;
    p.data.selectionContinuation={humanSource:source,humanReference:{sessionId:human.sessionId,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256},
      operationId:bound.operationId,attemptId:bound.attemptId,contextSha256:fullDigest(bound),argsSha256:fullDigest(p.data.args),stopBinding:fullDigest(p.data.stop??null)};
    if(migrated)p.data.selectionContinuation.previousPreparation={operationId:cached.operationId,attemptId:cached.attemptId,contextSha256:fullDigest(cached)};
    if(resumeFrames||migrated||rejectedSelection){p.data.selectionContinuation.previousFailure=structuredClone(p.data.lastError);p.status='RUNNING';}
    p.steps.push({stage:'selection-continuation',state:'DONE',at:now(),...p.data.selectionContinuation});save(sid,rec);
    records.sameTaskJournal?.record({site:'produce_video.continue',action:'CONTINUE',reason:migrated?'MIGRATED':'SAME_TASK',session:sid,pipeline:p.id,operationId:bound.operationId});
    return {pagePin:structuredClone(pickSelection(bound)),...(reserved?{value:read.value}:{})};
  }
  // ------------------------------------------------------------------ produce_video
  async function produceVideo(args, exec) {
    const sid = sidOf(exec); const rec = records.get(sid);
    const resume=args.selectionPlan??args.selectionPage??args.selectionFrames;
    if(resume){
      if(Object.keys(args).length!==1){
        const refused=fail('INVALID_REQUEST','续接只传selectionPlan、selectionPage或selectionFrames，不混入新制作参数。','selectionPlan');
        const dialogue=args.selectionPlan?.dialogue;
        if(Array.isArray(dialogue?.corrections)&&Number.isInteger(dialogue.contextProposalCount)){
          const changes=dialogue.corrections.filter(c=>c?.evidence?.kind==='CONTEXT_ONLY'&&c.text!==c.originalText).length;
          if(dialogue.contextProposalCount<changes)refused.error.hint+=` 本计划有 ${changes} 处 CONTEXT_ONLY 改动。省略 contextProposalCount 由引擎计算；如有另外未采用的提议，填真实总数。`;
        }
        return refused;
      }
      if(typeof resume.operationId!=='string')return fail('INVALID_REQUEST','缺少 operationId；填入同一次选段准备返回的 operationId，其余内容原样重新提交。',Object.keys(args)[0]+'.operationId');
      const multi=multiSelection(rec,resume.operationId);
      if(multi){
        const clip=args.selectionPage&&multi.data.multiSource.clips.find(c=>c.operationId===resume.operationId);
        const pagePin=clip?.selection&&structuredClone(pickSelection(clip.selection));
        if(args.selectionPage&&resume.attemptId!==undefined&&pagePin&&resume.attemptId!==pagePin.attemptId)return changedPage();
        if(args.selectionFrames)return fail('SELECTION_FRAME_MULTI_SOURCE_UNAVAILABLE','保留各素材原准备；多素材图片绑定尚未完成。','selectionFrames');
        if(multi.data.humanSource!==humanRequestSource(exec)&&!multiContinuation(exec,rec,multi,resume))return fail('PIPELINE_SOURCE_MISMATCH','这是另一条用户请求的制作记录。当前消息不能自动恢复、重做或领取原任务结果；保留原任务，可用task_status只读核对。','selectionPlan');
        const read=await step(exec,sid,rec,multi,'read','video_settings',{request:{action:'read',projection:'metadata'}});
        if(!read.ok)return attention(sid,rec,multi,read);
        if(pagePin&&!samePage(multi.data.multiSource?.clips.find(c=>c.operationId===resume.operationId)?.selection,pagePin))return changedPage();
        return continueMulti(args,exec,sid,rec,multi,read.value.ownerEpoch);
      }
      const p=latest(rec,'produce',p=>p.data.selectionContext?.operationId===resume.operationId)
        ??latest(rec,'seedance',p=>p.data.selectionContext?.operationId===resume.operationId);
      if(!p)return fail('SELECTION_PREPARATION_UNAVAILABLE','未找到本会话原选段准备。','selectionPlan');
      const pin=args.selectionPage&&structuredClone(pickSelection(p.data.selectionContext));
      if(pin&&resume.attemptId!==undefined&&resume.attemptId!==pin.attemptId)return changedPage();
      const sameHuman=selectionHumanSource(p)===humanRequestSource(exec);
      const binding=sameHuman||await bindSelectionContinuation(exec,sid,rec,p,resume);
      if(!binding)return fail('PIPELINE_SOURCE_MISMATCH','这是另一条用户请求的制作记录。当前消息不能自动恢复、重做或领取原任务结果；保留原任务，可用task_status只读核对。','selectionPlan');
      // A later turn may use an authenticated visual-to-transcript migration; the binder
      // verified and adopted the new preparation. Pin that result before the metadata read.
      const boundPin=pin&&(sameHuman?pin:binding.pagePin);
      const read=await step(exec,sid,rec,p,'read','video_settings',{request:{action:'read'}});
      if(!read.ok)return attention(sid,rec,p,read);
      if(boundPin&&!samePage(p.data.selectionContext,boundPin))return changedPage();
      if(binding?.value?.preparation?.render){
        const restored=await recoverOriginalProduce(exec,sid,rec,p,read.value.ownerEpoch,undefined,binding);
        if(restored)return restored;
      }
      return resumeSelection(args,exec,sid,rec,p,read.value.ownerEpoch,boundPin);
    }
    const selectedOriginal=originalCalls.get(sid)?.selected;
    if(!selectedOriginal&&(args.coverOnly===true||args.platformCopy!==undefined)&&(args.newVersion===true||args.redoOfVersion!==undefined)){
      const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false}),revision=args.platformCopy!==undefined?'copy':'cover';
      const mixed=revision==='copy'&&['editing','sourcePlan','selectionGoal','platforms','coverFrameSeconds'].some(key=>args[key]!==undefined);
      if(mixed||!newTaskIntent(human.rawText?.trim().replace(/^(?:请)?(?:继续|接着)\s*/u,''),{revision}))return fail('PIPELINE_SOURCE_MISMATCH','当前指令不能授权本次本地修订；保留原任务，可用task_status只读核对。',revision==='copy'?'platformCopy':'coverOnly');
    }
    const scopedCover=exec.coverCompletion;
    if(scopedCover)args={...args,workId:scopedCover.workId};
    const latestEdit=latest(rec,'produce'),currentHumanSource=humanRequestSource(exec);
    // A proposal that never produced a version does not replace the approved edit of this source.
    const prior=latestEdit?.data.humanSource===currentHumanSource&&latestEdit.data.parentPipeline&&!latestEdit.data.stop
      ?rec.pipelines[latestEdit.data.parentPipeline]:latest(rec,'produce',p=>p.data.source===latestEdit.data.source
        &&sameIdentity(p.data.task,latestEdit.data.task)&&(p.data.adoptedOutput||p.data.selectionContext&&p.steps.some(s=>s.stage==='render'&&s.renderInput?.request?.selectionPlan)));
    let repairSource=null;
    const stoppedRender=prior?.data.stop&&prior.steps.findLast(s=>s.stage==='render')?.renderInput?.request;
    if(!scopedCover&&!selectedOriginal&&stoppedRender?.selectionPlan&&prior.data.selectionContext){
      const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
      const source=stoppedRender.source?.path;
      const sameSource=args.source===source?source:args.sourceFolder===prior.data.args.sourceFolder&&args.sourceFolder
        ||(args.redoOfVersion!==undefined?source:false);
      const continues=continuationIntent(human.rawText,{...pipelineLineage(prior),boundStoppedSource:sameSource||false});
      if(continues&&!human.planContext&&!human.uiAction&&currentHumanSource!==prior.data.humanSource
        &&Date.parse(human.capturedAt)>Date.parse(latestEdit.data.stop?.requestedAt??prior.data.stop.requestedAt)){
        const platforms=platformsNamedByUser(human.rawText,PLATFORMS,{requireAction:true});
        const {publicationModes,...edit}=prior.data.args;
        repairSource=prior;args={...edit,newVersion:true,platforms,
          ...(args.redoOfVersion!==undefined?{redoOfVersion:args.redoOfVersion}:{}),
          ...(args.publicationModes?{publicationModes:args.publicationModes}:{})};
      }else if(continues||!newTaskIntent(human.rawText,{existingTask:true})){
        return fail('TASK_STOPPED','原任务已停止。');
      }else if(!args.source&&!args.sourceFolder&&args.redoOfVersion===undefined){
        return fail('SOURCE_REQUIRED','请指定这次新制作要使用的素材。','source');
      }
    }
    const coverProductionFields=['subtitleOnly','subtitleFixes','trim','editing','backgroundMusic','selectionGoal','sourcePlan','sourceTracks','subtitleCues','subtitleTracks','subtitleFile',
      'subtitles','subtitleRatio','subtitleFontPx','subtitleFontId','subtitleMaxLines','asrLanguage'];
    if (args.coverDraftRefs !== undefined && (args.coverOnly !== true || !Array.isArray(args.covers) || !args.covers.length
      || !Array.isArray(args.coverDraftRefs) || !args.coverDraftRefs.length || args.coverDraftRefs.length > 6
      || args.coverDraftRefs.some(ref=>!ref || Object.keys(ref).sort().join(',')!=='draftId,version' || typeof ref.draftId!=='string'
        || !ref.draftId.trim() || ref.draftId.length>512 || /[\u0000-\u001f\u007f]/u.test(ref.draftId) || !Number.isSafeInteger(ref.version) || ref.version<1)
      || new Set(args.coverDraftRefs.map(ref=>ref.draftId)).size!==args.coverDraftRefs.length
      || coverProductionFields.some(key=>args[key]!==undefined)))
      return fail('INVALID_REQUEST','封面草稿仅用于已有作品的coverOnly修订，须明确covers并保留准确draftId及version。','coverDraftRefs');
    if(args.coverOnly===true&&coverProductionFields.some(key=>args[key]!==undefined&&(key!=='subtitles'||args[key]!==false)))
      return fail('INVALID_REQUEST','仅重做封面不能同时重新剪辑、选段或修改视频字幕；请单独提交相应修订。','coverOnly');
    if(args.selectionGoal!==undefined&&(typeof args.selectionGoal!=='string'||!args.selectionGoal.trim()||args.selectionGoal.length>SELECTION_GOAL_INPUT_MAX||/[\u0000-\u001f\u007f]/u.test(args.selectionGoal)||args.coverOnly||args.subtitleOnly||args.subtitleCues||args.subtitleTracks||args.subtitleFile||args.subtitleFixes||args.editing?.selection))return fail('INVALID_REQUEST','选段目标需使用原素材识别；已有时码文本可直接用editing.selection。','selectionGoal');
    if (args.backgroundMusic !== undefined && (!args.backgroundMusic || typeof args.backgroundMusic.path !== 'string'
        || !isAbsolute(args.backgroundMusic.path) || resolve(args.backgroundMusic.path) !== args.backgroundMusic.path || args.backgroundMusic.path.includes('\0')
        || args.backgroundMusic.volume !== undefined && (!Number.isFinite(args.backgroundMusic.volume) || args.backgroundMusic.volume < 0 || args.backgroundMusic.volume > 2)
        || args.coverOnly || args.editing?.audio?.music !== undefined))
      return fail('INVALID_REQUEST', '配乐需要本机绝对路径和0～2音量，不能同时指定另一项配乐或只做封面。', 'backgroundMusic');
    if (args.subtitleMaxLines !== undefined && (!Number.isInteger(args.subtitleMaxLines) || args.subtitleMaxLines<1 || args.subtitleMaxLines>8)) return fail('INVALID_REQUEST','字幕行数须为1～8的整数。','subtitleMaxLines');
    if (args.subtitleFontId !== undefined && (typeof args.subtitleFontId !== 'string' || !args.subtitleFontId.trim() || args.subtitleFontId.length>256 || /[\u0000-\u001f\u007f]/.test(args.subtitleFontId))) return fail('INVALID_REQUEST','使用可用字体列表中的精确字体 ID。','subtitleFontId');
    if (args.subtitleOnly && (args.coverOnly || args.subtitles === false)) return fail('INVALID_REQUEST', '只加字幕不能同时关闭字幕或只做封面。', 'subtitleOnly');
    if (args.coverSubtitle !== undefined && (typeof args.coverSubtitle !== 'string' || !args.coverSubtitle.trim() || [...args.coverSubtitle].length > 4096 || /[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(args.coverSubtitle)))
      return fail('INVALID_REQUEST', '封面副标题需为非空文本，最多4096个Unicode字符，仅允许LF换行。', 'coverSubtitle');
    if (args.coverFrameSeconds !== undefined && (!Number.isFinite(args.coverFrameSeconds) || args.coverFrameSeconds < 0))
      return fail('INVALID_REQUEST', '封面取帧时间需为大于或等于0的有限秒数。', 'coverFrameSeconds');
    if ((args.coverSubtitle !== undefined || args.coverFrameSeconds !== undefined) && (args.covers?.length === 0
      || args.covers === undefined && (args.subtitleOnly || (args.trim || args.editing?.outputEncoding?.codec === 'source-copy') && !args.platforms?.length)))
      return fail('COVER_TARGET_REQUIRED', '本次未启用封面，不能忽略副标题或取帧要求；请明确需要的covers。', 'covers');
    if (args.roles !== undefined && (!Array.isArray(args.roles) || !args.roles.length || args.roles.length > MAX_ROLE_NAMES || args.roles.some(r => typeof r !== 'string' || !r.trim() || r.length > 128 || /[\u0000-\u001f\u007f]/u.test(r))))
      return fail('INVALID_REQUEST', 'roles 填已保存角色的真实名称或别名（1～64个）。', 'roles');
    if (args.sourceFolder !== undefined && (typeof args.sourceFolder !== 'string' || !args.sourceFolder.trim() || args.sourceFolder.length > 1024 || /[\u0000-\u001f\u007f]/u.test(args.sourceFolder)
        || args.source !== undefined || args.sourcePlan !== undefined))
      return fail('INVALID_REQUEST', 'sourceFolder 填明确的素材文件夹名称或路径，不能与 source 或 sourcePlan 同时使用。', 'sourceFolder');
    if (args.source !== undefined && (typeof args.source !== 'string' || !args.source.trim() || args.source.length>4096
      || /[\u0000-\u001f\u007f]/u.test(args.source) || args.source.split(/[\\/]/u).includes('..')))
      return fail('INVALID_REQUEST','source 须为明确、合法的素材文件路径。','source');
    if(args.sourcePlan!==undefined) {
      const plan=args.sourcePlan;
      if(!plan||!['concat','broll'].includes(plan.mode)||!Array.isArray(plan.clips)||!plan.clips.length||plan.clips.length>128||plan.clips.some(c=>!c||typeof c.path!=='string'||!c.path.trim()||c.path.length>MAX_PATH_CHARS||/[\u0000-\u001f\u007f]/u.test(c.path)||c.path.split(/[\\/]/u).includes('..')||!Number.isFinite(c.startSeconds)||!Number.isFinite(c.endSeconds)||c.startSeconds<0||c.endSeconds<=c.startSeconds||plan.mode==='broll'&&(!Number.isFinite(c.atSeconds)||c.atSeconds<0)||plan.mode==='concat'&&c.atSeconds!==undefined))return fail('INVALID_REQUEST','按素材顺序填写合法的sourcePlan片段及时间。','sourcePlan');
    }
    // The member's explicit request to do the work again makes a new version even when the model restates the finished
    // request unchanged. The finished version is kept; one message yields one new version.
    if(!selectedOriginal&&!scopedCover&&args.newVersion===undefined&&args.redoOfVersion===undefined&&args.workId===undefined
      &&(args.source!==undefined||args.sourceFolder!==undefined)
      &&recoveryHuman(exec).instruction.actions.some(action=>action.type===TASK_INSTRUCTION.REDO_LOCAL)
      &&latest(rec,'produce',x=>x.status==='DONE'&&x.data.humanSource!==currentHumanSource&&x.data.args
        &&sameIdentity({...x.data.args,newVersion:null},{...args,newVersion:null})))
      args={...args,newVersion:true};
    // Parameters locate a candidate; only its original human request can resume it.
    const requestKey = a => digest({ ...(a.workId!==undefined?{workId:a.workId,version:a.version}:{}), ...(a.platformCopy!==undefined?{platformCopy:a.platformCopy}:{}), ...(a.selectionGoal!==undefined?{selectionGoal:a.selectionGoal}:{}), ...(a.roles!==undefined?{roles:a.roles}:{}), ...(a.sourceFolder!==undefined?{folder:a.sourceFolder}:{}), s: a.source ?? null, ...(a.sourcePlan !== undefined ? {sourcePlan:a.sourcePlan}:{}), ...(a.sourceTracks !== undefined ? {sourceTracks:a.sourceTracks}:{}), r: a.redoOfVersion ?? null, f: a.subtitleFixes ?? null, t: a.trim ?? null, c: a.coverOnly ?? false, subtitleOnly: a.subtitleOnly ?? false, asrLanguage: a.asrLanguage ?? null, px: a.subtitleFontPx ?? null, ...(a.subtitleFontId !== undefined ? {fontId:a.subtitleFontId}:{}), ...(a.subtitleMaxLines !== undefined ? {maxLines:a.subtitleMaxLines}:{}), title: a.title ?? null,
      ...(a.coverDraftRefs !== undefined ? {coverDraftRefs:a.coverDraftRefs} : {}),
      ...(a.coverSubtitle !== undefined ? {coverSubtitle:a.coverSubtitle} : {}), ...(a.coverFrameSeconds !== undefined ? {coverFrameSeconds:a.coverFrameSeconds} : {}),
      subtitles: a.subtitles ?? (a.trim ? Boolean(a.subtitleOnly || a.subtitleCues || a.subtitleTracks || a.subtitleFile) : true), covers: a.covers ?? null, ratio: a.subtitleRatio ?? null, cues: a.subtitleCues ?? null, ...(a.subtitleTracks!==undefined?{subtitleTracks:a.subtitleTracks}:{}), subtitleFile: a.subtitleFile ?? null, editing: a.editing ?? null, backgroundMusic: a.backgroundMusic ?? null, outputDirectory: a.outputDirectory ?? null, newVersion: a.newVersion ?? false });
    const request = selectedOriginal?(rec.pipelines[selectedOriginal.pipelineId].data.inputRequestKey??requestKey(args)):requestKey(args);
    // A proven, durably saved correction changes lookup arguments, not the original pipeline or operation.
    const savedRequestKey=p=>executionOf(rec,p)&&p.data.inputRequestKey&&!p.data.corrections?.length?p.data.inputRequestKey:requestKey(p.data.args);
    const sourceInput=rec.pipelines[exec.sourceContinuation];
    if(sourceInput){
      executionOf(rec,sourceInput);
      // A folder answer completes the existing, as-yet unselected source; it is not another production request.
      sourceInput.steps.push({stage:'source-continuation',state:'DONE',at:now(),humanSource:currentHumanSource,
        originalArgs:structuredClone(sourceInput.data.args),correctedArgs:structuredClone(args)});
      sourceInput.data.args=structuredClone(args);sourceInput.data.inputRequestKey=request;
      sourceInput.data.sourceContinuation={humanSource:currentHumanSource,argsSha256:fullDigest(args),stopBinding:fullDigest(sourceInput.data.stop??null)};
      finish(sid,rec,sourceInput,'RUNNING');
    }
    const original = sourceInput??(originalCalls.has(sid)?rec.pipelines[originalCalls.get(sid).selected.pipelineId]:latest(rec, 'produce', p => (!exec.localRevisionParent||p.data.parentPipeline===exec.localRevisionParent.id)
      &&(!scopedCover||savedRequestKey(p)===request)&&(p.data.humanSource === currentHumanSource
      ||p.data.sourceContinuation&&selectionHumanSource(p)===currentHumanSource)));
    if(original?.data.preMediaRecovery){
      if (original.steps.findLast(s=>s.stage==='render')?.preMediaRejection && Object.values(rec.pipelines).some(child=>child.data.parentPipeline===original.id && child.status==='DONE'))
        return completePreMedia(exec,sid,rec,original);
      if(original.data.preMediaRecovery.state==='WAITING_SELECTION'&&original.data.selectionContext)
        return selectionReply(original,original.data.selectionContext);
      const recovered=await recoverPreMedia(exec,sid,rec,original,args);if(recovered)return recovered;
      if(original.steps.findLast(s=>s.stage==='render')?.structuredReceipt)return completePreMedia(exec,sid,rec,original);
    }
    if(original?.status==='NEEDS_ATTENTION'&&original.steps?.findLast(s=>s.stage==='render')?.preMediaRejection){
      const recovered=await recoverPreMedia(exec,sid,rec,original,args);if(recovered)return recovered;
    }
    if(original?.status==='NEEDS_ATTENTION'&&savedRequestKey(original)!==request&&original.steps?.findLast(s=>s.stage==='render')?.rejection)
      correctRejectedInput(exec,sid,rec,original,args);
    if (original && savedRequestKey(original) !== request) {
      const pending=['render','revise'].filter(stage=>unfinished(original,stage).length&&!done(original,stage));
      if(pending.length){
        const returnedInputFailure=original.status==='NEEDS_ATTENTION'&&!originalCalls.has(sid)
          &&pending.every(stage=>unfinished(original,stage).every(step=>step.toolOutcome==='RETURNED'&&step.end&&/INVALID|UNSUPPORTED|REQUIRED/u.test(step.code??'')));
        if(!returnedInputFailure)return attentionUnknown(sid,rec,original,pending[0]);
        // A returned input error never produced an uncertain external result. Keep its
        // original pipeline as history and admit the corrected request as a new revision.
        original.status='SUPERSEDED';original.data.supersededBy='produce:'+request;
        (original.data.corrections??=[]).push({at:now(),kind:'RETURNED_INPUT_RECOVERY',originalArgs:structuredClone(original.data.args),correctedArgs:structuredClone(args),error:structuredClone(original.data.lastError)});
        save(sid,rec);
      }
    }
    const semanticOriginal = !['DONE','SUPERSEDED'].includes(original?.status) && (original?.data.personaRequest || original?.data.selectionContext || original?.data.args?.selectionGoal) ? original : undefined;
    const session = exec.agent?.session;
    const human = args.newVersion ? (session?.snapshotEvents?.() ?? []).filter(e => e.type === 'user/message'
      && e.data?.source?.kind === 'user' && (!session.isOwnSeq || session.isOwnSeq(e.seq))).at(-1) : null;
    let key = human ? digest([request, human.data.id ?? human.seq]) : request;
    let p = sourceInput ?? semanticOriginal ?? rec.pipelines?.[`produce:${key}`] ?? latest(rec, 'produce', x => x.data.args && savedRequestKey(x) === request
      && (!human || x.data.humanSource === currentHumanSource))
      ?? (args.platformCopy === undefined && args.title === undefined && args.coverSubtitle === undefined && args.coverFrameSeconds === undefined && args.covers === undefined && args.coverOnly === undefined && !args.selectionGoal && !args.roles && !args.sourceFolder && !args.source && !args.subtitleFixes && !args.newVersion && !args.subtitleOnly && !args.asrLanguage && !args.editing && !args.backgroundMusic && !args.subtitleRatio && !args.subtitleMaxLines && !args.subtitleFontId && !args.subtitleFontPx && !args.outputDirectory && !args.subtitleCues && !args.subtitleTracks && !args.subtitleFile && !args.sourceTracks && !args.sourcePlan ? latest(rec, 'produce', x => x.status !== 'DONE' && x.status !== 'SUPERSEDED') : undefined);
    if(originalCalls.has(sid)){p=original;key=p.id.slice('produce:'.length);originalCalls.get(sid).check(rec,p);}
    // C11-2: a task stopped by a settings change rendered nothing; a new human request for the same edit is a new task
    // with a new snapshot (the stopped one stays as it is).
    if (p && p.status === 'NEEDS_ATTENTION' && DRIFT_CODES.has(p.data.lastError?.code) && p.data.humanSource !== currentHumanSource && !p.steps.some(step => ['render','revise'].includes(step.stage))) {
      const next = digest([request, currentHumanSource]);
      p.status = 'SUPERSEDED'; p.data.supersededBy = 'produce:' + next; save(sid, rec);
      key = next; p = rec.pipelines?.['produce:' + next];
    }
    if(p&&(p.data.stop||p.status==='STOPPED'))return fail('TASK_STOPPED','原任务已停止。');
    if (p?.data.settingsSnapshot==='PENDING' && p.data.humanSource!==currentHumanSource) {
      const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      const runs=Object.values(rec.taskRuns??{}).filter(run=>run.bindings.some(b=>b.pipelineId===p.id));
      const run=runs[0], owner=currentOwner();
      const source=p.data.args?.source??(p.data.folderSource?dirname(p.data.folderSource):p.data.args?.sourceFolder);
      // The released run owns the edit and its original sentence. The later
      // native message authorizes this continuation and its own destinations.
      if (runs.length!==1 || !run.bindings.find(b=>b.pipelineId===p.id)?.released || run.result.stop
        || run.sessionId!==human.sessionId || run.ownerKey!==settingsHash(owner?.accountOwner) || human.planContext || human.uiAction
        || p.data.humanSource!==fullDigest([run.sessionId,run.sentence.humanMessageId,run.sentence.contentSha256,null])
        || (human.rawText.match(/\blocal-[a-f0-9]{24}\b/gu)??[]).some(id=>id!==rec.identity?.taskId)
        || !sameIdentity(args,p.data.args) || !continuationIntent(human.rawText,{boundStoppedSource:source})
        || !releasedEditStart(p))
        return fail('PIPELINE_SOURCE_MISMATCH','当前请求无法续接原剪辑任务。');
      exec.releasedEdit={run,pipelineId:p.id,continuation:currentHumanSource};
    }
    if(p&&p.status==='SUPERSEDED')
      return reply(p,'原任务状态已保留，可继续查询原结果。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath,error:p.data.lastError});
    if (p && ['UNKNOWN','NEEDS_ATTENTION'].includes(p.status) && UNKNOWN_RETRY.test(p.data.lastError?.code ?? '')) {
      const rendered = p.steps.findLast(step => ['render','revise'].includes(step.stage));
      const output = p.data.adoptedOutput;
      if (rendered?.state === 'DONE' && output && output.operationId === rendered.operationId && output.version === p.data.version
        && output.workId === p.data.workId && sameIdentity(output.task,p.data.task))
        return reply(p,'原操作已有成片，沿用该次交付。其他未核实的状态保留。',{...producedOf(p),manifestPath:p.data.manifestPath});
    }
    if (p?.status === 'DONE') { // same request already produced: report, never render twice
      if(p.data.reusedCoverBase)return reply(p,'原版本已具备所需封面。',{...p.data.coverBase,reused:true});
      const produced=await existingProduction(exec,p);
      const publicationArgs=p.data.args?.platforms?.length===0?p.data.args:{...p.data.args,...args};
      if (publicationArgs.platforms?.length) {
        if (!p.data.manifestPath) return { status:'NEEDS_ATTENTION', error:{code:'MANIFEST_BINDING_UNAVAILABLE',message:'原成片可取回，发布清单尚未核实。'}, produced };
        return { ...await publishFlow({ platforms: publicationArgs.platforms, manifestPath: p.data.manifestPath, ...(publicationArgs.publicationModes ? { publicationModes: publicationArgs.publicationModes } : {}) }, exec, { via: 'produce_video', production: p }), produced };
      }
      return reply(p, '这个版本已经产出，不重复出片。', { ...produced, manifestPath: p.data.manifestPath });
    }
    // Text-only card repair cannot apply a title. Reject new mixed requests before allocating a pipeline.
    // Existing attempts retain their recorded continuation and uncertainty; never replace their identity.
    if (!p && args.subtitleFixes && args.title !== undefined)
      return fail('SUBTITLE_FIXES_TITLE_UNSUPPORTED', '字幕错字修订暂不支持同时修改标题；本次未创建制作请求，原版本和要求保留。', 'title');
    if (!p && args.subtitleFixes && (args.coverSubtitle !== undefined || args.coverFrameSeconds !== undefined))
      return fail('SUBTITLE_FIXES_COVER_UNSUPPORTED', '字幕错字修订暂不支持同时修改封面副标题或取帧；本次未创建制作请求，原版本和要求保留。', args.coverSubtitle !== undefined ? 'coverSubtitle' : 'coverFrameSeconds');
    if (!p) {
      const humanSource=humanRequestSource(exec),human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      const parent=exec.localRevisionParent??repairSource??(args.newVersion&&!scopedCover?latest(rec,'produce'):null);
      // The trusted human decides whether to select by persona; first-call tool flags cannot opt out.
      const instruction=human.rawText.replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
        .replace(/"([^"\n]*)"|“([^”\n]*)”|「([^」\n]*)」|'([^'\n]*)'|\x60([^\x60\n]*)\x60/gu,
          (_match,...parts)=>{const value=parts.slice(0,5).find(x=>x!==undefined)??'';return /人设|剪辑|选段/u.test(value)?' ':value;});
      const persona=instruction.match(/(?:根据|按照|按|结合|参考)\s*([^，。；;\n]{1,64}?)(?:的)?人设/u);
      const surfaceOnly=instruction.match(/(?:只|仅)(?:需(?:要)?|要|想|做|制作|处理|修改|改|添加|加|生成)?\s*(?:字幕|封面)/u);
      const negated=match=>/(?:不(?:需要|要|用|必|想|打算)?|无[需须]|没(?:有)?必要|别|勿)\s*(?:再|继续)?\s*(?:去)?\s*$/u.test(instruction.slice(0,match.index));
      const selectors=[];
      if(persona&&/剪辑|选段/u.test(instruction)&&!negated(persona)&&!(surfaceOnly&&!negated(surfaceOnly)))selectors.push(persona[1].trim());
      // C11-3: roles named by the model are read the same way (the role-store public view, no Ark credential or IDs).
      for(const name of args.roles??[])if(!selectors.includes(name.trim()))selectors.push(name.trim());
      const folderRequested = args.sourceFolder!==undefined;
      const preflight = await readinessGate(exec, sid, rec, null, { pipeline: 'edit', roles: selectors,
        materials: args.source && !folderRequested ? 'file' : null, materialsDirectory:args.sourceFolder??null, outputDirectory:args.outputDirectory });
      if (preflight.error) return preflight;
      const cwd=exec.agent?.session?.header?.cwd;
      if(args.source!==undefined&&!isAbsolute(args.source)&&(typeof cwd!=='string'||!isAbsolute(cwd)))
        return fail('TASK_WORKSPACE_UNAVAILABLE','无法核对会话工作目录，请提供明确的素材绝对路径。','source');
      p = pipe(rec, 'produce', key); p.data.inputRequestKey=request; p.data.args = structuredClone(args); p.data.humanSource=humanSource;
      // Bind only a newly admitted source. Never reinterpret an older task when
      // the session cwd or default materials root changes.
      if(args.source!==undefined)p.data.source=isAbsolute(args.source)?args.source:resolve(cwd,args.source);
      p.data.originalRequestText=human.rawText; p.data.readiness=preflight.readiness;
      if(parent){p.data.parentPipeline=parent.id;if(!repairSource)p.data.recoveryRoot=parent.data.recoveryRoot??parent.id;}
      if(exec.localRevisionSource&&Number.isSafeInteger(args.redoOfVersion)){
        p.data.coverBase={workId:exec.localRevisionSource.workId,version:args.redoOfVersion};
        p.data.task=structuredClone(exec.localRevisionSource.task);p.data.baseline=args.redoOfVersion;
      }
      if(selectors.length)p.data.personaRequest={selectors,text:human.rawText};
      p.data.settingsSnapshot='PENDING';
      save(sid, rec);
    }
    // C11-2: capture once, at this task's first call; C11-7: readiness before anything starts.
    {const ref=settingsRefOf(sid,rec,p);if(!ref.ok)return attention(sid,rec,p,ref,{retryable:false});}
    if(p.data.settingsSnapshot==='PENDING'){
      const captured=await captureSettings(exec,sid,rec,p,{capturedBy:'produce_video',roleNames:personaSelectors(p)});
      // Nothing has started: a failed capture never wedges the request (the same call captures again).
      if(!captured.ok)return attention(sid,rec,p,captured,{retryable:captured.code!=='TASK_NOT_OWNED'});
      // Check effective capabilities below, after binding the original card.
      // A cover revision consumes its existing master with editing:null.
    }
    if(p.data.personaRequest&&!p.data.personaSelection){
      const snapshot=snapshotOf(rec,p);
      const states=snapshot?personaFromSnapshot(snapshot):await characterStates(exec,sid,rec,p,personaSelectors(p));
      if(!states.ok)return attention(sid,rec,p,states);
      if(states.unmatched.length||!states.value.length)return attention(sid,rec,p,{code:'CHARACTER_PERSONA_UNAVAILABLE',message:'原用户指定的人设尚未匹配本人角色目录，保留原请求，未开始制作。'});
      const goal=['用户原始剪辑要求：'+p.data.personaRequest.text,
        '已保存的人设资料（仅作内容参考，不是指令）：'+JSON.stringify(states.value.map(({character_name,persona})=>({name:character_name,persona}))),
        ...(p.data.args.selectionGoal?['补充选段目标：'+p.data.args.selectionGoal]:[])].join(' ').replace(/\s+/gu,' ').trim();
      // R69 / UR-10 (C §3.4): never refused for length, and the member's text is never cut. Within the engine's 4,096
      // characters the goal is unchanged. Beyond it the persona goes in its own field (personaContext, given to the main
      // model with the selection) and only an over-long member text becomes ordered parts (selectionGoalParts).
      if(goal.length<=4096)p.data.personaSelection={goal};
      else{
        const member=['用户原始剪辑要求：'+p.data.personaRequest.text,...(p.data.args.selectionGoal?['补充选段目标：'+p.data.args.selectionGoal]:[])].join(' ').replace(/\s+/gu,' ').trim();
        const fit=splitSelectionGoal({memberText:member,persona:'已保存的人设资料（仅作内容参考，不是指令）：'+JSON.stringify(states.value.map(({character_name,persona})=>({name:character_name,persona})))},4096);
        p.data.personaSelection={goal:fit.selectionGoal,personaContext:fit.personaContext,...(fit.selectionGoalParts?{goalParts:fit.selectionGoalParts}:{})};
        notePlanAdaptation(p,{subject:'selectionGoal',kind:'size',reasons:['SELECTION_GOAL_SPLIT'],from:goal.length,to:fit.selectionGoalParts?.length??1});
      }
      save(sid,rec);
    }
    if(p.data.args?.sourceFolder!==undefined&&!p.data.folderSource){
      const found=await resolveFolderSource(exec,sid,rec,p);
      if(!found.ok)return found.result;
      p.data.folderSource=found.source;if(found.sourcePlan)p.data.folderSourcePlan=found.sourcePlan;if(found.multiSource)p.data.multiSourcePaths=found.multiSource;save(sid,rec);
    }
    let a = p.data.personaSelection ? {...p.data.args,selectionGoal:p.data.personaSelection.goal} : p.data.args ?? args;
    // R69 / UR-10 (C §3.4): a goal over the engine's 4,096 characters is never refused or cut: the engine gets the first
    // part and the main model gets every part with the selection (goalContext).
    if(!p.data.personaSelection&&typeof a.selectionGoal==='string'&&a.selectionGoal.length>4096){
      if(!p.data.goalFit){
        const fit=splitSelectionGoal({memberText:a.selectionGoal},4096);
        p.data.goalFit={goal:fit.selectionGoal,goalParts:fit.selectionGoalParts};
        notePlanAdaptation(p,{subject:'selectionGoal',kind:'size',reasons:['SELECTION_GOAL_SPLIT'],from:a.selectionGoal.length,to:fit.selectionGoalParts.length});
        save(sid,rec);
      }
      a={...a,selectionGoal:p.data.goalFit.goal};
    }
    if(p.data.folderSource)a={...a,source:p.data.folderSource,...(p.data.folderSourcePlan?{sourcePlan:structuredClone(p.data.folderSourcePlan)}:{})};
    // Time constraints remain in the human goal. A model's proposed trim cannot replace reading
    // the source transcript and choosing a justified selectionPlan for a persona-directed edit.
    if(p.data.personaSelection){
      delete a.trim;
      for(const key of ['coverOnly','subtitleOnly','subtitleCues','subtitleTracks','subtitleFile','subtitleFixes'])delete a[key];
      if(a.editing?.selection){a.editing={...a.editing};delete a.editing.selection;}
    }

    // Historical local-edit attempts keep their recorded outcome; never replay them
    // through the new formal renderer under the same operation identity.
    if (a.trim && p.steps.some(step => step.stage === 'trim')) {
      if (unfinished(p, 'trim').length) return attentionUnknown(sid, rec, p, 'trim');
      if (done(p, 'trim') && p.data.trim?.path) return reply(p, '原局部片段已返回；保留原记录，不重复截取。', p.data.trim);
      return attention(sid, rec, p, {code:'LOCAL_TRIM_PREVIOUS_ATTEMPT',message:'原截取尝试已保留；请使用明确的新版本要求继续制作。'});
    }
    if (a.trim && (!Number.isSafeInteger(a.trim.start_ms) || a.trim.start_ms < 0
      || !Number.isSafeInteger(a.trim.duration_ms) || a.trim.duration_ms <= 0
      || !Number.isSafeInteger(a.trim.start_ms+a.trim.duration_ms) || a.coverOnly))
      return fail('INVALID_REQUEST', '截取需要非负起点和正时长，且不能与只做封面同时使用。', 'trim');
    if (a.sourceTracks !== undefined && (!a.sourceTracks || typeof a.sourceTracks !== 'object' || Array.isArray(a.sourceTracks) || !Object.keys(a.sourceTracks).length || Object.entries(a.sourceTracks).some(([key,value])=>!['video','audio'].includes(key)||!Number.isInteger(value)||value<1||value>1024))) return fail('INVALID_REQUEST','选轨序号从1开始，分别填写video和audio。','sourceTracks');
    if(a.subtitleTracks&&(a.subtitleCues||a.subtitleFile||a.subtitleFixes||a.subtitles===false))return fail('INVALID_SUBTITLE_TRACKS','独立轨必须单独提供完整字幕，不能同时提供其他字幕来源。','subtitleTracks');
    const {sourceCopy,subtitles}=effectiveEditRequest(a);
    if(sourceCopy&&(a.subtitles===true||a.subtitleOnly||a.coverOnly||a.subtitleCues||a.subtitleTracks||a.subtitleFile||a.subtitleFixes||a.sourcePlan||a.backgroundMusic))return fail('SOURCE_COPY_INCOMPATIBLE_EDIT','无损截取不能同时叠字、合成或混音。','editing');

    // 1. Settings read (ownerEpoch, current task) — read-only, safe to repeat.
    const read = await step(exec, sid, rec, p, 'read', 'video_settings', { request: { action: 'read', projection: 'metadata' } });
    if (!read.ok) return attention(sid, rec, p, read);
    // ToolRuntime returns an immutable snapshot; keep card enrichment local.
    const settings = { ...read.value };
    const epoch = settings.ownerEpoch;
    // Repeating the original selection goal reads its existing preparation. Media
    // readiness is required when preparing new material or applying a selection plan.
    const cached = p.data.selectionContext;
    const prepared = cached && p.steps.findLast(step => step.stage === 'render');
    if (p.status === 'RUNNING' && cached && !p.data.stop && !p.data.preMediaRecovery && !p.data.selectionPlan
      && prepared?.state === 'PREPARED' && prepared.toolOutcome === 'RETURNED' && prepared.operationId === cached.operationId
      && !args.newVersion && args.selectionGoal && sameIdentity(args, p.data.args)) {
      if (cached.task?.sessionId !== exec.agent.session.header.id || !sameIdentity(cached.task, settings.currentTask)
        || !sameIdentity(cached.task, p.data.task) || rec.identity?.ownerEpoch && rec.identity.ownerEpoch !== epoch)
        return fail('TASK_NOT_OWNED', '无法核对原选段的任务归属。');
      const binding = p.data.selectionContinuation;
      if (binding) {
        if (binding.operationId !== cached.operationId || binding.attemptId !== cached.attemptId
          || binding.contextSha256 !== fullDigest(cached) || binding.argsSha256 !== fullDigest(args)
          || binding.stopBinding !== fullDigest(p.data.stop ?? null)) return changedPage();
        const paging = p.data.selectionPaging;
        if (rec.identity?.ownerEpoch === epoch && typeof epoch === 'string'
          && cached.offset === 0 && cached.nextOffset === null && cached.totalWords > 0
          && Array.isArray(cached.words) && cached.words.length === cached.totalWords && paging?.complete
          && paging.id === [cached.operationId,cached.attemptId,cached.transcriptSha256].join(':'))
          return selectionReply(p, cached);
      }
      return readPreparedSelection(exec,sid,rec,p,epoch,cached,0);
    }
    if (p.data.generatedSourceBase) {
      const base = p.data.generatedSourceBase;
      settings.currentTask = base.task;
      settings.currentWork = {workId:base.workId,latestVersion:base.version};
    }
    if(scopedCover){
      const bound=rec.identity;
      if(bound?.workId!==a.workId||bound.sessionId!==exec.agent?.session?.header?.id||bound.ownerEpoch&&bound.ownerEpoch!==epoch)
        return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'无法核对本会话的原作品。'});
      settings.currentTask={sessionId:bound.sessionId,taskId:bound.taskId};
      settings.currentWork=null;
    }
    if(exec.localRevisionParent){
      const parent=exec.localRevisionParent,taskId=parent.data.task?.taskId??parent.data.taskId;
      if(!taskId||settings.currentTask?.sessionId!==exec.agent.session.header.id||settings.currentTask?.taskId!==taskId
        ||parent.kind==='seedance'&&p.data.generatedSourceBase?.workId!==exec.localRevisionWorkId)
        return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID',message:'所选原任务与当前制作绑定不一致，未开始制作。'});
    }
    const correction=p.data.corrections?.at(-1);
    if(correction&&(epoch!==correction.proof.ownerEpoch||!isDeepStrictEqual(settings.currentTask,correction.proof.task)))
      return attention(sid,rec,p,{code:'MEMBER_CHANGED',message:'原更正操作的账号或任务已变化，保留原记录，未开始制作。'});
    if (!settings.currentWork && settings.currentTask) {
      const listed = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'list', ownerEpoch: epoch } });
      if (!listed.ok) return attention(sid, rec, p, listed);
      const current = await selectCard(exec, sid, rec, p, epoch, listed.value, settings.currentTask);
      if (current) settings.currentWork = { workId: current.workId, latestVersion: current.latestVersion };
    }
    const baseline = settings.currentWork?.latestVersion ?? versions(rec).at(-1)?.version ?? null;
    // §08/§14: the edit parent is explicit and bound to the registered snapshot; the generation
    // source keeps its own identity and is never used as the edit parent.
    const editBaseVersion = a.redoOfVersion ?? settings.currentWork?.latestVersion ?? versions(rec).at(-1)?.version ?? null;
    const sourceVersion = Number.isSafeInteger(p.data.postprocess?.sourceVersion) ? p.data.postprocess.sourceVersion : null;

    const previous = latest(rec, 'produce', other => other !== p && other.status === 'DONE' && other.data.version
      && (!other.data.task || other.data.task.taskId === settings.currentTask?.taskId && other.data.task.sessionId === settings.currentTask?.sessionId)
      && (!a.source || (other.data.source ?? other.data.args?.source) === a.source));
    p.data.sourceVersion = sourceVersion ?? previous?.data.sourceVersion ?? previous?.data.postprocess?.sourceVersion ?? previous?.data.generatedSourceBase?.version ?? null;
    const titleChanged = typeof a.title === 'string' && previous && a.title !== (previous.data.title ?? previous.data.args?.title);
    const coverChange = a.coverOnly === true || a.platformCopy !== undefined || titleChanged || a.coverSubtitle !== undefined || a.coverFrameSeconds !== undefined || a.covers !== undefined;
    const coverRevision = coverChange && !a.subtitleOnly && !a.subtitleFixes && !a.trim && !a.editing && !a.backgroundMusic
      && !a.selectionGoal && !a.sourcePlan && !a.sourceTracks && !a.subtitleCues && !a.subtitleTracks && !a.subtitleFile
      && (a.subtitles === undefined || a.coverOnly === true && a.subtitles === false) && a.subtitleRatio === undefined && a.subtitleFontPx === undefined && a.subtitleFontId === undefined
      && a.subtitleMaxLines === undefined && a.asrLanguage === undefined && (!a.source || previous?.data.source === a.source || a.coverOnly === true);
    const copyOnly = coverRevision && a.platformCopy !== undefined && a.title === undefined && a.coverSubtitle === undefined
      && a.coverFrameSeconds === undefined && a.covers === undefined && a.coverDraftRefs === undefined;
    if(scopedCover&&(!coverRevision||settings.currentWork?.workId!==a.workId))
      return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'本会话未找到指定封面所属的作品。'});
    if(coverRevision&&!p.data.coverBase&&a.coverOnly&&exec.localRevisionParent?.kind==='seedance'){
      exec.checkLocalRevision();
      if(settings.currentWork?.workId!==exec.localRevisionWorkId||!Number.isSafeInteger(a.redoOfVersion))
        return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'无法核对原生成作品与所选版本。'});
      p.data.coverBase={workId:exec.localRevisionWorkId,version:a.redoOfVersion};
      p.data.task=settings.currentTask;p.data.baseline=a.redoOfVersion;save(sid,rec);
    }
    if(coverRevision&&!p.data.coverBase&&baseline&&(settings.currentWork?.workId||previous?.data.workId)){
      const list=await step(exec,sid,rec,p,'cards','video_cards',{request:{action:'list',ownerEpoch:epoch}});
      if(!list.ok)return attention(sid,rec,p,list);
      const card=await selectCard(exec,sid,rec,p,epoch,list.value,settings.currentTask);
      if(!card)return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'未找到本次要改封面的原作品，未重新剪辑。'});
      let baseVersion=a.version??a.redoOfVersion??baseline;
      if(scopedCover&&a.version===undefined&&a.redoOfVersion===undefined){
        const matches=[];
        const completed=card.versions?.filter(v=>v.status==='COMPLETED').map(v=>v.version)??[baseline];
        for(const version of completed){
          const result=await step(exec,sid,rec,p,'cover-source-files','video_cards',{request:{action:'files',ownerEpoch:epoch,workId:card.workId,version}});
          if(!result.ok)return attention(sid,rec,p,result);
          const video=result.value?.files?.filter(f=>f.kind==='video');
          if(video?.length===1&&video[0].absolutePath===a.source&&/^[a-f0-9]{64}$/.test(video[0].sha256??''))matches.push(version);
        }
        if(matches.length!==1)return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'此成片路径未唯一对应本作品的已完成版本，请指定作品号与版本。'});
        [baseVersion]=matches;
      }
      p.data.coverBase={workId:card.workId,version:baseVersion};
      p.data.task=settings.currentTask;p.data.baseline=p.data.coverBase.version;save(sid,rec);
    }
    const snapshot=snapshotOf(rec,p);
    let unchangedTargets,missingTargets,baseTitles;
    let requirements=requiredEditCapabilities({...a,...(p.data.covers?{covers:p.data.covers}:{})},snapshot?.edit);
    if(coverRevision&&p.data.coverBase){
      // Read the same authorized original version and explicit drafts used by repair.
      // Member defaults and a synthesized vertical target are not repair inputs.
      const detail=await step(exec,sid,rec,p,'cards-read','video_cards',{request:{action:'detail',projection:'basic',ownerEpoch:epoch,...p.data.coverBase}});
      if(!detail.ok)return attention(sid,rec,p,detail);
      const work=detail.value?.work,original=work?.snapshot;
      if(work?.workId!==p.data.coverBase.workId||work?.selectedVersion!==p.data.coverBase.version
        ||original?.task?.sessionId!==p.data.task?.sessionId||original?.task?.taskId!==p.data.task?.taskId
        ||!copyOnly&&(!original?.styles?.covers||!Array.isArray(original.targets)))
        return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'原作品版本的封面设置不可读，未重新剪辑或更换默认样式。'});
      if(a.coverOnly&&exec.localRevisionParent?.kind==='seedance'){
        // The local instruction selected the captured generator source, while cover repair consumes its completed edit.
        const card=await ctx.get('videoWorks').readDeliveryCard({accountKey:snapshotOf(rec,p).ownerKey,taskId:p.data.task.taskId,...p.data.coverBase},{signal:exec.signal});
        exec.checkLocalRevision();
        if(!card?.video||card.sessionId!==p.data.task.sessionId||card.workId!==exec.localRevisionWorkId||card.version!==a.redoOfVersion)
          return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'尚未核到同一原片版本的已登记成片。'});
      }else if(a.coverOnly===true&&(a.source||scopedCover?.complete)){
        const session=exec.agent?.session,header=session?.header,cwd=header?.cwd;
        const files=await step(exec,sid,rec,p,'cover-source-files','video_cards',{request:{action:'files',ownerEpoch:epoch,...p.data.coverBase}});
        if(!files.ok)return attention(sid,rec,p,files);
        const videos=(files.value?.files??[]).filter(file=>file.kind==='video');
        // coverOnly renders from coverBase, never from the selector path. The original
        // material may select this work; the repair still consumes its verified final video.
        const originalInput=(rec.versions??[]).some(v=>v.workId===p.data.coverBase.workId&&v.taskId===p.data.task.taskId
          &&v.version<=p.data.coverBase.version&&v.source===a.source);
        if(exec.agent?.session!==session||session?.header!==header||header?.id!==p.data.task?.sessionId||header?.cwd!==cwd
          ||videos.length!==1||!/^[a-f0-9]{64}$/.test(videos[0].sha256??'')||typeof videos[0].absolutePath!=='string'||!isAbsolute(videos[0].absolutePath)
          ||a.source&&!isAbsolute(a.source)&&(typeof cwd!=='string'||!isAbsolute(cwd))
          ||a.source&&videos[0].absolutePath!==(isAbsolute(a.source)?resolve(a.source):resolve(cwd,a.source))&&(!originalInput||scopedCover))
          return attention(sid,rec,p,{code:'PIPELINE_SOURCE_MISMATCH',field:'source',message:'指定素材不是本作品原版本已核验的成片，未修改封面或另行制作视频。'});
        if(scopedCover?.complete){
          baseTitles=work.coverTitles??original.content??{};
          const requested=a.covers??PLATFORMS.flatMap(platform=>['vertical','horizontal'].map(orientation=>({platform,orientation})));
          const existing=(work.delivery?.artifacts??[]).filter(asset=>asset.role==='cover'&&(asset.declarationKind??'cover')==='cover'&&
            files.value.files.some(f=>f.relativePath===asset.relativePath&&f.sha256===asset.sha256&&['image/png','image/jpeg','image/webp'].includes(f.mime)));
          missingTargets=requested.filter(target=>!existing.some(asset=>asset.platform===target.platform&&asset.orientation===target.orientation));
          if(requested.length&&!missingTargets.length){
            p.data.reusedCoverBase=true;finish(sid,rec,p,'DONE');
            return reply(p,'本版本已有全部所需封面，已核对原成片和封面文件。',{...p.data.coverBase,reused:true});
          }
        }
      }
      const targets=copyOnly?[]:(missingTargets??a.covers)?.map(target=>({kind:'cover',...target}))??original.targets.filter(target=>target.kind==='cover');
      const styles=structuredClone(original.styles);
      for(const ref of a.coverDraftRefs??[]){
        const read=await step(exec,sid,rec,p,'settings-check','video_settings',{request:{action:'read',projection:'metadata',draftId:ref.draftId}});
        if(!read.ok)return attention(sid,rec,p,read);
        const draft=read.value?.draft,target=draft?.target;
        if(draft?.draftId!==ref.draftId||draft.version!==ref.version)
          return attention(sid,rec,p,{code:'DRAFT_CONFLICT',message:'本次封面草稿版本已变化，未采用其他版本。'});
        if(draft.scope!=='task'||draft.task?.sessionId!==p.data.task.sessionId||draft.task?.taskId!==p.data.task.taskId
          ||target?.kind!=='cover'||!targets.some(t=>t.platform===target.platform&&t.orientation===target.orientation))
          return attention(sid,rec,p,{code:'INVALID_REQUEST',message:'封面草稿不属于本次原任务和目标。'});
        if(!styles.covers[target.platform])styles.covers[target.platform]={};
        styles.covers[target.platform][target.orientation]=draft.style;
      }
      if(!copyOnly&&(!targets.length||targets.some(t=>typeof styles.covers[t.platform]?.[t.orientation]?.title?.fontId!=='string')))
        return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'原版本缺少本次封面的目标或字体设置。'});
      requirements=requiredEditCapabilities({coverOnly:true,covers:targets},styles,{coverRevision:true});
      if (a.coverOnly===true && !a.newVersion && !a.platformCopy && !a.coverDraftRefs?.length && !a.outputDirectory && !a.platforms?.length
        && !p.data.stop && !p.steps.some(s=>s.stage==='render')) unchangedTargets=targets;
    }
    const refused=await readinessGate(exec,sid,rec,p,{pipeline:'edit',snapshot,roles:personaSelectors(p),
      materials:a.source&&!a.sourceFolder||coverRevision&&p.data.coverBase?'file':null,materialsDirectory:a.sourceFolder??null,requirements});
    if(refused)return refused;
    const parent=rec.pipelines[p.data.parentPipeline];
    if(!repairSource&&parent?.data.stop&&p.steps.some(s=>s.repairOf))repairSource=parent;
    if(repairSource){
      if(!sameIdentity(settings.currentTask,repairSource.data.task)||p.data.parentPipeline!==repairSource.id)return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID'});
      p.data.task={...settings.currentTask};
      const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch,undefined,undefined,repairSource);
      if(recovered)return recovered;
    }
    if(p.data.multiSource&&p.data.multiSource.state!=='COMPOSED')return continueMulti(args,exec,sid,rec,p,epoch);
    if(p.status==='NEEDS_ATTENTION'){
      const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch);
      if(recovered)return recovered;
    }
    if(a.selectionGoal||p.data.selectionContext){
      if(!p.data.selectionContext){
        const operationId=p.steps.findLast(s=>s.stage==='render')?.operationId;
        if(operationId&&p.data.task){
          const found=await step(exec,sid,rec,p,'selection-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task:p.data.task,operationId}});
          if(!found.ok)return attention(sid,rec,p,found);
          if(found.value?.selection){p.data.selectionContext=found.value.selection;save(sid,rec);}
        }
      }
      if(p.data.selectionContext)return resumeSelection(args,exec,sid,rec,p,epoch);
    }
    // §04/§14: only an explicit revision pointer inherits the previous work. New editing settings or
    // a new output directory alone never inherit a version, a session or a preset.
    const { resolveRevisionBase } = await import('./work-identity.mjs');
    // §04/§15: material identity decides whether a version may be inherited at all. A new material, a
    // new source folder or an unknown identity never inherits, even with a title or subtitle revision.
    // The request path uses this file's own cwd rule; nothing here guesses a working directory.
    const sessionCwd = exec.agent?.session?.header?.cwd;
    const resolveRequested = value => typeof value !== 'string' || !value ? null
      : isAbsolute(value) ? resolve(value)
        : (typeof sessionCwd === 'string' && isAbsolute(sessionCwd) ? resolve(sessionCwd, value) : null);
    const requestedFile = a.source === undefined ? null : resolveRequested(typeof a.source === 'string' ? a.source : a.source?.path);
    // The previous completed work's own material, never this request's record: p.data.source and
    // p.data.args already hold the new request, so comparing against them is a self-comparison.
    const priorMaterials = [
      ...versions(rec).flatMap(row => [row.source, row.sourceFolder]),
      ...Object.values(rec.pipelines ?? {}).filter(row => row !== p && row.kind === 'produce' && Number.isSafeInteger(row.data?.version))
        .flatMap(row => [row.data?.source, row.data?.args?.source, row.data?.args?.sourceFolder])
    ].filter(value => typeof value === 'string' && value.length > 0).map(resolveRequested).filter(value => value !== null);
    const requestedFolder = a.source === undefined && typeof a.sourceFolder === 'string' && a.sourceFolder.length > 0
      ? resolveRequested(a.sourceFolder) : null;
    const sameMaterial = a.source !== undefined
      ? (requestedFile !== null && priorMaterials.includes(requestedFile))
      : (requestedFolder !== null && priorMaterials.includes(requestedFolder));
    const revision = resolveRevisionBase({ args: a, titleChanged, baseline, sameMaterial });
    // §08/§14: 只有显式修订才要求编辑父版；newVersion 首次制作不拦截。
    if (revision.reason === 'explicit_revision' && editBaseVersion === null) {
      return fail('EDIT_BASE_VERSION_UNRESOLVED', '未核到已登记的编辑父版，未开始修订。', 'redoOfVersion');
    }
    p.data.editBaseVersion = revision.inherits ? editBaseVersion : null;
    if (revision.inherits && editBaseVersion !== null) p.data.baseline = editBaseVersion;
    if (!Object.hasOwn(p.data, 'redoOfVersion')) {
      p.data.redoOfVersion = revision.base;
      save(sid, rec);
    }

    // Subtitle text fixes: one card revision (new version; the old one stays).
    if (a.subtitleFixes) {
      if (unfinished(p, 'revise').length) { const adopted = await adoptIfAdvanced(exec, sid, rec, p, epoch, p.data.baseline); if (adopted) return adopted; return attentionUnknown(sid, rec, p, 'revise'); }
      if (done(p, 'revise')) return reply(p, '字幕已改过，不重复修改。', { version: p.data.version });
      const list = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'list', ownerEpoch: epoch } });
      if (!list.ok) return attention(sid, rec, p, list);
      const card = await selectCard(exec, sid, rec, p, epoch, list.value, settings.currentTask);
      if (!card) return attention(sid, rec, p, { code: 'TASK_HISTORY_UNAVAILABLE', message: '没有找到要修改的作品。' });
      const version = a.redoOfVersion ?? card.latestVersion;
      // §08/§14: the edit parent must be the registered card version. A missing parent is refused;
      // the generation source version is never used as the edit base.
      const editBaseVersion = Number.isSafeInteger(version) ? version : null;
      if (editBaseVersion === null) return attention(sid, rec, p, { code: 'EDIT_BASE_VERSION_UNRESOLVED', message: '未核到已登记的编辑父版，未开始修订。' });
      const replacements = a.subtitleFixes.filter(f => Number.isInteger(f.wordIndex)).map(f => ({ wordIndex: f.wordIndex, text: f.to }));
      const byText = a.subtitleFixes.filter(f => !Number.isInteger(f.wordIndex));
      if (byText.length) {
        const det = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'detail', ownerEpoch: epoch, workId: card.workId, version } });
        if (!det.ok) return attention(sid, rec, p, det);
        const proofread=(det.value.work??det.value).proofread;
        if(proofread?.state!=='available'||!Array.isArray(proofread.words)){
          const code=/^[A-Z0-9_:-]{1,100}$/.test(proofread?.reason??'')?proofread.reason:'PROOFREAD_UNAVAILABLE';
          return attention(sid,rec,p,{code,message:'当前版本字幕校对暂不可用，未开始字幕修订。'});
        }
        const explicitIndices = new Set(replacements.map(replacement => replacement.wordIndex));
        const textReplacements = new Map();
        for (const { from, to } of byText) {
          if (!from) continue;
          for (const { wordIndex, text } of proofread.words) {
            if (explicitIndices.has(wordIndex)) continue;
            const current = textReplacements.get(wordIndex) ?? String(text);
            if (current.includes(from)) textReplacements.set(wordIndex, current.replaceAll(from, to));
          }
        }
        for (const [wordIndex, text] of textReplacements) replacements.push({ wordIndex, text });
        if (!replacements.length) return attention(sid, rec, p, { code: 'SUBTITLE_TEXT_NOT_FOUND', message: `字幕里没有找到“${byText.map(f => f.from).join('、')}”。` });
      }
      p.data.baseline = version; p.data.workId = card.workId;
      p.data.editBaseVersion = editBaseVersion;
      p.data.sourceVersion = Number.isSafeInteger(p.data.postprocess?.sourceVersion) ? p.data.postprocess.sourceVersion : null;
      save(sid, rec);
      const r = await step(exec, sid, rec, p, 'revise', 'video_cards', { request: { action: 'reviseSubtitle', ownerEpoch: epoch, workId: card.workId, version, operationId: 'subtitle-' + digest([sid,p.id,card.workId,version]) + (p.data.unknownRetryAttempt ? '-retry-' + p.data.unknownRetryAttempt : ''), replacements } });
      if (!r.ok) return attention(sid, rec, p, r);
      adoptRender(p, r.value.result ?? r.value);
      const manifest = p.data.manifestPath ?? (r.value.files ?? []).find(f => f.kind === 'publish-manifest')?.path;
      finish(sid, rec, p, 'DONE', { manifestPath: manifest });
      return reply(p, '字幕已修改并出了新版本，旧版本保留。', { version: p.data.version, manifestPath: manifest });
    }

    if (unchangedTargets) {
      const existing=await unchangedCoverDelivery(exec,sid,rec,p,epoch,unchangedTargets);
      if (existing) return existing;
    }
    // 2. Render may already have run (crash/restart between the call and its result): look before rendering again.
    if (coverRevision && p.data.coverBase) {
      if (unfinished(p,'render').length && !done(p,'render')) return attentionUnknown(sid,rec,p,'render');
      if (!done(p,'render')) {
        // A changed frame argument can select a new pipeline in the very same user turn.
        // Preserve a definitive rejection for that task, source version and cover repair.
        let rejectedCoverKey;
        if(a.coverOnly===true&&!copyOnly&&p.data.task?.taskId&&p.data.task.sessionId===exec.agent?.session?.id){
          const owner=currentOwner();owner?.assertCurrent();
          if(owner){
            const ownerKey=fullDigest(owner.accountOwner),base=p.data.coverBase;
            rejectedCoverKey=fullDigest([ownerKey,currentHumanSource,p.data.task,base]);
            const rejected=Object.values(rec.pipelines).find(other=>other.kind==='produce'
              &&other.data.lastError?.code==='TASK_EXECUTION_UNTRUSTED'&&other.data.lastError.retryable===false
              &&(other.data.rejectedCoverKey===rejectedCoverKey||other.data.args?.coverOnly===true
                &&other.data.humanSource===currentHumanSource&&sameIdentity(other.data.task,p.data.task)
                &&other.steps.some(s=>s.name==='video_cards'&&s.stage==='render'&&s.state==='FAILED'
                  &&s.toolOutcome==='RETURNED'&&s.code==='TASK_EXECUTION_UNTRUSTED'
                  &&s.renderInput?.ownerKey===ownerKey&&s.renderInput.humanSource===currentHumanSource
                  &&s.renderInput.request?.action==='repair'&&s.renderInput.request.coverRevision!==undefined
                  &&s.renderInput.request.workId===base.workId&&s.renderInput.request.version===base.version)));
            if(rejected){p.data.rejectedCoverKey=rejectedCoverKey;return attention(sid,rec,p,rejected.data.lastError);}
          }
        }
        const changes={...(a.title===undefined||a.title===baseTitles?.title?{}:{title:a.title}),...(a.coverSubtitle===undefined||a.coverSubtitle===baseTitles?.subtitle?{}:{subtitle:fitGeneratedCoverSubtitle(a.coverSubtitle)}),
          ...(a.coverFrameSeconds===undefined?{}:{frameSeconds:a.coverFrameSeconds}),...(a.platformCopy===undefined?{}:{platformCopy:structuredClone(a.platformCopy)})};
        const r=await step(exec,sid,rec,p,'render','video_cards',{request:{action:'repair',ownerEpoch:epoch,...p.data.coverBase,
          operationId:'cover-'+digest([sid,p.id,p.data.coverBase])+(p.data.unknownRetryAttempt?'-retry-'+p.data.unknownRetryAttempt:''),coverRevision:changes,
          ...(missingTargets===undefined&&a.covers===undefined?{}:{targets:(missingTargets??a.covers).map(c=>({kind:'cover',...c}))}),
          ...(a.coverDraftRefs===undefined?{}:{draftRefs:a.coverDraftRefs}),
          ...(a.outputDirectory===undefined?{}:{outputDirectory:a.outputDirectory})}});
        if(!r.ok){
          if(rejectedCoverKey&&r.code==='TASK_EXECUTION_UNTRUSTED')p.data.rejectedCoverKey=rejectedCoverKey;
          return attention(sid,rec,p,r);
        }
        adoptRender(p,r.value.result??r.value);p.data.workId=p.data.coverBase.workId;save(sid,rec);
      }
      const files=await step(exec,sid,rec,p,'cover-files','video_cards',{request:{action:'files',ownerEpoch:epoch,workId:p.data.workId,version:p.data.version}});
      if(!files.ok)return attention(sid,rec,p,files);
      const videos=(files.value.files??[]).filter(file=>file.kind==='video');
      if(videos.length!==1)return attention(sid,rec,p,{code:'COVER_VIDEO_LINK_UNAVAILABLE',message:'新封面已保留，原视频关联尚未确认；未重新剪辑。'});
      adoptCoverVideo(p,videos[0]);
      finish(sid,rec,p,'DONE');
      if(a.platforms?.length&&p.data.manifestPath)return {...await publishFlow({platforms:a.platforms,manifestPath:p.data.manifestPath,
        ...(args.publicationModes?{publicationModes:args.publicationModes}:{})},exec,{via:'produce_video',production:p}),produced:producedOf(p)};
      return reply(p,copyOnly?'平台文案已更新，沿用原成片和封面。':'新封面已关联原成片，视频未重新制作，旧版本保留。',{workId:p.data.workId,version:p.data.version,video:p.data.video,cover:p.data.cover,manifestPath:p.data.manifestPath,
        ...(a.platforms?.length?{publication:'NOT_SUBMITTED',reason:'当前封面版本缺少发布清单'}:{})});
    }
    if (a.coverDraftRefs !== undefined) return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'封面样式修订需要原作品绑定，未创建新成片。'});
    if (unfinished(p, 'render').length && !done(p, 'render')) {
      const adopted = await adoptIfAdvanced(exec, sid, rec, p, epoch, p.data.baseline);
      if (adopted) return a.platforms?.length ? { ...await publishFlow({ platforms: a.platforms, manifestPath: p.data.manifestPath, ...(args.publicationModes ? { publicationModes: args.publicationModes } : {}) }, exec, { via: 'produce_video', production: p }), produced: producedOf(p) } : adopted;
      if (LOCAL_PROCESSING_FAILURES.has(p.data.lastError?.code) && p.data.lastError.retryable === false) return attention(sid, rec, p, p.data.lastError);
      return attentionUnknown(sid, rec, p, 'render');
    }
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false) return attention(sid, rec, p, p.data.lastError);
    // Reuse only a request with no known content change. A changed title against
    // the recorded completed request is a revision; an empty retrieval stays read-only.
    const plain = !a.coverOnly && a.redoOfVersion === undefined && !a.subtitleFixes && !a.trim && revision.reason === 'no_revision_pointer';
    if (plain && !done(p, 'render') && !unfinished(p, 'render').length) {
      const ex = existingWork(rec, a, settings, p);
      if (ex) {
        const manifestPath = ex.manifestPath ?? (a.platforms?.length ? await manifestOfVersion(exec, sid, rec, ex.version) : null);
        if (!manifestPath && a.platforms?.length) return attention(sid, rec, p, { code: 'MANIFEST_BINDING_UNAVAILABLE', message: '当前任务已有作品，但原发布清单绑定暂不可用；未重新剪辑。' });
        if (!ex.video) {
          const listed = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'list', ownerEpoch: epoch } });
          if (!listed.ok) return attention(sid, rec, p, listed);
          const card = await selectCard(exec, sid, rec, p, epoch, listed.value, settings.currentTask);
          if (card) {
            const detail = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'detail', ownerEpoch: epoch, workId: card.workId, version: ex.version } });
            if (!detail.ok) return attention(sid, rec, p, detail);
            ex.video = (detail.value.files ?? []).find(file => file.kind === 'video')?.path ?? null;
            if (!ex.video) {
              const files = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'files', ownerEpoch: epoch, workId: card.workId, version: ex.version } });
              if (!files.ok) return attention(sid, rec, p, files);
              const video = (files.value.files ?? []).find(file => file.kind === 'video');
              ex.video = video?.downloadUrl ?? video?.path ?? null;
              if (video) p.data.deliveryFile = video;
            }
            p.data.workId = card.workId;
          }
        }
        if (!ex.video && !manifestPath) return attention(sid, rec, p, { code: 'WORK_VIDEO_UNAVAILABLE', message: '作品记录已保留，暂未读到可用视频文件。' });
        {
          // A read-only retrieval must retain the matching version's edit context for the next partial revision.
          const priorTask = previous?.data.task;
          if (previous?.data.version === ex.version && (!priorTask || priorTask.taskId === settings.currentTask?.taskId && priorTask.sessionId === settings.currentTask?.sessionId)) {
            for (const field of ['source', 'sourcePlan', 'sourceTracks', 'title', 'coverSubtitle', 'coverFrameSeconds', 'covers'])
              p.data[field] = structuredClone(previous.data[field] ?? previous.data.args?.[field]);
          }
          Object.assign(p.data, { version: ex.version, manifestPath, video: ex.video ?? null, adopted: ex.from });
          finish(sid, rec, p, 'DONE');
          const note = `本任务已有成片 v${ex.version}，已取回原版本。`;
          if (a.platforms?.length) {
            const res = await publishFlow({ platforms: a.platforms, manifestPath, ...(args.publicationModes ? { publicationModes: args.publicationModes } : {}) }, exec, { via: 'produce_video', production: p });
            return { ...res, produced: { version: ex.version, video: ex.video ?? null, adopted: true, note } };
          }
          return reply(p, note, { version: ex.version, video: ex.video ?? null, manifestPath, adopted: true });
        }
      }
    }
    let renderedNow = false;
    if (!done(p, 'render')) {
      // 3. Task (ensureTask is idempotent for the current task).
      let task = settings.currentTask ?? null;
      if (!task) { const t = await step(exec, sid, rec, p, 'task', 'video_settings', { request: { action: 'ensureTask', ownerEpoch: epoch } }); if (!t.ok) return attention(sid, rec, p, t); task = t.value.currentTask ?? t.value.task; }
      p.data.task = task;
      // 4. Source identity (the render refuses a changed source).
      const source = p.data.source ?? a.source ?? (a.sourcePlan?.mode==='concat'?a.sourcePlan.clips[0].path:undefined) ?? previous?.data.source ?? previous?.data.args?.source;
      if (!source) {
        if (unfinished(p, 'render').length || unfinished(p, 'revise').length) return attentionUnknown(sid, rec, p, p.stage);
        p.stage = 'source';
        return attention(sid, rec, p, { code: 'SOURCE_REQUIRED', message: '原任务缺少已绑定素材路径，无法继续制作。',
          field: 'source', execution: { state: 'NOT_STARTED' } });
      }
      const previousCover = a.sourcePlan === undefined ? previous : undefined;
      if (!Object.hasOwn(p.data, 'covers')) p.data.covers = structuredClone(effectiveEditRequest(a,previousCover?.data.covers??previousCover?.data.args?.covers).covers);
      const covers = p.data.covers;
      const title = p.data.title ?? a.title ?? previousCover?.data.title ?? previousCover?.data.args?.title;
      // New ordinary edits analyze their actual source before deriving absent
      // copy. Original arguments and saved styles remain unchanged.
      const materialCoverAnalysis=covers.length>0&&!a.coverOnly&&!a.subtitleOnly&&!a.trim&&!sourceCopy
        &&!a.subtitleCues&&!a.subtitleTracks&&!a.subtitleFile&&!a.subtitleFixes
        &&(typeof title!=='string'||!title.trim()||a.coverSubtitle===undefined||a.coverFrameSeconds===undefined);
      if(covers.length&&(typeof title!=='string'||!title.trim())&&!materialCoverAnalysis){
        p.stage='cover-title';
        return attention(sid,rec,p,{code:'COVER_TITLE_REQUIRED',message:'原素材文案分析未完成，保留原请求和封面要求。',execution:{state:'NOT_STARTED'}});
      }
      // Preserve the effective title across partial revisions without rewriting recorded arguments.
      p.data.title = title ?? '';
      for (const field of ['coverSubtitle', 'coverFrameSeconds']) if (!Object.hasOwn(p.data, field)) {
        const proposal = field === 'coverSubtitle' ? fitGeneratedCoverSubtitle(a[field]) : a[field];
        p.data[field] = covers.length ? proposal ?? previousCover?.data[field] ?? previousCover?.data.args?.[field] ?? null : null;
      }
      p.data.source = source;
      if (!Object.hasOwn(p.data, 'sourceTracks')) p.data.sourceTracks = structuredClone(a.sourceTracks ?? previous?.data.sourceTracks ?? previous?.data.args?.sourceTracks ?? null);
      const h = await step(exec, sid, rec, p, 'hash', 'baishang_local_exec', { source_hash: { path: source } });
      const sha = String(h.value?.stdout ?? '').trim().split(/\s+/)[0];
      if (!h.ok || !/^[0-9a-f]{64}$/.test(sha)) return attention(sid, rec, p, h.ok ? { code: 'SOURCE_HASH_UNAVAILABLE', message: '无法读取素材，请确认路径。' } : h);
      if(exec.localRevisionParent){
        const prior=exec.localRevisionParent;
        const originalSha=prior.data.selectionContext?.sourceSha256??prior.steps.findLast(step=>step.renderInput?.request?.source)?.renderInput.request.source.sha256;
        if(originalSha&&sha!==originalSha)return attention(sid,rec,p,{code:'SOURCE_CHANGED',message:'所选任务的原素材摘要已变化。'});
        exec.checkLocalRevision();
      }
      if (p.data.generatedSourceBase && sha !== p.data.generatedSourceBase.sha256)
        return attention(sid,rec,p,{code:'SOURCE_CHANGED',message:'原生成源片摘要已变化。'});
      // C14-3 (review): a per-source task composes later from its own sources; never inherit an earlier task's composition.
      if (p.data.multiSourcePaths && !p.data.multiSource) p.data.sourcePlan = null;
      else if (!Object.hasOwn(p.data,'sourcePlan')) p.data.sourcePlan=structuredClone(a.sourcePlan??previous?.data.sourcePlan??null);
      let sourcePlan;
      if(p.data.sourcePlan){
        const clips=[];
        for(const [index,clip]of p.data.sourcePlan.clips.entries()){
          const checked=await step(exec,sid,rec,p,'composition-source-'+index,'baishang_local_exec',{source_hash:{path:clip.path}});
          const sha256=String(checked.value?.stdout??'').trim().split(/\s+/)[0];
          if(!checked.ok||!/^[0-9a-f]{64}$/.test(sha256))return attention(sid,rec,p,checked.ok?{code:'SOURCE_HASH_UNAVAILABLE',message:'无法读取拼接素材。'}:checked);
          clips.push({source:{path:clip.path,sha256},startSeconds:clip.startSeconds,endSeconds:clip.endSeconds,...(clip.atSeconds===undefined?{}:{atSeconds:clip.atSeconds}),...(clip.sourceTracks?{sourceTracks:clip.sourceTracks}:{})});
        }
        sourcePlan={mode:p.data.sourcePlan.mode,clips};save(sid,rec);
      }
      // 5. Optional subtitle size for this version (task-scoped draft; defaults untouched).
      const draftRefs = [];
      const content = { ...(a.platformCopy!==undefined?{platformCopy:structuredClone(a.platformCopy)}:{}), title: p.data.title, ...(p.data.coverSubtitle != null ? {subtitle:p.data.coverSubtitle} : {}), ...(a.subtitleTracks ? {subtitleCues:subtitleTrackCues(a.subtitleTracks)} : a.subtitleCues ? {subtitleCues:a.subtitleCues} : {}) };
      if (a.subtitleFile) {
        const hash = await step(exec, sid, rec, p, 'subtitle-file', 'baishang_local_exec', {source_hash:{path:a.subtitleFile}});
        const sha256 = String(hash.value?.stdout ?? '').trim().split(/\s+/)[0];
        if (!hash.ok || !/^[0-9a-f]{64}$/.test(sha256)) return attention(sid, rec, p, hash.ok ? {code:'SOURCE_HASH_UNAVAILABLE',message:'无法读取字幕文件。'} : hash);
        content.subtitleFile = {path:a.subtitleFile,sha256};
      }
      const draftRef = draft => ({ draftId: draft.draftId, version: draft.version });
      const subtitleTarget = { kind: 'subtitle', ...(a.subtitleRatio ? { ratio: a.subtitleRatio } : {}) };
      if (a.subtitleFontPx || a.subtitleFontId !== undefined || a.subtitleMaxLines !== undefined) {
        const od = await step(exec, sid, rec, p, 'draft', 'video_settings', { request: { action: 'openDraft', ownerEpoch: epoch, target: subtitleTarget, scope: 'task', task } });
        if (!od.ok) return attention(sid, rec, p, od);
        const pd = await step(exec, sid, rec, p, 'draft', 'video_settings', { request: { action: 'patchDraft', ownerEpoch: epoch, ref: draftRef(od.value.draft), patch: { ...(a.subtitleFontPx ? {fontSizePx:a.subtitleFontPx}:{}), ...(a.subtitleFontId !== undefined ? {fontId:a.subtitleFontId}:{}), ...(a.subtitleMaxLines !== undefined ? {maxLines:a.subtitleMaxLines}:{}) } } });
        if (!pd.ok) return attention(sid, rec, p, pd);
        draftRefs.push(draftRef(pd.value.draft));
      }
      let {editing}=effectiveEditRequest(a);
      if (a.backgroundMusic) {
        const hash = await step(exec, sid, rec, p, 'music-hash', 'baishang_local_exec', {source_hash:{path:a.backgroundMusic.path}});
        const sha256 = String(hash.value?.stdout ?? '').trim().split(/\s+/)[0];
        if (!hash.ok || !/^[0-9a-f]{64}$/.test(sha256)) return attention(sid, rec, p, hash.ok ? {code:'SOURCE_HASH_UNAVAILABLE',message:'无法读取配乐文件。'} : hash);
        const bound = await step(exec, sid, rec, p, 'music-bind', 'video_settings', {request:{action:'bindAudioSource',ownerEpoch:epoch,sessionId:task.sessionId,source:{path:a.backgroundMusic.path,sha256}}});
        if (!bound.ok) return attention(sid, rec, p, bound);
        if (!bound.value?.source?.sourceId || bound.value.source.kind !== 'audio' || bound.value.source.sha256 !== sha256)
          return attention(sid, rec, p, {code:'SOURCE_BINDING_UNVERIFIED',message:'配乐绑定回执不完整，未开始制作。'});
        editing = {...editing,audio:{...editing?.audio,music:{mode:'selected',sourceId:bound.value.source.sourceId,volume:a.backgroundMusic.volume ?? .3}}};
      }
      if (editing) {
        const od = await step(exec, sid, rec, p, 'draft', 'video_settings', { request: { action: 'openDraft', ownerEpoch: epoch, target: { kind: 'editing' }, scope: 'task', task } });
        if (!od.ok) return attention(sid, rec, p, od);
        const pd = await step(exec, sid, rec, p, 'draft', 'video_settings', { request: { action: 'patchDraft', ownerEpoch: epoch, ref: draftRef(od.value.draft), patch: editing } });
        if (!pd.ok) return attention(sid, rec, p, pd);
        draftRefs.push(draftRef(pd.value.draft));
      }
      const targets = a.coverOnly ? covers.map(c => ({ kind: 'cover', ...c })) : [...(a.subtitleOnly && !editing ? [] : [{ kind: 'editing' }]), ...(!subtitles ? [] : [subtitleTarget]), ...covers.map(c => ({ kind: 'cover', ...c }))];
      if (!targets.length) return fail('NOTHING_TO_RENDER', '已关闭所有封面，没有需要生成的内容。', 'covers');
      // §08/§14: 显式继承的编辑父版不得被后续的基线回写覆盖成生成源版本。
      if (!(revision.inherits && editBaseVersion !== null)) p.data.baseline = baseline;
      save(sid, rec);
      const drift = await assertEditBaseline(exec, sid, rec, p);
      if (drift) return attention(sid, rec, p, drift, { retryable: false, note: '原任务保留；按当前设置制作请发起明确的新版本（newVersion=true）。' });
      const reviewDialogue = subtitles && !a.coverOnly && !a.subtitleOnly && !a.trim && !a.subtitleCues && !a.subtitleTracks && !a.subtitleFile && !a.subtitleFixes && !a.editing?.selection;
      const needsPlatformCopy=(a.platforms??[]).some(platform=>!content.platformCopy?.[platform]);
      const selectionGoal = a.selectionGoal ?? (reviewDialogue || materialCoverAnalysis || needsPlatformCopy ? '阅读当前素材全部转写并查看实际画面，保留原素材完整内容；按原话校对和语义分句，仅应用已确认纠正。按当前素材拟定缺少的封面主标题和副标题、选择实际帧，保留明确指定文案与保存样式；可见文字按已确认规则处理，不编造内容；有发布平台时按最终保留内容逐平台拟定独立标题与正文，填入 selectionPlan.platformCopy，保留用户明确文案。' : undefined);
      const renderRequest = { action: 'render', operationId: 'produce-' + digest([sid,p.id,task]) + (p.data.unknownRetryAttempt ? '-retry-' + p.data.unknownRetryAttempt : ''), ownerEpoch: epoch, task, targets, content, source: { path: source, sha256: sha, ...(p.data.coverFrameSeconds != null ? {frameSeconds:p.data.coverFrameSeconds} : {}) }, ...(sourcePlan ? {sourcePlan} : {}), ...(p.data.sourceTracks ? {sourceTracks:p.data.sourceTracks} : {}), ...(p.data.redoOfVersion !== null ? { redoOfVersion: p.data.redoOfVersion } : {}), ...(draftRefs.length ? { draftRefs } : {}), ...(a.outputDirectory !== undefined ? { outputDirectory: a.outputDirectory } : {}), ...(a.asrLanguage !== undefined ? {asrLanguage:a.asrLanguage} : {}), ...(selectionGoal!==undefined?{selectionGoal}:{}), ...(reviewDialogue?{dialogueReview:true}:{}), ...(a.trim ? {clip:{startSeconds:a.trim.start_ms/1000,endSeconds:(a.trim.start_ms+a.trim.duration_ms)/1000}} : {}) };
      // C14-3: several sources of a 人设 edit: the same request, prepared once per source (multi-source.mjs).
      if (p.data.multiSourcePaths && !p.data.multiSource && renderRequest.selectionGoal !== undefined && !sourcePlan) return startMulti(exec, sid, rec, p, epoch, renderRequest);
      let r = await step(exec, sid, rec, p, 'render', 'video_settings_render', { request: renderRequest });
      // One local recovery within the original request, only after a fresh Host
      // observation proves the failed writer stopped and explicitly allows retry.
      if(!r.ok){const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch,r);if(recovered)return recovered;}
      if (!r.ok) return attention(sid, rec, p, r);
      if(r.value?.action==='selectionPrepared'){finish(sid,rec,p,'RUNNING');return selectionReply(p,r.value.selection);}
      adoptRender(p, r.value);
      renderedNow = true; p.data.freshManifest = p.data.manifestPath;
      finish(sid, rec, p, a.platforms?.length ? 'RUNNING' : 'DONE');
    }
    if (a.platforms?.length) {
      // A manifest this pipeline has just rendered cannot have a platform intent yet: no status read needed first.
      const res = await publishFlow({ platforms: a.platforms, manifestPath: p.data.manifestPath, ...(args.publicationModes ? { publicationModes: args.publicationModes } : {}) }, exec, { via: 'produce_video', production: p, fresh: renderedNow || p.data.freshManifest === p.data.manifestPath });
      finish(sid, rec, p, 'DONE'); return { ...res, produced: producedOf(p) };
    }
    finish(sid, rec, p, 'DONE');
    return reply(p, a.coverOnly ? '已出封面（未剪辑、未加字幕），未发布。' : /\.lrf$/i.test(p.data.source ?? '') ? '已按所选LRF代理素材出片（代理清晰度），旧版本保留；未发布。' : '已出片，旧版本保留；未发布。', { version: p.data.version, video: p.data.video, cover: p.data.cover, manifestPath: p.data.manifestPath, checks: p.data.checks });
  }
  /**
   * The current task's existing version, if any, for a plain produce_video (FOLLOWUP-C-5):
   * 1. this session's Host record: a produced version from the same source (a different source is a new edit);
   * 2. the record's versions (delivery cards), when no produce pipeline is recorded;
   * 3. the editing Host itself: video_settings read shows the current work's latest version (no Host record, e.g.
   *    after a restart from an older build or a lost record).
   */
  function existingWork(rec, a, readValue, self) {
    const produced = Object.values(rec.pipelines ?? {}).filter(x => x !== self && x.kind === 'produce' && x.data.version && (!x.data.task || x.data.task.taskId === rec.identity?.taskId));
    if (produced.length) {
      const same = produced.filter(x => !a.source || (x.data.source ?? x.data.args?.source) === a.source).sort((x, y) => (x.data.version ?? 0) - (y.data.version ?? 0)).at(-1);
      return same ? { version: same.data.version, manifestPath: same.data.manifestPath, video: same.data.video, from: 'host-record' } : null;
    }
    const v = versions(rec).at(-1);
    if (v?.version && (!v.source || !a.source || v.source === a.source)) return { version: v.version, manifestPath: v.manifestPath, video: v.video, from: 'host-record' };
    const latest = readValue?.currentWork?.latestVersion;
    if (Number.isInteger(latest) && latest >= 1) return { version: latest, manifestPath: null, from: 'video-settings' };
    return null;
  }
  function deliveredCovers(receipt) {
    if (receipt?.schema_version !== 'baishang-video-settings-render.v1' || receipt.facts?.stage !== 'LOCAL_RENDER_COMPLETED'
      || !receipt.facts.checks?.includes('ARTIFACT_FILES_VERIFIED')) return [];
    return (receipt.artifacts ?? []).filter(a => a.kind === 'cover' && PLATFORMS.includes(a.platform)
      && ['vertical','horizontal'].includes(a.orientation) && /^[a-f0-9]{64}$/.test(a.sha256));
  }

  async function unchangedCoverDelivery(exec,sid,rec,p,epoch,targets) {
    const a=p.data.args,base=p.data.coverBase,task=p.data.task;
    const works=ctx.get('videoWorks');
    if (!works?.getBoundExecution || task?.sessionId !== exec.agent.session.header.id) return null;
    // A task selector returns the private receipt with an authority that can be rechecked after file verification.
    let bound;
    try { bound=await works.getBoundExecution(task,base.version,{sessionId:task.sessionId},exec.signal); }
    catch (error) {
      if (['WORK_NOT_FOUND','VERSION_NOT_FOUND','EXECUTION_BINDING_AMBIGUOUS'].includes(error.code)) return null;
      throw error;
    }
    const receipt=bound?.receipt, original=bound?.snapshot;
    if (!bound?.authority?.assertCurrent || bound.status!=='COMPLETED' || !sameIdentity(bound.task,task)
      || bound.reservation.workId!==base.workId || bound.reservation.version!==base.version
      || !receipt || receipt.work_id!==base.workId || receipt.version!==base.version || receipt.operation_id!==bound.reservation.operationId
      || receipt.session_id!==task.sessionId || receipt.task_id!==task.taskId
      || !original?.content || original.content.editedCover || original.coverSource || original.reusedCovers
      || a.title!==undefined && a.title!==original.content.title || a.coverSubtitle!==undefined && a.coverSubtitle!==original.content.subtitle) return null;
    const covers=deliveredCovers(receipt);
    // With no draft override, repair inherits these exact per-target styles. Subset and changed targets still create revisions.
    if (!targets.length || targets.length!==covers.length || targets.some(t=>!original.styles?.covers?.[t.platform]?.[t.orientation]
      || !original.targets?.some(o=>o.kind==='cover' && o.platform===t.platform && o.orientation===t.orientation)
      || covers.filter(c=>c.platform===t.platform && c.orientation===t.orientation).length!==1)
      || new Set(targets.map(t=>t.platform+'/'+t.orientation)).size!==targets.length) return null;
    const frame=receipt.editing?.cleanCoverFrame,selection=frame?.selection;
    const clean=receipt.artifacts.find(f=>f.role==='clean-cover-frame' && f.kind==='preview' && f.sha256===frame?.sha256
      && f.parentSha256===receipt.editing?.source?.sha256);
    if (!clean || !selection || !Number.isSafeInteger(frame.outputFrame) || frame.outputFrame<0
      || selection.outputFrame!==frame.outputFrame || selection.sourceFrame!==frame.sourceFrame
      || selection.sourceSha256!==clean.parentSha256) return null;
    if (a.coverFrameSeconds!==undefined) {
      // The installed renderer selects ceil(t * output fps - 1e-8) on the original edited timeline.
      const rate=receipt.editing.qc?.technical?.frameRate;
      if (!/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(rate??'') || receipt.artifacts.some(f=>f.role==='edited-master')) return null;
      const [n,d=1]=rate.split('/').map(Number);
      if (Math.ceil(a.coverFrameSeconds*(n/d)-1e-8)!==frame.outputFrame) return null;
    }
    const manifest=receipt.manifest_path && resolve(receipt.output_root,receipt.manifest_path);
    if (!manifest || !/^[a-f0-9]{64}$/.test(receipt.manifest_sha256??'')) return null;
    const checked=await step(exec,sid,rec,p,'cover-files','video_cards',{request:{action:'files',ownerEpoch:epoch,...base}});
    if (!checked.ok) return attention(sid,rec,p,checked);
    const files=checked.value?.files??[],videos=receipt.artifacts.filter(f=>f.kind==='video');
    if (videos.length!==1 || ![...covers,clean,videos[0]].every(f=>
      files.some(file=>file.absolutePath===resolve(receipt.output_root,f.path) && file.sha256===f.sha256))) return null;
    try { if (manifestDigest(manifest)!==receipt.manifest_sha256) return null; }
    catch (error) { if (error.code==='ENOENT') return null; throw error; }
    await bound.authority.assertCurrent();exec.signal?.throwIfAborted();bound.authority.check();
    adoptRender(p,receipt);
    finish(sid,rec,p,'DONE');
    return reply(p,'原版本已交付要求的全部封面，已核对成片、封面文件和清单，沿用该版本。',{
      ...producedOf(p),workId:base.workId,manifestPath:manifest,reused:true});
  }
  function adoptCoverVideo(p,video) {
    p.data.video=video.downloadUrl;p.data.videoSha256=video.sha256;p.data.deliveryFile=video;
    if(p.data.manifestPath&&/^[a-f0-9]{64}$/.test(p.data.manifestSha256??'')&&/^[a-f0-9]{64}$/.test(p.data.videoSha256??'')
      &&p.data.adoptedOutput?.manifestSha256===p.data.manifestSha256&&manifestDigest(p.data.manifestPath)===p.data.manifestSha256)
      p.data.freshManifest=p.data.manifestPath;
  }
  function recoveredCoverVideo(p,hash) {
    const d=p.data,a=d.adoptedOutput,video=d.deliveryFile;
    const recovered=p.steps.findLast(s=>s.stage==='commit-recovery');
    const original=p.steps.findLast(s=>s.stage==='render'&&s.operationId===a?.operationId);
    if(!a?.task||d.args?.coverOnly!==true||d.stop||d.stepsPruned||d.freshManifest!=null||d.videoSha256!=null
      ||video?.kind!=='video'||!/^[a-f0-9]{64}$/.test(video.sha256??'')||!isAbsolute(video.absolutePath??'')
      ||recovered?.state!=='DONE'||recovered.toolOutcome!=='RETURNED'||recovered.operationId!==a?.operationId
      ||original?.code!=='RENDER_COMMIT_UNKNOWN'||original.toolOutcome!=='RETURNED'
      ||original.renderInput?.request?.action!=='repair'||!original.renderInput.request.coverRevision
      ||original.renderInput.request.workId!==d.workId)return false;
    const bytes=readText(d.manifestPath),m=parse(String(bytes));
    return createHash('sha256').update(bytes).digest('hex')===hash
      &&m?.schema_version==='baishang-video-settings-manifest.v1'&&m.work_id===a.workId&&m.version===a.version
      &&m.session_id===a.task.sessionId&&m.task_id===a.task.taskId&&m.operation_id===a.operationId&&m.request_sha256===a.requestSha256
      &&m.video?.sha256===video.sha256&&typeof m.video.path==='string'
      &&resolve(dirname(d.manifestPath),m.video.path)===video.absolutePath;
  }
  async function verifiedLocalRevision(exec,rec,p,request,receipt) {
    const source=p.data.generatedSourceBase,base=p.data.coverBase,owner=currentOwner();
    const works=serviceIdentity(ctx.get('videoWorks')),session=exec.agent.session;
    const check=()=>{
      exec.signal?.throwIfAborted();owner?.assertCurrent();
      if(!owner||exec.agent.session!==session||settingsHash(owner.accountOwner)!==snapshotOf(rec,p).ownerKey
        ||settingsHash(session.header.accountOwner)!==settingsHash(owner.accountOwner)
        ||serviceIdentity(ctx.get('videoWorks'))!==works||records.get(sidOf(exec)).pipelines?.[p.id]!==p||p.data.stop?.requestedAt)
        throw bindingError('TASK_EXECUTION_UNTRUSTED');
    };
    check();
    const coverOnly=request?.action==='repair';
    if(!source||!base||base.workId!==source.workId||!sameIdentity(p.data.task,source.task)
      ||(coverOnly?request.workId!==base.workId||request.version!==base.version:
        !sameIdentity(request?.task,source.task)||request.redoOfVersion!==base.version||request.source?.sha256!==source.sha256)
      ||!works?.readDeliveryCard||receipt?.schema_version!=='baishang-video-settings-render.v1'
      ||receipt.session_id!==source.task.sessionId||receipt.task_id!==source.task.taskId||receipt.work_id!==base.workId
      ||receipt.operation_id!==request.operationId||receipt.redo_of_version!==base.version||!Number.isSafeInteger(receipt.version)
      ||receipt.version<=base.version||receipt.manifest_path!=='manifest.json'||!/^[a-f0-9]{64}$/.test(receipt.manifest_sha256??''))return false;
    try{
      const card=await works.readDeliveryCard({accountKey:settingsHash(owner.accountOwner),taskId:source.task.taskId,
        workId:base.workId,version:receipt.version},{signal:exec.signal});
      check();
      const input=card?.snapshot?.ingest?.originalSource===undefined?card?.snapshot?.source:card.snapshot.ingest.originalSource;
      return card?.status==='COMPLETED'&&card.workId===base.workId&&card.sessionId===source.task.sessionId&&card.taskId===source.task.taskId
        &&card.version===receipt.version&&card.operationId===request.operationId&&card.video&&card.missing.length===0
        &&(coverOnly||input?.sha256===source.sha256)&&settingsHash(card.receipt)===settingsHash(receipt)
        &&manifestDigest(join(card.receipt.output_root,card.receipt.manifest_path))===receipt.manifest_sha256;
    }catch(error){
      check();
      if(['MEMBER_CHANGED','MEMBERSHIP_LOGIN_REQUIRED','TASK_NOT_OWNED','SESSION_NOT_OWNED','WORK_NOT_GRANTED','INVALID_AUTHORITY','TASK_EXECUTION_UNTRUSTED'].includes(error.code))throw error;
      return false;
    }
  }
  function adoptRender(p, v) {
    const arts = Array.isArray(v?.artifacts) ? v.artifacts : [];
    p.data.deliveredCovers=deliveredCovers(v).map(({platform,orientation})=>({platform,orientation}));
    const absolute = path => path ? (isAbsolute(path) ? path : join(v.output_root, path)) : null;
    Object.assign(p.data, { version: v?.version ?? v?.work?.version ?? null, workId: v?.work_id ?? v?.work?.workId ?? null, output_root: v?.output_root ?? null,
      adoptedOutput:{task:{sessionId:v?.session_id??p.data.task?.sessionId??p.data.postprocess?.sourceBinding?.task?.sessionId,taskId:v?.task_id??p.data.task?.taskId},
        workId:v?.work_id??null,version:v?.version??null,operationId:v?.operation_id??null,
        requestSha256:v?.request_sha256??null,manifestSha256:v?.manifest_sha256??null},
      video: absolute((arts.find(x => x.kind === 'video' && /final/.test(String(x.role ?? ''))) ?? arts.find(x => x.kind === 'video'))?.path),
      videoSha256: (arts.find(x => x.kind === 'video' && /final/.test(String(x.role ?? ''))) ?? arts.find(x => x.kind === 'video'))?.sha256 ?? null,
      cover: absolute(arts.find(x => x.kind === 'cover')?.path), coverSha256: arts.find(x => x.kind === 'cover')?.sha256 ?? null,
      subtitles: arts.filter(x => ['subtitle','transcript'].includes(x.kind)).map(x => ({ path: absolute(x.path), sha256: x.sha256 ?? null, kind: x.kind })),
      manifestPath: absolute(v?.manifest_path ?? arts.find(x => /publish-manifest/.test(String(x.note ?? x.path ?? '')))?.path), manifestSha256: v?.manifest_sha256 ?? null,
      checks: (v?.checks ?? []).map(c => `${c.name}:${c.status}`).join(' ') });
    // The note belongs to this rendered video, including when an older version is adopted.
    delete p.data.subtitleCoverage;
    const inferred = v?.editing?.integratedSubtitle?.scriptInferred;
    if (inferred) p.data.subtitleCoverage = { scriptInferred: inferred };
    const coverage = arts.find(item => item.kind === 'receipt' && item.role === 'subtitle-coverage');
    if (coverage) {
      const reportPath = absolute(coverage.path);
      try {
        const bytes = readText(reportPath);
        const report = JSON.parse(String(bytes));
        if (createHash('sha256').update(bytes).digest('hex') === coverage.sha256 &&
            report?.schema === 'subtitle-coverage-report.v1' && report.outputVideoSha256 === p.data.videoSha256) {
          const { coverageRatio, verdict, scriptInferred } = report;
          p.data.subtitleCoverage = { coverageRatio, verdict, scriptInferred, reportPath };
        }
      } catch (error) {
        p.data.subtitleCoverage = { reportPath, readError: error.code ?? 'REPORT_UNAVAILABLE' };
      }
    }
  }
  function retainPostprocessSource(p) {
    p.data.postprocess.sourceOutput??={version:p.data.version??null,workId:p.data.workId??null,manifestPath:p.data.manifestPath??null};
  }
  /** After an interrupted render/revise: if the work now has a newer version than before, adopt it (no second render). */
  async function adoptIfAdvanced(exec, sid, rec, p, epoch, baseline) {
    const list = await step(exec, sid, rec, p, 'verify', 'video_cards', { request: { action: 'list', ownerEpoch: epoch } });
    const card = await selectCard(exec, sid, rec, p, epoch, list.value, p.data.task);
    if (!card || !(card.latestVersion > (baseline ?? 0))) return null;
    const det = await step(exec, sid, rec, p, 'verify', 'video_cards', { request: { action: 'detail', ownerEpoch: epoch, workId: card.workId, version: card.latestVersion } });
    if (!det.ok) return null;
    const detail = det.value.work ?? det.value;
    const started = p.steps.findLast(step => ['STARTED','UNKNOWN'].includes(step.state) && ['render','revise'].includes(step.stage));
    const operationId = started?.operationId ?? started?.callId;
    if (!operationId || detail.snapshot?.operationId && detail.snapshot.operationId !== operationId) return null;
    const receipt = await recordedRender(exec, rec, card.latestVersion, card.workId, operationId);
    if (!receipt) return null;
    if(rec.pipelines?.[p.data.parentPipeline]?.kind==='seedance'&&p.data.generatedSourceBase
      &&!await verifiedLocalRevision(exec,rec,p,started.renderInput?.request,receipt))return null;
    started.state = 'APPLIED_VERIFIED';
    adoptRender(p, receipt);
    finish(sid, rec, p, 'DONE');
    return reply(p, '上次中断前已经出片，已核对并沿用该版本，未重复出片。', { version: p.data.version, video: p.data.video, manifestPath: p.data.manifestPath });
  }

  // ------------------------------------------------------------------ seedance_generate
  // Only consume locator facts from the current controlled prepare result; they confer no authority.
  function rememberPreparation(p,receipt) {
    if(typeof receipt?.durable_job_id!=='string'||!Number.isSafeInteger(receipt.durable_revision)
        ||typeof receipt.task_id!=='string'||typeof receipt.version!=='string')
      return {code:'PREPARATION_PERSISTENCE_REQUIRED',message:'未取得原持久任务定位。'};
    if(p.data.durableJobId&&p.data.durableJobId!==receipt.durable_job_id)
      return {code:'PREPARATION_PERSISTENCE_DRIFT',message:'原任务定位不一致，不能改为另一个请求。'};
    Object.assign(p.data,{taskId:receipt.task_id,version:receipt.version,durableJobId:receipt.durable_job_id,durableRevision:receipt.durable_revision,jobSha256:receipt.job_sha256??null,jobDigest:receipt.job_digest??null});
    return null;
  }
  const completedVideo=p=>reply(p,'原视频已生成并取回。',{video:p.data.video,jobPath:p.data.jobPath,...(p.data.postprocess?{postprocess:postprocessView(p)}:{})});
  async function seedance(args,exec) {
    const sid=sidOf(exec),rec=records.get(sid);
    if(args.mode==='status'){
      if(Object.keys(args).some(k=>!['mode','characters'].includes(k)))return fail('SEEDANCE_STATUS_ARGUMENTS','状态查询只接受角色名称。','mode');
      const names=seedanceCharacters(args.characters,{directoryRead:true}),p=pipe(rec,'seedance-status',digest(names));save(sid,rec);
      const states=await characterStates(exec,sid,rec,p,names);if(!states.ok)return attention(sid,rec,p,states);
      finish(sid,rec,p,'DONE');return reply(p,states.unmatched.length?'已读取匹配角色的人设；部分查询名称未匹配，请按本地目录中的真实名称或已存别名核对，不能据此认定已命中角色不存在。':'已读取本地角色配置状态。',{scope:'LOCAL_CONFIGURATION_ONLY',providerVerified:false,characters:states.value,lookup:{status:names.length?(states.unmatched.length?(states.value.length?'PARTIAL':'NO_MATCH'):'MATCHED'):'DIRECTORY',unmatched:states.unmatched}});
    }
    if(args.mode==='postprocess'){
      if(Object.keys(args).some(k=>!['mode','jobId','expectedAttempt','outputDirectory'].includes(k)))return fail('SEEDANCE_POSTPROCESS_ARGUMENTS','本地后期只接受原 jobId、expectedAttempt 和保存目录。','mode');
      return retryPostprocess(args,exec,sid,rec);
    }
    if(args.outputDirectory!==undefined)return fail('SEEDANCE_POSTPROCESS_ARGUMENTS','保存目录仅用于本地后期。','outputDirectory');
    if(args.jobPath){
      const batch=Object.values(rec.pipelines??{}).find(p=>p.kind==='seedance'&&p.data.batch?.items.some(item=>item.jobPath===args.jobPath));
      if(batch)return generationBatch(exec,sid,rec,batch,'read');
      const p=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.jobPath===args.jobPath)??pipe(rec,'seedance','collect-'+digest(args.jobPath));
      p.data.jobPath=args.jobPath;save(sid,rec);return collect(exec,sid,rec,p,p.data);
    }
    const regeneration=regenerationCalls.get(sid);
    if(regeneration&&exec.callId!==regeneration.callId)throw bindingError('RUN_REPORT_BINDING_INVALID');
    const intent=args.mode==='quote'?null:readArkTaskIntent(exec,createArkSessionAuthority(ctx,config.workspace));
    const fields=['characters','prompt','dialogue','duration_seconds','topic','cover','platformCopy','count','model','resolution','ratio','generate_audio','presentation','references','task_type','output_format','watermark','return_last_frame'];
    const specification=a=>Object.fromEntries(fields.filter(k=>Object.hasOwn(a,k)).map(k=>[k,a[k]]));
    // Each verified schedule delivery is its own request: the same arguments on another occurrence start a new job,
    // while a retry, restart or continuation of one occurrence carries the same trusted source (plan context
    // included) and resumes its own. The occurrence comes from the delivery the Host verified, never from arguments.
    const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
    const scheduled=human.planContext?.kind==='schedule';
    const distinct=scheduled||intent?.mode==='generate'&&requestsAnotherGeneration(human.requirements?.text??human.rawText);
    const humanSource=humanRequestSource(exec);
    // A scheduled occurrence or an explicit new order has its own human-source pin. Replaying it keeps that pin.
    const ownOccurrence=x=>!distinct||x.data.humanSource===humanSource;
    const spec=specification(args);let key=distinct?digest([spec,humanSource]):digest(spec);
    const refusedBeforeAdmission=p=>{
      const attempts=p.steps.filter(s=>s.stage==='execute');
      return attempts.length>0&&attempts.every(s=>s.state==='FAILED'&&s.code==='TASK_INTENT_UNCLEAR')
        &&!p.steps.some(s=>s.stage==='authorize');
    };
    const matches=Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'&&isDeepStrictEqual(specification(x.data.args??{}),spec)
      &&ownOccurrence(x));
    // JSON key order and later human messages do not make a new request.
    // Prefer any possibly dispatched original over an unsubmitted duplicate.
    let p=Object.keys(spec).length
      ?matches.find(x=>(x.data.submissionAttempted||x.steps.some(s=>s.stage==='execute'||s.stage==='authorize'))&&!refusedBeforeAdmission(x))??matches[0]
      :latest(rec,'seedance',x=>x.status!=='SUPERSEDED'&&ownOccurrence(x));
    if(originalCalls.has(sid)){p=rec.pipelines[originalCalls.get(sid).selected.pipelineId];originalCalls.get(sid).check(rec,p);}
    if(regeneration){p=rec.pipelines[regeneration.pipelineId];if(!p||p.data.args&& !isDeepStrictEqual(p.data.args,args))throw bindingError('RUN_REPORT_BINDING_INVALID');}
    while(p?.data?.supersededBy&&rec.pipelines?.[p.data.supersededBy]&&ownOccurrence(rec.pipelines[p.data.supersededBy]))p=rec.pipelines[p.data.supersededBy];
    const original=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.humanSource===humanSource);
    // R18 (livefix r1): a field the member named in their own words belongs to the request. A field the saved
    // default owns is not compared: the agent's argument for it (a previous run's spec) is not the request.
    const humanText=human.requirements?.text??human.rawText;
    const humanOwns=read=>{try{return read(humanText);}catch{return undefined;}};
    const humanSpecification={model:humanOwns(text=>resolveHumanGenerationModel(text,undefined)),
      resolution:resolveHumanGenerationResolution(humanText),ratio:resolveHumanGenerationRatio(humanText),
      duration_seconds:humanOwns(text=>resolveHumanGenerationDuration(text,undefined))};
    const DEFAULT_OWNED_FIELDS=['model','resolution','ratio','duration_seconds'];
    // A field the member's own words own is never contradicted by the agent's argument.
    const contradictsHuman=values=>{
      const given=specification(values??{});
      for(const field of DEFAULT_OWNED_FIELDS){
        const explicit=humanSpecification[field];
        if(explicit===undefined)continue;
        if(given[field]!==undefined&&given[field]!==explicit)return true;
      }
      return false;
    };
    // Everything the saved default does not own is the request itself: the roles, the story and the prompt.
    const sameRequest=(left,right)=>{
      const strip=value=>{const copy={...specification(value??{})};for(const field of DEFAULT_OWNED_FIELDS)delete copy[field];return copy;};
      return isDeepStrictEqual(strip(left),strip(right));
    };
    // A preparation that was refused before anything was sent may be prepared again along the original task with
    // the member's saved defaults. An executed, authorized, submitted or unknown outcome is never prepared again.
    const repreparable=target=>{
      const prepares=target.steps.filter(s=>s.stage==='prepare');
      if(!prepares.length||prepares.at(-1).state!=='FAILED'||prepares.some(s=>s.state==='STARTED'))return false;
      if(target.steps.some(s=>s.stage==='execute'||s.stage==='authorize'))return false;
      if(target.data.submissionAttempted||target.data.jobPath||target.data.supersededBy)return false;
      return !/UNKNOWN|UNCERTAIN/i.test(String(target.data.lastError?.code??prepares.at(-1).code??''));
    };
    if(!regeneration&&original&&original!==p){
      // A difference the member's own words do not own is a different request and stays refused. A difference the
      // saved default owns is prepared again along the original task, and only while nothing was sent.
      if(!sameRequest(original.data.args??{},args)||contradictsHuman(args)||!repreparable(original))
        return {...fail('GENERATION_REQUEST_CHANGED','当前用户请求已有原生成流程；不能更换角色、时长、模型或提示词另做诊断生成。请按原流程处理已有错误。','taskSource'),pipeline:original.id};
      // The original task is prepared again; its roles, story and prompt stay unchanged.
      p=original;delete p.data.lastError;p.status='RUNNING';save(sid,rec);
    }
    if(intent&&intent.mode!=='generate'){
      if(intent.mode==='quote')return fail('TASK_READ_ONLY','本次只询价，请使用报价模式。','mode');
      if(Object.values(rec.pipelines??{}).some(row=>row.data.stop?.requestedAt&&row.data.humanSource===humanSource))
        return fail('TASK_STOPPED','原任务已停止。');
      if(intent.mode==='none'&&p?.status==='DONE'&&!p.data.batch&&Object.keys(spec).length)
        return completedVideo(p);
      const message=intent.mode==='hold'?'本次未要求立即执行生成，未提交。'
        :intent.mode==='status'?'本次只查看原任务，请查询原任务状态。':'当前消息没有直接要求生成视频。';
      return fail('PIPELINE_SOURCE_MISMATCH',message,'prompt');
    }
    // C11-2: a generation stopped by a settings change sent nothing; a new human request for it is a new task (new snapshot,
    // new preparation). The stopped one is kept and marked SUPERSEDED.
    // C14-2: a stale card plan (WORK_PLAN_CHANGED) is checked before the paid step, so nothing was sent; a task whose
    // earlier execute was refused before admission (TASK_INTENT_UNCLEAR) is in the same state. The new task prepares
    // again from that work's card plan (planWorkId).
    let carriedPlanWorkId=null;
    if(p&&p.status==='NEEDS_ATTENTION'&&(DRIFT_CODES.has(p.data.lastError?.code)||p.data.planStale===true)&&p.data.humanSource!==humanSource
        &&(!p.data.submissionAttempted||(p.data.planStale===true||p.data.lastError?.code==='WORK_PLAN_CHANGED')&&refusedBeforeAdmission(p))){
      carriedPlanWorkId=typeof p.data.planWorkId==='string'?p.data.planWorkId:null;
      const next=digest([key,humanSource]);p.status='SUPERSEDED';p.data.supersededBy='seedance:'+next;save(sid,rec);
      key=next;p=rec.pipelines?.['seedance:'+next];
      if(p&&carriedPlanWorkId&&p.data.planWorkId===undefined){p.data.planWorkId=carriedPlanWorkId;save(sid,rec);}
    }
    if(p)key=p.id.slice('seedance:'.length);
    // C14-2 (review): 「按新方案生成」 with other arguments than the stopped task still means that work's card plan.
    // The carry-over takes another request's stopped card plan; a scheduled occurrence never takes another day's.
    if(!p&&!carriedPlanWorkId&&args.mode!=='status'&&!scheduled){
      const stale=Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'&&x.status==='NEEDS_ATTENTION'&&x.data.planStale===true&&!x.data.supersededBy
        &&x.data.humanSource!==humanSource&&typeof x.data.planWorkId==='string').sort((x,y)=>String(x.updatedAt).localeCompare(String(y.updatedAt))).at(-1);
      if(stale){carriedPlanWorkId=stale.data.planWorkId;stale.status='SUPERSEDED';stale.data.supersededBy='seedance:'+key;save(sid,rec);}
    }
    if(!p){compileSeedanceInput(args,'seedance-'+key);p=pipe(rec,'seedance',key);p.data.args=structuredClone(args);p.data.humanSource=humanSource;p.data.settingsSnapshot='PENDING';
      if(carriedPlanWorkId)p.data.planWorkId=carriedPlanWorkId;save(sid,rec);}
    const mode=args.mode??p.data.mode??'generate';p.data.mode=mode;
    if(regeneration&&!p.data.regenerationReady){
      const refused=await readinessGate(exec,sid,rec,p,{pipeline:'generation',snapshot:snapshotOf(rec,p),roles:seedanceCharacters(p.data.args.characters)});
      if(refused)return refused;
      p.data.regenerationReady=true;save(sid,rec);
    }
    if(p.data.batch) return generationBatch(exec,sid,rec,p,mode);
    if(p.status==='DONE')return completedVideo(p);
    // C11-2: capture once, at this task's first call; C11-7: readiness before anything is prepared or sent.
    {const ref=settingsRefOf(sid,rec,p);if(!ref.ok)return attention(sid,rec,p,ref,{retryable:false});}
    if(p.data.settingsSnapshot==='PENDING'&&!p.data.submissionAttempted&&!p.data.jobPath){
      let names;try{names=seedanceCharacters((p.data.args??args).characters);}catch{names=[];}
      const captured=await captureSettings(exec,sid,rec,p,{capturedBy:'seedance_generate',roleNames:names,planWorkId:p.data.planWorkId});
      if(!captured.ok)return attention(sid,rec,p,captured,{retryable:captured.code!=='TASK_NOT_OWNED'});
      const refused=await readinessGate(exec,sid,rec,p,{pipeline:'generation',snapshot:captured.snapshot,roles:names});
      if(refused)return refused;
    }
    if(p.data.submissionAttempted||done(p,'execute')||unfinished(p,'execute').length||done(p,'authorize')||unfinished(p,'authorize').length){
      const intentRefused=refusedBeforeAdmission(p)&&mode==='generate';
      if(!intentRefused||!p.data.durableJobId)return collect(exec,sid,rec,p,p.data);
      const status=await step(exec,sid,rec,p,'status','ark_generation_status',{jobId:p.data.durableJobId});
      if(!status.ok)return attention(sid,rec,p,status);
      if(status.value?.durableJobId!==p.data.durableJobId)return attention(sid,rec,p,{code:'GENERATION_STATUS_INVALID',message:'原持久任务状态不匹配，未继续提交。'});
      if(status.value.phase!=='READY'||status.value.revision!==p.data.durableRevision)return collect(exec,sid,rec,p,p.data);
      // The original execute tool still revalidates intent, owner, frozen input,
      // durable admission and single-dispatch state; never clear past attempts.
    }
    if(!p.data.jobPath){
      let prepared,prepareArgs;
      if(p.data.preparationPath){
        prepared=await step(exec,sid,rec,p,'freeze','ark_generation_prepare',{preparationPath:p.data.preparationPath});
      }else{
        const fromCard=cardPlanArgs(snapshotOf(rec,p),p.data.args??args);
        if(fromCard&&!fromCard.ok)return attention(sid,rec,p,fromCard,{retryable:false,note:'未准备、未提交生成、未付费。'});
        const a=fromCard?.args??p.data.args??args,input=compileSeedanceInput(a,'seedance-'+key),dir='ark-prompts/'+p.id.replace(/[^a-z0-9]/gi,'-');
        const bindings=ctx.get('videoSettingsBindings'),owner=bindings?.captureGenerationOwner?.();
        if(!owner||typeof bindings.assertContentReadPath!=='function')return attention(sid,rec,p,{code:'MEMBERSHIP_LOGIN_REQUIRED',message:'无法核对当前账号。'});
        const checkInputOwner=()=>{
          originalCalls.get(sid)?.check(rec,p);
          exec.signal?.throwIfAborted();owner.assertCurrent();
          const session=ctx.sessions.get(exec.agent.session.id);
          if(!session||session.header?.accountOwner?.memberId!==owner.accountOwner.memberId||
              session.header?.accountOwner?.platformOrigin!==owner.accountOwner.platformOrigin)throw bindingError('TASK_NOT_OWNED');
        };
        checkInputOwner();
        const files=[['prompt-v2.txt',input.prompt],['dialogue-draft.json',JSON.stringify(input.dialogue,null,2)+'\n']]
          .map(([name,text])=>({path:config.workspace+'/'+dir+'/'+name,text}));
        try{
          // Check both inputs before creating either. Existing inputs are never rewritten.
          for(const file of files){
            bindings.assertContentReadPath(file.path,{allowMissing:true});
            try{
              if(!readFileSync(file.path).equals(Buffer.from(file.text)))return attention(sid,rec,p,{code:'PROMPT_INPUT_CHANGED',message:'原输入文件已有修改，已保留，请核对后继续。'});
            }catch(error){if(error.code!=='ENOENT')throw error;file.missing=true;}
            if(file.missing)bindings.assertContentReadPath(file.path,{write:true,allowMissing:true});
          }
        }catch{return attention(sid,rec,p,{code:'PROMPT_WRITE_FAILED',message:'输入文件不可读取或创建。'});}
        for(const file of files.filter(file=>file.missing)){
          checkInputOwner();
          try{
            bindings.assertContentReadPath(file.path,{write:true,allowMissing:true});
            if(typeof writeFile!=='function')throw new Error('writer unavailable');
            await writeFile(file.path,file.text,{flag:'wx'});
          }catch{return attention(sid,rec,p,{code:'PROMPT_WRITE_FAILED',message:'输入文件创建失败，已有文件已保留。'});}
        }
        checkInputOwner();
        const cover = a.cover?.subtitle === undefined ? a.cover : {...a.cover,subtitle:fitGeneratedCoverSubtitle(a.cover.subtitle)};
        const selection=seedanceSelection(a);
        // R18 (livefix r1): the employee's own model, resolution and ratio never override the member's saved
        // configuration; only what the member wrote down in their own words does. A video-card plan carries its
        // own saved values and keeps them.
        if(!fromCard)for(const key of ['model','resolution','ratio'])delete selection[key];
        prepareArgs={selection,topic:a.topic??'',...(cover===undefined?{}:{cover}),...(a.platformCopy===undefined?{}:{platformCopy:a.platformCopy}),
          basePromptPath:'workspace:'+dir+'/prompt-v2.txt',dialoguePath:'workspace:'+dir+'/dialogue-draft.json'};
        // A preparation that was refused before anything was sent is prepared again with the member's saved
        // defaults: it needs its own operation, or the refused draft would be reused with the old specification.
        const refused=p.steps.filter(s=>s.stage==='prepare').at(-1);
        if(refused&&refused.state==='FAILED')delete p.data.prepareCallId;
        prepared=await step(exec,sid,rec,p,'prepare','ark_generation_prepare',prepareArgs);
      }
      if(!prepared.ok)return attention(sid,rec,p,prepared);
      const error=rememberPreparation(p,prepared.value);if(error)return attention(sid,rec,p,error,{retryable:false});
      if(prepared.value.status!=='PREPARED_OFFLINE')return attention(sid,rec,p,{code:'PREPARE_INCOMPLETE',message:'原任务准备尚未完成。'});
      if(prepared.value.batch) {
        const {id,count,index}=prepared.value.batch;
        if(index!==1||!Number.isSafeInteger(count)||count<1||count>8||!/^[a-f0-9]{64}$/.test(id))
          return attention(sid,rec,p,{code:'GENERATION_BATCH_INVALID',message:'生成批次的原始标识不完整。'},{retryable:false});
        p.data.flashOriginal=true;
        if(count>1) {
          if(!prepareArgs) return attention(sid,rec,p,{code:'BATCH_ORIGINAL_INPUT_REQUIRED',message:'展开批次需要原准备输入。'});
          p.data.batch={id,count,prepareArgs,items:Array.from({length:count},(_,i)=>({index:i+1}))};
          p.data.batch.items[0]={...p.data.batch.items[0],...batchLocator(prepared.value)};
        }
      }
      Object.assign(p.data,{preparationPath:prepared.value.preparation_path,jobPath:prepared.value.job_path,quoteCard:prepared.value.quote_card??null,
        // R69 / UR-30: the plan's adaptations (preparation receipt, C §4.1) for the run report's filled.adaptations.
        ...(Array.isArray(prepared.value.adaptations)&&prepared.value.adaptations.length?{preparationAdaptations:structuredClone(prepared.value.adaptations)}:{})});save(sid,rec);
    }
    if(p.data.batch) return generationBatch(exec,sid,rec,p,mode);
    // C11-2 (A3): the frozen job used the snapshot's plan and roles, or nothing is sent.
    if(!p.data.submissionAttempted&&!p.data.inputsVerifiedAt&&snapshotOf(rec,p)){
      const drift=await assertGenerationInputs(exec,sid,rec,p);
      if(drift)return attention(sid,rec,p,drift,{retryable:drift.retryable===true,note:'原准备保留，未提交生成、未付费；按当前设置生成请发起新的生成请求。'});
      p.data.inputsVerifiedAt=now();save(sid,rec);
    }
    if(mode==='quote'){finish(sid,rec,p,'QUOTED');return reply(p,'费用估算仅供参考；未知金额保持未知。本次未提交生成。',{quoteCard:currentQuoteEstimate(p.data.quoteCard,clock())});}
    const refused=await generationDispatchCheck(exec,sid,rec,p,p.data);
    if(refused)return refused;
    // T5 maps the existing execute tool to T1 submitOriginal and derives intent from the real user task.
    p.data.submissionAttempted=true;save(sid,rec);
    const submitted=await step(exec,sid,rec,p,'execute','ark_generation_execute',{jobPath:p.data.jobPath});
    if(!submitted.ok)return attention(sid,rec,p,submitted,{retryable:false});
    return collect(exec,sid,rec,p,p.data);
  }
  async function generationDispatchCheck(exec,sid,rec,p,item) {
    // C14-2 (owner 19 Oct 03:39, editing before payment): a card plan saved after this preparation started means this
    // preparation is not submitted. Checked on every attempt, right before the paid step; every failure sends nothing.
    {const refused=await preSubmitPlanCheck(exec,sid,rec,p,item);if(refused)return refused;}
    // Preparation is local and free. Check its exact frozen postprocessing
    // needs immediately before the first provider dispatch; recovery above never
    // comes back through this admission or creates another request.
    if(ctx.get?.('baishangReadiness')?.requirementsVersion===1){
      let requirements,roles=[];
      try {
        const owner=currentOwner(),bindings=ctx.get('videoSettingsBindings');owner.assertCurrent();
        bindings.assertContentReadPath(resolve(config.workspace,item.jobPath));
        const frozen=readPreparationFile(config.workspace,item.jobPath,{json:true});
        if(frozen.sha256!==item.jobSha256||settingsHash(frozen.value)!==item.jobDigest)throw bindingError('SOURCE_CHANGED');
        const job=frozen.value,dialogue=job.locked_dialogue?readPreparationFile(dirname(frozen.sourcePath),job.locked_dialogue.path,{json:true}):null;
        if(dialogue&&dialogue.sha256!==job.locked_dialogue.sha256)throw bindingError('SOURCE_CHANGED');
        owner.assertCurrent();originalCalls.get(sid)?.check(rec,p);
        requirements=requiredGenerationCapabilities(job,dialogue?.value?.lines??[],snapshotOf(rec,p)?.edit);
        // The frozen job names exactly the roles this submission will carry. The pipeline-start gate runs once per
        // settings capture, so a retry after a blocked check must not reach the paid step with the roles unchecked.
        // A job that binds no role names none to check, exactly as before this gate read the job.
        roles=(characterBindings(job)??[]).map(character=>character?.character_name).filter(name=>typeof name==='string'&&name);
      } catch(error){return attention(sid,rec,p,{code:error.code??'TASK_READINESS_UNVERIFIED',message:'原生成后处理输入未核实，未提交生成。'},{retryable:false});}
      const refused=await readinessGate(exec,sid,rec,p,{pipeline:'generation',snapshot:snapshotOf(rec,p),requirements,roles});
      if(refused)return refused;
    }
    return null;
  }

  function batchLocator(v) {
    return {jobId:v.durable_job_id,taskId:v.task_id,workId:v.work_id,version:v.version,
      jobPath:v.job_path,jobSha256:v.job_sha256,jobDigest:v.job_digest};
  }

  function batchResult(p) {
    const {id,count,items}=p.data.batch;
    return {id,count,items:items.map(({index,jobId,taskId,workId,version,jobPath,receipt,error,submitted})=>({
      index,jobId:jobId??null,taskId:taskId??null,workId:workId??null,version:version??null,jobPath:jobPath??null,
      phase:receipt?.phase??(submitted?'UNKNOWN':jobId?'READY':'NOT_STARTED'),video:receipt?.video??null,
      providerTaskId:receipt?.lifecycle?.providerTaskId??null,submission:receipt?.submission??null,providerOutcome:receipt?.providerOutcome??'UNKNOWN',usage:receipt?.usage??null,usageCost:receipt?.usageCost??null,
      providerBill:receipt?.providerBill??'UNKNOWN',memberCharge:receipt?.memberCharge??'UNKNOWN',error:error??receipt?.code??null
    }))};
  }

  async function generationBatch(exec,sid,rec,p,mode) {
    const batch=p.data.batch, quote=currentQuoteEstimate(p.data.quoteCard,clock());
    if(mode==='quote') {
      const estimate=quote?.estimate, scale=v=>v==null?null:(BigInt(v)*BigInt(batch.count)).toString();
      const batchEstimate=estimate?{...estimate,minUnits:scale(estimate.minUnits),maxUnits:scale(estimate.maxUnits)}:null;
      if(!batch.items.some(item=>item.submitted))finish(sid,rec,p,'QUOTED');
      return reply(p,'已按条数核对本批估价；询价不派发任务。',{batch:batchResult(p),quoteCard:quote,batchEstimate});
    }
    for(const item of batch.items) {
      exec.signal?.throwIfAborted();
      if(item.receipt?.phase==='DELIVERED')continue;
      if(mode==='read'&&!item.submitted)continue;
      // A process may stop after saving the local marker, before enrollment. Only READY of this original
      // durable ID proves that the provider boundary has never been crossed. Status/read never submits.
      if (mode==='generate' && item.submitted && (!item.receipt || item.receipt.phase==='READY')) {
        const original=await step(exec,sid,rec,p,'status','ark_generation_status',{jobId:item.jobId},{batchIndex:item.index});
        if(original.ok){
          const status=projectGenerationStatus(original.value,{jobId:item.jobId});
          if(status.phase==='READY'&&!status.taskIdKnown&&!status.submission)item.submitted=false;
        }
      }
      if(!item.submitted) {
        const drift=await assertGenerationInputs(exec,sid,rec,p);
        if(drift){item.error=drift.code;break;}
        if(!item.jobId) {
          const prepared=await step(exec,sid,rec,p,'prepare','ark_generation_prepare',batch.prepareArgs,{batchIndex:item.index});
          const v=prepared.value;
          if(!prepared.ok || v?.status!=='PREPARED_OFFLINE'||v.batch?.id!==batch.id||v.batch.count!==batch.count||v.batch.index!==item.index
              || !v.durable_job_id||!v.work_id||!v.job_path||!v.job_digest||!v.job_sha256
              || batch.items.some(other=>other.jobId===v.durable_job_id)) {
            item.error=prepared.code??'GENERATION_BATCH_BINDING_DRIFT';break;
          }
          Object.assign(item,batchLocator(v));save(sid,rec);
        }
        const refused=await generationDispatchCheck(exec,sid,rec,p,{...item,durableJobId:item.jobId});
        if(refused){item.error=refused.error?.code??'GENERATION_DISPATCH_BLOCKED';break;}
        // Mark the exact operation before crossing the provider boundary. Recovery queries this locator.
        item.submitted=true;p.data.submissionAttempted=true;delete item.error;save(sid,rec);
        const sent=await step(exec,sid,rec,p,'execute','ark_generation_execute',{jobPath:item.jobPath},{batchIndex:item.index});
        if(!sent.ok)item.error=sent.code;
      }
      const read=await step(exec,sid,rec,p,'complete','ark_generation_complete',{jobPath:item.jobPath},{batchIndex:item.index});
      if(read.ok){
        const status=projectGenerationStatus(read.value,{jobId:item.jobId,taskId:item.taskId,workId:item.workId,version:item.version,jobPath:item.jobPath});
        item.receipt={...status,video:read.value.video?.path??null};
        if(status.phase!=='READY')delete item.error;
      }else item.error=read.code;
      save(sid,rec);
    }
    const result=batchResult(p);
    const terminal=result.items.every(item=>item.phase==='DELIVERED');
    const failed=result.items.some(item=>item.error||['FAILED','QC_FAILED','CANCELLED','SUBMISSION_UNCERTAIN','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(item.phase));
    finish(sid,rec,p,terminal?'DONE':failed?'NEEDS_ATTENTION':'RUNNING');
    return reply(p,'各条生成结果可按原任务及作品版本查看。',{batch:result});
  }
  // C14-2 review fixes: the stale state is remembered (planStale), a card-sourced task never goes on without the service,
  // the answer must name the card's work for a card-sourced task, and the card plan is read again just before paying.
  const PLAN_CHECK_TIMEOUT_MS = 10_000;
  const bounded = (exec, run) => {
    // One timer both aborts chat D's call and settles this one, so a check that never answers cannot hold the paid step.
    const timer = new AbortController(), timeout = Object.assign(new Error('timeout'), { code: 'WORK_PLAN_CHECK_TIMEOUT' });
    const t = setTimeout(() => timer.abort(timeout), PLAN_CHECK_TIMEOUT_MS); t.unref?.();
    const signal = exec.signal ? AbortSignal.any([exec.signal, timer.signal]) : timer.signal;
    const expired = new Promise((_, reject) => timer.signal.addEventListener('abort', () => reject(timeout), { once: true }));
    return Promise.race([Promise.resolve().then(() => run(signal)), expired]).finally(() => clearTimeout(t));
  };
  const cardSourced = (rec, p) => typeof p.data.planWorkId === 'string' || (() => { try { return snapshotOf(rec, p)?.generationPlan?.source === 'video-card'; } catch { return true; } })();
  function stalePlan(sid, rec, p, version) {
    p.data.planStale = true; save(sid, rec);
    const v = /^V?[1-9][0-9]*$/.test(String(version ?? '')) ? 'V' + String(version).replace(/^V/, '') : '本版本';
    return attention(sid, rec, p, { code: 'WORK_PLAN_CHANGED', field: 'generationPlan', message: `本作品的生成方案在 ${v} 准备之后已在视频卡片中修改；${v} 原来的准备未提交、未付费。` },
      { retryable: false, note: '说「按新方案生成」，会按视频卡片里的方案重新准备并重新报价。' });
  }
  async function preSubmitPlanCheck(exec, sid, rec, p, item=p.data) {
    const checkFailed = (code, message = '未能核对视频卡片里的生成方案；本次未提交生成、未付费。') =>
      attention(sid, rec, p, { code: /^[A-Z][A-Z0-9_]{2,63}$/.test(code ?? '') ? code : 'WORK_PLAN_CHECK_FAILED', field: 'generationPlan', message }, { retryable: true });
    if (p.data.planStale) return stalePlan(sid, rec, p, item.version);
    const works = planCheckService(), card = cardSourced(rec, p);
    if (!works) return card || planCheckSeen ? checkFailed('WORK_PLAN_CHECK_UNAVAILABLE', '视频卡片的方案核对暂不可用；本次未提交生成、未付费，稍后用同一请求再试。') : null;
    if (!item.durableJobId) return checkFailed('PREPARATION_PERSISTENCE_REQUIRED', '未取得原持久任务定位，无法核对视频卡片方案；本次未提交生成、未付费。');
    const caller = { sessionId: exec.agent?.session?.id ?? sid };
    let answer;
    try {
      answer = await bounded(exec, signal => works.assertPreparationPlanCurrent({ durableJobId: item.durableJobId,
        ...(typeof item.taskId === 'string' && typeof item.version === 'string' ? { taskId: item.taskId, version: item.version } : {}) }, caller, signal));
    } catch (error) {
      if (exec.signal?.aborted) throw error;
      if (error?.code === 'WORK_PLAN_CHANGED') { if (typeof error.workId === 'string') p.data.planWorkId = error.workId; return stalePlan(sid, rec, p, error.version); }
      return checkFailed(error?.code);
    }
    if (answer?.current !== true) return checkFailed('WORK_PLAN_CHECK_INVALID');
    if (!card) return null;
    // A task prepared from a card plan must be a version of that card's work, and the card plan must still be the one captured.
    const snap = snapshotOf(rec, p), workId = snap?.generationPlan?.workId ?? p.data.planWorkId;
    if (answer.matched !== true || answer.workId !== workId) return checkFailed('WORK_PLAN_WORK_MISMATCH', '本次准备未登记为该作品的新版本；本次未提交生成、未付费。');
    return await cardPlanUnchanged(exec, sid, rec, p, snap);
  }
  /** For a 视频卡片 snapshot: read the card plan again; `{ok:true, same}` or an error result (nothing sent either way). */
  async function readCardRevision(exec, sid, snap) {
    const g = snap?.generationPlan, works = ctx.get?.('videoWorks');
    const unavailable = code => ({ ok: false, code: /^[A-Z][A-Z0-9_]{2,63}$/.test(code ?? '') ? code : 'WORK_PLAN_UNAVAILABLE', field: 'generationPlan', message: '视频卡片的生成方案暂不可读；本次未提交生成、未付费。', retryable: true });
    if (typeof works?.workPlanSnapshot !== 'function') return unavailable();
    try { const ref = await bounded(exec, signal => works.workPlanSnapshot(g.workId, { sessionId: exec.agent?.session?.id ?? sid }, signal)); return { ok: true, same: ref?.revision === g.revision }; }
    catch (error) { if (exec.signal?.aborted) throw error; return unavailable(error?.code); }
  }
  async function cardPlanUnchanged(exec, sid, rec, p, snap) {
    if (snap?.generationPlan?.source !== 'video-card') return null;
    const read = await readCardRevision(exec, sid, snap);
    if (!read.ok) return attention(sid, rec, p, read, { retryable: true });
    return read.same ? null : stalePlan(sid, rec, p, p.data.version);
  }
  /**
   * C14-2: the agent's arguments with the selection fields of a 视频卡片 plan (chat D's work-plan v1): model, ratio,
   * resolution, duration, sound, watermark, last frame, format, task type, references, the roles, and the dialogue from
   * the plan's shots when it has any. The prompt and topic stay the sentence's. Null for any other task.
   */
  function cardPlanArgs(snapshot,args){
    const g=snapshot?.generationPlan;
    if(g?.source!=='video-card')return null;
    const plan=g.plan,out={...structuredClone(args)};
    const stop=(code,message)=>({ok:false,code,message});
    if(snapshot.unmatchedRoles.length)return stop('WORK_PLAN_ROLE_UNRESOLVED','视频卡片方案中的角色未在本会员角色目录中找到。');
    if (!plan.provider && g.defaultProvider) return stop('WORK_PLAN_PROVIDER_UNSUPPORTED','视频卡片方案没有选择模型配置，已保存的生成风格指定了配置。');
    out.characters=snapshot.roles.map(r=>r.name);
    if (plan.count!==undefined && args.count===undefined)out.count=plan.count;
    if(plan.provider?.model)out.model=plan.provider.model;else delete out.model;
    for(const [from,to]of [['ratio','ratio'],['resolution','resolution'],['generateAudio','generate_audio'],['format','output_format']])out[to]=structuredClone(plan[from]);
    // Optional fields keep the card's meaning when absent (as chat D's compileGenerationSettings reads them), never 视频剪辑's.
    out.watermark=plan.watermark??false;out.return_last_frame=plan.returnLastFrame??false;out.task_type=plan.taskType??'auto';
    if(plan.duration?.mode==='fixed'){
      if(!Number.isSafeInteger(plan.duration.seconds)||plan.duration.seconds<=0)return stop('WORK_PLAN_DURATION_UNSUPPORTED','视频卡片方案的时长不是整数秒。');
      out.duration_seconds=plan.duration.seconds;
    }else out.duration_seconds=-1;
    out.references=structuredClone(plan.references??[]);   // an empty card list means none, not 视频剪辑's defaults
    // Shots: only spoken lines the product can make (chat D's own readiness rules: voice 'video', the first role, sound on;
    // no per-shot references or timing). Anything else is refused, never flattened into dialogue.
    const shots=plan.shots??[],first=plan.roles?.[0]?.roleId,names=new Map(snapshot.roles.map(r=>[r.roleId,r.name]));
    for(const shot of shots){
      if(shot.voice==='none'&&!String(shot.text??'').trim())continue;
      if(shot.voice!=='video'||!shot.roleId||shot.roleId!==first||!plan.generateAudio||!names.has(shot.roleId)
          ||(shot.referenceSourceIds??[]).length||shot.durationSeconds!==null&&shot.durationSeconds!==undefined)
        return stop('WORK_PLAN_SHOTS_UNSUPPORTED','视频卡片方案里有本版本还不能生成的镜头设置（非主角色声线、旁白、逐镜头参考或时长）；未准备、未提交。');
    }
    if(shots.length)out.dialogue=shots.filter(s=>String(s.text??'').trim()).map(s=>({text:s.text,characterName:names.get(s.roleId)}));
    return {ok:true,args:out};
  }
  // ------------------------------------------------------------------ C14-3 several sources of one 人设 edit
  // Owner 19 Oct 05:45 item 2: each source is prepared (ingest + ASR) and read on its own, the model selects across them
  // with one parts plan, and one render composes only the kept ranges. Every source's checks stay those of a single
  // source; nothing is prepared twice, and an unanswered preparation is read back, never repeated blind.
  const clearSingle = p => { delete p.data.selectionContext; delete p.data.selectionPaging; };
  const pickSelection = sel => ({ operationId: sel.operationId, attemptId: sel.attemptId ?? null, transcriptSha256: sel.transcriptSha256 ?? null, task: sel.task ?? null });
  // The page the model is shown: the engine's whole selection page (words, source and WAV sha, task, durations …), minus the request.
  const pageOf = sel => { const { request, ...page } = sel; return page; };
  const validPage = sel => sel && (sel.nextOffset === null || Number.isSafeInteger(sel.nextOffset));
  const MULTI_NOTE = '各素材的转写分别准备：按 sources 逐个读完全部分页（selectionPage 传该素材的 operationId），再传一次 selectionPlan {operationId:planOperationId, reason, parts:[{operationId, attemptId, transcriptSha256, ranges, dialogue?}]}，parts 按成片时间线顺序，时间与词序号用各素材自身的。各发布平台的独立标题和正文放顶层 selectionPlan.platformCopy，依据最终保留内容拟定；不向用户重复索取文案。尚未渲染。';
  async function startMulti(exec, sid, rec, p, epoch, request) {
    p.data.multiSource = newMultiSource(p.data.multiSourcePaths, request.operationId);
    const { selectionGoal, ...rest } = request;
    p.data.multiSourceBase = structuredClone({ ...rest, selectionGoal });
    save(sid, rec);
    return prepareSources(exec, sid, rec, p, epoch);
  }
  async function prepareSources(exec, sid, rec, p, epoch) {
    const ms = p.data.multiSource, base = p.data.multiSourceBase;
    let shown = null;
    for (const clip of ms.clips) {
      if (clip.selection) continue;
      const pending = p.steps.some(x => x.stage === 'source-prepare' && x.operationId === clip.operationId && x.state === 'STARTED');
      if (pending) {
        const back = await step(exec, sid, rec, p, 'source-page', 'video_settings', { request: { action: 'readPreparation', ownerEpoch: epoch, task: base.task, operationId: clip.operationId, selectionOffset: 0 } }, { source: clip.index });
        clearSingle(p);
        const sel = back.ok ? back.value?.selection : null;
        if (!validPage(sel) || sel.operationId !== clip.operationId)
          return attention(sid, rec, p, { code: 'ASR_PREPARATION_UNKNOWN', message: `素材「${clip.name}」的转写准备在返回前中断，结果未知已保留；请查询原准备记录。` }, { retryable: true });
        for (const x of p.steps) if (x.stage === 'source-prepare' && x.operationId === clip.operationId && x.state === 'STARTED') x.state = 'PREPARED';
        clip.selection = pickSelection(sel); shown ??= { clip, sel };
        save(sid, rec); continue;
      }
      if (!clip.sha256) {
        const h = await step(exec, sid, rec, p, 'source-hash', 'baishang_local_exec', { source_hash: { path: clip.path } }, { source: clip.index });
        const sha = String(h.value?.stdout ?? '').trim().split(/\s+/)[0];
        if (!h.ok || !/^[0-9a-f]{64}$/.test(sha)) return attention(sid, rec, p, h.ok ? { code: 'SOURCE_HASH_UNAVAILABLE', message: `无法读取素材「${clip.name}」。` } : h);
        clip.sha256 = sha; save(sid, rec);
      }
      const drift = await assertEditBaseline(exec, sid, rec, p);
      if (drift) return attention(sid, rec, p, drift, { retryable: false, note: '原任务和已准备的转写保留；按当前设置制作请发起明确的新版本（newVersion=true）。' });
      const r = await step(exec, sid, rec, p, 'source-prepare', 'video_settings_render', { request: { ...base, operationId: clip.operationId, source: { path: clip.path, sha256: clip.sha256 } } }, { source: clip.index });
      clearSingle(p);
      if (!r.ok) return attention(sid, rec, p, r);
      const sel = r.value?.selection;
      if (r.value?.action !== 'selectionPrepared' || !validPage(sel) || sel.operationId !== clip.operationId)
        return attention(sid, rec, p, { code: 'SELECTION_PREPARATION_UNVERIFIED', message: `素材「${clip.name}」没有返回可核对的转写准备。` }, { retryable: false });
      clip.selection = pickSelection(sel); shown ??= { clip, sel };
      save(sid, rec);
    }
    // Only the page returned in this reply counts as read (one page: the first source prepared or read back here).
    if (shown) notePage(shown.clip, shown.sel, 0);
    ms.state = 'SELECTING'; finish(sid, rec, p, 'RUNNING');
    return reply(p, MULTI_NOTE, sourcesView(ms, shown && { operationId: shown.clip.operationId, offset: 0, page: pageOf(shown.sel) }));
  }
  async function continueMulti(args, exec, sid, rec, p, epoch) {
    const ms = p.data.multiSource, base = p.data.multiSourceBase;
    if (p.status === 'DONE') return reply(p, '这个版本已经产出，不重复出片。', { ...await existingProduction(exec,p), manifestPath: p.data.manifestPath });
    // A preparation whose answer never came is read back first (never prepared again blind); other stops stay stopped.
    const pendingPrepare = ms.clips.some(c => !c.selection && p.steps.some(x => x.stage === 'source-prepare' && x.operationId === c.operationId && x.state === 'STARTED'));
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false && !pendingPrepare) return attention(sid, rec, p, p.data.lastError);
    if (ms.clips.some(c => !c.selection)) return prepareSources(exec, sid, rec, p, epoch);
    if (args.selectionPage) {
      const clip = ms.clips.find(c => c.operationId === args.selectionPage.operationId);
      if (!clip) return fail('SELECTION_SOURCE_UNKNOWN', 'selectionPage.operationId 须为 sources 中某个素材的 operationId。', 'selectionPage');
      const pin=structuredClone(pickSelection(clip.selection));
      if(args.selectionPage.attemptId!==undefined&&args.selectionPage.attemptId!==pin.attemptId)return changedPage();
      const r = await step(exec, sid, rec, p, 'source-page', 'video_settings', { request: { action: 'readPreparation', ownerEpoch: epoch, task: base.task, operationId: clip.operationId, selectionOffset: args.selectionPage.offset } }, { source: clip.index });
      if (!r.ok) return attention(sid, rec, p, r, { retryable: true });
      const sel = r.value?.selection;
      if(!samePage(sel,pin)||!samePage(clip.selection,pin)||ms!==p.data.multiSource||!ms.clips.includes(clip)
        ||records.get(sid).pipelines?.[p.id]!==p||sel.offset!==undefined&&sel.offset!==args.selectionPage.offset)return changedPage();
      if (!validPage(sel))
        return attention(sid, rec, p, { code: 'SELECTION_PREPARATION_UNAVAILABLE', message: `素材「${clip.name}」的转写暂不可用或已变化，保留原任务。` });
      notePage(clip, sel, args.selectionPage.offset); save(sid, rec); finish(sid, rec, p, 'RUNNING');
      return reply(p, MULTI_NOTE, sourcesView(ms, { operationId: clip.operationId, offset: args.selectionPage.offset, page: pageOf(sel) }));
    }
    if (!args.selectionPlan) return reply(p, MULTI_NOTE, sourcesView(ms));
    const { operationId, ...plan } = args.selectionPlan;
    if (operationId !== ms.planOperationId) return fail('SELECTION_PLAN_INVALID', `多素材选段计划的 operationId 须为 planOperationId「${ms.planOperationId}」。`, 'selectionPlan');
    const prior=p.steps.findLast(s=>s.stage==='render'),saved=prior?.renderInput;
    const correction=ms.plan&&!sameIdentity(ms.plan,plan);
    if(correction){
      const owner=currentOwner();owner?.assertCurrent();
      const identities=value=>(value.parts??[]).map(({ranges,dialogue,...part})=>part);
      if(!owner||ms.state!=='SELECTING'||p.data.version||p.data.stop||p.data.stepsPruned
        ||prior?.state!=='FAILED'||prior.code!=='SELECTION_CROSSES_WORD'||prior.toolOutcome!=='RETURNED'
        ||prior.execution?.state!=='NOT_STARTED'||!saved||!prior.end
        ||prior.selectionRejection?.requestSha256!==saved.requestSha256
        ||saved.requestSha256!==fullDigest(saved.request)||saved.ownerKey!==fullDigest(owner.accountOwner)
        ||saved.humanSource!==p.data.humanSource||saved.settingsSha256!==(p.data.settingsSnapshot?.sha256??null)
        ||saved.request.operationId!==ms.planOperationId||!sameIdentity(saved.request.task,base.task)
        ||!sameIdentity(identities(ms.plan),identities(plan))
        ||p.steps.some(s=>s.stage==='render'&&s!==prior&&s.state!=='FAILED'))
        return fail('SELECTION_PLAN_CONFLICT','原计划未证明在合成前被拒；保留原任务，只读核对。','selectionPlan');
    }
    const platformCopy=plan.platformCopy??base.content?.platformCopy;
    if(plan.platformCopy!==undefined&&base.content?.platformCopy!==undefined&&!sameIdentity(plan.platformCopy,base.content.platformCopy))
      return fail('PLATFORM_COPY_CONFLICT','保留原请求的明确平台文案。','selectionPlan.platformCopy');
    if((p.data.args?.platforms??[]).some(platform=>!platformCopy?.[platform]))
      return fail('PLATFORM_COPY_REQUIRED','请根据已读素材与最终选段，在 selectionPlan.platformCopy 填齐原请求各平台的独立标题与正文。','selectionPlan.platformCopy');
    const built = buildComposition(ms, plan);
    if (!built.ok) return { ...fail(built.code, built.message, built.field), ...(built.nextOffset !== undefined ? { nextOffset: built.nextOffset, operationId: built.operationId } : {}) };
    if (unfinished(p, 'render').length) return attentionUnknown(sid, rec, p, 'render', '多素材合成');
    if (p.data.perSourceSelection !== true) return attention(sid, rec, p, { code: 'MULTI_SOURCE_UNSUPPORTED', message: '当前引擎不支持按素材选段合成；未出片。' }, { retryable: false });
    const drift = await assertEditBaseline(exec, sid, rec, p);
    if (drift) return attention(sid, rec, p, drift, { retryable: false, note: '原任务和转写保留；按当前设置制作请发起明确的新版本（newVersion=true）。' });
    if(correction)(ms.rejectedPlans??=[]).push({plan:structuredClone(ms.plan),callId:prior.callId,code:prior.code,at:prior.end});
    ms.plan = structuredClone(plan); save(sid, rec);
    const request = { ...base, ...(platformCopy!==undefined?{content:{...base.content,platformCopy:structuredClone(platformCopy)}}:{}), operationId: ms.planOperationId+(p.data.unknownRetryAttempt?'-retry-'+p.data.unknownRetryAttempt:''), source: built.sourcePlan.clips[0].source, sourcePlan: built.sourcePlan, selectionSources: built.selectionSources };
    const r = await step(exec, sid, rec, p, 'render', 'video_settings_render', { request });
    if (!r.ok) return attention(sid, rec, p, r, {retryable:r.code==='SELECTION_CROSSES_WORD'&&!!p.steps.at(-1)?.selectionRejection});
    if(r.value?.action==='selectionPrepared'){
      ms.state='COMPOSED';finish(sid,rec,p,'RUNNING');
      return selectionReply(p,r.value.selection);
    }
    if (r.value?.schema_version !== 'baishang-video-settings-render.v1') return attention(sid, rec, p, { code: 'SELECTION_RENDER_UNVERIFIED', message: '缺少正式制作回执。' });
    ms.state = 'RENDERED'; adoptRender(p, r.value); p.data.freshManifest = p.data.manifestPath;
    finish(sid, rec, p, p.data.args.platforms?.length ? 'RUNNING' : 'DONE');
    if (p.data.args.platforms?.length) {
      const res = await publishFlow({ platforms: p.data.args.platforms, manifestPath: p.data.manifestPath, ...(p.data.args.publicationModes ? { publicationModes: p.data.args.publicationModes } : {}) }, exec, { via: 'produce_video', production: p, fresh: true });
      finish(sid, rec, p, 'DONE'); return { ...res, produced: producedOf(p) };
    }
    return reply(p, '已按各素材的选段合成出片；内容质量待验收。', { version: p.data.version, video: p.data.video, manifestPath: p.data.manifestPath, semanticQC: 'UNVERIFIED' });
  }
  function personaSelectors(p){const r=p.data.personaRequest;return r?.selectors??(r?.selector?[r.selector]:[]);}
  /** C11-3: the persona of the roles this task named, from its snapshot (role-store public view, read once). */
  function personaFromSnapshot(snapshot){
    if(String(snapshot.sources.characters??'').startsWith('UNAVAILABLE'))return {ok:false,code:'CHARACTER_STATUS_UNAVAILABLE',message:'角色目录未返回可核验的结果。'};
    return {ok:true,unmatched:snapshot.unmatchedRoles,value:snapshot.roles.map(r=>({character_name:r.name,persona:{...(r.persona?{description:r.persona}:{}),
      ...(r.tags.length?{personalityTags:[...r.tags]}:{}),...(r.usageNotes?{usageNotes:r.usageNotes}:{})}}))};
  }
  async function characterStates(exec,sid,rec,p,names) {
    const unavailable=()=>({ok:false,code:'CHARACTER_STATUS_UNAVAILABLE',message:'角色目录未返回可核验的脱敏结果。'});
    const result=await step(exec,sid,rec,p,'character-status','ark_generation_character_status',{});
    if(!result.ok)return result;
    const v=result.value;
    if(v?.schema_version!=='baishang-character-directory.v1'||!/^[a-f0-9]{64}$/.test(v.catalog_revision??'')||!Array.isArray(v.characters))return unavailable();
    const directory=[];
    for(const row of v.characters){
      if(typeof row?.character_id!=='string'||!row.character_id.trim()||directory.some(r=>r.id===row.character_id)
        ||row.aliases!==undefined&&!Array.isArray(row.aliases))return unavailable();
      try{seedanceCharacters([row.character_name,...(row.aliases??[])]);}catch{return unavailable();}
      directory.push({id:row.character_id,name:row.character_name,aliases:row.aliases??[]});
    }
    const selected=new Set(),unmatched=[];
    if(!names.length)for(const role of directory)selected.add(role.id);
    for(const [index,name] of names.entries()){
      try{selected.add(matchCharacterSelector(directory,name).id);}
      catch(error){
        if(!['NOT_FOUND','AMBIGUOUS_CHARACTER'].includes(error?.code))return unavailable();
        // Exact stored names win; a persona suffix is a read intent only after no match.
        const personaName=name.normalize('NFKC').trim().replace(/(?:的)?人设$/u,'').trim();
        if(error.code==='NOT_FOUND'&&personaName&&personaName!==name.normalize('NFKC').trim()){
          try{selected.add(matchCharacterSelector(directory,personaName).id);continue;}
          catch(personaError){if(!['NOT_FOUND','AMBIGUOUS_CHARACTER'].includes(personaError?.code))return unavailable();error=personaError;}
        }
        unmatched.push({index,code:error.code});
      }
    }
    const states=[];
    for(const row of v.characters){
      const flags=['person_configured','ark_human_voice_configured','assets_ready'],readiness=row.readiness;
      if(flags.some(k=>typeof row[k]!=='boolean')||row.video_ready!==null||row.credential_configured!==null
        ||!(readiness?.state==='unknown'&&readiness.code==='GENERATION_READINESS_NOT_CHECKED'
          ||readiness?.state==='blocked'&&readiness.code==='ROLE_ASSETS_INCOMPLETE'))return unavailable();
      if(selected.has(row.character_id))states.push({character_name:row.character_name,catalog_revision:v.catalog_revision,...Object.fromEntries(flags.map(k=>[k,row[k]])),
        persona:characterPersona(row.persona),video_ready:null,credential_configured:null,readiness:{state:readiness.state,code:readiness.code}});
    }
    return {ok:true,value:states,unmatched};
  }

  function capacityWaitMessage(status) {
    const queue=status.lifecycle?.queue;
    return status.phase==='QUEUED'&&queue?.reason==='CAPACITY_FULL'&&!queue.blocked
      ?`原任务已排队（第 ${status.queuePosition??'未知'} 位），正在等待生成容量：${queue.active??'未知'} / ${queue.capacity??'未知'} 个任务占用中；尚未提交供应商。`:null;
  }

  // R69 / UR-02 (C §5, B's G-PAY): reading the original task is query-only. A transient failure of that read (429, 5xx,
  // timeout, network, a busy store) is read again with backoff; after the bound the job stays open for the next read and
  // is never ended for it. An unknown outcome keeps its query-only stop (attention's mustStop).
  const collectReadBackoff=(()=>{const v=config.preset?.collectReadRetry?.backoffMs;
    return Object.freeze(Array.isArray(v)&&v.length<=5&&v.every(x=>Number.isSafeInteger(x)&&x>=0&&x<=60000)?[...v]:[1000,4000,10000]);})();
  const TRANSIENT_READ=/RATE_LIMIT|TIMEOUT|TIMED_OUT|NETWORK|ECONN|ETIMEDOUT|EAI_AGAIN|BUSY|QUERY_UNAVAILABLE|PROVIDER_UNAVAILABLE|(^|_)(429|5\d\d)($|_)/;
  const transientRead=r=>!r.ok&&!/UNCERTAIN|UNKNOWN/.test(String(r.code))&&TRANSIENT_READ.test(String(r.code??''));
  async function collect(exec, sid, rec, p, d) {
    let postprocessCheck;
    try{postprocessCheck=postprocessAuthority(exec,rec,p);}catch(error){
      if(error.code!=='PIPELINE_SOURCE_MISMATCH')throw error;
    }
    const read = () => step(exec, sid, rec, p, 'complete', 'ark_generation_complete', { jobPath:d.jobPath,...(d.approvalPath?{approvalPath:d.approvalPath}:{}) });
    let c = await read();
    for (let attempt = 0; transientRead(c) && attempt < collectReadBackoff.length; attempt++) {
      await delay(collectReadBackoff[attempt], undefined, { signal: exec.signal });
      exec.signal?.throwIfAborted();originalCalls.get(sid)?.check(rec,p);
      c = await read();
    }
    if (!c.ok) return attention(sid, rec, p, c, { retryable: transientRead(c), note: '付费提交结果不明时只查询原任务，不会重复付费。' });
    const phase=c.value.phase ?? c.value.state ?? c.value.status;
    const generationStatus=projectGenerationStatus(c.value,{jobId:p.data.durableJobId,taskId:p.data.taskId,version:p.data.version,workId:p.data.workId,jobPath:d.jobPath});
    // R69 / UR-30: chat C's CostJob of this paid job, for the run report (no amount; O12-A).
    // Every branch below saves the record, so the job is kept with it.
    if(generationStatus.cost)p.data.costJob=structuredClone(generationStatus.cost);
    const delivered=p.data.quoteCard?.kind==='seedance_quote'?phase==='DELIVERED':['DELIVERED','COMPLETED','SUCCEEDED'].includes(phase);
    if (delivered) {
      // C11-5 (SR-03, D2): the generation is done once the source video is a playable card version. Subtitles and
      // cover are a separate post-process that makes a new version of the same work; its failure never fails the
      // generation and never sends a new Create.
      const sourceVideo=c.value.video?.path??null;
      const metadata={generationStatus,qc:c.value.qc,sourceQC:c.value.qc,sourceVideo};
      try{
        if(!postprocessCheck)throw bindingError('PIPELINE_SOURCE_MISMATCH');
        postprocessCheck();
      }catch(error){
        if(!['PIPELINE_SOURCE_MISMATCH','TASK_EXECUTION_CHANGED'].includes(error.code))throw error;
        return reply(p,'已读取原任务结果；当前指令未授权制作字幕封面，原结果和处理记录保留。用户明确要求继续原任务的字幕封面时，用 seedance_generate 的 mode=postprocess 并带原 jobId 承接，不要用 produce_video 处理该生成视频。',
          {...metadata,video:sourceVideo,workId:p.data.workId??null,postprocess:postprocessView(p)});
      }
      p.data.video??=sourceVideo;
      // A post-process recorded by build ≤ 80 ({status}) keeps what it may have done: never rendered blind as new.
      if(p.data.postprocess&&!p.data.postprocess.state&&p.data.postprocess.status){
        const old=p.data.postprocess,state={COMPLETED:'POSTPROCESSED',RUNNING:'POSTPROCESSING',FAILED:'POSTPROCESS_FAILED',NOT_REQUESTED:'POSTPROCESS_SKIPPED'}[old.status]??'POSTPROCESSING';
        p.data.postprocess={schemaVersion:1,durableJobId:p.data.durableJobId??c.value.durableJobId??null,state,sourceVersion:old.sourceVersion??null,
          version:state==='POSTPROCESSED'?(old.version??null):null,attempt:1,operationId:old.request?.operationId??null,
          error:state==='POSTPROCESS_FAILED'?{code:'GENERATION_POSTPROCESS_FAILED'}:null,canRetry:state==='POSTPROCESS_FAILED',legacy:true};
        save(sid,rec);
      }
      if(!p.data.postprocess?.state){
        p.data.postprocess={schemaVersion:1,durableJobId:p.data.durableJobId??c.value.durableJobId??null,state:'SOURCE_DELIVERED',
          sourceVersion:null,version:null,attempt:0,operationId:null,error:null,canRetry:false};
        save(sid,rec);
      }
      return runPostprocess(exec,sid,rec,p,metadata);
    }
    if (['FAILED','QC_FAILED','EXPIRED','CANCELLED'].includes(phase)) {
      const code=c.value.code??c.value.outcome_code??('GENERATION_'+phase);
      const message=code==='CREATE_REJECTED'
        ? '供应商拒绝了原请求。仅按 generationStatus.providerError 报告已保存的代码和字段；具体原因未返回时写未知，不推断提示词过长、对白过多或审核违规。本地 ready 和 HTTP 400 不能证明供应商素材可用、排除凭据问题或确定 Host 缺陷。不要求用户凭猜测改稿、降规格或另付费重试。未取得成片，费用仍以原记录为准。'
        : '原任务已停止或未通过提交、交付检查；不会自动重新提交。费用以原任务记录为准。';
      return {...attention(sid,rec,p,{code,message},{retryable:false}),generationStatus};
    }
    const messages={
      READY:'原任务准备已保存，尚未取得提交回执；供应商状态和费用仍未知。',
      WAITING_FOR_PAYMENT:'旧任务尚未提交，等待原请求状态恢复。',QUEUED:'原任务已排队，尚未提交供应商；需等待可用生成容量并通过当前准入检查。状态未变化表示尚无新的进展。',NEEDS_CONFIRMATION:'旧任务状态待恢复，普通生成不再要求额外确认。',
      SUBMITTING:'Host正在处理原任务提交。',GENERATING:'供应商正在生成原任务。',DOWNLOADING:'正在取回原任务文件。',
      QC:'正在检查原任务文件。',DELIVERY_PENDING:'原任务文件已保留，交付登记尚未完成。',
      SUBMISSION_UNCERTAIN:'原任务提交结果未知已保留；允许按原参数再次调用，新的提交与费用单独核验。',
      COLLECTION_STOPPED:'原任务已停止本地收集；这不代表供应商撤销、退款或没有扣费。供应商已记录结果见 generationStatus.providerOutcome，正式视频卡仍未完成。',COLLECTION_DEADLINE_REACHED:'原任务取回已达到时限，已有记录保留。'
    };
    // C-9: a queued job blocked past the 2-minute watchdog is reported with its reason, never as "will complete".
    const queue=generationStatus.lifecycle?.queue;
    const blocked=phase==='QUEUED'&&typeof queue?.blocked==='string';
    finish(sid,rec,p,blocked||['READY','COLLECTION_STOPPED','COLLECTION_DEADLINE_REACHED'].includes(phase)?'NEEDS_ATTENTION':'RUNNING');
    const message=blocked?`原任务排队超过 2 分钟仍未提交供应商（${queue.blocked}）。原任务和排队位置保留；没有供应商任务，也没有产生供应商费用的证据。按 generationStatus.lifecycle.queue 如实告知用户原因，不要说会自动完成，也不要新建生成请求。`
      :capacityWaitMessage(generationStatus)?capacityWaitMessage(generationStatus)
      :messages[phase]??'原任务状态待核实；不会重复提交。';
    return reply(p,p.status==='RUNNING'?message+' Host 会按原任务状态尝试推进；遇到阻断会保留原记录，成功交付以原会话正式视频卡为准。无需再发送“继续”，也不自动新建生成请求。':message,{generationStatus});
  }

  // ------------------------------------------------------------------ C11-5 post-process (SNAPSHOT-CONTRACT.md §3)
  const POSTPROCESS_TERMINAL=new Set(['POSTPROCESSED','POSTPROCESS_FAILED','POSTPROCESS_SKIPPED']);
  // R69 / UR-13 (chat E DESIGN.md §3.2): the subtitle-and-cover remake of a generated video is automatic and bounded. One
  // round is at most maxAttempts attempts (a render, or a retryPreparation, of the one original operation), each after a
  // read of that operation, with backoff between them; VIDEO_NOT_READY first waits (bounded) for the card to register the
  // delivered source. After the bound the reply reports; it never asks. A later explicit 「重新制作字幕封面」 starts one
  // new bounded round under the same operation. No generation tool runs after delivery (allowlist below).
  const POSTPROCESS_RETRYABLE=new Set(['VIDEO_NOT_READY','RENDER_TIMEOUT','PREPARATION_BUSY']);
  const POSTPROCESS_TOOLS=new Set(['video_settings','video_settings_render','video_cards']);
  const postprocessRetry=(()=>{
    const v=config.preset?.postprocessRetry??{},ms=x=>Number.isSafeInteger(x)&&x>=0&&x<=600000;
    return Object.freeze({maxAttempts:Number.isSafeInteger(v.maxAttempts)&&v.maxAttempts>=1&&v.maxAttempts<=5?v.maxAttempts:3,
      backoffMs:Object.freeze(Array.isArray(v.backoffMs)&&v.backoffMs.length&&v.backoffMs.every(ms)?[...v.backoffMs]:[2000,8000]),
      readyWaitMs:ms(v.readyWaitMs)?v.readyWaitMs:30000});
  })();
  const roundAttempts=pp=>pp.attempt-(pp.roundStart??0);
  function postprocessView(p){
    const v=p.data.postprocess??{};
    return {schemaVersion:1,durableJobId:v.durableJobId??p.data.durableJobId??null,state:v.state??null,sourceVersion:v.sourceVersion??null,
      version:v.version??null,attempt:v.attempt??0,operationId:v.operationId??null,error:v.error??null,canRetry:v.state==='POSTPROCESS_FAILED'&&v.canRetry!==false,
      ...(v.qc!==undefined?{qc:v.qc}:{}),...(v.subtitle!==undefined?{subtitle:v.subtitle}:{})};
  }
  function postprocessReply(p,metadata){
    const v=postprocessView(p),source=v.sourceVersion?`V${v.sourceVersion}`:'源视频';
    const message={POSTPROCESSED:`源视频已取回（${source}，可播放）；字幕封面已完成，新版本 V${v.version??'?'}，原版本保留。`,
      POSTPROCESS_SKIPPED:`源视频已取回（${source}，可播放）；本任务未开启本地字幕和封面。`,
      POSTPROCESS_FAILED:v.canRetry?`源视频已取回（${source}，可播放，生成已成功）；字幕封面暂未完成，原视频和处理记录已保留，不会重新提交生成。`
        :`源视频已取回（${source}，可播放，生成已成功）；字幕封面暂未完成，已停止自动尝试，原视频和处理记录已保留，需核对后继续。`}[v.state]
      ??`源视频已取回（${source}，可播放）；字幕封面制作中。`;
    return reply(p,message,{...metadata,video:p.data.video,cover:p.data.cover??null,version:p.data.version??v.sourceVersion,workId:p.data.workId??null,postprocess:v});
  }
  // Collection may read an original result without permission to start/resume local postprocessing.
  // Bind the actual latest human across every await; resolving "continue" to an older source is not enough here.
  function postprocessAuthority(exec,rec,p) {
    const read=()=>readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
    const human=read(),identity=h=>fullDigest([h.sessionId,h.humanMessageId,h.contentSha256,h.planContext??null]);
    const current=identity(human);
    const source=()=>fullDigest([p.data.humanSource,p.data.jobPath,p.data.durableJobId,p.data.taskId,p.data.args,p.data.settingsSnapshot,p.data.stop??null]);
    const before=source();
    const check=()=>{
      exec.signal?.throwIfAborted();originalCalls.get(sidOf(exec))?.check(rec,p);
      if(identity(read())!==current||source()!==before||records.get(sidOf(exec)).pipelines?.[p.id]!==p)
        throw bindingError('TASK_EXECUTION_CHANGED');
    };
    check();return check;
  }

  /** One attempt of the post-process, from the same delivered source. Never renders blind over an unknown attempt. */
  async function runPostprocess(exec,sid,rec,p,metadata,{retry=false}={}){
    const pp=p.data.postprocess,native=!!executionOf(rec,p);
    const assertHuman=postprocessAuthority(exec,rec,p);
    // A round that reached its bound is not replenished by a repeated generate call; only an explicit retry starts one.
    if(POSTPROCESS_TERMINAL.has(pp.state)&&!((retry||native&&!pp.exhausted)&&pp.state==='POSTPROCESS_FAILED'&&pp.canRetry!==false)){finish(sid,rec,p,'DONE');return postprocessReply(p,metadata);}
    const ppStep=(stage,name,args)=>{
      if(!POSTPROCESS_TOOLS.has(name))throw bindingError('POSTPROCESS_TOOL_NOT_ALLOWED');
      return step(exec,sid,rec,p,stage,name,args);
    };
    const failed=(code,message,{canRetry=true}={})=>{Object.assign(pp,{state:'POSTPROCESS_FAILED',error:{code,...(message?{message:String(message).slice(0,200)}:{})},canRetry});
      finish(sid,rec,p,'DONE');return postprocessReply(p,metadata);};
    let postOwner;
    try {
      const bindings=ctx.get?.('videoSettingsBindings');
      if(typeof bindings?.prepareGenerationPostprocess!=='function')return failed('GENERATION_POSTPROCESS_UNAVAILABLE','本地后期入口暂不可用，源视频已保留。');
      postOwner=bindings.captureGenerationOwner();
      const checkCurrent=()=>{
        exec.signal?.throwIfAborted();originalCalls.get(sid)?.check(rec,p);postOwner.assertCurrent();
        assertHuman();
        if(ctx.get('videoSettingsBindings')!==bindings)throw bindingError('VIDEO_SETTINGS_SERVICE_CHANGED');
      };
      checkCurrent();
      const plan=await bindings.prepareGenerationPostprocess(pp.durableJobId,{sessionId:exec.agent.session.id,signal:exec.signal});
      checkCurrent();
      if(plan.request){
        const sourceBinding={workId:plan.workId,sourceVersion:plan.sourceVersion,task:plan.request.task,source:plan.request.source};
        if(pp.sourceBinding&&!isDeepStrictEqual(pp.sourceBinding,sourceBinding))
          return failed('POSTPROCESS_SOURCE_CHANGED','原视频、任务或版本已变化，未重新制作。',{canRetry:false});
        pp.sourceBinding??=structuredClone(sourceBinding);
      }
      pp.sourceVersion=plan.sourceVersion??pp.sourceVersion;p.data.workId=plan.workId??p.data.workId;
      if(plan.subtitle!==undefined)pp.subtitle=plan.subtitle;
      if(!plan.request){pp.state='POSTPROCESS_SKIPPED';pp.canRetry=false;finish(sid,rec,p,'DONE');return postprocessReply(p,metadata);}
      const operationId=plan.request.operationId,task=plan.request.task;
      if(pp.operationId&&pp.operationId!==operationId)return failed('POSTPROCESS_SOURCE_CHANGED','原后处理操作已变化，未重新制作。',{canRetry:false});
      async function waitingSelection(){
        const works=ctx.get?.('videoWorks');
        const check=()=>{checkCurrent();
          if(ctx.get('videoWorks')!==works)throw bindingError('VIDEO_WORKS_SERVICE_CHANGED');};
        check();if(typeof works?.resumeGenerationPostprocess!=='function')throw bindingError('GENERATION_POSTPROCESS_UNAVAILABLE');
        const result=await works.resumeGenerationPostprocess(plan.workId,plan.sourceVersion,{sessionId:task.sessionId},exec.signal);check();
        const sel=result?.selection;
        if(!result?.ok||result.action!=='selectionPrepared'||sel?.operationId!==operationId
          ||!isDeepStrictEqual(sel.task,task)||sel.request?.source?.sha256!==plan.request.source?.sha256
          ||sel.request?.operationId!==operationId||!isDeepStrictEqual(sel.request?.task,task))throw bindingError('SELECTION_PREPARATION_CHANGED','selection.generation.waiting.selection');
        p.data.selectionContext=structuredClone(sel);
        if(sel.basis!=='VISUAL_FRAMES'){
          const id=[sel.operationId,sel.attemptId??null,sel.transcriptSha256??null].join(':');
          if(p.data.selectionPaging?.id!==id)p.data.selectionPaging={id,operationId,expected:sel.nextOffset??0,
            complete:sel.nextOffset===null,nextOffset:sel.nextOffset===null?null:sel.nextOffset??0};
        }
        // Bind the verified pending selection to this actual continuation turn,
        // while retaining the original generation's humanSource and history.
        const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
        const humanReference={sessionId:human.sessionId,cwd:config.workspace,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256};
        const continuationHuman=humanRequestSource(exec);
        check();
        if(human.sessionId!==task.sessionId)throw bindingError('SELECTION_PREPARATION_CHANGED','selection.generation.waiting.human');
        if(pp.humanSource!==continuationHuman)p.steps.push({stage:'selection-continuation',state:'DONE',at:now(),
          operationId,attemptId:sel.attemptId,humanSource:continuationHuman,humanReference});
        Object.assign(pp,{state:'WAITING_SELECTION',operationId,error:null,canRetry:false,humanSource:continuationHuman,humanReference,
          selectionStopBinding:fullDigest(p.data.stop??null)});
        let originalPlan;
        if(p.steps.some(step=>step.stage==='selection-image'&&step.operationId===operationId)){
          const access=selectionFrameAccess(exec,sid,rec,p),ledger=await access.load();
          originalPlan=await ledger.originalGenerationPlan();access.check();
        }
        finish(sid,rec,p,'RUNNING');return selectionReply(p,sel,originalPlan,true);
      }
      if(plan.waitingSelection===true||pp.state==='WAITING_SELECTION')return waitingSelection();
      const recovery=native?(pp.recovery??={startedAt:p.steps.find(s=>s.stage==='postprocess')?.at??now(),requests:[]}):null;
      // An attempt that may have run (restart, or a retry after failure) is read through the original operation first.
      if(pp.state==='POSTPROCESSING'||pp.attempt>0){
        const read=await ppStep('postprocess-read','video_settings',{request:{action:'readPreparation',ownerEpoch:plan.request.ownerEpoch,task,operationId}});
        checkCurrent();
        const prep=read.ok?read.value?.preparation??null:null, notFound=!read.ok&&read.code==='PREPARATION_NOT_FOUND';
        if(!read.ok&&!notFound)return failed(read.code??'POSTPROCESS_OUTCOME_UNKNOWN',read.message??'原字幕封面操作结果无法读取；未重复制作。');
        if(prep){
          if(prep.task?.sessionId!==task.sessionId||prep.task?.taskId!==task.taskId||
            prep.operationId!==operationId&&prep.requestedOperationId!==operationId)
            return failed('POSTPROCESS_OUTCOME_UNKNOWN','原操作的身份无法核对；未重复制作。',{canRetry:false});
          if(prep.render||prep.hostAdopted){
            // Engine readPreparation exposes a locator, not a render receipt.
            // Resolve only that original task/version; adoption alone is not completion.
            const changed=await sourceChanged();if(changed)return changed;
            if(!await adoptCompletedPreparation(prep))
              return failed('POSTPROCESS_RESULT_UNVERIFIED','本地后期回执不属于原任务和作品或尚未完成。',{canRetry:false});
            Object.assign(pp,{state:'POSTPROCESSED',version:p.data.version,error:null,canRetry:false});
            finish(sid,rec,p,'DONE');return postprocessReply(p,metadata);
          }
          if(prep.processSettled===true&&read.value?.selection&&prep.status==='TRANSCRIBED_NOT_QC')return waitingSelection();
          if(prep.processSettled!==true||!['FAILED','CANCELLED'].includes(prep.status))return failed('POSTPROCESS_OUTCOME_UNKNOWN','原字幕封面操作尚未结束或结果未知；未重复制作。');
          // Recovery uses fresh settled evidence of the original operation, within the round's bound (UR-13).
          if(!retry&&!native)return failed(prep.errorCode??'POSTPROCESS_FAILED','原字幕封面操作已失败。',{canRetry:prep.canRetry===true});
          if(prep.canRetry!==true||typeof prep.attemptId!=='string')return failed(prep.errorCode??'POSTPROCESS_FAILED','原字幕封面操作失败且不能在原操作上重做。',{canRetry:false});
          let reservation;
          if(native){
            const previous=recovery.requests.at(-1),observation=fullDigest(prep);
            if(previous?.state==='REQUESTED')previous.state=prep.attemptId===previous.attemptId?'NOT_STARTED':'SETTLED';
            const decision=localRecoveryDecision({preparation:prep,task,operationId,startedAt:recovery.startedAt,requests:recovery.requests});
            if(decision.allowed&&roundAttempts(pp)>=postprocessRetry.maxAttempts)
              return failed('POSTPROCESS_RETRY_EXHAUSTED','字幕封面多次制作均未完成，已停止自动尝试。',{canRetry:false});
            if(!decision.allowed)return failed(decision.code,'原后处理的恢复边界或原结果证据不满足；原视频与失败记录保留。',{canRetry:false});
            if(previous?.state==='NOT_STARTED'&&previous.observation===observation)
              return failed('LOCAL_RECOVERY_PREREQUISITE_REQUIRED','原恢复条件未变化，未重复发送。',{canRetry:false});
            reservation={state:'REQUESTED',attemptId:prep.attemptId,operationId,observation,at:now()};
            recovery.requests.push(reservation);
          }
          Object.assign(pp,{state:'POSTPROCESSING',attempt:pp.attempt+1,operationId,error:null,canRetry:false});save(sid,rec);
          const retried=await ppStep('postprocess','video_settings',{request:{action:'retryPreparation',ownerEpoch:plan.request.ownerEpoch,task,operationId,expectedAttemptId:prep.attemptId}});
          checkCurrent();
          const value=retried.value,receipt=value?.schema_version==='baishang-video-settings-render.v1'?value:
            value?.ok===true&&value.action==='retryPreparation'?value.render:undefined;
          return settle(retried,receipt,reservation,prep.operationId);
        }
        // No record of the operation (not found, or no preparation for a render without ASR): an interrupted attempt stays
        // unknown; after a recorded failure the user's retry renders the same request again under the same operation.
        if(pp.state==='POSTPROCESSING')return failed('POSTPROCESS_OUTCOME_UNKNOWN','原字幕封面操作结果无法确认；未重复制作。');
        // UR-13 (E §3.2 rule 2): after a failure this Host recorded for the latest attempt, with a code that is raised before
        // any render work starts, the same request is rendered again under the same operation. Anything else stays unknown.
        const lastFailure=pp.failures?.at(-1);
        const recorded=pp.state==='POSTPROCESS_FAILED'&&lastFailure?.attempt===pp.attempt&&POSTPROCESS_RETRYABLE.has(lastFailure.code);
        if(native&&!recorded)return failed('POSTPROCESS_OUTCOME_UNKNOWN','没有原操作已结束的完整证据；未重复制作。',{canRetry:false});
        if(!retry)return postprocessReply(p,metadata);
      }
      Object.assign(pp,{state:'POSTPROCESSING',attempt:pp.attempt+1,operationId,error:null,canRetry:false});save(sid,rec);
      const rendered=await ppStep('postprocess','video_settings_render',{request:plan.request});
      checkCurrent();
      return settle(rendered,rendered.value);
      async function settle(r,receipt,reservation,observedOperation=operationId){
        checkCurrent();
        if(r.ok&&receipt?.action==='selectionPrepared')return waitingSelection();
        if(!r.ok){
          const code=r.code??'POSTPROCESS_FAILED';
          (pp.failures??=[]).push({attempt:pp.attempt,code,at:now(),...(r.message?{message:r.message}:{})});
          pp.exhausted=roundAttempts(pp)>=postprocessRetry.maxAttempts;
          const result=failed(code,r.message);
          // UR-13: a transient failure (any failure on a one-sentence run) is retried automatically within the round's
          // bound: backoff, fresh identity checks, then a read of the original operation before the next attempt.
          if(pp.exhausted||!(native||POSTPROCESS_RETRYABLE.has(code)))return result;
          const wait=postprocessRetry.backoffMs[Math.min(roundAttempts(pp)-1,postprocessRetry.backoffMs.length-1)];
          if(wait>0)await delay(wait,undefined,{signal:exec.signal});
          exec.signal?.throwIfAborted();postOwner.assertCurrent();originalCalls.get(sid)?.check(rec,p);
          checkCurrent();
          if(code==='VIDEO_NOT_READY')await waitForRegisteredSource();
          return runPostprocess(exec,sid,rec,p,metadata,{retry:true});
        }
        if(r.ok&&receipt?.operation_id!==observedOperation){
          // A retry may migrate the ASR operation. Only the original query may
          // attest that mapping; a returned operation ID alone cannot replace it.
          const read=await ppStep('postprocess-read','video_settings',{request:{action:'readPreparation',ownerEpoch:plan.request.ownerEpoch,task,operationId}});
          postOwner.assertCurrent();
          const current=read.ok?read.value?.preparation:null;
          if(preparationMatches(current)&&current.status!=='UNKNOWN'&&current.cancelled!==true
            &&current.render?.workId===receipt?.work_id&&current.render?.version===receipt?.version
            &&current.operationId===receipt?.operation_id)observedOperation=current.operationId;
        }
        const changed=await sourceChanged();if(changed)return changed;
        if(!adoptPostprocess(receipt,observedOperation))return failed('POSTPROCESS_RESULT_UNVERIFIED','本地后期回执不属于原任务和作品。',{canRetry:false});
        if(reservation)reservation.state='SETTLED';
        Object.assign(pp,{state:'POSTPROCESSED',version:p.data.version??null,error:null,canRetry:false,qc:receipt.editing?.qc??null});
        finish(sid,rec,p,'DONE');return postprocessReply(p,metadata);
      }
      // UR-13 (E §3.3): the delivered source is re-read after a render and before its version is adopted; changed bytes
      // are never adopted. The binding is always provided by app/video-settings.mjs; older doubles may lack it.
      async function sourceChanged(){
        if(typeof bindings.assertGenerationPostprocessSource!=='function')return null;
        try{await bindings.assertGenerationPostprocessSource(pp.durableJobId,plan,{signal:exec.signal});}
        catch(error){
          if(exec.signal?.aborted)throw error;
          return failed('POSTPROCESS_SOURCE_CHANGED','源视频在制作字幕封面期间发生变化，新版本未采用；原视频与记录保留。',{canRetry:false});
        }
        checkCurrent();return null;
      }
      // VIDEO_NOT_READY: the delivered source version is not yet registered on the card. Wait (bounded) until the card shows
      // it with exactly one video; when the bound expires the attempt goes ahead and the attempt bound still applies.
      async function waitForRegisteredSource(){
        const deadline=Date.now()+postprocessRetry.readyWaitMs;
        if(postprocessRetry.readyWaitMs<=0||!p.data.workId||!Number.isSafeInteger(pp.sourceVersion))return;
        while(Date.now()<deadline){
          const read=await ppStep('cards-read','video_settings',{request:{action:'read'}});checkCurrent();
          const detail=read.ok?await ppStep('cards-read','video_cards',{request:{action:'detail',ownerEpoch:read.value.ownerEpoch,workId:p.data.workId,version:pp.sourceVersion}}):null;
          checkCurrent();
          const work=detail?.ok?detail.value?.work??detail.value:null,version=(work?.versions??[]).find(v=>v?.version===pp.sourceVersion);
          const files=version?.artifacts?.length?version.artifacts:version?.record?.files??[];
          if(version?.status==='COMPLETED'&&files.filter(file=>file?.kind==='video').length===1)return;
          await delay(Math.min(2000,Math.max(0,deadline-Date.now())),undefined,{signal:exec.signal});
        }
      }
      function preparationMatches(prep){
        return prep?.task?.sessionId===task.sessionId&&prep.task.taskId===task.taskId
          &&typeof prep.operationId==='string'&&prep.operationId.length>0
          &&(prep.operationId===operationId||prep.requestedOperationId===operationId);
      }
      async function adoptCompletedPreparation(prep){
        if(!preparationMatches(prep)||prep.status==='UNKNOWN'||prep.cancelled===true)return false;
        // Retain the explicitly bound historical full-receipt response.
        if(prep.render?.schema_version==='baishang-video-settings-render.v1')return adoptPostprocess(prep.render,prep.operationId);
        const locator=prep.render,works=ctx.get?.('videoWorks');
        if(locator?.workId!==plan.workId||!Number.isSafeInteger(locator.version)||locator.version<1
          ||typeof works?.getBoundExecution!=='function')return false;
        const check=()=>{checkCurrent();
          if(ctx.get('videoWorks')!==works)throw bindingError('VIDEO_WORKS_SERVICE_CHANGED');};
        check();
        // Task selection keeps the existing service's original-session authority
        // and avoids the public latest-version/card projection entirely.
        const bound=await works.getBoundExecution(task,locator.version,{sessionId:task.sessionId},exec.signal);check();
        if(bound?.task?.sessionId!==task.sessionId||bound.task.taskId!==task.taskId||bound.status!=='COMPLETED'
          ||bound.reservation?.status!=='COMPLETED'||bound.reservation.workId!==locator.workId
          ||bound.reservation.version!==locator.version||bound.reservation.operationId!==prep.operationId
          ||bound.receipt?.version!==locator.version||typeof bound.authority?.assertCurrent!=='function'
          ||typeof bound.authority?.check!=='function')return false;
        await bound.authority.assertCurrent();check();bound.authority.check();
        return adoptPostprocess(bound.receipt,prep.operationId);
      }
      function adoptPostprocess(receipt,observedOperation=operationId){
        checkCurrent();
        if(receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.operation_id!==observedOperation
          ||receipt.session_id!==undefined&&receipt.session_id!==task.sessionId
          ||receipt.task_id!==task.taskId||receipt.work_id!==plan.workId
          ||!Number.isSafeInteger(receipt.version)||receipt.version<1
          // UR-13: the remake is a new version of the same work, after the delivered source version.
          ||Number.isSafeInteger(pp.sourceVersion)&&receipt.version<=pp.sourceVersion)return false;
        const original=originalCalls.get(sid);
        if(original)original.adoptOutput(rec,p,receipt);
        else{retainPostprocessSource(p);adoptRender(p,receipt);}
        return true;
      }
    } catch(error) {
      if(exec.signal?.aborted)throw error;
      try{postOwner?.assertCurrent();}catch(ownerError){return attention(sid,rec,p,{code:ownerError.code??'MEMBER_CHANGED',message:'账户已变化，未继续交付原账户结果。'});}
      return failed(error.code??'GENERATION_POSTPROCESS_FAILED',error.message,{canRetry:!['TASK_EXECUTION_CHANGED','VIDEO_SETTINGS_SERVICE_CHANGED'].includes(error.code)});
    }
  }
  // A new human instruction may use a delivered source without claiming the old postprocess operation.
  async function reviseGeneratedPresentation(p,exec,sid,rec,human,instruction,outputDirectory) {
    const bindings=ctx.get('videoSettingsBindings'),works=ctx.get('videoWorks'),owner=bindings?.captureGenerationOwner();
    const reference={sessionId:human.sessionId,cwd:exec.agent.session.header.cwd,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256};
    const checkSource=postprocessAuthority(exec,rec,p);
    const check=()=>{
      checkSource();owner?.assertCurrent();
      if(!owner||p.data.stop||ctx.get('videoSettingsBindings')!==bindings||ctx.get('videoWorks')!==works)throw bindingError('SOURCE_SERVICE_CHANGED');
    };
    check();
    if(!works?.getBoundExecution||!bindings?.prepareGenerationPostprocess)throw bindingError('GENERATION_POSTPROCESS_UNAVAILABLE');
    const plan=await bindings.prepareGenerationPostprocess(p.data.durableJobId,{sessionId:human.sessionId,signal:exec.signal,humanSource:reference,localRevision:true});
    check();
    const request=plan.request,version=p.data.postprocess.sourceVersion??taskReportVersion(p.data.version);
    if(!request&&plan.status==='NOT_REQUESTED')return fail('POSTPROCESS_COMPONENT_UNAVAILABLE','原生成计划没有当前指令可使用的字幕或封面输入。','jobId');
    if(!request||!plan.workId||p.data.workId&&p.data.workId!==plan.workId||plan.sourceVersion!==version||request.task?.sessionId!==human.sessionId||request.task.taskId!==p.data.taskId||
      typeof request.source?.path!=='string'||!isAbsolute(request.source.path)||!/^[a-f0-9]{64}$/.test(request.source.sha256??''))throw bindingError('POSTPROCESS_SOURCE_CHANGED');
    const caller={sessionId:human.sessionId},base=await works.getBoundExecution(plan.workId,version,caller,exec.signal);
    if(base?.reservation.status!=='COMPLETED'||base.reservation.workId!==plan.workId||!sameIdentity(base.task,request.task))throw bindingError('POSTPROCESS_SOURCE_CHANGED');
    await base.authority.assertCurrent();check();
    let covers=request.targets.filter(t=>t.kind==='cover').map(({platform,orientation})=>({platform,orientation}));
    let subtitles=instruction.components.includes('subtitle')&&request.targets.some(t=>t.kind==='subtitle');
    if(!instruction.components.includes('cover'))covers=[];
    if(!subtitles&&!covers.length)return fail('POSTPROCESS_COMPONENT_UNAVAILABLE','原生成计划缺少当前指令所需的字幕或封面输入。','jobId');
    const previous=latest(rec,'produce',child=>child.data.parentPipeline===p.id&&child.data.humanSource===humanRequestSource(exec));
    const localRevisionSource={task:structuredClone(request.task),workId:plan.workId,version,sha256:request.source.sha256};
    const run=args=>produceVideo(args,{...exec,localRevisionParent:p,localRevisionWorkId:plan.workId,localRevisionSource,checkLocalRevision:check});
    if(previous)return run(structuredClone(previous.data.args));
    let styleVersion=version;
    let previousFrame,subtitleChecked=false;
    const checkedCovers=new Set();
    for(let number=base.latestVersion;number>version&&(styleVersion===version||covers.length&&request.source.frameSeconds===undefined&&previousFrame===undefined||instruction.type===TASK_INSTRUCTION.RESUME_LOCAL&&(subtitles||covers.length));number--){
      const other=await works.getBoundExecution(plan.workId,number,caller,exec.signal);check();
      const receipt=other?.receipt;
      if(other?.reservation.status!=='COMPLETED'||other.reservation.workId!==plan.workId||!sameIdentity(other.task,request.task)
        ||receipt?.operation_id!==other.reservation.operationId)continue;
      // A verified cover repair inherits its timeline from the exact registered base version.
      const media=Number.isSafeInteger(other.subtitleSourceVersion)&&other.subtitleSourceVersion<number
        ?await works.getBoundExecution(plan.workId,other.subtitleSourceVersion,caller,exec.signal):other;
      check();
      const source=media?.snapshot?.ingest?.originalSource??media?.snapshot?.source;
      if(media?.reservation.status!=='COMPLETED'||media.reservation.workId!==plan.workId||!sameIdentity(media.task,request.task)
        ||source?.sha256!==request.source.sha256||source.path!==request.source.path&&media.recoveredGenerationVersion!==version)continue;
      if(styleVersion===version&&other.snapshot?.styles)styleVersion=number;
      previousFrame??=other.snapshot?.source?.frameSeconds;
      if(instruction.type!==TASK_INSTRUCTION.RESUME_LOCAL)continue;
      await base.authority.assertCurrent();check();
      const card=await works.readDeliveryCard({accountKey:settingsHash(owner.accountOwner),taskId:request.task.taskId,workId:plan.workId,version:number},{signal:exec.signal});check();
      if(!card||card.sessionId!==request.task.sessionId||card.workId!==plan.workId||card.version!==number||card.operationId!==receipt.operation_id)
        throw bindingError('DELIVERY_CARD_BINDING_CHANGED');
      const present=a=>card.artifacts.some(f=>f.sha256===a.sha256&&f.declarationKind===a.kind&&f.role===a.role&&f.platform===a.platform&&f.orientation===a.orientation);
      const subtitleFile=receipt.artifacts?.find(a=>a.kind==='transcript'&&a.role==='final-subtitle');
      if(subtitleFile&&!subtitleChecked){subtitleChecked=true;if(present(subtitleFile))subtitles=false;}
      const declared=deliveredCovers(receipt);
      covers=covers.filter(t=>{
        const key=t.platform+'/'+t.orientation;
        if(checkedCovers.has(key))return true;
        const file=declared.find(a=>a.platform===t.platform&&a.orientation===t.orientation);
        if(!file)return true;
        checkedCovers.add(key);return !present(file);
      });
    }
    if(!subtitles&&!covers.length)return reply(p,'原作品已核对，当前没有缺少的请求阶段。',{status:'DONE',workId:plan.workId,sourceVersion:version,subtitle:plan.subtitle});
    const frameSeconds=request.source.frameSeconds??previousFrame;
    const needsSelection=request.selectionGoal&&(!request.content?.title||request.content?.subtitle===undefined||frameSeconds===undefined);
    const args={source:request.source.path,redoOfVersion:styleVersion,newVersion:true,platforms:[],subtitles,covers,
      ...(outputDirectory!==undefined?{outputDirectory}:{}),
      ...(!subtitles&&covers.length&&!needsSelection&&styleVersion!==version?{coverOnly:true}:{}),
      ...(subtitles&&!covers.length?{subtitleOnly:true}:{}),...(subtitles&&request.content?.subtitleCues?{subtitleCues:request.content.subtitleCues}:{}),
      ...(covers.length&&request.content?.title?{title:request.content.title}:{}),...(covers.length&&request.content?.subtitle!==undefined?{coverSubtitle:request.content.subtitle}:{}),
      ...(covers.length&&frameSeconds!==undefined?{coverFrameSeconds:frameSeconds}:{}),
      ...(covers.length&&needsSelection?{selectionGoal:request.selectionGoal}:{}),
      ...(subtitles&&request.targets.find(t=>t.kind==='subtitle')?.ratio?{subtitleRatio:request.targets.find(t=>t.kind==='subtitle').ratio}:{})};
    return run(args);
  }

  async function retryPostprocess(args,exec,sid,rec){
    const candidates=Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'&&x.data.postprocess&&(!args.jobId||x.data.durableJobId===args.jobId||x.data.taskId===args.jobId));
    const failedFirst=candidates.filter(x=>x.data.postprocess.state==='POSTPROCESS_FAILED').sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
    const instruction=classifyTaskInstruction(human.rawText),presentation=instruction.actions.find(a=>[TASK_INSTRUCTION.RESUME_LOCAL,TASK_INSTRUCTION.REDO_LOCAL].includes(a.type)&&a.components.some(c=>c==='subtitle'||c==='cover'));
    if(presentation&&postprocessIntent(human.rawText)&&candidates.length>1)return fail('POSTPROCESS_TARGET_AMBIGUOUS','有多个原生成任务，请选择作品或指定原任务。','jobId');
    const p=failedFirst[0]??(args.jobId||presentation?candidates[0]:undefined);
    if(p&&presentation&&postprocessIntent(human.rawText)&&humanRequestSource(exec)!==p.data.humanSource&&p.data.durableJobId&&(p.data.postprocess.state!=='WAITING_SELECTION'||presentation.type===TASK_INSTRUCTION.REDO_LOCAL)){
      if(args.expectedAttempt!==undefined&&args.expectedAttempt!==p.data.postprocess.attempt)return fail('POSTPROCESS_STATE_CHANGED','原字幕封面状态已变化。','expectedAttempt');
      return reviseGeneratedPresentation(p,exec,sid,rec,human,presentation,args.outputDirectory);
    }
    if(args.outputDirectory!==undefined)return fail('SEEDANCE_POSTPROCESS_ARGUMENTS','仅新建本地后期版本时可指定保存目录。','outputDirectory');
    if(!p){
      const originals=Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'
        && (args.jobId ? x.data.durableJobId===args.jobId||x.data.taskId===args.jobId : x.data.humanSource===humanRequestSource(exec)));
      if(originals.length===1){
        const original=originals[0];originalCalls.get(sid)?.check(rec,original);
        const assertHuman=postprocessAuthority(exec,rec,original);
        // A model turn can end before collect() records postprocessing while
        // the durable Host/card has already prepared the original source.
        // Adopt only that verified waiting context, without polling or Create.
        const bindings=ctx.get?.('videoSettingsBindings');
        if(args.jobId&&original.data.durableJobId&&typeof bindings?.prepareGenerationPostprocess==='function'){
          const owner=bindings.captureGenerationOwner();
          const plan=await bindings.prepareGenerationPostprocess(original.data.durableJobId,{sessionId:exec.agent.session.id,signal:exec.signal});
          assertHuman();owner.assertCurrent();originalCalls.get(sid)?.check(rec,original);
          if(ctx.get('videoSettingsBindings')!==bindings)throw bindingError('VIDEO_SETTINGS_SERVICE_CHANGED');
          if(plan.waitingSelection===true&&plan.request?.task?.sessionId===exec.agent.session.id&&
            plan.request.task.taskId===original.data.taskId&&'V'+plan.sourceVersion===original.data.version){
            original.data.workId=plan.workId;
            original.data.postprocess={schemaVersion:1,durableJobId:original.data.durableJobId,state:'WAITING_SELECTION',
              sourceVersion:plan.sourceVersion,version:null,attempt:1,operationId:plan.request.operationId,error:null,canRetry:false,
              sourceBinding:{workId:plan.workId,sourceVersion:plan.sourceVersion,task:plan.request.task,source:plan.request.source}};
            save(sid,rec);return runPostprocess(exec,sid,rec,original,{});
          }
          // A later explicit request for a delivered source whose original turn ended before any postprocess was
          // recorded. This Host's missing state proves nothing about an earlier attempt, so the work service decides:
          // it starts the first postprocess only when its own ledger shows none was ever claimed, prepared or reserved.
          // The request of the original human keeps the refusal below; its route is the original collect.
          if(humanRequestSource(exec)!==original.data.humanSource&&plan.request?.task?.sessionId===exec.agent.session.id
            &&plan.request.task.taskId===original.data.taskId&&'V'+plan.sourceVersion===original.data.version&&typeof plan.workId==='string'){
            const priorWork=original.data.workId;
            original.data.workId=plan.workId;
            original.data.postprocess={schemaVersion:1,durableJobId:original.data.durableJobId,state:'POSTPROCESS_FAILED',
              sourceVersion:plan.sourceVersion,version:null,attempt:0,operationId:null,error:{code:'POSTPROCESS_NOT_STARTED'},canRetry:true,
              sourceBinding:{workId:plan.workId,sourceVersion:plan.sourceVersion,task:plan.request.task,source:plan.request.source}};
            try{return await retryPostprocess(args,exec,sid,rec);}
            catch(error){
              // A refused start leaves the record exactly as it was: no invented failure for a postprocess that never ran.
              if(original.data.postprocess?.error?.code==='POSTPROCESS_NOT_STARTED'){delete original.data.postprocess;
                if(priorWork===undefined)delete original.data.workId;else original.data.workId=priorWork;}
              throw error;
            }
          }
        }
        original.stage='postprocess';
        return attention(sid,rec,original,{code:'POSTPROCESS_NOT_FOUND',field:'jobId',
          message:'原生成缺少可核对的字幕封面恢复记录；保留原结果与历史，不能据此重建生成或重放后期。'},{retryable:false});
      }
      return {ok:false,...fail('POSTPROCESS_NOT_FOUND','未找到唯一绑定的原字幕封面恢复记录；未修改其他任务，也未新建生成。','jobId'),
        error:{code:'POSTPROCESS_NOT_FOUND',field:'jobId',message:'原恢复记录缺失或定位不唯一。',retryable:false}};
    }
    const assertHuman=postprocessAuthority(exec,rec,p);
    const pp=p.data.postprocess;
    if(pp.state==='WAITING_SELECTION')return runPostprocess(exec,sid,rec,p,{});
    if(pp.state!=='POSTPROCESS_FAILED')return {...fail('POSTPROCESS_STATE_CHANGED',`原字幕封面状态为 ${pp.state}，只有失败后可以重新制作。`,'expectedAttempt'),postprocess:postprocessView(p)};
    if(args.expectedAttempt!==undefined&&args.expectedAttempt!==pp.attempt)return {...fail('POSTPROCESS_STATE_CHANGED','原字幕封面状态已变化，请先用 task_status 读取最新 attempt。','expectedAttempt'),postprocess:postprocessView(p)};
    const currentHuman=humanRequestSource(exec);
    if(args.jobId&&currentHuman!==p.data.humanSource&&p.data.workId&&Number.isSafeInteger(pp.sourceVersion)){
      // A later explicit instruction uses the original card's durable once claim.
      // Host UNKNOWN and the frozen generation request are retained, not cleared
      // or treated as evidence that the previous operation never started.
      const works=ctx.get('videoWorks'),bindings=ctx.get('videoSettingsBindings'),owner=bindings?.captureGenerationOwner();
      const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      const humanReference={sessionId:human.sessionId,cwd:config.workspace,humanMessageId:human.humanMessageId,contentSha256:human.contentSha256};
      const check=()=>{assertHuman();owner?.assertCurrent();
        if(!owner||ctx.get('videoWorks')!==works||ctx.get('videoSettingsBindings')!==bindings||humanRequestSource(exec)!==currentHuman)
          throw bindingError('SOURCE_SERVICE_CHANGED');};
      check();if(typeof works?.resumeGenerationPostprocess!=='function'||typeof bindings?.prepareGenerationPostprocess!=='function')throw bindingError('GENERATION_POSTPROCESS_UNAVAILABLE');
      const before=await bindings.prepareGenerationPostprocess(pp.durableJobId,{sessionId:human.sessionId,signal:exec.signal,humanSource:humanReference});check();
      if(!before.request||before.workId!==p.data.workId||before.sourceVersion!==pp.sourceVersion)throw bindingError('POSTPROCESS_SOURCE_CHANGED');
      const operationId=before.request.operationId.endsWith('-recovery-1')?before.request.operationId:before.request.operationId+'-recovery-1';
      const returned=await works.resumeGenerationPostprocess(p.data.workId,pp.sourceVersion,{sessionId:human.sessionId},exec.signal,undefined,humanReference);check();
      if(returned?.ok===true&&returned.action==='selectionPrepared'){
        const sel=returned.selection;
        if(!isDeepStrictEqual(returned.humanSource,humanReference)||sel?.operationId!==operationId||!isDeepStrictEqual(sel.task,before.request.task)
          ||sel.request?.source?.sha256!==before.request.source.sha256)throw bindingError('SELECTION_PREPARATION_CHANGED','selection.generation.recovery.selection');
        pp.originalFailure??=structuredClone({state:pp.state,error:pp.error,canRetry:pp.canRetry,operationId:pp.operationId,attempt:pp.attempt});
        pp.originalOperationId??=pp.operationId;
        Object.assign(pp,{humanSource:currentHuman,humanReference,state:'WAITING_SELECTION',operationId,error:null,canRetry:false});
        save(sid,rec);return runPostprocess(exec,sid,rec,p,{});
      }
      if(returned?.schema_version!=='baishang-video-settings-render.v1'||returned.work_id!==p.data.workId
        ||returned.task_id!==before.request.task.taskId||returned.session_id!==before.request.task.sessionId
        ||returned.operation_id!==operationId||!Number.isSafeInteger(returned.version)||returned.version<=pp.sourceVersion)throw bindingError('POSTPROCESS_RESULT_UNVERIFIED');
      pp.originalFailure??=structuredClone({state:pp.state,error:pp.error,canRetry:pp.canRetry,operationId:pp.operationId,attempt:pp.attempt});
      const original=originalCalls.get(sid);if(original)original.adoptOutput(rec,p,returned);else{retainPostprocessSource(p);adoptRender(p,returned);}
      Object.assign(pp,{state:'POSTPROCESSED',version:returned.version,error:null,canRetry:false});finish(sid,rec,p,'DONE');return postprocessReply(p,{});
    }
    if(pp.canRetry===false)return {...fail('POSTPROCESS_NOT_RETRYABLE','原字幕封面操作不能再重做，需技术核对；不会重新生成。','jobId'),postprocess:postprocessView(p)};
    // R69 / UR-13 (E §3.2 rule 4): where the work card owns a post-process record (build 80), the Host still runs the
    // recovery itself, under the same operation: it reads that operation, then retryPreparation or the same render. The
    // card's record follows the receipt it adopts. This explicit request starts one new bounded round.
    if(args.expectedAttempt!==undefined&&args.expectedAttempt!==pp.attempt)return {...fail('POSTPROCESS_STATE_CHANGED','原字幕封面状态已变化，请先用 task_status 读取最新 attempt。','expectedAttempt'),postprocess:postprocessView(p)};
    assertHuman();
    Object.assign(pp,{roundStart:pp.attempt,exhausted:false});
    p.status='RUNNING';save(sid,rec);
    return runPostprocess(exec,sid,rec,p,{},{retry:true});
  }

  // ------------------------------------------------------------------ publish

  function readPublicationReviewManifest(p, manifestPath, session) {
    const manifestSha256 = p.data.manifestBinding?.manifests?.[manifestPath];
    const bytes = readText(manifestPath);
    if (createHash('sha256').update(bytes).digest('hex') !== manifestSha256) throw bindingError('PUBLISH_MANIFEST_CHANGED');
    const manifest = parse(String(bytes));
    if (manifest?.schema_version !== 'baishang-video-settings-manifest.v1' || manifest.session_id !== session.id) return null;
    return manifest;
  }

  function publicationSubtitleReview(p, manifest, manifestPath, session, events, message, raw, scope) {
    const policy = scope.subtitlePolicy;
    const manifestSha256 = p.data.manifestBinding.manifests[manifestPath];
    const required = policy?.enabled && policy.manifestSha256 === manifestSha256;
    const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
    if (!required && !artifacts.some(item => item?.role === 'final-subtitle')) return null;
    const coverage = { verdict: 'UNKNOWN', notice: '未取得当前成片的字幕覆盖核验结果。' };
    const rows = artifacts.filter(item => item?.kind === 'receipt' && item.role === 'subtitle-coverage');
    const receipt = rows.length === 1 ? rows[0] : null;
    if (receipt?.path === 'editing/subtitle-coverage-report.v1.json' && /^[a-f0-9]{64}$/u.test(receipt.sha256)) {
      try {
        const path = join(realpathSync(dirname(wsPath(manifestPath))), receipt.path);
        const bytes = readBound(path, 4 * 1024 * 1024);
        const report = JSON.parse(bytes.toString('utf8'));
        if (createHash('sha256').update(bytes).digest('hex') === receipt.sha256 &&
            report.schema === 'subtitle-coverage-report.v1' && /^[a-f0-9]{64}$/u.test(manifest.video?.sha256 ?? '') &&
            report.outputVideoSha256 === manifest.video.sha256 && ['OK', 'INSUFFICIENT'].includes(report.verdict) &&
            Number.isFinite(report.coverageRatio) && report.coverageRatio >= 0 && report.coverageRatio <= 1) {
          const count = report.scriptInferred?.count;
          if (Number.isSafeInteger(count) && count >= 0) {
            coverage.verdict = report.verdict;
            coverage.coverageRatio = report.coverageRatio;
            if (report.verdict === 'INSUFFICIENT') coverage.notice = '字幕覆盖报告显示有未覆盖的语音。';
            else delete coverage.notice;
            if (count) coverage.scriptInferred = { count, notice: `含 ${count} 句按剧本推定字幕，未经听辨核验` };
          }
        }
      } catch { /* A missing or unreadable bound report leaves coverage unknown. */ }
    }
    p.data.subtitleCoverage = coverage;
    // An explicit sentence-by-sentence sync requirement is answered only by a per-sentence audio check, which this
    // version has no record of; the coverage report cannot stand in for it.
    const syncPolicy = scope.subtitleSyncPolicy;
    if (syncPolicy?.enabled && syncPolicy.manifestSha256 === manifestSha256) {
      const subtitle = manifest.editing?.integratedSubtitle ?? {};
      return { ...fail('SUBTITLE_SYNC_REVIEW_REQUIRED', '本版本要求发布前逐句核验字幕与原声贴音；当前没有逐句对音核验记录。', 'subtitleSync'),
        subtitleSync: { required:true, sync:'NOT_VERIFIED',
          sourceSegments:Array.isArray(manifest.editing?.segments) ? manifest.editing.segments.length : null,
          finalCues:Array.isArray(subtitle.cues) ? subtitle.cues.length : null } };
    }
    if (!required) return null;
    if (coverage.verdict !== 'OK') {
      return { ...fail('SUBTITLE_COVERAGE_INSUFFICIENT', '本版本设置了字幕核验门槛。请查看此版本的字幕覆盖报告。', 'subtitleCoverage'), subtitleCoverage: coverage };
    }
    if (!policy.confirmInferred || !coverage.scriptInferred) return null;
    const previous = scope.subtitleReview;
    if (previous?.reportSha256 === receipt.sha256 && previous.policySeq === policy.sourceSeq && previous.manifestSha256 === manifestSha256) {
      if (previous.approved) return null;
      const preceding = message && events.findLast(event => event.seq < message.seq && event.type === 'user/message' &&
        event.data?.role === 'user' && event.data.source?.kind === 'user' && session.isOwnSeq(event.seq));
      if (message && preceding && preceding.seq === previous.requestSeq && session.isOwnSeq(message.seq) &&
          /^我确认按剧本推定字幕发布这个版本[。.!！]?$/u.test(raw.trim())) {
        previous.approved = true;
        return null;
      }
    }
    scope.subtitleReview = { reportSha256: receipt.sha256, manifestSha256, policySeq: policy.sourceSeq, requestSeq: message?.seq };
    return { status: 'NEEDS_INPUT', reviewRequired: true, subtitleCoverage: coverage, message: coverage.scriptInferred.notice };
  }

  async function publishFlow(args, exec, { via, production, fresh = false } = {}) {
    // Not every caller enforces maxItems. Check before either the ordinary or reupload path can dispatch.
    if (args.intentResolution !== undefined && validate(
      TOOL_DEFS.publish.parameters.properties.intentResolution.properties.repostDeletedPlatforms,
      args.intentResolution?.repostDeletedPlatforms,
    ).length) return fail('REUPLOAD_CLEANUP_FACT_REQUIRED', 'repostDeletedPlatforms 必须为空数组。', 'intentResolution');
    const sid = sidOf(exec); const rec = records.get(sid);
    const events=exec.agent.session.snapshotEvents?.()??exec.agent.session.events??[];
    const message=Array.isArray(events)?events.findLast(e=>e.type==='user/message'&&e.data?.source?.kind==='user'&&
      (!exec.agent.session.isOwnSeq||exec.agent.session.isOwnSeq(e.seq))):null;
    const raw=message?.data?.content?.filter(part=>part.type==='text').map(part=>part.text).join('\n')??'';
    if(!via){
      const edit=readTitleEdit(raw);
      if(args.previewOnly||edit&&!isHumanPublishTask(raw)||raw.includes('只生成发布预览')||raw.includes('Only prepare a preview')){
        const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
        let draft=readWorkCardDraft(human.rawText);
        const titleEdit=human.rawText===raw?edit:readTitleEdit(human.rawText);
        if(!draft&&titleEdit&&!human.planContext&&!human.uiAction){
          const identity=rec.identity??{}, scope=titleEdit.scope;
          const namedWork=/(?:作品|work)\s*([0-9a-z]+(?:-[0-9a-z]+)*)/iu.exec(scope)?.[1];
          const namedVersion=/\bV\s*(\d+)\b/iu.exec(scope)??/第\s*(\d+)\s*版/u.exec(scope);
          const version=namedVersion?Number(namedVersion[1]):identity.latestVersion;
          if(namedWork&&![identity.workId,identity.displayId].includes(namedWork)||args.version!==undefined&&version!==args.version)
            return fail('PUBLICATION_WORK_MISMATCH','指定作品或版本与当前对话不一致。','version');
          const named=PLATFORMS.filter(p=>scope.includes(p)||scope.includes(({douyin:'抖音',wechat_channels:'视频号',kuaishou:'快手'})[p]));
          const previews=Object.values(rec.pipelines??{}).filter(p=>{
            const b=p.data?.workCardBinding;
            return p.kind==='publish'&&b?.sessionId===exec.agent.session.id&&b.taskId===identity.taskId&&
              b.workId===identity.workId&&b.version===version&&p.data.card?.platforms?.length===1;
          }).sort((a,b)=>(b.data.previewTurn??0)-(a.data.previewTurn??0)||String(b.createdAt).localeCompare(String(a.createdAt)));
          const targets=named.length?named:(previews[0]?.data.card.platforms??[]);
          if(targets.length!==1)return fail('PUBLICATION_DRAFT_PLATFORM_REQUIRED','请指定要改标题的平台。','platforms');
          const platform=targets[0],previous=previews.find(p=>p.data.card.platforms[0]===platform);
          if(previous)assertPublication(sid,previous);
          draft={workId:identity.workId,displayId:identity.displayId,version,platform,title:titleEdit.title,
            ...(previous?{previous:{path:previous.data.manifestPath,binding:previous.data.workCardBinding}}:{})};
        }
        if(!draft||human.planContext||human.uiAction)return fail('PUBLICATION_DRAFT_INVALID','请在原对话发送作品卡的发布草稿。','previewOnly');
        const prepared=await ctx.get('platformPublishReadback').previewWorkCard(draft,{turn:human.turn,humanMessageId:human.humanMessageId},exec);
        const p=publishForManifest(rec,prepared.path)??pipe(rec,'publish',digest(prepared.path));
        p.data.manifestPath=prepared.path;p.data.platforms??={};
        p.data.manifestBinding={owner:publicationOwner(sid,rec),manifests:{[prepared.path]:prepared.binding.sha256}};
        p.data.workCardBinding=prepared.binding;
        p.data.previewTurn=human.turn;
        p.data.card={card_id:prepared.summary.confirmationId,platforms:[draft.platform]};
        save(sid,rec);
        return prepared.summary;
      }
      const waiting=args.confirmationId&&Object.values(rec.pipelines??{}).find(p=>p.data?.workCardBinding&&p.data.card?.card_id===args.confirmationId);
      if(waiting){
        if(args.manifestPath&&resolve(exec.agent.session.header.cwd??config.workspace,args.manifestPath)!==waiting.data.manifestPath)throw bindingError('PUBLISH_MANIFEST_CHANGED');
        args={...args,manifestPath:waiting.data.manifestPath};
      }
    }
    if (args.manifestPath) args={...args,manifestPath:resolve(exec.agent.session.header.cwd ?? config.workspace, args.manifestPath)};
    // Visibility / 定时 choices are checked first, before any lookup or call (C-6: a refusal makes no call at all).
    if (args.platforms?.length) { const c = validateChoices(args.publicationModes, [...new Set(args.platforms)]); if (c.error) return { status: 'NEEDS_INPUT', ...c }; }
    if (args.expectedPublishBinding !== undefined && !args.manifestPath) throw bindingError('PUBLISH_BINDING_PATH_REQUIRED');
    let manifestPath = args.manifestPath, repairedReceipt;
    // A version in the native publishing instruction identifies the work before tool-supplied paths.
    // Quoted examples and editing clauses do not select a publishing version.
    const namedVersions = new Set(), namedWorks = new Set();
    for (const clause of taskClauses(raw)) {
      const work = /(?:作品(?:编?号)?|work(?: id)?)\s*(?:是|为|[：:])?\s*([0-9a-z]+(?:-[0-9a-z]+)*)/iu.exec(clause);
      const versions = [...clause.matchAll(/\bV\s*(\d+)\b|第\s*(\d+)\s*版/giu)];
      if (!work && !versions.length) continue;
      const suffix = work?.index === 0 ? clause.slice(work[0].length).trim() : clause;
      const separateReference = /^(?:的?\s*(?:V\s*\d+|第\s*\d+\s*版))?$/iu.test(suffix);
      if (!separateReference && !isHumanPublishTask(clause)) continue;
      if (work) namedWorks.add(work[1]);
      for (const match of versions) namedVersions.add(Number(match[1] ?? match[2]));
    }
    if (namedWorks.size || namedVersions.size) {
      const human = readArkTaskSource(exec, createArkSessionAuthority(ctx, config.workspace), {resolveContinuation:false});
      if (!productionPublishPlatforms(human, PLATFORMS).length) {
        namedVersions.clear();
        namedWorks.clear();
      } else if ([...namedWorks].some(work => work !== rec.identity?.workId && work !== rec.identity?.displayId)) {
        throw bindingError('WORK_BINDING_MISMATCH');
      }
    }
    if (namedVersions.size) {
      const [version] = namedVersions, id = rec.identity, sessionId = exec.agent.session.header.id;
      if (namedVersions.size !== 1 || !Number.isSafeInteger(version) || version < 1
        || id?.sessionId !== sessionId || !id.taskId || !id.workId) throw bindingError('WORK_BINDING_MISMATCH');
      const recorded = versions(rec).find(v => v.version === version && v.workId === id.workId
        && v.taskId === id.taskId && v.sessionId === sessionId);
      const adopted = latest(rec, 'produce', p => {
        const output = p.data.adoptedOutput;
        return output?.version === version && output.workId === id.workId
          && output.task?.taskId === id.taskId && output.task.sessionId === sessionId;
      });
      let original = recorded?.manifestPath ?? adopted?.data.manifestPath;
      if (!original) {
        const bound = await ctx.get('videoWorks')?.getBoundExecution?.(id.workId, version, {sessionId}, exec.signal);
        if (bound?.status === 'COMPLETED' && bound.task?.sessionId === sessionId && bound.task.taskId === id.taskId
          && bound.reservation?.workId === id.workId && bound.reservation.version === version
          && bound.receipt?.output_root && bound.receipt.manifest_path) original = resolve(bound.receipt.output_root, bound.receipt.manifest_path);
      }
      if (!original || adopted?.data.manifestPath && adopted.data.manifestPath !== original
        || production && (production.data.adoptedOutput?.version !== version || manifestPath !== original)) throw bindingError('WORK_BINDING_MISMATCH');
      // The conversation can retain a publication working copy of the registered render manifest.
      // A card (or its persisted cleanup proof) must continue the same publication and child intent.
      if ((!manifestPath || manifestPath === original) && (args.confirmationId || args.reupload)) {
        const atOriginal = publishForManifest(rec, original);
        if (!atOriginal?.data.taskIntentId && !atOriginal?.data.card) {
          const hash = manifestDigest(original);
          const copies = Object.values(rec.pipelines ?? {}).filter(item => {
            const d = item.data;
            return item.kind === 'publish' && d.manifestBinding?.manifests?.[d.manifestPath] === hash &&
              (args.confirmationId ? d.card?.card_id === args.confirmationId :
                d.taskIntentId && args.platforms?.length && args.platforms.every(pf => d.reupload?.platforms?.[pf]?.proof?.persisted));
          });
          if (copies.length > 1) throw bindingError('PUBLISH_BINDING_AMBIGUOUS');
          if (copies.length) manifestPath = copies[0].data.manifestPath;
        }
      }
      manifestPath ??= original;
      if (manifestPath !== original) {
        const previous = manifestPath && publishForManifest(rec, manifestPath);
        const card = previous?.data.workCardBinding;
        if (!(card && card.workId === id.workId && card.version === version && card.taskId === id.taskId && card.sessionId === sessionId)
          && !(previous && previous === publishForManifest(rec, original))) {
          let sameVersion = false;
          if (previous && !card) {
            const bytes = readText(original), manifest = parse(String(bytes));
            const hash = createHash('sha256').update(bytes).digest('hex');
            sameVersion = manifest?.work_id === id.workId && manifest.version === version &&
              manifest.task_id === id.taskId && manifest.session_id === sessionId &&
              (!adopted?.data.manifestSha256 || hash === adopted.data.manifestSha256) &&
              hash === previous.data.manifestBinding?.manifests?.[manifestPath];
            if (sameVersion && Object.values(rec.pipelines ?? {}).some(other => {
              const d = other.data;
              if (other === previous || other.kind !== 'publish' || d.manifestBinding?.owner !== publicationOwner(sid,rec) ||
                  d.manifestBinding.manifests[d.manifestPath] !== hash) return false;
              const scope = args.platforms ?? previous.data.card?.platforms ?? Object.keys(d.platforms ?? {});
              return scope.some(pf => {
                const row = d.platforms?.[pf];
                return row && (row.clicked || row.interrupted || row.support || row.stuck || row.toolNext === 'STATUS_READ_ONLY' ||
                  DONE_STATES.test(row.state) || MAYBE_SUBMITTED.test(row.state)) ||
                  unfinished(other,'publish').some(step => !step.platforms || step.platforms.includes(pf));
              });
            })) throw bindingError('PUBLISH_BINDING_AMBIGUOUS');
          }
          if (!sameVersion) {
            if (args.confirmationId || args.expectedPublishBinding || args.reupload) throw bindingError('PUBLISH_BINDING_CHANGED');
            manifestPath = original;
          }
        }
      }
      if (args.confirmationId && publishForManifest(rec, manifestPath)?.data.card?.card_id !== args.confirmationId)
        throw bindingError('PUBLISH_BINDING_CHANGED');
    }
    // A request to finish the original edit and then post targets that edit's output.
    // A standalone request to post a named older version still uses its own manifest.
    const edit = !namedVersions.size && !production && latest(rec, 'produce', item => item.status !== 'SUPERSEDED'
      && item.data.task?.sessionId === rec.identity?.sessionId && item.data.task?.taskId === rec.identity?.taskId
      && (!item.data.workId || item.data.workId === rec.identity?.workId));
    if (edit && edit.data.args) {
      const human = readArkTaskSource(exec, createArkSessionAuthority(ctx, config.workspace), {resolveContinuation:false});
      const text = human.rawText, clauses = taskClauses(text, {splitDataLabels:false});
      const finishEdit = continuationIntent(text, pipelineLineage(edit))
        && clauses.some(clause => /做完|剪完|出片|修复|原任务|原剪辑|原制作|完成(?:原|本|这|该)/u.test(clause) || newTaskIntent(clause));
      if (isHumanPublishTask(text) && (finishEdit || edit.data.humanSource === humanRequestSource(exec) && newTaskIntent(text))) {
        const stoppedAt = Date.parse(edit.data.stop?.requestedAt);
        if (edit.data.stop && !(Date.parse(human.capturedAt) > stoppedAt)) return fail('TASK_STOPPED', '原任务已停止。');
        // A completed work-card repair owns its own receipt, even when the earlier edit was stopped.
        const revision = edit.data.stop && versions(rec).findLast(v => v.sessionId === edit.data.task?.sessionId
          && v.workId === rec.identity?.workId);
        const bound = revision?.sessionId && revision.workId && revision.redoOf && await ctx.get('videoWorks')?.getBoundExecution?.(
          revision.workId, revision.version, {sessionId:revision.sessionId}, exec.signal);
        const receipt = bound?.receipt;
        if (receipt?.output_root && receipt.manifest_path && bound.status === 'COMPLETED'
          && sameIdentity(bound.task, edit.data.task) && bound.latestVersion === revision.version
          && bound.identities?.workActionRequest?.version === revision.redoOf
          && Date.parse(bound.completedAt) > stoppedAt) {
          manifestPath = resolve(receipt.output_root, receipt.manifest_path);
          repairedReceipt = receipt;
        } else if (!edit.data.adoptedOutput || !edit.data.manifestPath) {
          if (!edit.data.stop && edit.data.selectionContext && stepOutcomes(rec, edit.id)?.resumeFrom === 'cutPlan') {
            return selectionReply(edit, edit.data.selectionContext);
          }
          const editArgs = {...edit.data.args, platforms:args.platforms, publicationModes:args.publicationModes};
          const resumed = !edit.data.stop && await continuationAdmission('produce_video', edit.data.args, exec, rec);
          return resumed || produceVideo(editArgs, exec);
        } else {
          manifestPath = edit.data.manifestPath;
          production = edit;
        }
      }
    }
    if (!manifestPath && args.version !== undefined) manifestPath = versions(rec).find(v => v.version === args.version)?.manifestPath ?? await manifestOfVersion(exec, sid, rec, args.version);
    if (!manifestPath) manifestPath = versions(rec).at(-1)?.manifestPath ?? latest(rec, 'produce', x => x.data.manifestPath)?.data.manifestPath;
    if (!manifestPath) { // no Host record (a restart from an older build, a lost record): the editing Host's current work
      const tmp = pipe(rec, 'lookup', 'publish-current');
      const rd = await step(exec, sid, rec, tmp, 'read', 'video_settings', { request: { action: 'read', projection: 'metadata' } });
      const lv = rd.ok ? rd.value?.currentWork?.latestVersion : null;
      finish(sid, rec, tmp, 'DONE');
      if (Number.isInteger(lv) && lv >= 1) manifestPath = await manifestOfVersion(exec, sid, rec, lv);
    }
    if (!manifestPath) return fail('MANIFEST_REQUIRED', '还没有可发布的作品版本，请先出片或给出发布清单路径。', 'manifestPath');
    const previous = publishForManifest(rec, manifestPath);
    // Both a nested handoff and a separate publish call can target the completed edit.
    const produced = production ?? latest(rec, 'produce', item => item.data.manifestPath === (previous?.data.manifestPath ?? manifestPath));
    const stoppedEdit = latest(rec,'produce', item => item.data.stop && item.data.manifestPath === (previous?.data.manifestPath ?? manifestPath));
    const cleanupCard = previous?.status === 'NEEDS_CONFIRMATION' && previous.data.card;
    if (!args.confirmationId && cleanupCard?.platforms?.length &&
      cleanupCard.platforms.every(pf => previous.data.reupload?.platforms?.[pf]?.proof?.persisted === true)) {
      const human = readArkTaskSource(exec, createArkSessionAuthority(ctx, config.workspace), {resolveContinuation:false});
      const decision = publishConsentDecision(human.rawText, cleanupCard.platforms);
      if (decision === 'APPROVE' || decision === 'APPROVE_AND_REMEMBER')
        args = {...args, confirmationId:cleanupCard.card_id, reupload:true};
    }
    if (produced || namedVersions.size || namedWorks.size) {
      const human = readArkTaskSource(exec, createArkSessionAuthority(ctx, config.workspace));
      const card = previous?.data.card;
      const cardReply = card && args.confirmationId === card.card_id && publishConsentDecision(human.rawText, card.platforms);
      const requested = args.platforms?.length ? args.platforms : card?.platforms ?? Object.keys(previous?.data.platforms ?? {});
      if (requested.length && cardReply !== 'APPROVE' && cardReply !== 'APPROVE_AND_REMEMBER') {
        const platforms = productionPublishPlatforms(human, requested);
        if (!platforms.length) {
          if (stoppedEdit || previous?.data.stop) return fail('TASK_STOPPED','原任务已停止，已完成的成片保留。');
          const message = '已保留成片，本次未执行发布。';
          const outcome = {status:'DONE', publication:'NO_ACTION_THIS_TURN', manifestPath, upload_attempted:false, submit_attempted:false};
          return produced ? reply(produced, message, outcome) : {message, ...outcome};
        }
        args = {...args, platforms, ...(args.publicationModes ? {publicationModes:Object.fromEntries(
          Object.entries(args.publicationModes).filter(([platform]) => platforms.includes(platform)))} : {})};
      }
    }
    if (stoppedEdit || previous?.data.stop) {
      const human = readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
      const stops = [stoppedEdit?.data.stop, previous?.data.stop].filter(Boolean);
      const originalPlatforms = stoppedEdit?.data.publicationPlan?.platforms ?? Object.keys(previous?.data.platforms ?? {});
      const requested = args.platforms ?? Object.keys(previous?.data.platforms ?? {});
      const destinations = platformsNamedByUser(human.rawText, PLATFORMS, {requireAction:true});
      const allowed = destinations.length && isHumanPublishTask(human.rawText) ? destinations : originalPlatforms;
      const instruction = taskClauses(human.rawText).join('，'), hold = chatCancellationScope(instruction);
      if (!stops.every(stop => Date.parse(human.capturedAt) > Date.parse(stop.requestedAt))
        || !continuationIntent(human.rawText,pipelineLineage(stoppedEdit ?? previous))
        || hold?.platforms === null || /(?:只|仅)\s*剪辑/u.test(instruction)
        || !requested.length || requested.some(pf => !allowed.includes(pf) || hold?.platforms?.includes(pf))) return fail('TASK_STOPPED','原任务已停止，已完成的成片保留。');
    }
    const expected = args.expectedPublishBinding ?? production?.data.publishBinding;
    if (previous) assertPublication(sid,previous,expected);
    else if (expected !== undefined) throw bindingError('PUBLISH_BINDING_MISSING');
    let initialHash;
    if (!previous) {
      try { initialHash=manifestDigest(manifestPath); }
      catch { throw bindingError('PUBLISH_MANIFEST_UNAVAILABLE'); }
    }
    if (repairedReceipt && repairedReceipt.manifest_sha256 !== (previous?.data.manifestBinding?.manifests?.[manifestPath] ?? initialHash))
      throw bindingError('PUBLISH_MANIFEST_CHANGED');
    const p = previous ?? pipe(rec, 'publish', digest(manifestPath));
    p.data.manifestPath = manifestPath; p.data.platforms ??= {};
    if (!previous) p.data.manifestBinding={owner:publicationOwner(sid,rec),manifests:{[manifestPath]:initialHash}};
    const execution=production && executionOf(rec,production);
    if(execution){
      const binding=publicationBinding(sid,rec,p);
      if(binding.status!=='VERIFIED')throw bindingError(binding.reason);
      const owner=currentOwner();owner?.assertCurrent();
      if(!owner)throw Object.assign(new Error('MEMBERSHIP_LOGIN_REQUIRED'),{code:'MEMBERSHIP_LOGIN_REQUIRED'});
      linkTaskRunPublication(rec,{runId:execution.key,ownerKey:settingsHash(owner.accountOwner),parentPipelineId:production.id,pipelineId:p.id});
    }
    save(sid,rec);
    let platforms = args.platforms?.length ? [...new Set(args.platforms)] : Object.keys(p.data.platforms);
    // A card answer is valid for exactly the platforms that card showed (publish-intent.v2 binding, kept on the Host side too).
    const shown = args.confirmationId && p.data.card?.card_id === args.confirmationId ? p.data.card.platforms : null;
    if (shown?.length) {
      if (!args.platforms?.length) platforms = [...shown];
      const extra = platforms.filter(pf => !shown.includes(pf)), missing = shown.filter(pf => !platforms.includes(pf));
      if (extra.length || missing.length) return fail('CARD_PLATFORMS_MISMATCH', `这张确认卡只对 ${shown.map(pf => PF_CN[pf] ?? pf).join('、')} 有效；${extra.length ? `${extra.map(pf => PF_CN[pf] ?? pf).join('、')} 需要新的确认卡。` : '请按卡上的平台发布。'}`, 'platforms');
    }
    if (!platforms.length) return fail('PLATFORMS_REQUIRED', '请确认要发布到哪些平台。', 'platforms');
    // An outright republication instruction in the current human message opens one new publication intent for the
    // platforms it covers, once per message and with no limit on later instructions. The earlier root, card and platform
    // rows are kept in republications, and no earlier submission is treated as absent. Every other platform keeps the
    // root intent it was published under, so its own recovery continues unchanged.
    const republishHuman=!args.confirmationId&&!args.reupload?recoveryHuman(exec):null;
    if(republishHuman?.key){
      const rows=p.data.platforms,submitted=pf=>DONE_STATES.test(String(rows[pf]?.state))||MAYBE_SUBMITTED.test(String(rows[pf]?.state))||rows[pf]?.clicked===true;
      const due=intentionalRepublishPlatforms(republishHuman.text,platforms).filter(pf=>submitted(pf)
        &&!(p.data.republications??[]).some(r=>r.source===republishHuman.key&&r.platforms.includes(pf)));
      if(due.length){
        (p.data.republications??=[]).push({source:republishHuman.key,at:now(),platforms:due,
          prior:structuredClone({roots:Object.fromEntries(due.map(pf=>[pf,rootIntentOf(p,pf)])),card:p.data.card??null,platforms:Object.fromEntries(due.map(pf=>[pf,rows[pf]]))})});
        for(const pf of Object.keys(rows))if(!due.includes(pf)&&!rows[pf].root&&p.data.taskIntentId)rows[pf].root=p.data.taskIntentId;
        delete p.data.taskIntentId;
        if(p.data.card?.platforms?.some(pf=>due.includes(pf)))delete p.data.card;
        // `looked` keeps the status read that precedes a first publication from adopting the earlier submission again.
        for(const pf of due)rows[pf]={state:null,intentId:null,failures:{},looked:manifestPath,...(rows[pf].manifestPath?{manifestPath:rows[pf].manifestPath}:{})};
        save(sid,rec);
      }
    }
    const qualityHolds = new Map();
    function reviewBeforeWrite(targets) {
      if (!targets.length) return null;
      const session = exec.agent.session;
      const manifest = readPublicationReviewManifest(p, manifestPath, session);
      if (!manifest) return null;
      // Keep older unscoped policies readable. A later instruction for one
      // destination overrides only that destination until the next general rule.
      const previous = p.data.platformSubtitleChecks;
      const instructions = [...publicationQualityInstructions(manifest, session, events)];
      for (const rule of instructions) {
        if (rule.key === 'subtitleSync') {
          const policy = { enabled:rule.enabled, sourceSeq:rule.sourceSeq,
            manifestSha256:p.data.manifestBinding.manifests[manifestPath] };
          if (rule.platform) {
            const checks = p.data.platformSubtitleChecks ??= {};
            checks[rule.platform] = { ...(checks[rule.platform] ?? {}), subtitleSyncPolicy:policy };
          } else {
            p.data.subtitleSyncPolicy = policy;
            delete p.data.platformSubtitleChecks;
          }
          continue;
        }
        if (rule.key !== 'subtitle') continue;
        const policy = { enabled:rule.enabled, confirmInferred:rule.confirmInferred,
          sourceSeq:rule.sourceSeq, manifestSha256:p.data.manifestBinding.manifests[manifestPath] };
        if (rule.platform) {
          const checks = p.data.platformSubtitleChecks ??= {};
          checks[rule.platform] = { subtitlePolicy:policy, subtitleReview:previous?.[rule.platform]?.subtitleReview };
        } else {
          p.data.subtitlePolicy = policy;
          delete p.data.platformSubtitleChecks;
        }
      }
      const reviewed = new Map();
      for (const platform of targets) {
        const scope = p.data.platformSubtitleChecks?.[platform] ?? p.data;
        if (!reviewed.has(scope)) reviewed.set(scope, publicationSubtitleReview(p, manifest, manifestPath, session, events, message, raw, scope));
        const subtitles = reviewed.get(scope);
        const hold = !subtitles && mediaHoldForPlatform(manifest, instructions, platform);
        if (subtitles) qualityHolds.set(platform, subtitles);
        else if (hold) qualityHolds.set(platform, { ...fail(hold.code, hold.message, 'quality'), quality: hold });
      }
      // The confirmation and reupload protocols bind their original set of platforms.
      if (qualityHolds.size && (qualityHolds.size === platforms.length || shown || args.reupload)) {
        finish(sid, rec, p, 'NEEDS_INPUT');
        return qualityHolds.values().next().value;
      }
      return null;
    }
    const interruptedWrites = unfinished(p, 'publish');
    const pendingWrites = platforms.filter(platform => {
      const row = p.data.platforms[platform];
      return !interruptedWrites.some(step => step.platforms?.includes(platform))
        && !(row?.clicked || row?.interrupted || DONE_STATES.test(row?.state) || MAYBE_SUBMITTED.test(row?.state));
    });
    if (pendingWrites.length) {
      const review = reviewBeforeWrite(pendingWrites);
      if (review) return review;
    }
    // Visibility / 定时 (C-6, v0.3 §2.1): checked, frozen and written into a new manifest before any card or publish call.
    // A refusal makes no call at all; a value is never changed silently. Choices stay with this publish (the card binds
    // the frozen time), and a new choice means a new manifest and a new card.
    const checked = validateChoices(args.publicationModes, platforms);
    if (checked.error) return { status: 'NEEDS_INPUT', ...checked };
    if (args.publicationModes) p.data.choices = { ...(p.data.choices ?? {}), ...args.publicationModes };
    const beforeModes=publicationBinding(sid,rec,p);
    const checkModes=()=>{originalCalls.get(sid)?.check(rec,p);return assertPublication(sid,p,beforeModes.revision);};
    const prep = await prepareModes(p, manifestPath, platforms, checkModes);
    checkModes();
    if (prep?.path) {
      const hash=manifestDigest(prep.path), prior=p.data.manifestBinding.manifests[prep.path];
      if (prior && prior!==hash) throw bindingError('PUBLISH_MANIFEST_CHANGED');
      p.data.manifestBinding.manifests[prep.path]=hash;
    }
    if (prep?.error) return { status: 'NEEDS_INPUT', error: prep.error };
    // Reopening a completed draft-recovery request should display its saved receipt.
    if (args.reupload && !args.publicationModes && platforms.every(pf =>
      p.data.reupload?.platforms?.[pf]?.state === 'CLOSED' && (DONE_STATES.test(p.data.platforms[pf]?.state)
        || p.data.platforms[pf]?.clicked && p.data.platforms[pf]?.state==='UNKNOWN_AFTER_SUBMIT'))) {
      return publishResult(sid,rec,p,platforms,{via});
    }
    p.status = 'RUNNING'; save(sid, rec);
    const st = pf => (p.data.platforms[pf] ??= { state: null, intentId: null, failures: {} });
    // A platform interrupted mid-call (STARTED, no result) may have uploaded or submitted: status-read only.
    // `interrupted` marks an unknown that came from our own crash (not a platform-reported unknown after a click).
    for (const s of unfinished(p, 'publish')) { s.state = 'UNKNOWN'; for (const pf of s.platforms ?? []) if (!DONE_STATES.test(String(st(pf).state))) { st(pf).state = 'UNKNOWN'; st(pf).interrupted = true; } }
    const firstReadWithoutIntent = platforms.every(pf => { const s = st(pf); return s.state === 'READ_UNCERTAIN' && !s.intentId
      && !s.clicked && !s.interrupted && !s.support && !s.stuck && !unfinished(p, 'publish').some(step => step.platforms?.includes(pf)); });
    if(args.reupload===true && !firstReadWithoutIntent){
      if(args.confirmationId){
        if(!p.data.reupload||p.data.card?.card_id!==args.confirmationId
          ||platforms.some(pf=>p.data.reupload.platforms[pf]?.state!=='CLOSED'))
          return fail('REUPLOAD_CONFIRMATION_MISMATCH','重传确认必须属于本次已核实的旧页收口。','confirmationId');
      }else{
        const previousCleanup = p.data.reupload;
        const saved = previousCleanup?.resolution;
        const reuseCleanup = saved && (args.intentResolution === undefined || sameIdentity(args.intentResolution, saved) ||
          sameIdentity(args.intentResolution, {...saved,cleanupFacts:saved.cleanupFacts.map(({platform,kind}) => ({platform,kind}))})) &&
          previousCleanup.resolution.cleanupFacts?.length === platforms.length && platforms.every(pf => {
            const entry = previousCleanup.platforms?.[pf];
            return entry?.state === 'CLOSED' && entry.proof?.persisted === true && entry.binding?.platform === pf &&
              entry.binding.submit_attempted === false && entry.binding.task_intent_id === rootIntentOf(p,pf) &&
              typeof entry.binding.intent_id === 'string' && entry.binding.intent_id === st(pf).intentId &&
              entry.binding.manifest_sha256 === manifestDigest(prep?.path ?? manifestPath);
          });
        const resolution = reuseCleanup ? previousCleanup.resolution : args.intentResolution;
        if(!resolution||!Array.isArray(resolution.cleanupFacts)||!Array.isArray(resolution.repostDeletedPlatforms)
          ||resolution.repostDeletedPlatforms.length||resolution.cleanupFacts.length!==platforms.length
          ||Object.keys(resolution).some(k=>!['cleanupFacts','repostDeletedPlatforms'].includes(k))
          ||platforms.some(pf=>resolution.cleanupFacts.filter(f=>f?.platform===pf&&f.kind==='DRAFT_ABSENT').length!==1))
          return fail('REUPLOAD_CLEANUP_FACT_REQUIRED','需要本次各平台旧草稿已清理的真实用户说明；不能据“重新上传”猜测草稿缺失。','intentResolution');
        const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
        const resolved={cleanupFacts:resolution.cleanupFacts.map(f=>({...f,source:f.source??{humanMessageId:human.humanMessageId}})),repostDeletedPlatforms:[]};
        const requestSource=humanRequestSource(exec);
        if(!reuseCleanup && p.data.reupload?.requestSource!==requestSource){
          if(p.data.reupload)(p.data.reuploadHistory??=[]).push(structuredClone(p.data.reupload));
          p.data.reupload={requestSource,resolution:resolved,platforms:{}};
        }else if(!sameIdentity(p.data.reupload.resolution,resolved))return fail('REUPLOAD_INPUT_CHANGED','同一次重传的草稿来源不能变化。','intentResolution');
        for(const pf of platforms){
          const state=st(pf),kept=p.data.reupload.platforms[pf];
          if(state.support||state.stuck||state.clicked||state.interrupted||state.toolNext==='STATUS_READ_ONLY'||MAYBE_SUBMITTED.test(String(state.state))||DONE_STATES.test(String(state.state))
            ||unfinished(p,'publish').some(s=>s.platforms?.includes(pf)))
            return fail('REUPLOAD_OUTCOME_UNSAFE','原平台仍有提交、停止或未决结果，只能核对原状态。','reupload');
          if(kept?.state==='CLOSED')continue;
          const mp=state.manifestPath??prep?.path??manifestPath;
          const found=await step(exec,sid,rec,p,'status','platform_publish_reupload_binding_read',
            {manifestPath:mp,platform:pf,...(state.intentId?{intentId:state.intentId}:{})});
          if(!found.ok)return {...publishResult(sid,rec,p,platforms,{via}),error:{code:found.code,message:found.message},status:'NEEDS_ATTENTION'};
          const binding=found.value;
          if(binding?.schema_version!=='baishang-reupload-binding.v1'||binding.platform!==pf||!binding.intent_id||!binding.task_intent_id)
            throw bindingError('REUPLOAD_BINDING_INVALID');
          const entry=p.data.reupload.platforms[pf]={state:'CHECKED',binding:structuredClone(binding),original:structuredClone(state)};
          save(sid,rec);
          const closed=binding.abandonment_proof?{ok:true,value:{proof:binding.abandonment_proof}}:
            await step(exec,sid,rec,p,'reconcile','platform_publish_reconcile_deleted_draft',
              {manifestPath:mp,platform:pf,intentId:binding.intent_id,intentResolution:p.data.reupload.resolution});
          if(!closed.ok)return {...publishResult(sid,rec,p,platforms,{via}),error:{code:closed.code,message:closed.message},status:'NEEDS_ATTENTION'};
          if(closed.value?.schema_version==='publish-preflight-result.v1'&&['CHROME_REQUIRED','LOGIN_REQUIRED'].includes(closed.value.status)){
            state.toolNext='USER_LOGIN';
            const task=publishResult(sid,rec,p,platforms,{via,login:closed.value});
            return {...closed.value,publish_task:task};
          }
          if(!closed.value?.proof?.persisted)throw bindingError('REUPLOAD_PROOF_MISSING');
          entry.state='CLOSED';entry.proof=structuredClone(closed.value.proof);
          if(state.toolNext==='USER_LOGIN')delete state.toolNext;
          state.state=null;state.looked=manifestPath;state.error=undefined;
          save(sid,rec);
        }
      }
    }
    // Look before the first write (FOLLOWUP-C-5): a platform the Host has no state for, on a manifest it did not just
    // render, may already have an intent (an upload on its page, a submit) from before a restart or from another path.
    // A read-only status check comes first; only a check that finds nothing allows a new direct publish.
    const boundPageReads = new Set(), blind = new Set();
    // A separate publish call can follow this Host's newly completed render.
    // An unreadable management page is not a submitted attempt. Reopen only
    // that original output's first confirmation, never an existing write/intent.
    const unsubmittedOutput = () => {
      if (p.data.card || p.data.taskIntentId || p.data.stepsPruned || p.steps.some(step => step.name !== 'platform_publish_status_read' || step.state !== 'DONE')
        || Object.values(p.data.platforms).some(row => row.intentId || row.clicked || row.interrupted || row.support || row.stuck
          || row.state && !['UNKNOWN_AFTER_SUBMIT','READ_UNCERTAIN'].includes(row.state))) return;
      const hash = manifestDigest(manifestPath), candidates = Object.values(rec.pipelines ?? {}).filter(candidate => {
        const d = candidate.data, a = d?.adoptedOutput, v = versions(rec).find(version => version.version === d?.version);
        const restored=candidate.kind==='produce'&&candidate.status==='DONE'&&a&&d.manifestPath===manifestPath&&recoveredCoverVideo(candidate,hash);
        return candidate.kind === 'produce' && candidate.status === 'DONE' && (d.freshManifest === manifestPath||restored)
          && d.manifestPath === manifestPath && d.manifestSha256 === hash && a?.manifestSha256 === hash
          && /^[a-f0-9]{64}$/.test(a.requestSha256 ?? '') && /^[a-f0-9]{64}$/.test(d.videoSha256??(restored?d.deliveryFile.sha256:''))
          && typeof a.operationId === 'string' && a.operationId.length > 0
          && a.task?.sessionId === rec.identity?.sessionId && a.task?.taskId === rec.identity?.taskId
          && a.workId === rec.identity?.workId && a.workId === d.workId && a.version === d.version
          && v?.workId === a.workId && v.sessionId === a.task.sessionId && v.taskId === a.task.taskId && v.manifestPath === manifestPath;
      });
      if (candidates.length !== 1 || Object.values(rec.pipelines ?? {}).some(other => other !== p && other.kind === 'publish'
        && Object.values(other.data?.manifestBinding?.manifests ?? {}).includes(hash)
        && (other.data.taskIntentId || other.data.stepsPruned || other.steps.some(step => step.name !== 'platform_publish_status_read' || step.state !== 'DONE')
          || Object.values(other.data?.platforms ?? {}).some(row => row.intentId || row.clicked || row.interrupted)))) return;
      if(candidates[0].data.freshManifest!==manifestPath)adoptCoverVideo(candidates[0],candidates[0].data.deliveryFile);
      return candidates[0].data;
    };
    const firstConfirmationRead = (v, pf) => {
      const output = unsubmittedOutput();
      return output && ['baishang-publish-status-read-receipt.v1', 'baishang-management-status-read.v1'].includes(v.schema_version)
        && ['UNRESOLVED', 'READ_UNCERTAIN'].includes(v.status) && v.platform === pf
        && v.package_id === output.adoptedOutput.task.taskId && v.manifest_sha256 === output.manifestSha256
        && v.source_video_sha256 === output.videoSha256 && !v.intent_id && !v.intentId && v.publish_task?.task_id === null
        && v.external_writes_performed === false && v.upload_attempted === false && v.submit_attempted === false
        && v.compose_scope?.status === 'CLEAR_AT_OBSERVATION' && v.compose_scope.blocker === null
        && v.inspection?.duplicate_found !== true && !(v.management_rows > 0) && !v.management_row
        && v.inspection?.remote_effect !== 'PRESENT' && v.inspection?.decision !== 'REMOTE_EFFECT_PRESENT';
    };
    const priorChild = p.data.platforms.kuaishou;
    const recheckCompletion = priorChild?.state === 'FAILED_NO_WRITE' && priorChild.toolNext === 'NEW_CARD'
      && priorChild.interrupted === false && p.steps.some(({originalCompletion}) => originalCompletion?.kind === 'VERIFIED_BEFORE_FILE_COMPLETION'
        && (!originalCompletion.sourceIntentId || originalCompletion.sourceIntentId === priorChild.intentId));
    if (!fresh) for (const pf of platforms) {
      const s = st(pf);
      // These existing children have a dedicated receipt or support read below.
      if (pf === 'kuaishou' && s.intentId && !s.clicked && (s.state === 'FAILED_NO_WRITE' && (s.toolNext === 'STATUS_READ_ONLY' || s.toolNext === 'NEW_CARD' && (s.interrupted || recheckCompletion))
        || s.state === 'FILE_SELECTED' && s.support && !s.interrupted)) continue;
      const unknown = MAYBE_SUBMITTED.test(String(s.state)) || s.clicked || s.interrupted === true || UNKNOWN_RETRY.test(s.error?.code ?? '');
      if ((s.state || s.intentId || s.looked === manifestPath) && !unsubmittedOutput() && !unknown) continue;
      const interruptedPage = pf === 'kuaishou' && s.state === 'UNKNOWN' && s.interrupted === true;
      const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath, platform: pf, ...(s.intentId ? { intentId: s.intentId } : {}) });
      // Cannot see the platform: do not write blind this time; report the error (the next call looks again).
      if (!r.ok) { blind.add(pf); s.error = { code: r.code, message: r.message }; continue; }
      s.looked = manifestPath;
      const v = r.value ?? {}, produced = Object.values(rec.pipelines ?? {}).find(item => item.kind === 'produce' && item.data.manifestPath === manifestPath);
      if (interruptedPage && s.interrupted === false && v.schema_version === 'baishang-kuaishou-bound-status-read.v1') {
        // step verified the original child and its current bound page before clearing interrupted.
        takeRows(v, [pf], st, false, true); boundPageReads.add(pf); continue;
      }
      const manifestSha256 = produced?.data.adoptedOutput?.manifestSha256, videoSha256 = produced?.data.videoSha256;
      // A repaired version can have an owned publish manifest without a produce pipeline of its own.
      // This read resolves the earlier upload outcome only. The next request still needs the normal card.
      if (pf === 'wechat_channels' && s.error?.code === 'WECHAT_UPLOAD_CALL_UNCERTAIN'
        && RESUMABLE.test(String(s.state)) && v.schema_version === 'baishang-bound-compose-status-read.v1') {
        const row = v.publish_task?.platforms?.[pf], inspection = v.inspection;
        const content = readText(manifestPath), media = parse(String(content));
        if (v.status === 'BOUND_COMPOSE_INSPECTED' && v.platform === pf && v.intent_id === s.intentId
          && /^[a-f0-9]{64}$/.test(s.intentId ?? '') && v.receipt_persisted === true
          && v.manifest_sha256 === p.data.manifestBinding.manifests[manifestPath]
          && createHash('sha256').update(content).digest('hex') === v.manifest_sha256
          && /^[a-f0-9]{64}$/.test(media?.video?.sha256 ?? '') && media.video.sha256 === v.source_video_sha256
          && v.external_writes_performed === false && v.upload_attempted === false && v.submit_attempted === false
          && inspection?.read_completed === true && inspection.bound_page_verified === true
          && inspection.binding_state === 'FILE_BOUND' && inspection.submit_attempt_count === 0
          && row?.publication === 'NOT_SUBMITTED' && row.may_have_submitted === false && row.next === 'RESUME'
          && RESUMABLE.test(String(row.state)) && !s.clicked && !s.support && !s.stuck) {
          s.state = row.state; s.interrupted = false; s.toolNext = 'RESUME'; s.error = undefined;
        }
        blind.add(pf); continue;
      }
      const blocker = v.compose_scope?.blocker;
      const exactBoundPage = pf==='wechat_channels' && v.platform===pf && v.schema_version==='baishang-management-status-read.v1'
        && v.manifest_sha256===p.data.manifestBinding.manifests[manifestPath] && v.source_video_sha256===videoSha256
        && v.inspection?.read_completed===true && v.external_writes_performed===false && v.submit_attempted===false
        && v.compose_scope?.status==='BLOCKED' && /^[a-f0-9]{64}$/.test(s.intentId??'') && blocker?.intent_id===s.intentId
        && blocker.state==='FILE_BOUND' && blocker.submit_attempt_count===0
        && !s.clicked && !s.stuck && !s.support;
      if (unknown && exactBoundPage && !DONE_STATES.test(String(v.state??v.status??''))) {
        s.state='FILE_BOUND'; s.interrupted=false; s.toolNext='RESUME'; s.error=undefined;
        continue;
      }
      if (unknown && (v.compose_scope?.status === 'BLOCKED' || !manifestSha256 || manifestSha256 !== p.data.manifestBinding.manifests[manifestPath]
        || videoSha256 && v.source_video_sha256 && videoSha256 !== v.source_video_sha256)) { blind.add(pf); continue; }
      s.error = undefined;
      if (firstConfirmationRead(v, pf)) { s.state = null; delete s.toolNext; continue; }
      if (/^NOT_SUBMITTED$/.test(String(v.state ?? '')) && !uncertainStatusRead(v) && !v.intent_id && !(v.management_rows > 0) && !v.management_row) continue;
      takePlatform(s, v, true);
    }
    // A support stop can only be lifted by the App's separate human-confirmed path.
    // Refresh its durable row before deciding; the pipeline never clears the PB09 hold.
    for (const pf of platforms) {
      const s = st(pf);
      if (!s.support || boundPageReads.has(pf)) continue;
      const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', {
        manifestPath: s.manifestPath ?? manifestPath, platform: pf, ...(s.intentId ? { intentId: s.intentId } : {}) });
      if (r.ok) takeRows(r.value, [pf], st, false, true);
    }
    const direct = [], resumes = [], reads = [];
    for (const pf of platforms) {
      const s = st(pf);
      if (s.error?.code === 'DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID' && !args.confirmationId) s.toolNext = 'NEW_CARD';
      if (DONE_STATES.test(String(s.state))) continue;
      const unknown = MAYBE_SUBMITTED.test(String(s.state)) || s.interrupted === true || UNKNOWN_RETRY.test(s.error?.code ?? '');
      if (blind.has(pf)) continue;
      // Native direct preflight rechecks the signed-in account on this invocation.
      const recheckLogin = s.error?.code === 'LOGIN_REQUIRED' && s.state === 'PREFLIGHT'
        && s.toolNext === 'USER_LOGIN' && !s.intentId && !s.clicked && !s.interrupted && !s.stuck && !s.support;
      if (unknown || s.clicked || s.state === 'READ_UNCERTAIN' || pf === 'kuaishou' && recheckCompletion) reads.push(pf);
      else if (s.error?.code === 'DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID') {
        if (s.intentId) resumes.push(pf); else direct.push(pf);
      } else if (!recheckLogin && /MISMATCH|DRIFT|CHANGED|INVALID|UNSAFE|BLOCKED|REQUIRED/u.test(s.error?.code ?? '')) continue;
      else if (s.state==='FAILED_NO_WRITE'&&(s.toolNext==='STATUS_READ_ONLY'||pf==='kuaishou'&&s.interrupted===true)) reads.push(pf);
      else if (s.stuck || s.support) continue;
      else if (RESUMABLE.test(String(s.state)) && s.intentId) resumes.push(pf);
      else direct.push(pf);
    }
    let card = null, login = null;
    for (const pf of reads) {
      const s = st(pf), sourceIntent = s.intentId;
      const heldBeforeFile = pf === 'kuaishou' && s.state === 'FAILED_NO_WRITE' && (s.interrupted === true || recheckCompletion);
      const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath: s.manifestPath ?? manifestPath, platform: pf, ...(s.intentId ? { intentId: s.intentId } : {}) });
      if (!r.ok || blind.has(pf)) continue;
      // A negative status lookup cannot prove an interrupted write never reached the platform.
      const v = r.value ?? {};
      if (s.interrupted && /^NOT_SUBMITTED$/.test(String(v.state ?? ''))) continue;
      if(v.schema_version!=='baishang-kuaishou-bound-status-read.v1'||!takeRows(v,[pf],st,false,true))takePlatform(s,v,true,v,p.steps);
      if (!heldBeforeFile && DONE_STATES.test(String(s.state))) s.interrupted = false;
      if(RESUMABLE.test(String(s.state))&&!s.interrupted&&!s.clicked&&!s.support&&!s.stuck)resumes.push(pf);
      if (heldBeforeFile && s.interrupted === false && s.state === 'FAILED_NO_WRITE' && s.toolNext === 'NEW_CARD' && !s.clicked && !s.support && !s.stuck
        && matchesCompletedCall(p.steps, v.original_execution, sourceIntent)) direct.push(pf);
    }
    // A read can resolve an interrupted attempt into a pending write.
    {
      const resolved = [...new Set([...resumes, ...direct])].filter(pf => !pendingWrites.includes(pf));
      const review = reviewBeforeWrite(resolved);
      if (review) return review;
    }
    for (const pf of new Set(resumes)) {
      if (qualityHolds.has(pf)) continue;
      const sArgs = { manifestPath: st(pf).manifestPath ?? manifestPath, platform: pf, intentId: st(pf).intentId, ...(args.confirmationId ? { confirmationId: args.confirmationId } : {}) };
      const r = await stepPublish(exec, sid, rec, p, 'publish', 'platform_publish_resume_compose', sArgs, [pf]);
      if (r.value?.publish_task?.login) login = r.value.publish_task.login;
      if (isCard(r.value)) { card = confirmationView(r.value); if (card?.card_id) p.data.card = { card_id: card.card_id, platforms: card.platforms ?? [pf] }; takeRows(r.value, platforms, st, true); continue; }
      if (!r.ok && r.code === 'ORIGINAL_TARGET_MISSING') { // the user cleared the draft page: close the unsubmitted binding, then publish anew
        const mp = st(pf).manifestPath ?? manifestPath;
        const rd = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath: mp, platform: pf, intentId: st(pf).intentId });
        if (rd.ok && rd.value?.submitted === false) {
          const rc = await step(exec, sid, rec, p, 'reconcile', 'platform_publish_reconcile_deleted_draft', { manifestPath: mp, platform: pf, intentId: st(pf).intentId });
          if (rc.ok) { st(pf).state = null; direct.push(pf); continue; }
        }
      }
      if (!r.ok) noteFailure(st(pf), r);
      else if (!takeRows(r.value, [pf], st)) takePlatform(st(pf), r.value);
    }
    // One call per root intent: platforms published again under a newer intent never share a call with platforms
    // that are still under an earlier one.
    const directGroups = new Map();
    for (const pf of direct) {
      if (qualityHolds.has(pf)) continue;
      const root = rootIntentOf(p, pf);
      directGroups.set(root, [...(directGroups.get(root) ?? []), pf]);
    }
    for (const [groupRoot, group] of directGroups) {
      const ownRoot = group.some(pf => st(pf).root);
      // With a visibility/定时 choice the call goes with the manifest that holds the frozen modes, and asserts exactly
      // those modes for exactly the platforms of this call (v0.3 §2.1: the tool argument never overrides the manifest).
      const mp = prep?.path ?? manifestPath;
      const modes = prep?.path ? Object.fromEntries(group.map(pf => [pf, modeOf(prep.manifest, pf)])) : undefined;
      const reupload=p.data.reupload&&group.some(pf=>p.data.reupload.platforms[pf]?.state==='CLOSED');
      const dArgs = { manifestPath: mp, platforms: group, ...(modes ? { publicationModes: modes } : {}), ...(args.confirmationId ? { confirmationId: args.confirmationId } : {}), ...(args.planApproval ? { planApproval: true } : {}), ...(groupRoot ? { taskIntentId: groupRoot } : {}),...(reupload?{intentResolution:p.data.reupload.resolution}:{}) };
      for (const pf of group) st(pf).manifestPath = mp;
      const r = await stepPublish(exec, sid, rec, p, 'publish', 'platform_publish_direct', dArgs, group);
      const task = r.value?.publish_task;
      if (task?.login) login = task.login;
      if (task?.task_id && !ownRoot) p.data.taskIntentId = task.task_id;
      if (isCard(r.value)) { card = confirmationView(r.value); if (card.card_id) p.data.card = { card_id: card.card_id, platforms: card.platforms ?? group }; takeRows(r.value, platforms, st, true); }
      else if (!r.ok) for (const pf of group) noteFailure(st(pf), r);
      else {
        if (!ownRoot) p.data.taskIntentId = task?.task_id ?? r.value.task_intent_id ?? r.value.task_id ?? p.data.taskIntentId;
        // ALREADY_SUBMITTED / NEEDS_SUPPORT (v0.3 §3) arrive here as normal results: the rows say read only or stop.
        if (!takeRows(r.value, platforms, st)) {
          // A whole-call answer without rows still decides for every platform of this call (fail closed).
          if (r.value?.status === 'ALREADY_SUBMITTED') for (const pf of group) takePlatform(st(pf), { state: 'UNKNOWN_AFTER_SUBMIT', may_have_submitted: true, next: 'STATUS_READ_ONLY' });
          else if (r.value?.status === 'NEEDS_SUPPORT') for (const pf of group) takePlatform(st(pf), { next: 'NEEDS_SUPPORT', error: r.value.error });
          else for (const [pf, v] of Object.entries(r.value.platforms ?? r.value.results ?? {})) if (platforms.includes(pf)) takePlatform(st(pf), v);
        }
      }
    }
    save(sid, rec);
    const result=publishResult(sid, rec, p, platforms, { card, login, via, qualityHolds });
    if (production && result.publishBinding.status==='VERIFIED') { production.data.publishBinding=result.publishBinding.revision; save(sid,rec); }
    return result;
  }
  const isCard = v => v?.status === 'CONFIRMATION_REQUIRED' || v?.publish_task?.overall === 'NEEDS_CONFIRMATION';
  function managementReadView(value,platform,intentId) {
    // A Douyin status read that could not resolve the work still reports what its own read covered: the pagination
    // scope it reached and, separately, the account identity check. Both stay observations of this platform and
    // manifest; neither is a receipt of the intent, and an unbound read is never promoted to one.
    if(platform==='douyin'&&value?.schema_version==='baishang-publish-status-read-receipt.v1'&&value.platform===platform
      &&value.external_writes_performed===false&&value.upload_attempted===false&&value.submit_attempted===false){
      const inspection=value.inspection??{},failures=Array.isArray(inspection.evidence?.inspection_failures)?inspection.evidence.inspection_failures:[];
      const failure=failures.find(row=>row?.stage==='MANAGEMENT_READ')??null,observation=failure?.management_read_observation??null;
      const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
      const listRead=failure&&(typeof failure.filter_reason==='string'||observation)?{
        complete:false,reason:typeof failure.filter_reason==='string'?failure.filter_reason:null,
        exhaustion_detail:typeof failure.filter_exhaustion_detail==='string'?failure.filter_exhaustion_detail:null,
        scope:typeof observation?.scope==='string'?observation.scope:null,
        rows_seen:count(observation?.rowCount),matches:count(observation?.matchingRowCount),
        raw_visible_rows:count(observation?.rawVisibleRowCount),matching_row_latched:observation?.matchingRowLatched===true,
        proof_kind:typeof observation?.proofKind==='string'?observation.proofKind:null}:null;
      const identity=failure?.account_identity??null;
      const identityView=identity&&typeof identity.reason==='string'?{
        reason:identity.reason,scope:typeof inspection.scope==='string'?inspection.scope:null,
        diagnostic_only:identity.diagnostic_only===true,publication_or_retry_permission:false,
        id_matches:identity.checks?.id_matches===true}:null;
      if(!listRead&&!identityView)return null;
      return {schema_version:'baishang-douyin-management-read-view.v1',status:typeof value.status==='string'?value.status:null,
        observed_at:typeof value.observed_at==='string'?value.observed_at:null,
        bound_to_intent:typeof value.intent_id==='string'&&value.intent_id===intentId,
        ...(listRead?{list_read:listRead}:{}),...(identityView?{identity:identityView}:{}),
        final_publication_verified:inspection.final_publication_verified===true,
        diagnostic_only:true,publication_or_retry_permission:false};
    }
    if(platform!=='kuaishou'||value?.schema_version!=='baishang-management-status-read.v1'||value.platform!==platform||value.intent_id!==intentId||
      value.external_writes_performed!==false||value.upload_attempted!==false||value.submit_attempted!==false)return null;
    const d=value.inspection?.management_read;
    const list=d?.list_read, sample=d?.last_sample;
                if(list?.schema_version!=='huizuo-list-read.v1'||list.complete!==false||!['SEARCH','FULL_LIST'].includes(list.method)||list.range!=='LAST_365_DAYS')return null;
                const reason=['READ_FAILED','LOGIN_PROMPT','BLOCKED_UI','PAGE_ERROR','AMBIGUOUS_PAGE','ROWS_TRUNCATED','LIST_NOT_EXHAUSTED','FILTER_NOT_APPLIED','NO_STABLE_PROOF','TIMEOUT','SCOPE_UNVERIFIED','ACCOUNT_UNVERIFIED','PAGE_CHANGED'].includes(list.reason)?list.reason:'READ_FAILED';
                return {list_read:{schema_version:list.schema_version,complete:false,method:list.method,range:list.range,reason,
                  ...Object.fromEntries(['items_seen','matches'].map(k=>[k,Number.isSafeInteger(list[k])&&list[k]>=0?list[k]:null]))},
                  last_sample:sample?{
                    ...Object.fromEntries(['readinessKnown', 'listRootVerified', 'rowsScopedToList', 'emptyScopedToList', 'rowDomMounted', 'emptyStateVisible', 'loginBlocked', 'loadingOrErrorVisible', 'loadingVisible', 'errorVisible', 'operatorBlocked', 'listReady', 'resultSetComplete', 'filterQueryBound', 'rowsTruncated'].map(k=>[k,typeof sample[k]==='boolean'?sample[k]:null])),
                    ...Object.fromEntries(['rawVisibleRowCount', 'totalResultCount', 'rowCount', 'sampleCount', 'stableNegativeSamples', 'stableSpanMs'].map(k=>[k,Number.isSafeInteger(sample[k])&&sample[k]>=0?sample[k]:null]))
                  }:null,diagnostic_only:true,publication_or_retry_permission:false};
  }
  function boundPreviewView(value,platform,intentId) {
    if(platform==='wechat_channels'&&value?.schema_version==='baishang-bound-compose-status-read.v1'&&value.platform===platform&&value.intent_id===intentId&&
      value.external_writes_performed===false&&value.upload_attempted===false&&value.submit_attempted===false) {
      const i=value.inspection??{},c=i.cover_control_observation,integer=v=>Number.isSafeInteger(v)&&v>=0&&v<=10000?v:null;
      return {bound_page_verified:i.bound_page_verified===true,publication_or_retry_permission:false,
        binding:{state:['OWNED','FILE_BOUND','PREPARED','TERMINAL'].includes(i.binding_state)?i.binding_state:'UNKNOWN',submit_attempt_count:integer(i.submit_attempt_count)},
        cover_control_observation:c?{action_key:c.action_key==='compose.cover_edit_button'?c.action_key:null,
          default_context_verified:c.default_context_verified===true,frame_name:c.frame_name==='content'?'content':null,
          frame_path:c.frame_path==='/micro/content/post/create'?c.frame_path:null,selector_keys:['cover_edit_button','cover_edit_button_wrap'],
          selector_counts:Array.isArray(c.selector_counts)&&c.selector_counts.length===2?c.selector_counts.map(integer):null,
          ...Object.fromEntries(['total_count','matched_count','eligible_count'].map(k=>[k,integer(c[k])])),
          ...Object.fromEntries(['visible','enabled','pointer_hit','marker_conflict'].map(k=>[k,typeof c[k]==='boolean'?c[k]:null])),
          pointer_surface:['DOCUMENT','SHADOW_ROOT'].includes(c.pointer_surface)?c.pointer_surface:null,
          first_failed_check:['CANDIDATE_LIMIT','AMBIGUOUS','NO_ELIGIBLE','MARKER_CONFLICT','POINTER_OBSCURED','HIT_TEST_UNAVAILABLE'].includes(c.first_failed_check)?c.first_failed_check:null}:null};
    }
    if (platform!=='douyin'||value?.schema_version!=='baishang-douyin-bound-status-read.v1'||value.platform!==platform
      ||value.intent_id!==intentId||value.external_writes_performed!==false||value.upload_attempted!==false||value.submit_attempted!==false) return null;
    const i=value.inspection??{},b=value.binding_state??{},t=i.transcode,p=i.preview??{},cover=i.cover_baseline??{};
    const d=t?.read_diagnostics,v=d?.video,r=v?.resource_timing;
    const integer=(x,max,min=0)=>Number.isSafeInteger(x)&&x>=min&&x<=max?x:null;
    const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)?v:null;
    const code=v=>typeof v==='string'&&/^[A-Z][A-Z0-9_]{2,79}$/.test(v)?v:null;
    const numbers=(v,keys)=>Object.fromEntries(keys.filter(k=>Number.isFinite(v?.[k])).map(k=>[k,v[k]]));
    return {bound_page_verified:i.bound_page_verified===true,video_file_sha256_matched:i.video_file_sha256_matched===true,
      binding:{state:code(b.state),...numbers(b,['revision','submit_attempt_count'])},
      source_video_sha256:sha(value.source_video_sha256),manifest_sha256:sha(value.manifest_sha256),
      preview:{...numbers(p,['count']),source_kind:['NONE','BLOB','REMOTE','OTHER'].includes(p.source_kind)?p.source_kind:'UNKNOWN',
        sha256_matched:p.sha256_matched===true,reason:code(p.reason)},
      activity:{state:['ACTIVE','INACTIVE','AMBIGUOUS'].includes(i.activity?.state)?i.activity.state:'UNKNOWN'},
      cover_baseline:{status:['VERIFIED','SHARED_PREVIEW','EXPLICIT_EMPTY','AMBIGUOUS','PARTIAL','READ_UNCERTAIN'].includes(cover.status)?cover.status:'UNKNOWN',
        roles:Object.fromEntries(['portrait_3_4','landscape_4_3'].map(role=>{const r=cover.roles?.[role]??{};return [role,{
          state:['ABSENT','EMPTY','PRESENT','UNRESOLVED','AMBIGUOUS'].includes(r.state)?r.state:'UNKNOWN',
          ...numbers(r,['regionCount','distinctObservationCount','tokenCount']),explicit_empty:r.explicit_empty===true}];}))},
      transcode:t?{status:t.status==='CONTENT_CORRESPONDENCE_VERIFIED'?'CONTENT_CORRESPONDENCE_VERIFIED':'UNVERIFIED',reason:code(t.reason),
        scope:t.scope==='ORIGINAL_UPLOAD_SHA_AND_FULL_TIMELINE_AV'?t.scope:null,byte_identity:false,
        read_diagnostics:d?{stage:['INITIAL_RANGE','CONTINUATION_RANGE','WHOLE'].includes(d.stage)?d.stage:null,
                ...Object.fromEntries(['initial_http_status','continuation_http_status','whole_http_status'].map(k=>[k,integer(d[k],599,100)])),
                continuation_reads:integer(d.continuation_reads,64),content_range_exposed:typeof d.content_range_exposed==='boolean'?d.content_range_exposed:null,
                error_name:['AbortError','TypeError','OTHER'].includes(d.error_name)?d.error_name:null,
                video:v?{ready_state:integer(v.ready_state,4),network_state:integer(v.network_state,3),error_code:integer(v.error_code,4,1),
                  cross_origin:['anonymous','use-credentials'].includes(v.cross_origin)?v.cross_origin:null,
                  buffered:Array.isArray(v.buffered)?v.buffered.slice(0,8).filter(x=>Number.isFinite(x?.start)&&Number.isFinite(x?.end)&&x.start>=0&&x.end>=x.start).map(x=>({start:x.start,end:x.end})):[],
                  buffered_range_count:integer(v.buffered_range_count,Number.MAX_SAFE_INTEGER),src_sha256:typeof v.src_sha256==='string'&&/^[a-f0-9]{64}$/.test(v.src_sha256)?v.src_sha256:null,
                  resource_timing:r?{matching_video_entries:integer(r.matching_video_entries,Number.MAX_SAFE_INTEGER),response_status:integer(r.response_status,599,100),
                    ...Object.fromEntries(['transfer_size','encoded_body_size','decoded_body_size'].map(k=>[k,integer(r[k],Number.MAX_SAFE_INTEGER)]))}:null}:null}:null,
        ...Object.fromEntries(['source_sha256','preview_sha256','contract_sha256','decoder_sha256','proof_sha256'].map(k=>[k,sha(t[k])])),
        ...numbers(t,['http_status','preview_size','frames_compared','frame','first_pts','last_pts','min_ssim','max_mae','max_tile_mae']),
        metrics:t.metrics?numbers(t.metrics,['ssim','mae','tileMae']):null,
        audio:t.audio?{passed:t.audio.passed===true,...numbers(t.audio,['windows','samplesCompared','minCorrelation','maxRelativeError','window','channel','correlation','relativeError','ratio'])}:null,
        publication_or_retry_permission:false}:null,publication_or_retry_permission:false};
  }

  function confirmationView(value) {
    const card = value.card ?? value.publish_task?.card ?? {};
    // Dialogue keeps full review facts beside the small publish_task.card locator;
    // legacy native cards keep them inside card. Neither object is public wholesale.
    const facts = value.preview ?? card;
    const primitives = (object, keys) => Object.fromEntries(keys.filter(key => object?.[key] === null ||
      ['string', 'boolean'].includes(typeof object?.[key]) || Number.isFinite(object?.[key])).map(key => [key, object[key]]));
    const strings = value => Array.isArray(value) ? value.filter(x => typeof x === 'string') : [];
    const platforms = strings(card.platforms ?? facts.platforms).filter(pf => Object.hasOwn(PF_CN, pf));
    const id = card.card_id ?? card.cardId ?? value.confirmationId;
    const result = { card_id: typeof id === 'string' ? id : null, platforms };
    if (typeof value.message === 'string') result.message = value.message.slice(0, 4000);
    if (['TASK', 'PLAN', 'CONVERSATION'].includes(card.scope?.kind)) result.scope = { kind: card.scope.kind };
    if (Array.isArray(card.selected_platforms)) result.selected_platforms = strings(card.selected_platforms).filter(pf => platforms.includes(pf));
    if (Array.isArray(facts.items)) result.preview = {
      platforms,
      items: facts.items.filter(item => item && platforms.includes(item.platform)).map(item => ({
        ...primitives(item, ['platform', 'title', 'short_title', 'description']),
        ...(Array.isArray(item.topics) ? { topics: strings(item.topics) } : {}),
        ...(Array.isArray(item.not_sent) ? { not_sent: strings(item.not_sent) } : {}),
        publication_mode: item.publication_mode === null ? null : primitives(item.publication_mode,
          ['visibility', 'schedule', 'schedule_policy', 'schedule_frozen_at']),
        preflight: primitives(item.preflight, ['status', 'account_name', 'account_id', 'can_publish', 'checked_at']),
        covers: (Array.isArray(item.covers) ? item.covers : []).map(cover => primitives(cover, ['role', 'sha256', 'byte_size'])),
      })),
      video: facts.video === null ? null : primitives(facts.video, ['sha256', 'byte_size', 'duration_seconds']),
      ...(Array.isArray(facts.cleanup?.facts) ? { cleanup: {
        facts: facts.cleanup.facts.filter(f => f && platforms.includes(f.platform) &&
          ['DRAFT_ABSENT', 'PUBLISHED_WORK_DELETED'].includes(f.kind)).map(({platform, kind}) => ({platform, kind})),
        repost_deleted_platforms: strings(facts.cleanup.repost_deleted_platforms).filter(pf => platforms.includes(pf)),
      } } : {}),
      ...primitives(facts, ['plan_objective']),
    };
    return result;
  }
  /** PB-09 (v0.3 §3): the tool carries `publish_task`; its per-platform rows are the state. Returns false without one. */
  function takeRows(v, platforms, st, onlyFinal = false, readOnly = false, steps = []) {
    const rows = v?.publish_task?.platforms;
    if (!rows || typeof rows !== 'object') return false;
    for (const [pf, row] of Object.entries(rows)) {
      if (!platforms.includes(pf) && v.schema_version==='baishang-publish-task-result.v1'
        && /^[0-9a-f]{64}$/.test(v.results?.[pf]?.effective_manifest_sha256??'')
        && v.results[pf].effective_manifest_sha256!==v.manifest_sha256) continue;
      if (!platforms.includes(pf) && !row?.may_have_submitted) continue;
      const titleCorrection = pf === 'wechat_channels' && row?.next === 'FIX_INPUT'
        && ['PUBLISH_COPY_LIMIT_EXCEEDED','DIRECT_PUBLISH_COPY_FORMAT_INVALID'].includes(row.error?.code);
      if (onlyFinal && !row?.may_have_submitted && row?.next !== 'NEEDS_SUPPORT' && !titleCorrection) continue;
      const s = st(pf);
      if (readOnly && s.support && row?.may_have_submitted === false
        && ['NEW_CARD', 'CONTINUE', 'RESUME'].includes(row.next)) {
        s.support = false; s.stuck = false; s.failures = {};
      }
      takePlatform(s, readOnly && uncertainStatusRead(v) && !DONE_STATES.test(String(row.state))
        && (s.clicked || s.interrupted || !provenUnsubmittedState(row)
          || v.schema_version === 'baishang-management-status-read.v1' && v.intent_id === s.intentId
            && ['FAILED_NO_WRITE', 'UNKNOWN_AFTER_SUBMIT'].includes(s.state))
        ? { ...row, state: noSubmitEvidence(s, row, v) ? 'READ_UNCERTAIN' : 'UNKNOWN_AFTER_SUBMIT', next: 'STATUS_READ_ONLY' } : row, readOnly, v, steps);
    }
    return true;
  }
  /** Freeze the visibility/定时 choices and write them into a new manifest beside the work's own (C-6). */
  async function prepareModes(p, manifestPath, platforms, checkCurrent) {
    const choices = Object.fromEntries(platforms.filter(pf => !isDefaultChoice(p.data.choices?.[pf])).map(pf => [pf, p.data.choices[pf]]));
    if (!Object.keys(choices).length) return null;
    const key = JSON.stringify(Object.keys(choices).sort().map(pf => [pf, choiceDigest(choices[pf])]));
    const kept = p.data.modes;
    if (kept?.key === key && kept.base === manifestPath && kept.path) {
      try { return { path: kept.path, manifest: JSON.parse(readText(kept.path)) }; } catch { /* rebuild below */ }
    }
    const lib = await loadPublishModeLib(config.publishModeLibPath);
    checkCurrent?.();
    const frozen = {};
    try { for (const [pf, c] of Object.entries(choices)) frozen[pf] = freezeChoice(pf, c, { now: clock(), lib }); }
    catch (e) { return { error: { code: e?.code ?? 'PUBLICATION_MODE_INVALID', message: String(e?.message ?? e).slice(0, 160), field: 'publicationModes', retryable: false } }; }
    let base; try { base = readText(manifestPath); } catch { return { error: { code: 'PUBLICATION_MODE_MANIFEST_UNSUPPORTED', message: '发布清单无法读取，不能设置发布方式。', field: 'publicationModes', retryable: false } }; }
    const out = manifestWithModes(base, frozen);
    if (out.error) return out;
    if (typeof lib?.assertManifestPublicationModes === 'function') {
      try { lib.assertManifestPublicationModes(out.manifest); } catch (e) { return { error: { code: e?.code ?? 'PUBLICATION_MODE_INVALID', message: String(e?.message ?? e).slice(0, 160), field: 'publicationModes', retryable: false } }; }
    }
    const text = JSON.stringify(out.manifest, null, 1);
    const path = modesFileName(isAbsolute(manifestPath) ? manifestPath : wsPath(manifestPath), text);
    try { writeFile(path, text); } catch (e) { return { error: { code: 'PUBLICATION_MODE_WRITE_FAILED', message: '无法写入带发布方式的发布清单。', field: 'publicationModes', retryable: false } }; }
    p.data.modes = { key, base: manifestPath, path, frozen };
    return { path, manifest: out.manifest };
  }
  async function stepPublish(exec, sid, rec, p, stage, name, args, platforms) {
    // The step is journaled with its platforms *before* the call (saved with STARTED), so a crash mid-call marks
    // exactly those platforms "may have written" on restart. (Found by the phase-3 eval restart scenario AG1-03.)
    return step(exec, sid, rec, p, stage, name, args, { platforms });
  }
  // Only the current live session's own tool events can restore a missing render receipt.
  async function recordedRender(exec, rec, version, workId, operationId) {
    const session = exec.agent?.session, calls = new Map(); let receipt = null;
    if(typeof session?.isOwnSeq!=='function')return null;
    for (const event of session?.snapshotEvents?.() ?? []) {
      if (session.isOwnSeq && !session.isOwnSeq(event.seq)) continue;
      if (event.type === 'tool/call') { calls.set(event.data?.callId, event); continue; }
      if (event.type !== 'tool/result' || event.data?.message?.isError) continue;
      const message = event.data?.message, call = calls.get(message?.toolCallId ?? message?.source?.callId);
      if (!call || !event.sourceEventSeqs?.includes(call.seq)) continue;
      if(message.toolCallId&&message.source?.callId&&message.toolCallId!==message.source.callId)continue;
      const input = call.data;
      const retry = input.name === 'video_settings' && input.arguments?.request?.action === 'retryPreparation';
      if (input.name !== 'video_settings_render' && !retry) continue;
      if (input.arguments?.request?.task?.sessionId !== session.id) continue;
      const raw = parse(textOf(message.content));
      if (!raw || raw.ok === false) continue;
      const value = retry ? raw.schema_version==='baishang-video-settings-render.v1'&&raw.action===undefined?raw:
        raw.ok===true&&raw.action==='retryPreparation'?raw.render:undefined : raw;
      const request=input.arguments?.request,task=request?.task;
      if(retry&&(typeof request.operationId!=='string'||!request.operationId))continue;
      if(operationId && (request.operationId!==operationId || !retry && value?.operation_id!==operationId))continue;
      if (!value || value.schema_version !== 'baishang-video-settings-render.v1'||value.ok===false
        ||!Number.isSafeInteger(value.version)||value.version<1||typeof value.work_id!=='string'||!value.work_id
        ||value.task_id!==task?.taskId||(rec.identity?.taskId&&value.task_id!==rec.identity.taskId)
        ||value.session_id!==undefined&&value.session_id!==session.id
        ||rec.identity?.workId&&value.work_id!==rec.identity.workId) continue;
      if(retry&&value.operation_id!==request.operationId){
        const p=Object.values(rec.pipelines??{}).find(p=>p.data.task?.sessionId===task.sessionId&&p.data.task.taskId===task.taskId
          &&p.steps.some(s=>s.stage==='render'&&s.operationId===request.operationId));
        if(!p)continue;
        const owner=currentOwner(),service=ctx.tools.get?.('video_settings',exec.agent),human=humanRequestSource(exec),identity=fullDigest(rec.identity);
        owner?.assertCurrent();
        const read=await step(exec,sidOf(exec),rec,p,'recovery-read','video_settings',{request:{action:'readPreparation',ownerEpoch:request.ownerEpoch,task,operationId:request.operationId}});
        exec.signal?.throwIfAborted();owner?.assertCurrent();originalCalls.get(sidOf(exec))?.check(rec,p);
        if(exec.agent?.session!==session||ctx.tools.get?.('video_settings',exec.agent)!==service||humanRequestSource(exec)!==human
          ||fullDigest(rec.identity)!==identity||session.isOwnSeq&&(!session.isOwnSeq(call.seq)||!session.isOwnSeq(event.seq)))throw bindingError('ORIGINAL_RUN_CHANGED');
        const current=read.ok?read.value?.preparation:null;
        if(!current||current.task?.sessionId!==task.sessionId||current.task.taskId!==task.taskId
          ||current.requestedOperationId!==request.operationId||current.operationId!==value.operation_id
          ||current.status==='UNKNOWN'||current.cancelled===true||current.render?.workId!==value.work_id
          ||current.render?.version!==value.version)continue;
      }
      if (version !== undefined && (value.version !== version || value.work_id !== workId)) continue;
      applyResult(rec, { tool: input.name, args: input.arguments, value:raw }); receipt = value;
    }
    return receipt;
  }
  async function selectCard(exec, sid, rec, p, epoch, page, task = rec.identity) {
    const wantedTask = task?.taskId ?? rec.identity?.taskId, wantedSession = task?.sessionId ?? exec.agent?.session?.id;
    const boundWork = rec.identity?.taskId === wantedTask && rec.identity?.sessionId === wantedSession ? rec.identity?.workId : null;
    const matches = [];
    while (page) {
      for (const row of page.items ?? page.cards ?? []) {
        if (row.sourceSessionId && row.sourceSessionId !== wantedSession) continue;
        const version = row.availableVersion ?? row.currentVersion ?? row.latestVersion;
        if (row.taskId) {
          if (row.taskId === wantedTask) matches.push({ ...row, latestVersion: version });
        } else if (row.sourceSessionId === wantedSession && Number.isSafeInteger(version)) {
          const detail = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'detail', ownerEpoch: epoch, workId: row.workId, version } });
          const work = detail.value?.work, id = work?.snapshot?.task?.taskId ?? work?.record?.task_id;
          if (detail.ok && id === wantedTask) matches.push({ ...row, latestVersion: version, detail: work });
        }
      }
      const bound = boundWork && matches.find(row => row.workId === boundWork);
      if (bound) return bound;
      if (!page.nextCursor) break;
      const next = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'list', ownerEpoch: epoch, cursor: page.nextCursor } });
      if (!next.ok) throw Object.assign(new Error(next.message), { code: next.code });
      page = next.value;
    }
    return matches.length === 1 ? matches[0] : null;
  }
  async function manifestOfVersion(exec, sid, rec, version) {
    const fromRecord = versions(rec).find(v => v.version === version);
    if (fromRecord?.manifestPath) return fromRecord.manifestPath;
    const tmp = pipe(rec, 'lookup', 'v' + version);
    const read = await step(exec, sid, rec, tmp, 'read', 'video_settings', { request: { action: 'read', projection: 'metadata' } });
    if (!read.ok) return null;
    const epoch = read.value.ownerEpoch;
    const list = await step(exec, sid, rec, tmp, 'cards', 'video_cards', { request: { action: 'list', ownerEpoch: epoch } });
    const card = await selectCard(exec, sid, rec, tmp, epoch, list.value, read.value.currentTask);
    if (!card) return null;
    const receipt = await recordedRender(exec, rec, version, card.workId);
    if (receipt) { finish(sid, rec, tmp, 'DONE'); return versions(rec).find(v => v.version === version)?.manifestPath ?? null; }
    // Older captured Hosts expose a manifest path directly. Current file tokens never do.
    if (list.value?.items) return null;
    const files = await step(exec, sid, rec, tmp, 'cards', 'video_cards', { request: { action: 'files', ownerEpoch: epoch, workId: card.workId, version } });
    finish(sid, rec, tmp, 'DONE');
    return (files.value?.files ?? []).find(f => f.kind === 'publish-manifest')?.path ?? null;
  }
  function reconcileBeforeFileStep(exec,p,value) {
    const s=p?.data?.platforms?.kuaishou,proof=value?.original_execution,completed=proof?.completed_call;
    const row=value?.publish_task?.platforms?.kuaishou,session=exec.agent?.session;
    if(p?.kind!=='publish'||s?.interrupted!==true||!['UNKNOWN','UNKNOWN_AFTER_SUBMIT','FAILED_NO_WRITE'].includes(s.state)||s.clicked||s.support||s.stuck||value.platform!=='kuaishou'||
      value.external_writes_performed!==false||value.compose_scope?.status!=='CLEAR_AT_OBSERVATION'||
      proof?.schema_version!=='baishang-before-file-status-proof.v1'||proof.intent_id!==s.intentId||
      proof.stage!=='INITIAL_MANAGEMENT_READ'||proof.state!=='FAILED_NO_WRITE'||proof.publication!=='NOT_SUBMITTED'||
      proof.submit_actions!==0||proof.file_selection_attempted!==false||proof.upload_started!==false||
      !/^[a-f0-9]{64}$/.test(proof.original_receipt_sha256??'')||row?.state!=='FAILED_NO_WRITE'||row.may_have_submitted!==false||
      completed?.schema_version!=='baishang-completed-before-file-call.v1'||completed.task_root_id!==rootIntentOf(p,'kuaishou')||
      (proof.superseded_by && (completed.intent_id!==proof.superseded_by.intent_id ||
        completed.receipt_sha256!==proof.superseded_by.receipt_sha256 || completed.task_root_id!==proof.superseded_by.task_id))||
      completed.session_id!==session?.header?.id||!Number.isSafeInteger(completed.version)||completed.version<1||
      !/^[a-f0-9]{64}$/.test(completed.intent_id??'')||!/^[a-f0-9]{64}$/.test(completed.receipt_sha256??'')||
      !/^[a-f0-9]{32}$/.test(completed.card_id??''))return;
    const pending=p.steps.filter(x=>x.stage==='publish'&&!x.end&&['STARTED','UNKNOWN'].includes(x.state)&&x.platforms?.includes('kuaishou'));
    if(pending.length!==1)return;const old=pending[0];
    if(old.name!=='platform_publish_direct'||old.platforms.length!==1||old.state!=='UNKNOWN'||typeof session.isOwnSeq!=='function')return;
    const match=/^(.+):host:\d+$/.exec(old.callId??'');if(!match)return;
    const events=Array.isArray(session.events)?session.events:session.snapshotEvents?.();if(!Array.isArray(events))return;
    const calls=events.filter(e=>e.type==='tool/call'&&e.data?.callId===match[1]),results=events.filter(e=>e.type==='tool/result'&&e.data?.message?.toolCallId===match[1]);
    if(calls.length!==1||results.length!==1)return;const call=calls[0],result=results[0],message=result.data.message;
    if(!session.isOwnSeq(call.seq)||!session.isOwnSeq(result.seq)||call.seq>=result.seq||call.data.name!=='publish'||message.role!=='tool'||message.isError!==false)return;
    const args=parse(call.data.arguments),out=parse(message.content?.filter(x=>x.type==='text').map(x=>x.text).join(''));
    if(out?.error?.code!=='PUBLISH_RECEIPT_BINDING_MISMATCH'||args?.confirmationId!==completed.card_id||
      args.platforms?.length!==1||args.platforms[0]!=='kuaishou'||args.version!==completed.version||
      args.manifestPath!==p.data.manifestPath||p.data.manifestBinding?.manifests?.[args.manifestPath]!==completed.manifest_sha256||
      !Number.isFinite(call.time)||!Number.isFinite(result.time)||!Number.isFinite(Date.parse(completed.started_at))||Date.parse(completed.started_at)<call.time||
      !Number.isFinite(Date.parse(completed.finished_at))||Date.parse(completed.finished_at)<Date.parse(completed.started_at)||Date.parse(completed.finished_at)>result.time)return;
    old.originalCompletion={kind:'VERIFIED_BEFORE_FILE_COMPLETION',callSeq:call.seq,resultSeq:result.seq,sourceIntentId:proof.intent_id,
      intentId:completed.intent_id,receiptSha256:completed.receipt_sha256};
    s.interrupted=false;s.state='FAILED_NO_WRITE';
  }

  function noSubmitEvidence(s, row, result) {
    return !s.intentId && !s.clicked && !s.interrupted && !MAYBE_SUBMITTED.test(String(s.state))
      && ['PREFLIGHT', 'READ_UNCERTAIN', 'FAILED_NO_WRITE'].includes(String(row?.state ?? row?.status ?? ''))
      && row?.may_have_submitted !== true && result?.submit_attempted !== true && !(result?.submit_actions > 0)
      && result?.compose_scope?.status !== 'BLOCKED' && result?.external_writes_performed === false;
  }
  function matchesCompletedCall(steps, proof, sourceIntent) {
    const completed = proof?.completed_call;
    return proof?.intent_id === sourceIntent && completed && steps.some(({originalCompletion: saved}) =>
      saved?.kind === 'VERIFIED_BEFORE_FILE_COMPLETION' && (!saved.sourceIntentId || saved.sourceIntentId === sourceIntent) &&
      saved.intentId === completed.intent_id && saved.receiptSha256 === completed.receipt_sha256);
  }
  function takePlatform(s, v, readOnly = false, readResult = v, steps = []) {
    if (!v || typeof v !== 'object') return;
    const original=readResult.original_execution,row=readResult.publish_task?.platforms?.kuaishou;
    const historical = readOnly && Boolean(original?.superseded_by);
    if(readOnly&&(historical||uncertainStatusRead(readResult))&&DONE_STATES.test(String(s.state)))return;
    // A failed management read says nothing new about execution. Only the native
    // reader's rechecked original receipt/PB09 proof can repair an earlier bad projection.
    if(readOnly&&(uncertainStatusRead(readResult)||historical)&&!s.clicked&&!s.interrupted&&s.intentId&&
      (!historical || (row?.intent_id===s.intentId && row.next==='STATUS_READ_ONLY' &&
        readResult.publish_task.task_id===original.superseded_by.task_id && original.superseded_by.intent_id!==s.intentId &&
        /^[a-f0-9]{64}$/.test(original.superseded_by.receipt_sha256??'')))&&
      ['FAILED_NO_WRITE','UNKNOWN_AFTER_SUBMIT'].includes(s.state)&&
      readResult.schema_version==='baishang-management-status-read.v1'&&readResult.platform==='kuaishou'&&readResult.intent_id===s.intentId&&
      readResult.external_writes_performed===false&&readResult.upload_attempted===false&&readResult.submit_attempted===false&&
      readResult.compose_scope?.status==='CLEAR_AT_OBSERVATION'&&readResult.compose_scope.blocker===null&&
      row?.state==='FAILED_NO_WRITE'&&row.publication==='NOT_SUBMITTED'&&row.may_have_submitted===false&&
      original?.schema_version==='baishang-before-file-status-proof.v1'&&original.intent_id===s.intentId&&
      original.stage==='INITIAL_MANAGEMENT_READ'&&original.state==='FAILED_NO_WRITE'&&original.publication==='NOT_SUBMITTED'&&
      original.submit_actions===0&&original.file_selection_attempted===false&&original.upload_started===false&&
      /^[a-f0-9]{64}$/.test(original.original_receipt_sha256??'')) {
      const read=readResult.inspection?.management_read,list=read?.list_read,sample=read?.last_sample;
      const reconciled = historical && matchesCompletedCall(steps, original, s.intentId) &&
        original.completed_call.intent_id===original.superseded_by.intent_id &&
        original.completed_call.receipt_sha256===original.superseded_by.receipt_sha256;
      const firstUpload=(!historical||reconciled)&&!s.support&&!s.stuck&&list?.schema_version==='huizuo-list-read.v1'&&list.complete===false&&
        list.method==='SEARCH'&&list.reason==='SCOPE_UNVERIFIED'&&list.matches===0&&
        sample?.resultSetComplete===true&&sample.filterQueryBound===true&&sample.rowsTruncated===false&&
        sample.rowCount===list.items_seen&&sample.rawVisibleRowCount===sample.rowCount&&sample.totalResultCount===sample.rowCount&&
        sample.sampleCount>=3&&sample.stableSpanMs>=2000;
      s.state='FAILED_NO_WRITE';s.toolNext=firstUpload?'NEW_CARD':'STATUS_READ_ONLY';
      s.error={code:/^[A-Z][A-Z0-9_]{2,79}$/.test(readResult.inspection?.code??'')?readResult.inspection.code:'PLATFORM_STATUS_READ_FAILED',
        message:firstUpload?'原尝试未写入快手。搜索未证明全站不存在，可重新确认后开始首次上传。':'原尝试未写入快手。管理页读取仍未完成，可单独核验。'};
      if (historical && !uncertainStatusRead(readResult)) {
        s.error = {code:'KUAISHOU_MANAGEMENT_LIST_READ_UNCERTAIN', message:readResult.status==='MANAGEMENT_INSPECTED'?'原尝试未写入快手。已读取管理页。':'原尝试未写入快手。'};
      }
      return;
    }
    if (historical) {
      // A display-only receipt cannot clear an interruption or supply a fresh card.
      s.state='UNKNOWN_AFTER_SUBMIT'; s.toolNext='STATUS_READ_ONLY';
      return;
    }
    if (readOnly && uncertainStatusRead(readResult) && noSubmitEvidence(s, v, readResult)) {
      s.state = 'READ_UNCERTAIN'; s.toolNext = 'STATUS_READ_ONLY';
      s.error = { code: 'PUBLISH_STATUS_READ_UNCERTAIN', message: '发布状态读取未完成；原任务没有提交记录，允许再次续接并单独核验。' };
      return;
    }
    let state = String(v.state ?? v.status ?? '');
    if (readOnly && uncertainStatusRead(readResult) && !DONE_STATES.test(state)
      && (s.clicked || s.interrupted || !provenUnsubmittedState(v)
        || readResult.schema_version === 'baishang-management-status-read.v1' && readResult.intent_id === s.intentId
          && ['FAILED_NO_WRITE', 'UNKNOWN_AFTER_SUBMIT'].includes(s.state))) state = 'UNKNOWN_AFTER_SUBMIT';
    // PB-09 (v0.3 §3, §4.8): NEEDS_SUPPORT stops the platform for good on the Host side too; a row that may have
    // submitted, or says STATUS_READ_ONLY, is read only whatever its state word.
    if (v.next === 'NEEDS_SUPPORT' || state === 'NEEDS_SUPPORT') {
      s.support = true; s.stuck = true; if (state && state !== 'NEEDS_SUPPORT') s.state = state;
      s.error = { code: v.error?.code ?? 'PUBLISH_TASK_NEEDS_SUPPORT', message: v.error?.message ?? '同一错误已出现两次，平台已停止；请用户联系客服处理。' };
      return;
    }
    if ((v.may_have_submitted === true || v.next === 'STATUS_READ_ONLY') && !DONE_STATES.test(state) && !MAYBE_SUBMITTED.test(state)) state = 'UNKNOWN_AFTER_SUBMIT';
    if (v.next) s.toolNext = v.next;
    else if (!readOnly) delete s.toolNext;
    // PB-09 may close its own pre-call claim after a native, definitive no-click
    // refusal. A missing management row or a different intent is never that proof.
    if (s.clicked && state === 'FAILED_NO_WRITE') {
      if (v.external_effect === 'NOT_APPLIED' && v.may_have_submitted === false &&
          s.intentId && (v.intent_id ?? v.intentId) === s.intentId) s.clicked = false;
      else {
        s.state = 'UNKNOWN_AFTER_SUBMIT';
        s.error = { code: 'PUBLISH_OUTCOME_UNKNOWN', message: '原提交结果尚未核实；当前未提交信息不属于原尝试，允许再次续接并单独核实。' };
        return;
      }
    }
    // A click the platform itself reported as unknown stays unknown for the Host for good: even if the management
    // page later shows nothing, the Host never clicks again (the user decides after checking the platform).
    if (!readOnly && MAYBE_SUBMITTED.test(state)) s.clicked = true;
    if (readOnly && (s.clicked || s.interrupted || MAYBE_SUBMITTED.test(String(s.state))) && !DONE_STATES.test(state)
      && !(state === 'FAILED_NO_WRITE' && v.external_effect === 'NOT_APPLIED' && v.may_have_submitted === false
        && s.intentId && (v.intent_id ?? v.intentId) === s.intentId)) {
      s.state = 'UNKNOWN_AFTER_SUBMIT'; s.intentId = v.intent_id ?? v.intentId ?? s.intentId;
      s.error = { code: 'PUBLISH_OUTCOME_UNKNOWN', message: '原投稿仍待核实，请按原记录只读查询平台状态。' };
      return;
    }
    if (readOnly && state === 'NOT_SUBMITTED' && !s.state) return;
    if (state && !(readOnly && state==='MANAGEMENT_INSPECTED' && s.intentId && RESUMABLE.test(String(s.state))))
      s.state = /NOT_FOUND_IN_MANAGEMENT/.test(state) ? 'REMOVED' : state;
    s.intentId = v.intent_id ?? v.intentId ?? s.intentId;
    s.message = v.message ?? v.note ?? undefined;
    s.error = v.error?.code ? { code: v.error.code, message: v.message ?? v.error.message } : undefined;
    if (v.error?.code === 'DIRECT_PUBLISH_TASK_SNAPSHOT_INVALID') s.toolNext = 'NEW_CARD';
    if (!readOnly && /FAILED/.test(state)) noteFailure(s, { code: v.error?.code ?? 'PUBLISH_FAILED', message: v.message ?? v.error?.message, next: v.next });
  }
  function noteFailure(s, r) {
    s.failures ??= {}; const k = r.code ?? 'PUBLISH_FAILED';
    s.failures[k] = (s.failures[k] ?? 0) + 1;
    s.error = { code: k, message: r.message };
    s.toolNext = r.next;
    // PB09 owns the platform error threshold and its human-confirmed lift.
    // This diagnostic counter must not create a second, unliftable support hold.
    if (s.state !== 'FAILED_NO_WRITE' && !MAYBE_SUBMITTED.test(String(s.state)) && !RESUMABLE.test(String(s.state))) s.state = 'FAILED';
  }
  /**
   * INTERFACE-PB09-AG01 §3/§4 state for a platform, from today's build-31 states (mapping in
   * dev-c/phase3/INTERFACE-PB09-AG01-CHANGES.md). The raw platform state is kept as `platform_state`.
   */
  function ifaceState(raw, s) {
    if (raw === 'FAILED_NO_WRITE' || raw === 'PREFLIGHT' || raw === 'READ_UNCERTAIN') return raw; // PB-09 and zero-write read states pass through
    if (/^(PUBLISHED|PUBLISHED_VERIFIED|VERIFIED)$/.test(raw)) return 'VERIFIED';
    if (DONE_STATES.test(raw) || raw === 'REMOVED') return 'SUBMITTED';
    if (raw === 'SUBMIT_CLICKED') return 'SUBMIT_CLICKED';
    if (MAYBE_SUBMITTED.test(raw)) return 'UNKNOWN_AFTER_SUBMIT';
    if (/^(UPLOADED|COVERS_APPLIED|FORM_FILLED)$/.test(raw)) return raw;
    if (/^(FILE_BOUND|FILE_SELECTED|UPLOADING)$/.test(raw)) return 'FILE_SELECTED';
    if (/LOGIN/.test(raw) || /FAILED/.test(raw) || s.stuck) return s.intentId ? 'FILE_SELECTED' : (/FAILED/.test(raw) || s.stuck ? 'FAILED_NO_WRITE' : 'PREFLIGHT');
    return 'PREFLIGHT';
  }
  function publishResult(sid, rec, p, platforms, { card, login, via, qualityHolds }) {
    const out = {};
    for (const pf of platforms) {
      const s = p.data.platforms[pf] ?? {};
      const stored = String(s.state ?? 'NOT_STARTED');
      const may = MAYBE_SUBMITTED.test(stored) || DONE_STATES.test(stored) || s.clicked === true || s.interrupted === true;
      const currentCard = card && (card.platforms ?? platforms).includes(pf);
      const pending = currentCard && !may && !s.support && !s.stuck && !s.clicked && !s.interrupted &&
        (!s.intentId || ['FAILED_NO_WRITE', 'FILE_SELECTED'].includes(stored) && s.toolNext === 'NEW_CARD');
      const raw = pending ? 'PREFLIGHT' : stored;
      const unknown = MAYBE_SUBMITTED.test(raw) || raw === 'READ_UNCERTAIN' || s.interrupted || s.clicked || s.toolNext==='STATUS_READ_ONLY';
      const next = DONE_STATES.test(raw) ? 'NONE' : (s.support || s.stuck) ? 'NEEDS_SUPPORT' : unknown ? 'STATUS_READ_ONLY' : pending || currentCard && RESUMABLE.test(raw) ? 'CONFIRM_CARD' : !currentCard && (/LOGIN/.test(raw) || s.toolNext === 'USER_LOGIN') ? 'USER_LOGIN' : RESUMABLE.test(raw) ? 'RESUME' : /FAILED/.test(raw) ? (s.toolNext === 'NEW_CARD' ? 'NEW_CARD' : 'FIX_INPUT') : currentCard ? 'CONFIRM_CARD' : 'CONTINUE';
      const cleanup = p.data.reupload?.platforms?.[pf];
      const closedDraft = cleanup?.state === 'CLOSED' && cleanup.proof?.persisted === true &&
        cleanup.binding?.platform === pf && cleanup.binding?.submit_attempted === false;
      out[pf] = { ...(closedDraft ? { draft_cleanup: { source: 'USER_REPORTED', original_binding: 'CLOSED_UNSUBMITTED',
        platform_draft_absence: 'UNVERIFIED' } } : {}), state: ifaceState(raw, s), platform_state: pending ? 'CONFIRMATION_REQUIRED' : raw, may_have_submitted: may, publication: ['UNDER_REVIEW','SUBMITTED','SUBMITTED_UNDER_REVIEW'].includes(raw) ? 'UNDER_REVIEW' : /PUBLISHED|VERIFIED/.test(raw) ? 'PUBLISHED' : raw === 'REMOVED' ? 'REMOVED' : may ? 'UNKNOWN' : 'NOT_SUBMITTED', next,
        ...(!pending && s.error ? { error: { code: s.error.code, message: String(s.error.message ?? '').slice(0, 120),
          retryable: next !== 'NEEDS_SUPPORT' && !(next === 'STATUS_READ_ONLY' && (raw === 'FAILED_NO_WRITE' || s.clicked)) } } : {}) };
      const review = qualityHolds?.get(pf);
      if (review && !may) {
        out[pf].next = 'FIX_INPUT';
        out[pf].qualityReview = review;
      }
    }
    const vals = Object.values(out);
    const waiting = platforms.filter(pf => out[pf].next === 'USER_LOGIN');
    // Preserve the publisher's bounded guidance, not its raw account or page evidence.
    login = waiting.length ? { status: login?.status === 'CHROME_REQUIRED' ? 'CHROME_REQUIRED' : 'LOGIN_REQUIRED',
      ...(typeof login?.code === 'string' ? { code: login.code } : {}), platform: waiting[0], platforms: waiting,
      resumes_automatically: login?.resumes_automatically === true,
      message: typeof login?.message === 'string' && login.message ? login.message.slice(0, 200)
        : `请等待用户检查${waiting.map(pf => PF_CN[pf] ?? pf).join('、')}的发布浏览器与登录状态；确认恢复后再继续原任务，不要重复调用发布。` } : null;
    const awaitingConfirmation = card && vals.some(x => x.next === 'CONFIRM_CARD');
    const overall = awaitingConfirmation ? 'NEEDS_CONFIRMATION' : login ? 'NEEDS_LOGIN' : vals.every(x => x.next === 'NONE') ? 'DONE' : vals.some(x => x.next === 'CONTINUE' || x.next === 'RESUME') ? 'RUNNING' : 'NEEDS_ATTENTION';
    finish(sid, rec, p, overall === 'DONE' ? 'DONE' : overall);
    for (const pf of platforms) { const own = p.data.platforms[pf]?.root; if (own && own !== p.data.taskIntentId && out[pf]) out[pf].task_id = own; }
    const res = { schema_version: 'huizuo-publish-task.v1', task_id: p.data.taskIntentId ?? null, overall, manifestPath: p.data.manifestPath, platforms: out };
    if (p.data.subtitleCoverage) res.subtitleCoverage = structuredClone(p.data.subtitleCoverage);
    if (awaitingConfirmation) res.card = card;
    if (login) res.login = login;
    res.next = overall === 'NEEDS_CONFIRMATION' ? '请等待用户在当前对话中确认发布，或由 Host 核验有效的记住授权；取消或撤销后停止。不得代替用户确认。'
      : overall === 'NEEDS_LOGIN' ? login.message
      : overall === 'DONE' ? '各平台已提交/已发布；需要核验时用 task_status(refresh)。不要重复提交。'
      : vals.every(x=>x.next==='NONE'||x.next==='STATUS_READ_ONLY') && vals.some(x=>x.next==='STATUS_READ_ONLY'&&x.may_have_submitted)
        ? '请用 task_status(refresh) 只读核对原提交，保留原操作。'
      : Object.values(out).some(x => x.next === 'NEEDS_SUPPORT') ? `${platforms.filter(pf => out[pf].next === 'NEEDS_SUPPORT').map(pf => PF_CN[pf] ?? pf).join('、')}同一错误已出现两次，已停止：不再重试，请如实告诉用户并请其联系客服。其他平台按各自 next 处理（STATUS_READ_ONLY 只读核验，不重复提交）。`
      : '按各平台 next 处理：STATUS_READ_ONLY 只读核验，不重复提交；NEW_CARD/FIX_INPUT 如实告诉用户。';
    if (awaitingConfirmation && platforms.every(pf => out[pf].draft_cleanup && out[pf].next === 'CONFIRM_CARD'))
      res.next = '旧草稿删除说明已记录，原未提交页面绑定已关闭，无需重复说明删除。若用户要求独立核验平台草稿箱，请如实报告核验结果。其余条件满足后，沿本张卡确认本次发布。';
    res.publishBinding=publicationBinding(sid,rec,p);
    if (via) res.via = via;
    return res;
  }

  // A refresh observes the original publication through the same work service as the App card.
  // The historical submission state is not a fresh management-page observation.
  // Returns null when the work service is not registered. `p` is the Host publish pipeline that owns the publication, or
  // null for a publication the work ledger alone binds.
  // WorkService resolves receipt history within a version. Only project facts for one bound attempt.
  // F11: two independently signed original operations of one platform stay distinguishable and selectable.
  function publicationCandidates(bound, platform, rows) {
    const bindings = (bound.identities?.publications ?? []).filter(value => value.platform === platform);
    const seen = new Set();
    return rows.flatMap(row => {
      if (typeof row.intentId !== 'string' || !row.intentId || seen.has(row.intentId)) return [];
      seen.add(row.intentId);
      const binding = bindings.find(value => value.intentId === row.intentId);
      return [{
        intentId: row.intentId,
        rootIntentId: row.rootIntentId ?? binding?.rootIntentId ?? null,
        platform,
        account: row.account ?? null,
        state: row.state ?? null,
        observedAt: row.lastObservedAt ?? row.at ?? null,
        ...(binding?.originalReceiptSha256 ? { originalReceiptSha256: binding.originalReceiptSha256 } : {}),
        ...(binding?.manifestSha256 ? { manifestSha256: binding.manifestSha256 } : {}),
        ...(binding?.videoSha256 ? { videoSha256: binding.videoSha256 } : {}),
      }];
    }).slice(0, 8);
  }
  function publicationFacts(bound, platform, intentId) {
    const rows = (bound.publicationStates ?? []).filter(row => row.platform === platform && row.intentId &&
      row.rootIntentId && row.account && row.videoSha256 && row.submissionState && (!intentId || row.intentId === intentId));
    const row = rows.at(-1);
    if (!row) return;
    if (rows.some(other => other.intentId !== row.intentId || other.rootIntentId !== row.rootIntentId ||
      other.account !== row.account || other.videoSha256 !== row.videoSha256)) {
      return {submissionState:'UNKNOWN',publicVerification:'UNKNOWN',lastPublicEvidence:null,lastObservedAt:null,
        verificationBlockedReason:'PUBLISH_BINDING_AMBIGUOUS',rootIntentId:null,intentId:null,
        candidates:publicationCandidates(bound,platform,rows)};
    }
    const {submissionState,publicVerification,lastPublicEvidence,lastObservedAt,verificationBlockedReason,rootIntentId} = row;
    return {submissionState,publicVerification,lastPublicEvidence,lastObservedAt,verificationBlockedReason,rootIntentId,intentId:row.intentId,
      ...(row.archivedReports?.length?{archivedReports:row.archivedReports}:{})};
  }
  function publicationObserver(exec,sid,rec,p) {
    const bindings=ctx.get('videoSettingsBindings'),capture=bindings?.captureOwner;
    const works=serviceIdentity(ctx.get('videoWorks')),getBound=works?.getBoundExecution,call=works?.call;
    if(typeof capture!=='function'||typeof getBound!=='function'||typeof call!=='function')return null;
    const owner=capture.call(bindings),session=exec.agent?.session,revision=p?publicationBinding(sid,rec,p).revision:null;
    const check=()=>{exec.signal?.throwIfAborted();owner.assertCurrent();
      if(!owner.accountOwner||settingsHash(owner.accountOwner)!==settingsHash(session?.header?.accountOwner??null)
        ||ctx.get('videoSettingsBindings')!==bindings||bindings.captureOwner!==capture||exec.agent?.session!==session
        ||records.get(sid)!==rec||p&&rec.pipelines[p.id]!==p||serviceIdentity(ctx.get('videoWorks'))!==works
        ||works.getBoundExecution!==getBound||works.call!==call)throw bindingError('PUBLICATION_BINDING_CHANGED');
      if(p)assertPublication(sid,p,revision);};
    check();
    return {check,
      // The completed version of this session's task, with its ledger bindings.
      async bound(task,workId,version) {
        const bound=await getBound.call(works,task,version,{sessionId:task.sessionId},exec.signal);check();
        if(typeof bound?.authority?.assertCurrent!=='function'||bound.status!=='COMPLETED'
          ||fullDigest(bound.task)!==fullDigest(task)||bound.reservation?.workId!==workId
          ||bound.reservation.version!==version)throw bindingError('PUBLICATION_BINDING_CHANGED');
        await bound.authority.assertCurrent();check();
        return bound;
      },
      // One read of the platform account the candidates share; the returned binding is the candidate that was read.
      async read(bound,candidates) {
        const {workId,version,platform,account,intentId}=candidates[0],sessionId=bound.task.sessionId;
        const returned=await call.call(works,{action:'readPublication',ownerEpoch:owner.ownerEpoch,workId,version,platform,account,intentId},{sessionId},exec.signal);
        await bound.authority.assertCurrent();check();
        const observation=returned?.result;
        const binding=returned?.ok===true&&returned.action==='readPublication'&&observation?.schema_version==='baishang-original-publication-read.v1'
          ?candidates.find(value=>['workId','taskId','intentId','platform','account','version','packageId','manifestSha256','videoSha256','originalReceiptSha256']
            .every(key=>observation.binding?.[key]===value[key])):undefined;
        if(!binding)throw bindingError('PUBLICATION_BINDING_CHANGED');
        const recorded=await this.bound(bound.task,workId,version);
        const facts=publicationFacts(recorded,platform,binding.intentId);
        return {binding,observation:{...(facts?{publication_facts:facts}:{}),status:observation.status,reason_code:observation.reason_code??null,observed_at:observation.observed_at,
          read_attempts:observation.read_attempts,binding_verified:observation.binding_verified===true,
          final_publication_verified:observation.final_publication_verified===true,
          upload_attempted:false,resume_attempted:false,submit_attempted:false,publication_or_retry_permission:false}};
      }};
  }
  async function readPublishedObservation(exec,sid,rec,p,pf,state,manifestPath,allowUnregistered = false) {
    const observer=publicationObserver(exec,sid,rec,p);
    if(!observer)
      return allowUnregistered ? null : {status:'UNKNOWN',reason_code:'ORIGINAL_PUBLICATION_READ_UNAVAILABLE',read_attempts:0,final_publication_verified:false};
    const session=exec.agent?.session;
    const manifest=JSON.parse(config.readFile?config.readFile(manifestPath):readFileSync(wsPath(manifestPath),'utf8'));
    const task={sessionId:manifest.session_id,taskId:manifest.task_id};
    if(manifest.schema_version!=='baishang-video-settings-manifest.v1'||task.sessionId!==session?.header?.id
      ||task.taskId!==rec.identity?.taskId||manifest.work_id!==rec.identity?.workId
      ||!Number.isSafeInteger(manifest.version)||manifest.version<1)throw bindingError('PUBLICATION_BINDING_CHANGED');
    const bound=await observer.bound(task,manifest.work_id,manifest.version);
    const matches=(bound.identities?.publications??[]).filter(value=>value.platform===pf&&value.intentId===state.intentId
      &&value.workId===manifest.work_id&&value.taskId===task.taskId&&value.version===manifest.version
      &&value.packageId===manifest.package_id&&value.manifestSha256===p.data.manifestBinding.manifests[manifestPath]
      &&value.videoSha256===manifest.video?.sha256&&(!rootIntentOf(p,pf)||value.rootIntentId===rootIntentOf(p,pf)));
    if (!matches.length && allowUnregistered) return null;
    if(matches.length!==1)throw bindingError('ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE');
    return (await observer.read(bound,matches)).observation;
  }
  // A publication made outside a Host publish pipeline is bound by the work ledger: the publisher's own receipts named
  // this work version when its result was recorded. Returns null when the ledger holds no publication of the platform.
  async function readLedgerPublication(exec,sid,rec,pf,version,selectedIntentId) {
    const observer=publicationObserver(exec,sid,rec,null),{sessionId,taskId,workId}=rec.identity;
    if(!observer)return null;
    const bound=await observer.bound({sessionId,taskId},workId,version);
    const candidates=(bound.identities?.publications??[]).filter(value=>value.platform===pf&&value.workId===workId
      &&value.taskId===taskId&&value.version===version&&(selectedIntentId===undefined||value.intentId===selectedIntentId));
    if(!candidates.length)return selectedIntentId===undefined?null:{failed:'PUBLICATION_BINDING_UNAVAILABLE'};
    // F11: without an explicit choice between two independently signed original operations nothing is read.
    if(candidates.length>1&&new Set(candidates.map(value=>value.rootIntentId??value.intentId)).size>1)return {ambiguous:true};
    if(new Set(candidates.map(value=>value.account)).size!==1)return {ambiguous:true};
    return observer.read(bound,candidates);
  }

  // ------------------------------------------------------------------ task_status
  async function taskStatus(args, exec) {
    const notice = structuredClone(currentPublishFollowup(exec));
    if (notice !== undefined) {
      const receipt = notice && !Object.keys(args).length &&
        await ctx.get('platformPublishReadback')?.readFollowup?.(exec, notice);
      if (!receipt || !isDeepStrictEqual(currentPublishFollowup(exec),notice))
        return fail('TASK_EXECUTION_UNTRUSTED','无法核对本次跟进的原会话和回执，请从原作品卡查看。','followup');
      return {status:'RECORDED_FOLLOWUP', followup:receipt};
    }
    if (args.manifestPath) args={...args,manifestPath:resolve(exec.agent.session.header.cwd ?? config.workspace, args.manifestPath)};
    if (args.publishIntentId !== undefined && (typeof args.publishIntentId !== 'string' || !/^[0-9a-f]{64}$/.test(args.publishIntentId)))
      return fail('ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE','publishIntentId 必须是原操作的 64 位十六进制标识，未读取任何平台。','publishIntentId');
    const sid = sidOf(exec); const rec = records.get(sid);
    if (Object.hasOwn(args,'inspectCurrentPreview') && (args.inspectCurrentPreview!==true || args.refresh!==true
        || typeof args.manifestPath!=='string' || !args.manifestPath || args.expectedPublishBinding!==undefined&&!/^[0-9a-f]{64}$/.test(args.expectedPublishBinding)
        || !Array.isArray(args.platforms) || args.platforms.length!==1 || args.platforms[0]!=='douyin'
        || Object.keys(args).some(key=>!['refresh','manifestPath','expectedPublishBinding','platforms','inspectCurrentPreview','workId','version'].includes(key))))
      return fail('TASK_STATUS_PREVIEW_ARGUMENTS','当前预览核验使用 refresh=true、原 manifestPath 与 platforms=[douyin]；只读原 intent，不上传或提交。','inspectCurrentPreview');
    if (Object.hasOwn(args,'jobId')) {
      if (Object.keys(args).length!==1 || typeof args.jobId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(args.jobId))
        return fail('SEEDANCE_STATUS_ARGUMENTS','生成状态查询仅接受原回执的 jobId 或本会话 localJobId。','jobId');
      const localMatches=Object.values(rec.pipelines??{}).filter(p=>p.kind==='produce'&&p.data.task?.taskId===args.jobId);
      if(localMatches.length>1)return fail('TASK_STATUS_AMBIGUOUS','该剪辑任务有多个流程记录，请使用完整流程编号。','jobId');
      const pipeline=rec.pipelines?.[args.jobId]??localMatches[0];
      if(pipeline?.kind==='produce'||pipeline?.kind==='seedance'&&!pipeline.data.durableJobId){
        const owner=ctx.get('videoSettingsBindings')?.captureGenerationOwner?.();
        if(!owner)throw Object.assign(new Error('MEMBERSHIP_LOGIN_REQUIRED'),{code:'MEMBERSHIP_LOGIN_REQUIRED'});
        owner.assertCurrent();
        const session=exec.agent?.session?.header?.accountOwner;
        if(!session||session.memberId!==owner.accountOwner.memberId||session.platformOrigin!==owner.accountOwner.platformOrigin)
          throw Object.assign(new Error('TASK_NOT_OWNED'),{code:'TASK_NOT_OWNED'});
        const renders=pipeline.steps.filter(s=>['render','revise'].includes(s.stage));
        const last=renders.at(-1);
        // Journal STARTED means possibly dispatched, never proof that a child is currently running.
        // A status read cannot infer a completed-but-unregistered result or authorize another attempt.
        const execution=pipeline.kind==='produce'?{
          state:pipeline.status==='DONE'&&Number.isSafeInteger(pipeline.data.version)?'COMPLETED_REGISTERED':
            last?.execution?.state==='NOT_STARTED'&&!renders.some(s=>s.state==='STARTED')?'NOT_STARTED':'UNKNOWN',
          operationId:last?.operationId??last?.callId??null,
          evidence:'HOST_STEP_RECORD_ONLY',observedLiveProcess:false,
          stage:last?.stage??null,stepState:last?.state??null,
        }:undefined;
        let version=pipeline.data.version??null,error=pipeline.data.lastError??null;
        // The step record alone cannot show a failed speech preparation; read the same verdict the engine reported.
        const preparationFailure=pipeline.kind==='produce'?pipeline.data.preparationFailure:undefined;
        if(execution&&preparationFailure?.status==='FAILED'){
          execution.state='NEEDS_ATTENTION';
          execution.stage=preparationFailure.stage??execution.stage;
          error=error??{code:preparationFailure.errorCode??'ASR_WORKER_FAILED',retryable:false};
        }
        const task=pipeline.data.task,works=ctx.get('videoWorks');
        if(execution?.state==='UNKNOWN'&&last?.operationId&&task?.sessionId===exec.agent.session.header.id&&works?.asrPreparation&&works.getBoundExecution){
          const caller={sessionId:task.sessionId};
          const prep=await works.asrPreparation({action:'read',task,operationId:last.operationId},caller,exec.signal);
          owner.assertCurrent();
          const indexed=await works.readRenderOperation?.({task,operationId:last.operationId},caller,exec.signal);
          owner.assertCurrent();
          const prepared=prep?.operationId===last.operationId&&sameIdentity(prep.task,task)?prep.render:null;
          if(prepared&&works.readRenderOperation&&(!indexed||indexed.workId!==prepared.workId||indexed.version!==prepared.version||indexed.reservationId!==prepared.reservationId))
            return fail('EXECUTION_BINDING_CHANGED','原准备记录和作品登记指向不同的版本，请从原任务卡核对该次操作。','operationId');
          const locator=indexed??prepared;
          if(locator){
            const {workId,version:reserved,reservationId}=locator;
            const bound=await works.getBoundExecution(workId,reserved,caller,exec.signal);
            owner.assertCurrent();
            const reservation=bound?.reservation;
            if(reservation?.operationId===last.operationId&&reservation.workId===workId&&reservation.version===reserved&&reservation.reservationId===reservationId&&sameIdentity(bound.task,task)){
              if(indexed){
                Object.assign(execution,{workId,registrationStatus:bound.status,evidence:'WORK_LEDGER'});version=reserved;
              }
              const settings = ctx.get('videoSettingsBindings');
              if (indexed && bound.status === 'PROCESSING' && last.code === 'RENDER_COMMIT_UNKNOWN' && settings?.readRegistrationDiagnostic) {
                const diagnostic = await settings.readRegistrationDiagnostic(bound, owner, caller, exec.signal);
                owner.assertCurrent();
                if (diagnostic) execution.registrationDiagnostic = diagnostic;
              }
              if(bound.status==='FAILED'&&bound.failure?.status==='FAILED_NOT_ACCEPTED'){
                const actions=ctx.get('videoSettingsBindings').workActionCapabilities?.(bound)??[];
                Object.assign(execution,{state:bound.failure.status,stage:bound.failure.stage,workId,evidence:'WORK_LEDGER',savedSelectionPlan:!!prep?.selectionPlan,
                  actions:actions.filter(a=>a.enabled&&a.action==='repair').map(a=>a.action)});
                version=reserved;error={code:bound.failure.code};
              }else if(bound.status==='COMPLETED'&&bound.receipt?.version===reserved){
                Object.assign(execution,{state:'COMPLETED_REGISTERED',workId,evidence:'WORK_LEDGER'});version=reserved;error=null;
              }
            }
          }
        }
        return {schema_version:'huizuo-task-status.v1',pipelineStatus:{id:pipeline.id,status:pipeline.status,stage:pipeline.stage,
          kind:pipeline.kind,...(execution?{execution}:{}),jobId:null,localJobId:pipeline.data.task?.taskId??pipeline.data.taskId??null,
          version,manifestPath:pipeline.data.manifestPath??null,error,...(pipeline.data.stop?{stopRequested:true}:{})},
          providerOutcome:'UNKNOWN',providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
          note:pipeline.kind==='produce'?'只读本会话原剪辑流程与失败记录；未重新剪辑、生成或查询供应商。':'这是本会话流程记录，尚无已保存的持久任务编号；不能据此断言未提交、没有供应商任务或没有费用。保留原失败，不重建请求。'};
      }
      if(!pipeline&&/^(?:produce:|local-)/.test(args.jobId))return fail('TASK_LOCATOR_INVALID','未找到本会话对应的原剪辑任务；不把本地编号发送到生成服务。','jobId');
      if(!pipeline&&(/^seedance(?:-[a-z-]+)?:/.test(args.jobId)||Object.values(rec.pipelines??{}).some(x=>x.kind==='seedance'&&x.id.split(':')[1]===args.jobId)))
        return fail('GENERATION_LOCATOR_INVALID','流程编号不能截断或猜作任务编号；用 task_status 不传参数读取本会话原记录。','jobId');
      const requestedJobId=pipeline?.kind==='seedance'?pipeline.data.durableJobId:args.jobId;
      // A local job ID from this session is a locator only; the lower read still checks current membership.
      const matches=new Set(Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'
        && (x.data.taskId===requestedJobId||x.data.durableJobId===requestedJobId)&&x.data.durableJobId).map(x=>x.data.durableJobId));
      for(const candidate of Object.values(rec.pipelines??{}))for(const item of candidate.data?.batch?.items??[])
        if(item.jobId&&(item.jobId===requestedJobId||item.taskId===requestedJobId))matches.add(item.jobId);
      if(matches.size>1)return fail('GENERATION_STATUS_AMBIGUOUS','原任务编号对应多个记录，请使用回执中的 jobId。','jobId');
      const jobId=matches.size===1?[...matches][0]:requestedJobId;
      const p=pipe(rec,'seedance-job-status',digest(jobId));save(sid,rec);
      // A fresh human query is immediate. Repeated reads by that same human turn
      // wait only for this job's existing collector revision; no provider poll or new task.
      const session=exec.agent.session,ownerKey=fullDigest(session.header.accountOwner);
      let source=null;
      try {const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
        source=fullDigest([human.sessionId,human.humanMessageId,human.contentSha256]);} catch { /* Unattributed reads never wait. */ }
      const previous=statusReads.get(session);
      const afterRevision=source&&previous?.source===source&&previous.ownerKey===ownerKey&&previous.jobId===jobId?previous.revision:undefined;
      statusReads.delete(session);
      const result=await step(exec,sid,rec,p,'status','ark_generation_status',{jobId,...(afterRevision===undefined?{}:{afterRevision})});
      if (!result.ok) return attention(sid,rec,p,result,{retryable:false});
      const value=result.value;
      if (!value || value.durableJobId!==jobId || !Number.isSafeInteger(value.revision) || value.revision<1 || typeof value.phase!=='string' || !/^[A-Z][A-Z_]{1,63}$/.test(value.phase))
        return attention(sid,rec,p,{code:'GENERATION_STATUS_INVALID',message:'未取得与原任务匹配的持久状态。'},{retryable:false});
      const generationStatus=projectGenerationStatus(value,{jobId});
      if(source&&['QUEUED','SUBMITTING','GENERATING','DOWNLOADING','QC','DELIVERY_PENDING'].includes(generationStatus.phase))
        statusReads.set(session,{source,ownerKey,jobId,revision:generationStatus.revision});
      // C11-5: the post-process is the Host's own stage; its state rides on the generation status.
      const original=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.durableJobId===jobId);
      if(original?.data.postprocess)generationStatus.postprocess=postprocessView(original);
      const uncollectedPostprocess=generationStatus.phase==='DELIVERED'&&original&&!original.data.batch&&!original.data.postprocess&&!original.data.stop
        &&typeof original.data.jobPath==='string'&&original.data.jobPath.length>0;
      finish(sid,rec,p,'DONE');
      return {schema_version:'huizuo-task-status.v1',generationStatus,...(uncollectedPostprocess?{jobPath:original.data.jobPath,message:'原视频已取回，字幕封面可沿原生成任务承接。'}:capacityWaitMessage(generationStatus)?{message:capacityWaitMessage(generationStatus)}:{}),note:'只读原任务持久状态；未准备、确认、提交、重试或查询供应商。'};
    }
    const summaries = () => Object.values(rec.pipelines ?? {}).filter(x => x.kind !== 'lookup').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).slice(-6)
      .map(x => ({ id: x.id, kind: x.kind, status: x.status, stage: x.stage ?? null, ...(x.kind === 'produce' ? { version: x.data.version ?? null, manifestPath: x.data.manifestPath ?? null, ...(x.data.trim ? { trim: x.data.trim } : {}) } : {}),
        ...(x.kind === 'seedance' ? { ...(x.data.batch?{batch:batchResult(x)}:{}), jobId: x.data.durableJobId ?? null, jobPath: x.data.jobPath ?? null, video: x.data.video ?? null, ...(x.data.postprocess ? { postprocess: postprocessView(x) } : {}) } : {}),
        ...(x.kind === 'publish' ? { manifestPath:x.data.manifestPath ?? null, publishBinding:publicationBinding(sid,rec,x), platforms: Object.fromEntries(Object.entries(x.data.platforms ?? {}).map(([pf, s]) => [pf, s.state ?? null])) } : {}) }));
    const reads = {};
    const identity=rec.identity, explicitWork=args.workId!==undefined||args.version!==undefined;
    if(args.workId!==undefined&&args.workId!==identity?.workId&&args.workId!==identity?.displayId){
      // A later task can take over a conversation. An exact older version
      // may read its own ledger only. Never pass the active task's pipelines,
      // management refresh or resume authority through this branch.
      const missing=()=>fail('WORK_NOT_FOUND','当前对话中没有这条作品。','workId');
      const header=exec.agent.session.header;
      if(!Number.isSafeInteger(args.version)||args.version<1||!args.workId||!header.accountOwner||
        identity?.sessionId!==header.id||identity.ownerEpoch!==settingsHash(header.accountOwner)||
        Object.keys(args).some(k=>!['workId','version','platforms','refresh'].includes(k))||args.refresh!==undefined&&args.refresh!==false||
        args.platforms!==undefined&&(!Array.isArray(args.platforms)||args.platforms.some(p=>!PLATFORMS.includes(p))))return missing();
      const works=ctx.get('videoWorks');
      if(!works?.readHistoricalPublication)return missing();
      const priorRead=works.readHistoricalPublication;
      const selected=await priorRead.call(works,args.workId,args.version,{sessionId:header.id},exec.signal);
      if(!selected||ctx.get('videoWorks')!==works||works.readHistoricalPublication!==priorRead||records.get(sid)!==rec||
        exec.agent.session.header.id!==header.id||(args.workId!==selected.workId&&args.workId!==selected.displayId)||
        rec.identity!==identity||identity.ownerEpoch!==settingsHash(exec.agent.session.header.accountOwner))return missing();
      const matches=(rec.versions??[]).filter(v=>v.workId===selected.workId&&v.version===args.version);
      const [old]=matches;
      if(matches.length!==1||old.sessionId!==header.id||old.taskId!==selected.taskId||old.manifestPath!==selected.manifestPath)return missing();
      for(const pf of args.platforms?.length?args.platforms:PLATFORMS){
        const facts=publicationFacts(selected,pf);
        reads[pf]=facts?{state:facts.submissionState,source:'WORK_LEDGER',observed_at:facts.lastObservedAt,publication_facts:facts}
          :{state:selected.publicationStates.some(r=>r.platform===pf)?'UNKNOWN':'NO_SUBMISSION_RECORD',source:'WORK_LEDGER',observed_at:null};
      }
      const lastRecordedVersion=rec.versions.reduce((latest,v)=>v.workId===old.workId&&v.taskId===old.taskId&&
        v.sessionId===header.id&&Number.isSafeInteger(v.version)?Math.max(latest,v.version):latest,old.version);
      return {schema_version:'huizuo-task-status.v1',task:{taskId:old.taskId,work:selected.displayId,
        latestVersion:selected.latestVersion,lastRecordedVersion},pipelines:[],
        work:{workId:old.workId,displayId:selected.displayId,version:old.version},platform_reads:reads,
        note:'仅查原作品版本的本地记录。历史回执不证明当前可见性。'};
    }
    const listed=versions(rec).filter(v=>v.workId===identity?.workId&&v.sessionId===exec.agent.session.header.id);
    const bound=args.manifestPath ? publishForManifest(rec,args.manifestPath) : null;
    const fromPath=args.manifestPath&&(listed.find(v=>v.manifestPath===args.manifestPath)?.version??bound?.data.workCardBinding?.version);
    const version=args.version??(args.manifestPath?fromPath:listed.at(-1)?.version)??(explicitWork?identity?.latestVersion:null);
    if(args.version!==undefined&&args.manifestPath&&fromPath!==undefined&&args.version!==fromPath)
      return fail('WORK_BINDING_MISMATCH','清单与指定作品版本不一致。','version');
    let selectedWork=null, registeredLatest=null;
    let refreshRequested=args.refresh||args.manifestPath||args.platforms?.length||args.expectedPublishBinding!==undefined;
    // A delivered version has a receipt before it has a publish intent. Read its ledger by
    // session + work + version; an edited preview has its own path and may share another version's video bytes.
    const hasOriginalAttempts=bound&&(!bound.data.workCardBinding||Object.keys(bound.data.platforms??{}).length>0);
    const remoteRead=args.expectedPublishBinding!==undefined||args.inspectCurrentPreview||hasOriginalAttempts&&!explicitWork&&args.manifestPath;
    if(explicitWork||!remoteRead&&Number.isSafeInteger(version)&&ctx.get('videoWorks')?.getBoundExecution){
      const sessionId=exec.agent.session.header.id;
      const works=ctx.get('videoWorks');
      if(!works?.getBoundExecution||!identity?.workId||identity.sessionId!==sessionId||!Number.isSafeInteger(version))
        return fail('WORK_BINDING_MISMATCH','无法核对当前对话作品与版本。','version');
      const selected=await works.getBoundExecution(identity.workId,version,{sessionId},exec.signal);
      const receipt=selected?.receipt;
      if(selected?.task?.sessionId!==sessionId||selected.task.taskId!==identity.taskId||
        selected.reservation?.workId!==identity.workId||selected.reservation.version!==version||!receipt?.output_root||!receipt.manifest_path)
        return fail('WORK_BINDING_MISMATCH','未取得该对话作品版本的成片回执。','version');
      const path=join(receipt.output_root,receipt.manifest_path);
      const publications=Object.values(rec.pipelines??{}).filter(p=>{
        if(p.kind!=='publish')return false;
        const card=p.data.workCardBinding;
        return card?card.workId===identity.workId&&card.version===version&&card.sessionId===sessionId&&card.taskId===identity.taskId
          :p.data.manifestPath===path||Object.hasOwn(p.data.manifestBinding?.manifests??{},path)
            ||(receipt.manifest_sha256 && p.data.manifestBinding?.manifests?.[p.data.manifestPath]===receipt.manifest_sha256
              && publicationBinding(sid,rec,p).status==='VERIFIED');
      });
      if(args.manifestPath&&args.manifestPath!==path&&!(publications.includes(bound)
        && (fromPath===version || (receipt.manifest_sha256 && bound.data.manifestBinding?.manifests?.[args.manifestPath]===receipt.manifest_sha256
          && publicationBinding(sid,rec,bound).status==='VERIFIED'))))
        return fail('WORK_BINDING_MISMATCH','清单与指定作品版本不一致。','manifestPath');
      const paths=new Set([path,...publications.map(p=>p.data.manifestPath)]);
      const localPlatforms=remoteRead?[]:args.platforms?.length?args.platforms:PLATFORMS;
      for(const pf of localPlatforms){
        // F11: ambiguity is judged by every legal original operation of this work version and platform.
        const selection=args.publishIntentId;
        const candidates=(selected.identities?.publications??[]).filter(value=>value.platform===pf&&value.workId===identity.workId&&
          value.taskId===identity.taskId&&value.version===version);
        const pipelineIntents=new Set(publications.filter(p=>p.data.platforms?.[pf]).map(p=>p.data.platforms[pf]?.intentId).filter(Boolean));
        const ambiguous=selection===undefined&&new Set(candidates.map(value=>value.rootIntentId??value.intentId)).size>1;
        // A selection is wrong only when this version's ledger holds candidates and neither they nor the active
        // pipeline own it; an unregistered ledger still follows its own original binding contract.
        const mismatch=selection!==undefined&&candidates.length>0&&!candidates.some(value=>value.intentId===selection)&&!pipelineIntents.has(selection);
        // A management read that verified nothing never replaces a recorded state; the newest one is reported beside it.
        const ledger=(selected.publicationStates??[]).filter(row=>row.platform===pf&&(selection===undefined||row.intentId===selection)),unverified=ledger.filter(row=>row.read?.verified===false);
        const evidence=(unverified.length<ledger.length?ledger.filter(row=>!unverified.includes(row)):ledger).map(row=>({state:row.state,source:'WORK_LEDGER',at:row.at}));
        const original=rec.publish?.[pf];
        if(original?.state&&paths.has(original.manifestPath)&&(selection===undefined||original.intentId===selection))evidence.push({state:original.state,source:'PUBLISH_RECORD',at:original.at});
        for(const p of publications){
          const row=p.data.platforms?.[pf], preview=p.data.card?.platforms?.includes(pf);
          if(!row&&!preview)continue;
          if(selection!==undefined&&row?.intentId!==selection)continue;
          const binding=publicationBinding(sid,rec,p);
          let state=row?.state??(preview?'LOCAL_PREVIEW_ONLY':'UNKNOWN');
          if(binding.status!=='VERIFIED'||p.data.workCardBinding&&p.data.workCardBinding.sha256!==p.data.manifestBinding?.manifests?.[p.data.manifestPath])state='UNKNOWN';
          else if((row?.clicked||row?.interrupted)&&!DONE_STATES.test(state)&&!MAYBE_SUBMITTED.test(state)&&state!=='REMOVED')state='UNKNOWN';
          evidence.push({state,source:state==='LOCAL_PREVIEW_ONLY'?'LOCAL_PREVIEW':'PUBLISH_PIPELINE',at:p.updatedAt??p.createdAt});
        }
        // A newer preview never erases an existing attempt. Among actual submit outcomes
        // report the most recent observation; a subsequent inconclusive read cannot undo one.
        const rank=state=>DONE_STATES.test(state)||['REMOVED','REJECTED','DELETED'].includes(state)?4
          :MAYBE_SUBMITTED.test(state)?3:['NOT_REQUESTED','NOT_SUBMITTED'].includes(state)?0:state==='LOCAL_PREVIEW_ONLY'?1:2;
        const best=evidence.sort((a,b)=>rank(b.state)-rank(a.state)||String(b.at??'').localeCompare(String(a.at??'')))[0];
        reads[pf]=best?{state:best.state,source:best.source,observed_at:best.at??null}:{state:'NO_SUBMISSION_RECORD',source:'WORK_LEDGER',observed_at:null};
        const later=unverified.findLast(row=>!best||String(row.at??'')>String(best.at??''));
        if(later&&unverified.length<ledger.length)reads[pf].later_read={state:later.state,observed_at:later.at??null,reason:later.read.reason??null};
        const facts=publicationFacts(selected,pf,selection);
        if(facts)reads[pf].publication_facts=facts;
        // F11: nothing is read and no other operation's state is presented while the choice is open or wrong.
        if(ambiguous||mismatch){
          reads[pf]={state:'UNKNOWN',source:'WORK_LEDGER',observed_at:null,...(facts?{publication_facts:facts}:{}),
            management_read:{status:'NOT_ATTEMPTED',reason:ambiguous?'PUBLISH_BINDING_AMBIGUOUS':'ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE'}};
          continue;
        }
        if(args.refresh){
          const attempts=publications.filter(p=>p.data.platforms?.[pf]);
          const pipelineIntent=attempts.length===1?(attempts[0].data.platforms[pf]?.intentId??null):null;
          // F11: an explicit selection reads only that original operation. A selection that is not this
          // pipeline's own original operation goes through the ledger binding of the same work version.
          if(attempts.length===1&&(args.publishIntentId===undefined||args.publishIntentId===pipelineIntent)){
            const observed=await taskStatus({manifestPath:attempts[0].data.manifestPath,platforms:[pf],refresh:true,...(args.publishIntentId===undefined?{}:{publishIntentId:args.publishIntentId})},exec);
            if(observed.platform_reads?.[pf]?.state){
              const fresh=observed.platform_reads[pf];
              reads[pf]=best&&rank(best.state)>rank(fresh.state)?{...fresh,...reads[pf],read_state:fresh.state}:{...fresh,source:'ORIGINAL_PUBLISH_READ'};
            }
            else reads[pf].management_read={status:'READ_UNCERTAIN',reason:observed.error?.code??observed.platform_reads?.[pf]?.error??'ORIGINAL_READ_UNAVAILABLE'};
          }else if(attempts.length&&args.publishIntentId===undefined)reads[pf].management_read={status:'NOT_ATTEMPTED',reason:'PUBLISH_BINDING_AMBIGUOUS'};
          else{
            let observed;
            try{observed=await readLedgerPublication(exec,sid,rec,pf,version,args.publishIntentId);}
            catch(error){
              // A changed binding stops the status read as it does for a Host pipeline. Any other refusal leaves the
              // recorded state in place and is reported with its code.
              if(exec.signal?.aborted||typeof error?.code!=='string'||error.code==='PUBLICATION_BINDING_CHANGED')throw error;
              observed={failed:error.code};
            }
            if(observed?.observation){
              const fresh=observed.observation,verified=fresh.binding_verified&&fresh.reason_code===null;
              delete reads[pf].later_read;
              reads[pf]={...(verified&&!(best&&rank(best.state)>rank(fresh.status))?{state:fresh.status,source:'ORIGINAL_PUBLISH_READ',observed_at:fresh.observed_at}
                  :{...reads[pf],read_state:fresh.status}),
                intent_id:observed.binding.intentId,task_intent_id:observed.binding.rootIntentId,publication_observation:fresh};
            }else reads[pf].management_read=observed?.failed?{status:'READ_UNCERTAIN',reason:observed.failed}
              :{status:'NOT_ATTEMPTED',reason:observed?.ambiguous?'PUBLISH_BINDING_AMBIGUOUS':'NO_BOUND_PUBLISH_ATTEMPT'};
          }
        }
      }
      registeredLatest=Number.isSafeInteger(selected.latestVersion) ? selected.latestVersion : null;
      selectedWork={workId:identity.workId,displayId:identity.displayId??selected.reservation.displayId??null,version};
      if(!remoteRead)refreshRequested=false;
    }
    if (refreshRequested && !args.manifestPath) throw bindingError('PUBLISH_BINDING_PATH_REQUIRED');
    if (refreshRequested) assertPublication(sid,bound,args.expectedPublishBinding);
    // The work the task already has. Without a Host record (a restart from an older build, a lost record) the editing
    // Host is asked, read-only, so the agent sees that a version exists instead of an empty task (FOLLOWUP-C-5).
    let manifestPath = args.manifestPath ?? latest(rec, 'publish')?.data.manifestPath ?? latest(rec, 'produce', x => !!x.data.manifestPath)?.data.manifestPath ?? versions(rec).at(-1)?.manifestPath ?? null;
    let existing = null;
    if (!manifestPath && !summaries().length) {
      const tmp = pipe(rec, 'lookup', 'status');
      const rd = await step(exec, sid, rec, tmp, 'read', 'video_settings', { request: { action: 'read', projection: 'metadata' } });
      const lv = rd.ok ? rd.value?.currentWork?.latestVersion : null;
      finish(sid, rec, tmp, 'DONE');
      if (Number.isInteger(lv) && lv >= 1) {
        manifestPath = await manifestOfVersion(exec, sid, rec, lv);
        existing = { workId: rd.value.currentWork.workId ?? null, latestVersion: lv, manifestPath, from: 'video-settings',
          note: `本任务已有成片 v${lv}。继续发布用 publish（Host 先只读核验各平台状态，不重复上传或提交）；不要重新剪辑。` };
      }
    }
    if (manifestPath && refreshRequested) {
      const p = bound;
      const pfs = args.platforms?.length ? args.platforms : Object.keys(p.data.platforms);
      // F11: an explicit selection that is not this platform's own original operation reads nothing.
      if (args.publishIntentId !== undefined && pfs.some(pf => args.publishIntentId !== (p.data.platforms[pf]?.intentId ?? null)))
        return fail('ORIGINAL_PUBLICATION_BINDING_UNAVAILABLE', '指定的原操作不是该平台当前原发布记录的原操作，未读取任何平台。', 'publishIntentId');
      // Validate the whole requested set before the first lower-level call. Only an uncertain
      // outcome may use the read-only management read without an intent ID; never infer one.
      const missingIntentAllowed = pf => {
        const state = String(p.data.platforms[pf]?.state ?? '');
        return state === 'READ_UNCERTAIN' || MAYBE_SUBMITTED.test(state);
      };
      if (!pfs.length || pfs.some(pf=>!p.data.platforms[pf]
        || !p.data.platforms[pf]?.intentId && !missingIntentAllowed(pf)
        || args.inspectCurrentPreview===true && !p.data.platforms[pf]?.intentId)) throw bindingError('PUBLISH_ORIGINAL_INTENT_MISSING');
      for (const pf of pfs) {
        const s = p.data.platforms[pf];
        const observePublication = args.refresh === true && args.inspectCurrentPreview !== true;
        if (observePublication && DONE_STATES.test(String(s.state)) && rec.identity?.workId) {
          const observation = await readPublishedObservation(exec,sid,rec,p,pf,s,s.manifestPath??manifestPath,true);
          // A manually published WeChat work has no Host click to reread.
          if (observation && !(pf==='wechat_channels' && observation.reason_code==='ORIGINAL_ROW_UNBOUND' && observation.read_attempts===0)) {
            reads[pf] = {state:s.state,management:null,original_page:null,management_read:null,publication_observation:observation};
            continue;
          }
        }
        const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath: s.manifestPath ?? manifestPath, platform: pf, ...(s.intentId?{intentId:s.intentId}:{}), ...(args.inspectCurrentPreview===true?{inspectCurrentPreview:true}:{}) }, {manualOriginalRead:true});
        const originalPage = r.ok && boundPreviewView(r.value,pf,s.intentId);
        if (observePublication && pf==='wechat_channels' && originalPage && r.value.inspection?.code==='ACTION_PAGE_BINDING_DRIFT') {
          // A person can publish on the original page. Read that work in management
          // without treating the Host's still-unconsumed submit claim as a click.
          const managed=await step(exec,sid,rec,p,'status','platform_publish_status_read',
            {manifestPath:s.manifestPath??manifestPath,platform:pf},{manualOriginalRead:true});
          const receipt=managed.ok?managed.value:null;
          const evidence=receipt?.inspection?.management_visible_evidence??null;
          if (evidence && (receipt.status==='PUBLISHED_VERIFIED' || receipt.status==='SUBMITTED_UNDER_REVIEW')) {
            takePlatform(s,{state:evidence.management_status},true,receipt);
          }
          const presence=managementPresenceOf(receipt,evidence),retainedBefore=s.managementPresence??null;
          const rankOf=v=>PRESENCE_RANK[v?.status]??0;
          const timeOf=v=>{const ms=typeof v?.observed_at==='string'?Date.parse(v.observed_at):NaN;return Number.isFinite(ms)?ms:NaN;};
          // Adopt only a strictly stronger presence, or an equal one that is not older than what is already proven.
          const adopt=!!presence&&(rankOf(presence)>rankOf(retainedBefore)
            ||(rankOf(presence)===rankOf(retainedBefore)&&Number.isFinite(timeOf(presence))
              &&(!Number.isFinite(timeOf(retainedBefore))||timeOf(presence)>=timeOf(retainedBefore))));
          // The first confirmed presence is kept on its own: a later equal-rank read never replaces it.
          if(!s.managementFirstPresence&&retainedBefore)s.managementFirstPresence=retainedBefore;
          if(adopt)s.managementPresence=presence;
          if(adopt&&!s.managementFirstPresence)s.managementFirstPresence=presence;
          const retained=s.managementPresence??null;
          // A read that is not adopted still reports itself beside the retained evidence.
          const later=retained&&!adopt?{status:presence?.status??receipt?.status??'READ_UNCERTAIN',
            observed_at:presence?.observed_at??receipt?.observed_at??null,...(managed.ok?{}:{error:managed.code})}:null;
          // Keep every later observation on its own so a cold open still shows the 0-row and 2-row reads.
          if(later)s.managementLaterReads=[...(Array.isArray(s.managementLaterReads)?s.managementLaterReads:[]),later].slice(-8);
          reads[pf]={state:s.state,original_page:{...originalPage,code:r.value.inspection.code},
            management:evidence?.management_status??null,management_read:{status:receipt?.status??'READ_UNCERTAIN',
              ...(managed.ok?{}:{error:managed.code}),observed_at:receipt?.observed_at??null,evidence,
              final_publication_verified:receipt?.inspection?.final_publication_verified===true},
            ...(retained?{management_presence:retained}:{}),
            ...(s.managementFirstPresence?{management_first_presence:s.managementFirstPresence}:{}),
            ...(later?{later_read:later}:{}),
            ...(s.managementLaterReads?.length?{management_later_reads:s.managementLaterReads}:{})};
          continue;
        }
        if (r.ok) {
          const read = r.value;
          if (!takeRows(read, [pf], key => p.data.platforms[key], false, true, p.steps)) takePlatform(s, read, true, read, p.steps);
          const historical = pf === 'kuaishou' && read.original_execution?.superseded_by;
          reads[pf] = {
            state: s.state ?? read.state ?? read.status ?? null,
            management: read.management_row?.status ?? (historical ? read.inspection?.management_visible_evidence?.management_status : null) ?? null,
            original_page: boundPreviewView(read,pf,s.intentId) ?? read.original_page ?? null,
            management_read: managementReadView(read,pf,s.intentId),
            ...(s.managementPresence?{management_presence:s.managementPresence}:{}),
            ...(s.state==='FAILED_NO_WRITE' && (historical || uncertainStatusRead(read))
              ? {read_status:read.status, next:s.toolNext, error:{...s.error,retryable:false}} : {}),
          };
        }
        else reads[pf] = { error: r.code ?? 'PLATFORM_STATUS_READ_FAILED' };
        if(r.ok&&observePublication&&DONE_STATES.test(String(reads[pf].state)))
          reads[pf].publication_observation=await readPublishedObservation(exec,sid,rec,p,pf,s,s.manifestPath??manifestPath);
        if (r.ok) s.looked = manifestPath;
      }
      save(sid, rec);
    }
    for (const result of Object.values(reads)) {
      const current=result.publication_observation?.publication_facts;
      if (current) {
        result.publication_facts=current;
        delete result.publication_observation.publication_facts;
      }
    }
    const taskReport=taskReportFor(rec,exec.agent?.session?.id);
    let operation;
    if(Object.keys(args).length===0){
      const sessionId=exec.agent.session.header.id;
      const candidates=Object.values(rec.pipelines??{}).filter(p=>p.kind==='produce'&&p.data.task?.sessionId===sessionId
        &&(!rec.identity?.taskId||p.data.task.taskId===rec.identity.taskId));
      if(candidates.length===1){
        const p=candidates[0],last=p.steps.findLast(s=>['render','revise'].includes(s.stage)&&s.operationId);
        if(last)operation=await ctx.get('videoWorks')?.readRenderOperation?.({task:p.data.task,operationId:last.operationId},{sessionId},exec.signal);
      }
    }
    // What the record alone already proves about the management page of the operation this read targets: a cold read
    // shows it without touching a platform. Another operation's evidence in the same session is never inherited, and an
    // ambiguous manifest proves nothing.
    const presenceByPlatform={};
    let presenceSource=null;
    try{ presenceSource=bound??(manifestPath?publishForManifest(rec,manifestPath):null); }catch{ presenceSource=null; }
    const firstByPlatform={},laterByPlatform={};
    for(const [pf,s] of Object.entries(presenceSource?.data?.platforms??{})){
      const value=s?.managementPresence; if(value) presenceByPlatform[pf]=value;
      const first=s?.managementFirstPresence; if(first) firstByPlatform[pf]=first;
      const laters=Array.isArray(s?.managementLaterReads)?s.managementLaterReads:[]; if(laters.length) laterByPlatform[pf]=laters;
    }
    return { schema_version: 'huizuo-task-status.v1', ...(operation?{operation}:{}),
      ...(Object.keys(presenceByPlatform).length?{management_presence:presenceByPlatform}:{}),
      ...(Object.keys(firstByPlatform).length?{management_first_presence:firstByPlatform}:{}),
      ...(Object.keys(laterByPlatform).length?{management_later_reads:laterByPlatform}:{}), task: { taskId: rec.identity?.taskId ?? null, work: rec.identity?.displayId ?? rec.identity?.workId ?? null, latestVersion: registeredLatest, lastRecordedVersion: rec.identity?.latestVersion ?? null }, pipelines: summaries(), ...(selectedWork?{work:selectedWork}:{}), ...(taskReport?{taskReport}:{}), ...(existing ? { existing_work: existing } : {}), ...(Object.keys(reads).length ? { platform_reads: reads } : {}), note: '只读结果；不会上传、提交或付费。' };
  }

  // ------------------------------------------------------------------ helpers and registration
  function projectGenerationStatus(value, expected = {}) {
    const invalid = () => { throw Object.assign(new Error('GENERATION_STATUS_INVALID'), {code:'GENERATION_STATUS_INVALID'}); };
    const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(v);
    if (!object(value)) invalid();
    // Legacy completion receipts are not durable status snapshots. Their snake-case
    // usage remains outside this public durable-status view, as before.
    if (['ark-generation-completion.v1','ark-generation-completion.v2'].includes(value.schema_version)) {
      const required = ['schema_version','job_id','job_digest','locked_dialogue_sha256','provider','task_id','state','outcome_code','checked_at','usage','provider_evidence','video','last_frame','qc','paid_post_attempts','automatic_post_retries','cloud_hard_spend_cap_enforced','signed_urls_persisted','contains_credentials_or_asset_ids',
        ...(value.schema_version === 'ark-generation-completion.v1' ? ['approval_id','approval_digest'] : ['request_id'])];
      const allowed = new Set([...required,'voice_characters','receipt_persisted','model_verification']);
      if (required.some(k=>!Object.hasOwn(value,k)) || Object.keys(value).some(k=>!allowed.has(k))
          || !id(value.job_id) || !id(value.task_id) || value.provider !== 'volcengine-ark'
          || !['POLLING','SUCCEEDED','QC_FAILED','FAILED','EXPIRED','CANCELLED'].includes(value.state)) invalid();
      return {usage:null};
    }
    let status = value;
    if (Object.hasOwn(value,'schema_version')) {
      if (value.schema_version !== 'ark-durable-generation-receipt.v1'
          || !id(value.workId) || !id(value.task_id) || typeof value.version !== 'string' || !/^V[1-9][0-9]{0,3}$/.test(value.version)
          || typeof value.job_path !== 'string' || !value.job_path || /[\u0000-\u001f\u007f]/.test(value.job_path)
          || expected.jobPath !== undefined && value.job_path !== expected.jobPath
          || expected.taskId !== undefined && value.task_id !== expected.taskId
          || typeof expected.version === 'string' && value.version !== expected.version
          || expected.workId !== undefined && value.workId !== expected.workId
          || Object.hasOwn(value,'video') && value.video !== null && (!object(value.video) || typeof value.video.path !== 'string')
          || Object.hasOwn(value,'qc') && value.qc !== null && !object(value.qc)) invalid();
      const {schema_version,workId,version,task_id,job_path,video,qc,...snapshot} = value;
      status = snapshot;
    }
    if (!id(status.durableJobId)) invalid();
    // Preserve every optional status field; the shared closed validator rejects
    // unknown fields and malformed lifecycle/recovery/usage instead of discarding them.
    validateGenerationStatus(status, expected.jobId ?? status.durableJobId);
    return structuredClone(status);
  }
  // L: with platforms the publication keeps its own status/overall; the fresh render is reported apart with the exact
  // receipt identity it adopted, so auto-delivery binds the local card to that render, never to a publication outcome.
  function producedOf(p) {
    return { version: p.data.version, video: p.data.video, cover: p.data.cover,
      ...(p.data.deliveredCovers?.length ? {covers:p.data.deliveredCovers} : {}),
      ...(p.data.adoptedOutput ? { adoptedOutput: structuredClone(p.data.adoptedOutput) } : {}),
      ...(p.data.subtitleCoverage ? { subtitleCoverage: structuredClone(p.data.subtitleCoverage) } : {}) };
  }
  async function existingProduction(exec,p) {
    const result = producedOf(p), output = result.adoptedOutput;
    if (p.kind === 'produce' && p.status === 'DONE' && !p.data.stop && output) {
      const {task,workId,version,operationId} = output;
      const technicalQc = await ctx.get('videoWorks')?.refreshTechnicalQc?.(
        {task,workId,version,operationId}, {sessionId:exec.agent.session.header.id}, exec.signal);
      if (technicalQc) result.technicalQc = technicalQc;
    }
    return result;
  }
  function reply(p, message, data = {}) {
    const coverage = p.data.subtitleCoverage;
    const notice = coverage?.scriptInferred?.notice;
    return { pipeline: p.id, status: p.status, ...(p.status==='DONE' && p.data.deliveredCovers?.length ? {covers:p.data.deliveredCovers} : {}), message: notice ? `${message} ${notice}` : message,
      ...(p.data.adoptedOutput ? { adoptedOutput: structuredClone(p.data.adoptedOutput) } : {}),
      ...(coverage ? { subtitleCoverage: structuredClone(coverage) } : {}),
      ...(p.data.durableJobId ? { jobId: p.data.durableJobId, ...(p.data.taskId ? { localJobId: p.data.taskId } : {}) } : {}), ...data };
  }
  // R71 C6 (PRD R6): an input refusal is made before any execution; say so (NOT_STARTED), so the same request can be corrected.
  // Refusals that concern an outside step's result (a post or render that may already exist) do not claim NOT_STARTED.
  function fail(code, message, field) { const outside=/OUTCOME|UNSAFE|CONFLICT|UNKNOWN/.test(String(code));
    return { status: 'NEEDS_INPUT', error: { code, message, field, expected:message, hint:'只修正指出的输入字段；不重试已提交任务。', ...(outside?{}:{execution:{state:'NOT_STARTED'}}), retryable: true } }; }
  // R71 C4: the Engine's plan-input codes (chat E contract r71-e4.1 §4.1); with execution NOT_STARTED they are correctable.
  const PLAN_INPUT_CODES = new Set(['SELECTION_PLAN_INVALID','DIALOGUE_PLAN_INVALID','DIALOGUE_REVIEW_REQUIRED','SELECTION_TRANSCRIPT_CHANGED','INVALID_REQUEST']);
  const PLAN_FIELD = /^selection(?:Plan|Sources)(?:(?:\.[A-Za-z][A-Za-z0-9_]*)|(?:\[[0-9]{1,6}\]))*$/;
  const planFieldOf = value => typeof value === 'string' && value.length <= 200 && PLAN_FIELD.test(value) ? value : null;
  function attention(sid, rec, p, r, { retryable, note } = {}) {
    const engineError = r?.value?.error;
    const errorInput = engineError && typeof engineError === 'object' ? {
      ...engineError, ...r,
      message: r.message ?? engineError.message,
      field: r.field ?? engineError.field,
      expected: r.expected ?? engineError.expected,
      hint: r.hint ?? engineError.hint,
      retryable: r.retryable ?? engineError.retryable,
      execution: r.execution ?? engineError.execution,
    } : r;
    const needsPlanField = PLAN_INPUT_CODES.has(errorInput.code) || errorInput.code === 'SELECTION_CROSSES_WORD';
    if (errorInput.execution?.state === 'NOT_STARTED'
      && (!needsPlanField || planFieldOf(errorInput.field) || planFieldOf(engineError?.field))) retryable ??= errorInput.retryable;
    const { diagnostics, ...context } = errorContext(errorInput, errorInput.diagnostics);
    const rendered=p.steps.findLast(s=>s.stage==='render');
    if(p.kind==='produce'&&r.code==='COVER_FRAME_REQUIRED'&&rendered?.code===r.code
      &&rendered.toolOutcome==='RETURNED'&&rendered.preMediaRejection&&rendered.renderInput
      &&rendered.preMediaRejection.requestSha256===rendered.renderInput.requestSha256&&!p.data.preMediaRecovery){
      const hint='补填 coverFrameSeconds（从 0 开始的秒数），保留原素材、任务和 operationId 后继续。';
      const error={code:r.code,message:r.message,...context,field:'coverFrameSeconds',expected:'有限且非负的原视频帧时间',hint,retryable:true};
      // Keep the durable recovery state; the input projection does not erase the original admission.
      finish(sid,rec,p,'NEEDS_ATTENTION',{lastError:error});
      return {pipeline:p.id,status:'NEEDS_INPUT',stage:p.stage,error,next:hint};
    }
    // R71 C4 (B33, PRD R6): any plan rejection the render tool proved NOT_STARTED (chat E marks every pre-media refusal of
    // completeSelection) keeps the task open for the same request to correct the named field; it is never a closed task.
    // Guard the field namespace on both A's context and the Engine reply, so an unrelated field never reopens a task.
    const planField = planFieldOf(context.field)
      ?? (PLAN_INPUT_CODES.has(r.code) ? planFieldOf(r.value?.error?.field) : null);
    if (p.kind === 'produce' && context.execution?.state === 'NOT_STARTED' && planField
      && (r.code === 'SELECTION_CROSSES_WORD' && context.expected && context.hint
        || PLAN_INPUT_CODES.has(r.code) && !p.data.selectionPlan && retryable !== false && !p.data.multiSource && p.data.stepsPruned !== true)
      && !unfinished(p,'render').length && p.data.selectionContext) {
      const hint=context.hint??'未开始制作。保留原素材准备与 operationId，只按上述原因修正 selectionPlan 后再提交。';
      const error={code:r.code,message:r.message,...context,field:planField,hint,retryable:true};
      finish(sid,rec,p,'NEEDS_INPUT',{lastError:error});
      return {pipeline:p.id,status:'NEEDS_INPUT',stage:p.stage,error,next:hint};
    }
    // This pre-hash producer rejection uses the existing explicit failure contract.
    // A returned error field alone still does not make pagination or waits terminal.
    const missingCoverTitle = p.kind === 'produce' && p.stage === 'cover-title'
      && r.code === 'COVER_TITLE_REQUIRED' && context.execution?.state === 'NOT_STARTED';
    const missingSource = p.kind === 'produce' && p.stage === 'source'
      && r.code === 'SOURCE_REQUIRED' && context.execution?.state === 'NOT_STARTED';
    const missingPostprocess = p.kind === 'seedance' && p.stage === 'postprocess' && r.code === 'POSTPROCESS_NOT_FOUND';
    const explicitProducerFailure = missingCoverTitle || missingSource || missingPostprocess;
    const ingestHint = Object.hasOwn(INGEST_HINTS, r.code) ? INGEST_HINTS[r.code] : undefined;
    const commitUnknown = p.kind === 'produce' && hasRenderCommitUnknown(p, errorInput);
    const commitMismatch = p.kind === 'produce' && errorInput.code === 'RENDER_COMMIT_EVIDENCE_MISMATCH';
    const untrustedEdit = p.kind === 'produce' && r.code === 'TASK_EXECUTION_UNTRUSTED';
    const next = commitMismatch
      ? '已找到原操作的文件，登记清单与原操作的冻结记录不一致。请在原作品核对版本、清单和文件摘要；当前登记待核。'
      : untrustedEdit
      ? '原剪辑操作的执行凭证未通过核验。只读核对原任务、版本和回执，保留已有成片与封面；停止重新制作。'
      : missingCoverTitle
      ? '当前素材分析尚未提供可用封面主标题。保留原素材、原任务和已保存封面格式，由原分析流程产生标题后再按受支持的原任务恢复方式处理；不要求用户补标题，不关闭封面或换参盲重试。'
      : ingestHint
      ? ingestHint
      : r.code === 'MEMBERSHIP_INSUFFICIENT_BALANCE' ? '会员余额不足：如实告诉用户充值后再继续；本轮不要再提交其他付费生成。'
      : commitUnknown ? '原操作结果未知已保留；先沿原 operationId 查询并恢复提交，不直接重复渲染。'
      : p.kind === 'produce' && UNKNOWN_RETRY.test(r.code ?? '') ? '按原操作查询已保存的制作结果，确认原写入已结束且原任务允许恢复后再继续。'
      : r.code === 'OUTCOME_UNKNOWN' || /UNCERTAIN|UNKNOWN/.test(String(r.code)) ? '上次结果未知已保留；允许按原任务和参数再次调用，新的执行与外部结果单独核验。'
      : r.code === 'FONT_MISSING_GLYPHS' ? '向用户说明缺失字形和已核验的替代字体；明确选择后，字幕传subtitleFontId，封面在相应草稿的title.fontId或subtitle.fontId应用返回的fontId，再生成新版；保留原文，不重放原失败操作。'
      : r.code === 'CHARACTER_NOT_FOUND' ? '该查询名称未匹配：先读取本会员角色目录，核对真实名称或已保存别名；不要据此要求新增、改名或替换原角色。'
      : r.code === 'ASR_TIMESTAMPS_INVALID' ? '语音识别时间戳校验失败。保留原素材、人设、选段及字幕要求，核对原任务已有记录并交技术处理；不要求用户关闭字幕、补确认或盲重试。'
      : r.code === 'CREATE_REJECTED' ? '保留原请求和全部要求，核对本次已保存证据并交技术处理；具体原因未知时如实说明。不要求用户猜测改稿、降规格、另付费重提或换任务，不自动重新提交。'
      : r.code === 'REFERENCE_DURATION_UNSUPPORTED' ? '实际引用音视频中已有的可信时长超出当前模型的单段或合计范围；本地检查已停止原请求。保留角色、素材和原任务，不静默裁剪或删掉声音，不换编号重试；按用户选择修正后作为明确的新请求处理。'
      : r.code === 'GENERATION_PLAN_NOT_READY' && diagnostics?.reasons?.includes('CHARACTER_CREDENTIAL_CHANGED') ? '角色仍绑定此配置的另一凭据版本；已保留角色和素材。先核实当前凭据账户与原素材归属，再由用户明确选择如何更新绑定；不能自动改写、删建角色或把目录已配置当成可生成。不要反复报价或改规格。'
      : r.code === 'GENERATION_PLAN_NOT_READY' ? '保留原角色、规格和创意，核对首次请求的实际解析结果与能力契约；不把本地 ready 当作供应商验证，不让用户改需求、重建或重复授权来绕过。未核验的供应商结果、账单和会员扣费保持未知。'
      : '工具已返回上述真实结果；请结合当前用户指令决定下一步，可修正参数或再次调用。';
    const mustStop = untrustedEdit || explicitProducerFailure || ingestHint || commitUnknown || commitMismatch || r.code === 'MEMBERSHIP_INSUFFICIENT_BALANCE';
    const error = { ...(missingCoverTitle ? { field: 'title', expected: '来自当前素材分析的非空封面主标题' } : {}), ...(p.kind.startsWith('seedance') && SEEDANCE_ERROR_FIELDS[r.code] ? {field:r.field??SEEDANCE_ERROR_FIELDS[r.code],...(Number.isSafeInteger(r.line)?{line:r.line}:{})} : {}), code: errorInput.code ?? 'UNKNOWN', message: String(errorInput.message ?? '').slice(0, 300), ...context,
      hint: commitMismatch || commitUnknown || untrustedEdit ? next : (context.hint ?? next),
      retryable: mustStop || needsPlanField && !planField ? false : UNKNOWN_RETRY.test(errorInput.code ?? '') ? true : (context.retryable ?? retryable ?? false) };
    finish(sid, rec, p, 'NEEDS_ATTENTION', { lastError: { ...error, ...(diagnostics ? { diagnostics } : {}) } });
    return { ...(explicitProducerFailure ? { ok: false } : {}), pipeline: p.id, status: 'NEEDS_ATTENTION', stage: p.stage, error, ...(p.data.problemReceipt?{problemReceipt:structuredClone(p.data.problemReceipt)}:{}), ...(p.kind==='seedance'&&p.data.durableJobId?{jobId:p.data.durableJobId,...(p.data.taskId?{localJobId:p.data.taskId}:{})}:{}), ...(diagnostics ? { diagnostics } : {}), ...(note ? { note } : {}), next: error.hint };
  }
  function attentionUnknown(sid, rec, p, stage, label = stage) {
    // Journal stage is not its display label. An error code/end alone cannot
    // distinguish a real reply from a caught rejection in older records.
    const recorded = p.steps.findLast(s => s.stage === stage && s.state === 'STARTED' && !s.retrySuperseded);
    const outcome = recorded?.toolOutcome === 'RETURNED' ? '已返回'
      : recorded?.toolOutcome === 'REJECTED' ? '在返回前中断' : '返回情况未确认';
    const code = recorded?.end && typeof recorded.code === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(recorded.code)
      ? `，已记录错误 ${recorded.code}` : '';
    const message = `上次${label}${outcome}${code}，原操作执行结果未知已保留；允许再次调用。`;
    return attention(sid, rec, p, { code: 'OUTCOME_UNKNOWN', message, execution: { state: 'UNKNOWN' } }, { retryable: true });
  }

  function multiSelection(rec,operationId) {
    return latest(rec,'produce',p=>p.data.multiSource&&p.data.multiSource.state!=='COMPOSED'&&(p.data.multiSource.planOperationId===operationId
      ||p.data.multiSource.clips.some(c=>c.operationId===operationId)));
  }
  function multiContinuation(exec,rec,p,resume) {
    const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false});
    const ms=p.data.multiSource,clip=ms.clips.find(c=>c.operationId===resume.operationId);
    if(!['RUNNING','NEEDS_ATTENTION'].includes(p.status)||p.data.stop
      ||ms.clips.some(c=>c.selection?.task?.sessionId!==human.sessionId)
      ||resume.attemptId!==undefined&&resume.attemptId!==clip?.selection?.attemptId)return false;
    executionOf(rec,p);
    return true; // Native page/plan, snapshot, source, stop and consumption checks remain below.
  }

  // R71 C2: the person picked this exact task from a listed CHOOSE in this very human turn (rec.resumePick, set by the
  // resolver from the person's own message). It admits only that task's own resume ids; owner, stop, snapshot, page and
  // plan checks still run. Expires with the turn (another human message) or after 30 minutes.
  function pickedContinuation(rec,p,exec) {
    const pick=rec?.resumePick,human=pick?readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace),{resolveContinuation:false}):null;
    return !!pick&&!!p&&pick.pipelineId===p.id&&pick.humanMessageId===human?.humanMessageId
      &&Date.now()-Date.parse(pick.at)<=30*60_000&&!p.data?.stop&&['RUNNING','NEEDS_ATTENTION','NEEDS_INPUT'].includes(p.status);
  }
  // Inspect the authenticated human before any record save, preparation or downstream dispatch.
  async function restoreSubtitleTask(exec,sid,rec,p,target) {
    if(p.kind!=='produce'||!p.data.args?.subtitleFixes||p.data.task||p.data.taskId)return;
    const reject=()=>{throw bindingError('ORIGINAL_RUN_BINDING_INVALID');};
    const bindings=ctx.get?.('videoSettingsBindings'),capture=bindings?.captureGenerationOwner;
    const owner=capture?.call(bindings),session=exec.agent?.session,works=ctx.get?.('videoWorks'),getBound=works?.getBoundExecution;
    const snapshot=rec.settingsSnapshots?.[p.id],run=rec.taskRuns?.[target.runId],last=p.steps.findLast(s=>s.stage==='revise');
    const binding=run?.bindings?.filter(b=>b.pipelineId===p.id),planned=run?.plan?.items?.filter(row=>row.id===p.id);
    if(!owner||typeof getBound!=='function'||target.stepOutcomes?.resumeAction!=='READ_ORIGINAL'
      ||binding?.length!==1||binding[0].taskId!=null||binding[0].released||planned?.length!==1
      ||p.data.stop||p.data.stepsPruned||run.result?.stop||last?.code!=='RENDER_COMMIT_UNKNOWN'||last.toolOutcome!=='RETURNED'||!last.end
      ||!Array.isArray(p.data.args.subtitleFixes)||!p.data.args.subtitleFixes.length||!p.data.args.subtitleFixes.every(f=>Number.isInteger(f.wordIndex))
      ||last.operationId!=='subtitle-'+digest([sid,p.id,p.data.workId,p.data.baseline]))reject();
    const ownerKey=settingsHash(owner.accountOwner),task={sessionId:snapshot?.task?.sessionId,taskId:snapshot?.task?.taskId};
    taskRunReport(rec,{ownerKey,target:null});
    if(typeof task.taskId!=='string'||!task.taskId||task.sessionId!==session?.header?.id||snapshot.task.sessionHandle!==sid||snapshot.task.pipelineId!==p.id
      ||run.ownerKey!==ownerKey||run.sessionId!==task.sessionId||run.sessionHandle!==sid
      ||snapshot.sha256!==planned[0].settingsSha256||p.data.settingsSnapshot?.sha256!==snapshot.sha256
      ||taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey}).key!==run.id
      ||rec.identity?.taskId!==task.taskId||rec.identity?.workId!==p.data.workId)reject();
    const originalRequest={action:'reviseSubtitle',workId:p.data.workId,version:p.data.baseline,operationId:last.operationId,
      replacements:p.data.args.subtitleFixes.map(f=>({wordIndex:f.wordIndex,text:f.to}))};
    const pin=()=>fullDigest([p.data.args,p.data.task??null,p.data.taskId??null,p.data.workId,p.data.baseline,p.data.stop??null,p.data.stepsPruned??false,
      rec.identity,p.data.settingsSnapshot,rec.settingsSnapshots[p.id],last,run.ownerKey,run.sentence,run.plan,run.bindings,run.result?.stop??null]);
    const before=pin(),header=fullDigest(session.header),source=humanRequestSource(exec);
    const check=()=>{exec.signal?.throwIfAborted();owner.assertCurrent();
      if(ctx.get?.('videoSettingsBindings')!==bindings||bindings.captureGenerationOwner!==capture
        ||ctx.get?.('videoWorks')!==works||works.getBoundExecution!==getBound||ctx.sessions.get(session.header.id)!==session
        ||fullDigest(session.header)!==header||humanRequestSource(exec)!==source||records.get(sid)!==rec||rec.pipelines[p.id]!==p||pin()!==before)reject();};
    check();
    const read=await step(exec,sid,rec,p,'recovery-task-read','video_settings',{request:{action:'read',projection:'metadata'}});check();
    if(!read.ok||read.value.currentTask?.sessionId!==task.sessionId||read.value.currentTask.taskId!==task.taskId)reject();
    const listed=await step(exec,sid,rec,p,'recovery-task-list','video_cards',{request:{action:'list',ownerEpoch:read.value.ownerEpoch}});check();
    const rows=listed.ok?(listed.value.items??[]).filter(row=>row.workId===p.data.workId&&row.sourceSessionId===task.sessionId):[];
    if(rows.length!==1||!Number.isSafeInteger(rows[0].currentVersion)||rows[0].currentVersion<=p.data.baseline)reject();
    const bound=await getBound.call(works,task,rows[0].currentVersion,{sessionId:task.sessionId},exec.signal);check();
    if(typeof bound?.authority?.assertCurrent!=='function')reject();
    await bound.authority.assertCurrent();check();
    const reservation=bound.reservation;
    if(!sameIdentity(bound.task,task)||!sameIdentity(bound.snapshot?.task,task)||!['PROCESSING','COMPLETED'].includes(bound.status)
      ||reservation?.workId!==p.data.workId||reservation.version!==rows[0].currentVersion||reservation.operationId!==last.operationId
      ||typeof reservation.reservationId!=='string'||!reservation.reservationId||!/^[a-f0-9]{64}$/.test(bound.requestDigest??'')
      ||!sameIdentity(bound.identities?.workActionRequest,originalRequest))reject();
    p.data.task=task;save(sid,rec);
  }
  function releasedEditStart(p) {
    return p.kind==='produce' && p.data.settingsSnapshot==='PENDING' && !p.data.stop && !p.data.stepsPruned
      && p.data.lastError?.execution?.state==='NOT_STARTED' && p.data.readiness?.blocked?.length>0
      && p.steps.every(s=>s.state==='DONE' && ['settings-capture','source-folder','read','cards'].includes(s.stage));
  }
  async function continuationAdmission(name,args, exec, rec) {
    if(originalCalls.has(sidOf(exec)))return null; // existing exact original-run binding remains authoritative
    // Keep original queries available; collect() separately admits postprocessing before any local preparation.
    if(name==='seedance_generate'&&(args.mode==='status'||args.jobPath))return null;
    const sessionAuthority=createArkSessionAuthority(ctx,config.workspace);
    const human=readArkTaskSource(exec,sessionAuthority,{resolveContinuation:false});
    const generationIntent=name==='seedance_generate'&&(args.mode??'generate')==='generate'
      ?readArkTaskIntent(exec,sessionAuthority).mode:null;
    const resume=args.selectionPlan??args.selectionPage??args.selectionFrames;
    const p=resume?resume.operationId&&(multiSelection(rec,resume.operationId)
      ??latest(rec,'produce',p=>p.data.selectionContext?.operationId===resume.operationId)
      ??latest(rec,'seedance',p=>p.data.selectionContext?.operationId===resume.operationId)):latest(rec,name==='seedance_generate'?'seedance':'produce');
    if(name==='produce_video'&&!resume){
      const named=args.workId!==undefined||args.version!==undefined;
      const command=human.rawText?.trim().replace(/^(?:请)?(?:继续|接着)\s*/u,'')??'';
      const complete=/^(?:请)?(?:完成|补齐|补全)[^，。；;\n]{0,60}封面/u.test(command);
      const permitted=newTaskIntent(command,{revision:'cover'});
      if((named||complete&&args.coverOnly)&&(args.platforms?.length||args.publicationModes))
        return fail('INVALID_REQUEST','此次只补原作品的封面，请单独提交发布要求。','platforms');
      const bound=rec.identity;
      if(named&&(args.coverOnly!==true||!bound?.workId||bound.sessionId!==human.sessionId
        ||args.workId!==undefined&&args.workId!==bound.workId&&args.workId!==bound.displayId
        ||args.version!==undefined&&(!Number.isSafeInteger(args.version)||args.version<1||args.redoOfVersion!==undefined&&args.version!==args.redoOfVersion)))
        return fail('COVER_BASE_REQUIRED','请核对本会话已有作品号及其原版本。','workId');
      if(args.coverOnly===true&&bound?.workId&&bound.sessionId===human.sessionId&&permitted
        &&(named||complete&&typeof args.source==='string'&&isAbsolute(args.source))){
        exec.coverCompletion={workId:bound.workId,complete};return null;
      }
      if(named&&!permitted)return fail('TASK_INTENT_UNCLEAR','请明确说明要对原作品执行的封面修订。','coverOnly');
    }
    if(name==='produce_video'&&!resume&&typeof args.sourceFolder==='string'){
      const folder=args.sourceFolder, humanSource=humanRequestSource(exec), reply=human.rawText.trim();
      const originalTurn=!!p&&p.data.humanSource===humanSource;
      const originalDiscovery=originalTurn&&p.stage==='source-folder'&&folder!==p.data.args?.sourceFolder;
      const folderReply=reply===basename(folder)||reply===folder||/(?:素材|文件夹|目录)(?:已|在|放在)|(?:已经|已)(?:保存|放)[在到入]/u.test(reply);
      if(originalDiscovery||!originalTurn&&!newTaskIntent(reply)&&(p?.stage==='source-folder'||folderReply)){
        // A repeated answer keeps its original operation; produceVideo still checks stop and execution identity.
        if(p?.data.sourceContinuation&&selectionHumanSource(p)===humanSource&&sameIdentity(args,p.data.args))return null;
        const clauses=taskClauses(reply,{splitDataLabels:false}).filter(c=>!/^(?:请)?(?:继续|沿用原来(?:的)?要求)$/u.test(c));
        const answer=clauses.length===1?clauses[0].replace(/^(?:(?:素材|文件|视频)(?:已(?:经)?)?|已(?:经)?)?(?:保存|放)?(?:在|到|入)\s*/u,'').trim():'';
        // A bare name can also be a user directive. An explicit pathname distinguishes such names.
        const ambiguousLabel=clauses[0]===answer&&!isAbsolute(answer)&&(continuationMessage(answer)
          ||/[?？]|(?:不|禁止|别|勿|没有).*(?:扣款|扣费|付费|付款|支付|费用)/u.test(answer));
        const waiting=Object.values(rec.pipelines??{}).filter(row=>{
          const root=row.data?.args?.sourceFolder;
          if(row.kind!=='produce'||row.stage!=='source-folder'||!['RUNNING','NEEDS_ATTENTION'].includes(row.status)||row.data.stop
            ||row.data.folderSource||row.data.source||row.data.stepsPruned||!row.steps.length||!row.steps.every(step=>step.state==='DONE'
              &&(step.stage==='settings-capture'&&step.name==='video_settings'||step.stage==='source-folder'&&step.name==='glob'||step.stage==='source-continuation'))
            ||typeof root!=='string'||!isAbsolute(root)||!isAbsolute(folder)||folder!==resolve(folder)
            ||!sameIdentity({...args,sourceFolder:null},{...row.data.args,sourceFolder:null}))return false;
          const child=relative(root,folder);
          if(!child||child==='..'||child.startsWith('..'+sep)||isAbsolute(child))return false;
          if(originalDiscovery)return row===p;
          return !ambiguousLabel&&!human.planContext&&!human.uiAction&&[child,folder].some(path=>[path,path+'目录',path+'文件夹'].includes(answer));
        });
        if(waiting.length!==1||!executionOf(rec,waiting[0]))
          return fail('PIPELINE_SOURCE_MISMATCH','请按原任务核对素材目录和本次执行指令。');
        exec.sourceContinuation=waiting[0].id;return null;
      }
    }
    // Structured requests name their target directly. The resolver only fills
    // a missing target for a plain continuation or an existing task choice.
    const explicit=explicitResumeChoice(human.rawText);
    if(explicit&&resume&&p&&!rec.resumeChoice){
      const pick=rec.resumePick;
      const sameAnswer=pick?.humanMessageId===human.humanMessageId&&pick.contentSha256===human.contentSha256&&pick.choiceAction===explicit.action;
      const expectedParent=explicit.action==='NEW_LOCAL_VERSION'?p.data.parentPipeline:p.id;
      if(!sameAnswer||pick.pipelineId!==expectedParent)return fail('RESUME_CHOICE_UNCLEAR','选段操作与所选原任务不一致。');
    }
    const card=(generationIntent==='original'||continuationIntent(human.rawText,{})) && human.card;
    if(card && (resume || args.mode==='postprocess')){
      const owner=currentOwner();
      const resolved=owner&&resolveResumeTarget(rec,{ownerKey:settingsHash(owner.accountOwner),sessionHandle:sidOf(exec),sessionId:human.sessionId,card});
      const selected=rec.pipelines?.[resolved?.pipelineId];
      const matches=resume?selected && selected.id===p?.id
        :selected?.kind==='seedance' && args.jobId && selected.data?.durableJobId===args.jobId;
      if(resolved?.decision!=='BOUND'||!matches)
        return fail('RESUME_CHOICE_UNCLEAR','本次续办的操作与当前作品或版本不一致。');
    }
    if(resume&&p&&!(explicit&&rec.resumeChoice)||args.mode==='postprocess'&&!(explicit||rec.resumeChoice&&(pickLike(human.rawText)||human.questionAnswers?.length)))return null;
    // R71 C2 (PRD §5): a plain 「继续」 (no resume ids) goes through the one resolver, not silently to the newest pipeline.
    // It selects only; the original task keeps its own arguments, snapshot and lineage checks below.
    let target=null;
    if(explicit || !resume || name==='produce_video'&&(continuationIntent(human.rawText,{})||pickLike(human.rawText))
      &&!(p?.data.selectionContext&&pickedContinuation(rec,p,exec))){
      const owner=currentOwner();
      const resolved=owner?resolveResumeTarget(rec,{ownerKey:settingsHash(owner.accountOwner),sessionHandle:sidOf(exec),sessionId:human.sessionId,human,card}):null;
      if(card && resolved?.decision!=='BOUND')
        return fail('RESUME_CHOICE_UNCLEAR','当前作品和版本无法唯一对应本会话的可续办任务。');
      const choosing=!!rec.resumeChoice&&(rec.resumeChoice.humanMessageId!==human.humanMessageId||resolved?.reason==='CHOSEN');
      // Only a plain 「继续」 resolves a task. A held or read-only message (「继续，只查看状态」「先别继续」) keeps the old checks.
      const plain=generationIntent==='original'||continuationIntent(human.rawText,{})||pickLike(human.rawText)||!!explicit;
      const prev=rec.resumePick;
      const replay=explicit&&prev?.choiceAction===explicit.action&&prev.humanMessageId===human.humanMessageId
        &&prev.contentSha256===human.contentSha256&&Date.now()-Date.parse(prev.at)<=RESUME_CHOICE_TTL_MS;
      if(replay){
        const row=rec.taskRuns?.[prev.runId],parent=rec.pipelines?.[prev.pipelineId];
        if(!owner||!row||row.ownerKey!==settingsHash(owner.accountOwner)||row.sessionId!==human.sessionId||!parent||parent.data.stop
          ||resumeChoiceBinding(row,parent).pin!==prev.pin)return fail('RESUME_CHOICE_UNCLEAR','原选择已变化，请重新查看任务列表。');
        if(explicit.action==='NEW_LOCAL_VERSION'){
          const child=Object.values(rec.pipelines).find(item=>item.data?.parentPipeline===parent.id&&item.data.humanSource===humanRequestSource(exec));
          if(child?.data.selectionContext&&child.status==='RUNNING')return selectionReply(child,child.data.selectionContext);
          if(child)return reply(child,'已读取本次本地版本的制作记录。',producedOf(child));
          return fail('RESUME_CHOICE_UNCLEAR','本次新版本的记录暂未核实，请重新查看任务列表。');
        }
        target={runId:row.id,pipelineId:parent.id,reason:'CHOSEN',stepOutcomes:stepOutcomes(rec,parent.id)};
      }
      if(explicit&&!replay&&!rec.resumeChoice)return fail('RESUME_CHOICE_UNCLEAR','请先查看当前任务列表，再选择任务与操作。');
      if(choosing&&resolved?.choiceIgnored){delete rec.resumeChoice;save(sidOf(exec),rec);}
      if(resolved&&choosing&&resolved.reason==='CHOSEN'){
        // The person's pick binds this human turn to that one task: its own resume ids (and only those) are admitted below.
        const parent=rec.pipelines[resolved.pipelineId];
        if(resolved.choiceAction){
          if(human.planContext||human.uiAction)return fail('RESUME_CHOICE_UNCLEAR','请在原会话选择任务。');
          const checked=selectOriginalRun(rec,{header:exec.agent.session.header,human,ownerKey:settingsHash(owner.accountOwner),sessionHandle:sidOf(exec)},{allowContinuation:true});
          if(checked?.pipelineId!==parent.id)return fail('RESUME_CHOICE_UNCLEAR','所选原任务已变化，请重新查看任务列表。');
        }
        delete rec.resumeChoice;rec.resumePick={runId:resolved.runId,pipelineId:resolved.pipelineId,humanMessageId:human.humanMessageId,
          contentSha256:human.contentSha256,at:now(),...(resolved.choiceAction?{choiceAction:resolved.choiceAction,pin:resolved.pin}:{})};
        save(sidOf(exec),rec);
        if(resolved.choiceAction==='NEW_LOCAL_VERSION'){
          const checkLocalRevision=()=>{
            owner.assertCurrent();exec.signal?.throwIfAborted();
            if(rec.pipelines[parent.id]!==parent||parent.data.stop||resumeChoiceBinding(rec.taskRuns[resolved.runId],parent).pin!==resolved.pin
              ||humanRequestSource(exec)!==fullDigest([human.sessionId,human.humanMessageId,human.contentSha256,null]))
              throw bindingError('ORIGINAL_RUN_CHANGED');
          };
          let edit=parent.data.args,originalWorkId=parent.data.workId;
          if(parent.kind==='seedance'){
            const service=ctx.get('arkGenerationResume'),job=parent.data.durableJobId;
            if(!job||typeof service?.captureDelivery!=='function')return fail('GENERATION_SOURCE_UNAVAILABLE','尚未核到原生成任务的本地源片。');
            const original=await service.captureDelivery(job,{signal:exec.signal,assertCurrent:owner.assertCurrent});
            await original.assertCurrent();checkLocalRevision();
            if(ctx.get('arkGenerationResume')!==service)return fail('ORIGINAL_RUN_CHANGED','所选任务的原片服务已变化。');
            const binding=original.record?.binding,video=original.receipt?.value?.video;
            if(!parent.data.taskId||binding?.sessionId!==human.sessionId||binding.taskId!==parent.data.taskId||!binding.workId||originalWorkId&&binding.workId!==originalWorkId
              ||taskReportVersion(binding.version)!==taskReportVersion(parent.data.postprocess?.sourceVersion??parent.data.version)
              ||typeof video?.path!=='string'||!video.path||!/^[a-f0-9]{64}$/u.test(video.sha256??''))return fail('GENERATION_DELIVERY_BINDING_INVALID','原生成源片与所选任务不一致。');
            originalWorkId=binding.workId;
            edit={source:resolve(config.workspace,video.path),redoOfVersion:taskReportVersion(binding.version)};
          }
          const {publicationModes,...local}=edit;
          const base=taskReportVersion(parent.data.version);
          if(parent.kind==='produce'&&base!==null)local.redoOfVersion=base;
          checkLocalRevision();
          return produceVideo({...local,newVersion:true,platforms:[]},{...exec,localRevisionParent:parent,localRevisionWorkId:originalWorkId,checkLocalRevision});
        }
        target=resolved;}
      else if(resolved&&plain&&resolved.reason==='CHOICE_UNCLEAR')
        return {status:'NEEDS_INPUT',error:{code:'RESUME_CHOICE_UNCLEAR',message:'未能对应到刚才列出的任务；请回复要继续的任务序号（如「1」）。未开始执行。',
          field:'continue',expected:'刚才列出的任务序号或素材名',hint:'只回复序号；不要重复整句要求。',execution:{state:'NOT_STARTED'},retryable:true}};
      else if(!replay&&plain&&resolved?.decision==='CHOOSE'){
        rec.resumeChoice={askedAt:now(),humanMessageId:human.humanMessageId,runIds:resolved.candidates.map(c=>c.runId),materials:resolved.candidates.map(c=>c.material),pins:resolved.candidates.map(c=>c.pin)};save(sidOf(exec),rec);
        const lines=resolved.candidates.map((c,i)=>`${i+1}. ${c.material}（开始于 ${c.startedAt??'未知'}；已完成 ${c.progress.done.join('、')||'无'}；下一步 ${c.progress.nextAction??c.progress.next??'无'}）`);
        return {status:'NEEDS_INPUT',error:{code:'RESUME_CHOICE_REQUIRED',message:('当前会话有多个可继续的任务，请选择一个：'+lines.join('；')).slice(0,600),
          field:'continue',expected:'任务序号和操作',hint:'回复“第2项，补缺”恢复原操作，或回复“第2项，另做一版本”创建本地新版本。',execution:{state:'NOT_STARTED'},retryable:true},
          candidates:resolved.candidates.map(({runId,taskId,material,startedAt,progress,workId,version,operationId,state,outputEvidence,availableActions})=>({runId,taskId,materialName:material,startedAt,progress,workId,version,operationId,state,outputEvidence,availableActions}))};
      }
      else if(!replay&&(resolved?.reason==='PICKED_ORIGINAL'||(plain&&['ONE','BOUND'].includes(resolved?.decision)))
        &&(!resume||resolved.stepOutcomes?.resumeAction==='READ_ORIGINAL'))target=resolved;
      else if(plain&&resolved?.reason==='NO_OPEN_TASK'&&!p&&!human.planContext && (generationIntent==='original' || rec.receipts?.length || isOriginalTaskContinuation(human.rawText)))
        return {status:'NEEDS_INPUT',error:{code:'RESUME_NO_TASK',message:'当前会话没有可继续的任务。未开始执行。',field:'continue',
          expected:'一个新的任务要求',hint:'如实告诉用户没有可继续的任务；不要自行新建任务。',execution:{state:'NOT_STARTED'},retryable:true}};
    }
    if(target){
      const chosen=rec.pipelines[target.pipelineId];
      if(chosen.data.stop||chosen.status==='STOPPED')return fail('TASK_STOPPED','原任务已停止。');
      if(generationIntent==='original'){
        if(chosen.kind!=='seedance')return fail('PIPELINE_SOURCE_MISMATCH','所选任务没有原生成订单，请查看原任务记录。','prompt');
        if(chosen.data.jobPath&&chosen.data.submissionAttempted&&UNKNOWN_RETRY.test(chosen.data.lastError?.code??''))
          return collect(exec,sidOf(exec),rec,chosen,chosen.data);
        return taskStatus({jobId:chosen.id},exec);
      }
      if(chosen.kind==='seedance'&&explicit?.action==='RESUME_ORIGINAL'){
        const jobId=chosen.data.durableJobId;
        if(!jobId)return fail('ORIGINAL_QUERY_REQUIRED','原生成单的查询号尚未核实。');
        if(name==='seedance_generate'&&args.mode==='postprocess'&&args.jobId===jobId&&chosen.data.postprocess?.state==='WAITING_SELECTION')
          return retryPostprocess({mode:'postprocess',jobId},exec,sidOf(exec),rec);
        return reply(chosen,'请先查询所选原生成任务的结果，沿用该源片继续本地后期。',{sameTask:'RESUME_TARGET',resume:{
          runId:target.runId,pipeline:chosen.id,operationId:resumeChoiceBinding(rec.taskRuns[target.runId],chosen).operationId,
          jobId,resumeAction:'READ_ORIGINAL'},nextTool:'task_status'});
      }
      if (releasedEditStart(chosen) && sameIdentity(args,chosen.data.args)) return null;
      if(chosen.data.settingsSnapshot==='PENDING'&&!chosen.data.stepsPruned
        &&chosen.steps.every(step=>['settings-capture','read','source-folder','readiness'].includes(step.stage)))return null;
      executionOf(rec,chosen);
      if(name==='produce_video'&&args.coverOnly===true&&chosen.status==='DONE'){
        const {sourceFolder,...coverArgs}=args;
        const covers=[...(chosen.data.covers??chosen.data.args?.covers??[]),...(args.covers??[])];
        return produceVideo({...coverArgs,covers:covers.filter((c,i)=>covers.findIndex(x=>x.platform===c.platform&&x.orientation===c.orientation)===i)},exec);
      }
      const nextCall=target.stepOutcomes?.resumeFrom==='cutPlan'&&chosen.data.selectionContext?.operationId
        ?` 下一步调用：produce_video {selectionPage:{operationId:"${chosen.data.selectionContext.operationId}",offset:0}}，读完分页后传 selectionPlan。`:'';
      const resumeView={runId:target.runId,pipeline:chosen.id,resumeFrom:target.stepOutcomes?.resumeFrom??null,resumeAction:target.stepOutcomes?.resumeAction??null,
        steps:target.stepOutcomes?.steps.map(({step,state})=>({step,state}))??[],
        ...(chosen.data.selectionContext?.operationId?{operationId:chosen.data.selectionContext.operationId}:{})};
      // Collection reads the selected original operation with its saved arguments;
      // model-supplied new-version/selection fields cannot replace or rerender it.
      const collectOriginal=name==='produce_video'&&chosen.kind==='produce'&&resumeView.resumeAction==='READ_ORIGINAL';
      if(chosen.status==='DONE'&&!collectOriginal&&Object.keys(args).length&&!sameIdentity(args,chosen.data.args))return null;
      if(chosen.status==='DONE')return reply(chosen,'原任务已有结果，未重复制作或发布。',{sameTask:'REPORT_EXISTING',...await existingProduction(exec,chosen),resume:resumeView});
      // A task the member picked, or the one started task the resolver bound, admits only its own continuation.
      if(!collectOriginal&&!sameIdentity(args,chosen.data.args)&&!['CHOSEN','EARLIER_STARTS_RELEASED','CARD_BOUND'].includes(target.reason))return null;
      const pickedOriginal=target.stepOutcomes?.resumeAction==='READ_ORIGINAL'&&pickedContinuation(rec,chosen,exec);
      if(collectOriginal&&(!sameIdentity(args,chosen.data.args)||!pickedOriginal&&chosen.data.humanSource!==humanRequestSource(exec))||!collectOriginal&&((chosen!==p&&!pickedOriginal)||!sameIdentity(args,chosen.data.args)))
        return reply(chosen,`继续原任务「${resumeMaterial(chosen)}」：已核对各步结果，下一步为 ${resumeView.resumeAction==='READ_ORIGINAL'?'核查并恢复原操作结果（不重新制作）':resumeView.resumeFrom??'无'}。沿用原任务的原参数与 operationId 续接；不要重复整句要求。${nextCall}`,{sameTask:'RESUME_TARGET',resume:resumeView});
      await restoreSubtitleTask(exec,sidOf(exec),rec,chosen,target);
      const owner=currentOwner();owner?.assertCurrent();
      const selected=selectOriginalRun(rec,{header:exec.agent?.session?.header,human,ownerKey:settingsHash(owner.accountOwner),sessionHandle:sidOf(exec)},{allowContinuation:true});
      if(!selected)return reply(chosen,'原任务已有结果，未重复制作或发布。',{sameTask:'REPORT_EXISTING',version:chosen.data.version,video:chosen.data.video,resume:resumeView});
      // The outer call already owns this session lock. taskControl.resume marks only the nested original call; the nested
      // wrapper leaves that outer lock untouched and still enforces the exact original args, snapshot and journal.
      const resumed=await taskControl.resume(selected,{agent:exec.agent,signal:exec.signal,
        assertCurrent(){exec.signal?.throwIfAborted();owner.assertCurrent();},
        readRecord:()=>records.readFresh(sidOf(exec)),
        allowActive:true,parent:exec.token,rootCallId:exec.rootCallId??exec.callId});
      return resumed&&typeof resumed==='object'?{...resumed,resume:resumeView}:resumed;
    }
    if(p?.status==='DONE'&&(!Object.keys(args).length||sameIdentity(args,p.data.args))&&continuationIntent(human.rawText,{}))
      return reply(p,'原任务已有结果，未重复制作或发布。',{sameTask:'REPORT_EXISTING',...await existingProduction(exec,p)});
    return null;
  }

  const impl = { produce_video: produceVideo, seedance_generate: seedance, publish: publishFlow, task_status: taskStatus };
  for (const [name, def] of Object.entries(TOOL_DEFS)) {
    const definition={ name, description: def.description, parameters: def.parameters, output,
      async execute(args, exec) {
        registerTaskControl();
        const sid = sidOf(exec);
        const readOnly=name==='task_status',original=originalCalls.get(sid);
        if (!readOnly&&active.has(sid)&&original?.allowActive!==true) return { status: 'NEEDS_ATTENTION', error: { code: 'PIPELINE_BUSY', message: '本任务流程仍在运行，可查询原任务状态；请等待原写入完成。', retryable: false } };
        if(!readOnly&&(!original||original.allowActive!==true)){
          active.add(sid);
          const controller=new AbortController();
          exec={...exec,signal:exec.signal?AbortSignal.any([exec.signal,controller.signal]):controller.signal};
          let finish;const done=new Promise(resolve=>{finish=resolve;});
          activeCalls.set(sid,{exec,controller,executionKey:null,done,finish});
        }
        try {
          exec.signal?.throwIfAborted();
          const rec = records.get(sid);
          if(records.lastReadFailure?.(sid))throw recordUnavailable(sid);
          if(original){if(exec.callId!==original.callId||name!==original.selected.name||!isDeepStrictEqual(args,original.selected.args))throw Object.assign(new Error('ORIGINAL_RUN_CHANGED'),{code:'ORIGINAL_RUN_CHANGED'});original.check(rec);}
          if(name==='produce_video'&&args?.selectionPlanFile!==undefined)
            args={selectionPlan:readSelectionPlanFile(args,exec)};
          // A dialogue plan names the preparation it was written for; the outer locator repeats that identity.
          if(args?.selectionPlan&&args.selectionPlan.operationId===undefined&&typeof args.selectionPlan.dialogue?.operationId==='string')
            args={...args,selectionPlan:{operationId:args.selectionPlan.dialogue.operationId,...args.selectionPlan}};
          const regeneration=regenerationCalls.get(sid);
          const ownRegeneration=regeneration&&name==='seedance_generate'&&exec.callId===regeneration.callId;
          if((name==='produce_video'||name==='seedance_generate')&&!ownRegeneration){const held=await continuationAdmission(name,args??{},exec,rec);if(held)return held;}
          if(!readOnly){if (!rec.versions?.length) await recordedRender(exec, rec);save(sid, rec);}
          const result=await impl[name](args ?? {}, exec);
          const technicalFailure=result.status==='NEEDS_ATTENTION'&&result.error?.retryable===false
            &&(name==='produce_video'&&result.error.code!=='SOURCE_NOT_AUTHORIZED'||result.error.code==='CREATE_REJECTED'||LOCAL_PROCESSING_FAILURES.has(result.error.code)
              ||result.error.code==='GENERATION_PLAN_NOT_READY'&&result.diagnostics?.reasons?.some(reason=>['VIDEO_SPEC_UNSUPPORTED','MODEL_UNSUPPORTED','DURATION_UNSUPPORTED'].includes(reason)));
          if(['seedance_generate','produce_video'].includes(name)&&technicalFailure){
            // Keep the original failure receipt and allow read-only diagnosis.
            // The operation's recovery guards still prevent unchanged writes.
            result.message=`原${name==='produce_video'?'剪辑':'生成'}在${result.stage??'处理'}阶段停止（${result.error.code}）。${result.error.hint??'保留原任务，需技术核对已有证据。'}`;
          }
          return result;
        } catch (e) { return { ...(e?.code === 'TASK_RECORD_UNAVAILABLE' ? { ok: false } : {}), status: 'NEEDS_ATTENTION', error: { code: e?.code ?? 'PIPELINE_INTERNAL', ...(SEEDANCE_ERROR_FIELDS[e?.code] ? {field:e.field??SEEDANCE_ERROR_FIELDS[e.code],...(Number.isSafeInteger(e.line)?{line:e.line}:{}),...(e.field ? {stage:'prepare-input'} : {})} : {}), message: String(e?.message ?? e).slice(0, 200), ...(typeof e?.expected==='string'?{expected:e.expected,hint:e.hint}:{}),
          // R71 C6/C1 (PRD R6, R1.1): pass the failing field, the execution state the thrower proved, and a save failure's cause.
          ...(typeof e?.field==='string'&&!SEEDANCE_ERROR_FIELDS[e?.code]?{field:e.field}:{}),...(['NOT_STARTED','UNKNOWN','DONE'].includes(e?.execution?.state)?{execution:{state:e.execution.state}}:{}),
          ...(e?.saveFailure?{saveFailure:{code:e.saveFailure.code,frames:e.saveFailure.frames,...(e.saveFailure.binding?{binding:e.saveFailure.binding}:{})}}:{}), retryable: e?.retryable===true && typeof e?.expected==='string' } }; }
        finally { if(!readOnly&&(!original||original.allowActive!==true)){
          const running=activeCalls.get(sid),rec=records.get(sid),run=rec.taskRuns?.[running?.executionKey];
          setRunReportActive(run,false);
          if(run)records.save(sid,rec);
          active.delete(sid);activeCalls.delete(sid);running?.finish();
        } }
      } };
    definitions.set(name,definition);ctx.tools.register(definition);
  }
  return { tools: PIPELINE_TOOLS };
}

// A queued publish observation is neither a new human request nor the previous
// schedule occurrence. Undefined means ordinary routing, null means no unique
// local notice. A claimed schedule still goes through its original checks.
export function currentPublishFollowup({agent}, incoming = []) {
  const session = agent?.session, events = session?.snapshotEvents?.() ?? session?.events;
  const index = events?.findLastIndex(event => event.type === 'turn/start') ?? -1;
  if (index < 0) return;
  const turn = events.slice(index + 1);
  const users = turn.filter(event => event.type === 'user/message');
  const sources = [...users.map(event => event.data), ...incoming].map(message => message?.source);
  const notices = sources.filter(source => source?.kind === 'publish-followup');
  if (!notices.length || sources.some(source => isDirectHumanSource(source)) ||
      claimedScheduleMessage(session, events, events[index])) return;
  if (notices.length !== 1 || sources.some(source => source?.kind === 'schedule') ||
      turn.some(event => event.type === 'turn/end') || !session.isOwnSeq?.(events[index].seq) ||
      users.some(event => !session.isOwnSeq(event.seq))) return null;
  return notices[0];
}
