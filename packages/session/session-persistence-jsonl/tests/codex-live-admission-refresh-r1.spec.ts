/** Real owner refresh through Loader, JSONL, AgentLoop, and the Session Controller. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { type AccountOwner } from '@deepseek-ai/dsh-session'
import { SessionAdmissionRejectedError, type SessionHandle } from '@deepseek-ai/dsh-session-persistence'
import * as JsonlPlugin from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
// @ts-expect-error -- the shipped membership owner is JavaScript without a declaration file.
import { createSessionOwner as createDesktopOwner } from '../../../../app/session-owner.mjs'
// @ts-expect-error -- the shipped membership admission plugin is JavaScript without declarations.
import * as desktopAdmission from '../../../../app/membership-session-persistence-admission.mjs'
import { createSessionTestRemote } from '../../../api/session-controller/tests/test-remote.ts'
import { ApiSessionAgentController } from '../../../api/session-controller/src/agent.ts'
import type { SessionRequestId } from '../../../api/session-controller/src/types.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { logPath } from '../src/format.ts'

type OwnerCredentials = {
  readRecord: (key: string) => Promise<{ kind: string; payload: { origin: string; accessToken: string } }>
  modifyRecord: () => Promise<never>
}
type MembershipOwner = {
  attach: (credentials: OwnerCredentials) => Promise<unknown>
  refresh: (expectedMemberId: string) => Promise<unknown>
  captureBusinessSession: () => { accountOwner: AccountOwner; assertCurrent: () => void }
  dispose: () => Promise<unknown>
}
const createSessionOwner = createDesktopOwner as (options: {
  platformBaseUrl: string
  client: { verifySession: (token: string) => Promise<object> }
}) => MembershipOwner
const MembershipAdmission = desktopAdmission as { name: string; inject: string[]; apply: (context: Context) => void }

const platformOrigin = 'https://membership.example.test'
const memberA: AccountOwner = { platformOrigin, memberId: 'member-a' }
const memberB: AccountOwner = { platformOrigin, memberId: 'member-b' }

/** Only credential I/O, identity HTTP, and the model transport are replaced. */
async function boot(
  script: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('fixture reply')],
  observeCreatedHandle?: (handle: SessionHandle) => void,
) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-live-admission-refresh-'))
  const ctx = new Context()
  const adapter = new MockAdapter(script)
  const calls = { identity: 0, credentialWrites: 0 }
  const membership = createSessionOwner({
    platformBaseUrl: platformOrigin,
    client: {
      async verifySession(token: string) {
        calls.identity++
        const memberId = token === 'inert-member-a' ? memberA.memberId
          : token === 'inert-member-b' ? memberB.memberId : undefined
        if (memberId === undefined) throw new Error('Unexpected fixture credential')
        return {
          user: { id: memberId },
          session: { expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
          account: { canLogin: true },
          wallet: { availableCny: '0', reservedCny: '0' },
          access: { code: 'fixture' },
        }
      },
    },
  })
  const credentials = (member: AccountOwner) => ({
    async readRecord(key: string) {
      expect(key).toBe('membership-session/member')
      return { kind: 'grant', payload: { origin: platformOrigin, accessToken: `inert-${member.memberId}` } }
    },
    async modifyRecord() {
      calls.credentialWrites++
      throw new Error('Unexpected credential write')
    },
  })
  const cleanup = async () => {
    try { await ctx.fiber.dispose() } finally {
      try { await membership.dispose() } finally { await rm(root, { recursive: true, force: true }) }
    }
  }
  try {
    await membership.attach(credentials(memberA))
    const ownerPlugin = {
      name: 'test-actual-membership-owner',
      apply(ownerCtx: Context) { ownerCtx.provide('membershipSession', membership) },
    }
    const configPath = join(root, 'cordis.yml')
    // The existing admission Loader fixture supplies real services, not a product Host or profile.
    await writeFile(configPath, [
      '- id: llm', "  name: '@deepseek-ai/dsh-llm'",
      '- id: sessions', "  name: '@deepseek-ai/dsh-session'",
      '- id: projections', "  name: '@deepseek-ai/dsh-session-projection'",
      '- id: prompts', "  name: '@deepseek-ai/dsh-system-prompt'",
      '- id: tools', "  name: '@deepseek-ai/dsh-tools'",
      '- id: executors', "  name: '@deepseek-ai/dsh-tool-executor-native'",
      '- id: agents', "  name: '@deepseek-ai/dsh-agent'",
      '- id: persistence', "  name: '@deepseek-ai/dsh-session-persistence-jsonl'",
      '  config:', `    root: ${JSON.stringify(root)}`, '    compression: none',
      '- id: owner', '  name: test-actual-membership-owner',
      '- id: admission', '  name: test-actual-membership-admission',
      '- id: loop', "  name: '@deepseek-ai/dsh-agent-loop'", '  config:', '    agents: []', '',
    ].join('\n'))
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.internal = {
      version: 'v2', loadCache: new Map(),
      async import(specifier: string) {
        switch (specifier) {
          case '@deepseek-ai/dsh-llm': return { default: LlmRuntime }
          case '@deepseek-ai/dsh-session': return { default: SessionStore }
          case '@deepseek-ai/dsh-session-projection': return { default: SessionProjectionRegistry }
          case '@deepseek-ai/dsh-system-prompt': return { default: SystemPrompt }
          case '@deepseek-ai/dsh-tools': return { default: ToolRuntime }
          case '@deepseek-ai/dsh-tool-executor-native': return NativeToolExecutor
          case '@deepseek-ai/dsh-agent': return { default: AgentRegistry }
          case '@deepseek-ai/dsh-agent-loop': return { default: AgentLoop }
          case '@deepseek-ai/dsh-session-persistence-jsonl': return JsonlPlugin
          case 'test-actual-membership-owner': return ownerPlugin
          case 'test-actual-membership-admission': return MembershipAdmission
          default: throw new Error(`Unexpected plugin: ${specifier}`)
        }
      },
      register(): never { throw new Error('Unexpected module hook registration') },
      getOrCreateModuleJob(): never { throw new Error('Unexpected module job creation') },
      resolveSync(): never { throw new Error('Unexpected synchronous module resolution') },
      load(): never { throw new Error('Unexpected module load') },
    }
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    ctx.llm.registerAdapter(['mock'], adapter)
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: root,
    })
    // The close-failure case observes the actual handle; creation itself remains real.
    const realCreate = ctx.sessionPersistence.create.bind(ctx.sessionPersistence)
    const createSpy = observeCreatedHandle === undefined ? undefined
      : vi.spyOn(ctx.sessionPersistence, 'create').mockImplementation(async (...args) => {
        const handle = await realCreate(...args)
        observeCreatedHandle(handle)
        return handle
      })
    const created = await remote.create({ cwd: root }).finally(() => { createSpy?.mockRestore() })
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true })
    if (!created.ok) throw new Error(`Fixture create failed: ${created.error.code}`)
    const sessionId = created.value.sessionId
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) throw new Error('Controller did not publish the created Agent')
    expect(agent.session.header.accountOwner).toEqual(memberA)
    expect(agent.status).toBe('idle')
    await ctx.sessionPersistence.flush()
    const path = logPath(root, root, sessionId, 'none')
    const before = await readFile(path, 'utf8')
    const committed: string[] = []
    const lifecycle: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session.id === sessionId) committed.push(event.type)
    })
    ctx.on('agent/created', ({ agent: subject }) => {
      if (subject.id === sessionId) lifecycle.push('created')
    })
    ctx.on('agent/disposed', ({ agent: subject }) => {
      if (subject.id === sessionId) lifecycle.push('disposed')
    })
    const prompt = (requestId = 'first-prompt', text = 'fixture prompt') => remote.prompt({
      sessionId, requestId: requestId as SessionRequestId,
      content: [{ type: 'text', text }], mode: 'queue',
    })
    return {
      root,
      ctx,
      membership,
      credentials,
      remote,
      sessionId,
      agent,
      adapter,
      calls,
      path,
      before,
      committed,
      lifecycle,
      prompt,
      cleanup,
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}

