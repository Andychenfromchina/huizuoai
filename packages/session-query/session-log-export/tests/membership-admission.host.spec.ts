/** The normal download route must retain real persistence admission until its last byte. */
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import type { BrowserAuth } from '@deepseek-ai/dsh-client-connection/src/browser-auth.ts'
import { MessageId } from '@deepseek-ai/dsh-llm/brand'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { AccountOwner, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import * as JsonlPlugin from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, it } from 'vitest'
import * as Export from '../src/index.ts'

const a: AccountOwner = { platformOrigin: 'https://membership.example.test', memberId: 'member-a' }
const b: AccountOwner = { platformOrigin: a.platformOrigin, memberId: 'member-b' }
const rootId = SessionId('export-failed-turn')
const childId = SessionId('export-child')
const events: SessionEvent[] = [
  { type: 'turn/start', seq: SessionSeq(0), time: 2, data: { turn: 1 } },
  { type: 'turn/end', seq: SessionSeq(1), time: 3, data: { turn: 1, reason: { kind: 'error', error: { message: 'original diagnostic failure', code: 'UNKNOWN' } } } },
]

async function mounted() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-export-admission-'))
  const ctx = new Context()
  const state = {
    owner: a,
    captures: 0,
    live: false,
    descendants: [] as SessionHeader[],
    duringFlush: () => {},
    duringImage: () => {},
    duringFile: () => {},
  }
  try {
    await ctx.plugin(JsonlPlugin, { root, compression: 'none' })
    ctx.effect(() => ctx.sessionPersistence.registerAdmissionPolicy(() => {
      state.captures += 1
      const owner = state.owner
      return { accountOwner: owner, assertCurrent() { if (state.owner !== owner) throw new Error('membership changed') } }
    }))
    const store = async (id: SessionId, rows = events): Promise<SessionHeader> => {
      const header: SessionHeader = {
        version: SESSION_FORMAT_VERSION, id, createdAt: 1, cwd: '/fixture', isSeeded: false,
        delegationDepth: id === rootId ? 0 : 1, accountOwner: state.owner,
        ...id === rootId ? {} : { parentSession: rootId },
      }
      const admission = ctx.sessionPersistence.captureAdmission()
      if (admission === undefined) throw new Error('fixture policy did not issue admission')
      const writer = await ctx.sessionPersistence.create(header, { admission })
      try { await writer.append(rows); await writer.flush() } finally { await writer.close() }
      return header
    }
    await store(rootId)
    ctx.provide('commands', { register: () => () => {} } as never)
    ctx.provide('sessionQuery', {
      traceSession: async () => ({
        descendants: state.descendants.map(header => ({ session: { header, live: false, persisted: true }, descendants: [] })),
      }),
    } as never)
    ctx.provide('sessions', { get: (id: SessionId) => state.live ? { id } : undefined, flush: async () => { state.duringFlush(); return true } } as never)
    ctx.provide('attachments', {
      readImage: async () => { state.duringImage(); return { data: new Uint8Array([1, 2, 3, 4]) } },
      readFileStream: async function* () {
        yield new Uint8Array([1, 2])
        state.duringFile()
        yield new Uint8Array([3, 4])
      },
    } as never)
    const connection = new HostConnectionService(ctx, [], {} as BrowserAuth)
    await ctx.plugin(Export)
    const shared = connection.createSharedFetchHandler('/api')
    return {
      ctx, state, store,
      fetch: (id = rootId, descendants = false, signal?: AbortSignal) => shared.fetch(new Request(
        `http://host${Export.SESSION_LOG_EXPORT_PATH}?sessionId=${id}&includeDescendants=${descendants}`,
        signal === undefined ? {} : { signal },
      ), connection.browserPeer),
      dispose: async () => { try { await ctx.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) } },
    }
  } catch (error) {
    await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); throw error
  }
}

