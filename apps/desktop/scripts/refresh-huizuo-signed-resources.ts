/** Refresh derived resource pins from an already verified native-signing receipt before outer signing. */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { load } from 'js-yaml'
import { sealProfileTemplates } from '../src/huizuo-product-adapter.ts'
import { runtimePath } from '../src/runtime-tree.ts'

const RESOURCES = 'Contents/Resources/'
const PACKAGES = RESOURCES + 'baishang-entry/app/input/packages/'
const ASR = PACKAGES + 'dsh-asr-runtime-darwin-arm64/'
const MEDIA = PACKAGES + 'dsh-media-runtime-darwin-arm64/'
const PIL = PACKAGES + 'dsh-local-media-drawing/vendor/PIL/'
const INGEST_CLOSURE = PACKAGES + 'dsh-local-media-drawing/ingest-closure.mjs'
const TEMPLATE = RESOURCES + 'profile-templates/profile-cordis.patch.yml'
const SHA256 = /^[a-f0-9]{64}$/u

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`signed resources: invalid ${label}`)
  return value as Record<string, unknown>
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`signed resources: invalid ${label}`)
  return value
}

function filePin(path: string) {
  const before = lstatSync(path)
  if (!before.isFile() || before.isSymbolicLink() || realpathSync(path) !== path) throw new Error(`signed resources: not a physical regular file: ${path}`)
  const bytes = readFileSync(path)
  const after = lstatSync(path)
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error(`signed resources: file changed while hashing: ${path}`)
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

interface RefreshOptions {
  readonly appPath: string
  readonly nativeReceiptPath: string
  readonly nativeReceiptSha256: string
  readonly apply: boolean
  readonly auditPath?: string
}

/**
 * Update only original pins whose signed native bytes match a fixed, verified signing receipt.
 * @param options New staging bundle, receipt hash, and an optional explicit write operation.
 * @returns Exact native changes and metadata pins; all ordinary/model bytes are checked unchanged.
 */
export async function refreshHuizuoSignedResources(options: RefreshOptions) {
  const appPath = resolve(options.appPath)
  if (appPath.startsWith('/Applications/') || !appPath.endsWith('.app') || realpathSync(appPath) !== appPath) throw new Error('signed resources: a separate physical staging app is required')
  if (!SHA256.test(options.nativeReceiptSha256) || filePin(options.nativeReceiptPath).sha256 !== options.nativeReceiptSha256) throw new Error('signed resources: native receipt hash mismatch')
  const receipt = object(JSON.parse(readFileSync(options.nativeReceiptPath, 'utf8')), 'native receipt')
  const baseline = resolve(text(receipt.appPath, 'signed baseline app'))
  if (appPath === baseline) throw new Error('signed resources: the sealed source app must remain unchanged')
  const receiptManifest = object(receipt.manifest, 'signed manifest reference')
  const manifestPath = text(receiptManifest.path, 'signed manifest path')
  const manifestPin = filePin(manifestPath)
  if (manifestPin.sha256 !== receiptManifest.sha256 || manifestPin.bytes !== receiptManifest.bytes) throw new Error('signed resources: signed manifest reference mismatch')
  const inventory = object(JSON.parse(readFileSync(manifestPath, 'utf8')), 'signed manifest')
  const config = object(JSON.parse(readFileSync(new URL('../config/huizuo-product.json', import.meta.url), 'utf8')), 'product configuration')
  const expectedTeam = text(object(config.nativeHelper, 'native helper configuration').teamId, 'expected Team ID')
  const signatures = object(receipt.nativeSignatureSummary, 'native signature summary')
  if (signatures.allDeveloperIdTeamTimestampRuntimeAndStrictVerified !== true || signatures.allIdentifiersAndEntitlementsMatchAcceptedRoles !== true
    || !Array.isArray(signatures.items) || signatures.items.length !== signatures.count) throw new Error('signed resources: incomplete native signature verification')
  const native = new Map<string, Record<string, unknown>>()
  for (const value of signatures.items) {
    const item = object(value, 'native role')
    const path = text(item.path, 'native role path')
    runtimePath(appPath, path)
    if (native.has(path)) throw new Error(`signed resources: duplicate native role: ${path}`)
    native.set(path, item)
  }
  const verifySealedFile = (root: string, relativePath: string): string => {
    const expected = object(inventory[relativePath], `baseline metadata ${relativePath}`)
    const path = runtimePath(root, relativePath)
    const actual = filePin(path)
    if (expected.kind !== 'file' || expected.sha256 !== actual.sha256 || expected.bytes !== actual.bytes) throw new Error(`signed resources: sealed file changed: ${relativePath}`)
    return path
  }
  const originals = new Map<string, string>()
  for (const path of [ASR + 'manifest.json', MEDIA + 'runtime-manifest.json', MEDIA + 'binding.mjs', INGEST_CLOSURE, TEMPLATE]) originals.set(path, readFileSync(verifySealedFile(baseline, path), 'utf8'))
  for (const name of Object.keys(sealProfileTemplates(join(appPath, RESOURCES, 'profile-templates')))) {
    const path = RESOURCES + 'profile-templates/' + name
    if (path !== TEMPLATE) verifySealedFile(appPath, path)
  }
  const nativeChanges: { path: string, role: string, before: { bytes?: number, sha256: string }, after: { bytes: number, sha256: string } }[] = []
  let unchangedPins = 0
  const updatePin = (pin: Record<string, unknown>, path: string, sizeKey: 'bytes' | 'size' = 'bytes') => {
    const expectedHash = text(pin.sha256, `pin SHA-256 ${path}`)
    if (!SHA256.test(expectedHash)) throw new Error(`signed resources: invalid SHA-256: ${path}`)
    const expectedSize = pin[sizeKey]
    if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || Number(expectedSize) < 0)) throw new Error(`signed resources: invalid pin size: ${path}`)
    const actual = filePin(runtimePath(appPath, path))
    if (actual.sha256 === expectedHash && (expectedSize === undefined || actual.bytes === expectedSize)) { unchangedPins += 1; return null }
    const role = native.get(path)
    const allowedPath = path.startsWith(ASR + 'python/') || path.startsWith(ASR + 'vendor/') || path.startsWith(PIL) || path === MEDIA + 'bin/baishang-media-helper'
    if (!allowedPath || !role || role.unsignedSha256 !== expectedHash || role.signedSha256 !== actual.sha256
      || role.signedBytes !== actual.bytes || expectedSize !== undefined && role.unsignedBytes !== expectedSize
      || role.teamId !== expectedTeam || role.developerIdAuthority !== true || role.strictVerification !== true
      || role.secureTimestamp !== true || role.hardenedRuntime !== true || role.identifierMatchesAcceptedRole !== true
      || role.entitlementsMatchAcceptedRole !== true || role.hardenedRuntimeMatchesAcceptedRole !== true) {
      throw new Error(`signed resources: change is not an accepted native signature: ${path}`)
    }
    const change = { path, role: text(role.role, 'native role name'), before: { ...(typeof expectedSize === 'number' ? { bytes: expectedSize } : {}), sha256: expectedHash }, after: actual }
    nativeChanges.push(change)
    pin.sha256 = actual.sha256
    if (expectedSize !== undefined) pin[sizeKey] = actual.bytes
    return change
  }
  const asr = object(JSON.parse(originals.get(ASR + 'manifest.json')!), 'ASR manifest')
  if (asr.schema !== 'huizuo-asr-runtime.v2' || asr.platform !== 'darwin' || asr.machine !== 'arm64') throw new Error('signed resources: unsupported ASR manifest')
  for (const section of ['python', 'vendor']) {
    const tree = object(asr[section], `ASR ${section}`)
    const prefix = text(section === 'python' ? tree.prefix : tree.path, `ASR ${section} path`)
    if (!Array.isArray(tree.files)) throw new Error(`signed resources: invalid ASR ${section} files`)
    for (const value of tree.files) {
      const pin = object(value, `ASR ${section} file`)
      const path = ASR + prefix + '/' + text(pin.path, 'ASR file path')
      updatePin(pin, path)
    }
  }
  const python = object(asr.python, 'ASR python')
  updatePin(python, ASR + text(python.path, 'ASR python executable'))
  const model = object(asr.model, 'ASR model')
  updatePin(model, ASR + text(model.path, 'ASR model path'))
  const asrText = JSON.stringify(asr, null, 2) + '\n'
  const media = object(JSON.parse(originals.get(MEDIA + 'runtime-manifest.json')!), 'media manifest')
  const binaries = object(media.binaries, 'media binaries')
  if (JSON.stringify(Object.keys(binaries).sort()) !== JSON.stringify(['ffmpeg', 'ffprobe', 'helper'])) throw new Error('signed resources: media binary set changed')
  for (const [name, value] of Object.entries(binaries)) {
    const pin = object(value, `media ${name}`)
    updatePin(pin, MEDIA + text(pin.path, `media ${name} path`), 'size')
  }
  const mediaText = JSON.stringify(media, null, 2) + '\n'
  // This generated role table is a runtime consumer of the same native pins.
  // The fixed receipt seals the complete original module; only its unique JSON
  // literal may change. Every ordinary role and the JavaScript body stay fixed.
  const closure = originals.get(INGEST_CLOSURE)!
  const roleTables = [...closure.matchAll(/^const ROLES = (\[[^\n]*\]);$/gmu)]
  if (roleTables.length !== 1) throw new Error('signed resources: ingest role table changed')
  const roleTable = roleTables[0]!
  const roles: unknown = JSON.parse(roleTable[1]!)
  if (!Array.isArray(roles) || roles.length === 0) throw new Error('signed resources: invalid ingest roles')
  for (const value of roles) {
    const pin = object(value, 'ingest role')
    updatePin(pin, RESOURCES + 'baishang-entry/' + text(pin.runtimeRelativePath, 'ingest role path'))
  }
  const closureText = closure.replace(roleTable[0], () => 'const ROLES = ' + JSON.stringify(roles) + ';')
  const hashText = (value: string) => createHash('sha256').update(value).digest('hex')
  const oldMediaHash = hashText(originals.get(MEDIA + 'runtime-manifest.json')!)
  const binding = originals.get(MEDIA + 'binding.mjs')!
  if (binding !== `export const manifestSha256 = '${oldMediaHash}';\n`) throw new Error('signed resources: media binding is not bound to the sealed manifest')
  let templateText = originals.get(TEMPLATE)!
  const template: unknown = load(templateText)
  const replacements = new Map<string, { next: string, count: number, sizeChange?: { before: number, after: number } }>()
  const replaceHash = (before: string, after: string, sizeChange?: { before: number, after: number }) => {
    const old = replacements.get(before)
    if (old && (old.next !== after || JSON.stringify(old.sizeChange) !== JSON.stringify(sizeChange))) throw new Error('signed resources: conflicting template pin changes')
    replacements.set(before, { next: after, count: (old?.count ?? 0) + 1, ...(sizeChange ? { sizeChange } : {}) })
  }
  const packagedPath = (path: string) => path.replace('{{appResources}}/', RESOURCES).replace('{{skillsRoot}}/', RESOURCES + 'baishang-entry/app/input/preset/skills/')
  let videoConfig: Record<string, unknown> | undefined
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (typeof value !== 'object' || value === null) return
    const row = object(value, 'template object')
    if (row.id === 'baishang-video-settings-bindings') {
      if (videoConfig) throw new Error('signed resources: duplicate video binding')
      videoConfig = object(row.config, 'video configuration')
    }
    if (typeof row.path === 'string' && typeof row.sha256 === 'string' && /\{\{(?:appResources|skillsRoot)\}\}\//u.test(row.path)) {
      const path = packagedPath(row.path)
      if (path === ASR + 'manifest.json') {
        if (row.sha256 !== hashText(originals.get(path)!)) throw new Error('signed resources: template ASR manifest pin mismatch')
        replaceHash(row.sha256, hashText(asrText)); row.sha256 = hashText(asrText)
      } else {
        const change = updatePin(row, path)
        if (change) replaceHash(change.before.sha256, change.after.sha256,
          change.before.bytes !== undefined && change.before.bytes !== change.after.bytes ? { before: change.before.bytes, after: change.after.bytes } : undefined)
      }
    }
    for (const item of Object.values(row)) visit(item)
  }
  visit(template)
  if (!videoConfig) throw new Error('signed resources: missing video configuration')
  const ingest = object(videoConfig.ingest, 'ingest configuration')
  const implementation = object(ingest.implementation, 'ingest implementation')
  if (!Array.isArray(implementation.files)) throw new Error('signed resources: invalid ingest files')
  const contractPath = verifySealedFile(appPath, PACKAGES + 'dsh-local-media-drawing/ingest-contract.mjs')
  const { implementationIdentity } = await import(pathToFileURL(contractPath).href)
  const identity = implementationIdentity(implementation.files.map(value => {
    const pin = object(value, 'ingest file')
    return { ...pin, path: runtimePath(appPath, packagedPath(text(pin.path, 'ingest path'))) }
  }))
  const previousIdentity = text(implementation.sha256, 'ingest implementation SHA-256')
  if (identity.sha256 !== previousIdentity) replaceHash(previousIdentity, identity.sha256)
  implementation.sha256 = identity.sha256
  for (const [before, change] of replacements) {
    if (templateText.split(before).length - 1 !== change.count) throw new Error(`signed resources: ambiguous template SHA-256 occurrences: ${before}`)
    if (change.sizeChange) {
      const pattern = new RegExp(`(\\n[ \\t]+bytes: )${change.sizeChange.before}(\\n[ \\t]+sha256: )${before}`, 'gu')
      const matches = [...templateText.matchAll(pattern)]
      if (matches.length !== change.count) throw new Error('signed resources: template byte-count position changed')
      templateText = templateText.replace(pattern, `$1${change.sizeChange.after}$2${before}`)
    }
    templateText = templateText.replaceAll(before, change.next)
  }
  if (JSON.stringify(load(templateText)) !== JSON.stringify(template)) throw new Error('signed resources: template edit changed unrelated values')
  const planned = new Map([[ASR + 'manifest.json', asrText], [MEDIA + 'runtime-manifest.json', mediaText],
    [MEDIA + 'binding.mjs', `export const manifestSha256 = '${hashText(mediaText)}';\n`], [INGEST_CLOSURE, closureText], [TEMPLATE, templateText]])
  const metadata = [...planned].map(([path, contents]) => {
    filePin(runtimePath(appPath, path))
    const current = readFileSync(runtimePath(appPath, path), 'utf8')
    if (current !== originals.get(path) && current !== contents) throw new Error(`signed resources: staging metadata changed outside this repair: ${path}`)
    return { path, before: { bytes: Buffer.byteLength(originals.get(path)!), sha256: hashText(originals.get(path)!) }, after: { bytes: Buffer.byteLength(contents), sha256: hashText(contents) }, needsWrite: current !== contents }
  })
  if (options.apply) {
    if (!options.auditPath) throw new Error('signed resources: applying requires a new external audit path')
    const auditPath = resolve(options.auditPath)
    if (auditPath === appPath || auditPath.startsWith(appPath + '/')) throw new Error('signed resources: audit must be outside the staged app')
    // Reserve the receipt before mutation; a failed apply remains visibly incomplete.
    writeFileSync(auditPath, JSON.stringify({ status: 'APPLYING', metadata }, null, 2) + '\n', { flag: 'wx' })
    for (const [path, contents] of planned) if (metadata.find(item => item.path === path)!.needsWrite) writeFileSync(runtimePath(appPath, path), contents)
  }
  const result = { schema: 'huizuo.signed-resource-refresh.v1', recordedAt: new Date().toISOString(), status: options.apply ? 'APPLIED_AWAITING_CONSUMER_CHECKS_AND_OUTER_SEAL' : 'DRY_RUN', appPath,
    nativeReceipt: { path: resolve(options.nativeReceiptPath), sha256: options.nativeReceiptSha256 }, signedBaselineApp: baseline,
    nativeChanges, unchangedPins, metadata, profileTemplates: options.apply ? sealProfileTemplates(join(appPath, RESOURCES, 'profile-templates')) : undefined,
    descriptorRegenerated: false, outerSigned: false, installed: false }
  if (options.apply) writeFileSync(options.auditPath!, JSON.stringify(result, null, 2) + '\n')
  return result
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { app: { type: 'string' }, receipt: { type: 'string' }, 'receipt-sha256': { type: 'string' }, apply: { type: 'boolean', default: false }, audit: { type: 'string' } } })
  if (!values.app || !values.receipt || !values['receipt-sha256']) throw new Error('usage: --app <staged.app> --receipt <verified-native-receipt.json> --receipt-sha256 <sha256> [--apply --audit <new-receipt.json>]')
  const result = await refreshHuizuoSignedResources({ appPath: values.app, nativeReceiptPath: values.receipt, nativeReceiptSha256: values['receipt-sha256'], apply: values.apply, ...(values.audit ? { auditPath: values.audit } : {}) })
  process.stdout.write(JSON.stringify({ status: result.status, nativeChanges: result.nativeChanges.length, unchangedPins: result.unchangedPins, metadata: result.metadata, audit: values.audit }, null, 2) + '\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: Error) => { process.stderr.write(JSON.stringify({ status: 'FAIL', message: error.message }) + '\n'); process.exitCode = 1 })
}