it('accepts the first prompt on the real newly created empty Session before any identity refresh', async () => {
  const f = await boot()
  try {
    const result = await f.prompt()
    expect(result, JSON.stringify(result)).toEqual({ ok: true, value: { accepted: true } })
    await f.agent.whenIdle()
    await f.ctx.sessionPersistence.flush()
    expect(f.committed).toContain('agent/inbox/spliced')
    expect(f.adapter.requests).toHaveLength(1)
    expect(f.calls).toEqual({ identity: 1, credentialWrites: 0 })
  } finally { await f.cleanup() }
})

it('accepts an explicit first prompt after same-member refresh without borrowing the stale admission', async () => {
  const f = await boot()
  try {
    const oldAdmission = f.ctx.sessionPersistence.captureAdmission()
    await f.membership.refresh(memberA.memberId)
    expect(f.calls.identity).toBe(2)
    expect(f.membership.captureBusinessSession().accountOwner).toEqual(memberA)
    let staleError: unknown
    try { f.ctx.sessionPersistence.assertAdmission(oldAdmission, f.agent.session.header) } catch (error) { staleError = error }
    expect(staleError).toBeInstanceOf(SessionAdmissionRejectedError)
    expect(staleError).toMatchObject({ reason: 'IDENTITY_CHANGED' })
    expect(f.ctx.agents.get(f.sessionId)).toBe(f.agent)
    const result = await f.prompt()
    if (!result.ok) {
      // Captures the original failure before the desired acceptance assertion goes RED.
      expect(result.error).toMatchObject({
        code: 'session/agent-busy', message: 'prompt rejected',
        details: { reason: 'SessionAdmissionRejectedError: session persistence admission rejected: IDENTITY_CHANGED' },
      })
      expect(f.committed).toEqual([])
      expect(f.adapter.requests).toEqual([])
      expect(await readFile(f.path, 'utf8')).toBe(f.before)
    }
    expect(result, `same-member first prompt: ${JSON.stringify(result)}`).toEqual({ ok: true, value: { accepted: true } })
    const current = f.ctx.agents.get(f.sessionId)
    if (current === undefined) throw new Error('Accepted prompt lost its original Session identity')
    await current.whenIdle()
    await f.ctx.sessionPersistence.flush()
    expect(current.id).toBe(f.sessionId)
    expect(current.session.header.accountOwner).toEqual(memberA)
    expect(f.committed).toContain('agent/inbox/spliced')
    expect(f.adapter.requests).toHaveLength(1)
    expect(f.calls.credentialWrites).toBe(0)
    expect(() =>{  f.ctx.sessionPersistence.assertAdmission(oldAdmission) }).toThrow(SessionAdmissionRejectedError)
  } finally { await f.cleanup() }
})

