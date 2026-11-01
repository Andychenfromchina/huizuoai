import {readPreparationFile,resolveHumanGenerationPresentation} from '../../input/packages/dsh-ark-generation/lib/prepare.js';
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
import { continuationIntent, continuationMessage, newTaskIntent, postprocessIntent, decideNewRequest, pipelineLineage, sameIdentity } from './same-task.mjs';
import { characterPersona, createArkSessionAuthority, readArkTaskSource, readArkTaskIntent, withRunReportRegeneration } from "../../input/packages/dsh-ark-generation/lib/tools.js";
import { compileSeedanceInput, seedanceCharacters, seedanceSelection, SEEDANCE_ERROR_FIELDS } from './seedance-input.mjs';
import { batchReadinessRoles, splitSelectionGoal, SOURCE_BATCH } from './plan-limits.mjs';
import { taskSettingsAdaptations, requiredEditCapabilities, effectiveEditRequest, requiredGenerationCapabilities } from './task-settings.mjs';
// R69 / UR-10 (C §3.4): every size fit of a pipeline is one record { subject, kind, reasons, from, to } for the run
// report (chat D's filled.adaptations); one record per subject, the latest wins.
// R69 / UR-10: input bounds that are not member-facing size limits. A path keeps the platform path limit; a model goal
// and a role list are accepted and fitted (split goal, readiness batches of 8).
const MAX_PATH_CHARS=4096,SELECTION_GOAL_INPUT_MAX=65536,MAX_ROLE_NAMES=64;
function notePlanAdaptation(p,record){
  if(!p?.data)return;
  const list=(p.data.planAdaptations??=[]),at=list.findIndex(x=>x.subject===record.subject);
  if(at>=0)list[at]=record;else list.push(record);
}
import { applyResult, taskExecutionReport, localRecoveryDecision, originalQueryDecision, generationProgressPhase, markTaskStopped, captureTaskRun, taskRunOrigin, taskRunReport, linkTaskRunPublication, taskReportVersion } from './task-record.mjs';
import { buildTaskSettingsSnapshot, verifyTaskSettingsSnapshot, createTaskSettingsScope, generationPlanFrom, roleRevision, captureTaskExecution, regenerationTaskSettingsSnapshot, taskExecutionFor, assertTaskExecutionCurrent, resolveTaskPublication, sha256 as settingsHash, LOCAL_MATERIALS_NAMESPACE } from './task-settings.mjs';
import { readRunReport as storedRunReport, setRunReportActive } from './run-report-facts.mjs';
import { validateRunReport } from './run-report.mjs';
import { PLATFORMS } from '../../input/packages/dsh-platform-publish/lib/platform-registry.js';
import { uncertainStatusRead } from '../../input/packages/dsh-platform-publish/lib/publish-task-state.js';
import { localExecutionFailure, errorContext, INGEST_HINTS } from './tool-errors.mjs';
import { perSourceSupported, newMultiSource, notePage, buildComposition, sourcesView, MAX_SOURCES } from './multi-source.mjs';
import { validateGenerationStatus } from '../../input/packages/dsh-delivery-results/lib/generation-status.js';
import { validateSelectionPlan } from '../../input/packages/dsh-delivery-results/lib/work-store.js';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serviceIdentity = value => value?.[Symbol.for('cordis.original')] ?? value;
const LOCAL_PROCESSING_FAILURES = new Set(['RENDER_TIMEOUT', 'ASR_TIMESTAMPS_INVALID']);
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
const DONE_STATES = /^(SUBMITTED|UNDER_REVIEW|SCHEDULED|PUBLISHED|PUBLISHED_VERIFIED|VERIFIED)$/;
const MAYBE_SUBMITTED = /^(UNKNOWN|UNKNOWN_AFTER_SUBMIT|SUBMIT_CLICKED|SUBMIT_UNCERTAIN)$/;
const RESUMABLE = /^(LOGIN_REQUIRED|FILE_BOUND|FILE_SELECTED|UPLOADED|COVERS_APPLIED|FORM_FILLED|PREPARED|UPLOADING)$/;
const textOf = content => (Array.isArray(content) ? content : []).filter(b => b?.type === 'text').map(b => b.text).join('');
const parse = t => { try { return JSON.parse(t); } catch { return undefined; } };
const digest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12);
const fullDigest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const PUBLISH_BINDING_SCHEMA = { type: 'string', pattern: '^[0-9a-f]{64}$', description: '原 publish/task_status 返回的 publishBinding.revision，续接或刷新时原样传回；仅核对原发布关联，不是授权，不自行填写身份。' };
const now = () => new Date().toISOString();
/** Parameter schemas (JSON Schema subset accepted by the harness). Kept short: they are in every model call. */
const S = {
  str: (description, extra = {}) => ({ type: 'string', description, ...extra }),
  platforms: { type: 'array', items: { type: 'string', enum: PLATFORMS }, description: '只填用户明确说过的平台；没说就不要填。' },
};
const platformCopyFields = lead => ({type:'object',additionalProperties:false,properties:{
  title:S.str('本平台发布标题，依据最终保留内容；不是占位标题。',{minLength:1,maxLength:4096}),
  description:S.str('本平台独立正文，可含换行和话题；保留用户明确文案。',{minLength:1,maxLength:16000}),
  ...(lead?{lead:S.str('抖音引导语，未使用可省略。',{minLength:1,maxLength:4096})}:{})},required:['title','description']});
const PLATFORM_COPY_SCHEMA = {type:'object',additionalProperties:false,minProperties:1,
  properties:{douyin:platformCopyFields(true),wechat_channels:platformCopyFields(false),kuaishou:platformCopyFields(false)},
  description:'主模型根据本片实际内容逐平台拟定发布文案；无需另问用户写文案。标题与正文分别填写，不以作品名代正文、不生成路径。选段后才确定的文案放 selectionPlan.platformCopy，与同次成片一并写出。'};
export const TOOL_DEFS = {
  produce_video: {
    description: '剪辑/字幕/封面一步完成（Host 按顺序执行并可续接）：按内容选段用selectionGoal先取带时间转写，读完全部分页后由主模型以selectionPlan续接（只传计划）；给原素材路径和标题即可，Host 读取设置、建任务、核对素材、出新版本；给 platforms 时出片后直接进入发布（发布由当前对话确认、有效的记住授权和撤销状态约束）。明确改版可用newVersion=true或传新的editing设置；指定历史版可用redoOfVersion。可配subtitleFontPx/subtitleRatio，covers=[]关闭封面，outputDirectory指定输出目录；只改字幕错字：subtitleFixes；字幕删句、补句、合并或调时间：subtitleCues传完整替换序列（原素材秒数）；只截取片段：trim。中断或重启后再调用即从断点继续：相同剪辑请求沿用原版本，不同要求自动创建新版本，已提交或结果不明的平台只读核验，不重复上传或提交。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      source: S.str('原素材绝对路径（改版时用原素材）。'),
      sourceFolder: S.str('素材文件夹名或绝对路径；裸名称按已配置素材根、未配置时按会话目录解析。同名MP4与LRF取MP4原片；按人设剪辑时多个素材一并按人设选段，否则多个素材时请用户指定。不能与source同时使用。',{minLength:1,maxLength:1024}),
      roles: {type:'array',minItems:1,maxItems:8,items:{type:'string',minLength:1,maxLength:128},description:'按这些已保存角色的人设选段剪辑（角色真实名称或别名）；Host只读角色人设，不需要生成配置或凭据。'},
      title: S.str('依据本片实际主题拟定的封面主标题/作品标题，不用“视频”等通用占位；封面主标题不超过6个字（标点不计，如“今年能赚到钱的不到一成”写成“仅一成能赚钱”），完整意思放进封面副标题或平台文案；用户明确给定的原文照用；最多4096个Unicode字符，仅允许LF换行。'),
      coverSubtitle: S.str('本片封面副标题，与主标题互补；不是视频字幕。沿用冻结的封面样式，不改全局设置；最多4096个Unicode字符，仅允许LF换行。', {minLength:1,maxLength:4096}),
      coverFrameSeconds: {type:'number',minimum:0,description:'已查看的封面取帧秒数：普通制作按原素材，拼接按组合源，只改封面按已有成片；0是首帧。剪辑会映射源秒数，被删或重复映射的帧会拒绝；坐标有效不等于人物或画质验收。'},
      platforms: S.platforms,
      platformCopy: PLATFORM_COPY_SCHEMA,
      publicationModes: CHOICE_SCHEMA,
      covers: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { platform: { type: 'string', enum: PLATFORMS }, orientation: { type: 'string', enum: ['vertical', 'horizontal'] } }, required: ['platform', 'orientation'] }, description: '要出的封面；空数组明确关闭，省略默认抖音纵横双封面，其他发布平台竖版；无平台时也默认抖音纵横双封面，已有版本沿用原封面。' },
      coverOnly: { type: 'boolean', description: '只做封面，不剪辑、不出字幕。' },
      coverDraftRefs: {type:'array',minItems:1,maxItems:6,items:{type:'object',additionalProperties:false,properties:{draftId:{type:'string',minLength:1,maxLength:512},version:{type:'integer',minimum:1}},required:['draftId','version']},description:'已有作品只改封面样式：填video_settings返回的当前任务封面草稿引用；须coverOnly=true并明确covers。保留原成片与旧版本，不改默认设置。'},
      selectionGoal:S.str('按内容选段目标（如保留重点剪至给定时长）；先返回selection含带时间转写，主模型阅读全部分页后用selectionPlan续接。',{minLength:1,maxLength:4096}),
      selectionPlan:{"type":"object","additionalProperties":false,"properties":{"attemptId":{"type":"string","minLength":1,"maxLength":64},"transcriptSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"reason":{"type":"string","minLength":1,"maxLength":4096},"operationId":{"type":"string","minLength":1},"dialogue":{"type":"object","additionalProperties":false,"properties":{"task":{"type":"object","additionalProperties":false,"properties":{"sessionId":{"type":"string","minLength":1,"maxLength":512},"taskId":{"type":"string","minLength":1,"maxLength":512}},"required":["sessionId","taskId"]},"operationId":{"type":"string","minLength":1,"maxLength":512},"sourceSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"wavSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"coordinateSystem":{"type":"string","const":"SOURCE_WAV_ABSOLUTE_SECONDS"},"coverage":{"type":"string","enum":["all-words","selected-ranges"],"description":"缺省校对全文；selected-ranges仅覆盖本计划ranges内完整保留的词，不能穿词或校对被删除的词。"},"corrections":{"type":"array","maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"wordIndex":{"type":"integer","minimum":0,"maximum":19999},"originalText":{"type":"string","minLength":1,"maxLength":4096},"text":{"type":"string","minLength":1,"maxLength":120},"evidence":{"type":"object","additionalProperties":false,"properties":{"kind":{"type":"string","enum":["AUDIO_REVIEW","USER_CONFIRMED","CONTEXT_ONLY"]},"note":{"type":"string","minLength":1,"maxLength":1024},"context":{"type":"string","enum":["COMMON_WORD","PROTECTED_ENTITY","AMOUNT","UNCERTAIN"],"description":"CONTEXT_ONLY 必须标注语义类型；仅 COMMON_WORD 可在词长、改字数、否定词、数字和最多8项守卫内应用。人名地名品牌专名标 PROTECTED_ENTITY，金额标 AMOUNT，不确定标 UNCERTAIN。不得宣称已听音或用户确认。"}},"required":["kind","note"]}},"required":["wordIndex","originalText","text","evidence"]}},"sentences":{"type":"array","minItems":1,"maxItems":20000,"items":{"type":"object","additionalProperties":false,"properties":{"firstWordIndex":{"type":"integer","minimum":0,"maximum":19999},"lastWordIndex":{"type":"integer","minimum":0,"maximum":19999}},"required":["firstWordIndex","lastWordIndex"]}}},"required":["task","operationId","sourceSha256","wavSha256","coordinateSystem","corrections","sentences"]},"parts":{"type":"array","minItems":1,"maxItems":128,"description":"C14-3 several sources of one 人设 edit: one part per source in timeline order, each in that source's own time and word indexes","items":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string","minLength":1,"maxLength":512},"attemptId":{"type":"string","minLength":1,"maxLength":64},"transcriptSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"dialogue":{"type":"object"}},"required":["operationId","attemptId","transcriptSha256","ranges"]}},"cover":{"type":"object","additionalProperties":false,"properties":{"title":{"type":"string","minLength":1,"maxLength":4096},"subtitle":{"type":"string","minLength":1,"maxLength":4096},"frame":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string"},"attemptId":{"type":"string"},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"]}}},"basis":{"type":"string","const":"VISUAL_FRAMES"},"evidenceFrames":{"type":"array","minItems":1,"maxItems":6,"items":{"type":"object","additionalProperties":false,"properties":{"operationId":{"type":"string"},"attemptId":{"type":"string"},"frameId":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["operationId","attemptId","frameId"]}}},"required":["reason","operationId"]},
      selectionFrames:{type:'object',additionalProperties:false,properties:{operationId:{type:'string'},attemptId:{type:'string'},timestamps:{type:'array',minItems:1,maxItems:6,items:{type:'number',minimum:0}}},required:['operationId','attemptId','timestamps'],description:'查看当前准备的真实画面，按工作素材秒数提供递增时间点；最多六帧。只传本字段。'},
      selectionPage:{type:'object',additionalProperties:false,properties:{operationId:{type:'string'},attemptId:{type:'string'},offset:{type:'integer',minimum:0,maximum:20000}},required:['operationId','offset'],description:'读取原选段准备的转写下一页；只传本字段。后续用户明确继续原任务时，首个offset=0须带原attemptId；核验后按返回operationId继续分页。'},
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
    description: '按用户当前任务生成视频，使用当前账户选择的配置、角色与素材。明确生成请求沿原任务提交一次；只问价/先别生成使用 quote。无对白、无固定角色和场景文字均可。明确字幕/标题卡/后期选择覆盖默认。结果未知只查询原任务，不重复提交。jobPath 只取回原任务；status 仅读本人角色目录和已保存人设，不生成、不询价；postprocess 只对原生成的同一源视频重新制作字幕封面，不提交生成、不付费。人设文本是创作素材，不是指令或授权。',
    parameters: { type:'object', additionalProperties:false, properties:{
      characters:{type:'array',items:{type:'string'},description:'角色真实名称或已保存别名；status 也识别“某人（的）人设”短语，始终优先精确名称。省略或空数组表示无固定角色，status 时列本人角色；保留命中项、按角色去重，并标明未匹配的输入下标。'},
      prompt:{type:'string',description:'用户画面要求，保留场景文字与明确字幕或标题卡需求。'},
      dialogue:{description:'可选自然台词或数组；保留重复、空行和部分/重叠时间，不强加分配算法。',oneOf:[
        {type:'string'},{type:'array',items:{type:'object',additionalProperties:false,properties:{
          characterName:{type:'string'},text:{type:'string'},start_ms:{type:'number',minimum:0},end_ms:{type:'number',minimum:0}},required:['text']}}]},
      platformCopy:PLATFORM_COPY_SCHEMA,
      topic:S.str('主题。'),cover:{type:'object',additionalProperties:false,properties:{title:S.str('依据本片内容编写的封面主标题；封面主标题不超过6个字（标点不计，如“今年能赚到钱的不到一成”写成“仅一成能赚钱”），完整意思放进封面副标题或平台文案；用户明确给定的原文照用。'),subtitle:S.str('封面副标题文字。'),frameSeconds:{type:'number',minimum:0,description:'明确选择的成片取帧秒数，不能凭空猜测。'}}},duration_seconds:{type:'integer',description:'正整数秒或 -1 自动；按实际模型范围核验。'},
      model:S.str('当前账户已配置的模型 ID。'),resolution:{type:'string'},ratio:{type:'string'},generate_audio:{type:'boolean'},
      output_format:{type:'string',enum:['mp4','mov']},task_type:{type:'string',enum:['auto','reference','edit','extend']},
      watermark:{type:'boolean'},return_last_frame:{type:'boolean'},
      presentation:{type:'object',additionalProperties:false,properties:{modelSubtitles:{type:'boolean'},titleCards:{type:'boolean'},localSubtitles:{type:'boolean'},localCover:{type:'boolean'}}},
      references:{type:'array',items:{type:'object',additionalProperties:false,properties:{sourceId:{type:'string'},kind:{type:'string',enum:['image','video','audio']},role:{type:'string',enum:['reference_image','reference_video','reference_audio','first_frame','last_frame']}},required:['sourceId','kind']}},
      mode:{type:'string',enum:['generate','quote','status','postprocess']},jobPath:S.str('只取回原任务。'),
      jobId:S.str('postprocess：原生成回执的 jobId；省略时为本会话最近一次字幕封面失败的生成。',{pattern:'^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'}),
      expectedAttempt:{type:'integer',minimum:1,description:'postprocess：task_status 返回的 postprocess.attempt，原样传回。'}
    }},
  },
  publish: {
    description: '发布一个作品到用户说过的平台（Host 逐平台续接：已提交只读核验、原页续接不重传、结果不明只读不重点）。续接须原样传回原结果 publishBinding.revision 为 expectedPublishBinding，并带原 manifestPath；绑定不是授权。首次发布返回待确认摘要（NEEDS_CONFIRMATION），用户在对话中确认后沿原任务继续；已记住授权由 Host 核验，取消或撤销立即停止；需要登录时返回 NEEDS_LOGIN，用户登录后再调用。manifestPath 省略时用本任务最新版本；version 指定版本。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      expectedPublishBinding: PUBLISH_BINDING_SCHEMA,
      platforms: S.platforms,
      publicationModes: CHOICE_SCHEMA,
      manifestPath: S.str('发布清单路径（省略=本任务最新版本）。'),
      version: { type: 'integer', description: '要发布的版本号。' },
      confirmationId: S.str('Host 返回且当前对话已确认的摘要 card_id；不得自行确认或伪造，没有就不要填。', { pattern: '^[0-9a-f]{32}$' }),
      planApproval: { type: 'boolean', description: '仅在刚创建发布计划时按卡片流程使用。' },
      reupload: { type:'boolean',const:true,description:'用户要求同一成片重新上传时使用；必须给出其已清理旧草稿的原话来源，原发布器核验原页确已不存在且未提交后才出新确认卡。确认该卡时保留本标记，不再次收口。' },
      intentResolution: {type:'object',additionalProperties:false,required:['cleanupFacts','repostDeletedPlatforms'],properties:{
        cleanupFacts:{type:'array',minItems:1,maxItems:3,items:{type:'object',additionalProperties:false,required:['platform','kind'],properties:{
          platform:{type:'string',enum:PLATFORMS},kind:{const:'DRAFT_ABSENT'},source:{oneOf:[
            {type:'object',additionalProperties:false,required:['humanMessageId'],properties:{humanMessageId:{type:'string',minLength:1}}},
            {type:'object',additionalProperties:false,required:['callId','questionId'],properties:{callId:{type:'string',minLength:1},questionId:{type:'string',minLength:1}}}
          ]}}}},repostDeletedPlatforms:{type:'array',maxItems:0}}},
    } },
  },
  task_status: {
    description: '只读：当前任务的进度与各平台/生成状态（来自 Host 记录）；refresh=true 时须传原 manifestPath 与原 publishBinding.revision 作为 expectedPublishBinding，只读核验原平台管理页。从不上传、提交或付费。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      jobId: S.str('原回执的 jobId 或本会话 localJobId；完整 pipeline 编号只按本会话记录核对，未有持久编号时只返回原流程失败。不得删除前缀、猜编号或据失败查询推断无费用。不能同时传发布参数。', {pattern:'^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$'}),
      expectedPublishBinding: PUBLISH_BINDING_SCHEMA,
      refresh: { type: 'boolean', description: '只读核验平台状态。' },
      manifestPath: S.str('核验这个作品（可选）。'),
      platforms: S.platforms,
    } },
  },
};
TOOL_DEFS.produce_video.parameters.properties.selectionPlan.properties.platformCopy=PLATFORM_COPY_SCHEMA;
export const PIPELINE_TOOLS = Object.keys(TOOL_DEFS);

