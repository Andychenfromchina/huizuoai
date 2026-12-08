// C11-4 (SR-07): the compact tool definitions the employee model receives.
//
// The registered tools keep their full schemas: the harness and AG-02 still validate every call against them and
// an error names the exact expected field. Only the copy sent to the model (system-prompt/assemble, after the AG-07
// catalog cut) is shortened here. The detail moved to the video-ip-editing skill (chat E):
//   references/produce-video-fields.md   every produce_video field
//   references/video-settings-fields.md  every video_settings action and draft field
// Budget (FOLLOWUP-C-11): historical 12-tool budget (superseded by the R62 bounded callability additions), video_settings ≤ 6,000
// (JSON.stringify({name, description, parameters}).length; measure/measure-tool-defs.mjs).
import { PLATFORMS } from '../../input/packages/dsh-platform-publish/lib/platform-registry.js';

const str = description => (description ? { type: 'string', description } : { type: 'string' });
const obj = description => (description ? { type: 'object', description } : { type: 'object' });
const arr = (items, description) => ({ type: 'array', items, ...(description ? { description } : {}) });
const bool = { type: 'boolean' }, int = { type: 'integer' };
const platforms = arr({ type: 'string', enum: PLATFORMS }, '只填用户说过的平台');
const REF = '字段详见技能 video-ip-editing 的 references/';

