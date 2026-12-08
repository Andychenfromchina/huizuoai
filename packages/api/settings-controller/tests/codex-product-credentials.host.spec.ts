import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { remoteErrorOf, remoteMethods, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { LocalCredentialProvider } from '../../../credentials/credentials-local/src/index.ts'
import SettingsController from '../src/index.ts'
import TypertRegistry, { type TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { TYPERT } from '../lib/typert.host.js'

type Prepared = { revision: string; pending: { operationId: string; configId: string; credentialRef: string } }
interface NativeCredentialModule {
  createCredentialOSStore: (ctx: Context, exchange: (request: Request, check: () => void) => Promise<Reply>) => {
    initialize(): Promise<unknown>
    dispose(): void
    service: object
  }
}
interface ProviderModule {
  createVideoProviderStore: (options: {
    path: string
    captureOwner: () => Auth
    describeCredential: (ref: string, auth: Auth) => unknown
    queryCredentialWrite: (ref: string, operationId: string, auth: Auth) => Promise<unknown>
  }) => {
    read(owner: Auth): Promise<{ revision: string }>
    mutate(input: { action: 'create'
      operationId: string
      expectedRevision: string
      name: string
      kind: 'volcengine-ark'
      model: string
      endpointId: null }, owner: Auth): Promise<Prepared>
    activate(input: { operationId: string; expectedRevision: string }, owner: Auth): Promise<Prepared>
  }
}
const { createCredentialOSStore } = await import(new URL('../../../../app/credential-os-store.mjs', import.meta.url).href) as NativeCredentialModule
const { createVideoProviderStore } = await import(new URL('../../../../app/input/packages/dsh-ark-generation/lib/provider-config.js', import.meta.url).href) as ProviderModule
const OWNER = { platformOrigin: 'https://bot8.ssslemon.com', memberId: 'fixture-owner' }
const PRIVATE = 'synthetic-credential-only-in-native-boundary'
type Owner = typeof OWNER
type Auth = { accountOwner: Owner; assertCurrent: () => void }
type Request = { action: string; accountOwner?: Owner; ref?: string; operationId?: string }
type Reply = { exitCode: number; stdout: string }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })
const ok = (value: object): Reply => ({ exitCode: 0, stdout: JSON.stringify({ ok: true, ...value }) })
const errorOf = async (call: Promise<unknown>) => remoteErrorOf(await call.catch((e: unknown) => e))

