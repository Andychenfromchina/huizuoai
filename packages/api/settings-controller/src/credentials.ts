/**
 * Host owner of the `credentials` Remote namespace: the reference half of
 * `ctx.credentials` as a browser configuration page reads and writes it.
 *
 * @module @deepseek-ai/dsh-api-settings-controller/src/credentials.ts
 */

import { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialProvider } from '@deepseek-ai/dsh-credentials'
import type { CredentialInfo, CredentialRef } from '@deepseek-ai/dsh-credentials/types'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { CredentialWriteReceipt } from './types.ts'

/**
 * Fan-out bound on one remote `describe` batch. A settings page asks about the
 * references its own rows name, so this is far above any real page and still
 * keeps one authenticated request from starting unbounded provider work.
 */
const MAX_DESCRIBE_REFS = 64
const PRODUCT_REF = /^BAISHANG_(MODEL|VIDEO)_/
const OPERATION = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const productReceiptSchema = z.object({
  ref: z.string(), operationId: z.string(),
  status: z.enum(['confirmed', 'not-attempted', 'unknown', 'denied', 'locked', 'cancelled']),
  accountOwner: z.object({ platformOrigin: z.string(), memberId: z.string() }),
})

interface ProductAuthority {
  accountOwner: { platformOrigin: string; memberId: string }
  assertCurrent: () => void
}
interface ProductReceipt extends CredentialWriteReceipt {
  accountOwner: ProductAuthority['accountOwner']
}
type ProductCredentials = CredentialProvider & {
  describe(ref: CredentialRef, authority: ProductAuthority): Promise<CredentialInfo>
  writeOnce?(ref: CredentialRef, value: string, operationId: string, authority: ProductAuthority): Promise<ProductReceipt>
  queryWrite?(ref: CredentialRef, operationId: string, authority: ProductAuthority): Promise<ProductReceipt>
}
const PRODUCT_ERRORS = new Set(['SECURE_STORAGE_UNAVAILABLE', 'SECURE_STORAGE_UNCONFIRMED', 'SECURE_STORAGE_PROTOCOL',
  'SECURE_STORAGE_DENIED', 'SECURE_STORAGE_LOCKED', 'SECURE_STORAGE_CANCELLED', 'MEMBER_CHANGED',
  'MEMBER_AUTHORITY_UNAVAILABLE', 'CREDENTIAL_AUTHORITY_UNAVAILABLE', 'CREDENTIAL_AUTHORITY_CHANGED',
  'CREDENTIAL_NOT_OWNED', 'CREDENTIAL_OPERATION_REQUIRED', 'CREDENTIAL_OPERATION_CONFLICT',
  'INVALID_CREDENTIAL_REQUEST', 'INVALID_CREDENTIAL_VALUE', 'OPERATION_NOT_FOUND', 'OPERATION_SUPERSEDED',
  'CONFIG_NOT_OWNED', 'CREDENTIAL_IMMUTABLE'])
function productFailure(code: string, commit: 'unknown' | 'not_attempted' = 'not_attempted'): Error {
  return Object.assign(new Error(code), { code, commit })
}

const credentialRefSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const describeRequestSchema = z.object({
  refs: z.array(credentialRefSchema).max(MAX_DESCRIBE_REFS),
})
const setRequestSchema = z.object(
  { ref: credentialRefSchema, value: z.string().min(1), operationId: z.string().regex(OPERATION).optional() },
)
const queryWriteSchema = z.object({ ref: credentialRefSchema, operationId: z.string().regex(OPERATION) })
const unsetRequestSchema = z.object({ ref: credentialRefSchema })

/** Parse the domain constraints that are more specific than generated TypeScript codecs. */
function parseRequest<T>(method: string, schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new RemoteError('gateway/bad-request', `invalid payload for ${method}`, { issues: parsed.error.issues })
  }
  return parsed.data
}