it('does not admit another member into the retained empty Session or send a model request', async () => {
  const f = await boot()
  try {
    await f.membership.attach(f.credentials(memberB))
    expect(f.membership.captureBusinessSession().accountOwner).toEqual(memberB)
    const otherAdmission = f.ctx.sessionPersistence.captureAdmission()
    let ownerError: unknown
    try { f.ctx.sessionPersistence.assertAdmission(otherAdmission, f.agent.session.header) } catch (error) { ownerError = error }
    expect(ownerError).toBeInstanceOf(SessionAdmissionRejectedError)
    expect(ownerError).toMatchObject({ reason: 'OWNER_MISMATCH' })
    const result = await f.prompt()
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false, error: { code: 'session/admission-rejected', details: { reason: 'OWNER_MISMATCH' } },
    })
    expect(f.agent.session.header.accountOwner).toEqual(memberA)
    expect(f.ctx.agents.get(f.sessionId)).toBe(f.agent)
    expect(f.lifecycle).toEqual([])
    expect(f.committed).toEqual([])
    expect(f.adapter.requests).toEqual([])
    expect(await readFile(f.path, 'utf8')).toBe(f.before)
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally { await f.cleanup() }
})

it('does not dispose or reopen a stale Agent while real maintenance reports public idle', async () => {
  const f = await boot()
  const finish = Promise.withResolvers<undefined>()
  let aborted = false
  const maintenance = f.agent.runMaintenance(async (signal) => {
    signal.addEventListener('abort', () => { aborted = true; finish.resolve(undefined) }, { once: true })
    await finish.promise
  })
  try {
    expect(f.agent.status).toBe('idle')
    expect(f.agent.isQuiescent).toBe(false)
    await f.membership.refresh(memberA.memberId)
    const result = await f.prompt()
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false, error: { code: 'session/admission-rejected', details: { reason: 'IDENTITY_CHANGED' } },
    })
    expect(aborted).toBe(false)
    expect(f.ctx.agents.get(f.sessionId)).toBe(f.agent)
    expect(f.lifecycle).toEqual([])
    expect(f.committed).toEqual([])
    expect(f.adapter.requests).toEqual([])
    expect(await readFile(f.path, 'utf8')).toBe(f.before)
    finish.resolve(undefined)
    await maintenance
    expect(f.agent.isQuiescent).toBe(true)
    // Maintenance completion itself must not replay the rejected prompt.
    await f.agent.whenIdle()
    expect(f.adapter.requests).toEqual([])
    expect(f.committed).toEqual([])
  } finally {
    finish.resolve(undefined)
    await maintenance
    await f.cleanup()
  }
})

