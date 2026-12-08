/** Signed nested helper boundaries; original compiler pins and signed derivatives stay distinct. */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { MacOSSigningEnvironment } from '../scripts/desktop-release-environment.mjs'
import type { readHuizuoProductInput } from './huizuo-product-adapter.ts'
import { readHuizuoHelperProfile } from './huizuo-helper-profile.ts'

type HuizuoSignatureVerification = typeof import('../scripts/verify-macos-signature.mjs')

export type HuizuoSourceAudit = ReturnType<typeof readHuizuoProductInput>

export interface HuizuoSignedHelperReceipt {
  readonly schema: 'huizuo-signed-helper.v1'
  readonly source: {
    readonly sourceRevision: string
    readonly compilerExecutableSha256: string
    readonly compilerReceiptSha256: string
    readonly infoPlistSha256: string
    readonly entitlementsSha256: string
    readonly provisioningProfileSha256: string
    readonly nonSignatureDigest: string
  }
  readonly final: {
    readonly helperApp: string
    readonly executableSha256: string
    readonly nonSignatureDigest: string
    readonly receiptPath: string
  }
  readonly signature: {
    readonly identifier: 'ai.baishang.desktop.membership-store'
    readonly teamId: '2U769JZG33'
    readonly authority: string
    readonly architecture: 'arm64'
    readonly hardenedRuntime: true
    readonly secureTimestamp: true
    readonly strictDeepVerification: true
    readonly signedRoleSelfCheck: 0
  }
}

interface HelperInspection {
  readonly details: string
  readonly entitlements: unknown
  readonly architecture: string
}

/** Apple-tool seams replaced by boundary-only tests; production uses the normal signing implementations. */
export interface HuizuoHelperSignatureOperations {
  readonly signBundle: (helperApp: string, identifier: string, expected: MacOSSigningEnvironment, entitlements: string) => Promise<void>
  readonly verifyBundle: (helperApp: string, expected: MacOSSigningEnvironment) => void
  readonly verifyRuntime: (executable: string, expected: MacOSSigningEnvironment) => void
  readonly assertDetails: (details: string, expected: MacOSSigningEnvironment) => void
  readonly inspect: (executable: string, entitlementsFile: string) => HelperInspection
  readonly nonSignatureDigest: (executable: string) => Promise<string>
  readonly selfCheck: (helperApp: string) => { readonly exitCode: number | null; readonly signal: string | null }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function requireExecutable(path: string): void {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o111) === 0) {
    throw new Error('desktop signed helper: executable must be a regular, unlinked executable file')
  }
}

function receiptPath(path: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || path.includes('\0') || path.includes('.app/') || path.includes('.asar/')) {
    throw new Error('desktop signed helper: receipt must be an external absolute path outside packaged content')
  }
  return path
}

function readEntitlements(path: string): unknown {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }))
}

/**
 * Hash all thin arm64 Mach-O bytes before the signature, excluding only signature-size metadata.
 * The helper already carries a linker ad-hoc signature, so both sides must have a terminal signature block.
 * @param executable - Regular helper executable to inspect without modifying it.
 * @returns SHA-256 of the normalized non-signature prefix.
 */