/**
 * Copy exactly the fields {@link CredentialInfo} declares. The Gateway returns
 * a business result without decoding it, so a provider whose `describe` carried
 * extra enumerable properties would otherwise serialize them to the caller.
 * @param info - the provider's answer for one reference.
 * @returns the same facts with nothing else attached.
 */
function projectCredentialInfo(info: CredentialInfo): CredentialInfo {
  return {
    configured: info.configured,
    ...info.source === undefined ? {} : { source: info.source },
    writable: info.writable,
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `credentials` Remote namespace. */
    credentialsController: CredentialsController
  }
}

/**
 * Host service backing the generated `ctx.remote.credentials` namespace. It
 * carries every wire obligation the credential seam itself does not: the batch
 * fan-out bound, the field-by-field view projection, the reference-grammar
 * guard, and the refusal mapping. Secret values cross in one direction only —
 * no method here returns one.
 */
export class CredentialsController extends TypertRemoteService {
  /** @param ctx - Host context where a credential provider may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'credentialsController', { namespace: 'credentials' })
  }

  /**
   * Describe several references for one configuration surface. Batched because
   * a settings page describes every reference its rows name at once, and one
   * round trip keeps those rows from settling separately.
   * @param refs - reference names, at most {@link MAX_DESCRIBE_REFS}; a name outside the grammar
   *   rejects the whole call as `gateway/bad-request`.
   * @returns one view per requested name, keyed by that name.
   * @throws RemoteError when the request is invalid or no credential provider is mounted.
   */
  @Remote
  async describe(refs: string[]): Promise<Record<string, CredentialInfo>> {
    const request = parseRequest('credentials.describe', describeRequestSchema, { refs })
    const branded = request.refs.map(ref => [ref, credentialRef(ref)] as const)
    const credentials = this.provider()
    const entries = await Promise.all(branded.map(async ([ref, key]) => {
      const info = PRODUCT_REF.test(ref) ? await this.productOperation(ref, async () => {
        const authority = this.captureProductOwner()
        const result = await (credentials as ProductCredentials).describe(key, authority)
        authority.assertCurrent()
        if (result.source !== 'os-secure') throw productFailure('SECURE_STORAGE_UNAVAILABLE')
        return result
      }) : await credentials.describe(key)
      return [ref, projectCredentialInfo(info)] as const
    }))
    return Object.fromEntries(entries)
  }

  /**
   * Store one value from a configuration surface. The value crosses the wire in
   * this direction only: no read path returns it.
   * @param ref - reference name to store under.
   * @param value - the non-empty secret value.
   * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
   * @param operationId - Stable write identifier required for product credential references.
   */
  @Remote
  async set(ref: string, value: string, operationId?: string): Promise<void> {
    const request = parseRequest('credentials.set', setRequestSchema, { ref, value, operationId })
    const branded = credentialRef(request.ref)
    const credentials = this.provider()
    if (PRODUCT_REF.test(request.ref)) {
      const id = request.operationId
      if (!id) throw new RemoteError('gateway/bad-request', 'credential operationId is required', {})
      await this.productOperation(ref, async () => {
        const authority = this.captureProductOwner(), product = credentials as ProductCredentials
        if (!product.writeOnce) throw productFailure('SECURE_STORAGE_UNAVAILABLE')
        const receipt = await product.writeOnce(branded, request.value, id, authority)
        const result = this.projectReceipt(receipt, ref, id, authority)
        if (result.status !== 'confirmed') throw productFailure('SECURE_STORAGE_UNCONFIRMED', 'unknown')
      }, true)
      return
    }
    await this.write(request.ref, () => credentials.set(branded, request.value))
  }