it.each(['next-turn', 'next-step'] as const)('preserves the original pending %s message without replaying it after refresh', async (target) => {
  const f = await boot()
  try {
    const pending = createUserMessage({
      content: [{ type: 'text', text: 'already admitted but not dispatched' }], source: { kind: 'test' },
    })
    // Public Inbox admission creates a real durable pending entry without waking the model.
    f.agent.inbox.append(target, pending)
    await f.ctx.sessionPersistence.flush()
    const beforeRefresh = await readFile(f.path, 'utf8')
    const committedBefore = [...f.committed]
    expect(f.agent.isQuiescent).toBe(true)
    await f.membership.refresh(memberA.memberId)
    const result = await f.prompt()
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false, error: { code: 'session/admission-rejected', details: { reason: 'IDENTITY_CHANGED' } },
    })
    expect(f.ctx.agents.get(f.sessionId)).toBe(f.agent)
    expect(f.lifecycle).toEqual([])
    expect(f.agent.inbox.nextTurn).toEqual(target === 'next-turn' ? [pending] : [])
    expect(f.agent.inbox.nextStep).toEqual(target === 'next-step' ? [pending] : [])
    expect(f.committed).toEqual(committedBefore)
    expect(f.adapter.requests).toEqual([])
    expect(await readFile(f.path, 'utf8')).toBe(beforeRefresh)
  } finally { await f.cleanup() }
})

it('serializes two explicit prompts through one same-member refresh and reopens the original Session only once', async () => {
  const f = await boot([textResponse('first reply'), textResponse('second reply')])
  try {
    await f.membership.refresh(memberA.memberId)
    const results = await Promise.all([
      f.prompt('concurrent-first', 'first explicit prompt'),
      f.prompt('concurrent-second', 'second explicit prompt'),
    ])
    for (const result of results) {
      expect(result, JSON.stringify(results)).toEqual({ ok: true, value: { accepted: true } })
    }
    const current = f.ctx.agents.get(f.sessionId)
    if (current === undefined) throw new Error('Concurrent prompts lost the original Session')
    await current.whenIdle()
    await f.ctx.sessionPersistence.flush()
    expect(current).not.toBe(f.agent)
    expect(current.id).toBe(f.sessionId)
    expect(current.session.header.accountOwner).toEqual(memberA)
    expect(f.lifecycle).toEqual(['disposed', 'created'])
    expect(f.adapter.requests).toHaveLength(2)
    const userMessages = current.session.snapshotEvents().flatMap(event => event.type === 'user/message' ? [event.data] : [])
    expect(userMessages.map(message => message.content)).toEqual([
      [{ type: 'text', text: 'first explicit prompt' }],
      [{ type: 'text', text: 'second explicit prompt' }],
    ])
    expect(current.session.snapshotEvents().flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : []))
      .toHaveLength(2)
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally { await f.cleanup() }
})

