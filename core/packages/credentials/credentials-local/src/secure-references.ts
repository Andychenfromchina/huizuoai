/**
 * Reference half of the existing provider: Host member capture + trusted OS adapter.
 * Never reads environment values or writes a plaintext secret. Adapter absence rejects.
 */
import type { CredentialAccess, CredentialInfo, CredentialWriteStatus, ResolvedCredential } from '@deepseek-ai/dsh-credentials'

interface Owner { platformOrigin: string; memberId: string }
interface NativeRequest { accountOwner: Owner; ref: string; operationId?: string; assertCurrent(): void }
/** Native owner must journal original operations and atomically put an immutable owner/ref. */
export interface CredentialSecureStorage {
  storageKind: 'os-secure'
  read(input: NativeRequest): Promise<{ status: 'missing' | 'legacy-unowned' } | { status: 'found'; accountOwner: Owner; ref: string; value: string }>
  writeOnce(input: NativeRequest & { operationId: string; value: string }): Promise<CredentialWriteStatus>
  queryWrite(input: NativeRequest & { operationId: string }): Promise<CredentialWriteStatus>
}
interface HostServices {
  get(name: string): unknown
  reflect?: { _getImpl(name: string): unknown }
}
const identity = (value: unknown): unknown => (value as Record<symbol, unknown> | undefined)?.[Symbol.for('cordis.original')] ?? value
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const owner = (v: unknown): v is Owner => object(v) && typeof v.platformOrigin === 'string' && v.platformOrigin.length > 0
  && typeof v.memberId === 'string' && v.memberId.length > 0
const same = (a: Owner, b: Owner) => a.platformOrigin === b.platformOrigin && a.memberId === b.memberId
const failure = (code: string, commit = 'not_attempted') => Object.assign(new Error(code), { code, commit })
const managedVideo = (ref: string) => /^BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY$/.test(ref)
const managedModel = (ref: string) => /^BAISHANG_MODEL_[0-9A-F]{32}_API_KEY$/.test(ref)
const operation = (id: string | undefined): string => {
  if (!id || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) throw failure('CREDENTIAL_OPERATION_REQUIRED')
  return id
}