it('exports a failed member turn through the registered route and guarded JSONL backend', async () => {
  const api = await mounted()
  try {
    const before = api.state.captures
    const response = await api.fetch()
    expect(response.status).toBe(200)
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
    const log = strFromU8(files[Export.SESSION_LOG_FILENAME]!)
    expect(log).toContain('original diagnostic failure')
    expect(log).toContain('"type":"turn/end"')
    expect(api.state.captures - before).toBe(1)
  } finally { await api.dispose() }
})

it('retains the original admission through root flush and rejects a changed member', async () => {
  const api = await mounted()
  try {
    api.state.live = true
    api.state.duringFlush = () => { api.state.owner = b }
    const before = api.state.captures
    const response = await api.fetch()
    expect(response.status).toBe(500)
    expect(await response.text()).toBe('session log export failed to read the stored log')
    expect(api.state.captures - before).toBe(1)
  } finally { await api.dispose() }
})

it('refuses another member without disclosing the stored log', async () => {
  const api = await mounted()
  try {
    api.state.owner = b
    const response = await api.fetch()
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('original diagnostic failure')
  } finally { await api.dispose() }
})

it('uses the same admission for same-owner descendants and refuses a foreign descendant', async () => {
  const api = await mounted()
  try {
    api.state.descendants = [await api.store(childId)]
    const before = api.state.captures
    const response = await api.fetch(rootId, true)
    expect(response.status).toBe(200)
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(files)).toEqual([Export.SESSION_LOG_FILENAME, `subagents/${childId}/${Export.SESSION_LOG_FILENAME}`])
    expect(api.state.captures - before).toBe(1)
    api.state.owner = b
    const foreign = await api.store(SessionId('foreign-child'))
    api.state.owner = a
    api.state.descendants = [foreign]
    const rejected = await api.fetch(rootId, true)
    expect(rejected.status).toBe(200)
    await expect(rejected.arrayBuffer()).rejects.toThrow()
  } finally { await api.dispose() }
})

it('does not export attachment bytes after an identity change during its read', async () => {
  const api = await mounted()
  try {
    const id = SessionId('image-session')
    await api.store(id, [events[0]!, {
      type: 'user/message', seq: SessionSeq(1), time: 2, surfaceOp: 'append',
      data: { id: MessageId('user-1'), role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: {
        attachmentId: AttachmentId('sha256:' + 'a'.repeat(64)), mediaType: 'image/png', bytes: 4, width: 1, height: 1,
      } }] },
    }])
    api.state.duringImage = () => { api.state.owner = b }
    const response = await api.fetch(id)
    expect(response.status).toBe(200)
    await expect(response.arrayBuffer()).rejects.toThrow()
  } finally { await api.dispose() }
})


it('keeps a missing Session as 404 under the active member admission', async () => {
  const api = await mounted()
  try {
    const response = await api.fetch(SessionId('absent'))
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('session not found')
  } finally { await api.dispose() }
})

it('stops streamed file output if membership changes between file chunks', async () => {
  const api = await mounted()
  try {
    const id = SessionId('file-session')
    await api.store(id, [events[0]!, {
      type: 'user/message', seq: SessionSeq(1), time: 2, surfaceOp: 'append',
      data: { id: MessageId('user-1'), role: 'user', source: { kind: 'user' }, content: [{ type: 'file', attachment: {
        attachmentId: AttachmentId('sha256:' + 'b'.repeat(64)), name: 'proof.txt', bytes: 4,
      } }] },
    }])
    api.state.duringFile = () => { api.state.owner = b }
    const response = await api.fetch(id)
    expect(response.status).toBe(200)
    await expect(response.arrayBuffer()).rejects.toThrow()
  } finally { await api.dispose() }
})

it('preserves caller abort during guarded root preparation', async () => {
  const api = await mounted()
  const abort = new AbortController()
  try {
    api.state.live = true
    api.state.duringFlush = () =>{  abort.abort(new Error('download cancelled by caller')) }
    await expect(api.fetch(rootId, false, abort.signal)).rejects.toThrow('download cancelled by caller')
  } finally { await api.dispose() }
})