it('preserves the same Session identity and complete earlier turn when a later explicit prompt refreshes its admission', async () => {
  const f = await boot([textResponse('earlier reply'), textResponse('later reply')])
  try {
    expect(await f.prompt('earlier', 'earlier prompt')).toEqual({ ok: true, value: { accepted: true } })
    await f.agent.whenIdle()
    await f.ctx.sessionPersistence.flush()
    const history = f.agent.session.snapshotEvents()
    const saved = await readFile(f.path, 'utf8')
    expect(history.filter(event => event.type === 'turn/end')).toHaveLength(1)
    expect(f.ctx.agents.turnBoundaryOf(f.agent.session).openTurnStartSeq).toBeNull()
    expect(f.agent.isQuiescent).toBe(true)
    expect(f.agent.inbox.nextTurn).toEqual([])
    expect(f.agent.inbox.nextStep).toEqual([])
    await f.membership.refresh(memberA.memberId)
    const result = await f.prompt('later', 'later explicit prompt')
    expect(result, JSON.stringify(result)).toEqual({ ok: true, value: { accepted: true } })
    const current = f.ctx.agents.get(f.sessionId)
    if (current === undefined) throw new Error('Later prompt lost the original Session')
    await current.whenIdle()
    await f.ctx.sessionPersistence.flush()
    expect(current).not.toBe(f.agent)
    expect(current.id).toBe(f.sessionId)
    expect(current.session.header.accountOwner).toEqual(memberA)
    expect(f.lifecycle).toEqual(['disposed', 'created'])
    expect(current.session.snapshotEvents().slice(0, history.length)).toEqual(history)
    expect((await readFile(f.path, 'utf8')).startsWith(saved)).toBe(true)
    expect(current.session.snapshotEvents().filter(event => event.type === 'turn/end')).toHaveLength(2)
    expect(f.adapter.requests).toHaveLength(2)
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally { await f.cleanup() }
})

it('retains the real fork handle so same-member refresh preserves the child identity and inherited history', async () => {
  const f = await boot([textResponse('parent reply'), textResponse('child reply')])
  try {
    expect(await f.prompt('parent-turn', 'parent prompt')).toEqual({ ok: true, value: { accepted: true } })
    await f.agent.whenIdle()
    await f.ctx.sessionPersistence.flush()
    const parentBytes = await readFile(f.path, 'utf8')
    // Fork consults the real WorkspaceRegistry; only its storage backend is in-memory.
    await f.ctx.plugin(Storage)
    f.ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
    const facility = new DomainFacility(f.ctx, { backend: 'memory', routes: {} })
    f.ctx.storage.mount('domain', facility)
    f.ctx.provide('storageDomain', facility)
    await f.ctx.plugin(WorkspaceRegistry)
    const forked = await f.remote.fork({ sessionId: f.sessionId })
    expect(forked, JSON.stringify(forked)).toMatchObject({ ok: true })
    if (!forked.ok) throw new Error(`Real fork failed: ${forked.error.code}`)
    const childId = forked.value.sessionId
    const child = f.ctx.agents.get(childId)
    if (child === undefined) throw new Error('Fork did not publish its child Agent')
    expect(childId).not.toBe(f.sessionId)
    expect(child.session.header.accountOwner).toEqual(memberA)
    const inheritedHistory = child.session.snapshotEvents()
    expect(inheritedHistory.filter(event => event.type === 'turn/end')).toHaveLength(1)
    await f.ctx.sessionPersistence.flush()
    const childPath = logPath(f.root, f.root, childId, 'none')
    const childBytes = await readFile(childPath, 'utf8')
    const childLifecycle: string[] = []
    f.ctx.on('agent/created', ({ agent }) => { if (agent.id === childId) childLifecycle.push('created') })
    f.ctx.on('agent/disposed', ({ agent }) => { if (agent.id === childId) childLifecycle.push('disposed') })
    await f.membership.refresh(memberA.memberId)
    const result = await f.remote.prompt({
      sessionId: childId, requestId: 'child-after-refresh' as SessionRequestId,
      content: [{ type: 'text', text: 'child explicit prompt' }], mode: 'queue',
    })
    expect(result, JSON.stringify(result)).toEqual({ ok: true, value: { accepted: true } })
    const current = f.ctx.agents.get(childId)
    if (current === undefined) throw new Error('Refreshed fork lost its child identity')
    await current.whenIdle()
    await f.ctx.sessionPersistence.flush()
    expect(current).not.toBe(child)
    expect(current.id).toBe(childId)
    expect(current.session.header.accountOwner).toEqual(memberA)
    expect(current.session.snapshotEvents().slice(0, inheritedHistory.length)).toEqual(inheritedHistory)
    expect((await readFile(childPath, 'utf8')).startsWith(childBytes)).toBe(true)
    expect(await readFile(f.path, 'utf8')).toBe(parentBytes)
    expect(childLifecycle).toEqual(['disposed', 'created'])
    expect(f.lifecycle).toEqual([])
    expect(current.session.snapshotEvents().filter(event => event.type === 'turn/end')).toHaveLength(2)
    expect(f.adapter.requests).toHaveLength(2)
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally { await f.cleanup() }
})

it('does not report acceptance or reopen when the real stale handle close reports a drain failure', async () => {
  let createdHandle: SessionHandle | undefined
  const f = await boot(undefined, (handle) => { createdHandle = handle })
  if (createdHandle === undefined) {
    await f.cleanup()
    throw new Error('Actual SessionHandle creation was not observed')
  }
  const realClose = createdHandle.close.bind(createdHandle)
  const closeSpy = vi.spyOn(createdHandle, 'close').mockImplementationOnce(async () => {
    // Exercise the real close/drain first, then inject its failing I/O completion boundary.
    await realClose()
    throw new Error('fixture close failed after drain')
  })
  try {
    await f.membership.refresh(memberA.memberId)
    const result = await f.prompt('close-failure', 'must remain unsent')
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
    if (result.ok) throw new Error('Failed close was incorrectly accepted')
    expect(result.error.message).toContain('fixture close failed after drain')
    // Factory teardown and session/disposed may both enter the idempotent close.
    // Assert failure propagation and no replay below, not cleanup entry count.
    expect(f.ctx.agents.get(f.sessionId)).toBeUndefined()
    expect(f.lifecycle).toEqual(['disposed'])
    expect(f.committed).toEqual([])
    expect(f.adapter.requests).toEqual([])
    expect(await readFile(f.path, 'utf8')).toBe(f.before)
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally {
    closeSpy.mockRestore()
    await f.cleanup()
  }
})

it('rejects a stale blank Session lease when membership refresh occurs during real composition', async () => {
  const f = await boot()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const realCompose = Object.getOwnPropertyDescriptor(ApiSessionAgentController.prototype, 'composeAgent')!
    .value as ApiSessionAgentController['composeAgent']
  const composition = vi.spyOn(ApiSessionAgentController.prototype, 'composeAgent')
    .mockImplementationOnce(async function (this: ApiSessionAgentController, presetId) {
      const result = await realCompose.call(this, presetId)
      entered.resolve(undefined)
      await release.promise
      return result
    })
  const creating = f.remote.create({ sessionId: f.sessionId, cwd: f.root })
  try {
    await entered.promise
    await f.membership.refresh(memberA.memberId)
    release.resolve(undefined)
    const result = await creating
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false, error: { code: 'session/admission-rejected', details: { reason: 'IDENTITY_CHANGED' } },
    })
    expect(composition).toHaveBeenCalledTimes(1)
    expect(f.ctx.agents.get(f.sessionId)).toBe(f.agent)
    expect(f.lifecycle).toEqual([])
    expect(f.committed).toEqual([])
    expect(f.adapter.requests).toEqual([])
    expect(await readFile(f.path, 'utf8')).toBe(f.before)
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally {
    release.resolve(undefined)
    await creating
    composition.mockRestore()
    await f.cleanup()
  }
})

it('rejects without persistence or replay when membership refresh occurs during attachment admission', async () => {
  const f = await boot()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const realAdmit = f.ctx.attachments.admitPromptContent.bind(f.ctx.attachments)
  const admission = vi.spyOn(f.ctx.attachments, 'admitPromptContent').mockImplementationOnce(async (...args) => {
    const content = await realAdmit(...args)
    entered.resolve(undefined)
    await release.promise
    return content
  })
  const sending = f.prompt('refresh-during-attachment', 'must stay unsent after admission changes')
  try {
    await entered.promise
    await f.membership.refresh(memberA.memberId)
    release.resolve(undefined)
    const result = await sending
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: false, error: { code: 'session/admission-rejected', details: { reason: 'IDENTITY_CHANGED' } },
    })
    expect(admission).toHaveBeenCalledTimes(1)
    expect(f.ctx.agents.get(f.sessionId)).toBe(f.agent)
    expect(f.lifecycle).toEqual([])
    expect(f.agent.inbox.nextTurn).toEqual([])
    expect(f.agent.inbox.nextStep).toEqual([])
    expect(f.committed).toEqual([])
    expect(f.adapter.requests).toEqual([])
    expect(await readFile(f.path, 'utf8')).toBe(f.before)
    await f.agent.whenIdle()
    expect(f.committed).toEqual([])
    expect(f.adapter.requests).toEqual([])
    expect(f.calls).toEqual({ identity: 2, credentialWrites: 0 })
  } finally {
    release.resolve(undefined)
    await sending
    admission.mockRestore()
    await f.cleanup()
  }
})
