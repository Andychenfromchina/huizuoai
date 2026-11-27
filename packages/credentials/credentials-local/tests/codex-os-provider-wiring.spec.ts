import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialRef, type CredentialInfo, type CredentialRef, type ResolvedCredential } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '../src/index.ts'

// Product startup uses this exact module. Only its native pipe exchange is a
// test boundary; no installed profile, Keychain or supplier is accessed here.
const productStoreUrl = new URL('../../../../app/credential-os-store.mjs', import.meta.url)
const { createCredentialOSStore } = await import(productStoreUrl.href)
const OWNER = { platformOrigin: 'https://bot8.ssslemon.com', memberId: 'fixture-owner' }
const VIDEO = credentialRef(`BAISHANG_VIDEO_${'A'.repeat(32)}_API_KEY`)
const MODEL = credentialRef(`BAISHANG_MODEL_${'B'.repeat(32)}_API_KEY`)
type Auth = { accountOwner: typeof OWNER, assertCurrent: () => void, operationId?: string }
type Receipt = { accountOwner: typeof OWNER, ref: string, operationId: string, status: string }
interface ProductCredentials {
  resolve(ref: CredentialRef, auth?: Auth): Promise<ResolvedCredential | undefined>
  describe(ref: CredentialRef, auth?: Auth): Promise<CredentialInfo>
  queryWrite(ref: CredentialRef, operationId: string, auth: Auth): Promise<Receipt>
  writeOnce(ref: CredentialRef, value: string, operationId: string, auth: Auth): Promise<Receipt>
  set(ref: CredentialRef, value: string): Promise<void>
  unset(ref: CredentialRef): Promise<void>
}
type WireRequest = { action: string, accountOwner?: typeof OWNER, ref?: string, operationId?: string, valueBase64?: string }
type WireReply = { exitCode: number, stdout: string }
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
const ok = (value: object): WireReply => ({ exitCode: 0, stdout: JSON.stringify({ ok: true, ...value }) })
const found = (request: WireRequest): WireReply => ok({ status: 'found', accountOwner: request.accountOwner,
  ref: request.ref, valueBase64: Buffer.from('synthetic-private-value').toString('base64') })

async function setup(options: { file?: string, native?: boolean,
  exchange?: (request: WireRequest) => Promise<WireReply> } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-local-os-wiring-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '.credentials.yaml')
  if (options.file) await writeFile(path, options.file, { mode: 0o600 })
  const ctx = new Context()
  const fiber = ctx.plugin(LocalCredentialProvider, { path, watch: false })
  cleanups.push(async () => { await fiber.dispose() })
  await fiber
  const credentials = ctx.credentials as unknown as ProductCredentials
  let generation = 0
  const capture = (accountOwner = OWNER): Auth => {
    const expected = generation
    return { accountOwner, assertCurrent() { if (generation !== expected) throw new Error('MEMBER_CHANGED') } }
  }
  ctx.provide('membershipSession', { captureBusinessSession: () => capture() })
  const authorized: Array<{ ref: string, mode: string, operationId?: string }> = []
  const authority = { async authorizeCredentialRef(ref: string, mode: string, auth: Auth, operationId?: string) {
    auth.assertCurrent()
    if (![VIDEO, MODEL].includes(ref as CredentialRef)) throw new Error('CREDENTIAL_NOT_OWNED')
    authorized.push({ ref, mode, ...(operationId ? { operationId } : {}) })
  } }
  ctx.provide('settings', authority)
  ctx.provide('arkProviderConfigs', authority)
  const sent: WireRequest[] = []
  if (options.native !== false) {
    const store = createCredentialOSStore(ctx, async (request: WireRequest, beforeSend: () => void) => {
      beforeSend()
      if (request.action === 'capabilities') return ok({ status: 'available', version: 1 })
      sent.push({ action: request.action,
        ...(request.accountOwner !== undefined ? { accountOwner: request.accountOwner } : {}),
        ...(request.ref !== undefined ? { ref: request.ref } : {}),
        ...(request.operationId ? { operationId: request.operationId } : {}) })
      return options.exchange ? options.exchange(request) : found(request)
    })
    await store.initialize()
    ctx.provide('credentialSecureStorage', store.service)
    cleanups.push(async () => { store.dispose() })
  }
  return { ctx, credentials, capture, sent, authorized, path, refresh() { generation++ } }
}