  /**
   * Query the original owner-bound write; never retries a native write.
   * @param ref - Product credential reference from the original write.
   * @param operationId - Identifier supplied to that write.
   * @returns The owner-scoped write receipt without the credential value.
   */
  @Remote
  async queryWrite(ref: string, operationId: string): Promise<CredentialWriteReceipt> {
    const request = parseRequest('credentials.queryWrite', queryWriteSchema, { ref, operationId })
    if (!PRODUCT_REF.test(ref)) throw new RemoteError('gateway/bad-request', 'queryWrite requires a product reference', {})
    const credentials = this.provider() as ProductCredentials
    return this.productOperation(ref, async () => {
      const authority = this.captureProductOwner()
      if (!credentials.queryWrite) throw productFailure('SECURE_STORAGE_UNAVAILABLE')
      return this.projectReceipt(await credentials.queryWrite(credentialRef(request.ref), request.operationId, authority),
        ref, operationId, authority)
    })
  }

  /**
   * Remove one reference from a configuration surface.
   * @param ref - reference name to remove.
   * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
   */
  @Remote
  async unset(ref: string): Promise<void> {
    const request = parseRequest('credentials.unset', unsetRequestSchema, { ref })
    const branded = credentialRef(request.ref)
    const credentials = this.provider()
    await this.write(request.ref, () => credentials.unset(branded))
  }

  /** The authenticated Host session is the only source of product account ownership. */
  private captureProductOwner(): ProductAuthority {
    const member = this.ctx.get('membershipSession') as { captureBusinessSession?(): ProductAuthority } | undefined
    const captured = member?.captureBusinessSession?.()
    if (!captured?.accountOwner || typeof captured.assertCurrent !== 'function') {
      throw productFailure('MEMBER_AUTHORITY_UNAVAILABLE')
    }
    captured.assertCurrent()
    return { accountOwner: { ...captured.accountOwner }, assertCurrent: () => { captured.assertCurrent() } }
  }

  private projectReceipt(receipt: unknown, ref: string, operationId: string, authority: ProductAuthority): CredentialWriteReceipt {
    authority.assertCurrent()
    const parsed = productReceiptSchema.safeParse(receipt)
    if (!parsed.success || parsed.data.ref !== ref || parsed.data.operationId !== operationId
      || parsed.data.accountOwner.platformOrigin !== authority.accountOwner.platformOrigin
      || parsed.data.accountOwner.memberId !== authority.accountOwner.memberId) throw productFailure('SECURE_STORAGE_PROTOCOL', 'unknown')
    return { ref, operationId, status: parsed.data.status }
  }

  /** Product failures are bounded codes: native messages and submitted values never leave the Host. */
  private async productOperation<T>(ref: string, run: () => Promise<T>, writing = false): Promise<T> {
    try { return await run() }
    catch (error) {
      const failure = error as { code?: unknown; commit?: unknown } | undefined
      const code = typeof failure?.code === 'string' && PRODUCT_ERRORS.has(failure.code)
        ? failure.code : 'SECURE_STORAGE_UNCONFIRMED'
      const commit = failure?.commit === 'not_attempted' ? 'not_attempted'
        : failure?.commit === 'unknown' || writing ? 'unknown' : 'not_attempted'
      throw new RemoteError('credential/rejected', code, { ref, commit })
    }
  }

  /** Resolve the optional provider or report how to supply it. */
  private provider(): CredentialProvider {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'credentials service is absent: this deployment does not mount a credential provider (e.g. @deepseek-ai/dsh-credentials-local) in its composition',
        {},
      )
    }
    return credentials
  }

  /**
   * Run one remote write and report every refusal as `credential/rejected`
   * carrying the seam's own message: a provider refusal, such as a stored
   * document that no longer parses, is what a settings page must show
   * verbatim. Callers brand the reference before entering, so a name outside
   * the grammar never reaches this path and fails the same way it does on the
   * read side. The details name only the reference, so no failure path can
   * carry the value back out.
   */
  private async write(ref: string, write: () => Promise<void>): Promise<void> {
    try {
      await write()
    } catch (error: unknown) {
      throw new RemoteError(
        'credential/rejected',
        error instanceof Error ? error.message : String(error),
        { ref },
        { cause: error },
      )
    }
  }
}

export default CredentialsController