/** Uses current Host authority even when a trusted in-process consumer supplies its original capture. */
export function createSecureReferenceAccess(ctx: HostServices, legacyPresent: (ref: string) => boolean, closed: () => boolean) {
  function capture(supplied?: CredentialAccess) {
    const service = ctx.get('membershipSession') as { captureBusinessSession?(): CredentialAccess } | undefined
    const registration = ctx.reflect?._getImpl('membershipSession')
    const captured = service?.captureBusinessSession?.()
    if (!registration || !owner(captured?.accountOwner) || typeof captured.assertCurrent !== 'function') throw failure('MEMBER_AUTHORITY_UNAVAILABLE')
    const accountOwner = Object.freeze({ ...captured.accountOwner })
    const assertCurrent = () => {
      if (closed() || identity(ctx.get('membershipSession')) !== identity(service) || ctx.reflect?._getImpl('membershipSession') !== registration) throw failure('MEMBER_CHANGED')
      captured.assertCurrent()
      if (supplied) {
        if (!owner(supplied.accountOwner) || !same(accountOwner, supplied.accountOwner) || typeof supplied.assertCurrent !== 'function') throw failure('MEMBER_CHANGED')
        supplied.assertCurrent()
      }
    }
    assertCurrent()
    return { accountOwner, assertCurrent }
  }
  async function access(ref: string, mode: 'read' | 'describe' | 'write' | 'query', supplied?: CredentialAccess, operationId?: string) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw failure('INVALID_CREDENTIAL_REF')
    const auth = capture(supplied)
    const authorityName = managedModel(ref) ? 'settings' : 'arkProviderConfigs'
    const provider = ctx.get(authorityName) as { authorizeCredentialRef?: (ref: string, mode: string, auth: CredentialAccess, op?: string) => Promise<unknown> } | undefined
    const registration = ctx.reflect?._getImpl(authorityName)
    if (ref === 'ARK_API_KEY') throw failure('CREDENTIAL_OWNERSHIP_UNCONFIRMED')
    if (managedVideo(ref) || managedModel(ref)) {
      if (!registration || typeof provider?.authorizeCredentialRef !== 'function') throw failure('CREDENTIAL_AUTHORITY_UNAVAILABLE')
      await provider.authorizeCredentialRef(ref, mode, auth, operationId)
      auth.assertCurrent()
      if (identity(ctx.get(authorityName)) !== identity(provider) || ctx.reflect?._getImpl(authorityName) !== registration) throw failure('CREDENTIAL_AUTHORITY_CHANGED')
    }
    const native = ctx.get('credentialSecureStorage') as CredentialSecureStorage | undefined
    const nativeRegistration = ctx.reflect?._getImpl('credentialSecureStorage')
    if (!nativeRegistration || native?.storageKind !== 'os-secure' || !['read','writeOnce','queryWrite'].every(k => typeof (native as unknown as Record<string,unknown>)[k] === 'function')) throw failure('SECURE_STORAGE_UNAVAILABLE')
    const check = () => {
      auth.assertCurrent()
      if (identity(ctx.get('credentialSecureStorage')) !== identity(native) || ctx.reflect?._getImpl('credentialSecureStorage') !== nativeRegistration) throw failure('SECURE_STORAGE_CHANGED')
      if ((managedVideo(ref) || managedModel(ref)) && (identity(ctx.get(authorityName)) !== identity(provider) || ctx.reflect?._getImpl(authorityName) !== registration)) throw failure('CREDENTIAL_AUTHORITY_CHANGED')
    }
    check()
    return { auth, native, check, request: { ...auth, ref, ...(operationId ? { operationId } : {}), assertCurrent: check } }
  }
  async function read(ref: string, supplied?: CredentialAccess, mode: 'read' | 'describe' = 'read') {
    const a = await access(ref, mode, supplied)
    const result = await nativeCall(() => a.native.read(a.request), false); a.check()
    if (result.status === 'legacy-unowned' || result.status === 'missing' && legacyPresent(ref)) throw failure('CREDENTIAL_OWNERSHIP_UNCONFIRMED')
    if (result.status === 'missing') return undefined
    if (result.status !== 'found' || !owner(result.accountOwner) || !same(result.accountOwner, a.auth.accountOwner)
      || result.ref !== ref || typeof result.value !== 'string' || result.value.length === 0 || result.value.length > 65536) throw failure('SECURE_STORAGE_PROTOCOL')
    return result.value
  }
  function receipt(value: CredentialWriteStatus, request: NativeRequest & { operationId: string }): CredentialWriteStatus {
    if (!value || !owner(value.accountOwner) || !same(value.accountOwner,request.accountOwner)
      || value.ref !== request.ref || value.operationId !== request.operationId
      || !['confirmed','not-attempted','unknown','denied','locked','cancelled'].includes(value.status)) throw failure('SECURE_STORAGE_PROTOCOL','unknown')
    return { accountOwner:request.accountOwner,ref:request.ref,operationId:request.operationId,status:value.status }
  }
  // Error text/causes from native calls can contain secrets; expose only the bounded status.
  async function nativeCall<T>(run: () => Promise<T>, writing: boolean): Promise<T> {
    try { return await run() } catch (error: unknown) {
      const code = object(error) && ['SECURE_STORAGE_LOCKED','SECURE_STORAGE_DENIED','SECURE_STORAGE_CANCELLED'].includes(String(error.code))
        ? String(error.code) : 'SECURE_STORAGE_UNCONFIRMED'
      throw failure(code, writing ? 'unknown' : 'not_attempted')
    }
  }
  return {
    capture,
    async resolve(ref: string, supplied?: CredentialAccess): Promise<ResolvedCredential | undefined> {
      const value = await read(ref,supplied)
      return value === undefined ? undefined : { value,source:'os-secure' }
    },
    async describe(ref: string, supplied?: CredentialAccess): Promise<CredentialInfo> {
      const value = await read(ref,supplied,'describe')
      return { configured:value !== undefined,writable:value === undefined,...(value === undefined ? {} : {source:'os-secure'}) }
    },
    async set(ref: string, value: string, supplied?: CredentialAccess, operationId?: string): Promise<void> {
      if (typeof value !== 'string' || value.length === 0 || value.length > 65536) throw failure('INVALID_CREDENTIAL_VALUE')
      const id = operation(operationId), a = await access(ref,'write',supplied,id)
      const request = { ...a.request,operationId:id }
      const prior = receipt(await nativeCall(() => a.native.queryWrite(request),false),request); a.check()
      if (prior.status !== 'not-attempted') throw failure('CREDENTIAL_WRITE_ALREADY_ATTEMPTED_USE_QUERY',prior.status === 'confirmed' ? 'confirmed' : 'unknown')
      const current = await nativeCall(() => a.native.read(request),false);a.check()
      if (current.status !== 'missing' || legacyPresent(ref)) throw failure(current.status === 'legacy-unowned' || legacyPresent(ref) ? 'CREDENTIAL_OWNERSHIP_UNCONFIRMED' : 'CREDENTIAL_IMMUTABLE')
      const result = receipt(await nativeCall(() => a.native.writeOnce({ ...request,value }),true),request);a.check()
      if (result.status !== 'confirmed') throw failure('CREDENTIAL_WRITE_'+result.status.toUpperCase(),result.status === 'unknown' ? 'unknown' : 'not_attempted')
    },
    async queryWrite(ref: string, operationId: string, supplied?: CredentialAccess): Promise<CredentialWriteStatus> {
      const id=operation(operationId),a=await access(ref,'query',supplied,id),request={...a.request,operationId:id}
      const result=receipt(await nativeCall(()=>a.native.queryWrite(request),false),request);a.check();return result
    },
    async unset(ref: string, supplied?: CredentialAccess): Promise<void> {
      capture(supplied)
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw failure('INVALID_CREDENTIAL_REF')
      throw failure('CREDENTIAL_IMMUTABLE')
    }
  }
}