describe('normal credentials provider to owner-bound native store', () => {
  for (const ref of [VIDEO, MODEL]) {
    it(`describes and resolves ${ref.slice(0, 14)} through the registered native store`, async () => {
      const f = await setup()
      const description = await f.credentials.describe(ref, f.capture())
      expect(description).toEqual({ configured: true, writable: true, source: 'os-secure' })
      expect(JSON.stringify(description)).not.toContain('synthetic-private-value')
      expect(await f.credentials.resolve(ref, f.capture())).toEqual({ value: 'synthetic-private-value', source: 'os-secure' })
      expect(f.sent.map(v => v.action)).toEqual(['read', 'read'])
      expect(f.authorized).toEqual([{ ref, mode: 'describe' }, { ref, mode: 'describe' }])
    })
  }

  it('does not treat a reserved YAML value as an OS credential or fall back after an OS miss', async () => {
    const f = await setup({ file: `version: 1\nrefs:\n  ${VIDEO}: synthetic-yaml\n`, exchange: async () => ok({ status: 'missing' }) })
    expect(await f.credentials.describe(VIDEO, f.capture())).toEqual({ configured: false, writable: true, source: 'os-secure' })
    expect(await f.credentials.resolve(VIDEO, f.capture())).toBeUndefined()
    expect(f.sent).toHaveLength(2)
  })

  it('rejects reserved reads without current authority or an available native store', async () => {
    const f = await setup()
    await expect(f.credentials.describe(VIDEO)).rejects.toMatchObject({ code: 'INVALID_CREDENTIAL_REQUEST' })
    expect(f.sent).toHaveLength(0)
    const absent = await setup({ native: false })
    await expect(absent.credentials.describe(VIDEO, absent.capture())).rejects.toMatchObject({ code: 'SECURE_STORAGE_UNAVAILABLE' })
  })

  it('keeps another member and an unowned reference outside the native exchange', async () => {
    const f = await setup()
    await expect(f.credentials.resolve(VIDEO, f.capture({ ...OWNER, memberId: 'other' }))).rejects.toMatchObject({ code: 'MEMBER_CHANGED' })
    await expect(f.credentials.resolve(credentialRef(`BAISHANG_VIDEO_${'C'.repeat(32)}_API_KEY`), f.capture())).rejects.toThrow('CREDENTIAL_NOT_OWNED')
    expect(f.sent).toHaveLength(0)
  })

  it('discards a read if the same member generation changes while the native reply is pending', async () => {
    const entered = deferred(), release = deferred()
    const f = await setup({ exchange: async request => { entered.resolve(); await release.promise; return found(request) } })
    const result = f.credentials.resolve(VIDEO, f.capture())
    await entered.promise
    f.refresh(); release.resolve()
    await expect(result).rejects.toThrow('MEMBER_CHANGED')
    expect(f.sent).toHaveLength(1)
  })

  it('does not convert a native lock refusal into missing credentials', async () => {
    const f = await setup({ exchange: async () => ({ exitCode: 1,
      stdout: JSON.stringify({ ok: false, code: 'SECURE_STORAGE_LOCKED', commit: 'not_attempted' }) }) })
    await expect(f.credentials.describe(VIDEO, f.capture())).rejects.toMatchObject({ code: 'SECURE_STORAGE_LOCKED' })
  })

  it('preserves unknown writes and queries the original operation without a second write', async () => {
    const f = await setup({ exchange: async request => {
      if (request.action === 'writeOnce') throw new Error('synthetic lost native reply')
      return ok({ accountOwner: request.accountOwner, ref: request.ref, operationId: request.operationId, status: 'not-attempted' })
    } })
    await expect(f.credentials.writeOnce(VIDEO, 'synthetic-private-value', 'operation-1', f.capture()))
      .rejects.toMatchObject({ code: 'SECURE_STORAGE_UNCONFIRMED', commit: 'unknown' })
    expect(await f.credentials.writeOnce(VIDEO, 'synthetic-private-value', 'operation-1', f.capture()))
      .toEqual({ accountOwner: OWNER, ref: VIDEO, operationId: 'operation-1', status: 'unknown' })
    expect(await f.credentials.queryWrite(VIDEO, 'operation-1', f.capture())).toMatchObject({ status: 'unknown' })
    expect(f.sent.map(v => v.action)).toEqual(['writeOnce', 'queryWrite', 'queryWrite'])
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects generic set/unset on reserved refs and retains ordinary credential storage', async () => {
    const f = await setup()
    await expect(f.credentials.set(VIDEO, 'synthetic-private-value')).rejects.toMatchObject({ code: 'CREDENTIAL_OPERATION_REQUIRED' })
    await expect(f.credentials.unset(VIDEO)).rejects.toMatchObject({ code: 'CREDENTIAL_OPERATION_REQUIRED' })
    await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
    const ordinary = credentialRef('DSH_CRED_TEST')
    await f.credentials.set(ordinary, 'synthetic-ordinary-value')
    expect(await f.credentials.resolve(ordinary)).toEqual({ value: 'synthetic-ordinary-value', source: 'file' })
    await f.credentials.unset(ordinary)
    expect(await f.credentials.resolve(ordinary)).toBeUndefined()
    expect(f.sent).toHaveLength(0)
  })
})
