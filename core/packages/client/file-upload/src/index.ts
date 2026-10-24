/** Host file-upload service: streamed intake and Agent-scoped staged receipts. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { CommandFileReceiptResolver } from '@deepseek-ai/dsh-commands'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { handleFileUploadHttp } from './http-route.ts'
import { FILE_UPLOAD_PATH } from './protocol.ts'
import type { EncodedFileUploadRequest, FileUploadReceiptId, FileUploadValue } from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host storage and staged-receipt service for browser file uploads. */
    fileUploads: FileUploads
  }
}

interface StagedFileUpload {
  readonly file: FileAttachmentRef
  /** Prompt that accepted this receipt; absent until successful admission. */
  requestId?: string
}

/** Resolve or resume the ordinary Agent that owns one Session identity. */
export type AgentResolver = (sessionId: SessionId) => Promise<Agent>

/** Host-owned reservation for one media intake; released after storage settles. */
export interface MediaUploadLease {
  check(): Promise<void>
  release(): void
}
export type MediaUploadPreflight = (request: {
  readonly agent: Agent
  readonly sourceBytes: number
  readonly signal?: AbortSignal
}) => Promise<MediaUploadLease>

/** Prompt receipt binding that restores its previous owners unless delivery commits it. */
export interface PromptFileBinding extends Disposable {
  /** Keep the receipt bindings until queue or history observation retires them. */
  commit(): void
}

class PromptFileBindingGuard implements PromptFileBinding {
  private settled = false

  constructor(private readonly rollback: () => void) {}

  commit(): void {
    this.settled = true
  }

  [Symbol.dispose](): void {
    if (this.settled) return
    this.settled = true
    this.rollback()
  }
}

/** Host service owning upload storage and Agent-scoped staged receipts. */
export class FileUploads extends TypertRemoteService {
  static inject = ['agents', 'attachments', 'commands', 'connection']

  private readonly stagedFiles = new WeakMap<Session, Map<FileUploadReceiptId, StagedFileUpload>>()
  private agentResolver: AgentResolver | undefined
  private mediaPreflight: MediaUploadPreflight | undefined

  /** @param ctx - Host context carrying Agent, attachment, command, and Connection services. */
  constructor(ctx: Context) {
    super(ctx, 'fileUploads')
    const resolve: CommandFileReceiptResolver = (agent, receiptId) =>
      this.resolve(agent, receiptId as FileUploadReceiptId)
    ctx.effect(
      () => ctx.commands.registerFileReceiptResolver(resolve),
      'file-upload: command file receipt resolver',
    )
    ctx.effect(
      () => ctx.connection.fetch.register({
        path: FILE_UPLOAD_PATH,
        methods: ['POST'],
        requestBody: 'streaming',
        fetch: request => handleFileUploadHttp(this, request),
      }),
      'file-upload: streaming route',
    )
    ctx.on('session/event', (session, event) => { this.observeSessionEvent(session, event) })
    ctx.on('session/disposed', (session) => { this.stagedFiles.delete(session) })
  }

  /**
   * Register the ordinary-Session resolver used when a raw upload addresses a cold Session.
   * @param resolve - resolver that returns the exact live Agent or throws a Remote error.
   * @returns disposer removing this resolver.
   */
  registerAgentResolver(resolve: AgentResolver): () => void {
    if (this.agentResolver !== undefined) throw new Error('file-upload: Agent resolver is already registered')
    this.agentResolver = resolve
    return () => {
      if (this.agentResolver === resolve) this.agentResolver = undefined
    }
  }

  /** Register the installed Host's real-volume media admission policy. */
  registerMediaPreflight(preflight: MediaUploadPreflight): () => void {
    if (this.mediaPreflight !== undefined) throw new Error('file-upload: media preflight is already registered')
    this.mediaPreflight = preflight
    return () => { if (this.mediaPreflight === preflight) this.mediaPreflight = undefined }
  }

  /**
   * Persist one encoded upload and stage it under the Agent receiver selected by Typert.
   * @param agent - receiving Agent resolved from the Remote Agent scope.
   * @param request - canonical base64 bytes and optional display name.
   * @param signal - caller cancellation before storage begins.
   * @returns the staged receipt and durable file reference.
   */
  @Remote('upload')
  upload(agent: Agent, request: EncodedFileUploadRequest, signal: AbortSignal): Promise<FileUploadValue> {
    signal.throwIfAborted()
    return this.commit(agent, async () => {
      const save = () => this.ctx.attachments.admitEncodedFile({
        data: request.data,
        ...(request.name === undefined ? {} : { name: request.name }),
      })
      if (!mediaUpload(request)) return save()
      if (typeof request.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(request.data)) {
        throw mediaFailure('MEDIA_UPLOAD_SIZE_INVALID')
      }
      const bytes = Buffer.from(request.data, 'base64')
      if (bytes.toString('base64') !== request.data) throw mediaFailure('MEDIA_UPLOAD_SIZE_INVALID')
      return this.withMediaPreflight(agent, bytes.length, signal, async () => save())
    })
  }