export function huizuoMachONonSignatureDigest(executable: string): string {
  const data = readFileSync(executable)
  const invalid = (): never => { throw new Error('desktop signed helper: invalid Mach-O non-signature layout') }
  if (data.length < 32 || data.readUInt32LE(0) !== 0xfeedfacf) invalid()
  const commandCount = data.readUInt32LE(16)
  const commandBytes = data.readUInt32LE(20)
  if (32 + commandBytes > data.length) invalid()
  const normalized = Buffer.from(data)
  let offset = 32
  let signatureOffset: number | undefined
  for (let index = 0; index < commandCount; index++) {
    if (offset + 8 > 32 + commandBytes) invalid()
    const command = data.readUInt32LE(offset)
    const size = data.readUInt32LE(offset + 4)
    if (size < 8 || size % 8 !== 0 || offset + size > 32 + commandBytes) invalid()
    if (command === 25) {
      if (size < 72) invalid()
      const sectionCount = data.readUInt32LE(offset + 64)
      if (size !== 72 + sectionCount * 80) invalid()
      const name = data.subarray(offset + 8, offset + 24).toString('utf8').replace(/\0.*$/su, '')
      const fileOffset64 = data.readBigUInt64LE(offset + 40)
      const fileSize64 = data.readBigUInt64LE(offset + 48)
      if (fileOffset64 > BigInt(Number.MAX_SAFE_INTEGER) || fileSize64 > BigInt(Number.MAX_SAFE_INTEGER)) invalid()
      const fileOffset = Number(fileOffset64)
      const fileSize = Number(fileSize64)
      if (fileOffset + fileSize > data.length) invalid()
      if (name === '__LINKEDIT') {
        if (sectionCount !== 0 || fileOffset + fileSize !== data.length || data.readBigUInt64LE(offset + 32) < fileSize64) invalid()
        normalized.writeBigUInt64LE(0n, offset + 32)
        normalized.writeBigUInt64LE(0n, offset + 48)
      }
    }
    if (command === 29) {
      if (signatureOffset !== undefined || size !== 16) invalid()
      const start = data.readUInt32LE(offset + 8)
      const length = data.readUInt32LE(offset + 12)
      if (start < 32 + commandBytes || start + length !== data.length) invalid()
      signatureOffset = start
      normalized.writeUInt32LE(0, offset + 8)
      normalized.writeUInt32LE(0, offset + 12)
    }
    offset += size
  }
  if (offset !== 32 + commandBytes || signatureOffset === undefined) invalid()
  return createHash('sha256').update(normalized.subarray(0, signatureOffset)).digest('hex')
}

function defaultNonSignatureDigest(executable: string): Promise<string> {
  return new Promise((resolveDigest) => { resolveDigest(huizuoMachONonSignatureDigest(executable)) })
}

function defaultOperations(verification: HuizuoSignatureVerification): HuizuoHelperSignatureOperations {
  return {
    signBundle: async (helperApp, identifier, expected, entitlements) => {
      await verification.signMacOSRuntimeCode(helperApp, identifier, expected, entitlements)
    },
    verifyBundle: verification.verifyMacOSSignature,
    verifyRuntime: verification.verifyMacOSRuntimeCode,
    assertDetails: verification.assertMacOSRuntimeSignatureDetails,
    inspect(executable, _entitlementsFile) {
      const signed = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', '--entitlements', '-', '--xml', executable], { encoding: 'utf8' })
      if (signed.error !== undefined || signed.status !== 0) throw new Error('desktop signed helper: cannot inspect signature and entitlements')
      execFileSync('/usr/bin/lipo', [executable, '-verify_arch', 'arm64'], { encoding: 'utf8' })
      const architecture = execFileSync('/usr/bin/lipo', ['-archs', executable], { encoding: 'utf8' })
      return {
        details: `${signed.stdout}${signed.stderr}`,
        entitlements: JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], { input: signed.stdout, encoding: 'utf8' })),
        architecture,
      }
    },
    nonSignatureDigest: defaultNonSignatureDigest,
    selfCheck(helperApp) {
      const executable = join(helperApp, 'Contents', 'MacOS', 'BaishangMembershipStore')
      const result = spawnSync(executable, ['--self-check'], { env: {}, stdio: 'ignore', timeout: 20_000 })
      if (result.error !== undefined) throw new Error('desktop signed helper: signed-role self-check could not execute')
      return { exitCode: result.status, signal: result.signal }
    },
  }
}

function inspectRoles(
  executable: string, expected: MacOSSigningEnvironment, entitlementsFile: string,
  operations: HuizuoHelperSignatureOperations,
): HelperInspection {
  const inspected = operations.inspect(executable, entitlementsFile)
  operations.assertDetails(inspected.details, expected)
  const fields = new Set(inspected.details.split(/\r?\n/u).map(line => line.trim()))
  if (!fields.has('Identifier=ai.baishang.desktop.membership-store')) throw new Error('desktop signed helper: incorrect bundle identifier')
  if (!isDeepStrictEqual(inspected.entitlements, readEntitlements(entitlementsFile))) {
    throw new Error('desktop signed helper: embedded entitlements differ from the approved source')
  }
  if (!inspected.architecture.includes('arm64')) throw new Error('desktop signed helper: arm64 architecture is missing')
  return inspected
}

function sourceDigest(audit: HuizuoSourceAudit, name: string): string {
  const pin = audit.files[name]
  if (!pin) throw new Error(`desktop signed helper: missing source pin ${name}`)
  return pin.sha256
}