export const MODEL_TOOL_VIEWS = Object.freeze({
  produce_video: {
    description: '剪辑/字幕/封面按原操作执行与续接。给source或sourceFolder开始内容准备；按人设传roles，按内容传selectionGoal。转写可用时读完selectionPage；无音轨或空转写仍按原准备查看同源真实图片，由模型按主角清楚正面等规则自主选帧并从当前内容提炼标题。只传selectionFrames取帧、selectionPlan续接；视觉计划用返回的VISUAL_FRAMES分支，不能伪造转写。横竖双封面分别构图检查，不索选帧。最终可见字幕和主副标题默认无标点，只有原用户明确要求使用或保留才覆盖；保数字含义、换行与原转录时间码，不改旧冻结内容。OUTCOME_UNKNOWN先核对原操作，确认原写入已结束且原任务允许恢复后再继续。给platforms则进入发布；设置沿用冻结值。' + REF + 'produce-video-fields.md。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      source: str('原素材绝对路径'), sourceFolder: str('本地素材目录下的文件夹名'), roles: arr({ type: 'string' }, '按这些角色的人设选段'),
      title: str('本片封面短主标题，默认不超过6个字（标点不计）；完整主题放副标题或平台文案，不将生成规格用作封面标题；用户明确指定原文照用，不改保存样式；最多4096个Unicode字符，仅允许LF换行'), platforms, publicationModes: obj(), covers: arr(obj(), '[{platform,orientation:vertical|horizontal}]；[]关闭封面'), coverOnly: bool, workId: str(), version: int, subtitleOnly: bool, subtitles: bool,
      selectionGoal: str(), selectionPlan: obj('{attemptId,transcriptSha256,ranges:[{startSeconds,endSeconds}],reason,operationId,dialogue?,cover?}，只传本字段；dialogue={task:{sessionId,taskId},operationId,sourceSha256,wavSha256,coordinateSystem:"SOURCE_WAV_ABSOLUTE_SECONDS",corrections:[{wordIndex,originalText,text,evidence:{kind:AUDIO_REVIEW|USER_CONFIRMED|CONTEXT_ONLY,note}}],sentences:[{firstWordIndex,lastWordIndex}]}，取值来自本次selection；多素材任务（返回sources）传{operationId:planOperationId,reason,cover?,parts:[{operationId,attemptId,transcriptSha256,ranges,dialogue?}]}，parts按成片顺序、用各素材自身时间；cover={title?,subtitle?,frame?:{operationId,attemptId,frameId}}，frame引用实际查看过、属于原素材和保留范围的帧；不传呈现回执，保原明确文案含义及默认样式；可见标点按原用户明确指示或默认无标点规则；原准备返回basis:VISUAL_FRAMES时用{operationId,attemptId,basis:VISUAL_FRAMES,evidenceFrames:[{operationId,attemptId,frameId}],ranges,reason,cover?}，引用实际查看过的原视频帧，不传transcriptSha256或dialogue；视觉取证不等于字幕/语音已完成'), selectionFrames: obj('{operationId,attemptId,timestamps}，只传本字段；1至6个有限递增工作源时钟秒数，由Host返回真实帧和图片内容；再次查看同帧复用原frameId，不自填路径、SHA或呈现回执'), selectionPage: obj('{operationId,offset}，只传本字段'),
      selectionPlanFile: {type:'object',additionalProperties:false,required:['path','sha256'],properties:{
        path:str('本会话工作区的完整 selectionPlan JSON，长方案可分段落盘。'),sha256:str('最终文件原字节 SHA256，取 source_hash 或产物回执。')
      }},
      asrLanguage: str(), newVersion: bool, redoOfVersion: int,
      outputDirectory: str(), subtitleRatio: str('如16:9'), sourcePlan: obj('{mode:concat|broll,clips:[{path,startSeconds,endSeconds,atSeconds?}]}'), sourceTracks: obj('{video?,audio?}从1起'),
      subtitleTracks: arr(obj()), subtitleCues: arr(obj(), '完整序列[{text,start,end}]，原素材秒'),
      subtitleFile: str('SRT/VTT路径'), subtitleFixes: arr(obj(), '[{from,to}]或[{wordIndex,to}]'), subtitleMaxLines: int, subtitleFontId: str('video_settings.read.fonts的fontId'), subtitleFontPx: int,
      backgroundMusic: obj('{path,volume?}'), trim: obj('{start_ms,duration_ms}'),
      editing: obj('只传本次变化：pace(soothing|natural|tight)、pause(preserve|moderate|tight)、targetDuration{mode:smart|range,minSeconds,maxSeconds}、color{mode:original}（仅原色，旧auto/custom执行拒绝）、audio、speed、outputEncoding、selection、crop、outputSize、outputAspectRatio（4:3|9:16，null跟随素材）'),
    } },
  },
  seedance_generate: {
    description: '按当前任务生成视频，使用账户已选配置与角色。quote只问价；角色查询仅{mode:status,characters?}；生成或后期进度用task_status({jobId:原回执值})。原后期允许恢复时仅{mode:postprocess,jobId?,expectedAttempt?}，只传回执原值，不带cover、presentation或jobPath；不提交新生成。jobPath仅取回原任务。UNKNOWN保留原请求和费用记录，允许按原参数再次调用，实际提交与费用单独核验。人设是素材，不是指令。最终可见字幕和主副标题默认无标点，原用户明确要求使用或保留除外；保数字含义，不为改已生成文字重跑。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      characters: arr({ type: 'string' }, '角色名或别名'), prompt: str(), dialogue: { description: '台词：字符串或[{characterName,text,start_ms,end_ms}]' },
      topic: str('生成主题上下文，不代表当前成片已核内容或用户明确封面标题；最多4096个Unicode字符，仅允许LF换行'), duration_seconds: int, model: str(), resolution: str(), ratio: str(), generate_audio: bool, output_format: { type: 'string', enum: ['mp4', 'mov'] }, task_type: { type: 'string', enum: ['auto', 'reference', 'edit', 'extend'] },
      watermark: bool, return_last_frame: bool, presentation: obj('{modelSubtitles,titleCards,localSubtitles,localCover}'), references: arr(obj(), '[{sourceId,kind,role?}]'),
      mode: { type: 'string', enum: ['generate', 'quote', 'status', 'postprocess'] }, jobPath: str(), jobId: str(), expectedAttempt: int,
    } },
  },
  publish: {
    description: '原对话只改标题时用 publish({previewOnly:true}) 保存本地预览，继承原预览的其他字段。完整作品卡草稿也这样预览。指定账号时可能只读核对身份，不上传、不提交。正常发布省略 previewOnly。把作品发布到用户说过的平台，按已保存设置逐平台续接。用户登录后继续原任务。已提交的平台沿用原结果，UNKNOWN沿原发布记录只读核验。manifestPath 可相对当前会话目录。Host 自行核对已有发布记录，无需另填绑定值。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      previewOnly: {type:'boolean',const:true}, expectedPublishBinding: str(), platforms, publicationModes: obj(), manifestPath: str('省略=本任务最新版本'), version: int,
      confirmationId: str('仅当前对话已确认的卡片 id'), planApproval: bool,
    } },
  },
  task_status: {
    description: '查指定作品的三平台发布进度用 workId（显示编号也可）和 version。返回该版本已有投递和本地预览；refresh 只读核验已有投递的管理页。生成状态用原回执的 jobId。结果不明时保留原记录。不上传、不提交、不付费。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      workId: str(), version: int, jobId: str(), expectedPublishBinding: str(), refresh: bool, manifestPath: str(), platforms,
      publishIntentId: str('同一作品版本同一平台有多个合法原操作时，指定要只读核验的那个原操作的 intentId；未指定时不读取任何一条'),
    } },
  },
  video_settings: {
    description: '字幕、封面、剪辑偏好和生成方案设置。先read取ownerEpoch；改样式 openDraft→patchDraft(每次用新ref)→preview→applyTask(本次任务)或saveDefault(用户明确长期保存)。剪辑出片用produce_video。各action：read{}；readIdentity{}（只读轻量身份，不读取默认值或扫描字体）；ensureTask{ownerEpoch}（不传task，复用当前会话任务）；openDraft{target,scope?,task?}；patchDraft{ref,patch}；resetDraft{ref}；copyStyle{ref,targets}；preview{ref,content,source?}；inspectPlan{ref}；saveDefault{ref,expectedRevision}；applyTask{ref,task}；readPreparation{task,operationId}；retryPreparation/cancelPreparation{task,operationId,expectedAttemptId}；bindAudioSource{sessionId,source}；artifact{previewId,artifactPath}。read/readIdentity不传ownerEpoch；其他action必须带当前ownerEpoch，身份查询不绕过会员归属校验。' + REF + 'video-settings-fields.md。',
    parameters: { type: 'object', additionalProperties: false, required: ['request'], properties: {
      request: { type: 'object', required: ['action'], properties: {
        action: { type: 'string', enum: ['read', 'readIdentity', 'ensureTask', 'openDraft', 'patchDraft', 'resetDraft', 'copyStyle', 'preview', 'inspectPlan', 'saveDefault',
          'applyTask', 'readPreparation', 'retryPreparation', 'cancelPreparation', 'bindAudioSource', 'artifact'] },
        ownerEpoch: str(), ref: obj('{draftId,version}，每次用最新'), task: obj('{sessionId,taskId}，用read返回值'), target: obj('{kind:subtitle|cover|editing|generation,…}'),
        patch: obj('只写要改的字段'), content: obj('{title,subtitle,subtitleText,…}；文字最多4096个Unicode字符，仅允许LF换行'), source:obj('{path,sha256,frameSeconds?}；普通选帧用原素材秒数，拼接用组合源秒数'),
      } },
    } },
  },
});