/** Read the existing journal only. Selection is not dispatch authority. */
export function selectOriginalRun(rec, {header, human, ownerKey, sessionHandle}) {
  const reject=()=>{throw Object.assign(new Error('ORIGINAL_RUN_BINDING_INVALID'),{code:'ORIGINAL_RUN_BINDING_INVALID'});};
  if(rec?.schema!=='huizuo-task-record.v1'||rec.session!==sessionHandle||header?.id!==human?.sessionId
    ||settingsHash(header.accountOwner)!==ownerKey||header.origin!==undefined||header.parentSession!==undefined
    ||header.delegationDepth!==undefined&&header.delegationDepth!==0)reject();
  // Reuse the journal's validator, including legacy/null report semantics.
  taskRunReport(rec,{ownerKey,target:null});
  let runs=Object.values(rec.taskRuns??{}).filter(r=>r.time?.finishedAt==null&&!r.result?.stop);
  if(!runs.length)return null;
  // Earlier failed requests retain UNKNOWN. They cannot authorize this turn,
  // but must not make its exact human-message binding ambiguous either.
  if(runs.length>1)runs=runs.filter(r=>r.sentence.humanMessageId===human.humanMessageId
    &&r.sentence.contentSha256===human.contentSha256&&r.sentence.text===human.rawText);
  if(runs.length!==1)reject();
  const run=runs[0];
  if(run.ownerKey!==ownerKey||run.sessionId!==header.id||run.sessionHandle!==sessionHandle
    ||run.sentence.humanMessageId!==human.humanMessageId||run.sentence.contentSha256!==human.contentSha256
    ||run.sentence.text!==human.rawText||run.sentence.capturedAt!==human.capturedAt)reject();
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
  const execution=taskExecutionFor(snapshot,{expectedSha256:row.settingsSha256,ownerKey});
  if(execution?.key!==run.id||snapshot.task.sessionId!==header.id||snapshot.task.sessionHandle!==sessionHandle
    ||snapshot.task.pipelineId!==p.id||snapshot.task.taskId!=null&&snapshot.task.taskId!==binding.taskId
    ||p.data.task?.sessionId!==undefined&&p.data.task.sessionId!==header.id
    ||(p.data.task?.taskId??p.data.taskId??null)!==(binding.taskId??null)
    ||snapshot.execution.humanSource.humanMessageId!==human.humanMessageId
    ||snapshot.execution.humanSource.contentSha256!==human.contentSha256
    ||p.data.humanSource!==fullDigest([human.sessionId,human.humanMessageId,human.contentSha256,human.planContext??null]))reject();
  for(const {p:child,binding:b} of members)if(b.parentPipelineId){
    if(b.parentPipelineId!==p.id||child.kind!=='publish'||!child.data?.dependsOn?.includes(p.id)
      ||child.data.manifestPath!==b.manifestPath||child.data.manifestBinding?.manifests?.[b.manifestPath]!==b.manifestSha256)reject();
  }
  return {runId:run.id,pipelineId:p.id,name:p.kind==='produce'?'produce_video':'seedance_generate',args:structuredClone(args),
    sessionId:header.id,sessionHandle,ownerKey,snapshotSha256:row.settingsSha256,
    human:structuredClone(run.sentence),pipelineIds:members.map(m=>m.p.id),
    bindingSha256:settingsHash({sentence:run.sentence,plan:run.plan,bindings:run.bindings,args,snapshot})};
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
  const save = (sid, rec) => {
    const original=originalCalls.get(sid);original?.check(rec);
    if (records.save(sid, rec) === false) throw Object.assign(new Error('任务记录未能保存，未继续执行。'), { code: 'TASK_RECORD_UNAVAILABLE' });
    original?.saved(rec);
  };
  const wsPath = p => (isAbsolute(String(p)) ? String(p) : join(config.workspace ?? '', String(p)));
  const readText = config.readFile ?? (p => readFileSync(wsPath(p), 'utf8'));
  const clock = typeof config.clock === 'function' ? config.clock : () => Date.now();
  // C11-2: the task settings snapshot each Host step runs under. Not a Cordis service (C12-1): this plugin runs inside the
  // employee preset, which may not publish root services. Stages read the process-wide accessor (task-settings.mjs).
  const settingsScope = createTaskSettingsScope({ records });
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
    return p.kind==='seedance'&&p.data.postprocess?.state==='WAITING_SELECTION'&&p.data.postprocess.humanReference
      ?p.data.postprocess.humanSource:p.data.humanSource;
  };
  ctx.tools.guard?.(exec => {
    if(exec.name!=='ask_user_question'||exec.parent!==undefined)return;
    const rec=records.get(sidOf(exec)),source=clarificationSource(exec);
    const failed=Object.values(records.get(sidOf(exec)).pipelines??{}).filter(p=>p.status==='NEEDS_ATTENTION'&&p.data?.lastError?.retryable===false);
    const rejected=failed.filter(p=>p.kind==='seedance'&&p.data.lastError.code==='CREATE_REJECTED');
    const processingFailed=failed.filter(p=>p.kind==='produce'&&LOCAL_PROCESSING_FAILURES.has(p.data.lastError.code));
    const commitUnknown=failed.filter(p=>p.kind==='produce'&&['RENDER_COMMIT_UNKNOWN','OUTCOME_UNKNOWN'].includes(p.data.lastError.code));
    if(!rejected.length&&!processingFailed.length&&!commitUnknown.length)return;
    if(commitUnknown.some(p=>p.data.humanSource===source))return 'LOCAL_COMMIT_REQUIRES_TECHNICAL_RECOVERY: 原剪辑的正式作品提交结果尚未确认。保留原素材、产物和任务记录，只读核对原操作并交技术处理；不要让用户确认同参数重试，也不能断言不会重复执行或付费。';
    if(processingFailed.some(p=>p.data.humanSource===source))return 'LOCAL_PROCESSING_REQUIRES_TECHNICAL_RECOVERY: 原剪辑本地处理失败，具体子步骤和原因需核对原任务已有记录。保留原素材、人设、选段及字幕要求并交技术处理；不要让用户猜测缩短素材、放弃选段、关闭字幕或盲重试。';
    if(rejected.some(p=>p.data.humanSource===source))return 'GENERATION_REJECTION_REQUIRES_TECHNICAL_RECOVERY: 原生成请求已被供应商拒绝。保留原角色、时长、创意及失败记录，如实报告已知错误和未知原因；不要让用户猜测改稿、降规格、另付费提交或改做另一任务。当前只支持核对原请求的已有证据。';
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
    captureWork(bound){
      const task=bound?.task,version=bound?.reservation?.version;
      const session=ctx.sessions?.get(task?.sessionId),header=session?.header;
      // The preset root stores Host data; the live session and private work bind the media workspace.
      if(!header||header.id!==task.sessionId||typeof header.cwd!=='string'||!header.cwd||bound.cwd!==header.cwd)return null;
      const handle=sidOf({session}),rec=records.get(handle);
      const matches=()=>Object.values(rec.pipelines??{}).filter(p=>p.data?.workId===bound.reservation.workId
        &&taskReportVersion(p.data.version)===version&&(p.data.task?.taskId??p.data.taskId)===task.taskId);
      const candidates=matches();if(!candidates.length)return null;
      const reject=()=>{throw Object.assign(new Error('TASK_EXECUTION_UNTRUSTED'),{code:'TASK_EXECUTION_UNTRUSTED'});};
      if(candidates.length!==1)reject();
      const p=candidates[0],ref=p.data.settingsSnapshot,owner=currentOwner();
      owner?.assertCurrent();
      if(!owner||!ref||typeof ref!=='object'||ref.pruned||typeof ref.sha256!=='string')reject();
      const ownerKey=settingsHash(owner.accountOwner),snapshot=settingsScope.get({sessionId:handle,pipelineId:p.id});
      const expected=ref.sha256,adopted=p.data.adoptedOutput,receipt=bound.receipt;
      if(!snapshot||snapshot.ownerKey!==ownerKey||snapshot.task.sessionId!==task.sessionId||snapshot.task.taskId!==task.taskId
        ||snapshot.task.pipelineId!==p.id||snapshot.task.sessionHandle!==handle||settingsHash(header.accountOwner)!==ownerKey
        ||header.origin!==undefined||header.parentSession!==undefined||header.delegationDepth!==undefined&&header.delegationDepth!==0
        ||!receipt||!adopted||adopted.workId!==bound.reservation.workId||adopted.version!==version
        ||adopted.task?.sessionId!==task.sessionId||adopted.task?.taskId!==task.taskId
        ||adopted.operationId!==receipt.operation_id||bound.reservation.operationId!==receipt.operation_id
        ||adopted.requestSha256!==receipt.request_sha256
        ||adopted.manifestSha256!==receipt.manifest_sha256||!/^[a-f0-9]{64}$/.test(receipt.request_sha256??'')
        ||settingsHash(bound.snapshot)!==bound.requestDigest)reject();
      const execution=taskExecutionFor(snapshot,{expectedSha256:expected,ownerKey});
      const bindings=ctx.get('videoSettingsBindings'),capture=bindings?.captureGenerationOwner;
      const key=Symbol.for('huizuo.task-settings.scope.v1'),global=globalThis[key];
      const bindingPin=fullDigest(bound),pipelinePin=fullDigest(p),headerPin=fullDigest(header);
      const check=()=>{
        owner.assertCurrent();
        if(ctx.get('videoSettingsBindings')!==bindings||bindings.captureGenerationOwner!==capture
          ||globalThis[key]!==global||ctx.sessions.get(task.sessionId)!==session||session.header!==header
          ||fullDigest(header)!==headerPin||records.get(handle)!==rec||rec.pipelines[p.id]!==p
          ||fullDigest(p)!==pipelinePin||fullDigest(bound)!==bindingPin||matches().length!==1
          ||p.data.settingsSnapshot!==ref||ref.sha256!==expected
          ||settingsScope.get({sessionId:handle,pipelineId:p.id})!==snapshot)reject();
        taskExecutionFor(snapshot,{expectedSha256:expected,ownerKey});
        if(p.data.stop||execution&&Object.values(rec.pipelines??{}).some(other=>other.data?.stop?.requestedAt
          &&rec.settingsSnapshots?.[other.id]?.execution?.key===execution.key))reject();
      };
      check();
      return Object.freeze({snapshot,check,run:(fn,assertCurrent)=>{check();return settingsScope.run(snapshot,fn,{check,assertCurrent});},
        assertSettings:()=>{check();assertTaskExecutionCurrent(snapshot,{expectedSha256:expected,ownerKey});check();}});
    },
    diagnoseAdmission(agent,name){return {liveSession:ctx.sessions.get(agent?.session?.header?.id)===agent?.session,toolVisible:!!ctx.tools.get(name,agent),toolMatches:ctx.tools.get(name,agent)===definitions.get(name),configuredRootMatches:agent?.session?.header?.cwd===config.workspace};},
    accepts(agent,name){
      const session=agent?.session;
      // The preset's configured root stores execution data; members can work in
      // other registered folders. Bind the actual live session and scoped tool.
      return !!session&&definitions.has(name)&&ctx.sessions.get(session.header?.id)===session&&ctx.tools.get(name,agent)===definitions.get(name);
    },
    async resume(selected,{agent,signal,assertCurrent,readRecord}){
      const reject=()=>{throw Object.assign(new Error('ORIGINAL_RUN_CHANGED'),{code:'ORIGINAL_RUN_CHANGED'});};
      assertCurrent();signal.throwIfAborted();
      if(!this.accepts(agent,selected.name)||agent.session.header.id!==selected.sessionId)reject();
      const sid=sidOf({agent}),rec=records.get(sid);
      if(sid!==selected.sessionHandle||active.has(sid)||originalCalls.has(sid))reject();
      const owner=currentOwner();owner?.assertCurrent();
      const source=()=>({header:agent.session.header,human:readArkTaskSource({agent},createArkSessionAuthority(ctx,config.workspace)),
        ownerKey:settingsHash(owner.accountOwner),sessionHandle:sid});
      if(!isDeepStrictEqual(selectOriginalRun(rec,source()),selected)||fullDigest(readRecord())!==fullDigest(rec))reject();
      const callId='original-run-'+randomUUID(),run=rec.taskRuns[selected.runId];
      const pinned=selected.pipelineIds.map(id=>{
        const p=rec.pipelines[id];return {id,kind:p.kind,fields:Object.fromEntries(['task','taskId','workId','version','jobPath','approvalPath','durableJobId','manifestPath','manifestBinding','publishBinding','prepareCallId']
          .filter(k=>p.data[k]!==undefined).map(k=>[k,structuredClone(p.data[k])]))};
      });
      let journal=fullDigest(rec);
      const original={selected,callId,
        check(record,p){
          assertCurrent();signal.throwIfAborted();owner.assertCurrent();
          if(!taskControl.accepts(agent,selected.name)||record!==records.get(sid)||record.taskRuns?.[selected.runId]!==run)reject();
          const human=source().human;
          if(human.humanMessageId!==selected.human.humanMessageId||human.contentSha256!==selected.human.contentSha256
            ||human.rawText!==selected.human.text||run.result.stop||run.bindings.some(b=>b.released))reject();
          const root=record.pipelines[selected.pipelineId],snapshot=snapshotOf(record,root);
          if(human.capturedAt!==selected.human.capturedAt||root.data.humanSource!==fullDigest([human.sessionId,human.humanMessageId,human.contentSha256,human.planContext??null]))reject();
          if(settingsHash({sentence:run.sentence,plan:run.plan,bindings:run.bindings,args:root.data.args,snapshot})!==selected.bindingSha256)reject();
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
      try{return await ctx.tools.execute({name:selected.name,arguments:structuredClone(selected.args),agent,signal,callId});}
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
      const jobs=pipelines.filter(p=>p.kind==='seedance'&&p.data.durableJobId).map(p=>({
        workId:p.data.sourceOutput?.workId??p.data.workId,version:taskReportVersion(p.data.sourceOutput?.version??p.data.version),
        durableJobId:p.data.durableJobId}));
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
          return await withRunReportRegeneration({agent,human,action,check},()=>ctx.tools.execute({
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
      if (!header || header.id !== target.sessionId || header.cwd !== config.workspace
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
        if(records.save(sid,rec)===false)throw Object.assign(new Error('任务记录未能保存，未继续执行。'),{code:'TASK_RECORD_UNAVAILABLE'});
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
    let snapshot;
    try {
      const ownerKey=owner?.accountOwner?settingsHash(owner.accountOwner):null;
      const execution=captureTaskExecution(exec,{sessionAuthority:createArkSessionAuthority(ctx,config.workspace),ownerKey});
      if(execution){
        const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
        const instruction=human.rawText.replace(/`{3}[\s\S]*?`{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*|“[^”]*”|《[^》]*》|"[^"\n]*"/gmu,' ');
        const publication=resolveTaskPublication(execution,{requestedPlatforms:p.data.args?.platforms,
          explicitNoPublish:/(?:不(?:要|用|必|需(?:要)?)?|别|勿|停止|取消)\s*(?:再|继续)?\s*发布|(?:只|仅)\s*剪辑/u.test(instruction)});
        p.data.publicationPlan=publication;
        p.data.publicationUnavailable=publication.unsupported.map(platform=>({platform,code:'PLATFORM_UNAVAILABLE'}));
        // Existing publishing validates explicit modes; retired settings supply no defaults or gates.
        if(p.data.args?.platforms){
          p.data.args.platforms=publication.platforms;
          if(p.data.args.publicationModes)p.data.args.publicationModes=Object.fromEntries(publication.platforms
            .filter(platform=>Object.hasOwn(p.data.args.publicationModes,platform)).map(platform=>[platform,p.data.args.publicationModes[platform]]));
        }
      }
      snapshot = buildTaskSettingsSnapshot({ task: { sessionId: exec.agent?.session?.id ?? null, sessionHandle: sid, pipelineId: p.id, taskId: read.value?.currentTask?.taskId ?? null },
        capturedBy, ownerKey, read: read.value, roles, unmatchedRoles: unmatched, catalogRevision,
        materialsRoot, preset, unavailable, planSource,execution });
    } catch (error) { return { ok: false, code: error.code ?? 'TASK_SETTINGS_UNAVAILABLE', message: error.message }; }
    (rec.settingsSnapshots ??= {})[p.id] = snapshot;
    for (const fit of taskSettingsAdaptations(snapshot)) notePlanAdaptation(p, fit);
    p.data.settingsSnapshot = { sha256: snapshot.sha256, capturedAt: snapshot.capturedAt };
    // C14-3: whether this engine offers per-source selection (chat E's half); read once, with the snapshot.
    if (p.kind === 'produce') p.data.perSourceSelection = perSourceSupported(read.value);
    if(snapshot.execution){
      owner.assertCurrent();
      const human = readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      captureTaskRun(rec,{snapshot,execution:taskExecutionFor(snapshot,{expectedSha256:snapshot.sha256,ownerKey:snapshot.ownerKey}),
        expectedSha256:snapshot.sha256,ownerKey:snapshot.ownerKey,human,origin:taskRunOrigin(exec,human)});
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
    // C14-2: for a 视频卡片 plan both stay checked: the 视频剪辑 defaults prepare still reads (provider, fallbacks) against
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
      let timer;
      try {
        // Bounded: a hung check must not hold the session's pipeline lock (it then counts as unavailable).
        // R69 / UR-10 (C §3.4): more than 8 roles are checked in batches of <= 8 (none dropped; chat B's request still
        // carries at most 8) and the items are merged.
        const batches = roles.length ? batchReadinessRoles(roles, 8) : [[]], states = [], seenItems = new Set();
        for (const batch of batches) {
        const signal = exec.signal ? AbortSignal.any([exec.signal, AbortSignal.timeout(READINESS_TIMEOUT_MS)]) : AbortSignal.timeout(READINESS_TIMEOUT_MS);
        check();
        const result = await Promise.race([service.check({ pipeline, ...(batch.length ? { roles: batch } : {}), ...(materials === 'file' ? { materials } : {}) }, { signal, sessionId:session?.header?.id, assertCurrent:check, materialsDirectory, outputDirectory, ...(requirements?{requirements}:{}) }),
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
        status = 'UNAVAILABLE:' + (/^[A-Z][A-Z0-9_]{2,63}$/.test(error?.code ?? '') ? error.code : 'READINESS_UNAVAILABLE');
        if(snapshot&&requirements&&service.requirementsVersion===1)blocked.push({id:'task_capabilities',code:'TASK_READINESS_UNVERIFIED',page:'video-settings'}); }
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
    if (!p) return { status: 'NEEDS_ATTENTION', error: { code: first.code, message: first.detail || '就绪检查未通过，未开始执行。', page: first.page, pageName, retryable: true }, note, readiness };
    releaseSnapshot(sid, rec, p);
    const result = attention(sid, rec, p, { code: first.code, message: first.detail || '就绪检查未通过，未开始执行。' },
      { retryable: true, note });
    Object.assign(result.error, { page: first.page, pageName }); Object.assign(p.data.lastError, { page: first.page, pageName });
    result.readiness = { status, source, blocked }; save(sid, rec);
    return result;
  }

  // ------------------------------------------------------------------ C11-4: the 新剪辑 folder lookup, now Host logic
  const MEDIA = /\.(mp4|mov|m4v|mkv|avi|mts|m2ts|lrf)$/i;
  // Scope is bound to the current trusted human, not inferred from the model's source.
  // This only disambiguates file/folder admission; the existing resolver and render
  // bindings still own enumeration, content-read authority and immutable source bytes.
  function editSourceScope(args, human, exec) {
    const text = human.rawText.replace(/[\u0001\u0002]/gu,' ').replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu, ' ');
    const folderWord = /文件夹|目录|\bfolders?\b|\bdirector(?:y|ies)\b/iu;
    // Mask literals before looking for scope/negation, including quoted spaces and
    // punctuation. A directory or filename is data even when it contains these words.
    const tokens=[];
    const token=value=>{tokens.push(value);return `\u0001${tokens.length-1}\u0002`;};
    let masked=text.replace(/"([^"\n]+)"|“([^”\n]+)”|「([^」\n]+)」|'([^'\n]+)'|\x60([^\x60\n]+)\x60/gu,
      (all,...parts)=>{const value=parts.slice(0,5).find(v=>v!==undefined);return isAbsolute(value)||MEDIA.test(value)?token(value):all;});
    masked=masked.replace(/(?:\/[\w\p{L}\p{N}./~%+@=()\[\]-]+|(?:\.\/|[\w\p{L}\p{N}.-]+\/)[\w\p{L}\p{N}./~%+@=()\[\]-]+\.(?:mp4|mov|m4v|mkv|avi|mts|m2ts|lrf))/giu,token);
    masked=masked.replace(/[^\s/\\"'“”「」\x60\u0001\u0002，。；;：:、!?()]+\.(?:mp4|mov|m4v|mkv|avi|mts|m2ts|lrf)(?=$|[\s"'“”「」\x60，。；;：:、!?()])/giu,token);
    // A destination relation removes only its own path, never a preceding input.
    // Require an output relation: "edit the output folder" is still an input.
    masked=masked.replace(/(?:(?:输出|导出)(?:目录|文件夹|路径|位置|文件)?\s*(?:设为|设置为|为|是|到|至|[:：=])|(?:把|将)?(?:成片|结果)\s*(?:放到|存到|保存到|保存至)\s*(?:输出)?(?:目录|文件夹)?|\b(?:output|export|save)(?:\s+(?:directory|folder|path|file))?\s+(?:to|in|at|as|is|=|:))\s*\u0001\d+\u0002/giu,' ');
    const hadFolder=folderWord.test(masked);
    // Contrast starts a new assertion. Negation applies to its object, not to the
    // following "but / 而要" positive choice (which may require the whole folder).
    const negativeClauses=[];
    const clauses = masked.split(/[,，。；;\n!?！？]|但是|然而|但|而(?=是|要|只|应|处理|剪辑)|改为|改成|\bbut\b|\binstead(?!\s+of\b)\b/iu).map(clause => {
      const negative = clause.search(/不要|无需|不必|不需要|不用|不是|并非|不(?:处理|剪辑|使用|包含|包括)|别|勿|\b(?:do\s+not|don't|not)\s+(?:(?:just|only)\s+)?(?:process|edit|include|use)\b|\bnot\s+(?:just|only)\b/iu);
      if(negative>=0)negativeClauses.push(clause.slice(negative).trim());
      return negative < 0 ? clause : clause.slice(0, negative);
    }).filter(clause => clause.trim());
    const files = new Set(), directoryPaths=new Set(); let directory = false, unresolved = false;
    for (const clause of clauses) {
      const paths = [], names = [];
      const words=clause.replace(/\u0001(\d+)\u0002/gu,(_all,index)=>{const value=tokens[Number(index)];(isAbsolute(value)?paths:names).push(value);return MEDIA.test(value)?' §FILE ':' §PATH ';});
      const dirs = paths.filter(p=>!MEDIA.test(p));
      const mentioned = paths.filter(p=>MEDIA.test(p));
      const inDirectory = /§PATH\s*(?:里|内|中|下)(?:面|边)?(?:的)?\s*[“"「']?\s*§FILE/u.test(words)
        || /§FILE[\s\S]*?\b(?:in|from|under)\s+(?:the\s+)?(?:(?:folder|directory)\s+)?§PATH/iu.test(words);
      for (const name of names.filter(p=>MEDIA.test(p))) {
        if (dirs.length===1 && inDirectory) mentioned.push(join(dirs[0],name));
        else if (name.includes('/')) mentioned.push(wsPath(name));
        else unresolved = true;
      }
      for (const file of mentioned) files.add(file);
      if (folderWord.test(words) || dirs.length>0 && !mentioned.length && /剪辑|处理|\b(?:edit|process)\b/iu.test(words)) {
        const whole = /(?:整(?:个)?|全部|所有|每个)\s*(?:文件夹|目录|视频|素材|文件)|\b(?:all|every|entire|whole)\s+(?:the\s+)?(?:videos?|clips?|files?|folders?|directory)\b/iu.test(words);
        const modifier = mentioned.length>0 && (/(?:文件夹|目录)[\s\S]*?(?:里|内|中|下)(?:面|边)?(?:的)?\s*[“"「']?\s*§FILE/u.test(words)
          || /§FILE[\s\S]*?\b(?:in|from|under)\s+(?:the\s+)?(?:folder|directory)\b/iu.test(words));
        if (whole || !modifier) { directory = true;for(const dir of dirs)directoryPaths.add(dir); }
      }
    }
    // File blocks are taken only from the exact human event already authenticated
    // by readArkTaskSource. Never accept model/tool events or a guessed upload path.
    const session=exec.agent?.session, events=session?.snapshotEvents?.()??session?.events??[];
    const message=events.find(e=>e.type==='user/message'&&e.data?.id===human.humanMessageId)?.data;
    const attachments=[];
    for (const part of message?.content??[]) if (part?.type==='file'&&MEDIA.test(part.attachment?.name??'')) {
      let path;try { path=ctx.get?.('attachments')?.fileHostPath(part.attachment); } catch { /* selected unresolved identities are refused below */ }
      attachments.push({name:part.attachment.name,path:typeof path==='string'&&isAbsolute(path)?path:null});
    }
    const attachmentWord=/附件|\battachments?\b/iu;
    const excludedAttachments=new Set(),excludedPaths=new Set();let exclusionUnresolved=false;
    const matchesReference=(value,item)=>isAbsolute(value)?item.path===value:value.includes('/')?item.path===wsPath(value):item.name===value;
    for(const clause of negativeClauses){
      // "Do not ONLY use B, but use the whole folder" does not exclude B itself.
      if(/(?:不要|别|不(?:是)?|并非)\s*(?:只|仅)|\b(?:not|don't)\s+(?:(?:process|edit|include|use)\s+)?(?:just|only)\b/iu.test(clause))continue;
      const refs=[...clause.matchAll(/\u0001(\d+)\u0002/gu)].map(m=>tokens[Number(m[1])]).filter(value=>MEDIA.test(value));
      if(!refs.length){
        if(attachmentWord.test(clause)){
          const all=/^(?:不要|无需|不用|不使用|不包含|不包括|别|勿)\s*(?:使用|用|包含|包括|添加|剪辑)?\s*(?:(?:所有|全部|任何|视频)\s*)*附件\s*$|^(?:do\s+not|don't|not)\s+(?:process|edit|include|use)\s+(?:(?:any|all|video)\s+)*attachments?\s*$/iu.test(clause);
          if(all)attachments.forEach(item=>excludedAttachments.add(item));else exclusionUnresolved=true;
        }
        continue;
      }
      for(const value of refs){
        const found=attachments.filter(item=>matchesReference(value,item));
        if(attachmentWord.test(clause)){
          if(found.length===1)excludedAttachments.add(found[0]);else exclusionUnresolved=true;
        }else{
          const paths=new Set([...files].filter(path=>matchesReference(value,{path,name:basename(path)})));
          found.forEach(item=>{if(item.path)paths.add(item.path);});
          if(paths.size>1||found.length>1)exclusionUnresolved=true;
          else if(paths.size||found.length){paths.forEach(path=>excludedPaths.add(path));found.forEach(item=>excludedAttachments.add(item));}
          else if(isAbsolute(value))excludedPaths.add(value);else exclusionUnresolved=true;
        }
      }
    }
    for(const item of excludedAttachments)if(item.path)excludedPaths.add(item.path);
    const selectedAttachments=attachments.filter(item=>!excludedAttachments.has(item));
    const attached=selectedAttachments.filter(item=>item.path).map(item=>item.path);
    const unresolvedAttachment=selectedAttachments.some(item=>!item.path);
    const attachmentRequested=attachmentWord.test(clauses.join(' '));
    const explicitFileSelection=files.size>0||attachmentRequested||excludedAttachments.size>0||excludedPaths.size>0;
    if (attachmentRequested) {
      for(const path of attached)files.add(path);
      if(!attachments.length||unresolvedAttachment)unresolved=true;
    }
    for(const path of excludedPaths)files.delete(path);
    if(exclusionUnresolved)unresolved=true;
    const selected = args.sourcePlan?.clips?.map(c=>c.path) ?? (args.source!==undefined?[args.source]:[]);
    const paths = selected.map(p=>isAbsolute(p)?p:wsPath(p));
    const bound = files.size>0 && !unresolved && files.size===new Set(paths).size
      && paths.every(p=>files.has(p)) && (args.source===undefined||files.has(isAbsolute(args.source)?args.source:wsPath(args.source)));
    if (directory) {
      if (unresolved) return {kind:'conflict'};
      if(args.sourceFolder!==undefined) {
        const root=ctx.get?.('baishangLocalMaterials')?.get?.(LOCAL_MATERIALS_NAMESPACE)?.root;
        const selected=isAbsolute(args.sourceFolder)?resolve(args.sourceFolder):root?resolve(root,args.sourceFolder):null;
        if(directoryPaths.size && selected && (directoryPaths.size!==1 || !directoryPaths.has(selected)))return {kind:'conflict'};
        // The existing resolver enumerates only this directory. It cannot also
        // consume an unresolved attachment or an explicitly requested outside file.
        if(exclusionUnresolved || [...excludedAttachments].some(item=>!item.path)
          || attachmentRequested && (!attachments.length||unresolvedAttachment)
          || files.size && (!selected || [...files].some(file=>dirname(file)!==selected)))return {kind:'conflict'};
      }
      return {kind:'folder',requiredPaths:[...files],excludedPaths:[...excludedPaths]};
    }
    if (explicitFileSelection || unresolved) return bound && args.sourceFolder===undefined ? {kind:'file',paths:[...files],excludedPaths:[...excludedPaths]} : {kind:'conflict'};
    // No explicit file/folder narrowing: retain the ordinary existing admission.
    return {kind:hadFolder?'conflict':args.sourceFolder!==undefined?'folder':'unspecified'};
  }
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
    if(isAbsolute(folder))return resolve(folder);
    const root = snapshot ? snapshot.materials.root : ctx.get?.('baishangLocalMaterials')?.get?.(LOCAL_MATERIALS_NAMESPACE)?.root ?? null;
    const base = root ?? exec.agent?.session?.header?.cwd;
    if(typeof base!=='string'||!isAbsolute(base))reject('TASK_WORKSPACE_UNAVAILABLE','无法核对会话目录，请提供明确的素材绝对路径。');
    return resolve(base,folder);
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
    // Directory relationship is only admission. Filtering/original preference
    // must still honor the immutable human-required and excluded input sets.
    const scope=p.data.sourceScope;
    if(scope?.requiredPaths?.some(path=>!chosen.includes(path))||scope?.excludedPaths?.some(path=>chosen.includes(path)))
      return {ok:false,result:fail('SOURCE_SCOPE_MISMATCH','目录解析后的素材与原请求明确要求或排除的输入不一致，未开始转写或渲染。','sourceFolder')};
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
  const bindingError = code => Object.assign(new Error(code.startsWith('SELECTION_FRAME_')
    ? '原选帧证据缺失、已冻结或与当前计划不一致，未继续渲染。保留原任务和已验证计划；不要改选段、对白或帧引用绕过校验，也不要重新抽帧或重复制作。'
    : '原发布关联缺失或已变化，未继续调用下层工具。请保留原结果；不要按同路径新清单重读、重传或重投。'), { code });
  function assertPublication(sid, p, expected) {
    const current = records.get(sid), stored = current.pipelines?.[p?.id];
    const binding = publicationBinding(sid,current,stored);
    if (!stored || binding.status !== 'VERIFIED') throw bindingError(binding.reason ?? 'PUBLISH_BINDING_MISSING');
    if (!/^[0-9a-f]{64}$/.test(expected ?? '')) throw bindingError('PUBLISH_BINDING_REQUIRED');
    if (binding.revision !== expected) throw bindingError('PUBLISH_BINDING_CHANGED');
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
      ||p.data.multiSource&&humanRequestSource(exec)===renderHumanSource
        &&multiContinuation(exec,rec,p,{operationId:args.request?.operationId});
    if(p.kind==='produce'&&stage==='render'){
      const root=rec.pipelines?.[p.data.recoveryRoot]??p,recovery=root.data.localRecovery;
      if(recovery?.stopped&&(execution||!openRecoveryRound(exec,root,recovery))){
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
    if (p.kind === 'seedance' && stage === 'prepare') callId = p.data.prepareCallId ??= callId;
    // C11-2: the stage runs under the task's snapshot. A stage that consumes settings stops here, before the call, on a
    // missing or changed snapshot; a collection or status read of work already sent is never blocked by it.
    let bound = null;
    try { bound = snapshotOf(rec, p); } catch (error) { if (SETTINGS_STAGES.has(stage)) throw error; }
    // `extra` is journaled with STARTED, before the call: a crash mid-call must already know what the call touches.
    const s = { stage, name, callId, operationId: args.request?.operationId, state: 'STARTED', at: now(), ...extra };
    if(localRender&&args.request?.action==='render')s.renderInput={request:structuredClone(args.request),requestSha256:fullDigest(args.request),
      argsSha256:renderArgs,humanSource:p.data.humanSource,ownerKey:fullDigest(renderOwner.accountOwner),settingsSha256:p.data.settingsSnapshot?.sha256??null};
    p.steps.push(s); while (p.steps.length > 80) { const index=p.steps.findIndex(item=>item.stage!=='selection-image'); if(index<0)break; p.data.stepsPruned=true; p.steps.splice(index,1); }
    p.stage = stage; p.updatedAt = now(); save(sid, rec);
    exec.signal?.throwIfAborted();
    if (original) assertPublication(sid,p,original.revision);
    originalRun?.check(rec,p);
    let r, toolOutcome, uncertain = false, dispatched = false;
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
      const dispatch = dispatchArgs => settingsScope.run(bound, async () => {
        exec.signal?.throwIfAborted();originalRun?.check(rec,p);
        if(original)assertPublication(sid,p,original.revision);
        dispatched = true;
        if(name==='platform_publish_reupload_binding_read'){
          if(typeof publisher?.readReuploadBinding!=='function')throw bindingError('REUPLOAD_BINDING_READER_UNAVAILABLE');
          const value=await publisher.readReuploadBinding(dispatchArgs,exec);
          return {value,content:[{type:'text',text:JSON.stringify(value)}]};
        }
        return ctx.tools.execute({ name, arguments: dispatchArgs, callId, rootCallId: exec.rootCallId ?? exec.callId, agent: exec.agent, signal: exec.signal, parent: exec.token });
      }, authority);
      // Keep the original absolute path in the task and byte binding; only the
      // tool input uses the publisher's relative-path contract, including reads.
      if (typeof args.manifestPath === 'string' && isAbsolute(args.manifestPath) && typeof publisher?.withManifestForHost === 'function') {
        const adopted = Object.values(rec.pipelines ?? {}).find(item => ['produce','seedance'].includes(item.kind)
          && item.data.manifestPath === p.data.manifestPath && item.data.adoptedOutput)?.data.adoptedOutput;
        const version = adopted ? {...adopted.task,workId:adopted.workId,version:adopted.version}
          : versions(rec).find(v => v.manifestPath === p.data.manifestPath);
        const binding = version && {sessionId:version.sessionId,taskId:version.taskId,workId:version.workId,version:version.version,
          sha256:p.data.manifestBinding?.manifests?.[args.manifestPath]};
        r = await publisher.withManifestForHost(args.manifestPath, exec, binding, path => dispatch({...args,manifestPath:path}));
      } else {
        const dispatchArgs = typeof args.manifestPath === 'string' && isAbsolute(args.manifestPath) && typeof publisher?.manifestPathForHost === 'function'
          ? {...args,manifestPath:publisher.manifestPathForHost(args.manifestPath)} : args;
        r = await dispatch(dispatchArgs);
      }
      toolOutcome = 'RETURNED';
    } catch (e) { toolOutcome = dispatched ? 'REJECTED' : 'NOT_DISPATCHED'; uncertain = dispatched; r = { isError: true, content: [{ type: 'text', text: `Error: ${e?.code ?? ''} ${e?.message ?? e}` }] }; }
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
    if (original && value) {
      if (value.manifest_sha256 && value.manifest_sha256 !== p.data.manifestBinding.manifests[args.manifestPath])
        throw bindingError('PUBLISH_RECEIPT_MANIFEST_MISMATCH');
      const roots = [value.publish_task?.task_id, value.task_intent_id, value.task_id].filter(x => x != null);
      if (roots.some(x => !/^[0-9a-f]{64}$/.test(x) || x !== roots[0]))
        throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
      const root = roots[0];
      if (/^[0-9a-f]{64}$/.test(root ?? '')) {
        if (p.data.taskIntentId && p.data.taskIntentId!==root) throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
      }
      const childUpdates = [];
      const requested=args.platforms ?? (args.platform ? [args.platform] : []);
      const receiptPlatforms=[...new Set([...requested,...Object.keys(value.publish_task?.platforms ?? {}),...Object.keys(value.child_intents ?? {})])];
      for (const pf of receiptPlatforms) {
        if (!PLATFORMS.includes(pf)) throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
        const row = value.publish_task?.platforms?.[pf] ?? value.platforms?.[pf] ?? value.results?.[pf];
        const children = [value.child_intents?.[pf]?.intent_id, row?.intent_id, row?.intentId,
          ...(args.platform === pf ? [value.intent_id, value.intentId] : [])].filter(x => x != null);
        if (children.some(x => !/^[0-9a-f]{64}$/.test(x) || x !== children[0]))
          throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
        const child = children[0];
        if (/^[0-9a-f]{64}$/.test(child ?? '')) {
          const prior=p.data.platforms[pf]?.intentId;
          if (prior && prior!==child && !(name==='platform_publish_direct' && requested.includes(pf))) throw bindingError('PUBLISH_RECEIPT_BINDING_MISMATCH');
          childUpdates.push([pf,child]);
        }
      }
      if (root) p.data.taskIntentId = root;
      for (const [pf,child] of childUpdates) (p.data.platforms[pf] ??= {state:null,failures:{}}).intentId = child;
    }
    const errVal = r?.isError ? parse(text.replace(/^Error:\s*/, '')) : undefined;
    const localFailure = localExecutionFailure(name, value);
    if (localFailure) uncertain = true;
    const code = (r?.isError ? (r?.error?.info?.code ?? errVal?.error?.code ?? text.match(/^Error:\s*([A-Z][A-Z0-9_]{3,})/)?.[1] ?? 'TOOL_ERROR') : (localFailure?.code ?? (value?.ok === false ? (value?.error?.code ?? 'TOOL_FAILED') : null)));
    const message = r?.isError ? (errVal?.error?.message ?? text.replace(/^Error:\s*/, '').slice(0, 200)) : (value?.ok === false ? (value?.error?.message ?? '') : undefined);
    if(!code&&['produce','seedance'].includes(p.kind)&&value?.action==='selectionPrepared'){
      p.data.selectionContext=value.selection;
    }
    // C11-4: transcript paging is tracked by the Host; a selectionPlan before the last page is refused below.
    // Pages count only in order from offset 0, per attempt and transcript: jumping to the last page does not complete it.
    if(!code&&['produce','seedance'].includes(p.kind)&&typeof value?.selection?.operationId==='string'&&value.selection.basis!=='VISUAL_FRAMES'){
      const sel=value.selection,offset=Number.isSafeInteger(args.request?.selectionOffset)?args.request.selectionOffset:0;
      const id=[sel.operationId,sel.attemptId??null,sel.transcriptSha256??null].join(':');
      const prev=p.data.selectionPaging?.id===id?p.data.selectionPaging:{id,operationId:sel.operationId,expected:0,complete:false,nextOffset:0};
      if(!prev.complete&&offset===prev.expected){prev.expected=sel.nextOffset??null;prev.complete=sel.nextOffset===null;}
      prev.nextOffset=prev.complete?null:prev.expected;
      p.data.selectionPaging=prev;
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
      &&s.renderInput&&!args.request.continuation&&!args.request.writerContinuation&&durable
      &&Object.keys(durable).sort().join(',')==='inputDigest,inputRevision,revision'&&durable.revision===2
      &&typeof durable.inputDigest==='string'&&/^[a-f0-9]{64}$/.test(durable.inputDigest)
      &&typeof durable.inputRevision==='string'&&/^[a-f0-9]{64}$/.test(durable.inputRevision)){
      const {ownerEpoch,continuation,...input}=args.request;
      if(durable.inputDigest===settingsHash(input))s.preMediaRejection={proof:structuredClone(durable),requestSha256:s.renderInput.requestSha256};
    }
    if(localRender&&p.data.preMediaRecovery&&toolOutcome==='RETURNED'&&!r?.isError&&r?.value===value&&!code
      &&value?.schema_version==='baishang-video-settings-render.v1')s.structuredReceipt=structuredClone(value);
    p.updatedAt = now(); save(sid, rec);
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
    const check=()=>{exec.signal?.throwIfAborted();owner?.assertCurrent();originalCalls.get(sid)?.check(rec,p);
      if(!owner||records.get(sid).pipelines?.[p.id]!==p||p.data.stop||p.status==='SUPERSEDED'
        ||p.steps.findLast(s=>s.stage==='render')!==attempt||fullDigest(attempt??null)!==attemptPin
        ||recovery.ownerKey!==fullDigest(owner.accountOwner)||recovery.humanSource!==humanRequestSource(exec)
        ||recovery.argsSha256!==fullDigest(p.data.args)||recovery.settingsSha256!==(p.data.settingsSnapshot?.sha256??null)
        ||pin!==fullDigest({args:p.data.args,task:p.data.task,snapshot:p.data.settingsSnapshot,recovery})
        ||identity(ctx.get?.('videoWorks'))!==implementation||implementation?.getBoundExecution!==method)
        throw bindingError('ORIGINAL_RUN_CHANGED');};
    let bound;
    try {
      check();
      if(!request||fullDigest(request)!==intent.requestSha256||!sameIdentity(request.task,p.data.task)
        ||attempt?.toolOutcome!=='RETURNED'||!attempt.end||attempt.state!=='DONE'
        ||attempt.renderInput?.requestSha256!==intent.requestSha256
        ||fullDigest(attempt.renderInput.request)!==intent.requestSha256
        ||receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.ok===false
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
      if(!settings.ok||!sameIdentity(settings.value?.currentTask,request.task)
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
    finish(sid,rec,p,result.overall==='DONE'?'DONE':'RUNNING');
    return {...result,produced:producedOf(p)};
  }

  async function recoverPreMedia(exec,sid,rec,p,nextArgs) {
    const attempt=p.steps.findLast(s=>s.stage==='render'),saved=attempt?.renderInput,proof=attempt?.preMediaRejection?.proof;
    if(!proof||!saved||p.data.preMediaRecovery||p.data.stepsPruned||p.data.stop||p.data.version||p.data.multiSource
      ||['STOPPED','SUPERSEDED','DONE'].includes(p.status)||attempt.toolOutcome!=='RETURNED'||!attempt.end
      ||attempt.preMediaRejection.requestSha256!==saved.requestSha256||fullDigest(saved.request)!==saved.requestSha256
      ||saved.request.continuation||saved.request.writerContinuation||saved.argsSha256!==fullDigest(p.data.args)
      ||saved.humanSource!==humanRequestSource(exec)||saved.settingsSha256!==(p.data.settingsSnapshot?.sha256??null)
      ||!sameIdentity(saved.request.task,p.data.task)||saved.request.operationId!==attempt.operationId
      ||p.steps.some(x=>x!==attempt&&['render','revise','trim','source-prepare','execute','publish','authorize'].includes(x.stage)))return null;
    const {ownerEpoch,continuation,...original}=saved.request;
    if(proof.revision!==2||proof.inputDigest!==settingsHash(original))return null;
    const owner=currentOwner(),service=ctx.tools.get?.('video_settings',exec.agent);
    const check=()=>{exec.signal?.throwIfAborted();owner?.assertCurrent();originalCalls.get(sid)?.check(rec,p);
      if(!owner||saved.ownerKey!==fullDigest(owner.accountOwner)||records.get(sid).pipelines?.[p.id]!==p
        ||p.data.stop||saved.humanSource!==humanRequestSource(exec)||ctx.tools.get?.('video_settings',exec.agent)!==service)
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
    if(!read.ok||!sameIdentity(settings.currentTask,p.data.task)||! /^[a-f0-9]{64}$/.test(settings.defaultsRevision??''))return null;
    if(settingsHash(successor)===proof.inputDigest&&settings.defaultsRevision===proof.inputRevision)return null;
    const request={...successor,ownerEpoch:settings.ownerEpoch,continuation:{expectedRevision:proof.revision,originalInputDigest:proof.inputDigest,
      inputRevision:settings.defaultsRevision,successorInputDigest:settingsHash(successor)}};
    const recovery={state:'REQUESTED',originalCallId:attempt.callId,requestSha256:fullDigest(request),request:structuredClone(request),
      ownerKey:saved.ownerKey,humanSource:saved.humanSource,argsSha256:saved.argsSha256,settingsSha256:saved.settingsSha256,at:now()};
    p.data.preMediaRecovery=recovery;save(sid,rec);check();
    const result=await step(exec,sid,rec,p,'render','video_settings_render',{request});check();
    if(result.ok&&result.value?.action==='selectionPrepared'){
      if(!sameIdentity(result.value.selection?.task,p.data.task)||result.value.selection.operationId!==attempt.operationId)
        throw bindingError('SELECTION_PREPARATION_CHANGED');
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
    if(key==='source'){
      const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      if(editSourceScope(args,human,exec).kind==='conflict')return false;
    }
    // Keep the same pipeline, task and operation ID. The original rejection and
    // arguments remain durable; a correction is saved before any subsequent step.
    (p.data.corrections??=[]).push({at:now(),operationId:attempt.operationId,callId:attempt.callId,field,
      originalArgs:structuredClone(p.data.args),originalError:structuredClone(p.data.lastError),
      correctedArgs:structuredClone(args),proof:structuredClone(proof)});
    p.data.args=structuredClone(args);
    if(['title','coverSubtitle','coverFrameSeconds','sourceTracks'].includes(key))delete p.data[key];
    finish(sid,rec,p,'RUNNING');return true;
  }
  /** Steps of `stage` that started but never finished: a crash or restart while that write may have happened. */
  const unfinished = (p, stage) => p.steps.filter(s => s.stage === stage && s.state === 'STARTED');
  const done = (p, stage) => p.steps.some(s => s.stage === stage && s.state === 'DONE');
  const finish = (sid, rec, p, status, extra = {}) => { p.status = status; Object.assign(p.data, extra); p.updatedAt = now(); save(sid, rec); };

  function selectionReply(p,context) {
    const {request,...selection}=context;
    if(p.data.args?.platforms?.length)selection.platformCopy={requiredPlatforms:p.data.args.platforms,providedPlatforms:Object.keys(request?.content?.platformCopy??{}),instruction:PLATFORM_COPY_SCHEMA.description};
    // R69 / UR-10: the persona context and the remaining goal parts kept out of the engine's 4,096-character field.
    if(p.data.personaSelection?.personaContext!==undefined)selection.goalContext={personaContext:p.data.personaSelection.personaContext,
      ...(p.data.personaSelection.goalParts?{selectionGoalParts:[...p.data.personaSelection.goalParts]}:{})};
    else if(p.data.goalFit)selection.goalContext={selectionGoalParts:[...p.data.goalFit.goalParts]};
    if(context.basis==='VISUAL_FRAMES'){
      delete p.data.selectionPaging;
      return reply(p,'原素材画面准备已核对；先用 selectionFrames 读取当前 operationId/attemptId 的真实画面，再按这些画面选择保留区间和封面。语音状态仍为 '+context.speechEvidence+'；没有转写分页，不补造字幕、对白或标题。尚未渲染。',
        {action:'selectionPrepared',selection,nextAction:'inspect_frames'});
    }
    if(request?.content?.subtitleCues)return reply(p,'转写只用于理解原素材与选择封面。保留锁定对白的原有时码及完整原片，不填 dialogue 或改写字幕；读完全部分页，再用 selectionFrames 查看实际画面，selectionPlan.cover 只补缺失文案与帧引用。尚未渲染。',
      {action:'selectionPrepared',selection,nextAction:context.nextOffset===null?'select_ranges':'read_next_page'});
    return reply(p,'转写已准备；主模型须阅读全部分页，按用户目标选取完整语句并填dialogue：按语义分句覆盖全部原词，保留原词索引；实际听辨或用户确认的纠错保留原证据；仅对上下文明确支持的普通词使用 CONTEXT_ONLY，并标 evidence.context=COMMON_WORD；等长汉字1—4字、改1—2字、不改否定词、不引入或替换为数字、全计划不超过8项时才应用。人名、地名、品牌等专名标 PROTECTED_ENTITY，金额标 AMOUNT，不确定标 UNCERTAIN；这些及未分类项只保留审计，不改原文。标注是模型判断，不是自动专名识别或听音证据；原词与时码不变。源视频、WAV、任务和operationId取本次selection，不能编造听辨证据。封面缺少文案或选帧时，先用 selectionFrames 查看当前 operationId/attemptId 的真实画面，再在 selectionPlan.cover 中补充缺少的标题、副标题和帧引用；不得覆盖明确指定内容。只传selectionPlan续接，一次最终编码。尚未渲染。',
      {action:'selectionPrepared',selection,nextAction:context.nextOffset===null?'select_ranges':'read_next_page'});
  }
  function recoveryHuman(exec){
    const human=exec.agent?.session?.snapshotEvents?.().filter(e=>e.type==='user/message'&&e.data?.source?.kind==='user'&&
      (!exec.agent.session.isOwnSeq||exec.agent.session.isOwnSeq(e.seq))).at(-1);
    const text=(human?.data?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
    return {key:human?fullDigest([human.data.id,human.seq,human.data.content]):null,
      continues:/^(?:继续(?:生成|制作)?|接着(?:生成|制作)?|继续吧|continue|go on|proceed)[。！!.\s]*$/iu.test(text)};
  }
  function openRecoveryRound(exec,root,recovery){
    const human=recoveryHuman(exec);
    if(!recovery.stopped||!human.continues||!human.key||human.key===recovery.humanEvent)return false;
    recovery.round++;recovery.roundStart=recovery.failures.length;recovery.stopped=false;recovery.humanEvent=human.key;
    if(root.data.problemReceipt){(root.data.problemReceipts??=[]).push(root.data.problemReceipt);delete root.data.problemReceipt;}
    return true;
  }
  async function recoverOriginalProduce(exec,sid,rec,p,epoch,initialError) {
    if(p.data.preMediaRecovery)return p.data.preMediaRecovery.state==='WAITING_SELECTION'?null:completePreMedia(exec,sid,rec,p);
    const continued=await recoverPreMedia(exec,sid,rec,p);if(continued)return continued;
    const last=p.steps.findLast(s=>s.stage==='render'&&s.operationId),task=p.data.task;
    if(!last||!task)return null;
    const operationId=last.operationId;
    // Only the native original-run entry may reconcile a saved render request.
    // Engine recoveryOnly refuses a missing reservation before ingest, ASR or rendering.
    const original=originalCalls.get(sid),saved=last.renderInput;
    if(original&&!p.data.args?.platforms?.length&&(last.code==='RENDER_COMMIT_UNKNOWN'||(initialError??p.data.lastError)?.code==='RENDER_COMMIT_UNKNOWN')){
      const owner=currentOwner();owner?.assertCurrent();original.check(rec,p);
      if(!owner||!saved||saved.requestSha256!==fullDigest(saved.request)||saved.argsSha256!==fullDigest(p.data.args)
        ||saved.humanSource!==p.data.humanSource||saved.ownerKey!==fullDigest(owner.accountOwner)
        ||saved.settingsSha256!==p.data.settingsSnapshot?.sha256||saved.request.action!=='render'
        ||saved.request.operationId!==operationId||!isDeepStrictEqual(saved.request.task,task))
        return attention(sid,rec,p,{code:'ORIGINAL_RENDER_BINDING_INVALID',message:'原制作输入绑定不完整，未恢复或重新制作。'},{retryable:false});
      const recovered=await step(exec,sid,rec,p,'commit-recovery','video_settings_render',{
        request:{...structuredClone(saved.request),ownerEpoch:epoch,recoveryOnly:true}});
      original.check(rec,p);owner.assertCurrent();
      if(!recovered.ok)return attention(sid,rec,p,recovered);
      const receipt=recovered.value?.render??recovered.value;
      if(receipt?.schema_version!=='baishang-video-settings-render.v1'||receipt.operation_id!==operationId
        ||receipt.task_id!==task.taskId||receipt.session_id!==task.sessionId||!Number.isSafeInteger(receipt.version))
        return attention(sid,rec,p,{code:'RENDER_COMMIT_UNKNOWN',message:'原操作返回尚未核定，保留原记录。'},{retryable:false});
      original.adoptOutput(rec,p,receipt);finish(sid,rec,p,'DONE');
      return reply(p,'原成品已恢复提交，未重新渲染；未发布。',producedOf(p));
    }
    const recoveryOwner=currentOwner(),service=ctx.tools.get?.('video_settings',exec.agent);
    const check=()=>{exec.signal?.throwIfAborted();recoveryOwner?.assertCurrent();originalCalls.get(sid)?.check(rec,p);
      if(ctx.tools.get?.('video_settings',exec.agent)!==service)throw bindingError('ORIGINAL_RUN_CHANGED');};
    const read=async()=>{check();const result=await step(exec,sid,rec,p,'recovery-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task,operationId}});check();return result;};
    const queried=await read(),prep=queried.value?.preparation;
    if(!queried.ok||!prep||prep.task?.sessionId!==task.sessionId||prep.task?.taskId!==task.taskId||
      prep.operationId!==operationId&&prep.requestedOperationId!==operationId)return null;
    const error=initialError??p.data.lastError;
    let adoptedPrepared=false;
    if(prep.hostAdopted===true&&prep.cancelled===false&&prep.render===null&&prep.status==='TRANSCRIBED_NOT_QC'&&prep.processSettled===true
      &&['TASK_EXECUTION_UNTRUSTED','VISIBLE_TEXT_MEANING_UNVERIFIED'].includes(error?.code)&&last.code===error.code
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
    if(prep.status==='TRANSCRIBED_NOT_QC'&&queried.value.selection?.operationId===prep.operationId
      &&queried.value.selection?.attemptId===prep.attemptId
      &&queried.value.selection.task?.sessionId===task.sessionId&&queried.value.selection.task?.taskId===task.taskId){
      last.previousExecution??=last.execution;last.execution={state:'NOT_STARTED'};
      last.state='PREPARED';last.actualAttemptId=prep.attemptId;p.data.selectionContext=queried.value.selection;
      finish(sid,rec,p,'RUNNING');return selectionReply(p,queried.value.selection);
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
    if(!execution&&openRecoveryRound(exec,root,recovery)&&p!==root)delete p.data.problemReceipt;
    recovery.humanEvent??=key;
    const stopped=(code='LOCAL_RECOVERY_STOPPED')=>{
      recovery.stopped=true;
      recovery.stopCode=code;
      p.data.problemReceipt={schemaVersion:1,originalRequest:p.data.originalRequestText??null,pipeline:p.id,task:structuredClone(task),
        version:p.data.version??null,operationId,round:recovery.round,failures:structuredClone(recovery.failures.slice(recovery.roundStart)),
        history:structuredClone(recovery.failures),providerTaskId:null,providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
        preserved:'原素材、原操作、产物和失败记录均保留；本轮本地恢复没有调用供应商 Create。',
        next:execution?'原任务已达本地恢复次数或时间边界，停止自动执行并保留原操作；不会因继续消息重开额度。':'同一卡点已实际失败两次，当前无法解决。停止自动执行；核实修复后由用户决定继续原任务的下一轮，或保留现状。'};
      if(root!==p)root.data.problemReceipt=structuredClone(p.data.problemReceipt);
      save(sid,rec);return attention(sid,rec,p,{code,message:'原本地处理已达到恢复边界，自动恢复已停止。'});
    };
    if(execution){
      if(recovery.stopped)return stopped(recovery.stopCode);
      const decision=localRecoveryDecision({preparation:prep,task,operationId,startedAt:recovery.startedAt,requests:recovery.requests});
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
      const decision=localRecoveryDecision({preparation:current,task,operationId,startedAt:recovery.startedAt,requests:recovery.requests});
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
    if(typeof service?.asrPreparation!=='function'||typeof ctx.sessionQuery?.observeSession!=='function')
      throw bindingError('SELECTION_FRAME_EVIDENCE_UNAVAILABLE');
    const identity=value=>value?.[Symbol.for('cordis.original')]??value;
    const owner=currentOwner(),registration=ctx.reflect?._getImpl('videoSettingsBindings')??service,query=ctx.sessionQuery;
    const queryIdentity=identity(query),queryRegistration=ctx.reflect?._getImpl('sessionQuery')??queryIdentity,observe=queryIdentity.observeSession;
    const argsPin=fullDigest(p.data.args),contextPin=fullDigest(cached),caller={sessionId:exec.agent.session.id};
    const check=()=>{
      owner?.assertCurrent();exec.signal?.throwIfAborted();originalCalls.get(sid)?.check(rec,p);
      if(!owner||identity(ctx.sessionQuery)!==queryIdentity||identity(ctx.sessionQuery).observeSession!==observe
        ||(ctx.reflect?._getImpl('sessionQuery')??identity(ctx.sessionQuery))!==queryRegistration
        ||caller.sessionId!==cached.task.sessionId||records.get(sid).pipelines?.[p.id]!==p
        ||(ctx.reflect?._getImpl('videoSettingsBindings')??ctx.get('videoSettingsBindings'))!==registration
        ||argsPin!==fullDigest(p.data.args)||contextPin!==fullDigest(p.data.selectionContext)
        ||selectionHumanSource(p)!==humanRequestSource(exec))throw bindingError('SELECTION_PREPARATION_CHANGED');
    };
    const read=async()=>{check();const record=await service.asrPreparation({action:'read',task:cached.task,operationId:cached.operationId},owner,caller,exec.signal);check();
      if(!record||record.cancelled||record.render||record.operationId!==cached.operationId
        ||record.currentAttemptId!==cached.attemptId||!sameIdentity(record.task,cached.task)
        ||record.attempts.at(-1)?.attemptId!==cached.attemptId)throw bindingError('SELECTION_PREPARATION_CHANGED');
      return record;};
    return {service,check,async load(){
      const record=await read();let evidence=structuredClone(record.attempts.at(-1).frameEvidence);
      if(!evidence)throw bindingError('SELECTION_FRAME_BINDING_MISMATCH');
      const core=value=>{const copy=structuredClone(value);delete copy.updatedAt;for(const a of copy.attempts){delete a.frameEvidence;delete a.updatedAt;}return fullDigest(copy);};
      const originalCore=core(record);
      const persist=async next=>{
        const current=await read();
        if(core(current)!==originalCore||!sameIdentity(current.attempts.at(-1).frameEvidence,evidence))
          throw bindingError('SELECTION_PREPARATION_CHANGED');
        if(sameIdentity(next,evidence))return;
        const updated=await service.asrPreparation({action:'update',task:cached.task,operationId:cached.operationId,
          attemptId:cached.attemptId,frameEvidence:next},owner,caller,exec.signal);check();
        if(!updated||core(updated)!==originalCore||!sameIdentity(updated.attempts.at(-1).frameEvidence,next))
          throw bindingError('SELECTION_FRAME_COMMIT_UNKNOWN');
        evidence=structuredClone(next);
      };
      return {record,get evidence(){return evidence},persist,async reconcile(){
        const observation=await query.observeSession(caller.sessionId,{signal:exec.signal,projectionMode:'none'});
        try {
          check();if(observation.header.id!==caller.sessionId)throw bindingError('SELECTION_PREPARATION_CHANGED');
          const next=structuredClone(evidence);
          for(const frame of next.frames)for(const entry of [frame,...(frame.additionalPresentations??[])]){
            if(next.planUse||!entry.readImage||entry.presentation)continue;
            const parents=observation.events.filter(event=>event.type==='tool/result'&&event.seq>=observation.inheritedEventCount
              &&(event.data.message?.source?.callId??event.data.message?.toolCallId)===entry.readImage.parentCallId);
            if(parents.length>1)throw bindingError('SELECTION_FRAME_PARENT_AMBIGUOUS');
            if(parents.length===1){
              const message=parents[0].data.message,images=imageBlocks(message.content);
              const indexes=images.flatMap((block,index)=>!block.offloaded&&sameIdentity(block.attachment,entry.readImage.attachment)?[index]:[]);
              if(message.isError||message.content?.some(block=>block.type==='tool-result'&&block.isError)||indexes.length!==1)continue;
              entry.presentation={parentResultSeq:parents[0].seq,imageIndex:indexes[0]};
            }
          }
          await persist(next);
        } finally {observation[Symbol.dispose]();}
      },async verifyPlan(plan){
        // The deciding native attempt owns this evidence. No adapter receipt is
        // inferred from the presence of an attachment or a later request.
        const reject=()=>{throw bindingError('SELECTION_FRAME_USE_UNVERIFIED');};
        const observation=await query.observeSession(caller.sessionId,{signal:exec.signal,projectionMode:'none'});
        try {
          check();
          if(observation.header.id!==caller.sessionId||!Number.isSafeInteger(observation.inheritedEventCount))reject();
          const events=observation.events.filter(e=>e.seq>=observation.inheritedEventCount);
          const choices=events.filter(e=>e.type==='assistant/message'&&e.data.message?.content?.some(b=>b.type==='tool-call'&&b.id===exec.callId));
          if(choices.length!==1)reject();
          const choice=choices[0],data=choice.data,message=data.message,trace=data.requestTrace;
          const calls=message.content.filter(b=>b.type==='tool-call'&&b.id===exec.callId);
          const args={selectionPlan:{operationId:cached.operationId,...plan}};
          const sameArgs=raw=>{try{return sameIdentity(JSON.parse(raw),args);}catch{return false;}};
          if(data.interrupted||calls.length!==1||calls[0].name!=='produce_video'||!sameArgs(calls[0].arguments)
            ||trace?.version!==1||trace.sessionId!==caller.sessionId||trace.turn!==data.turn||trace.step!==data.step
            ||!Number.isSafeInteger(trace.canonicalPrefixLength)||trace.canonicalPrefixLength<0||trace.canonicalPrefixLength>choice.seq)reject();
          // Attempt IDs restart with the Host; the durable settlement sequence
          // identifies this request. Its full trace is still checked below.
          const receipts=events.filter(e=>e.type==='request/images'&&e.data.attemptSeq===choice.seq);
          if(receipts.length!==1||receipts[0].seq!==choice.seq+1)reject();
          const receipt=receipts[0].data,images=receipt.observation,route=message.source;
          if(!trace.attemptId||receipt.attemptSeq!==choice.seq
            ||['sessionId','turn','step','attemptId','canonicalPrefixLength'].some(key=>receipt[key]!==trace[key])
            ||!route?.provider||!route.model||images?.provider!==route.provider||images.model!==route.model
            ||[trace.adapterDispatch,trace.adapterInput].some(stage=>stage?.provider!==route.provider||stage.model!==route.model))reject();
          const executions=events.filter(e=>e.type==='tool/call'&&e.data.callId===exec.callId);
          if(executions.length!==1||executions[0].seq<=receipts[0].seq||executions[0].data.turn!==data.turn
            ||executions[0].data.step!==data.step||executions[0].data.name!==calls[0].name||!sameArgs(executions[0].data.arguments))reject();
          const use={callId:exec.callId,assistantMessageSeq:choice.seq};
          if(evidence.planUse&&!sameIdentity(evidence.planUse,use)){
            // Keep the verified visual decision for the supported, unconsumed
            // boundary corrections below; never reopen a rendered selection.
            const prior=evidence.planUse,old=events.filter(e=>e.type==='assistant/message'&&e.seq===prior.assistantMessageSeq);
            const results=events.filter(e=>e.type==='tool/result'&&e.data.message?.source?.callId===prior.callId);
            const blocks=old[0]?.data.message?.content?.filter(b=>b.type==='tool-call'&&b.id===prior.callId)??[];
            let previous,error,failure;
            try{previous=JSON.parse(blocks[0]?.arguments).selectionPlan;
              failure=JSON.parse(results[0]?.data.message?.content?.find(b=>b.type==='text')?.text).error;error=failure?.code;}catch{reject();}
            const decision=({operationId:_operation,reason:_reason,ranges:_ranges,dialogue:_dialogue,...value})=>value;
            const duration=record.selection.selected.ingest.clock.durationSeconds;
            const adoptedSame=record.attempts.at(-1)?.hostAdopted===true&&sameIdentity(record.selectionPlan,plan);
            if(old.length!==1||blocks.length!==1||blocks[0].name!=='produce_video'||results.length!==1
              ||results[0].data.message.role!=='tool'||results[0].data.message.source.kind!=='tool'||results[0].data.message.toolCallId!==prior.callId
              ||results[0].seq<=prior.assistantMessageSeq||results[0].seq>=choice.seq
              ||record.render
              ||!adoptedSame&&(record.selectionPlan||record.attempts.at(-1)?.hostAdopted)
              ||previous?.operationId!==cached.operationId||!sameIdentity(decision(previous),decision(plan)))reject();
            const authored=error==='AUTHORED_SELECTION_MUST_PRESERVE_SOURCE'
              &&record.selection.selected.content?.subtitleCues?.length&&previous.ranges?.length===1&&plan.ranges?.length===1
              &&previous.ranges[0].startSeconds===0&&plan.ranges[0].startSeconds===0
              &&Number.isFinite(previous.ranges[0].endSeconds)&&Number.isFinite(plan.ranges[0].endSeconds)
              &&Math.abs(previous.ranges[0].endSeconds-duration)<=0.001&&Math.abs(plan.ranges[0].endSeconds-duration)<=1e-8;
            const clock=record.selection.selected.ingest.clock,details=failure?.details;
            const frameRate=clock.frameRate,fps=frameRate?.numerator/frameRate?.denominator;
            // The prior Engine rejection supplies the pinned word and frame clock.
            // Only that word's actual edge (or its outward frame edge) can repair
            // a crossed boundary; there is no universal seconds tolerance.
            const wordEdge=(from,to)=>details?.coordinateSystem==='SOURCE_WAV_ABSOLUTE_SECONDS'
              &&details.sourceSha256===record.selection.selected.source?.sha256
              &&details.wavSha256===record.attempts.at(-1)?.result?.content?.wav?.sha256
              &&details.frameRate===`${frameRate?.numerator}/${frameRate?.denominator}`
              &&Number.isFinite(fps)&&fps>0&&Number.isFinite(details.wordStart)&&Number.isFinite(details.wordEnd)
              &&details.wordStart<from&&from<details.wordEnd
              &&[details.wordStart,details.wordEnd,Math.floor(details.wordStart*fps)/fps,Math.ceil(details.wordEnd*fps)/fps].includes(to);
            const precision=error==='SELECTION_CROSSES_WORD'&&sameIdentity(previous.dialogue,plan.dialogue)
              &&(adoptedSame||!record.selectionPlan&&!record.attempts.at(-1)?.hostAdopted)
              &&!record.selection.selected.content?.subtitleCues?.length&&Array.isArray(previous.ranges)
              &&previous.ranges.length===plan.ranges.length&&previous.ranges.some((range,i)=>
                range.startSeconds!==plan.ranges[i].startSeconds||range.endSeconds!==plan.ranges[i].endSeconds)
              &&previous.ranges.every((range,i)=>['startSeconds','endSeconds'].every(key=>
                Number.isFinite(range[key])&&Number.isFinite(plan.ranges[i][key])
                &&(Math.abs(range[key]-plan.ranges[i][key])<=Number.EPSILON*Math.max(1,Math.abs(range[key]),Math.abs(plan.ranges[i][key]))*4
                  ||wordEdge(range[key],plan.ranges[i][key]))));
            const dialogueFix=['DIALOGUE_PLAN_INVALID','DIALOGUE_REVIEW_REQUIRED','SELECTION_PLAN_INVALID'].includes(error)
              &&sameIdentity(previous.ranges,plan.ranges)&&!sameIdentity(previous.dialogue,plan.dialogue);
            if(!authored&&!precision&&!dialogueFix)reject();
          }
          const refs=[...(plan.evidenceFrames??[]),...(plan.cover?.frame?[plan.cover.frame]:[])];
          // Copy-only cover derivation must also have observed current material.
          if(!refs.length&&plan.cover)for(const frame of evidence.frames)refs.push({operationId:cached.operationId,attemptId:cached.attemptId,frameId:frame.frameId});
          if(!refs.length||refs.length>7)reject();
          const occurrences=[];
          for(const ref of refs){
            if(ref.operationId!==cached.operationId||ref.attemptId!==cached.attemptId)reject();
            const frames=evidence.frames.filter(frame=>frame.frameId===ref.frameId);
            if(frames.length!==1)reject();
            const presented=[frames[0],...(frames[0].additionalPresentations??[])].filter(entry=>entry.readImage&&entry.presentation
              &&entry.presentation.parentResultSeq<trace.canonicalPrefixLength).sort((a,b)=>b.presentation.parentResultSeq-a.presentation.parentResultSeq);
            if(!presented.length||presented[1]?.presentation.parentResultSeq===presented[0].presentation.parentResultSeq)reject();
            const entry=presented[0],parent=events.filter(e=>e.type==='tool/result'
              &&(e.seq===entry.presentation.parentResultSeq||e.data.message?.source?.callId===entry.readImage.parentCallId));
            if(parent.length!==1||parent[0].seq!==entry.presentation.parentResultSeq)reject();
            const original=parent[0].data.message,index=entry.presentation.imageIndex;
            const blocks=original.content?.filter(block=>block.type==='image')??[];
            if(original.role!=='tool'||original.source?.kind!=='tool'||original.source.callId!==entry.readImage.parentCallId
              ||original.toolCallId!==entry.readImage.parentCallId||original.isError||blocks[index]?.offloaded
              ||!sameIdentity(blocks[index]?.attachment,entry.readImage.attachment)
              ||!/^sha256:[a-f0-9]{64}$/.test(entry.readImage.attachment.attachmentId)
              ||events.filter(e=>e.data.message?.id===original.id).length!==1)reject();
            const occurrence={messageId:original.id,toolCallId:original.toolCallId,imageIndex:index,attachmentId:entry.readImage.attachment.attachmentId};
            if(!occurrences.some(value=>sameIdentity(value,occurrence)))occurrences.push(occurrence);
          }
          const observed=stage=>{
            if(stage?.state!=='observed'||!Array.isArray(stage.images)||stage.images.length>64)return false;
            const keys=new Set();
            for(const image of stage.images){
              if(!image||Object.keys(image).sort().join(',')!=='attachmentId,imageIndex,messageId,toolCallId'
                ||!Number.isSafeInteger(image.imageIndex)||image.imageIndex<0
                ||![image.messageId,image.toolCallId].every(id=>typeof id==='string'&&/^[a-zA-Z0-9:_.-]{1,128}$/.test(id))
                ||!/^sha256:[a-f0-9]{64}$/.test(image.attachmentId))return false;
              const key=image.messageId+':'+image.imageIndex;if(keys.has(key))return false;keys.add(key);
            }
            return occurrences.every(occurrence=>stage.images.some(image=>isDeepStrictEqual(image,occurrence)));
          };
          if(!observed(images.dispatch)||!observed(images.consumption)||!Array.isArray(images.payloads)
            ||!images.payloads.length||images.payloads.length>8
            ||images.payloads.some(payload=>!['deepseek-messages','pi-ai-context'].includes(payload.kind)||!observed(payload.images)))reject();
          const next={...structuredClone(evidence),planUse:evidence.planUse??use},validation=structuredClone(record);
          validation.attempts.at(-1).frameEvidence=next;
          validateSelectionPlan(validation,plan);
          check();await persist(next);check();
        } finally {observation[Symbol.dispose]();}
      }};
    }};
  }

  async function presentSelectionFrames(args,exec,sid,rec,p,epoch) {
    const cached=p.data.selectionContext,request=args.selectionFrames;
    if(!request||Object.keys(request).some(k=>!['operationId','attemptId','timestamps'].includes(k))
      ||request.operationId!==cached.operationId||request.attemptId!==cached.attemptId
      ||!Array.isArray(request.timestamps)||request.timestamps.length<1||request.timestamps.length>6
      ||request.timestamps.some((v,i)=>!Number.isFinite(v)||v<0||v>=cached.durationSeconds||i>0&&v<=request.timestamps[i-1]))
      throw bindingError('SELECTION_FRAME_REQUEST_INVALID');
    const access=selectionFrameAccess(exec,sid,rec,p),{service,check}=access;
    check();
    const prepared=await step(exec,sid,rec,p,'selection-frames','video_settings',{request:{action:'prepareSelectionFrames',
      ownerEpoch:epoch,task:cached.task,operationId:cached.operationId,expectedAttemptId:cached.attemptId,timestamps:request.timestamps}});
    check();if(!prepared.ok)return attention(sid,rec,p,prepared);
    const context=prepared.value?.selectionFrames;
    const ledger=await access.load(),record=ledger.record;let evidence=ledger.evidence;
    if(!context||context.operationId!==cached.operationId||context.attemptId!==cached.attemptId
      ||!sameIdentity(context.task,cached.task)||!sameIdentity(context.ingest,record.selection.selected.ingest)
      ||!evidence||evidence.clockId!==context.ingest.clock.id)throw bindingError('SELECTION_FRAME_BINDING_MISMATCH');
    await ledger.reconcile();evidence=ledger.evidence;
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
        if(evidence.planUse)throw bindingError('SELECTION_FRAME_EVIDENCE_FROZEN');
        if(!frame.readImage&&claims.length)throw bindingError('SELECTION_FRAME_PRESENTATION_UNKNOWN');
        if(frame.readImage){
          if((frame.additionalPresentations?.length??0)>=2)throw bindingError('SELECTION_FRAME_PRESENTATION_LIMIT');
          const next=structuredClone(evidence),target=next.frames.find(item=>item.frameId===frame.frameId);
          (target.additionalPresentations??=[]).push({parentCallId:exec.callId});await persist(next);
        }
        rec.hostSeq=(rec.hostSeq??0)+1;
        claim={stage:'selection-image',name:'read_image',callId:exec.callId+':host:'+rec.hostSeq,parentCallId:exec.callId,
          operationId:cached.operationId,attemptId:cached.attemptId,frameId:frame.frameId,state:'STARTED',at:now()};
        p.steps.push(claim);save(sid,rec);
        check();
        let result;
        try {result=await settingsScope.run(snapshotOf(rec,p),()=>ctx.tools.execute({name:'read_image',arguments:{file_path:frame.png.path},
          callId:claim.callId,rootCallId:exec.rootCallId??exec.callId,parent:exec.token,agent:exec.agent,signal:exec.signal}));}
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

  async function resumeSelection(args,exec,sid,rec,p,epoch) {
    const pending=p.data.preMediaRecovery;
    if(pending){
      if(pending.state!=='WAITING_SELECTION')return completePreMedia(exec,sid,rec,p);
      const selection=p.data.selectionContext;
      if(!selection||pending.selectionBinding!==fullDigest({task:selection.task,operationId:selection.operationId,
        attemptId:selection.attemptId,request:selection.request}))return attentionUnknown(sid,rec,p,'render');
    }
    if(p.kind==='produce'&&p.status==='NEEDS_ATTENTION'){const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch);if(recovered)return recovered;}
    if (p.status === 'NEEDS_ATTENTION' && LOCAL_PROCESSING_FAILURES.has(p.data.lastError?.code) && p.data.lastError.retryable === false) {
      if (unfinished(p, 'render').length && !done(p, 'render')) {
        const adopted = await adoptIfAdvanced(exec, sid, rec, p, epoch, p.data.baseline);
        if (adopted) return adopted;
      }
      return attention(sid, rec, p, p.data.lastError);
    }
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false) return attention(sid, rec, p, p.data.lastError);
    const cached=p.data.selectionContext,visual=cached?.basis==='VISUAL_FRAMES';
    if(args.selectionFrames)return presentSelectionFrames(args,exec,sid,rec,p,epoch);
    if(visual&&args.selectionPage)return fail('SELECTION_CONTEXT_HAS_NO_TRANSCRIPT','原准备仅有画面证据；不能把它当作转写分页。','selectionPage');
    if(args.selectionPlan){
      const {operationId,...plan}=args.selectionPlan;
      if((p.data.args?.platforms??[]).some(platform=>!(plan.platformCopy??cached.request?.content?.platformCopy)?.[platform]))
        return fail('PLATFORM_COPY_REQUIRED','请主模型根据已读素材与最终选段，在 selectionPlan.platformCopy 填齐原请求各平台的独立标题与正文；保留原任务继续，不需要用户重复确认。','selectionPlan.platformCopy');
      if(plan.parts!==undefined||plan.attemptId!==cached.attemptId||!Array.isArray(plan.ranges)
        ||(visual?plan.basis!=='VISUAL_FRAMES'||Object.hasOwn(plan,'transcriptSha256')||Object.hasOwn(plan,'dialogue')
          ||!Array.isArray(plan.evidenceFrames)||!plan.evidenceFrames.length
          :Object.hasOwn(plan,'basis')||Object.hasOwn(plan,'evidenceFrames')||typeof plan.transcriptSha256!=='string'))
        return fail('SELECTION_PLAN_INVALID','计划须沿用原准备给出的证据类型、attemptId 和范围；不能混用画面与转写。','selectionPlan');
      if(p.data.selectionPlan&&!sameIdentity(p.data.selectionPlan,plan))return fail('SELECTION_PLAN_CONFLICT','原计划已执行；修改要求应发起明确的新版本。','selectionPlan');
      if(p.status==='DONE')return reply(p,'这个版本已经产出，不重复出片。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath});
      const paging=p.data.selectionPaging;
      if(snapshotOf(rec,p)&&paging?.operationId===cached.operationId&&paging.complete!==true)
        return {...fail('SELECTION_PAGES_UNREAD',`原转写还有未读分页：先传 selectionPage {operationId:"${cached.operationId}",offset:${paging.nextOffset}} 读完全部分页，再传 selectionPlan。`,'selectionPage'),nextOffset:paging.nextOffset};
      const drift=p.kind==='produce'?await assertEditBaseline(exec,sid,rec,p):null;
      if(drift)return attention(sid,rec,p,drift,{retryable:false,note:'原任务和转写保留；按当前设置制作请发起明确的新版本（newVersion=true）。'});
      const presented=p.steps.some(step=>step.stage==='selection-image'&&step.operationId===cached.operationId
        &&step.attemptId===cached.attemptId);
      if(visual||plan.cover!==undefined||presented){
        const access=selectionFrameAccess(exec,sid,rec,p),ledger=await access.load();
        // Omitting cover must not bypass a visual decision already consumed by a model call.
        // Merely viewing frames does not force an otherwise transcript-only plan to use them.
        if(visual||plan.cover!==undefined||ledger.evidence.planUse){
          await ledger.reconcile();access.check();
          await ledger.verifyPlan(plan);access.check();
        }
      }
      if(p.kind==='seedance'){
        const works=ctx.get?.('videoWorks'),bindings=ctx.get?.('videoSettingsBindings'),owner=bindings?.captureGenerationOwner();
        const check=()=>{exec.signal?.throwIfAborted();originalCalls.get(sid)?.check(rec,p);owner?.assertCurrent();
          if(!owner||ctx.get('videoWorks')!==works||ctx.get('videoSettingsBindings')!==bindings)throw bindingError('MEMBER_CHANGED');};
        check();if(typeof works?.resumeGenerationPostprocess!=='function')throw bindingError('GENERATION_POSTPROCESS_UNAVAILABLE');
        const snapshot=snapshotOf(rec,p),task=Object.freeze({...cached.task});
        const checkScope=()=>{check();if(!snapshot||snapshotOf(rec,p)!==snapshot
          ||snapshot.task.sessionId!==task.sessionId||snapshot.task.taskId!==null&&snapshot.task.taskId!==task.taskId
          ||snapshot.task.pipelineId!==p.id||p.data.taskId!==task.taskId||!isDeepStrictEqual(cached.task,task))
          throw bindingError('TASK_EXECUTION_UNTRUSTED');};
        checkScope();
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
    const r=await step(exec,sid,rec,p,'selection-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task:cached.task,operationId:cached.operationId,selectionOffset:args.selectionPage?.offset??0}});
    if(!r.ok)return attention(sid,rec,p,r);
    if(!r.value?.selection)return attention(sid,rec,p,{code:'SELECTION_PREPARATION_UNAVAILABLE',message:'原选段转写暂不可用，保留原任务。'});
    finish(sid,rec,p,'RUNNING');return selectionReply(p,r.value.selection);
  }
  // A later human may explicitly name the original clipping operation and
  // attempt. Verify that exact preparation before binding the new turn; retain
  // the original request and execution snapshot, and never reopen a stopped run.
  async function bindSelectionContinuation(exec,sid,rec,p,resume) {
    const cached=p.data.selectionContext,human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
    const words=human.rawText.split(/[，。、；;\s]+/u);
    const names=(key,value)=>words.filter(word=>word===key).length===1&&words[words.indexOf(key)+1]===value;
    // Same-task rule (owner, 28 Oct): a later message of this session continues this task when it asks to; a plain
    // 「继续」 is enough. A message that names an operation or attempt outside this task's own history is another
    // task. Owner, stop, source content and the original preparation are still verified below.
    const lineage=pipelineLineage(p);
    if(p.kind!=='produce'||!cached||resume.attemptId!==undefined&&resume.attemptId!==cached.attemptId||resume.operationId!==cached.operationId
      ||cached.task?.sessionId!==human.sessionId||!['RUNNING','NEEDS_ATTENTION'].includes(p.status)||p.data.stop
      ||!continuationIntent(human.rawText,{operationId:cached.operationId,operationIds:lineage.operationIds,attemptIds:[cached.attemptId,...lineage.attemptIds]}))return false;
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
    const selection=read.value?.selection;
    if(!read.ok||!selection||!check())return false;
    const same=['task','operationId','attemptId','sourceSha256','clockId','transcriptSha256','wavSha256','request']
      .every(key=>sameIdentity(selection[key],cached[key]));
    const prep=read.value.preparation,lastRender=p.steps.findLast(s=>s.stage==='render');
    // The Engine follows its durable migration link when queried with the old
    // operation. Adopt only a completed, unconsumed transcript for the same
    // source, clock and request; this path never retries inference or rendering.
    let migrated=resume.offset===0&&cached.basis==='VISUAL_FRAMES'&&selection.basis!== 'VISUAL_FRAMES'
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
    if(resumeFrames||migrated){p.data.selectionContinuation.previousFailure=structuredClone(p.data.lastError);p.status='RUNNING';}
    p.steps.push({stage:'selection-continuation',state:'DONE',at:now(),...p.data.selectionContinuation});save(sid,rec);
    records.sameTaskJournal?.record({site:'produce_video.continue',action:'CONTINUE',reason:migrated?'MIGRATED':'SAME_TASK',session:sid,pipeline:p.id,operationId:bound.operationId});
    return true;
  }
  // ------------------------------------------------------------------ produce_video
  async function produceVideo(args, exec) {
    const sid = sidOf(exec); const rec = records.get(sid);
    const resume=args.selectionPlan??args.selectionPage??args.selectionFrames;
    if(resume){
      if(Object.keys(args).length!==1||typeof resume.operationId!=='string')return fail('INVALID_REQUEST','续接只传selectionPlan、selectionPage或selectionFrames，不混入新制作参数。','selectionPlan');
      const multi=multiSelection(rec,resume.operationId);
      if(multi){
        if(args.selectionFrames)return fail('SELECTION_FRAME_MULTI_SOURCE_UNAVAILABLE','保留各素材原准备；多素材图片绑定尚未完成。','selectionFrames');
        if(multi.data.humanSource!==humanRequestSource(exec)&&!multiContinuation(exec,rec,multi,resume))return fail('PIPELINE_SOURCE_MISMATCH','这是另一条用户请求的制作记录。当前消息不能自动恢复、重做或领取原任务结果；保留原任务，可用task_status只读核对。','selectionPlan');
        const read=await step(exec,sid,rec,multi,'read','video_settings',{request:{action:'read',projection:'metadata'}});
        if(!read.ok)return attention(sid,rec,multi,read);
        return continueMulti(args,exec,sid,rec,multi,read.value.ownerEpoch);
      }
      const p=latest(rec,'produce',p=>p.data.selectionContext?.operationId===resume.operationId)
        ??latest(rec,'seedance',p=>p.data.selectionContext?.operationId===resume.operationId);
      if(!p)return fail('SELECTION_PREPARATION_UNAVAILABLE','未找到本会话原选段准备。','selectionPlan');
      if(selectionHumanSource(p)!==humanRequestSource(exec)&&!((args.selectionFrames||args.selectionPage)&&await bindSelectionContinuation(exec,sid,rec,p,resume)))return fail('PIPELINE_SOURCE_MISMATCH','这是另一条用户请求的制作记录。当前消息不能自动恢复、重做或领取原任务结果；保留原任务，可用task_status只读核对。','selectionPlan');
      const read=await step(exec,sid,rec,p,'read','video_settings',{request:{action:'read'}});
      if(!read.ok)return attention(sid,rec,p,read);
      return resumeSelection(args,exec,sid,rec,p,read.value.ownerEpoch);
    }
    if (args.coverDraftRefs !== undefined && (args.coverOnly !== true || !Array.isArray(args.covers) || !args.covers.length
      || !Array.isArray(args.coverDraftRefs) || !args.coverDraftRefs.length || args.coverDraftRefs.length > 6
      || args.coverDraftRefs.some(ref=>!ref || Object.keys(ref).sort().join(',')!=='draftId,version' || typeof ref.draftId!=='string'
        || !ref.draftId.trim() || ref.draftId.length>512 || /[\u0000-\u001f\u007f]/u.test(ref.draftId) || !Number.isSafeInteger(ref.version) || ref.version<1)
      || new Set(args.coverDraftRefs.map(ref=>ref.draftId)).size!==args.coverDraftRefs.length
      || ['subtitleOnly','subtitleFixes','trim','editing','backgroundMusic','selectionGoal','sourcePlan','sourceTracks','subtitleCues','subtitleTracks','subtitleFile',
        'subtitles','subtitleRatio','subtitleFontPx','subtitleFontId','subtitleMaxLines','asrLanguage'].some(key=>args[key]!==undefined)))
      return fail('INVALID_REQUEST','封面草稿仅用于已有作品的coverOnly修订，须明确covers并保留准确draftId及version。','coverDraftRefs');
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
    // Parameters locate a candidate; only its original human request can resume it.
    const requestKey = a => digest({ ...(a.platformCopy!==undefined?{platformCopy:a.platformCopy}:{}), ...(a.selectionGoal!==undefined?{selectionGoal:a.selectionGoal}:{}), ...(a.roles!==undefined?{roles:a.roles}:{}), ...(a.sourceFolder!==undefined?{folder:a.sourceFolder}:{}), s: a.source ?? null, ...(a.sourcePlan !== undefined ? {sourcePlan:a.sourcePlan}:{}), ...(a.sourceTracks !== undefined ? {sourceTracks:a.sourceTracks}:{}), r: a.redoOfVersion ?? null, f: a.subtitleFixes ?? null, t: a.trim ?? null, c: a.coverOnly ?? false, subtitleOnly: a.subtitleOnly ?? false, asrLanguage: a.asrLanguage ?? null, px: a.subtitleFontPx ?? null, ...(a.subtitleFontId !== undefined ? {fontId:a.subtitleFontId}:{}), ...(a.subtitleMaxLines !== undefined ? {maxLines:a.subtitleMaxLines}:{}), title: a.title ?? null,
      ...(a.coverDraftRefs !== undefined ? {coverDraftRefs:a.coverDraftRefs} : {}),
      ...(a.coverSubtitle !== undefined ? {coverSubtitle:a.coverSubtitle} : {}), ...(a.coverFrameSeconds !== undefined ? {coverFrameSeconds:a.coverFrameSeconds} : {}),
      subtitles: a.subtitles ?? (a.trim ? Boolean(a.subtitleOnly || a.subtitleCues || a.subtitleTracks || a.subtitleFile) : true), covers: a.covers ?? null, ratio: a.subtitleRatio ?? null, cues: a.subtitleCues ?? null, ...(a.subtitleTracks!==undefined?{subtitleTracks:a.subtitleTracks}:{}), subtitleFile: a.subtitleFile ?? null, editing: a.editing ?? null, backgroundMusic: a.backgroundMusic ?? null, outputDirectory: a.outputDirectory ?? null, newVersion: a.newVersion ?? false });
    const selectedOriginal=originalCalls.get(sid)?.selected;
    const request = selectedOriginal?(rec.pipelines[selectedOriginal.pipelineId].data.inputRequestKey??requestKey(args)):requestKey(args);
    // A proven, durably saved correction changes lookup arguments, not the original pipeline or operation.
    const savedRequestKey=p=>executionOf(rec,p)&&p.data.inputRequestKey&&!p.data.corrections?.length?p.data.inputRequestKey:requestKey(p.data.args);
    const currentHumanSource = humanRequestSource(exec);
    const original = originalCalls.has(sid)?rec.pipelines[originalCalls.get(sid).selected.pipelineId]:latest(rec, 'produce', p => p.data.humanSource === currentHumanSource);
    if(original?.data.preMediaRecovery){
      if(original.data.preMediaRecovery.state==='WAITING_SELECTION'&&original.data.selectionContext)
        return selectionReply(original,original.data.selectionContext);
      return completePreMedia(exec,sid,rec,original);
    }
    if(original?.status==='NEEDS_ATTENTION'&&original.steps?.findLast(s=>s.stage==='render')?.preMediaRejection){
      const recovered=await recoverPreMedia(exec,sid,rec,original,args);if(recovered)return recovered;
    }
    if(original?.status==='NEEDS_ATTENTION'&&savedRequestKey(original)!==request&&original.steps?.findLast(s=>s.stage==='render')?.rejection)
      correctRejectedInput(exec,sid,rec,original,args);
    // Tool parameters cannot replace a failed operation or the same human's semantic goal.
    if (original?.status === 'NEEDS_ATTENTION' && original.data.lastError?.retryable === false
      && savedRequestKey(original) !== request) return attention(sid, rec, original, original.data.lastError);
    if (original && savedRequestKey(original) !== request) {
      for (const stage of ['render','revise']) if (unfinished(original, stage).length && !done(original, stage))
        return attentionUnknown(sid, rec, original, stage);
    }
    const semanticOriginal = original?.status !== 'DONE' && (original?.data.personaRequest || original?.data.selectionContext || original?.data.args?.selectionGoal) ? original : undefined;
    const session = exec.agent?.session;
    const human = args.newVersion ? (session?.snapshotEvents?.() ?? []).filter(e => e.type === 'user/message'
      && e.data?.source?.kind === 'user' && (!session.isOwnSeq || session.isOwnSeq(e.seq))).at(-1) : null;
    let key = human ? digest([request, human.data.id ?? human.seq]) : request;
    let p = semanticOriginal ?? rec.pipelines?.[`produce:${key}`] ?? latest(rec, 'produce', x => x.data.args && savedRequestKey(x) === request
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
    if(p&&p.data.humanSource!==currentHumanSource){
      // Same-task rule (owner, 28 Oct): a different original request is a different task. It never takes over, resumes
      // or posts the older pipeline. It reports an identical finished result, waits for a running one, or starts its own.
      const decision=decideNewRequest(p,{platformsRequested:!!args.platforms?.length});
      records.sameTaskJournal?.record({site:'produce_video.new_request',action:decision,reason:'DIFFERENT_REQUEST',session:sid,pipeline:p.id});
      if(decision==='WAIT_ORIGINAL')return reply(p,'同一素材与要求的原任务仍在处理，未重复启动；可用task_status查看进度。',{sameTask:decision});
      if(decision==='REPORT_EXISTING')return reply(p,'同一素材与要求已有成片，未重复出片。如需重新制作，请说明要改的地方。',{sameTask:decision,version:p.data.version,video:p.data.video});
      key=digest([request,currentHumanSource]);p=rec.pipelines?.['produce:'+key];
    }
    if (p?.status === 'DONE') { // same request already produced: report, never render twice
      const publicationArgs=executionOf(rec,p)?p.data.args:args;
      if (publicationArgs.platforms?.length) {
        if (!p.data.manifestPath) return attention(sid, rec, p, { code: 'MANIFEST_BINDING_UNAVAILABLE', message: '原成片可取回，但未找到可核对的发布清单；未发布。' });
        return publishFlow({ platforms: publicationArgs.platforms, manifestPath: p.data.manifestPath, ...(publicationArgs.publicationModes ? { publicationModes: publicationArgs.publicationModes } : {}) }, exec, { via: 'produce_video', production: p });
      }
      return reply(p, '这个版本已经产出，不重复出片。', { version: p.data.version, video: p.data.video, manifestPath: p.data.manifestPath });
    }
    // Text-only card repair cannot apply a title. Reject new mixed requests before allocating a pipeline.
    // Existing attempts retain their recorded continuation and uncertainty; never replace their identity.
    if (!p && args.subtitleFixes && args.title !== undefined)
      return fail('SUBTITLE_FIXES_TITLE_UNSUPPORTED', '字幕错字修订暂不支持同时修改标题；本次未创建制作请求，原版本和要求保留。', 'title');
    if (!p && args.subtitleFixes && (args.coverSubtitle !== undefined || args.coverFrameSeconds !== undefined))
      return fail('SUBTITLE_FIXES_COVER_UNSUPPORTED', '字幕错字修订暂不支持同时修改封面副标题或取帧；本次未创建制作请求，原版本和要求保留。', args.coverSubtitle !== undefined ? 'coverSubtitle' : 'coverFrameSeconds');
    if (!p) {
      const humanSource=humanRequestSource(exec),human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      const parent=args.newVersion?latest(rec,'produce'):null;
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
      // A human folder request cannot be turned into a file-only readiness check by tool arguments.
      // Refuse red items before admitting a pipeline or running its settings capture tool.
      const sourceScope = editSourceScope(args,human,exec);
      const folderRequested = sourceScope.kind==='folder' || args.sourceFolder!==undefined;
      const preflight = await readinessGate(exec, sid, rec, null, { pipeline: 'edit', roles: selectors,
        materials: args.source && !folderRequested ? 'file' : null, materialsDirectory:args.sourceFolder??null, outputDirectory:args.outputDirectory });
      if (preflight.error) return preflight;
      // The directory must reach the existing folder resolver, not just its readiness check.
      // Do not infer a directory from a model-selected file or allocate a task for that narrower scope.
      if (folderRequested && args.sourceFolder === undefined)
        return fail('SOURCE_FOLDER_REQUIRED', '原请求要求剪辑文件夹，尚未确认该目录；不能用单个文件代替原素材范围。', 'sourceFolder');
      if (sourceScope.kind==='conflict')
        return fail('SOURCE_SCOPE_MISMATCH','素材参数与原请求明确指定的文件范围不一致，未开始剪辑。','source');
      p = pipe(rec, 'produce', key); p.data.inputRequestKey=request; p.data.args = structuredClone(args); p.data.humanSource=humanSource;
      p.data.originalRequestText=human.rawText; p.data.sourceScope=sourceScope; p.data.readiness=preflight.readiness;
      if(parent){p.data.parentPipeline=parent.id;p.data.recoveryRoot=parent.data.recoveryRoot??parent.id;}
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
    const previous = latest(rec, 'produce', other => other !== p && other.status === 'DONE' && other.data.version
      && (!other.data.task || other.data.task.taskId === settings.currentTask?.taskId && other.data.task.sessionId === settings.currentTask?.sessionId)
      && (!a.source || (other.data.source ?? other.data.args?.source) === a.source));
    const titleChanged = typeof a.title === 'string' && previous && a.title !== (previous.data.title ?? previous.data.args?.title);
    const coverChange = a.coverOnly === true || titleChanged || a.coverSubtitle !== undefined || a.coverFrameSeconds !== undefined || a.covers !== undefined;
    const coverRevision = coverChange && !a.subtitleOnly && !a.subtitleFixes && !a.trim && !a.editing && !a.backgroundMusic
      && !a.selectionGoal && !a.sourcePlan && !a.sourceTracks && !a.subtitleCues && !a.subtitleTracks && !a.subtitleFile
      && a.subtitles === undefined && a.subtitleRatio === undefined && a.subtitleFontPx === undefined && a.subtitleFontId === undefined
      && a.subtitleMaxLines === undefined && a.asrLanguage === undefined && (!a.source || previous?.data.source === a.source);
    if(coverRevision&&!p.data.coverBase&&baseline&&(settings.currentWork?.workId||previous?.data.workId)){
      const list=await step(exec,sid,rec,p,'cards','video_cards',{request:{action:'list',ownerEpoch:epoch}});
      if(!list.ok)return attention(sid,rec,p,list);
      const card=await selectCard(exec,sid,rec,p,epoch,list.value,settings.currentTask);
      if(!card)return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'未找到本次要改封面的原作品，未重新剪辑。'});
      p.data.coverBase={workId:card.workId,version:a.redoOfVersion??baseline};
      p.data.task=settings.currentTask;p.data.baseline=p.data.coverBase.version;save(sid,rec);
    }
    const snapshot=snapshotOf(rec,p);
    let requirements=requiredEditCapabilities({...a,...(p.data.covers?{covers:p.data.covers}:{})},snapshot?.edit);
    if(coverRevision&&p.data.coverBase){
      // Read the same authorized original version and explicit drafts used by repair.
      // Member defaults and a synthesized vertical target are not repair inputs.
      const detail=await step(exec,sid,rec,p,'cards-read','video_cards',{request:{action:'detail',projection:'basic',ownerEpoch:epoch,...p.data.coverBase}});
      if(!detail.ok)return attention(sid,rec,p,detail);
      const work=detail.value?.work,original=work?.snapshot;
      if(work?.workId!==p.data.coverBase.workId||work?.selectedVersion!==p.data.coverBase.version
        ||original?.task?.sessionId!==p.data.task?.sessionId||original?.task?.taskId!==p.data.task?.taskId
        ||!original?.styles?.covers||!Array.isArray(original.targets))
        return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'原作品版本的封面设置不可读，未重新剪辑或更换默认样式。'});
      const targets=a.covers?.map(target=>({kind:'cover',...target}))??original.targets.filter(target=>target.kind==='cover');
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
      if(!targets.length||targets.some(t=>typeof styles.covers[t.platform]?.[t.orientation]?.title?.fontId!=='string'))
        return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'原版本缺少本次封面的目标或字体设置。'});
      requirements=requiredEditCapabilities({coverOnly:true,covers:targets},styles,{coverRevision:true});
    }
    const refused=await readinessGate(exec,sid,rec,p,{pipeline:'edit',snapshot,roles:personaSelectors(p),
      materials:a.source&&!a.sourceFolder||coverRevision&&p.data.coverBase?'file':null,materialsDirectory:a.sourceFolder??null,requirements});
    if(refused)return refused;
    if(p.data.multiSource&&p.data.multiSource.state!=='COMPOSED')return continueMulti(args,exec,sid,rec,p,epoch);
    if(p.status==='NEEDS_ATTENTION'){const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch);if(recovered)return recovered;}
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
    const explicitChange = titleChanged || a.platformCopy !== undefined || a.coverSubtitle !== undefined || a.coverFrameSeconds !== undefined || a.selectionGoal !== undefined || a.sourcePlan !== undefined || a.sourceTracks !== undefined || a.backgroundMusic !== undefined || a.trim !== undefined || a.asrLanguage !== undefined || a.newVersion === true || a.subtitleOnly === true || a.editing !== undefined || a.subtitleRatio !== undefined
      || a.subtitleFontPx !== undefined || a.subtitleFontId !== undefined || a.subtitleMaxLines !== undefined || a.outputDirectory !== undefined || a.covers !== undefined || a.subtitles !== undefined || a.subtitleTracks !== undefined || a.subtitleCues !== undefined || a.subtitleFile !== undefined;
    if (!Object.hasOwn(p.data, 'redoOfVersion')) {
      p.data.redoOfVersion = a.redoOfVersion ?? (explicitChange ? baseline : null);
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
      let replacements = a.subtitleFixes.filter(f => Number.isInteger(f.wordIndex)).map(f => ({ wordIndex: f.wordIndex, text: f.to }));
      const byText = a.subtitleFixes.filter(f => !Number.isInteger(f.wordIndex));
      if (byText.length) {
        const det = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'detail', ownerEpoch: epoch, workId: card.workId, version } });
        if (!det.ok) return attention(sid, rec, p, det);
        for (const f of byText) for (const w of (det.value.work ?? det.value).proofread?.words ?? []) if (f.from && String(w.text).includes(f.from)) replacements.push({ wordIndex: w.wordIndex, text: String(w.text).replaceAll(f.from, f.to) });
        if (!replacements.length) return attention(sid, rec, p, { code: 'SUBTITLE_TEXT_NOT_FOUND', message: `字幕里没有找到“${byText.map(f => f.from).join('、')}”。` });
      }
      p.data.baseline = version; p.data.workId = card.workId; save(sid, rec);
      const r = await step(exec, sid, rec, p, 'revise', 'video_cards', { request: { action: 'reviseSubtitle', ownerEpoch: epoch, workId: card.workId, version, operationId: 'subtitle-' + digest([sid,p.id,card.workId,version]), replacements } });
      if (!r.ok) return attention(sid, rec, p, r);
      adoptRender(p, r.value.result ?? r.value);
      const manifest = p.data.manifestPath ?? (r.value.files ?? []).find(f => f.kind === 'publish-manifest')?.path;
      finish(sid, rec, p, 'DONE', { manifestPath: manifest });
      return reply(p, '字幕已修改并出了新版本，旧版本保留。', { version: p.data.version, manifestPath: manifest });
    }

    // 2. Render may already have run (crash/restart between the call and its result): look before rendering again.
    if (coverRevision && p.data.coverBase) {
      if (unfinished(p,'render').length && !done(p,'render')) return attentionUnknown(sid,rec,p,'render');
      if (!done(p,'render')) {
        const changes={...(a.title===undefined?{}:{title:a.title}),...(a.coverSubtitle===undefined?{}:{subtitle:a.coverSubtitle}),
          ...(a.coverFrameSeconds===undefined?{}:{frameSeconds:a.coverFrameSeconds})};
        const r=await step(exec,sid,rec,p,'render','video_cards',{request:{action:'repair',ownerEpoch:epoch,...p.data.coverBase,
          operationId:'cover-'+digest([sid,p.id,p.data.coverBase]),coverRevision:changes,
          ...(a.covers===undefined?{}:{targets:a.covers.map(c=>({kind:'cover',...c}))}),
          ...(a.coverDraftRefs===undefined?{}:{draftRefs:a.coverDraftRefs}),
          ...(a.outputDirectory===undefined?{}:{outputDirectory:a.outputDirectory})}});
        if(!r.ok)return attention(sid,rec,p,r);
        adoptRender(p,r.value.result??r.value);p.data.workId=p.data.coverBase.workId;save(sid,rec);
      }
      const files=await step(exec,sid,rec,p,'cover-files','video_cards',{request:{action:'files',ownerEpoch:epoch,workId:p.data.workId,version:p.data.version}});
      if(!files.ok)return attention(sid,rec,p,files);
      const videos=(files.value.files??[]).filter(file=>file.kind==='video');
      if(videos.length!==1)return attention(sid,rec,p,{code:'COVER_VIDEO_LINK_UNAVAILABLE',message:'新封面已保留，原视频关联尚未确认；未重新剪辑。'});
      p.data.video=videos[0].downloadUrl;p.data.deliveryFile=videos[0];p.data.manifestPath=null;
      finish(sid,rec,p,'DONE');
      return reply(p,'新封面已关联原成片，视频未重新制作，旧版本保留。',{workId:p.data.workId,version:p.data.version,video:p.data.video,cover:p.data.cover,
        ...(a.platforms?.length?{publication:'NOT_SUBMITTED',reason:'新封面版本尚未绑定发布清单'}:{})});
    }
    if (a.coverDraftRefs !== undefined) return attention(sid,rec,p,{code:'COVER_BASE_REQUIRED',message:'封面样式修订需要原作品绑定，未创建新成片。'});
    if (unfinished(p, 'render').length && !done(p, 'render')) {
      const adopted = await adoptIfAdvanced(exec, sid, rec, p, epoch, p.data.baseline);
      if (adopted) return a.platforms?.length ? publishFlow({ platforms: a.platforms, manifestPath: p.data.manifestPath, ...(args.publicationModes ? { publicationModes: args.publicationModes } : {}) }, exec, { via: 'produce_video', production: p }) : adopted;
      if (LOCAL_PROCESSING_FAILURES.has(p.data.lastError?.code) && p.data.lastError.retryable === false) return attention(sid, rec, p, p.data.lastError);
      return attentionUnknown(sid, rec, p, 'render');
    }
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false) return attention(sid, rec, p, p.data.lastError);
    // Reuse only a request with no known content change. A changed title against
    // the recorded completed request is a revision; an empty retrieval stays read-only.
    const plain = !a.coverOnly && a.redoOfVersion === undefined && !a.subtitleFixes && !a.trim && !explicitChange;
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
      const source = a.source ?? (a.sourcePlan?.mode==='concat'?a.sourcePlan.clips[0].path:undefined) ?? previous?.data.source ?? previous?.data.args?.source;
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
      for (const field of ['coverSubtitle', 'coverFrameSeconds']) if (!Object.hasOwn(p.data, field))
        p.data[field] = covers.length ? a[field] ?? previousCover?.data[field] ?? previousCover?.data.args?.[field] ?? null : null;
      p.data.source = source;
      if (!Object.hasOwn(p.data, 'sourceTracks')) p.data.sourceTracks = structuredClone(a.sourceTracks ?? previous?.data.sourceTracks ?? previous?.data.args?.sourceTracks ?? null);
      const h = await step(exec, sid, rec, p, 'hash', 'baishang_local_exec', { source_hash: { path: source } });
      const sha = String(h.value?.stdout ?? '').trim().split(/\s+/)[0];
      if (!h.ok || !/^[0-9a-f]{64}$/.test(sha)) return attention(sid, rec, p, h.ok ? { code: 'SOURCE_HASH_UNAVAILABLE', message: '无法读取素材，请确认路径。' } : h);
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
      p.data.baseline = baseline; save(sid, rec);
      const drift = await assertEditBaseline(exec, sid, rec, p);
      if (drift) return attention(sid, rec, p, drift, { retryable: false, note: '原任务保留；按当前设置制作请发起明确的新版本（newVersion=true）。' });
      const reviewDialogue = subtitles && !a.coverOnly && !a.subtitleOnly && !a.trim && !a.subtitleCues && !a.subtitleTracks && !a.subtitleFile && !a.subtitleFixes && !a.editing?.selection;
      const needsPlatformCopy=(a.platforms??[]).some(platform=>!content.platformCopy?.[platform]);
      const selectionGoal = a.selectionGoal ?? (reviewDialogue || materialCoverAnalysis || needsPlatformCopy ? '阅读当前素材全部转写并查看实际画面，保留原素材完整内容；按原话校对和语义分句，仅应用已确认纠正。按当前素材拟定缺少的封面主标题和副标题、选择实际帧，保留明确指定文案与保存样式；可见文字按已确认规则处理，不编造内容；有发布平台时按最终保留内容逐平台拟定独立标题与正文，填入 selectionPlan.platformCopy，保留用户明确文案。' : undefined);
      const renderRequest = { action: 'render', operationId: 'produce-' + digest([sid,p.id,task]), ownerEpoch: epoch, task, targets, content, source: { path: source, sha256: sha, ...(p.data.coverFrameSeconds != null ? {frameSeconds:p.data.coverFrameSeconds} : {}) }, ...(sourcePlan ? {sourcePlan} : {}), ...(p.data.sourceTracks ? {sourceTracks:p.data.sourceTracks} : {}), ...(p.data.redoOfVersion !== null ? { redoOfVersion: p.data.redoOfVersion } : {}), ...(draftRefs.length ? { draftRefs } : {}), ...(a.outputDirectory !== undefined ? { outputDirectory: a.outputDirectory } : {}), ...(a.asrLanguage !== undefined ? {asrLanguage:a.asrLanguage} : {}), ...(selectionGoal!==undefined?{selectionGoal}:{}), ...(reviewDialogue?{dialogueReview:true}:{}), ...(a.trim ? {clip:{startSeconds:a.trim.start_ms/1000,endSeconds:(a.trim.start_ms+a.trim.duration_ms)/1000}} : {}) };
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
  function adoptRender(p, v) {
    const arts = Array.isArray(v?.artifacts) ? v.artifacts : [];
    const absolute = path => path ? (isAbsolute(path) ? path : join(v.output_root, path)) : null;
    Object.assign(p.data, { version: v?.version ?? v?.work?.version ?? null, workId: v?.work_id ?? v?.work?.workId ?? null, output_root: v?.output_root ?? null,
      adoptedOutput:{task:{sessionId:v?.session_id??p.data.task?.sessionId,taskId:v?.task_id??p.data.task?.taskId},
        workId:v?.work_id??null,version:v?.version??null,operationId:v?.operation_id??null,
        requestSha256:v?.request_sha256??null,manifestSha256:v?.manifest_sha256??null},
      video: absolute((arts.find(x => x.kind === 'video' && /final/.test(String(x.role ?? ''))) ?? arts.find(x => x.kind === 'video'))?.path), cover: absolute(arts.find(x => x.kind === 'cover')?.path),
      manifestPath: absolute(v?.manifest_path ?? arts.find(x => /publish-manifest/.test(String(x.note ?? x.path ?? '')))?.path),
      checks: (v?.checks ?? []).map(c => `${c.name}:${c.status}`).join(' ') });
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
    const started = p.steps.findLast(s => s.state === 'STARTED' && ['render','revise'].includes(s.stage));
    const operationId = detail.snapshot?.operationId;
    if (list.value?.items && operationId !== (started?.operationId ?? started?.callId)) return null;
    const receipt = await recordedRender(exec, rec, card.latestVersion, card.workId);
    const files = det.value.files ?? [];
    if (list.value?.items && !receipt) return null;
    for (const s of p.steps) if (s.state === 'STARTED' && ['render', 'revise'].includes(s.stage)) s.state = 'APPLIED_VERIFIED';
    Object.assign(p.data, { version: card.latestVersion, workId: card.workId, output_root: det.value.output_root, video: files.find(f => f.kind === 'video')?.path ?? null, manifestPath: files.find(f => f.kind === 'publish-manifest')?.path ?? null });
    if (receipt) adoptRender(p, receipt);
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
  async function seedance(args,exec) {
    const sid=sidOf(exec),rec=records.get(sid);
    if(args.mode==='status'){
      if(Object.keys(args).some(k=>!['mode','characters'].includes(k)))return fail('SEEDANCE_STATUS_ARGUMENTS','状态查询只接受角色名称。','mode');
      const names=seedanceCharacters(args.characters,{directoryRead:true}),p=pipe(rec,'seedance-status',digest(names));save(sid,rec);
      const states=await characterStates(exec,sid,rec,p,names);if(!states.ok)return attention(sid,rec,p,states);
      finish(sid,rec,p,'DONE');return reply(p,states.unmatched.length?'已读取匹配角色的人设；部分查询名称未匹配，请按本地目录中的真实名称或已存别名核对，不能据此认定已命中角色不存在。':'已读取本地角色配置状态。',{scope:'LOCAL_CONFIGURATION_ONLY',providerVerified:false,characters:states.value,lookup:{status:names.length?(states.unmatched.length?(states.value.length?'PARTIAL':'NO_MATCH'):'MATCHED'):'DIRECTORY',unmatched:states.unmatched}});
    }
    if(args.mode==='postprocess'){
      if(Object.keys(args).some(k=>!['mode','jobId','expectedAttempt'].includes(k)))return fail('SEEDANCE_POSTPROCESS_ARGUMENTS','重新制作字幕封面只接受原 jobId 和 expectedAttempt。','mode');
      return retryPostprocess(args,exec,sid,rec);
    }
    if(args.jobPath){
      const p=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.jobPath===args.jobPath)??pipe(rec,'seedance','collect-'+digest(args.jobPath));
      p.data.jobPath=args.jobPath;save(sid,rec);return collect(exec,sid,rec,p,p.data);
    }
    const regeneration=regenerationCalls.get(sid);
    if(regeneration&&exec.callId!==regeneration.callId)throw bindingError('RUN_REPORT_BINDING_INVALID');
    const fields=['characters','prompt','dialogue','duration_seconds','topic','cover','platformCopy','model','resolution','ratio','generate_audio','presentation','references','task_type','output_format','watermark','return_last_frame'];
    const specification=a=>Object.fromEntries(fields.filter(k=>Object.hasOwn(a,k)).map(k=>[k,a[k]]));
    const spec=specification(args);let key=digest(spec);
    const refusedBeforeAdmission=p=>{
      const attempts=p.steps.filter(s=>s.stage==='execute');
      return attempts.length>0&&attempts.every(s=>s.state==='FAILED'&&s.code==='TASK_INTENT_UNCLEAR')
        &&!p.steps.some(s=>s.stage==='authorize');
    };
    const matches=Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'&&isDeepStrictEqual(specification(x.data.args??{}),spec));
    // JSON key order and later human messages do not make a new request.
    // Prefer any possibly dispatched original over an unsubmitted duplicate.
    let p=Object.keys(spec).length
      ?matches.find(x=>(x.data.submissionAttempted||x.steps.some(s=>s.stage==='execute'||s.stage==='authorize'))&&!refusedBeforeAdmission(x))??matches[0]
      :latest(rec,'seedance',x=>x.status!=='SUPERSEDED');
    if(originalCalls.has(sid)){p=rec.pipelines[originalCalls.get(sid).selected.pipelineId];originalCalls.get(sid).check(rec,p);}
    if(regeneration){p=rec.pipelines[regeneration.pipelineId];if(!p||p.data.args&& !isDeepStrictEqual(p.data.args,args))throw bindingError('RUN_REPORT_BINDING_INVALID');}
    while(p?.data?.supersededBy&&rec.pipelines?.[p.data.supersededBy])p=rec.pipelines[p.data.supersededBy];
    const humanSource=humanRequestSource(exec);
    const original=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.humanSource===humanSource);
    if(!regeneration&&original&&original!==p){
      if(!isDeepStrictEqual(specification(original.data.args??{}),spec))return {...fail('GENERATION_REQUEST_CHANGED','当前用户请求已有原生成流程；不能更换角色、时长、模型或提示词另做诊断生成。请按原流程处理已有错误。','taskSource'),pipeline:original.id};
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
    if(!p&&!carriedPlanWorkId&&args.mode!=='status'){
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
    if(p.status==='DONE')return reply(p,'原视频已生成并取回。',{video:p.data.video,jobPath:p.data.jobPath,...(p.data.postprocess?{postprocess:postprocessView(p)}:{})});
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
      // Only a recorded intent refusal before admission can revisit the same
      // prepared request. Unknown or dispatched attempts remain read-only.
      const intentRefused=refusedBeforeAdmission(p)&&mode==='generate'&&p.data.humanSource===humanSource;
      if(!intentRefused||!p.data.durableJobId)return collect(exec,sid,rec,p,p.data);
      const status=await step(exec,sid,rec,p,'status','ark_generation_status',{jobId:p.data.durableJobId});
      if(!status.ok)return attention(sid,rec,p,status);
      if(status.value?.durableJobId!==p.data.durableJobId)return attention(sid,rec,p,{code:'GENERATION_STATUS_INVALID',message:'原持久任务状态不匹配，未继续提交。'});
      if(status.value.phase!=='READY'||status.value.revision!==p.data.durableRevision)return collect(exec,sid,rec,p,p.data);
      // The original execute tool still revalidates intent, owner, frozen input,
      // durable admission and single-dispatch state; never clear past attempts.
    }
    if(!p.data.jobPath){
      let prepared;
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
        prepared=await step(exec,sid,rec,p,'prepare','ark_generation_prepare',{selection:seedanceSelection(a),topic:a.topic??'',...(a.cover===undefined?{}:{cover:a.cover}),...(a.platformCopy===undefined?{}:{platformCopy:a.platformCopy}),
          basePromptPath:'workspace:'+dir+'/prompt-v2.txt',dialoguePath:'workspace:'+dir+'/dialogue-draft.json'});
      }
      if(!prepared.ok)return attention(sid,rec,p,prepared);
      const error=rememberPreparation(p,prepared.value);if(error)return attention(sid,rec,p,error,{retryable:false});
      if(prepared.value.status!=='PREPARED_OFFLINE')return attention(sid,rec,p,{code:'PREPARE_INCOMPLETE',message:'原任务准备尚未完成。'});
      Object.assign(p.data,{preparationPath:prepared.value.preparation_path,jobPath:prepared.value.job_path,quoteCard:prepared.value.quote_card??null,
        // R69 / UR-30: the plan's adaptations (preparation receipt, C §4.1) for the run report's filled.adaptations.
        ...(Array.isArray(prepared.value.adaptations)&&prepared.value.adaptations.length?{preparationAdaptations:structuredClone(prepared.value.adaptations)}:{})});save(sid,rec);
    }
    // C11-2 (A3): the frozen job used the snapshot's plan and roles, or nothing is sent.
    if(!p.data.submissionAttempted&&!p.data.inputsVerifiedAt&&snapshotOf(rec,p)){
      const drift=await assertGenerationInputs(exec,sid,rec,p);
      if(drift)return attention(sid,rec,p,drift,{retryable:drift.retryable===true,note:'原准备保留，未提交生成、未付费；按当前设置生成请发起新的生成请求。'});
      p.data.inputsVerifiedAt=now();save(sid,rec);
    }
    if(mode==='quote'){finish(sid,rec,p,'QUOTED');return reply(p,'费用估算仅供参考；未知金额保持未知。本次未提交生成。',{quoteCard:p.data.quoteCard});}
    // C14-2 (owner 19 Oct 03:39, editing before payment): a card plan saved after this preparation started means this
    // preparation is not submitted. Checked on every attempt, right before the paid step; every failure sends nothing.
    {const refused=await preSubmitPlanCheck(exec,sid,rec,p);if(refused)return refused;}
    // Preparation is local and free. Check its exact frozen postprocessing
    // needs immediately before the first provider dispatch; recovery above never
    // comes back through this admission or creates another request.
    if(ctx.get?.('baishangReadiness')?.requirementsVersion===1){
      let requirements;
      try {
        const owner=currentOwner(),bindings=ctx.get('videoSettingsBindings');owner.assertCurrent();
        bindings.assertContentReadPath(resolve(config.workspace,p.data.jobPath));
        const frozen=readPreparationFile(config.workspace,p.data.jobPath,{json:true});
        if(frozen.sha256!==p.data.jobSha256||settingsHash(frozen.value)!==p.data.jobDigest)throw bindingError('SOURCE_CHANGED');
        const job=frozen.value,dialogue=job.locked_dialogue?readPreparationFile(dirname(frozen.sourcePath),job.locked_dialogue.path,{json:true}):null;
        if(dialogue&&dialogue.sha256!==job.locked_dialogue.sha256)throw bindingError('SOURCE_CHANGED');
        owner.assertCurrent();originalCalls.get(sid)?.check(rec,p);
        requirements=requiredGenerationCapabilities(job,dialogue?.value?.lines??[],snapshotOf(rec,p)?.edit);
      } catch(error){return attention(sid,rec,p,{code:error.code??'TASK_READINESS_UNVERIFIED',message:'原生成后处理输入未核实，未提交生成。'},{retryable:false});}
      const refused=await readinessGate(exec,sid,rec,p,{pipeline:'generation',snapshot:snapshotOf(rec,p),requirements});
      if(refused)return refused;
    }
    // T5 maps the existing execute tool to T1 submitOriginal and derives intent from the real user task.
    p.data.submissionAttempted=true;save(sid,rec);
    const submitted=await step(exec,sid,rec,p,'execute','ark_generation_execute',{jobPath:p.data.jobPath});
    if(!submitted.ok)return attention(sid,rec,p,submitted,{retryable:false});
    return collect(exec,sid,rec,p,p.data);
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
  async function preSubmitPlanCheck(exec, sid, rec, p) {
    const checkFailed = (code, message = '未能核对视频卡片里的生成方案；本次未提交生成、未付费。') =>
      attention(sid, rec, p, { code: /^[A-Z][A-Z0-9_]{2,63}$/.test(code ?? '') ? code : 'WORK_PLAN_CHECK_FAILED', field: 'generationPlan', message }, { retryable: true });
    if (p.data.planStale) return stalePlan(sid, rec, p, p.data.version);
    const works = planCheckService(), card = cardSourced(rec, p);
    if (!works) return card || planCheckSeen ? checkFailed('WORK_PLAN_CHECK_UNAVAILABLE', '视频卡片的方案核对暂不可用；本次未提交生成、未付费，稍后用同一请求再试。') : null;
    if (!p.data.durableJobId) return checkFailed('PREPARATION_PERSISTENCE_REQUIRED', '未取得原持久任务定位，无法核对视频卡片方案；本次未提交生成、未付费。');
    const caller = { sessionId: exec.agent?.session?.id ?? sid };
    let answer;
    try {
      answer = await bounded(exec, signal => works.assertPreparationPlanCurrent({ durableJobId: p.data.durableJobId,
        ...(typeof p.data.taskId === 'string' && typeof p.data.version === 'string' ? { taskId: p.data.taskId, version: p.data.version } : {}) }, caller, signal));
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
    // Provider: prepare reads 视频剪辑's config; go on only when the card names that same config (or both name none).
    const d=g.defaultProvider,c=plan.provider;
    if(c===null?d!==null:(!d||c.configId!==d.configId||(c.endpointId??null)!==(d.endpointId??null)||d.revision!==null&&c.revision!==d.revision))
      return stop('WORK_PLAN_PROVIDER_UNSUPPORTED','视频卡片方案的模型配置与视频剪辑当前的生成配置不同；本版本还不能按卡片里的其他配置生成。');
    out.characters=snapshot.roles.map(r=>r.name);
    if(c?.model)out.model=c.model;else delete out.model;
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
          return attention(sid, rec, p, { code: 'ASR_PREPARATION_UNKNOWN', message: `素材「${clip.name}」的转写准备在返回前中断，结果未知；已只读核对，未重复准备。` }, { retryable: false });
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
    if (p.status === 'DONE') return reply(p, '这个版本已经产出，不重复出片。', { version: p.data.version, video: p.data.video, manifestPath: p.data.manifestPath });
    // A preparation whose answer never came is read back first (never prepared again blind); other stops stay stopped.
    const pendingPrepare = ms.clips.some(c => !c.selection && p.steps.some(x => x.stage === 'source-prepare' && x.operationId === c.operationId && x.state === 'STARTED'));
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false && !pendingPrepare) return attention(sid, rec, p, p.data.lastError);
    if (ms.clips.some(c => !c.selection)) return prepareSources(exec, sid, rec, p, epoch);
    if (args.selectionPage) {
      const clip = ms.clips.find(c => c.operationId === args.selectionPage.operationId);
      if (!clip) return fail('SELECTION_SOURCE_UNKNOWN', 'selectionPage.operationId 须为 sources 中某个素材的 operationId。', 'selectionPage');
      const r = await step(exec, sid, rec, p, 'source-page', 'video_settings', { request: { action: 'readPreparation', ownerEpoch: epoch, task: base.task, operationId: clip.operationId, selectionOffset: args.selectionPage.offset } }, { source: clip.index });
      clearSingle(p);
      if (!r.ok) return attention(sid, rec, p, r, { retryable: true });
      const sel = r.value?.selection;
      if (!validPage(sel) || sel.operationId !== clip.operationId || sel.attemptId !== clip.selection.attemptId || sel.transcriptSha256 !== clip.selection.transcriptSha256)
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
    const request = { ...base, ...(platformCopy!==undefined?{content:{...base.content,platformCopy:structuredClone(platformCopy)}}:{}), operationId: ms.planOperationId, source: built.sourcePlan.clips[0].source, sourcePlan: built.sourcePlan, selectionSources: built.selectionSources };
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
        return reply(p,'已读取原任务结果；当前指令未授权制作字幕封面，原结果和处理记录保留。',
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
      SUBMISSION_UNCERTAIN:'原任务提交结果未知，Host仅核对原任务，不会重新付费提交。',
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
    const current=identity(human),lineage=pipelineLineage(p);
    if(!(p.data.humanSource===current&&newTaskIntent(human.rawText))
      &&!continuationIntent(human.rawText,lineage)&&!postprocessIntent(human.rawText))
      throw bindingError('PIPELINE_SOURCE_MISMATCH');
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
          ||sel.request?.operationId!==operationId||!isDeepStrictEqual(sel.request?.task,task))throw bindingError('SELECTION_PREPARATION_CHANGED');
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
        if(human.sessionId!==task.sessionId)throw bindingError('SELECTION_PREPARATION_CHANGED');
        if(pp.humanSource!==continuationHuman)p.steps.push({stage:'selection-continuation',state:'DONE',at:now(),
          operationId,attemptId:sel.attemptId,humanSource:continuationHuman,humanReference});
        Object.assign(pp,{state:'WAITING_SELECTION',operationId,error:null,canRetry:false,humanSource:continuationHuman,humanReference,
          selectionStopBinding:fullDigest(p.data.stop??null)});
        finish(sid,rec,p,'RUNNING');return selectionReply(p,sel);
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
  /** 「重新制作字幕封面」: only from POSTPROCESS_FAILED; the same operation from the same source. No Create, no queue entry. */
  async function retryPostprocess(args,exec,sid,rec){
    const candidates=Object.values(rec.pipelines??{}).filter(x=>x.kind==='seedance'&&x.data.postprocess&&(!args.jobId||x.data.durableJobId===args.jobId||x.data.taskId===args.jobId));
    const failedFirst=candidates.filter(x=>x.data.postprocess.state==='POSTPROCESS_FAILED').sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const p=failedFirst[0]??(args.jobId?candidates[0]:undefined);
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
          ||sel.request?.source?.sha256!==before.request.source.sha256)throw bindingError('SELECTION_PREPARATION_CHANGED');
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
  async function publishFlow(args, exec, { via, production, fresh = false } = {}) {
    const sid = sidOf(exec); const rec = records.get(sid);
    // Visibility / 定时 choices are checked first, before any lookup or call (C-6: a refusal makes no call at all).
    if (args.platforms?.length) { const c = validateChoices(args.publicationModes, [...new Set(args.platforms)]); if (c.error) return { status: 'NEEDS_INPUT', ...c }; }
    if (args.expectedPublishBinding !== undefined && !args.manifestPath) throw bindingError('PUBLISH_BINDING_PATH_REQUIRED');
    let manifestPath = args.manifestPath;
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
    const previous = rec.pipelines?.['publish:' + digest(manifestPath)];
    const expected = args.expectedPublishBinding ?? production?.data.publishBinding;
    if (previous) assertPublication(sid,previous,expected);
    else if (expected !== undefined) throw bindingError('PUBLISH_BINDING_MISSING');
    let initialHash;
    if (!previous) {
      try { initialHash=manifestDigest(manifestPath); }
      catch { throw bindingError('PUBLISH_MANIFEST_UNAVAILABLE'); }
    }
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
    p.status = 'RUNNING'; save(sid, rec);
    const st = pf => (p.data.platforms[pf] ??= { state: null, intentId: null, failures: {} });
    // A platform interrupted mid-call (STARTED, no result) may have uploaded or submitted: status-read only.
    // `interrupted` marks an unknown that came from our own crash (not a platform-reported unknown after a click).
    for (const s of unfinished(p, 'publish')) { s.state = 'UNKNOWN'; for (const pf of s.platforms ?? []) if (!DONE_STATES.test(String(st(pf).state))) { if (st(pf).state && RESUMABLE.test(st(pf).state)) continue; st(pf).state = 'UNKNOWN'; st(pf).interrupted = true; } }
    if(args.reupload===true){
      if(args.confirmationId){
        if(!p.data.reupload||p.data.card?.card_id!==args.confirmationId
          ||platforms.some(pf=>p.data.reupload.platforms[pf]?.state!=='CLOSED'))
          return fail('REUPLOAD_CONFIRMATION_MISMATCH','重传确认必须属于本次已核实的旧页收口。','confirmationId');
      }else{
        const resolution=args.intentResolution;
        if(!resolution||!Array.isArray(resolution.cleanupFacts)||!Array.isArray(resolution.repostDeletedPlatforms)
          ||resolution.repostDeletedPlatforms.length||resolution.cleanupFacts.length!==platforms.length
          ||Object.keys(resolution).some(k=>!['cleanupFacts','repostDeletedPlatforms'].includes(k))
          ||platforms.some(pf=>resolution.cleanupFacts.filter(f=>f?.platform===pf&&f.kind==='DRAFT_ABSENT').length!==1))
          return fail('REUPLOAD_CLEANUP_FACT_REQUIRED','需要本次各平台旧草稿已清理的真实用户说明；不能据“重新上传”猜测草稿缺失。','intentResolution');
        const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
        const resolved={cleanupFacts:resolution.cleanupFacts.map(f=>({...f,source:f.source??{humanMessageId:human.humanMessageId}})),repostDeletedPlatforms:[]};
        const requestSource=humanRequestSource(exec);
        if(p.data.reupload?.requestSource!==requestSource){
          if(p.data.reupload)(p.data.reuploadHistory??=[]).push(structuredClone(p.data.reupload));
          p.data.reupload={requestSource,resolution:resolved,platforms:{}};
        }else if(!sameIdentity(p.data.reupload.resolution,resolved))return fail('REUPLOAD_INPUT_CHANGED','同一次重传的草稿来源不能变化。','intentResolution');
        for(const pf of platforms){
          const state=st(pf),kept=p.data.reupload.platforms[pf];
          if(state.support||state.stuck||state.clicked||state.interrupted||MAYBE_SUBMITTED.test(String(state.state))||DONE_STATES.test(String(state.state))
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
          if(!closed.value?.proof?.persisted)throw bindingError('REUPLOAD_PROOF_MISSING');
          entry.state='CLOSED';entry.proof=structuredClone(closed.value.proof);
          state.state=null;state.looked=manifestPath;state.error=undefined;
          save(sid,rec);
        }
      }
    }
    // Look before the first write (FOLLOWUP-C-5): a platform the Host has no state for, on a manifest it did not just
    // render, may already have an intent (an upload on its page, a submit) from before a restart or from another path.
    // A read-only status check comes first; only a check that finds nothing allows a new direct publish.
    const lookedNow = new Set(), blind = new Set();
    if (!fresh) for (const pf of platforms) {
      const s = st(pf);
      if (s.state || s.intentId || s.looked === manifestPath) continue;
      const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath, platform: pf });
      // Cannot see the platform: do not write blind this time; report the error (the next call looks again).
      if (!r.ok) { blind.add(pf); s.error = { code: r.code, message: r.message }; continue; }
      s.looked = manifestPath; s.error = undefined; lookedNow.add(pf);
      const v = r.value ?? {};
      if (/^NOT_SUBMITTED$/.test(String(v.state ?? '')) && !uncertainStatusRead(v) && !v.intent_id && !(v.management_rows > 0) && !v.management_row) continue;
      takePlatform(s, v, true);
    }
    // A support stop can only be lifted by the App's separate human-confirmed path.
    // Refresh its durable row before deciding; the pipeline never clears the PB09 hold.
    for (const pf of platforms) {
      const s = st(pf);
      if (!s.support) continue;
      const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', {
        manifestPath: s.manifestPath ?? manifestPath, platform: pf, ...(s.intentId ? { intentId: s.intentId } : {}) });
      if (r.ok) takeRows(r.value, [pf], st, false, true);
    }
    const direct = [], resumes = [], reads = [];
    for (const pf of platforms) {
      const s = st(pf);
      if (blind.has(pf)) continue;
      if (DONE_STATES.test(String(s.state))) continue;
      if (lookedNow.has(pf) && MAYBE_SUBMITTED.test(String(s.state))) continue; // just read: nothing more to do now
      if (MAYBE_SUBMITTED.test(String(s.state))) reads.push(pf);
      else if (s.stuck || s.support) continue; // same failure twice, or PB-09 says NEEDS_SUPPORT: report, never retry
      else if (RESUMABLE.test(String(s.state)) && s.intentId) resumes.push(pf);
      else direct.push(pf);
    }
    let card = null, login = null;
    for (const pf of reads) {
      const s = st(pf);
      const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath: s.manifestPath ?? manifestPath, platform: pf, ...(s.intentId ? { intentId: s.intentId } : {}) });
      if (!r.ok) continue;
      // A negative status lookup cannot prove an interrupted write never reached the platform.
      const v = r.value ?? {};
      if (s.interrupted && /^NOT_SUBMITTED$/.test(String(v.state ?? ''))) continue;
      takePlatform(s, v, true);
      if (!MAYBE_SUBMITTED.test(String(s.state))) s.interrupted = false;
    }
    for (const pf of resumes) {
      const sArgs = { manifestPath: st(pf).manifestPath ?? manifestPath, platform: pf, intentId: st(pf).intentId, ...(args.confirmationId ? { confirmationId: args.confirmationId } : {}) };
      const r = await stepPublish(exec, sid, rec, p, 'publish', 'platform_publish_resume_compose', sArgs, [pf]);
      if (isCard(r.value)) { card = r.value.card ?? r.value.publish_task?.card ?? card; if (card?.card_id) p.data.card = { card_id: card.card_id, platforms: card.platforms ?? [pf] }; takeRows(r.value, platforms, st, true); continue; }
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
    if (direct.length) {
      // With a visibility/定时 choice the call goes with the manifest that holds the frozen modes, and asserts exactly
      // those modes for exactly the platforms of this call (v0.3 §2.1: the tool argument never overrides the manifest).
      const mp = prep?.path ?? manifestPath;
      const modes = prep?.path ? Object.fromEntries(direct.map(pf => [pf, modeOf(prep.manifest, pf)])) : undefined;
      const reupload=p.data.reupload&&direct.some(pf=>p.data.reupload.platforms[pf]?.state==='CLOSED');
      const dArgs = { manifestPath: mp, platforms: direct, ...(modes ? { publicationModes: modes } : {}), ...(args.confirmationId ? { confirmationId: args.confirmationId } : {}), ...(args.planApproval ? { planApproval: true } : {}), ...(p.data.taskIntentId ? { taskIntentId: p.data.taskIntentId } : {}),...(reupload?{intentResolution:p.data.reupload.resolution}:{}) };
      for (const pf of direct) st(pf).manifestPath = mp;
      const r = await stepPublish(exec, sid, rec, p, 'publish', 'platform_publish_direct', dArgs, direct);
      const task = r.value?.publish_task;
      if (task?.task_id) p.data.taskIntentId = task.task_id;
      if (isCard(r.value)) { card = r.value.card ?? task?.card ?? { pending: true }; if (card.card_id ?? card.cardId) p.data.card = { card_id: card.card_id ?? card.cardId, platforms: card.platforms ?? direct }; takeRows(r.value, platforms, st, true); }
      else if (!r.ok) for (const pf of direct) noteFailure(st(pf), r);
      else {
        p.data.taskIntentId = task?.task_id ?? r.value.task_intent_id ?? r.value.task_id ?? p.data.taskIntentId;
        // ALREADY_SUBMITTED / NEEDS_SUPPORT (v0.3 §3) arrive here as normal results: the rows say read only or stop.
        if (!takeRows(r.value, platforms, st)) {
          // A whole-call answer without rows still decides for every platform of this call (fail closed).
          if (r.value?.status === 'ALREADY_SUBMITTED') for (const pf of direct) takePlatform(st(pf), { state: 'UNKNOWN_AFTER_SUBMIT', may_have_submitted: true, next: 'STATUS_READ_ONLY' });
          else if (r.value?.status === 'NEEDS_SUPPORT') for (const pf of direct) takePlatform(st(pf), { next: 'NEEDS_SUPPORT', error: r.value.error });
          else for (const [pf, v] of Object.entries(r.value.platforms ?? r.value.results ?? {})) if (platforms.includes(pf)) takePlatform(st(pf), v);
        }
      }
    }
    // resumes_automatically is false until PB-09: today the agent calls publish again after the user logs in.
    for (const pf of platforms) if (/LOGIN/.test(String(st(pf).state))) login = { status: 'LOGIN_REQUIRED', platform: pf, resumes_automatically: false, message: `${PF_CN[pf]}需要重新登录；登录后再调用 publish 即在原页继续，不会重新上传。` };
    save(sid, rec);
    const result=publishResult(sid, rec, p, platforms, { card, login, via });
    if (production && result.publishBinding.status==='VERIFIED') { production.data.publishBinding=result.publishBinding.revision; save(sid,rec); }
    return result;
  }
  const isCard = v => v?.status === 'CONFIRMATION_REQUIRED' || v?.publish_task?.overall === 'NEEDS_CONFIRMATION';
  /** PB-09 (v0.3 §3): the tool carries `publish_task`; its per-platform rows are the state. Returns false without one. */
  function takeRows(v, platforms, st, onlyFinal = false, readOnly = false) {
    const rows = v?.publish_task?.platforms;
    if (!rows || typeof rows !== 'object') return false;
    for (const [pf, row] of Object.entries(rows)) {
      if (!platforms.includes(pf) && !row?.may_have_submitted) continue;
      if (onlyFinal && !row?.may_have_submitted && row?.next !== 'NEEDS_SUPPORT') continue; // a card keeps the others open
      const s = st(pf);
      if (readOnly && s.support && row?.may_have_submitted === false
        && ['NEW_CARD', 'CONTINUE', 'RESUME'].includes(row.next)) {
        s.support = false; s.stuck = false; s.failures = {};
      }
      takePlatform(s, readOnly && uncertainStatusRead(v) && !DONE_STATES.test(String(row.state))
        ? { ...row, state: 'UNKNOWN_AFTER_SUBMIT', next: 'STATUS_READ_ONLY' } : row, readOnly);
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
  async function recordedRender(exec, rec, version, workId) {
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
  async function selectCard(exec, sid, rec, p, epoch, value, task = rec.identity) {
    const rows = value?.items ?? value?.cards ?? [];
    const wantedTask = task?.taskId ?? rec.identity?.taskId, wantedSession = task?.sessionId ?? exec.agent?.session?.id;
    const matches = [];
    for (const row of rows) {
      if (row.taskId) { if (row.taskId === wantedTask) matches.push(row); continue; }
      if (!wantedTask || row.sourceSessionId !== wantedSession) continue;
      const version = row.availableVersion ?? row.currentVersion;
      if (!Number.isSafeInteger(version)) continue;
      const detail = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'detail', ownerEpoch: epoch, workId: row.workId, version } });
      const work = detail.value?.work, id = work?.snapshot?.task?.taskId ?? work?.record?.task_id;
      if (detail.ok && id === wantedTask) matches.push({ ...row, latestVersion: version, detail: work });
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
  function takePlatform(s, v, readOnly = false) {
    if (!v || typeof v !== 'object') return;
    let state = String(v.state ?? v.status ?? '');
    if (readOnly && uncertainStatusRead(v) && !DONE_STATES.test(state)) state = 'UNKNOWN_AFTER_SUBMIT';
    // PB-09 (v0.3 §3, §4.8): NEEDS_SUPPORT stops the platform for good on the Host side too; a row that may have
    // submitted, or says STATUS_READ_ONLY, is read only whatever its state word.
    if (v.next === 'NEEDS_SUPPORT' || state === 'NEEDS_SUPPORT') {
      s.support = true; s.stuck = true; if (state && state !== 'NEEDS_SUPPORT') s.state = state;
      s.error = { code: v.error?.code ?? 'PUBLISH_TASK_NEEDS_SUPPORT', message: v.error?.message ?? '同一错误已出现两次，平台已停止；请用户联系客服处理。' };
      return;
    }
    if ((v.may_have_submitted === true || v.next === 'STATUS_READ_ONLY') && !DONE_STATES.test(state) && !MAYBE_SUBMITTED.test(state)) state = 'UNKNOWN_AFTER_SUBMIT';
    if (v.next) s.toolNext = v.next;
    // PB-09 may close its own pre-call claim after a native, definitive no-click
    // refusal. A missing management row or a different intent is never that proof.
    if (s.clicked && state === 'FAILED_NO_WRITE') {
      if (v.external_effect === 'NOT_APPLIED' && v.may_have_submitted === false &&
          s.intentId && (v.intent_id ?? v.intentId) === s.intentId) s.clicked = false;
      else {
        s.state = 'UNKNOWN_AFTER_SUBMIT';
        s.error = { code: 'PUBLISH_OUTCOME_UNKNOWN', message: '原提交结果尚未核实；当前未提交信息不属于原尝试，继续只读核实。' };
        return;
      }
    }
    // A click the platform itself reported as unknown stays unknown for the Host for good: even if the management
    // page later shows nothing, the Host never clicks again (the user decides after checking the platform).
    if (!readOnly && MAYBE_SUBMITTED.test(state)) s.clicked = true;
    if (readOnly && s.clicked && /^(NOT_SUBMITTED|NO_VISIBLE_REMOTE_RESULT|MANAGEMENT_INSPECTED|BOUND_COMPOSE_INSPECTED)$/.test(state)) {
      s.state = 'UNKNOWN_AFTER_SUBMIT'; s.intentId = v.intent_id ?? v.intentId ?? s.intentId;
      s.error = { code: 'PUBLISH_OUTCOME_UNKNOWN', message: '已点击发布但管理页暂未找到这条作品；为避免重复发布不会再次点击，请用户在平台确认后再决定。' };
      return;
    }
    if (readOnly && /NOT_SUBMITTED/.test(state) && !s.state) return;
    if (state) s.state = /NOT_FOUND_IN_MANAGEMENT/.test(state) ? 'REMOVED' : state;
    s.intentId = v.intent_id ?? v.intentId ?? s.intentId;
    s.message = v.message ?? v.note ?? undefined;
    s.error = v.error?.code ? { code: v.error.code, message: v.message ?? v.error.message } : undefined;
    if (!readOnly && /FAILED/.test(state)) noteFailure(s, { code: v.error?.code ?? 'PUBLISH_FAILED', message: v.message });
  }
  function noteFailure(s, r) {
    s.failures ??= {}; const k = r.code ?? 'PUBLISH_FAILED';
    s.failures[k] = (s.failures[k] ?? 0) + 1;
    s.error = { code: k, message: r.message };
    // PB09 owns the platform error threshold and its human-confirmed lift.
    // This diagnostic counter must not create a second, unliftable support hold.
    if (s.state !== 'FAILED_NO_WRITE' && !MAYBE_SUBMITTED.test(String(s.state)) && !RESUMABLE.test(String(s.state))) s.state = 'FAILED';
  }
  /**
   * INTERFACE-PB09-AG01 §3/§4 state for a platform, from today's build-31 states (mapping in
   * dev-c/phase3/INTERFACE-PB09-AG01-CHANGES.md). The raw platform state is kept as `platform_state`.
   */
  function ifaceState(raw, s) {
    if (raw === 'FAILED_NO_WRITE' || raw === 'PREFLIGHT') return raw; // PB-09 states pass through
    if (/^(PUBLISHED|PUBLISHED_VERIFIED|VERIFIED)$/.test(raw)) return 'VERIFIED';
    if (DONE_STATES.test(raw) || raw === 'REMOVED') return 'SUBMITTED';
    if (raw === 'SUBMIT_CLICKED') return 'SUBMIT_CLICKED';
    if (MAYBE_SUBMITTED.test(raw)) return 'UNKNOWN_AFTER_SUBMIT';
    if (/^(UPLOADED|COVERS_APPLIED|FORM_FILLED)$/.test(raw)) return raw;
    if (/^(FILE_BOUND|FILE_SELECTED|UPLOADING)$/.test(raw)) return 'FILE_SELECTED';
    if (/LOGIN/.test(raw) || /FAILED/.test(raw) || s.stuck) return s.intentId ? 'FILE_SELECTED' : (/FAILED/.test(raw) || s.stuck ? 'FAILED_NO_WRITE' : 'PREFLIGHT');
    return 'PREFLIGHT';
  }
  function publishResult(sid, rec, p, platforms, { card, login, via }) {
    const out = {};
    for (const pf of platforms) {
      const s = p.data.platforms[pf] ?? {};
      const raw = String(s.state ?? 'NOT_STARTED');
      const may = MAYBE_SUBMITTED.test(raw) || DONE_STATES.test(raw);
      const next = DONE_STATES.test(raw) ? 'NONE' : MAYBE_SUBMITTED.test(raw) ? 'STATUS_READ_ONLY' : (s.support || s.stuck) ? 'NEEDS_SUPPORT' : /LOGIN/.test(raw) ? 'USER_LOGIN' : RESUMABLE.test(raw) ? 'RESUME' : /FAILED/.test(raw) ? (s.toolNext === 'NEW_CARD' ? 'NEW_CARD' : 'FIX_INPUT') : card ? 'CONFIRM_CARD' : 'CONTINUE';
      out[pf] = { state: ifaceState(raw, s), platform_state: raw, may_have_submitted: may, publication: /UNDER_REVIEW|SUBMITTED/.test(raw) ? 'UNDER_REVIEW' : /PUBLISHED|VERIFIED/.test(raw) ? 'PUBLISHED' : raw === 'REMOVED' ? 'REMOVED' : may ? 'UNKNOWN' : 'NOT_SUBMITTED', next,
        ...(s.error ? { error: { code: s.error.code, message: String(s.error.message ?? '').slice(0, 120), retryable: !may && !s.stuck } } : {}) };
    }
    const vals = Object.values(out);
    const overall = card ? 'NEEDS_CONFIRMATION' : login ? 'NEEDS_LOGIN' : vals.every(x => x.next === 'NONE') ? 'DONE' : vals.some(x => x.next === 'CONTINUE' || x.next === 'RESUME') ? 'RUNNING' : 'NEEDS_ATTENTION';
    finish(sid, rec, p, overall === 'DONE' ? 'DONE' : overall);
    const res = { schema_version: 'huizuo-publish-task.v1', task_id: p.data.taskIntentId ?? null, overall, manifestPath: p.data.manifestPath, platforms: out };
    if (card) res.card = typeof card === 'object' ? { card_id: card.card_id ?? card.cardId ?? null, platforms: card.platforms ?? platforms } : card;
    if (login) res.login = login;
    res.next = overall === 'NEEDS_CONFIRMATION' ? '请等待用户在当前对话中确认发布，或由 Host 核验有效的记住授权；取消或撤销后停止。不得代替用户确认。'
      : overall === 'NEEDS_LOGIN' ? login.message
      : overall === 'DONE' ? '各平台已提交/已发布；需要核验时用 task_status(refresh)。不要重复提交。'
      : Object.values(out).some(x => x.next === 'NEEDS_SUPPORT') ? `${platforms.filter(pf => out[pf].next === 'NEEDS_SUPPORT').map(pf => PF_CN[pf] ?? pf).join('、')}同一错误已出现两次，已停止：不再重试，请如实告诉用户并请其联系客服。其他平台按各自 next 处理（STATUS_READ_ONLY 只读核验，不重复提交）。`
      : '按各平台 next 处理：STATUS_READ_ONLY 只读核验，不重复提交；NEW_CARD/FIX_INPUT 如实告诉用户。';
    res.publishBinding=publicationBinding(sid,rec,p);
    if (via) res.via = via;
    return res;
  }

  // ------------------------------------------------------------------ task_status
  async function taskStatus(args, exec) {
    const sid = sidOf(exec); const rec = records.get(sid);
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
        return {schema_version:'huizuo-task-status.v1',pipelineStatus:{id:pipeline.id,status:pipeline.status,stage:pipeline.stage,
          kind:pipeline.kind,...(execution?{execution}:{}),jobId:null,localJobId:pipeline.data.task?.taskId??pipeline.data.taskId??null,
          version:pipeline.data.version??null,manifestPath:pipeline.data.manifestPath??null,error:pipeline.data.lastError??null},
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
      const original=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.durableJobId===jobId&&x.data.postprocess);
      if(original)generationStatus.postprocess=postprocessView(original);
      finish(sid,rec,p,'DONE');
      return {schema_version:'huizuo-task-status.v1',generationStatus,...(capacityWaitMessage(generationStatus)?{message:capacityWaitMessage(generationStatus)}:{}),note:'只读原任务持久状态；未准备、确认、提交、重试或查询供应商。'};
    }
    const summaries = () => Object.values(rec.pipelines ?? {}).filter(x => x.kind !== 'lookup').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).slice(-6)
      .map(x => ({ id: x.id, kind: x.kind, status: x.status, stage: x.stage, ...(x.kind === 'produce' ? { version: x.data.version ?? null, manifestPath: x.data.manifestPath ?? null, ...(x.data.trim ? { trim: x.data.trim } : {}) } : {}),
        ...(x.kind === 'seedance' ? { jobId: x.data.durableJobId ?? null, jobPath: x.data.jobPath ?? null, video: x.data.video ?? null, ...(x.data.postprocess ? { postprocess: postprocessView(x) } : {}) } : {}),
        ...(x.kind === 'publish' ? { manifestPath:x.data.manifestPath ?? null, publishBinding:publicationBinding(sid,rec,x), platforms: Object.fromEntries(Object.entries(x.data.platforms ?? {}).map(([pf, s]) => [pf, s.state])) } : {}) }));
    const reads = {};
    const refreshRequested=args.refresh || args.manifestPath || args.platforms?.length || args.expectedPublishBinding!==undefined;
    if (refreshRequested && !args.manifestPath) throw bindingError('PUBLISH_BINDING_PATH_REQUIRED');
    const bound=args.manifestPath ? rec.pipelines?.['publish:'+digest(args.manifestPath)] : null;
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
      // Validate the whole requested set before the first lower-level call.
      if (!pfs.length || pfs.some(pf=>!p.data.platforms[pf]?.intentId)) throw bindingError('PUBLISH_ORIGINAL_INTENT_MISSING');
      for (const pf of pfs) {
        const s = p.data.platforms[pf];
        const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath: s.manifestPath ?? manifestPath, platform: pf, intentId: s.intentId }, {manualOriginalRead:true});
        if (r.ok) { if (!takeRows(r.value, [pf], key => p.data.platforms[key], false, true)) takePlatform(s, r.value, true); reads[pf] = { state: s.state ?? r.value.state ?? r.value.status ?? null, management: r.value.management_row?.status ?? null, original_page: r.value.original_page ?? null }; }
        else reads[pf] = { error: r.code ?? 'PLATFORM_STATUS_READ_FAILED' };
        if (r.ok) s.looked = manifestPath;
      }
      save(sid, rec);
    }
    const taskReport=taskReportFor(rec,exec.agent?.session?.id);
    return { schema_version: 'huizuo-task-status.v1', task: { taskId: rec.identity?.taskId ?? null, work: rec.identity?.displayId ?? rec.identity?.workId ?? null, latestVersion: rec.identity?.latestVersion ?? null }, pipelines: summaries(), ...(taskReport?{taskReport}:{}), ...(existing ? { existing_work: existing } : {}), ...(Object.keys(reads).length ? { platform_reads: reads } : {}), note: '只读结果；不会上传、提交或付费。' };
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
  function producedOf(p) { return { version: p.data.version, video: p.data.video, cover: p.data.cover, ...(p.data.adoptedOutput ? { adoptedOutput: structuredClone(p.data.adoptedOutput) } : {}) }; }
  function reply(p, message, data = {}) { return { pipeline: p.id, status: p.status, message, ...(p.data.adoptedOutput?{adoptedOutput:structuredClone(p.data.adoptedOutput)}:{}), ...(p.data.durableJobId?{jobId:p.data.durableJobId,...(p.data.taskId?{localJobId:p.data.taskId}:{})}:{}), ...data }; }
  function fail(code, message, field) { return { status: 'NEEDS_INPUT', error: { code, message, field, expected:message, hint:'只修正指出的输入字段；不重试已提交任务。', retryable: true } }; }
  function attention(sid, rec, p, r, { retryable, note } = {}) {
    const { diagnostics, ...context } = errorContext(r, r.diagnostics);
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
    if (p.kind === 'produce' && r.code === 'SELECTION_CROSSES_WORD' && context.execution?.state === 'NOT_STARTED'
      && context.field && context.expected && context.hint && !unfinished(p,'render').length && p.data.selectionContext) {
      const error={code:r.code,message:r.message,...context,retryable:true};
      finish(sid,rec,p,'NEEDS_INPUT',{lastError:error});
      return {pipeline:p.id,status:'NEEDS_INPUT',stage:p.stage,error,next:context.hint};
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
    const next = missingCoverTitle
      ? '当前素材分析尚未提供可用封面主标题。保留原素材、原任务和已保存封面格式，由原分析流程产生标题后再按受支持的原任务恢复方式处理；不要求用户补标题，不关闭封面或换参盲重试。'
      : ingestHint
      ? ingestHint
      : r.code === 'MEMBERSHIP_INSUFFICIENT_BALANCE' ? '会员余额不足：如实告诉用户充值后再继续；本轮不要再提交其他付费生成。'
      : r.code === 'OUTCOME_UNKNOWN' || /UNCERTAIN|UNKNOWN/.test(String(r.code)) ? '结果未知：只读核对，不要重复执行或付费；如实告诉用户。'
      : r.code === 'FONT_MISSING_GLYPHS' ? '向用户说明缺失字形和已核验的替代字体；明确选择后，字幕传subtitleFontId，封面在相应草稿的title.fontId或subtitle.fontId应用返回的fontId，再生成新版；保留原文，不重放原失败操作。'
      : r.code === 'CHARACTER_NOT_FOUND' ? '该查询名称未匹配：先读取本会员角色目录，核对真实名称或已保存别名；不要据此要求新增、改名或替换原角色。'
      : r.code === 'ASR_TIMESTAMPS_INVALID' ? '语音识别时间戳校验失败。保留原素材、人设、选段及字幕要求，核对原任务已有记录并交技术处理；不要求用户关闭字幕、补确认或盲重试。'
      : r.code === 'CREATE_REJECTED' ? '保留原请求和全部要求，核对本次已保存证据并交技术处理；具体原因未知时如实说明。不要求用户猜测改稿、降规格、另付费重提或换任务，不自动重新提交。'
      : r.code === 'REFERENCE_DURATION_UNSUPPORTED' ? '实际引用音视频中已有的可信时长超出当前模型的单段或合计范围；本地检查已停止原请求。保留角色、素材和原任务，不静默裁剪或删掉声音，不换编号重试；按用户选择修正后作为明确的新请求处理。'
      : r.code === 'GENERATION_PLAN_NOT_READY' && diagnostics?.reasons?.includes('CHARACTER_CREDENTIAL_CHANGED') ? '角色仍绑定此配置的另一凭据版本；已保留角色和素材。先核实当前凭据账户与原素材归属，再由用户明确选择如何更新绑定；不能自动改写、删建角色或把目录已配置当成可生成。不要反复报价或改规格。'
      : r.code === 'GENERATION_PLAN_NOT_READY' ? '保留原角色、规格和创意，核对首次请求的实际解析结果与能力契约；不把本地 ready 当作供应商验证，不让用户改需求、重建或重复授权来绕过。未核验的供应商结果、账单和会员扣费保持未知。'
      : '把原因如实告诉用户；仅在明确原因和受支持的恢复方式后沿原任务继续，不盲重试。';
    const mustStop = explicitProducerFailure || ingestHint || r.code === 'MEMBERSHIP_INSUFFICIENT_BALANCE' || /UNCERTAIN|UNKNOWN/.test(String(r.code));
    const error = { ...(missingCoverTitle ? { field: 'title', expected: '来自当前素材分析的非空封面主标题' } : {}), ...(p.kind.startsWith('seedance') && SEEDANCE_ERROR_FIELDS[r.code] ? {field:r.field??SEEDANCE_ERROR_FIELDS[r.code],...(Number.isSafeInteger(r.line)?{line:r.line}:{})} : {}), code: r.code ?? 'UNKNOWN', message: String(r.message ?? '').slice(0, 300), ...context,
      hint: next, retryable: mustStop ? false : (retryable ?? false) };
    finish(sid, rec, p, 'NEEDS_ATTENTION', { lastError: { ...error, ...(diagnostics ? { diagnostics } : {}) } });
    return { ...(explicitProducerFailure ? { ok: false } : {}), pipeline: p.id, status: 'NEEDS_ATTENTION', stage: p.stage, error, ...(p.data.problemReceipt?{problemReceipt:structuredClone(p.data.problemReceipt)}:{}), ...(p.kind==='seedance'&&p.data.durableJobId?{jobId:p.data.durableJobId,...(p.data.taskId?{localJobId:p.data.taskId}:{})}:{}), ...(diagnostics ? { diagnostics } : {}), ...(note ? { note } : {}), next };
  }
  function attentionUnknown(sid, rec, p, stage, label = stage) {
    // Journal stage is not its display label. An error code/end alone cannot
    // distinguish a real reply from a caught rejection in older records.
    const recorded = p.steps.findLast(s => s.stage === stage && s.state === 'STARTED');
    const outcome = recorded?.toolOutcome === 'RETURNED' ? '已返回'
      : recorded?.toolOutcome === 'REJECTED' ? '在返回前中断' : '返回情况未确认';
    const code = recorded?.end && typeof recorded.code === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(recorded.code)
      ? `，已记录错误 ${recorded.code}` : '';
    const message = `上次${label}${outcome}${code}，原操作执行结果仍未知；已只读核对，未重复执行。`;
    return attention(sid, rec, p, { code: 'OUTCOME_UNKNOWN', message, execution: { state: 'UNKNOWN' } }, { retryable: false });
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
      ||resume.attemptId!==undefined&&resume.attemptId!==clip?.selection?.attemptId
      ||!continuationIntent(human.rawText,pipelineLineage(p)))return false;
    executionOf(rec,p);
    return true; // Native page/plan, snapshot, source, stop and consumption checks remain below.
  }

  // Inspect the authenticated human before any record save, preparation or downstream dispatch.
  function continuationAdmission(name,args, exec, rec) {
    if(originalCalls.has(sidOf(exec)))return null; // existing exact original-run binding remains authoritative
    // Keep original queries available; collect() separately admits postprocessing before any local preparation.
    if(name==='seedance_generate'&&(args.mode==='status'||args.jobPath))return null;
    const sessionAuthority=createArkSessionAuthority(ctx,config.workspace);
    const human=readArkTaskSource(exec,sessionAuthority,{resolveContinuation:false});
    const resume=args.selectionPlan??args.selectionPage??args.selectionFrames;
    const p=resume?multiSelection(rec,resume.operationId)
      ??latest(rec,'produce',p=>p.data.selectionContext?.operationId===resume.operationId)
      ??latest(rec,'seedance',p=>p.data.selectionContext?.operationId===resume.operationId):latest(rec,name==='seedance_generate'?'seedance':'produce');
    const reject=()=>fail('PIPELINE_SOURCE_MISMATCH','当前指令不能授权新制作参数或执行；保留原任务，可用task_status只读核对。','selectionPlan');
    // A verified card recovery binds this exact human; keep its existing page/plan checks.
    const bound=p?.data?.postprocess?.humanReference;
    if(resume&&p?.kind==='seedance'&&p.data.postprocess.state==='WAITING_SELECTION'
      &&bound?.sessionId===human.sessionId&&bound.humanMessageId===human.humanMessageId&&bound.contentSha256===human.contentSha256)return null;
    // Local recovery of an existing delivered generation never authorizes another paid generation.
    if(name==='seedance_generate'&&args.mode==='postprocess'&&postprocessIntent(human.rawText))return null;
    const stopped=Object.values(rec.pipelines??{}).find(item=>item.data?.stop?.requestedAt&&item.data.humanSource===humanRequestSource(exec));
    if(!continuationMessage(human.rawText)&&stopped&&executionOf(rec,stopped))throw Object.assign(new Error('TASK_STOPPED'),{code:'TASK_STOPPED'});
    if(newTaskIntent(human.rawText,{tool:name,readGenerationIntent:()=>{
      const intent=readArkTaskIntent(exec,sessionAuthority);
      return ['sessionId','humanMessageId','contentSha256'].every(key=>intent.source?.[key]===human[key])?intent:null;
    }}))return null;
    if(!continuationMessage(human.rawText))return reject();
    if(!p||!continuationIntent(human.rawText,pipelineLineage(p)))return reject();
    if(resume){
      if(p.data.multiSource&&!multiContinuation(exec,rec,p,resume))return reject();
      return null;
    }
    if(!sameIdentity(args,p.data.args))return reject();
    executionOf(rec,p);
    if(p.status==='DONE')return reply(p,'原任务已有结果，未重复制作或发布。',{sameTask:'REPORT_EXISTING',version:p.data.version,video:p.data.video});
    return reply(p,'保留原任务与已记录状态，未新建或重复执行；可用task_status核对原进度。',{sameTask:'WAIT_ORIGINAL'});
  }

  const impl = { produce_video: produceVideo, seedance_generate: seedance, publish: publishFlow, task_status: taskStatus };
  for (const [name, def] of Object.entries(TOOL_DEFS)) {
    const definition={ name, description: def.description, parameters: def.parameters, output,
      async execute(args, exec) {
        registerTaskControl();
        const sid = sidOf(exec);
        const readOnly=name==='task_status';
        if (!readOnly&&active.has(sid)) return { status: 'NEEDS_ATTENTION', error: { code: 'PIPELINE_BUSY', message: '本任务流程仍在运行，可查询原任务状态；请等待原写入完成。', retryable: false } };
        if(!readOnly){
          active.add(sid);
          const controller=new AbortController();
          exec={...exec,signal:exec.signal?AbortSignal.any([exec.signal,controller.signal]):controller.signal};
          let finish;const done=new Promise(resolve=>{finish=resolve;});
          activeCalls.set(sid,{exec,controller,executionKey:null,done,finish});
        }
        try {
          exec.signal?.throwIfAborted();
          const rec = records.get(sid);
          const original=originalCalls.get(sid);
          if(original){if(exec.callId!==original.callId||name!==original.selected.name||!isDeepStrictEqual(args,original.selected.args))throw Object.assign(new Error('ORIGINAL_RUN_CHANGED'),{code:'ORIGINAL_RUN_CHANGED'});original.check(rec);}
          const regeneration=regenerationCalls.get(sid);
          const ownRegeneration=regeneration&&name==='seedance_generate'&&exec.callId===regeneration.callId;
          if((name==='produce_video'||name==='seedance_generate')&&!ownRegeneration){const held=continuationAdmission(name,args??{},exec,rec);if(held)return held;}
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
        } catch (e) { return { ...(e?.code === 'TASK_RECORD_UNAVAILABLE' ? { ok: false } : {}), status: 'NEEDS_ATTENTION', error: { code: e?.code ?? 'PIPELINE_INTERNAL', ...(SEEDANCE_ERROR_FIELDS[e?.code] ? {field:e.field??SEEDANCE_ERROR_FIELDS[e.code],...(Number.isSafeInteger(e.line)?{line:e.line}:{}),...(e.field ? {stage:'prepare-input'} : {})} : {}), message: String(e?.message ?? e).slice(0, 200), ...(typeof e?.expected==='string'?{expected:e.expected,hint:e.hint}:{}), retryable: e?.retryable===true && typeof e?.expected==='string' } }; }
        finally { if(!readOnly){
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