async function setup(options: { native?: boolean; exchange?: (request: Request) => Promise<Reply> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-product-credential-remote-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  const path = join(dir, '.credentials.yaml')
  await ctx.plugin(LocalCredentialProvider, { path, watch: false })
  const credentials = ctx.credentials as LocalCredentialProvider
  let generation = 0, owner = OWNER
  const capture = (): Auth => {
    const expected = generation
    return { accountOwner: { ...owner }, assertCurrent() { if (generation !== expected) throw Object.assign(new Error('MEMBER_CHANGED'), { code: 'MEMBER_CHANGED' }) } }
  }
  ctx.provide('membershipSession', { captureBusinessSession: capture })
  const store = createVideoProviderStore({ path: join(dir, 'video-providers.json'), captureOwner: capture,
    describeCredential: (ref: string, auth: Auth) => credentials.describe(credentialRef(ref), auth),
    queryCredentialWrite: (ref: string, op: string, auth: Auth) => credentials.queryWrite(credentialRef(ref), op, auth) })
  ctx.provide('arkProviderConfigs', store)
  const sent: Request[] = [], written = new Set<string>()
  if (options.native !== false) {
    const native = createCredentialOSStore(ctx, async (request: Request, check: () => void) => {
      check()
      if (request.action === 'capabilities') return ok({ status: 'available', version: 1 })
      sent.push({ action: request.action,
        ...(request.ref !== undefined ? { ref: request.ref } : {}),
        ...(request.operationId !== undefined ? { operationId: request.operationId } : {}),
        ...(request.accountOwner !== undefined ? { accountOwner: request.accountOwner } : {}) })
      if (options.exchange) return options.exchange(request)
      if (request.action === 'writeOnce') written.add(request.ref!)
      if (request.action === 'read') return written.has(request.ref!)
        ? ok({ status: 'found', accountOwner: request.accountOwner, ref: request.ref, valueBase64: Buffer.from(PRIVATE).toString('base64') })
        : ok({ status: 'missing' })
      return ok({ status: written.has(request.ref!) ? 'confirmed' : 'not-attempted', accountOwner: request.accountOwner,
        ref: request.ref, operationId: request.operationId })
    })
    await native.initialize()
    ctx.provide('credentialSecureStorage', native.service)
    cleanups.push(async () => { native.dispose() })
  }
  await ctx.plugin(SettingsController)
  const controller = ctx.credentialsController
  const initial = await store.read(capture())
  const prepared = await store.mutate({ action: 'create', operationId: 'fixture-operation-1', expectedRevision: initial.revision,
    name: 'Fixture video', kind: 'volcengine-ark', model: 'doubao-seedance-2-0-260128', endpointId: null }, capture())
  return { ctx, credentials, controller, store, capture, prepared, sent, path,
    ref: prepared.pending.credentialRef, op: prepared.pending.operationId,
    refresh(next: Owner = owner) { owner = next; generation++ } }
}

describe('normal Ark create / credential Remote / activate chain', () => {
  it('publishes queryWrite through the normal SettingsController registration', async () => {
    const f = await setup()
    expect(remoteMethods(f.ctx.credentialsController).map(m => m.method)).toContain('queryWrite')
  })
  it('writes once to the native journal and activates the exact original prepared revision', async () => {
    const f = await setup()
    expect(await f.controller.queryWrite(f.ref, f.op)).toEqual({ ref: f.ref, operationId: f.op, status: 'not-attempted' })
    await f.controller.set(f.ref, PRIVATE, f.op)
    const receipt = await f.controller.queryWrite(f.ref, f.op)
    expect(receipt).toEqual({ ref: f.ref, operationId: f.op, status: 'confirmed' })
    expect(JSON.stringify(receipt)).not.toContain(PRIVATE)
    expect(receipt).not.toHaveProperty('accountOwner')
    const active = await f.store.activate({ operationId: f.op, expectedRevision: f.prepared.revision }, f.capture())
    expect(active.pending).toMatchObject({ operationId: f.op, configId: f.prepared.pending.configId, status: 'active' })
    expect(await f.controller.describe([f.ref])).toEqual({ [f.ref]: { configured: true, source: 'os-secure', writable: true } })
    expect(f.sent.filter(r => r.action === 'writeOnce')).toHaveLength(1)
    expect(f.sent.every(r => r.accountOwner?.memberId === OWNER.memberId)).toBe(true)
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('requires the original pending operation and rejects an unrelated operation before native dispatch', async () => {
    const f = await setup()
    expect(await errorOf(f.controller.set(f.ref, PRIVATE))).toMatchObject({ code: 'gateway/bad-request' })
    expect(await errorOf(f.controller.set(f.ref, PRIVATE, 'other-operation'))).toMatchObject({ code: 'credential/rejected' })
    expect(f.sent).toHaveLength(0)
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('keeps a lost native write UNKNOWN and queries without repeating it', async () => {
    const f = await setup({ exchange: async (request) => {
      if (request.action === 'writeOnce') throw new Error(PRIVATE)
      return ok({ status: 'not-attempted', ref: request.ref, operationId: request.operationId, accountOwner: request.accountOwner })
    } })
    const failure = await errorOf(f.controller.set(f.ref, PRIVATE, f.op))
    expect(failure).toMatchObject({ code: 'credential/rejected', message: 'SECURE_STORAGE_UNCONFIRMED', details: { commit: 'unknown' } })
    expect(JSON.stringify(failure)).not.toContain(PRIVATE)
    expect(await f.controller.queryWrite(f.ref, f.op)).toEqual({ ref: f.ref, operationId: f.op, status: 'unknown' })
    expect(await errorOf(f.controller.set(f.ref, PRIVATE, f.op))).toMatchObject({ code: 'credential/rejected', details: { commit: 'unknown' } })
    expect(f.sent.filter(r => r.action === 'writeOnce')).toHaveLength(1)
    await expect(f.store.activate({ operationId: f.op, expectedRevision: f.prepared.revision }, f.capture()))
      .rejects.toMatchObject({ code: 'CREDENTIAL_WRITE_UNCONFIRMED' })
  })
  it('reports unavailable secure storage instead of configured false', async () => {
    const f = await setup({ native: false })
    expect(await errorOf(f.controller.describe([f.ref]))).toMatchObject({ code: 'credential/rejected', message: 'SECURE_STORAGE_UNAVAILABLE' })
    expect(f.sent).toHaveLength(0)
  })
  it("cannot borrow another member's prepared reference after a normal member switch", async () => {
    const f = await setup()
    f.refresh({ ...OWNER, memberId: 'other-member' })
    expect(await errorOf(f.controller.set(f.ref, PRIVATE, f.op))).toMatchObject({ code: 'credential/rejected' })
    expect(await errorOf(f.controller.queryWrite(f.ref, f.op))).toMatchObject({ code: 'credential/rejected' })
    expect(f.sent).toHaveLength(0)
  })
  it('rejects an in-flight receipt when the same member generation changes', async () => {
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
    const f = await setup({ exchange: async (request) => { entered.resolve(undefined); await release.promise
      return ok({ status: 'confirmed', accountOwner: request.accountOwner, ref: request.ref, operationId: request.operationId }) } })
    const result = errorOf(f.controller.set(f.ref, PRIVATE, f.op))
    await entered.promise
    f.refresh(); release.resolve(undefined)
    expect(await result).toMatchObject({ code: 'credential/rejected', message: 'MEMBER_CHANGED' })
    expect(f.sent.filter(r => r.action === 'writeOnce')).toHaveLength(1)
  })
})


describe('generated credential contract through the actual Gateway', () => {
  it('keeps operationId on the wire and rejects Client-supplied ownership', async () => {
    const f = await setup()
    await f.ctx.plugin(TypertRegistry)
    f.ctx.typert.register(TYPERT as TypertContribution)
    await f.ctx.plugin(RemoteAccess)
    await f.ctx.plugin(TypertGateway, {})
    const peer: PeerScope = { id: 'credential-owner-peer' as PeerScope['id'], ctx: f.ctx,
      principal: { kind: 'owner' }, interactions: 'answer', signal: new AbortController().signal, dispose: async () => {} }
    const call = (method: string, args: Record<string, unknown>) => f.ctx.typertGateway.invoke({ peer, namespace: 'credentials', method, args })
    expect(await errorOf(call('set', { ref: f.ref, value: PRIVATE, operationId: f.op,
      accountOwner: { ...OWNER, memberId: 'client-forged' } }))).toMatchObject({ code: 'gateway/arguments-invalid' })
    expect(f.sent).toHaveLength(0)
    await call('set', { ref: f.ref, value: PRIVATE, operationId: f.op })
    const receipt = await call('queryWrite', { ref: f.ref, operationId: f.op })
    expect(receipt).toEqual({ ref: f.ref, operationId: f.op, status: 'confirmed' })
    expect(JSON.stringify(receipt)).not.toContain(PRIVATE)
    expect(f.sent.filter(r => r.action === 'writeOnce')).toEqual([{ action: 'writeOnce', accountOwner: OWNER,
      ref: f.ref, operationId: f.op }])
  })
})
