/** Official Remote service and existing model-tool consumers for video preferences. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { createHash } from 'node:crypto'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { safeError, RequestValidationError } from './validation.ts'
import { VideoSettingsEngine } from './engine.ts'
import { VideoSettingsStoreError } from './store.ts'
import type { VideoSettingsBindings, BoundVideoExecution, NamedGenerationPreparation } from './engine.ts'
import type { VideoSettingsRequest, VideoSettingsResponse, VideoWorksRequest, VideoWorksResponse, VideoWorkActionRequest, RenderReceipt, GenerationPreparationRequest, JsonValue, WorkWord } from './types.ts'
import type { RunReportSelector, RunReportEnvelope, RunReportStopRequest, RunReportStopResult, RunReportAccountRequest, RunReportRegenerateRequest, RunReportRegenerateResult } from './types.ts'
import type {} from './remote-codecs.ts'
import { videoSettingsParameters, videoSettingsRenderParameters, videoCardsParameters } from './tool-schema.js'

type WorkToolInput<T = VideoWorksRequest> = T extends { action: 'repair' | 'reviseSubtitle'; operationId: string }
  ? Omit<T, 'operationId'> & { operationId?: string } : T

export type * from './types.ts'
export { profileVideoRequest, recordPerformance, videoCorrelationId, validVideoTrace } from './performance.ts'
export type { VideoSettingsBindings } from './engine.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    videoSettings: VideoSettingsService
    videoSettingsBindings: VideoSettingsBindings
  }
}

/** A single member-bound implementation backs settings UI and existing conversations. */
export class VideoSettingsService extends TypertRemoteService {
  static inject = ['videoSettingsBindings', 'tools']
  private readonly engine: VideoSettingsEngine
  constructor(ctx: Context) {
    super(ctx, 'videoSettings')
    this.engine = new VideoSettingsEngine(ctx.videoSettingsBindings)
    ctx.effect(() => () => this.engine.close())
    for (const name of ['video_settings', 'video_settings_render', 'video_cards']) {
      ctx.effect(() => ctx.tools.register({
        name,
        description: name === 'video_cards'
          ? '读取当前会话已授权的视频卡片列表、具体版本和文件，或按用户要求继续原生成任务、只读查询原发布状态、修改字幕、修复作品。ownerEpoch 从 video_settings.read 获取；只使用已绑定的真实 workId/version。先读 detail；字幕 replacements 使用其中 proofread.words 的 wordIndex。草稿没有作品编号，旧版本可用不代表当前版本成功。授权绑定由界面完成。'
          : name === 'video_settings'
            ? '调整字幕、剪辑偏好或生成方案；平台封面样式仅设置界面可编辑保存，模型只能读取并修改文案/选帧，不能修改、应用或保存封面草稿。其他目标：read → openDraft/patchDraft → preview（生成方案用 inspectPlan）→ applyTask 或 saveDefault。先 read 获取 ownerEpoch；正式本地制作若 currentTask 为空，先 ensureTask 创建并读取真实任务，再原样用于制作。字幕明确六比例 ratio；保存传原 draft.baseRevision，每次修改使用新 ref。用户明确长期保存可直接 saveDefault，不二次确认。上传素材使用 UI 返回的 sourceId。剪辑/字幕/封面制作调用 video_settings_render。生成方案仅保存与检查，不触发付费生成或发布。'
            : '仅 render：先按会员默认、当前任务覆盖和可选 draftRefs 固定本次设置。封面只继承本次保存的平台横竖样式；模型传入封面草稿时必须与该样式完全相同，不能覆盖字号、坐标、间距或描边。原视频字幕缺少明确时间字幕、转写及 WAV 时先执行真实本地识别；明确时间字幕按原时间绘制并标注非 ASR，再冻结完整请求、预留原操作与作品版本，执行本地渲染。识别结果仍待人工校对；失败或重启先用 video_settings.readPreparation 查询，仅 canRetry=true 才可按用户要求 retryPreparation；reprocessRaw 复用原 raw，retryInference 才重新识别，不重新调用 render 造卡。先 read 取得当前会员、任务及版本；currentTask 为空时先调用 video_settings.ensureTask，任务 ID 必须来自 Host 返回值；source、transcriptRefs 和 wav 使用本机可读且哈希固定的绝对路径（可在工作区外），source 也可使用 UI 已绑定 sourceId；outputDirectory 可指定本机可写的绝对目录，Host 在其中新建 run，省略时使用会话 media-output。内置样片仅供 preview。重做指定同任务 redoOfVersion，产生新版本并保留旧文件；阶段失败保留已验证产物，不表示整项制作成功；纯封面只交付本地图片。不调用付费生成，不发布。',
        parameters: { ...(name === 'video_cards' ? videoCardsParameters : name === 'video_settings' ? videoSettingsParameters : videoSettingsRenderParameters) },
        output: { schema: { type: 'object' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
        execute: async (args, exec) => {
          if (!exec.agent) return { ok: false, action: 'read', error: safeError(Object.assign(new Error(), { code: 'VIDEO_SETTINGS_SESSION_REQUIRED' })) }
          if (name === 'video_cards') {
            if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).join() !== 'request') return { ok: false, action: 'list', error: safeError(new RequestValidationError('request', '仅包含 request 对象的工具参数'), true) }
            const input = (args as { request?: WorkToolInput }).request
            if (!input || !['list', 'detail', 'files', 'resumeGeneration', 'readPublication', 'reviseSubtitle', 'repair'].includes(input.action)) return { ok: false, action: 'list', error: safeError(Object.assign(new Error(), { code: 'VIDEO_SETTINGS_TOOL_ACTION_MISMATCH' })) }
            const request: VideoWorksRequest = input.action === 'reviseSubtitle' || input.action === 'repair'
              ? { ...input, operationId: input.operationId === undefined ? exec.callId : input.operationId } : input
            const response = await this.workCall(request, { sessionId: exec.agent.session.id, tool: { name, args } }, exec.signal)
            // The existing delivery observer consumes the same explicit render receipt.
            return response.ok && ['reviseSubtitle', 'repair', 'resumeGeneration'].includes(response.action) && 'result' in response ? response.result : response
          }
          let request = (args as { request?: VideoSettingsRequest } | null | undefined)?.request
          if (request?.action === 'render' && request.operationId === undefined) request = { ...request, operationId: exec.callId }
          const response = await this.engine.call(request, { sessionId: exec.agent.session.id, tool: { name, args },
            ...(request?.action === 'ensureTask' ? { callId: exec.callId } : {}) }, exec.signal)
          // Existing automatic delivery consumes the explicit receipt at the tool result root.
          return response.ok && (response.action === 'render' || response.action === 'retryPreparation' && response.render) ? response.render : response
        },
      }))
    }
  }
  /**
  * Queue capture retains the current member and settings revision; never Remote-configurable.
Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @returns - ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>
  */
  captureGenerationQueuePolicy(...args: Parameters<VideoSettingsEngine['captureGenerationQueuePolicy']>): ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']> {
    return this.engine.captureGenerationQueuePolicy(...args)
  }
  /**
  * Fresh current-member queue preference; private Host method, never a Remote endpoint.
Execute this operation through the member-owned video settings engine.
  * @returns - ReturnType<VideoSettingsEngine['readGenerationConcurrency']>
  */
  readGenerationConcurrency(): ReturnType<VideoSettingsEngine['readGenerationConcurrency']> {
    return this.engine.readGenerationConcurrency()
  }
  /**
  * Host-only current-member draft impact; no Remote method.
Execute this operation through the member-owned video settings engine.
  * @param configId - generation-plan configuration identity
  * @param captured - captured owner and current authority
  * @returns - ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>
  */
  readGenerationPlanImpact(configId: string, captured: { accountOwner: unknown; assertCurrent(): void }): ReturnType<VideoSettingsEngine['readGenerationPlanImpact']> {
    return this.engine.readGenerationPlanImpact(configId, captured)
  }
  /**
  * Execute one current-member operation through the generated Remote namespace.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<VideoSettingsResponse>
  * @typertProjectResult
  */
  @Remote
  call(request: VideoSettingsRequest, signal: AbortSignal): Promise<VideoSettingsResponse> {
    return this.engine.call(request, undefined, signal)
  }
  /**
  * Exact owned journal projection; no model-tool registration or task activation.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportEnvelope[]>
  */
  @Remote
  readRunReport(request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]> {
    const handler = this.engine.bindings.readRunReport
    if (!handler) throw Error('RUN_REPORT_UNAVAILABLE')
    return handler(request, signal)
  }
  /**
  * Trusted UI endpoint; intentionally absent from model tools.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportStopResult>
  */
  @Remote
  stopRunReport(request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult> {
    const handler = this.engine.bindings.stopRunReport
    if (!handler) throw Error('RUN_WORKER_UNAVAILABLE')
    return handler(request, signal)
  }
  /**
  * Fixed UI action; never a model tool.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportRegenerateResult>
  */
  @Remote
  regenerateRunReport(request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult> {
    const handler = this.engine.bindings.regenerateRunReport
    if (!handler) throw Error('RUN_WORKER_UNAVAILABLE')
    return handler(request, signal)
  }
  /**
  * Explicit UI-only account read; no model tool and no automatic subscription.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<JsonValue>
  */
  @Remote
  readRunReportAccount(request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue> {
    const handler = this.engine.bindings.readRunReportAccount
    if (!handler) throw Error('ACCOUNT_QUERY_UNAVAILABLE')
    return handler(request, signal)
  }
  /**
  * Private Host completion retains the original session and live work authority.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<VideoSettingsResponse>
  */
  async renderGenerationPostprocess(request: Extract<VideoSettingsRequest, { action: 'render' }>,
    caller: { sessionId: string }, control: {
      signal?: AbortSignal
      assertCurrent(): Promise<void>
      restoreCoverFrameAdmission?: true
    }): Promise<VideoSettingsResponse> {
    await control.assertCurrent()
    control.signal?.throwIfAborted()
    const isSessionRender = (value: VideoSettingsRequest) => value.action === 'render' && value.task.sessionId === caller.sessionId
    if (!isSessionRender(request)) throw Error('SOURCE_NOT_AUTHORIZED')
    const response = await this.engine.call(request, caller, control.signal, control.restoreCoverFrameAdmission === true)
    await control.assertCurrent()
    control.signal?.throwIfAborted()
    return response
  }
  /**
  * Existing Ark tool only: its real execution supplies the human source and call identity.
Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @param exec - actual tool execution context
  * @param control - cancellation and current-owner checks
  * @returns - Promise<JsonValue>
  */
  prepareGeneration(args: Omit<GenerationPreparationRequest, 'task' | 'operationId'> | Omit<NamedGenerationPreparation, 'task' | 'operationId'>, exec: ToolExecution, control: { readHuman: () => unknown; rightsRoot?: string }): Promise<JsonValue> {
    const validGenerationToolFields = (value: unknown) => value !== null && typeof value === 'object'
      && Object.keys(value).every(key => ['settingsDraft', 'selection', 'topic', 'cover', 'platformCopy', 'basePromptPath', 'dialoguePath'].includes(key))
    if (!exec.agent || typeof exec.callId !== 'string' || !exec.callId || !validGenerationToolFields(args)) throw Error('GENERATION_TOOL_INPUT_INVALID')
    const sessionId = exec.agent.session.id
    // One genuine tool call identifies one production intent; retries retain the same task and operation.
    const taskId = `generation-${createHash('sha256').update(JSON.stringify([sessionId, exec.callId])).digest('hex').slice(0, 24)}`
    return this.engine.prepareGeneration({ ...args, task: { sessionId, taskId }, operationId: exec.callId },
      { sessionId }, {
        readHuman: control.readHuman,
        ...(control.rightsRoot === undefined ? {} : { rightsRoot: control.rightsRoot }),
        signal: exec.signal,
      })
  }
  /**
  * Work service supplies the stored version and its live grant lease.
Execute this operation through the member-owned video settings engine.
  * @param request - exact operation request
  * @param bound - exact work and execution binding
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<RenderReceipt>
  */
  repairWork(request: Extract<VideoWorkActionRequest, { action: 'repair' | 'reviseSubtitle' }>, bound: BoundVideoExecution,
    caller: { sessionId: string } | undefined, control: {
      signal?: AbortSignal
      assertCurrent(): Promise<void>
      readBase?(version: number): Promise<BoundVideoExecution>
    }): Promise<RenderReceipt> {
    return this.engine.repairWork(request, bound, caller, control)
  }
  /**
  * Safe word indices are read from the same stored inputs used by subtitle revision.
Execute this operation through the member-owned video settings engine.
  * @param bound - exact work and execution binding
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<{ sourceSha256: string; transcriptSha256s: string[]; words: WorkWord[] }>
  */
  proofreadWork(bound: BoundVideoExecution, caller: { sessionId: string } | undefined,
    control: { signal?: AbortSignal; assertCurrent(): Promise<void> }): Promise<{
    sourceSha256: string
    transcriptSha256s: string[]
    words: WorkWord[]
  }> {
    return this.engine.proofreadWork(bound, caller, control)
  }
  /**
  * Host-only word-level read projection for a version sealed as authored whole sentences; deliberately
  * not a Remote method and never a model tool. The engine keeps the caller, assertCurrent,
  * readBase/readSourceSession and current-member checks, so this forwards the exact call shape the
  * Host adapter uses without widening any authority.
Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @returns - ReturnType<VideoSettingsEngine['authoredCueTimeline']>
  */
  authoredCueTimeline(...args: Parameters<VideoSettingsEngine['authoredCueTimeline']>): ReturnType<VideoSettingsEngine['authoredCueTimeline']> {
    return this.engine.authoredCueTimeline(...args)
  }
  /**
  * Host-only exact working-source authority; deliberately not a Remote method.
Execute this operation through the member-owned video settings engine.
  * @param args - forwarded method arguments
  * @returns - ReturnType<VideoSettingsEngine['assertReportSource']>
  */
  assertReportSource(...args: Parameters<VideoSettingsEngine['assertReportSource']>): ReturnType<VideoSettingsEngine['assertReportSource']> {
    return this.engine.assertReportSource(...args)
  }
  private async workCall(
    request: VideoWorksRequest,
    caller?: { sessionId: string; tool?: { name: string; args: unknown } },
    signal?: AbortSignal,
  ): Promise<VideoWorksResponse> {
    try {
      const handler = this.engine.bindings.works
      if (!handler) throw Error('VIDEO_WORKS_UNAVAILABLE')
      const response = await handler(request, caller, signal)
      if (response.ok && response.action === 'detail') return { ...response, work: { ...response.work,
        diagnostics: {
          ...response.work.diagnostics,
          items: response.work.diagnostics.items.map(item => ({
            ...item, message: safeError(Object.assign(new Error(), { code: item.code })).message,
          })),
        } } }
      return response
    } catch (error) {
      const raw = error instanceof Error && 'code' in error ? error.code : error instanceof Error ? error.message : null
      const code = typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(raw) ? raw : 'VIDEO_WORKS_FAILED'
      const action = (request as VideoWorksRequest | null | undefined)?.action ?? 'list'
      if ((action === 'repair' || action === 'reviseSubtitle') && ['MEMBERSHIP_LOGIN_REQUIRED','MEMBER_CHANGED'].includes(code)) {
        return { ok:false,action,error:{ ...safeError(error),field:'binding.member' } }
      }
      if (code === 'LOCAL_RENDER_BINDING_UNAVAILABLE' && error instanceof Error && 'missingBinding' in error) {
        const labels: Record<string,string> = { task:'原任务',version:'作品版本',writer:'本地渲染写入器',preparation:'原制作记录',source:'源文件',member:'当前会员' }
        const missing = error.missingBinding
        if (typeof missing === 'string' && Object.hasOwn(labels, missing)) {
          const label = labels[missing]
          if (label !== undefined) return { ok: false, action,
            error: { ...safeError(error), field: 'binding.' + missing, message: '本地渲染缺少绑定：' + label + '。' } }
        }
      }
      return { ok: false, action, error: safeError(error instanceof VideoSettingsStoreError && code === 'WRITE_FAILED' ? error : Object.assign(new Error(), { code, details: error instanceof Error && 'details' in error ? error.details : undefined })) }
    }
  }
  /**
   * Library and conversation consumers share the same ledger and authority checks.
   * Execute this operation through the member-owned video settings engine.
   * @param request - exact operation request
   * @param signal - caller cancellation for this operation
   * @returns - Promise<VideoWorksResponse>
   * @typertCodec request ./remote-codecs#videoWorksRequest
   * @typertCodec result ./remote-codecs#videoWorksResult
   */
  @Remote
  works(request: VideoWorksRequest, signal: AbortSignal): Promise<VideoWorksResponse> {
    return this.workCall(request, undefined, signal)
  }
}
export default VideoSettingsService