function checkHelperProfile(helperApp: string, audit: HuizuoSourceAudit): void {
  const path = join(helperApp, 'Contents', 'embedded.provisionprofile')
  const profile = readHuizuoHelperProfile(path, {
    bundleId: 'ai.baishang.desktop.membership-store', teamId: audit.environment.helperTeamId,
    entitlementsPath: audit.environment.helperEntitlements,
  })
  if (profile.sha256 !== sourceDigest(audit, 'nativeHelperProvisioningProfile')) {
    throw new Error('desktop signed helper: provisioning profile differs from the sealed source')
  }
}

function checkPresignInput(helperApp: string, audit: HuizuoSourceAudit): void {
  const executable = join(helperApp, 'Contents', 'MacOS', 'BaishangMembershipStore')
  requireExecutable(executable)
  if (sha256(executable) !== sourceDigest(audit, 'nativeHelper')) throw new Error('desktop signed helper: compiler source changed before signing')
  const sourcePlist = join(audit.environment.helperApp, 'Contents', 'Info.plist')
  const finalPlist = join(helperApp, 'Contents', 'Info.plist')
  if (sha256(sourcePlist) !== sourceDigest(audit, 'nativeHelperPlist') || sha256(finalPlist) !== sourceDigest(audit, 'nativeHelperPlist')) {
    throw new Error('desktop signed helper: source or final Info.plist changed')
  }
  if (sha256(join(audit.environment.helperApp, 'Contents', 'embedded.provisionprofile')) !== sourceDigest(audit, 'nativeHelperProvisioningProfile')) {
    throw new Error('desktop signed helper: source provisioning profile changed')
  }
  checkHelperProfile(helperApp, audit)
}

function selfCheck(helperApp: string, operations: HuizuoHelperSignatureOperations): void {
  const result = operations.selfCheck(helperApp)
  if (result.exitCode !== 0 || result.signal !== null) {
    throw new Error(`desktop signed helper: signed-role self-check failed (exit ${String(result.exitCode)}, signal ${String(result.signal)})`)
  }
}

/**
 * Sign the exact final nested helper and issue a receipt only after actual signature checks pass.
 * @param options - Sealed adapter audit, final helper location, external receipt, expected release identity and Apple-tool seams.
 * @returns Receipt binding original compiler input, final bytes, non-signature code and verified roles.
 */
export async function signHuizuoNestedHelper(options: {
  readonly audit: HuizuoSourceAudit
  readonly helperApp: string
  readonly receiptPath: string
  readonly expected: MacOSSigningEnvironment
  readonly verification?: HuizuoSignatureVerification
  readonly operations?: HuizuoHelperSignatureOperations
}): Promise<HuizuoSignedHelperReceipt> {
  const { audit, expected } = options
  const operations = options.operations ?? defaultOperations(options.verification ?? await import('../scripts/verify-macos-signature.mjs'))
  const destination = receiptPath(options.receiptPath)
  if (expected.teamId !== audit.environment.helperTeamId) throw new Error('desktop signed helper: signing team differs from the helper contract')
  const executable = join(options.helperApp, 'Contents', 'MacOS', 'BaishangMembershipStore')
  checkPresignInput(options.helperApp, audit)
  const originalDigest = await operations.nonSignatureDigest(executable)
  const entitlements = audit.environment.helperEntitlements
  await operations.signBundle(options.helperApp, 'ai.baishang.desktop.membership-store', expected, entitlements)
  requireExecutable(executable)
  operations.verifyBundle(options.helperApp, expected)
  operations.verifyRuntime(executable, expected)
  inspectRoles(executable, expected, entitlements, operations)
  const finalDigest = await operations.nonSignatureDigest(executable)
  if (finalDigest !== originalDigest) throw new Error('desktop signed helper: non-signature code changed during signing')
  const codeResources = join(options.helperApp, 'Contents', '_CodeSignature', 'CodeResources')
  if (!lstatSync(codeResources).isFile() || lstatSync(codeResources).isSymbolicLink()) {
    throw new Error('desktop signed helper: bundle CodeResources is missing')
  }
  checkHelperProfile(options.helperApp, audit)
  selfCheck(options.helperApp, operations)
  const receipt: HuizuoSignedHelperReceipt = {
    schema: 'huizuo-signed-helper.v1',
    source: {
      sourceRevision: audit.environment.sourceRevision,
      compilerExecutableSha256: sourceDigest(audit, 'nativeHelper'),
      compilerReceiptSha256: sourceDigest(audit, 'compilerReceipt'),
      infoPlistSha256: sourceDigest(audit, 'nativeHelperPlist'),
      entitlementsSha256: sha256(entitlements),
      provisioningProfileSha256: sourceDigest(audit, 'nativeHelperProvisioningProfile'),
      nonSignatureDigest: originalDigest,
    },
    final: {
      helperApp: options.helperApp,
      executableSha256: sha256(executable),
      nonSignatureDigest: finalDigest,
      receiptPath: destination,
    },
    signature: {
      identifier: 'ai.baishang.desktop.membership-store', teamId: '2U769JZG33', authority: expected.signingIdentity,
      architecture: 'arm64', hardenedRuntime: true, secureTimestamp: true, strictDeepVerification: true, signedRoleSelfCheck: 0,
    },
  }
  writeFileSync(destination, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 })
  return receipt
}