  /**
   * Persist raw chunks for one Session without aggregating the upload.
   * @param request - Session identity, ordered bytes, cancellation, and optional display name.
   * @returns the staged receipt and durable file reference.
   */
  async uploadStream(request: {
    readonly sessionId: SessionId
    readonly data: AsyncIterable<Uint8Array>
    readonly signal?: AbortSignal
    readonly name?: string
    readonly purpose?: 'media'
    readonly sourceBytes?: number
  }): Promise<FileUploadValue> {
    const agent = await this.resolveAgent(request.sessionId)
    return this.commit(agent, async () => {
      const save = (data: AsyncIterable<Uint8Array>) => this.ctx.attachments.saveFileStream({
        data,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        ...(request.name === undefined ? {} : { name: request.name }),
      })
      if (!mediaUpload(request)) return save(request.data)
      const sourceBytes = request.sourceBytes
      if (sourceBytes === undefined || !Number.isSafeInteger(sourceBytes) || sourceBytes < 0) throw mediaFailure('MEDIA_UPLOAD_SIZE_INVALID')
      return this.withMediaPreflight(agent, sourceBytes, request.signal, check =>
        save(countedMediaChunks(request.data, sourceBytes, check)))
    })
  }

  private async withMediaPreflight<T>(agent: Agent, sourceBytes: number, signal: AbortSignal | undefined,
    save: (check: () => Promise<void>) => Promise<T>): Promise<T> {
    const preflight = this.mediaPreflight
    if (preflight === undefined) throw mediaFailure('MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE')
    const checkLive = () => {
      signal?.throwIfAborted()
      this.assertOrdinaryAgent(agent)
      if (this.ctx.agents.get(agent.id) !== agent) throw mediaFailure('MEDIA_UPLOAD_SESSION_CHANGED')
      if (this.mediaPreflight !== preflight) throw mediaFailure('MEDIA_UPLOAD_PREFLIGHT_UNAVAILABLE')
    }
    checkLive()
    let lease: MediaUploadLease | undefined
    try {
      lease = await preflight({ agent, sourceBytes, ...(signal === undefined ? {} : { signal }) })
      const check = async () => { checkLive(); await lease!.check(); checkLive() }
      await check()
      const result = await save(check)
      await check()
      return result
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const failure = error as { code?: unknown; details?: { requiredBytes?: unknown; availableBytes?: unknown } }
      if (typeof failure?.code === 'string') throw mediaFailure(failure.code, failure.details)
      throw error
    } finally {
      lease?.release()
    }
  }

  /**
   * Resolve one staged receipt inside its receiving Agent scope.
   * @param agent - receiving Agent.
   * @param receiptId - opaque receipt minted for one completed upload.
   * @returns durable file reference, or `undefined` for an unknown or foreign receipt.
   */
  resolve(agent: Agent, receiptId: FileUploadReceiptId): FileAttachmentRef | undefined {
    this.assertAgentScope(agent)
    return this.stagedFiles.get(agent.session)?.get(receiptId)?.file
  }

  /**
   * Bind receipts while one prompt enters an Agent inbox.
   * Disposal restores every prior binding unless the caller commits successful delivery.
   * @param agent - receiving Agent.
   * @param receiptIds - distinct staged receipts referenced by the prompt.
   * @param requestId - prompt identity later observed in queue or history.
   * @returns binding kept after commit until queue or history observation retires its receipts.
   */
  bindPrompt(
    agent: Agent,
    receiptIds: readonly FileUploadReceiptId[],
    requestId: string,
  ): PromptFileBinding {
    this.assertAgentScope(agent)
    const staged = this.stagedFiles.get(agent.session)
    const bound = receiptIds.map((receiptId) => {
      const upload = staged?.get(receiptId)
      if (upload === undefined) throw fileNotStaged()
      return { upload, previous: upload.requestId }
    })
    for (const { upload } of bound) upload.requestId = requestId
    return new PromptFileBindingGuard(() => {
      for (const { upload, previous } of bound) {
        if (previous === undefined) delete upload.requestId
        else upload.requestId = previous
      }
    })
  }

