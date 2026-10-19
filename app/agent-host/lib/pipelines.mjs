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
import { matchCharacterSelector } from "../../input/packages/dsh-character-settings/lib/role-store.js";
import { characterPersona, createArkSessionAuthority, readArkTaskSource } from "../../input/packages/dsh-ark-generation/lib/tools.js";
import { compileSeedanceInput, seedanceCharacters, seedanceSelection, SEEDANCE_ERROR_FIELDS } from './seedance-input.mjs';
import { applyResult } from './task-record.mjs';
import { localExecutionFailure, errorContext, INGEST_HINTS } from './tool-errors.mjs';
import { validateGenerationStatus } from '../../input/packages/dsh-delivery-results/lib/generation-status.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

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
const PLATFORMS = ['douyin', 'wechat_channels', 'kuaishou'];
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
export const TOOL_DEFS = {
  produce_video: {
    description: '剪辑/字幕/封面一步完成（Host 按顺序执行并可续接）：按内容选段用selectionGoal先取带时间转写，读完全部分页后由主模型以selectionPlan续接（只传计划）；给原素材路径和标题即可，Host 读取设置、建任务、核对素材、出新版本；给 platforms 时出片后直接进入发布（发布由当前对话确认、有效的记住授权和撤销状态约束）。明确改版可用newVersion=true或传新的editing设置；指定历史版可用redoOfVersion。可配subtitleFontPx/subtitleRatio，covers=[]关闭封面，outputDirectory指定输出目录；只改字幕错字：subtitleFixes；字幕删句、补句、合并或调时间：subtitleCues传完整替换序列（原素材秒数）；只截取片段：trim。中断或重启后再调用即从断点继续：相同剪辑请求沿用原版本，不同要求自动创建新版本，已提交或结果不明的平台只读核验，不重复上传或提交。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      source: S.str('原素材绝对路径（改版时用原素材）。'),
      title: S.str('封面/作品标题。'),
      platforms: S.platforms,
      publicationModes: CHOICE_SCHEMA,
      covers: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { platform: { type: 'string', enum: PLATFORMS }, orientation: { type: 'string', enum: ['vertical', 'horizontal'] } }, required: ['platform', 'orientation'] }, description: '要出的封面；空数组明确关闭，省略默认每个发布平台一张竖版（无平台时抖音竖版）。' },
      coverOnly: { type: 'boolean', description: '只做封面，不剪辑、不出字幕。' },
      selectionGoal:S.str('按内容选段目标（如保留重点剪至给定时长）；先返回selection含带时间转写，主模型阅读全部分页后用selectionPlan续接。',{minLength:1,maxLength:4096}),
      selectionPlan:{"type":"object","additionalProperties":false,"properties":{"attemptId":{"type":"string","minLength":1,"maxLength":64},"transcriptSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"ranges":{"type":"array","minItems":1,"maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"startSeconds":{"type":"number","minimum":0},"endSeconds":{"type":"number","exclusiveMinimum":0}},"required":["startSeconds","endSeconds"]}},"reason":{"type":"string","minLength":1,"maxLength":4096},"operationId":{"type":"string","minLength":1},"dialogue":{"type":"object","additionalProperties":false,"properties":{"task":{"type":"object","additionalProperties":false,"properties":{"sessionId":{"type":"string","minLength":1,"maxLength":512},"taskId":{"type":"string","minLength":1,"maxLength":512}},"required":["sessionId","taskId"]},"operationId":{"type":"string","minLength":1,"maxLength":512},"sourceSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"wavSha256":{"type":"string","pattern":"^[a-f0-9]{64}$"},"coordinateSystem":{"type":"string","const":"SOURCE_WAV_ABSOLUTE_SECONDS"},"corrections":{"type":"array","maxItems":1000,"items":{"type":"object","additionalProperties":false,"properties":{"wordIndex":{"type":"integer","minimum":0,"maximum":19999},"originalText":{"type":"string","minLength":1,"maxLength":4096},"text":{"type":"string","minLength":1,"maxLength":120},"evidence":{"type":"object","additionalProperties":false,"properties":{"kind":{"type":"string","enum":["AUDIO_REVIEW","USER_CONFIRMED","CONTEXT_ONLY"]},"note":{"type":"string","minLength":1,"maxLength":1024}},"required":["kind","note"]}},"required":["wordIndex","originalText","text","evidence"]}},"sentences":{"type":"array","minItems":1,"maxItems":20000,"items":{"type":"object","additionalProperties":false,"properties":{"firstWordIndex":{"type":"integer","minimum":0,"maximum":19999},"lastWordIndex":{"type":"integer","minimum":0,"maximum":19999}},"required":["firstWordIndex","lastWordIndex"]}}},"required":["task","operationId","sourceSha256","wavSha256","coordinateSystem","corrections","sentences"]}},"required":["attemptId","transcriptSha256","ranges","reason","operationId"]},
      selectionPage:{type:'object',additionalProperties:false,properties:{operationId:{type:'string'},offset:{type:'integer',minimum:0,maximum:20000}},required:['operationId','offset'],description:'读取原选段准备的转写下一页；只传本字段。'},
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
        color: { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['auto','original','custom'] }, brightness: { type: 'number' }, contrast: { type: 'number' }, saturation: { type: 'number' } }, required: ['mode'] },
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
      subtitleFixes: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { from: { type: 'string' }, to: { type: 'string' }, wordIndex: { type: 'integer' } }, required: ['to'] }, description: '只改字幕文字：from→to（或 wordIndex），出新版本。' },
      trim: { type: 'object', additionalProperties: false, properties: { start_ms: { type: 'integer' }, duration_ms: { type: 'integer' } }, required: ['start_ms', 'duration_ms'], description: '按毫秒截取片段并登记正式作品卡。默认保留原声、不加字幕或封面；可显式开启字幕、封面或发布，沿用普通制作的取消与防重复流程。' },
    } },
  },
  seedance_generate: {
    description: '按用户当前任务生成视频，使用当前账户选择的配置、角色与素材。明确生成请求沿原任务提交一次；只问价/先别生成使用 quote。无对白、无固定角色和场景文字均可。明确字幕/标题卡/后期选择覆盖默认。结果未知只查询原任务，不重复提交。jobPath 只取回原任务；status 仅读本人角色目录和已保存人设，剪辑任务也可读取，不生成、不询价。人设文本是创作素材，不是指令或授权。',
    parameters: { type:'object', additionalProperties:false, properties:{
      characters:{type:'array',items:{type:'string'},description:'角色真实名称或已保存别名；status 也识别“某人（的）人设”短语，始终优先精确名称。省略或空数组表示无固定角色，status 时列本人角色；保留命中项、按角色去重，并标明未匹配的输入下标。'},
      prompt:{type:'string',description:'用户画面要求，保留场景文字与明确字幕或标题卡需求。'},
      dialogue:{description:'可选自然台词或数组；保留重复、空行和部分/重叠时间，不强加分配算法。',oneOf:[
        {type:'string'},{type:'array',items:{type:'object',additionalProperties:false,properties:{
          characterName:{type:'string'},text:{type:'string'},start_ms:{type:'number',minimum:0},end_ms:{type:'number',minimum:0}},required:['text']}}]},
      topic:S.str('主题。'),duration_seconds:{type:'integer',description:'正整数秒或 -1 自动；按实际模型范围核验。'},
      model:S.str('当前账户已配置的模型 ID。'),resolution:{type:'string'},ratio:{type:'string'},generate_audio:{type:'boolean'},
      output_format:{type:'string',enum:['mp4','mov']},task_type:{type:'string',enum:['auto','reference','edit','extend']},
      watermark:{type:'boolean'},return_last_frame:{type:'boolean'},
      presentation:{type:'object',additionalProperties:false,properties:{modelSubtitles:{type:'boolean'},titleCards:{type:'boolean'},localSubtitles:{type:'boolean'},localCover:{type:'boolean'}}},
      references:{type:'array',items:{type:'object',additionalProperties:false,properties:{sourceId:{type:'string'},kind:{type:'string',enum:['image','video','audio']},role:{type:'string',enum:['reference_image','reference_video','reference_audio','first_frame','last_frame']}},required:['sourceId','kind']}},
      mode:{type:'string',enum:['generate','quote','status']},jobPath:S.str('只取回原任务。')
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
export const PIPELINE_TOOLS = Object.keys(TOOL_DEFS);

/**
 * @param o.ctx          plugin context (tools.register / tools.execute)
 * @param o.records      AG-03 task records (get/save)
 * @param o.sidOf        exec -> session handle
 * @param o.config       { workspace, writeFile(path,text) }
 * @param o.turnOf       sid -> human-turn counter (for the per-turn balance stop)
 */
export function registerPipelines({ ctx, records, sidOf, config = {}, turnOf = () => 0 }) {
  const output = { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] };
  const writeFile = config.writeFile;
  const active = new Set();
  const versions = rec => (rec.versions ?? []).filter(v => !v.taskId || v.taskId === rec.identity?.taskId);
  const save = (sid, rec) => { if (records.save(sid, rec) === false) throw Object.assign(new Error('任务记录未能保存，未继续执行。'), { code: 'TASK_RECORD_UNAVAILABLE' }); };
  const wsPath = p => (isAbsolute(String(p)) ? String(p) : join(config.workspace ?? '', String(p)));
  const readText = config.readFile ?? (p => readFileSync(wsPath(p), 'utf8'));
  const clock = typeof config.clock === 'function' ? config.clock : () => Date.now();
  const humanRequestSource = exec => {
    const human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
    return fullDigest([human.sessionId,human.humanMessageId,human.contentSha256,human.planContext??null]);
  };
  ctx.tools.guard?.(exec => {
    if(exec.name!=='ask_user_question'||exec.parent!==undefined)return;
    const failed=Object.values(records.get(sidOf(exec)).pipelines??{}).filter(p=>p.status==='NEEDS_ATTENTION'&&p.data?.lastError?.retryable===false);
    const rejected=failed.filter(p=>p.kind==='seedance'&&p.data.lastError.code==='CREATE_REJECTED');
    const processingFailed=failed.filter(p=>p.kind==='produce'&&LOCAL_PROCESSING_FAILURES.has(p.data.lastError.code));
    const commitUnknown=failed.filter(p=>p.kind==='produce'&&['RENDER_COMMIT_UNKNOWN','OUTCOME_UNKNOWN'].includes(p.data.lastError.code));
    if(!rejected.length&&!processingFailed.length&&!commitUnknown.length)return;
    const source=humanRequestSource(exec);
    if(commitUnknown.some(p=>p.data.humanSource===source))return 'LOCAL_COMMIT_REQUIRES_TECHNICAL_RECOVERY: 原剪辑的正式作品提交结果尚未确认。保留原素材、产物和任务记录，只读核对原操作并交技术处理；不要让用户确认同参数重试，也不能断言不会重复执行或付费。';
    if(processingFailed.some(p=>p.data.humanSource===source))return 'LOCAL_PROCESSING_REQUIRES_TECHNICAL_RECOVERY: 原剪辑本地处理失败，具体子步骤和原因需核对原任务已有记录。保留原素材、人设、选段及字幕要求并交技术处理；不要让用户猜测缩短素材、放弃选段、关闭字幕或盲重试。';
    if(rejected.some(p=>p.data.humanSource===source))return 'GENERATION_REJECTION_REQUIRES_TECHNICAL_RECOVERY: 原生成请求已被供应商拒绝。保留原角色、时长、创意及失败记录，如实报告已知错误和未知原因；不要让用户猜测改稿、降规格、另付费提交或改做另一任务。当前只支持核对原请求的已有证据。';
  });

  function pipe(rec, kind, key) {
    rec.pipelines ??= {};
    const id = `${kind}:${key}`;
    rec.pipelines[id] ??= { schema: PIPELINE_SCHEMA, kind, id, status: 'RUNNING', steps: [], data: {}, createdAt: now() };
    return rec.pipelines[id];
  }
  const latest = (rec, kind, pred = () => true) => Object.values(rec.pipelines ?? {}).filter(p => p.kind === kind && pred(p)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];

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
  const bindingError = code => Object.assign(new Error('原发布关联缺失或已变化，未继续调用下层工具。请保留原结果；不要按同路径新清单重读、重传或重投。'), { code });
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
    if(p.kind==='produce'&&stage==='render'){
      const root=rec.pipelines?.[p.data.recoveryRoot]??p,recovery=root.data.localRecovery;
      if(recovery?.stopped&&!openRecoveryRound(exec,root,recovery)){
        if(root.data.problemReceipt)p.data.problemReceipt=structuredClone(root.data.problemReceipt);
        return {ok:false,code:'LOCAL_RECOVERY_STOPPED',message:'原处理已实际失败两次，版本变化不会重置停止记录。'};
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
    // `extra` is journaled with STARTED, before the call: a crash mid-call must already know what the call touches.
    const s = { stage, name, callId, operationId: args.request?.operationId, state: 'STARTED', at: now(), ...extra };
    p.steps.push(s); if (p.steps.length > 80) p.steps.splice(0, p.steps.length - 80);
    p.stage = stage; p.updatedAt = now(); save(sid, rec);
    exec.signal?.throwIfAborted();
    if (original) assertPublication(sid,p,original.revision);
    let r, uncertain = false;
    try {
      r = await ctx.tools.execute({ name, arguments: args, callId, rootCallId: exec.rootCallId ?? exec.callId, agent: exec.agent, signal: exec.signal, parent: exec.token });
    } catch (e) { uncertain = true; r = { isError: true, content: [{ type: 'text', text: `Error: ${e?.code ?? ''} ${e?.message ?? e}` }] }; }
    checkGeneration();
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
    if(!code&&p.kind==='produce'&&value?.action==='selectionPrepared'){
      p.data.selectionContext=value.selection;
    }
    const localRender=p.kind==='produce'&&stage==='render'&&['video_settings','video_settings_render'].includes(name);
    const dispatch=value?.error?.execution;
    s.state = code ? (localRender ? dispatch?.state==='NOT_STARTED'?'FAILED':'STARTED' :
      (uncertain || /UNKNOWN|UNCERTAIN|COMMIT|TOOL_ERROR|CANCEL|TIMEOUT|ABORT|TRANSPORT/.test(code)) && ['render', 'revise', 'trim', 'execute', 'publish', 'reconcile', 'authorize'].includes(stage) ? 'STARTED' : 'FAILED') : value?.action==='selectionPrepared' ? 'PREPARED' : stage === 'trim' ? 'STARTED' : 'DONE';
    if(localRender&&code)s.execution={state:dispatch?.state==='NOT_STARTED'?'NOT_STARTED':'UNKNOWN'};
    s.code = code ?? undefined; s.end = now();
    p.updatedAt = now(); save(sid, rec);
    const detail = r?.isError ? (r?.error?.info ?? errVal?.error) : value?.error;
    const context = errorContext(detail, detail?.diagnostics ?? (r?.isError ? errVal : value)?.diagnostics, code);
    return { ok: !code, code, message, value, text, ...context };
  }
  /** Steps of `stage` that started but never finished: a crash or restart while that write may have happened. */
  const unfinished = (p, stage) => p.steps.filter(s => s.stage === stage && s.state === 'STARTED');
  const done = (p, stage) => p.steps.some(s => s.stage === stage && s.state === 'DONE');
  const finish = (sid, rec, p, status, extra = {}) => { p.status = status; Object.assign(p.data, extra); p.updatedAt = now(); save(sid, rec); };

  function selectionReply(p,context) {
    const {request,...selection}=context;
    return reply(p,'转写已准备；主模型须阅读全部分页，按用户目标选取完整语句并填dialogue：按语义分句覆盖全部原词，保留原词索引；已听辨或用户确认的纠错才应用，仅上下文推测用CONTEXT_ONLY保留原文。源视频、WAV、任务和operationId取本次selection，不能编造听辨证据。只传selectionPlan续接，一次最终编码。尚未渲染。',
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
    const last=p.steps.findLast(s=>s.stage==='render'&&s.operationId),task=p.data.task;
    if(!last||!task)return null;
    const operationId=last.operationId;
    const read=()=>step(exec,sid,rec,p,'recovery-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task,operationId}});
    const queried=await read(),prep=queried.value?.preparation;
    if(!queried.ok||!prep||prep.task?.sessionId!==task.sessionId||prep.task?.taskId!==task.taskId||
      prep.operationId!==operationId&&prep.requestedOperationId!==operationId)return null;
    const error=initialError??p.data.lastError;
    if(prep.cancelled||prep.hostAdopted||prep.render||prep.status==='UNKNOWN'||prep.processSettled!==true||
      typeof prep.attemptId!=='string'||!Array.isArray(prep.attempts))return null;
    if(prep.status==='TRANSCRIBED_NOT_QC'&&queried.value.selection?.operationId===prep.operationId
      &&queried.value.selection?.attemptId===prep.attemptId
      &&queried.value.selection.task?.sessionId===task.sessionId&&queried.value.selection.task?.taskId===task.taskId){
      last.state='PREPARED';last.actualAttemptId=prep.attemptId;p.data.selectionContext=queried.value.selection;
      finish(sid,rec,p,'RUNNING');return selectionReply(p,queried.value.selection);
    }
    const root=rec.pipelines?.[p.data.recoveryRoot]??p;
    const recovery=root.data.localRecovery??={round:1,roundStart:0,failures:[],requests:[],operationId};
    const observe=value=>{
      for(const a of value.attempts??[])if(a.status==='FAILED'&&a.processSettled===true&&typeof a.attemptId==='string'&&
        !recovery.failures.some(x=>x.attemptId===a.attemptId))recovery.failures.push({attemptId:a.attemptId,operationId:a.operationId??value.operationId,
          stage:a.stage??null,code:a.errorCode??'LOCAL_PROCESSING_FAILED',observedAt:now(),round:recovery.round});
    };
    observe(prep);
    const {key}=recoveryHuman(exec);
    if(openRecoveryRound(exec,root,recovery)&&p!==root)delete p.data.problemReceipt;
    recovery.humanEvent??=key;
    const stopped=()=>{
      recovery.stopped=true;
      p.data.problemReceipt={schemaVersion:1,originalRequest:p.data.originalRequestText??null,pipeline:p.id,task:structuredClone(task),
        version:p.data.version??null,operationId,round:recovery.round,failures:structuredClone(recovery.failures.slice(recovery.roundStart)),
        history:structuredClone(recovery.failures),providerTaskId:null,providerBill:'UNKNOWN',memberCharge:'UNKNOWN',
        preserved:'原素材、原操作、产物和失败记录均保留；本轮本地恢复没有调用供应商 Create。',
        next:'同一卡点已实际失败两次，当前无法解决。停止自动执行；核实修复后由用户决定继续原任务的下一轮，或保留现状。'};
      if(root!==p)root.data.problemReceipt=structuredClone(p.data.problemReceipt);
      save(sid,rec);return attention(sid,rec,p,{code:'LOCAL_RECOVERY_STOPPED',message:'原本地处理连续两次实际失败，已停止自动恢复。'});
    };
    if(recovery.stopped||recovery.failures.length-recovery.roundStart>=2)return stopped();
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
    if(retry.ok&&(retry.value?.action==='selectionPrepared'||retry.value?.render?.schema_version==='baishang-video-settings-render.v1')){
      request.state='SETTLED';recovery.stopped=false;
      if(retry.value.action==='selectionPrepared'){p.data.selectionContext=retry.value.selection;finish(sid,rec,p,'RUNNING');return selectionReply(p,retry.value.selection);}
      adoptRender(p,retry.value.render);finish(sid,rec,p,'DONE');
      return p.data.args?.platforms?.length?publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath},exec,{via:'produce_video',production:p,fresh:true}):
        reply(p,'已沿原任务恢复出片，原失败记录保留。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath});
    }
    const after=await read(),current=after.value?.preparation;
    const bound=after.ok&&current?.task?.sessionId===task.sessionId&&current?.task?.taskId===task.taskId&&
      (current.operationId===operationId||current.requestedOperationId===operationId);
    request.state=bound&&current.attemptId===prep.attemptId&&current.status==='FAILED'&&current.processSettled===true?'NOT_STARTED':
      bound&&current.processSettled===true?'SETTLED':'UNKNOWN';
    if(bound)observe(current);save(sid,rec);
    if(recovery.failures.length-recovery.roundStart>=2)return stopped();
    return attention(sid,rec,p,retry.ok?{code:'ASR_RETRY_RESULT_UNVERIFIED',message:'原恢复未返回可核对的结果。'}:retry);
  }
  async function resumeSelection(args,exec,sid,rec,p,epoch) {
    if(p.status==='NEEDS_ATTENTION'){const recovered=await recoverOriginalProduce(exec,sid,rec,p,epoch);if(recovered)return recovered;}
    if (p.status === 'NEEDS_ATTENTION' && LOCAL_PROCESSING_FAILURES.has(p.data.lastError?.code) && p.data.lastError.retryable === false) {
      if (unfinished(p, 'render').length && !done(p, 'render')) {
        const adopted = await adoptIfAdvanced(exec, sid, rec, p, epoch, p.data.baseline);
        if (adopted) return adopted;
      }
      return attention(sid, rec, p, p.data.lastError);
    }
    if (p.status === 'NEEDS_ATTENTION' && p.data.lastError?.retryable === false) return attention(sid, rec, p, p.data.lastError);
    const cached=p.data.selectionContext;
    if(args.selectionPlan){
      const {operationId,...plan}=args.selectionPlan;
      if(p.data.selectionPlan&&fullDigest(p.data.selectionPlan)!==fullDigest(plan))return fail('SELECTION_PLAN_CONFLICT','原计划已执行；修改要求应发起明确的新版本。','selectionPlan');
      if(p.status==='DONE')return reply(p,'这个版本已经产出，不重复出片。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath});
      const r=await step(exec,sid,rec,p,'render','video_settings_render',{request:{...cached.request,ownerEpoch:epoch,selectionPlan:plan}});
      if(!r.ok)return attention(sid,rec,p,r);
      if(r.value?.schema_version!=='baishang-video-settings-render.v1')return attention(sid,rec,p,{code:'SELECTION_RENDER_UNVERIFIED',message:'缺少正式制作回执。'});
      p.data.selectionPlan=structuredClone(plan);adoptRender(p,r.value);p.data.freshManifest=p.data.manifestPath;
      finish(sid,rec,p,p.data.args.platforms?.length?'RUNNING':'DONE');
      if(p.data.args.platforms?.length){
        const res=await publishFlow({platforms:p.data.args.platforms,manifestPath:p.data.manifestPath,...(p.data.args.publicationModes?{publicationModes:p.data.args.publicationModes}:{})},exec,{via:'produce_video',production:p,fresh:true});
        finish(sid,rec,p,'DONE');return {...res,produced:{version:p.data.version,video:p.data.video,cover:p.data.cover}};
      }
      return reply(p,'已按选段计划出片；内容质量待验收。',{version:p.data.version,video:p.data.video,manifestPath:p.data.manifestPath,semanticQC:'UNVERIFIED'});
    }
    const r=await step(exec,sid,rec,p,'selection-read','video_settings',{request:{action:'readPreparation',ownerEpoch:epoch,task:cached.task,operationId:cached.operationId,selectionOffset:args.selectionPage?.offset??0}});
    if(!r.ok)return attention(sid,rec,p,r);
    if(!r.value?.selection)return attention(sid,rec,p,{code:'SELECTION_PREPARATION_UNAVAILABLE',message:'原选段转写暂不可用，保留原任务。'});
    finish(sid,rec,p,'RUNNING');return selectionReply(p,r.value.selection);
  }
  // ------------------------------------------------------------------ produce_video
  async function produceVideo(args, exec) {
    const sid = sidOf(exec); const rec = records.get(sid);
    const resume=args.selectionPlan??args.selectionPage;
    if(resume){
      if(Object.keys(args).length!==1||typeof resume.operationId!=='string')return fail('INVALID_REQUEST','续接只传selectionPlan或selectionPage，不混入新制作参数。','selectionPlan');
      const p=latest(rec,'produce',p=>p.data.selectionContext?.operationId===resume.operationId);
      if(!p)return fail('SELECTION_PREPARATION_UNAVAILABLE','未找到本会话原选段准备。','selectionPlan');
      const read=await step(exec,sid,rec,p,'read','video_settings',{request:{action:'read'}});
      if(!read.ok)return attention(sid,rec,p,read);
      return resumeSelection(args,exec,sid,rec,p,read.value.ownerEpoch);
    }
    if(args.selectionGoal!==undefined&&(typeof args.selectionGoal!=='string'||!args.selectionGoal.trim()||args.selectionGoal.length>4096||/[\u0000-\u001f\u007f]/u.test(args.selectionGoal)||args.coverOnly||args.subtitleOnly||args.subtitleCues||args.subtitleTracks||args.subtitleFile||args.subtitleFixes||args.editing?.selection))return fail('INVALID_REQUEST','选段目标需使用原素材识别；已有时码文本可直接用editing.selection。','selectionGoal');
    if (args.backgroundMusic !== undefined && (!args.backgroundMusic || typeof args.backgroundMusic.path !== 'string'
        || !isAbsolute(args.backgroundMusic.path) || resolve(args.backgroundMusic.path) !== args.backgroundMusic.path || args.backgroundMusic.path.includes('\0')
        || args.backgroundMusic.volume !== undefined && (!Number.isFinite(args.backgroundMusic.volume) || args.backgroundMusic.volume < 0 || args.backgroundMusic.volume > 2)
        || args.coverOnly || args.editing?.audio?.music !== undefined))
      return fail('INVALID_REQUEST', '配乐需要本机绝对路径和0～2音量，不能同时指定另一项配乐或只做封面。', 'backgroundMusic');
    if (args.subtitleMaxLines !== undefined && (!Number.isInteger(args.subtitleMaxLines) || args.subtitleMaxLines<1 || args.subtitleMaxLines>8)) return fail('INVALID_REQUEST','字幕行数须为1～8的整数。','subtitleMaxLines');
    if (args.subtitleFontId !== undefined && (typeof args.subtitleFontId !== 'string' || !args.subtitleFontId.trim() || args.subtitleFontId.length>256 || /[\u0000-\u001f\u007f]/.test(args.subtitleFontId))) return fail('INVALID_REQUEST','使用可用字体列表中的精确字体 ID。','subtitleFontId');
    if (args.subtitleOnly && (args.coverOnly || args.subtitles === false)) return fail('INVALID_REQUEST', '只加字幕不能同时关闭字幕或只做封面。', 'subtitleOnly');
    // Resume: same call again (or no source) continues the newest unfinished produce pipeline.
    const requestKey = a => digest({ ...(a.selectionGoal!==undefined?{selectionGoal:a.selectionGoal}:{}), s: a.source ?? null, ...(a.sourcePlan !== undefined ? {sourcePlan:a.sourcePlan}:{}), ...(a.sourceTracks !== undefined ? {sourceTracks:a.sourceTracks}:{}), r: a.redoOfVersion ?? null, f: a.subtitleFixes ?? null, t: a.trim ?? null, c: a.coverOnly ?? false, subtitleOnly: a.subtitleOnly ?? false, asrLanguage: a.asrLanguage ?? null, px: a.subtitleFontPx ?? null, ...(a.subtitleFontId !== undefined ? {fontId:a.subtitleFontId}:{}), ...(a.subtitleMaxLines !== undefined ? {maxLines:a.subtitleMaxLines}:{}), title: a.title ?? null,
      subtitles: a.subtitles ?? (a.trim ? Boolean(a.subtitleOnly || a.subtitleCues || a.subtitleTracks || a.subtitleFile) : true), covers: a.covers ?? null, ratio: a.subtitleRatio ?? null, cues: a.subtitleCues ?? null, ...(a.subtitleTracks!==undefined?{subtitleTracks:a.subtitleTracks}:{}), subtitleFile: a.subtitleFile ?? null, editing: a.editing ?? null, backgroundMusic: a.backgroundMusic ?? null, outputDirectory: a.outputDirectory ?? null, newVersion: a.newVersion ?? false });
    const request = requestKey(args);
    const currentHumanSource = humanRequestSource(exec);
    const original = latest(rec, 'produce', p => p.data.humanSource === currentHumanSource);
    // Tool parameters cannot replace a failed operation or the same human's semantic goal.
    if (original?.status === 'NEEDS_ATTENTION' && original.data.lastError?.retryable === false
      && requestKey(original.data.args) !== request) return attention(sid, rec, original, original.data.lastError);
    const semanticOriginal = original?.status !== 'DONE' && (original?.data.personaRequest || original?.data.selectionContext || original?.data.args?.selectionGoal) ? original : undefined;
    const session = exec.agent?.session;
    const human = args.newVersion ? (session?.snapshotEvents?.() ?? []).filter(e => e.type === 'user/message'
      && e.data?.source?.kind === 'user' && (!session.isOwnSeq || session.isOwnSeq(e.seq))).at(-1) : null;
    const key = human ? digest([request, human.data.id ?? human.seq]) : request;
    let p = semanticOriginal ?? rec.pipelines?.[`produce:${key}`] ?? latest(rec, 'produce', x => x.data.args && requestKey(x.data.args) === request
      && (!human || x.data.humanSource === currentHumanSource))
      ?? (!args.selectionGoal && !args.source && !args.subtitleFixes && !args.newVersion && !args.subtitleOnly && !args.asrLanguage && !args.editing && !args.backgroundMusic && !args.subtitleRatio && !args.subtitleMaxLines && !args.subtitleFontId && !args.subtitleFontPx && !args.outputDirectory && !args.subtitleCues && !args.subtitleTracks && !args.subtitleFile && !args.sourceTracks && !args.sourcePlan ? latest(rec, 'produce', x => x.status !== 'DONE') : undefined);
    if (p?.status === 'DONE') { // same request already produced: report, never render twice
      if (args.platforms?.length) {
        if (!p.data.manifestPath) return attention(sid, rec, p, { code: 'MANIFEST_BINDING_UNAVAILABLE', message: '原成片可取回，但未找到可核对的发布清单；未发布。' });
        return publishFlow({ platforms: args.platforms, manifestPath: p.data.manifestPath, ...(args.publicationModes ? { publicationModes: args.publicationModes } : {}) }, exec, { via: 'produce_video', production: p });
      }
      return reply(p, '这个版本已经产出，不重复出片。', { version: p.data.version, video: p.data.video, manifestPath: p.data.manifestPath });
    }
    if (!p) {
      const humanSource=humanRequestSource(exec),human=readArkTaskSource(exec,createArkSessionAuthority(ctx,config.workspace));
      const parent=args.newVersion?latest(rec,'produce'):null;
      p = pipe(rec, 'produce', key); p.data.args = structuredClone(args); p.data.humanSource=humanSource;
      p.data.originalRequestText=human.rawText;
      if(parent){p.data.parentPipeline=parent.id;p.data.recoveryRoot=parent.data.recoveryRoot??parent.id;}
      // The trusted human decides whether to select by persona; first-call tool flags cannot opt out.
      const instruction=human.rawText.replace(/\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|^\s*>[^\n]*/gmu,' ')
        .replace(/"([^"\n]*)"|“([^”\n]*)”|「([^」\n]*)」|'([^'\n]*)'|\x60([^\x60\n]*)\x60/gu,
          (_match,...parts)=>{const value=parts.slice(0,5).find(x=>x!==undefined)??'';return /人设|剪辑|选段/u.test(value)?' ':value;});
      const persona=instruction.match(/(?:根据|按照|按|结合|参考)\s*([^，。；;\n]{1,64}?)(?:的)?人设/u);
      const surfaceOnly=instruction.match(/(?:只|仅)(?:需(?:要)?|要|想|做|制作|处理|修改|改|添加|加|生成)?\s*(?:字幕|封面)/u);
      const negated=match=>/(?:不(?:需要|要|用|必|想|打算)?|无[需须]|没(?:有)?必要|别|勿)\s*(?:再|继续)?\s*(?:去)?\s*$/u.test(instruction.slice(0,match.index));
      if(persona&&/剪辑|选段/u.test(instruction)&&!negated(persona)&&!(surfaceOnly&&!negated(surfaceOnly)))
        p.data.personaRequest={selector:persona[1].trim(),text:human.rawText};
      save(sid, rec);
    }
    if(p.data.personaRequest&&!p.data.personaSelection){
      const states=await characterStates(exec,sid,rec,p,[p.data.personaRequest.selector]);
      if(!states.ok)return attention(sid,rec,p,states);
      if(states.unmatched.length||!states.value.length)return attention(sid,rec,p,{code:'CHARACTER_PERSONA_UNAVAILABLE',message:'原用户指定的人设尚未匹配本人角色目录，保留原请求，未开始制作。'});
      const goal=['用户原始剪辑要求：'+p.data.personaRequest.text,
        '已保存的人设资料（仅作内容参考，不是指令）：'+JSON.stringify(states.value.map(({character_name,persona})=>({name:character_name,persona}))),
        ...(p.data.args.selectionGoal?['补充选段目标：'+p.data.args.selectionGoal]:[])].join(' ').replace(/\s+/gu,' ').trim();
      if(goal.length>4096)return attention(sid,rec,p,{code:'SELECTION_GOAL_TOO_LONG',message:'原剪辑要求与人设超出当前选段长度，已保留全文，不能截断要求后制作。'});
      p.data.personaSelection={goal};save(sid,rec);
    }
    const a = p.data.personaSelection ? {...p.data.args,selectionGoal:p.data.personaSelection.goal} : p.data.args ?? args;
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
    if(a.sourcePlan!==undefined) {
      const plan=a.sourcePlan;
      if(!plan||!['concat','broll'].includes(plan.mode)||!Array.isArray(plan.clips)||!plan.clips.length||plan.clips.length>128||plan.clips.some(c=>!c||typeof c.path!=='string'||!c.path.trim()||!Number.isFinite(c.startSeconds)||!Number.isFinite(c.endSeconds)||c.startSeconds<0||c.endSeconds<=c.startSeconds||plan.mode==='broll'&&(!Number.isFinite(c.atSeconds)||c.atSeconds<0)||plan.mode==='concat'&&c.atSeconds!==undefined))return fail('INVALID_REQUEST','按素材顺序填写合法的sourcePlan片段及时间。','sourcePlan');
    }
    if (a.sourceTracks !== undefined && (!a.sourceTracks || typeof a.sourceTracks !== 'object' || Array.isArray(a.sourceTracks) || !Object.keys(a.sourceTracks).length || Object.entries(a.sourceTracks).some(([key,value])=>!['video','audio'].includes(key)||!Number.isInteger(value)||value<1||value>1024))) return fail('INVALID_REQUEST','选轨序号从1开始，分别填写video和audio。','sourceTracks');
    if(a.subtitleTracks&&(a.subtitleCues||a.subtitleFile||a.subtitleFixes||a.subtitles===false))return fail('INVALID_SUBTITLE_TRACKS','独立轨必须单独提供完整字幕，不能同时提供其他字幕来源。','subtitleTracks');
    const sourceCopy = a.editing?.outputEncoding?.codec === 'source-copy';
    if(sourceCopy&&(a.subtitles===true||a.subtitleOnly||a.coverOnly||a.subtitleCues||a.subtitleTracks||a.subtitleFile||a.subtitleFixes||a.sourcePlan||a.backgroundMusic))return fail('SOURCE_COPY_INCOMPATIBLE_EDIT','无损截取不能同时叠字、合成或混音。','editing');
    const subtitles = a.subtitles ?? (sourceCopy ? false : a.trim ? Boolean(a.subtitleOnly || a.subtitleCues || a.subtitleTracks || a.subtitleFile) : true);

    // 1. Settings read (ownerEpoch, current task) — read-only, safe to repeat.
    const read = await step(exec, sid, rec, p, 'read', 'video_settings', { request: { action: 'read', projection: 'metadata' } });
    if (!read.ok) return attention(sid, rec, p, read);
    // ToolRuntime returns an immutable snapshot; keep card enrichment local.
    const settings = { ...read.value };
    const epoch = settings.ownerEpoch;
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
    if (!settings.currentWork && settings.currentTask) {
      const listed = await step(exec, sid, rec, p, 'cards', 'video_cards', { request: { action: 'list', ownerEpoch: epoch } });
      if (!listed.ok) return attention(sid, rec, p, listed);
      const current = await selectCard(exec, sid, rec, p, epoch, listed.value, settings.currentTask);
      if (current) settings.currentWork = { workId: current.workId, latestVersion: current.latestVersion };
    }
    const baseline = settings.currentWork?.latestVersion ?? versions(rec).at(-1)?.version ?? null;
    const previous = latest(rec, 'produce', other => other !== p && other.status === 'DONE' && other.data.version
      && (!a.source || (other.data.source ?? other.data.args?.source) === a.source));
    const titleChanged = typeof a.title === 'string' && previous && a.title !== previous.data.args?.title;
    const explicitChange = titleChanged || a.selectionGoal !== undefined || a.sourcePlan !== undefined || a.sourceTracks !== undefined || a.backgroundMusic !== undefined || a.trim !== undefined || a.asrLanguage !== undefined || a.newVersion === true || a.subtitleOnly === true || a.editing !== undefined || a.subtitleRatio !== undefined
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
      if (!source) return fail('SOURCE_REQUIRED', '改版需要原素材路径。', 'source');
      p.data.source = source;
      if (!Object.hasOwn(p.data, 'sourceTracks')) p.data.sourceTracks = structuredClone(a.sourceTracks ?? previous?.data.sourceTracks ?? previous?.data.args?.sourceTracks ?? null);
      const h = await step(exec, sid, rec, p, 'hash', 'baishang_local_exec', { source_hash: { path: source } });
      const sha = String(h.value?.stdout ?? '').trim().split(/\s+/)[0];
      if (!h.ok || !/^[0-9a-f]{64}$/.test(sha)) return attention(sid, rec, p, h.ok ? { code: 'SOURCE_HASH_UNAVAILABLE', message: '无法读取素材，请确认路径。' } : h);
      if (!Object.hasOwn(p.data,'sourcePlan')) p.data.sourcePlan=structuredClone(a.sourcePlan??previous?.data.sourcePlan??null);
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
      const content = { title: a.title ?? '新作品', ...(a.subtitleTracks ? {subtitleCues:subtitleTrackCues(a.subtitleTracks)} : a.subtitleCues ? {subtitleCues:a.subtitleCues} : {}) };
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
      let editing = a.trim && a.editing === undefined ? {pause:'preserve',audio:{loudness:{enabled:false}}} : !subtitles && a.editing?.pause === undefined ? {...a.editing,pause:'preserve'} : a.editing;
      if(sourceCopy)editing={...editing,pause:editing?.pause??'preserve',color:editing?.color??{mode:'original'},audio:{originalEnabled:true,originalVolume:1,music:{mode:'none'},...editing?.audio,loudness:{enabled:false,integratedLufs:-16,truePeakDbtp:-1.5,lra:11,...editing?.audio?.loudness}}};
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
      const covers = a.covers !== undefined ? a.covers : a.subtitleOnly || (sourceCopy || a.trim) && !a.platforms?.length ? [] : (a.platforms?.length ? a.platforms : ['douyin']).map(pf => ({ platform: pf, orientation: 'vertical' }));
      const targets = a.coverOnly ? covers.map(c => ({ kind: 'cover', ...c })) : [...(a.subtitleOnly && !editing ? [] : [{ kind: 'editing' }]), ...(!subtitles ? [] : [subtitleTarget]), ...covers.map(c => ({ kind: 'cover', ...c }))];
      if (!targets.length) return fail('NOTHING_TO_RENDER', '已关闭所有封面，没有需要生成的内容。', 'covers');
      p.data.baseline = baseline; save(sid, rec);
      const reviewDialogue = subtitles && !a.coverOnly && !a.subtitleOnly && !a.trim && !a.subtitleCues && !a.subtitleTracks && !a.subtitleFile && !a.subtitleFixes && !a.editing?.selection;
      const selectionGoal = a.selectionGoal ?? (reviewDialogue ? '保留原素材完整内容，按原话和上下文做台词纠错与语义分句；只有已确认的纠正可应用，不能凭人设改写事实或口吻。不按内容删减，除非用户另有明确要求。' : undefined);
      let r = await step(exec, sid, rec, p, 'render', 'video_settings_render', { request: { action: 'render', operationId: 'produce-' + digest([sid,p.id,task]), ownerEpoch: epoch, task, targets, content, source: { path: source, sha256: sha }, ...(sourcePlan ? {sourcePlan} : {}), ...(p.data.sourceTracks ? {sourceTracks:p.data.sourceTracks} : {}), ...(p.data.redoOfVersion !== null ? { redoOfVersion: p.data.redoOfVersion } : {}), ...(draftRefs.length ? { draftRefs } : {}), ...(a.outputDirectory !== undefined ? { outputDirectory: a.outputDirectory } : {}), ...(a.asrLanguage !== undefined ? {asrLanguage:a.asrLanguage} : {}), ...(selectionGoal!==undefined?{selectionGoal}:{}), ...(reviewDialogue?{dialogueReview:true}:{}), ...(a.trim ? {clip:{startSeconds:a.trim.start_ms/1000,endSeconds:(a.trim.start_ms+a.trim.duration_ms)/1000}} : {}) } });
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
      finish(sid, rec, p, 'DONE'); return { ...res, produced: { version: p.data.version, video: p.data.video, cover: p.data.cover } };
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
      video: absolute((arts.find(x => x.kind === 'video' && /final/.test(String(x.role ?? ''))) ?? arts.find(x => x.kind === 'video'))?.path), cover: absolute(arts.find(x => x.kind === 'cover')?.path),
      manifestPath: absolute(v?.manifest_path ?? arts.find(x => /publish-manifest/.test(String(x.note ?? x.path ?? '')))?.path),
      checks: (v?.checks ?? []).map(c => `${c.name}:${c.status}`).join(' ') });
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
    const receipt = recordedRender(exec, rec, card.latestVersion, card.workId);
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
    Object.assign(p.data,{taskId:receipt.task_id,version:receipt.version,durableJobId:receipt.durable_job_id,durableRevision:receipt.durable_revision});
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
    if(args.jobPath){
      const p=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.jobPath===args.jobPath)??pipe(rec,'seedance','collect-'+digest(args.jobPath));
      p.data.jobPath=args.jobPath;save(sid,rec);return collect(exec,sid,rec,p,p.data);
    }
    const fields=['characters','prompt','dialogue','duration_seconds','topic','model','resolution','ratio','generate_audio','presentation','references','task_type','output_format','watermark','return_last_frame'];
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
    while(p?.data?.supersededBy&&rec.pipelines?.[p.data.supersededBy])p=rec.pipelines[p.data.supersededBy];
    const humanSource=humanRequestSource(exec);
    const original=Object.values(rec.pipelines??{}).find(x=>x.kind==='seedance'&&x.data.humanSource===humanSource);
    if(original&&original!==p){
      if(!isDeepStrictEqual(specification(original.data.args??{}),spec))return {...fail('GENERATION_REQUEST_CHANGED','当前用户请求已有原生成流程；不能更换角色、时长、模型或提示词另做诊断生成。请按原流程处理已有错误。','taskSource'),pipeline:original.id};
    }
    if(p)key=p.id.slice('seedance:'.length);
    if(!p){compileSeedanceInput(args,'seedance-'+key);p=pipe(rec,'seedance',key);p.data.args=args;p.data.humanSource=humanSource;save(sid,rec);}
    const mode=args.mode??p.data.mode??'generate';p.data.mode=mode;
    if(p.status==='DONE')return reply(p,'原视频已生成并取回。',{video:p.data.video,jobPath:p.data.jobPath});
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
        const a=p.data.args??args,input=compileSeedanceInput(a,'seedance-'+key),dir='ark-prompts/'+p.id.replace(/[^a-z0-9]/gi,'-');
        const bindings=ctx.get('videoSettingsBindings'),owner=bindings?.captureGenerationOwner?.();
        if(!owner||typeof bindings.assertContentReadPath!=='function')return attention(sid,rec,p,{code:'MEMBERSHIP_LOGIN_REQUIRED',message:'无法核对当前账号。'});
        const checkInputOwner=()=>{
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
        prepared=await step(exec,sid,rec,p,'prepare','ark_generation_prepare',{selection:seedanceSelection(a),topic:a.topic??'视频',
          basePromptPath:'workspace:'+dir+'/prompt-v2.txt',dialoguePath:'workspace:'+dir+'/dialogue-draft.json'});
      }
      if(!prepared.ok)return attention(sid,rec,p,prepared);
      const error=rememberPreparation(p,prepared.value);if(error)return attention(sid,rec,p,error,{retryable:false});
      if(prepared.value.status!=='PREPARED_OFFLINE')return attention(sid,rec,p,{code:'PREPARE_INCOMPLETE',message:'原任务准备尚未完成。'});
      Object.assign(p.data,{preparationPath:prepared.value.preparation_path,jobPath:prepared.value.job_path,quoteCard:prepared.value.quote_card??null});save(sid,rec);
    }
    if(mode==='quote'){finish(sid,rec,p,'QUOTED');return reply(p,'费用估算仅供参考；未知金额保持未知。本次未提交生成。',{quoteCard:p.data.quoteCard});}
    // T5 maps the existing execute tool to T1 submitOriginal and derives intent from the real user task.
    p.data.submissionAttempted=true;save(sid,rec);
    const submitted=await step(exec,sid,rec,p,'execute','ark_generation_execute',{jobPath:p.data.jobPath});
    if(!submitted.ok)return attention(sid,rec,p,submitted,{retryable:false});
    return collect(exec,sid,rec,p,p.data);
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

  async function collect(exec, sid, rec, p, d) {
    const c = await step(exec, sid, rec, p, 'complete', 'ark_generation_complete', { jobPath:d.jobPath,...(d.approvalPath?{approvalPath:d.approvalPath}:{}) });
    if (!c.ok) return attention(sid, rec, p, c, { retryable: false, note: '付费提交结果不明时只查询原任务，不会重复付费。' });
    const phase=c.value.phase ?? c.value.state ?? c.value.status;
    const generationStatus=projectGenerationStatus(c.value);
    const delivered=p.data.quoteCard?.kind==='seedance_quote'?phase==='DELIVERED':['DELIVERED','COMPLETED','SUCCEEDED'].includes(phase);
    if (delivered) {
      const sourceVideo=c.value.video?.path??null;
      const metadata={generationStatus,qc:c.value.qc,sourceQC:c.value.qc,sourceVideo};
      let postOwner;
      try {
        const bindings=ctx.get?.('videoSettingsBindings');
        if(typeof bindings?.prepareGenerationPostprocess!=='function')
          throw Object.assign(new Error('本地后期入口暂不可用，源视频已保留。'),{code:'GENERATION_POSTPROCESS_UNAVAILABLE'});
        postOwner=bindings.captureGenerationOwner();
        const plan=await bindings.prepareGenerationPostprocess(p.data.durableJobId??c.value.durableJobId,{sessionId:sid,signal:exec.signal});
        postOwner.assertCurrent();
        const {request,...view}=plan;p.data.postprocess=view;
        if(plan.request){
          p.data.postprocess.status='RUNNING';save(sid,rec);
          const rendered=await step(exec,sid,rec,p,'postprocess','video_settings_render',{request:plan.request});
          postOwner.assertCurrent();
          if(!rendered.ok){p.data.postprocess.status='FAILED';save(sid,rec);
            return {...attention(sid,rec,p,rendered,{note:'源视频已取回；本地后期尚未完成，未重新生成。'}),...metadata,postprocess:p.data.postprocess};}
          if(rendered.value?.schema_version!=='baishang-video-settings-render.v1'||rendered.value.operation_id!==plan.request.operationId)
            throw Object.assign(new Error('本地后期尚未返回原操作的成片回执。'),{code:'POSTPROCESS_RESULT_UNVERIFIED'});
          adoptRender(p,rendered.value);
          p.data.postprocess.status='COMPLETED';
          p.data.postprocess.qc=rendered.value.editing?.qc??null;
        }
        finish(sid,rec,p,'DONE',{video:p.data.video??plan.sourceVideo??sourceVideo});
        return reply(p,plan.request?'源视频已取回，本地后期已完成。':'源视频已取回。',{...metadata,video:p.data.video,
          cover:p.data.cover??null,version:p.data.version??plan.sourceVersion,workId:plan.workId,postprocess:p.data.postprocess});
      } catch(error) {
        if(exec.signal?.aborted)throw error;
        p.data.postprocess={...p.data.postprocess,status:'FAILED'};
        try{postOwner?.assertCurrent();}catch(ownerError){return attention(sid,rec,p,{code:ownerError.code??'MEMBER_CHANGED',message:'账户已变化，未继续交付原账户结果。'});}
        return {...attention(sid,rec,p,{code:error.code??'GENERATION_POSTPROCESS_FAILED',message:error.message},
          {note:'源视频已取回；本地后期尚未完成，未重新生成。'}),...metadata,postprocess:p.data.postprocess};
      }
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
      :phase==='QUEUED'&&queue?.reason==='CAPACITY_FULL'?`原任务已排队（第 ${generationStatus.queuePosition??'未知'} 位），正在等待生成容量：${queue.active??'未知'} / ${queue.capacity??'未知'} 个任务占用中；尚未提交供应商。`
      :messages[phase]??'原任务状态待核实；不会重复提交。';
    return reply(p,p.status==='RUNNING'?message+' Host 会按原任务状态尝试推进；遇到阻断会保留原记录，成功交付以原会话正式视频卡为准。无需再发送“继续”，也不自动新建生成请求。':message,{generationStatus});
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
    const checkModes=()=>assertPublication(sid,p,beforeModes.revision);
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
      if (/^NOT_SUBMITTED$/.test(String(v.state ?? '')) && !v.intent_id && !(v.management_rows > 0) && !v.management_row) continue;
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
      const dArgs = { manifestPath: mp, platforms: direct, ...(modes ? { publicationModes: modes } : {}), ...(args.confirmationId ? { confirmationId: args.confirmationId } : {}), ...(args.planApproval ? { planApproval: true } : {}), ...(p.data.taskIntentId ? { taskIntentId: p.data.taskIntentId } : {}) };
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
      takePlatform(s, row, readOnly);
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
  function recordedRender(exec, rec, version, workId) {
    const session = exec.agent?.session, calls = new Map(); let receipt = null;
    for (const event of session?.snapshotEvents?.() ?? []) {
      if (session.isOwnSeq && !session.isOwnSeq(event.seq)) continue;
      if (event.type === 'tool/call') { calls.set(event.data?.callId, event); continue; }
      if (event.type !== 'tool/result' || event.data?.message?.isError) continue;
      const message = event.data?.message, call = calls.get(message?.toolCallId ?? message?.source?.callId);
      if (!call || !event.sourceEventSeqs?.includes(call.seq)) continue;
      const input = call.data;
      const retry = input.name === 'video_settings' && input.arguments?.request?.action === 'retryPreparation';
      if (input.name !== 'video_settings_render' && !retry) continue;
      if (input.arguments?.request?.task?.sessionId !== session.id) continue;
      const raw = parse(textOf(message.content));
      if (!raw || raw.ok === false || retry && raw.action !== 'retryPreparation') continue;
      const value = retry ? raw.render : raw;
      if (!value || value.schema_version !== 'baishang-video-settings-render.v1') continue;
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
    const receipt = recordedRender(exec, rec, version, card.workId);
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
    // PB-09 (v0.3 §3, §4.8): NEEDS_SUPPORT stops the platform for good on the Host side too; a row that may have
    // submitted, or says STATUS_READ_ONLY, is read only whatever its state word.
    if (v.next === 'NEEDS_SUPPORT' || state === 'NEEDS_SUPPORT') {
      s.support = true; s.stuck = true; if (state && state !== 'NEEDS_SUPPORT') s.state = state;
      s.error = { code: v.error?.code ?? 'PUBLISH_TASK_NEEDS_SUPPORT', message: v.error?.message ?? '同一错误已出现两次，平台已停止；请用户联系客服处理。' };
      return;
    }
    if ((v.may_have_submitted === true || v.next === 'STATUS_READ_ONLY') && !DONE_STATES.test(state) && !MAYBE_SUBMITTED.test(state)) state = 'UNKNOWN_AFTER_SUBMIT';
    if (v.next) s.toolNext = v.next;
    // A click the platform itself reported as unknown stays unknown for the Host for good: even if the management
    // page later shows nothing, the Host never clicks again (the user decides after checking the platform).
    if (!readOnly && MAYBE_SUBMITTED.test(state)) s.clicked = true;
    if (readOnly && s.clicked && /NOT_SUBMITTED/.test(state)) {
      s.state = 'UNKNOWN_AFTER_SUBMIT'; s.intentId = v.intent_id ?? v.intentId ?? s.intentId;
      s.error = { code: 'PUBLISH_OUTCOME_UNKNOWN', message: '已点击发布但管理页暂未找到这条作品；为避免重复发布不会再次点击，请用户在平台确认后再决定。' };
      return;
    }
    if (readOnly && /NOT_SUBMITTED/.test(state) && !s.state) return;
    if (state) s.state = /NOT_FOUND_IN_MANAGEMENT/.test(state) ? 'REMOVED' : state;
    s.intentId = v.intent_id ?? v.intentId ?? s.intentId;
    s.message = v.message ?? v.note ?? undefined;
    s.error = v.error?.code ? { code: v.error.code, message: v.message ?? v.error.message } : undefined;
    if (/FAILED/.test(state)) noteFailure(s, { code: v.error?.code ?? 'PUBLISH_FAILED', message: v.message });
  }
  function noteFailure(s, r) {
    s.failures ??= {}; const k = r.code ?? 'PUBLISH_FAILED';
    s.failures[k] = (s.failures[k] ?? 0) + 1;
    s.error = { code: k, message: r.message };
    if (s.failures[k] >= 2) s.stuck = true; // AG-08 at the pipeline level: no third identical attempt
    if (!MAYBE_SUBMITTED.test(String(s.state)) && !RESUMABLE.test(String(s.state))) s.state = 'FAILED';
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
        return {schema_version:'huizuo-task-status.v1',pipelineStatus:{id:pipeline.id,status:pipeline.status,stage:pipeline.stage,
          kind:pipeline.kind,jobId:null,localJobId:pipeline.data.task?.taskId??pipeline.data.taskId??null,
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
      const result=await step(exec,sid,rec,p,'status','ark_generation_status',{jobId});
      if (!result.ok) return attention(sid,rec,p,result,{retryable:false});
      const value=result.value;
      if (!value || value.durableJobId!==jobId || !Number.isSafeInteger(value.revision) || value.revision<1 || typeof value.phase!=='string' || !/^[A-Z][A-Z_]{1,63}$/.test(value.phase))
        return attention(sid,rec,p,{code:'GENERATION_STATUS_INVALID',message:'未取得与原任务匹配的持久状态。'},{retryable:false});
      const generationStatus=projectGenerationStatus(value);
      finish(sid,rec,p,'DONE');
      return {schema_version:'huizuo-task-status.v1',generationStatus,note:'只读原任务持久状态；未准备、确认、提交、重试或查询供应商。'};
    }
    const summaries = () => Object.values(rec.pipelines ?? {}).filter(x => x.kind !== 'lookup').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).slice(-6)
      .map(x => ({ id: x.id, kind: x.kind, status: x.status, stage: x.stage, ...(x.kind === 'produce' ? { version: x.data.version ?? null, manifestPath: x.data.manifestPath ?? null, ...(x.data.trim ? { trim: x.data.trim } : {}) } : {}),
        ...(x.kind === 'seedance' ? { jobId: x.data.durableJobId ?? null, jobPath: x.data.jobPath ?? null, estimateCny: x.data.estimateCny ?? null, video: x.data.video ?? null } : {}),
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
        const r = await step(exec, sid, rec, p, 'status', 'platform_publish_status_read', { manifestPath: s.manifestPath ?? manifestPath, platform: pf, intentId: s.intentId });
        if (r.ok) { if (!takeRows(r.value, [pf], key => p.data.platforms[key], false, true)) takePlatform(s, r.value, true); reads[pf] = { state: r.value.state, management: r.value.management_row?.status ?? null, original_page: r.value.original_page ?? null }; }
        else reads[pf] = { error: r.code };
        if (r.ok) s.looked = manifestPath;
      }
      save(sid, rec);
    }
    return { schema_version: 'huizuo-task-status.v1', task: { taskId: rec.identity?.taskId ?? null, work: rec.identity?.displayId ?? rec.identity?.workId ?? null, latestVersion: rec.identity?.latestVersion ?? null }, pipelines: summaries(), ...(existing ? { existing_work: existing } : {}), ...(Object.keys(reads).length ? { platform_reads: reads } : {}), note: '只读结果；不会上传、提交或付费。' };
  }

  // ------------------------------------------------------------------ helpers and registration
  function projectGenerationStatus(value) {
    const result=Object.fromEntries(['schemaVersion','durableJobId','revision','phase','code','updatedAt','elapsedMs','queuePosition','taskIdKnown','canCancel','providerOutcome','providerBill','memberCharge'].filter(k=>Object.hasOwn(value,k)).map(k=>[k,value[k]]));
    if(value.recovery!==undefined){validateGenerationStatus(value,value.durableJobId);result.recovery=structuredClone(value.recovery);}
    // C-9: the state machine's public view (state, queue position, time in queue, block reason, provider task ID).
    if(value.lifecycle!==undefined){validateGenerationStatus(value,value.durableJobId);result.lifecycle=structuredClone(value.lifecycle);}
    if(Object.hasOwn(value,'providerError')) {
      const e=value.providerError;
      result.providerError=e && ['InvalidParameter','InvalidRequest','AuthenticationError','PermissionDenied','InvalidApiKey'].includes(e.code)
        && ['submission','model','content','resolution','ratio','duration','generate_audio','return_last_frame','watermark','output_format','omni_reference_task_type'].includes(e.field)
        && e.retryable===false && [400,401,403,422].includes(e.httpStatus)
        ? {code:e.code,field:e.field,retryable:false,httpStatus:e.httpStatus}:null;
    }
    const tokens=n=>Number.isSafeInteger(n)&&n>=0;
    if (Object.hasOwn(value,'usage')) {
      const u=value.usage;
      result.usage=u && tokens(u.completionTokens) && (u.totalTokens===null || tokens(u.totalTokens))
        ? {completionTokens:u.completionTokens,totalTokens:u.totalTokens} : null;
    }
    if (Object.hasOwn(value,'usageCost')) {
      const u=value.usageCost,fields=['schema_version','catalog_revision','catalog_sha256','model','resolution','input_video_ms','completion_tokens','rate_micro_cny_per_million','currency','amount_scale','amount_units','rounding','basis','scope','provider_bill'];
      result.usageCost=u && u.schema_version==='ark-usage-cost.v1' && Number.isSafeInteger(u.catalog_revision) && u.catalog_revision>0
        && typeof u.catalog_sha256==='string' && /^[a-f0-9]{64}$/.test(u.catalog_sha256)
        && typeof u.model==='string' && /^[a-z0-9][a-z0-9-]{1,99}$/.test(u.model) && ['480p','720p','1080p','4k'].includes(u.resolution)
        && u.input_video_ms===0 && typeof u.completion_tokens==='string' && /^(0|[1-9][0-9]{0,15})$/.test(u.completion_tokens)
        && typeof u.rate_micro_cny_per_million==='string' && /^[1-9][0-9]{0,24}$/.test(u.rate_micro_cny_per_million)
        && typeof u.amount_units==='string' && /^(0|[1-9][0-9]{0,39})$/.test(u.amount_units)
        && u.currency==='CNY' && u.amount_scale===1000000 && u.rounding==='CEILING_MICRO_CNY'
        && u.basis==='USAGE_AT_FROZEN_RATE' && u.scope==='VIDEO_TOKENS_ONLY' && u.provider_bill==='UNKNOWN'
        ? Object.fromEntries(fields.map(k=>[k,u[k]])) : null;
    }
    return result;
  }
  function reply(p, message, data = {}) { return { pipeline: p.id, status: p.status, message, ...(p.data.durableJobId?{jobId:p.data.durableJobId,...(p.data.taskId?{localJobId:p.data.taskId}:{})}:{}), ...data }; }
  function fail(code, message, field) { return { status: 'NEEDS_INPUT', error: { code, message, field, expected:message, hint:'只修正指出的输入字段；不重试已提交任务。', retryable: true } }; }
  function attention(sid, rec, p, r, { retryable, note } = {}) {
    const { diagnostics, ...context } = errorContext(r, r.diagnostics);
    const ingestHint = Object.hasOwn(INGEST_HINTS, r.code) ? INGEST_HINTS[r.code] : undefined;
    const next = ingestHint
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
    const mustStop = ingestHint || r.code === 'MEMBERSHIP_INSUFFICIENT_BALANCE' || /UNCERTAIN|UNKNOWN/.test(String(r.code));
    const error = { ...(p.kind.startsWith('seedance') && SEEDANCE_ERROR_FIELDS[r.code] ? {field:r.field??SEEDANCE_ERROR_FIELDS[r.code],...(Number.isSafeInteger(r.line)?{line:r.line}:{})} : {}), code: r.code ?? 'UNKNOWN', message: String(r.message ?? '').slice(0, 300), ...context,
      hint: next, retryable: mustStop ? false : (retryable ?? false) };
    finish(sid, rec, p, 'NEEDS_ATTENTION', { lastError: { ...error, ...(diagnostics ? { diagnostics } : {}) } });
    return { pipeline: p.id, status: 'NEEDS_ATTENTION', stage: p.stage, error, ...(p.data.problemReceipt?{problemReceipt:structuredClone(p.data.problemReceipt)}:{}), ...(p.kind==='seedance'&&p.data.durableJobId?{jobId:p.data.durableJobId,...(p.data.taskId?{localJobId:p.data.taskId}:{})}:{}), ...(diagnostics ? { diagnostics } : {}), ...(note ? { note } : {}), next };
  }
  function attentionUnknown(sid, rec, p, stage) {
    return attention(sid, rec, p, { code: 'OUTCOME_UNKNOWN', message: `上次${stage}在返回前中断，结果未知；已只读核对，未重复执行。` }, { retryable: false });
  }

  const impl = { produce_video: produceVideo, seedance_generate: seedance, publish: publishFlow, task_status: taskStatus };
  for (const [name, def] of Object.entries(TOOL_DEFS)) {
    ctx.tools.register({ name, description: def.description, parameters: def.parameters, output,
      async execute(args, exec) {
        const sid = sidOf(exec);
        const readOnly=name==='task_status';
        if (!readOnly&&active.has(sid)) return { status: 'NEEDS_ATTENTION', error: { code: 'PIPELINE_BUSY', message: '本任务流程仍在运行，可查询原任务状态；请等待原写入完成。', retryable: false } };
        if(!readOnly)active.add(sid);
        try {
          exec.signal?.throwIfAborted();
          const rec = records.get(sid);
          if(!readOnly){if (!rec.versions?.length) recordedRender(exec, rec);save(sid, rec);}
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
        } catch (e) { return { status: 'NEEDS_ATTENTION', error: { code: e?.code ?? 'PIPELINE_INTERNAL', ...(SEEDANCE_ERROR_FIELDS[e?.code] ? {field:e.field??SEEDANCE_ERROR_FIELDS[e.code],...(Number.isSafeInteger(e.line)?{line:e.line}:{}),...(e.field ? {stage:'prepare-input'} : {})} : {}), message: String(e?.message ?? e).slice(0, 200), ...(typeof e?.expected==='string'?{expected:e.expected,hint:e.hint}:{}), retryable: e?.retryable===true && typeof e?.expected==='string' } }; }
        finally { if(!readOnly)active.delete(sid); }
      } });
  }
  return { tools: PIPELINE_TOOLS };
}