/**
 * Verify a current signed helper and its per-run receipt without treating the receipt as signature evidence.
 * @param options - Sealed source audit, external receipt, actual helper path and verification seams.
 * @returns The verified signed-helper receipt.
 */
export async function verifyHuizuoNestedHelper(options: {
  readonly audit: HuizuoSourceAudit
  readonly helperApp: string
  readonly receiptPath: string
  readonly expected: MacOSSigningEnvironment
  readonly verification?: HuizuoSignatureVerification
  readonly operations?: HuizuoHelperSignatureOperations
}): Promise<HuizuoSignedHelperReceipt> {
  const { audit, expected } = options
  const operations = options.operations ?? defaultOperations(options.verification ?? await import('../scripts/verify-macos-signature.mjs'))
  const destination = receiptPath(options.receiptPath)
  const raw: unknown = JSON.parse(readFileSync(destination, 'utf8'))
  const receipt = raw as HuizuoSignedHelperReceipt
  if (typeof raw !== 'object' || raw === null || !('schema' in raw) || raw.schema !== 'huizuo-signed-helper.v1'
    || !('signature' in raw) || typeof raw.signature !== 'object' || raw.signature === null) {
    throw new Error('desktop signed helper: missing, stale, or mismatched signed-helper receipt')
  }
  const signature = raw.signature as Record<string, unknown>
  if (receipt.final.receiptPath !== destination
    || receipt.final.helperApp !== options.helperApp || receipt.source.sourceRevision !== audit.environment.sourceRevision
    || receipt.source.compilerExecutableSha256 !== sourceDigest(audit, 'nativeHelper')
    || receipt.source.compilerReceiptSha256 !== sourceDigest(audit, 'compilerReceipt')
    || receipt.source.infoPlistSha256 !== sourceDigest(audit, 'nativeHelperPlist')
    || receipt.source.provisioningProfileSha256 !== sourceDigest(audit, 'nativeHelperProvisioningProfile')
    || receipt.source.nonSignatureDigest !== receipt.final.nonSignatureDigest
    || signature.identifier !== 'ai.baishang.desktop.membership-store' || signature.teamId !== expected.teamId
    || signature.authority !== expected.signingIdentity || signature.architecture !== 'arm64'
    || signature.hardenedRuntime !== true || signature.secureTimestamp !== true || signature.strictDeepVerification !== true
    || signature.signedRoleSelfCheck !== 0) {
    throw new Error('desktop signed helper: missing, stale, or mismatched signed-helper receipt')
  }
  const executable = join(receipt.final.helperApp, 'Contents', 'MacOS', 'BaishangMembershipStore')
  requireExecutable(executable)
  operations.verifyBundle(receipt.final.helperApp, expected)
  operations.verifyRuntime(executable, expected)
  inspectRoles(executable, expected, audit.environment.helperEntitlements, operations)
  if (sha256(executable) !== receipt.final.executableSha256) throw new Error('desktop signed helper: final bytes differ from the receipt')
  if (await operations.nonSignatureDigest(executable) !== receipt.final.nonSignatureDigest) {
    throw new Error('desktop signed helper: non-signature code differs from the receipt')
  }
  if (sha256(join(receipt.final.helperApp, 'Contents', 'Info.plist')) !== sourceDigest(audit, 'nativeHelperPlist')
    || sha256(audit.environment.helperEntitlements) !== receipt.source.entitlementsSha256) {
    throw new Error('desktop signed helper: bundle metadata or entitlement source changed')
  }
  checkHelperProfile(receipt.final.helperApp, audit)
  selfCheck(receipt.final.helperApp, operations)
  return receipt
}
