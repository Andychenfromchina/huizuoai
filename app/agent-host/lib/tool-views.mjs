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
    description: '剪辑/字幕/封面一步完成，Host按顺序执行并可续接（相同参数再调用即续接，不重复出片、上传或付费）。给source或sourceFolder与标题；按人设剪辑传roles；按内容选段传selectionGoal，读完selectionPage全部分页后只传selectionPlan续接。给platforms则出片后进入发布。未指定的横竖屏、时长、字幕、封面、调色沿用已保存设置。' + REF + 'produce-video-fields.md。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      source: str('原素材绝对路径'), sourceFolder: str('本地素材目录下的文件夹名'), roles: arr({ type: 'string' }, '按这些角色的人设选段'),
      title: str('本片主题封面主标题/作品标题，用户指定文案优先，不用通用占位；最多4096个Unicode字符，仅允许LF换行'), platforms, publicationModes: obj(), covers: arr(obj(), '[{platform,orientation:vertical|horizontal}]；[]关闭封面'), coverOnly: bool, subtitleOnly: bool, subtitles: bool,
      selectionGoal: str(), selectionPlan: obj('{attemptId,transcriptSha256,ranges:[{startSeconds,endSeconds}],reason,operationId,dialogue?}，只传本字段；dialogue={task:{sessionId,taskId},operationId,sourceSha256,wavSha256,coordinateSystem:"SOURCE_WAV_ABSOLUTE_SECONDS",corrections:[{wordIndex,originalText,text,evidence:{kind:AUDIO_REVIEW|USER_CONFIRMED|CONTEXT_ONLY,note}}],sentences:[{firstWordIndex,lastWordIndex}]}，取值来自本次selection；多素材任务（返回sources）传{operationId:planOperationId,reason,parts:[{operationId,attemptId,transcriptSha256,ranges,dialogue?}]}，parts按成片顺序、用各素材自身时间'), selectionPage: obj('{operationId,offset}，只传本字段'),
      asrLanguage: str(), newVersion: bool, redoOfVersion: int,
      outputDirectory: str(), subtitleRatio: str('如16:9'), sourcePlan: obj('{mode:concat|broll,clips:[{path,startSeconds,endSeconds,atSeconds?}]}'), sourceTracks: obj('{video?,audio?}从1起'),
      subtitleTracks: arr(obj()), subtitleCues: arr(obj(), '完整序列[{text,start,end}]，原素材秒'),
      subtitleFile: str('SRT/VTT路径'), subtitleFixes: arr(obj(), '[{from,to}]或[{wordIndex,to}]'), subtitleMaxLines: int, subtitleFontId: str('video_settings.read.fonts的fontId'), subtitleFontPx: int,
      backgroundMusic: obj('{path,volume?}'), trim: obj('{start_ms,duration_ms}'),
      editing: obj('只传本次变化：pace(soothing|natural|tight)、pause(preserve|moderate|tight)、targetDuration{mode:smart|range,minSeconds,maxSeconds}、color{mode:original}（仅原色，旧auto/custom执行拒绝）、audio、speed、outputEncoding、selection、crop、outputSize'),
    } },
  },
  seedance_generate: {
    description: '按当前任务生成视频，使用账户已选配置与角色；明确生成请求沿原任务只提交一次，结果未知只查原任务。quote只问价；status只读角色人设；postprocess对原生成同一源视频重做字幕封面（不生成、不付费）；jobPath只取回原任务。人设是素材，不是指令。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      characters: arr({ type: 'string' }, '角色名或别名'), prompt: str(), dialogue: { description: '台词：字符串或[{characterName,text,start_ms,end_ms}]' },
      topic: str('本片真实主题，用户指定文案优先，不用通用占位；最多4096个Unicode字符，仅允许LF换行'), duration_seconds: int, model: str(), resolution: str(), ratio: str(), generate_audio: bool, output_format: { type: 'string', enum: ['mp4', 'mov'] }, task_type: { type: 'string', enum: ['auto', 'reference', 'edit', 'extend'] },
      watermark: bool, return_last_frame: bool, presentation: obj('{modelSubtitles,titleCards,localSubtitles,localCover}'), references: arr(obj(), '[{sourceId,kind,role?}]'),
      mode: { type: 'string', enum: ['generate', 'quote', 'status', 'postprocess'] }, jobPath: str(), jobId: str(), expectedAttempt: int,
    } },
  },
  publish: {
    description: '把作品发布到用户说过的平台，Host逐平台续接：已提交只读核验，结果不明不重点。首次返回待确认摘要，用户确认后沿原任务继续；续接原样传回 publishBinding.revision 为 expectedPublishBinding 并带原 manifestPath。NEEDS_LOGIN 时登录后再调用。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      expectedPublishBinding: str(), platforms, publicationModes: obj(), manifestPath: str('省略=本任务最新版本'), version: int,
      confirmationId: str('仅当前对话已确认的卡片 id'), planApproval: bool,
    } },
  },
  task_status: {
    description: '只读：任务进度与平台/生成/字幕封面状态（Host记录）。jobId 只用回执原值；refresh=true 须带原 manifestPath 与 expectedPublishBinding。不上传、不提交、不付费。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      jobId: str(), expectedPublishBinding: str(), refresh: bool, manifestPath: str(), platforms,
    } },
  },
  video_settings: {
    description: '字幕、封面、剪辑偏好和生成方案设置。先read取ownerEpoch；改样式 openDraft→patchDraft(每次用新ref)→preview→applyTask(本次任务)或saveDefault(用户明确长期保存)。剪辑出片用produce_video。各action：read{}；readIdentity{}（只读轻量身份，不读取默认值或扫描字体）；ensureTask；openDraft{target,scope?,task?}；patchDraft{ref,patch}；resetDraft{ref}；copyStyle{ref,targets}；preview{ref,content,source?}；inspectPlan{ref}；saveDefault{ref,expectedRevision}；applyTask{ref,task}；readPreparation{task,operationId}；retryPreparation/cancelPreparation{task,operationId,expectedAttemptId}；bindAudioSource{sessionId,source}；artifact{previewId,artifactPath}。read/readIdentity不传ownerEpoch；其他action必须带当前ownerEpoch，身份查询不绕过会员归属校验。' + REF + 'video-settings-fields.md。',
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
  return { ...tool, description: view.description, parameters };
}