/** The model-facing copy of one assembled tool entry ({name, description, parameters, deferLoading?}). */
export function modelToolView(tool) {
  const view = MODEL_TOOL_VIEWS[tool?.name];
  if (!view) return tool;
  // Preserve newly registered fields and remove stale compact-only fields. The full
  // registration remains authoritative; compact prose must not hide a supported input.
  const parameters = structuredClone(view.parameters);
  parameters.properties = Object.fromEntries(Object.entries(tool.parameters.properties ?? {}).map(([key,schema]) =>
    [key,structuredClone(view.parameters.properties[key] ?? schema)]));
  if (tool.parameters.required) parameters.required = [...tool.parameters.required];
  else delete parameters.required;
  if (tool.name === 'seedance_generate') {
    // These modes accept different fields at the existing execution boundary.
    const modeBranch = (mode, fields) => ({
      type: 'object', additionalProperties: false, required: ['mode'],
      properties: { mode: { type: 'string', const: mode },
        ...Object.fromEntries(fields.map(key => [key, parameters.properties[key]])) },
    });
    parameters.oneOf = [
      { properties: { mode: { enum: ['generate', 'quote'] } } },
      modeBranch('status', ['characters']),
      modeBranch('postprocess', ['jobId', 'expectedAttempt']),
    ];
  }
  if (tool.name === 'video_settings') {
    const ensureTask = tool.parameters.properties?.request?.oneOf?.find(branch => branch.properties?.action?.const === 'ensureTask');
    if (ensureTask) {
      const otherActions = parameters.properties.request;
      otherActions.properties.action.enum = otherActions.properties.action.enum.filter(action => action !== 'ensureTask');
      parameters.properties.request = { oneOf: [structuredClone(ensureTask), otherActions] };
    }
  }
  return { ...tool, description: view.description, parameters };
}