  /**
   * Retire every receipt accepted by one removed queue occurrence.
   * @param agent - receiving Agent.
   * @param requestId - prompt identity carried by the queue occurrence.
   */
  retirePrompt(agent: Agent, requestId: string): void {
    this.assertAgentScope(agent)
    this.retire(agent.session, requestId)
  }

  private async commit(agent: Agent, save: () => Promise<FileAttachmentRef>): Promise<FileUploadValue> {
    this.assertOrdinaryAgent(agent)
    let file: FileAttachmentRef
    try {
      file = await save()
    } catch (error) {
      if (error instanceof RemoteError) throw error
      if (this.ctx.attachments.isAttachmentError(error)) {
        throw new RemoteError('session/attachment-invalid' as never, error.message, { reason: error.code } as never)
      }
      throw new RemoteError(
        'gateway/internal',
        `failed to store file upload: ${String(error)}`,
        {},
        { cause: error },
      )
    }
    if (this.ctx.agents.get(agent.id) !== agent) {
      throw new RemoteError(
        'session/not-found',
        `session "${agent.id}" was disposed before its file upload completed`,
        { sessionId: agent.id },
      )
    }
    let staged = this.stagedFiles.get(agent.session)
    if (staged === undefined) {
      staged = new Map()
      this.stagedFiles.set(agent.session, staged)
    }
    const receiptId = randomUUID() as FileUploadReceiptId
    staged.set(receiptId, { file })
    return { receiptId, file }
  }

  private async resolveAgent(sessionId: SessionId): Promise<Agent> {
    const live = this.ctx.agents.get(sessionId)
    if (live !== undefined) return live
    const resolver = this.agentResolver
    if (resolver === undefined) {
      throw new RemoteError('session/not-found', `session "${sessionId}" is not attached`, { sessionId })
    }
    return resolver(sessionId)
  }

  private assertAgentScope(agent: Agent): void {
    if (scopeOf(agent.ctx) !== agent) throw new Error('file-upload: operation requires the Agent\'s own scope')
  }

  private assertOrdinaryAgent(agent: Agent): void {
    this.assertAgentScope(agent)
    if (agent.session.header.origin === 'subagent') {
      throw new RemoteError(
        'subagent/attachment-invalid' as never,
        'subagent conversations do not accept file uploads',
        { reason: 'SUBAGENT_FILE_UNSUPPORTED' } as never,
      )
    }
  }

  private observeSessionEvent(session: Session, event: SessionEvent): void {
    if (event.type !== 'user/message' || event.data.source.kind !== 'user'
      || !('rpcId' in event.data.source)) return
    if (typeof event.data.source.rpcId === 'string') this.retire(session, event.data.source.rpcId)
  }

  private retire(session: Session, requestId: string): void {
    const staged = this.stagedFiles.get(session)
    if (staged === undefined) return
    for (const [receiptId, upload] of staged) {
      if (upload.requestId === requestId) staged.delete(receiptId)
    }
    if (staged.size === 0) this.stagedFiles.delete(session)
  }
}

function mediaUpload(request: { readonly name?: string; readonly purpose?: 'media' }): boolean {
  return request.purpose === 'media' || /\.(?:mp4|mov|m4v|mkv|webm|avi|mpg|mpeg|m2ts|mts|3gp|mp3|wav|m4a|aac|flac|ogg|aiff|aif|jpg|jpeg|png|gif|webp|heic|avif)$/i.test(request.name ?? '')
}

function mediaFailure(reason: string, space?: { requiredBytes?: unknown; availableBytes?: unknown }): RemoteError {
  const details: Record<string, string | number> = { reason }
  for (const key of ['requiredBytes', 'availableBytes'] as const) {
    const value = space?.[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) details[key] = value
  }
  return new RemoteError('session/attachment-invalid' as never, 'Media upload admission failed.', details as never)
}

async function* countedMediaChunks(data: AsyncIterable<Uint8Array>, expected: number, check: () => Promise<void>): AsyncIterable<Uint8Array> {
  let bytes = 0
  for await (const chunk of data) {
    await check()
    if (!(chunk instanceof Uint8Array) || chunk.byteLength > expected - bytes) throw mediaFailure('MEDIA_UPLOAD_SIZE_MISMATCH')
    bytes += chunk.byteLength
    yield chunk
  }
  await check()
  if (bytes !== expected) throw mediaFailure('MEDIA_UPLOAD_SIZE_MISMATCH')
}

function fileNotStaged(): RemoteError {
  return new RemoteError(
    'session/attachment-invalid' as never,
    'File was not uploaded for this session.',
    { reason: 'FILE_NOT_STAGED' } as never,
  )
}

export default FileUploads
