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
const COVER = RESOURCES + 'baishang-entry/app/input/preset/skills/video-ip-cover-packaging/'
const PORTABLE = 'references/portable-dependencies.json'
const PORTABLE_PATHS = [COVER + PORTABLE, COVER + 'video-ip-cover-packaging/' + PORTABLE]
const PLANNER = PACKAGES + 'dsh-local-media-drawing/auto_editor_planner.py'
const EDITED_COVER = PACKAGES + 'dsh-local-media-drawing/edited_cover.py'
const EDITOR = PACKAGES + 'dsh-auto-editor-runtime-darwin-arm64/'
const MAGICK = PACKAGES + 'dsh-imagemagick-runtime-darwin-arm64/'
const EDITOR_MANIFEST = EDITOR + 'runtime-manifest.json'
const MAGICK_MANIFEST = MAGICK + 'runtime-manifest.json'
const IMAGE_BINDING = MEDIA + 'image-decoder-binding.mjs'
const PUBLISH_BINDING = PACKAGES + 'dsh-platform-publish/lib/media-runtime.js'
const TEMPLATE = RESOURCES + 'profile-templates/profile-cordis.patch.yml'
const WRITER_CONTROL = PACKAGES + 'dsh-local-media-drawing/writer_control.py'
const MEDIA_EXECUTABLES = [MEDIA + 'bin/ffmpeg', MEDIA + 'bin/ffprobe']
const AUDIO_TAIL_MODULES = [
  'dist/index.mjs', 'lib/index.js', 'lib/types/audio-tail-clock.js', 'src/audio-tail-clock.ts',
].map(path => RESOURCES + 'baishang-entry/core/packages/settings/video-settings/' + path)
const NATIVE_TEXT_MODULES = new Map<string, readonly string[]>([
  [WRITER_CONTROL, MEDIA_EXECUTABLES],
  [PACKAGES + 'dsh-delivery-results/lib/audio-tail-clock.js', [EDITOR + 'bin/auto-editor', MAGICK + 'bin/magick']],
  ...AUDIO_TAIL_MODULES.map(path => [path, [EDITOR + 'bin/auto-editor', MAGICK + 'bin/magick']] as const),
])
const SHA256 = /^[a-f0-9]{64}$/u

type NativeReceiptPin = { bytes: number; sha256: string }

// These predicates validate stored receipts. Keep the exact old predicate alongside the signed one.
function updateAudioReceiptCondition(contents: string, role: string, before: NativeReceiptPin, after: NativeReceiptPin) {
  const suffix = '/' + role.slice(PACKAGES.length)
  const decoded = role === MAGICK + 'bin/magick' ? String.raw`\s*&&\s*facts\.decoded\s*===\s*expected` : ''
  const predicate = new RegExp(
    String.raw`runtime\.path\.endsWith\((['"])${suffix}\1\)\s*&&\s*([\s\S]*?)${decoded}\)\s*;?\s*(?=const commands\s*=)`, 'gu',
  )
  const matches = [...contents.matchAll(predicate)]
  const match = matches[0]
  if (!match || matches.length !== 1) throw new Error(`signed resources: receipt role is missing or ambiguous: ${role}`)
  const clause = match[2]!
  const pattern = (pin: NativeReceiptPin) =>
    String.raw`runtime\.bytes\s*===\s*${pin.bytes}\s*&&\s*runtime\.sha256\s*===\s*(?:'${pin.sha256}'|"${pin.sha256}")`
  const oldPin = pattern(before)
  const both = new RegExp(String.raw`^\(\s*${oldPin}\s*\|\|\s*${pattern(after)}\s*\)$`, 'u')
  if (both.test(clause)) return contents
  if (!new RegExp('^' + oldPin + '$', 'u').test(clause)) throw new Error(`signed resources: unexpected receipt identities: ${role}`)
  const pair = `(${clause} || runtime.bytes === ${after.bytes} && runtime.sha256 === '${after.sha256}')`
  return contents.replace(match[0], match[0].replace(clause, pair))
}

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

function readPinnedJson(path: string, sha256: string, label: string) {
  if (!SHA256.test(sha256) || filePin(path).sha256 !== sha256) throw new Error(`signed resources: ${label} hash mismatch`)
  return object(JSON.parse(readFileSync(path, 'utf8')), label)
}

interface RefreshOptions {
  readonly appPath: string
  readonly nativeReceiptPath: string
  readonly nativeReceiptSha256: string
  readonly packageReceipt?: { path: string; sha256: string }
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
  const receipt = readPinnedJson(options.nativeReceiptPath, options.nativeReceiptSha256, 'native receipt')
  const baseline = resolve(text(receipt.appPath, 'signed baseline app'))
  if (appPath === baseline) throw new Error('signed resources: the sealed source app must remain unchanged')
  const stock = options.packageReceipt && readPinnedJson(options.packageReceipt.path, options.packageReceipt.sha256, 'unsigned package receipt')
  const metadataRoot = stock ? resolve(text(stock.appPath, 'unsigned package path')) : baseline
  if (stock && (metadataRoot === appPath || metadataRoot === baseline || realpathSync(metadataRoot) !== metadataRoot)) {
    throw new Error('signed resources: expected a separate frozen unsigned package')
  }
  const inventoryFrom = (owner: Record<string, unknown>) => {
    const ref = object(owner.manifest, 'manifest reference')
    const path = text(ref.path, 'manifest path')
    const actual = filePin(path)
    if (actual.sha256 !== ref.sha256 || actual.bytes !== ref.bytes) throw new Error('signed resources: signed manifest reference mismatch')
    return object(JSON.parse(readFileSync(path, 'utf8')), 'source inventory')
  }
  const signedInventory = inventoryFrom(receipt)
  const inventory = stock ? inventoryFrom(stock) : signedInventory
  const config = object(JSON.parse(readFileSync(new URL('../config/huizuo-product.json', import.meta.url), 'utf8')), 'product configuration')
  const expectedTeam = text(object(config.nativeHelper, 'native helper configuration').teamId, 'expected Team ID')
  const signatures = object(receipt.nativeSignatureSummary, 'native signature summary')
  if (signatures.allDeveloperIdTeamTimestampRuntimeAndStrictVerified !== true
    || signatures.allIdentifiersAndEntitlementsMatchAcceptedRoles !== true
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
  if (stock) {
    const releasePath = RESOURCES + 'release-info.json'
    const release = object(JSON.parse(readFileSync(verifySealedFile(metadataRoot, releasePath), 'utf8')), 'package identity')
    verifySealedFile(appPath, releasePath)
    if (release.buildId !== text(stock.buildId, 'build ID') || release.sourceRevision !== text(stock.sourceRevision, 'source revision')) {
      throw new Error('signed resources: stage and frozen unsigned package identity mismatch')
    }
  }
  const originals = new Map<string, string>()
  for (const path of [ASR + 'manifest.json', MEDIA + 'runtime-manifest.json', MEDIA + 'binding.mjs', INGEST_CLOSURE, TEMPLATE, IMAGE_BINDING, PUBLISH_BINDING, ...PORTABLE_PATHS, EDITOR_MANIFEST, MAGICK_MANIFEST, PLANNER, EDITED_COVER, ...NATIVE_TEXT_MODULES.keys()]) originals.set(path, readFileSync(verifySealedFile(metadataRoot, path), 'utf8'))
  for (const name of Object.keys(sealProfileTemplates(join(appPath, RESOURCES, 'profile-templates')))) {
    const path = RESOURCES + 'profile-templates/' + name
    if (path !== TEMPLATE) verifySealedFile(appPath, path)
  }
  const nativeChanges: {
    path: string
    role: string
    before: { bytes?: number; sha256: string }
    after: {
      bytes: number
      sha256: string
    }
  }[] = []
  let unchangedPins = 0
  const updatePin = (pin: Record<string, unknown>, path: string, sizeKey: 'bytes' | 'size' = 'bytes') => {
    const expectedHash = text(pin.sha256, `pin SHA-256 ${path}`)
    if (!SHA256.test(expectedHash)) throw new Error(`signed resources: invalid SHA-256: ${path}`)
    const expectedSize = pin[sizeKey]
    if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || Number(expectedSize) < 0)) throw new Error(`signed resources: invalid pin size: ${path}`)
    const actual = filePin(runtimePath(appPath, path))
    if (actual.sha256 === expectedHash && (expectedSize === undefined || actual.bytes === expectedSize)) { unchangedPins += 1; return null }
    const role = native.get(path)
    const allowedPath = path.startsWith(ASR + 'python/') || path.startsWith(ASR + 'vendor/') || path.startsWith(PIL)
      || [MEDIA + 'bin/baishang-media-helper', MEDIA + 'bin/ffmpeg', MEDIA + 'bin/ffprobe', MEDIA + 'bin/huizuo-image-decode', EDITOR + 'bin/auto-editor', MAGICK + 'bin/magick'].includes(path)
    if (!allowedPath || !role || role.unsignedSha256 !== expectedHash || role.signedSha256 !== actual.sha256
      || role.signedBytes !== actual.bytes || expectedSize !== undefined && role.unsignedBytes !== expectedSize
      || role.teamId !== expectedTeam || role.developerIdAuthority !== true || role.strictVerification !== true
      || role.secureTimestamp !== true || role.hardenedRuntime !== true || role.identifierMatchesAcceptedRole !== true
      || role.entitlementsMatchAcceptedRole !== true || role.hardenedRuntimeMatchesAcceptedRole !== true) {
      throw new Error(`signed resources: change is not an accepted native signature: ${path}`)
    }
    if (stock) {
      const original = filePin(verifySealedFile(metadataRoot, path))
      const signedOriginal = object(signedInventory[path], 'native predecessor')
      if (original.sha256 !== role.unsignedSha256 || original.bytes !== role.unsignedBytes
        || signedOriginal.sha256 !== original.sha256 || signedOriginal.bytes !== original.bytes) {
        throw new Error(`signed resources: frozen package contains a different native binary: ${path}`)
      }
    }
    const change = { path, role: text(role.role, 'native role name'), before: { ...(typeof expectedSize === 'number' ? { bytes: expectedSize } : {}), sha256: expectedHash }, after: actual }
    nativeChanges.push(change)
    pin.sha256 = actual.sha256
    if (expectedSize !== undefined) pin[sizeKey] = actual.bytes
    return change
  }
  const hashText = (value: string) => createHash('sha256').update(value).digest('hex')
  const renderMetadata = new Map<string, string>()
  for (const [manifestPath, schema, basename, consumer] of [
    [EDITOR_MANIFEST, 'huizuo-auto-editor-runtime-candidate.v1', 'auto-editor', PLANNER],
    [MAGICK_MANIFEST, 'huizuo-imagemagick-runtime.v1', 'magick', EDITED_COVER],
  ] as const) {
    const manifest = object(JSON.parse(originals.get(manifestPath)!), 'render runtime manifest')
    const pin = object(manifest.binary, 'render binary pin')
    if (manifest.schema !== schema || manifest.architecture !== 'arm64' || pin.path !== 'bin/' + basename || typeof pin.bytes !== 'number') {
      throw new Error('signed resources: unexpected render runtime: ' + basename)
    }
    const change = updatePin(pin, (consumer === PLANNER ? EDITOR : MAGICK) + pin.path)
    const source = originals.get(consumer)!
    let next = source
    if (change) {
      const literal = (value: { sha256: string; bytes?: number }) => consumer === PLANNER
        ? `_AUTO_EDITOR_RUNTIME = {"sha256": "${value.sha256}", "bytes": ${value.bytes}}`
        : `runtime={"path":str(executable),"bytes":${value.bytes},"sha256":"${value.sha256}"}`
      const was = literal(change.before)
      if (source.split(was).length !== 2) throw new Error('signed resources: render runtime binding changed: ' + consumer)
      next = source.replace(was, () => literal(change.after))
    }
    renderMetadata.set(consumer, next)
    renderMetadata.set(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  }
  for (const [modulePath, binaryPaths] of NATIVE_TEXT_MODULES) {
    let contents = originals.get(modulePath)!
    for (const binaryPath of binaryPaths) {
      const role = native.get(binaryPath)
      if (!role) throw new Error(`signed resources: missing native role: ${binaryPath}`)
      const expectedHash = text(role.unsignedSha256, `unsigned native SHA-256 ${binaryPath}`)
      const expectedSize = role.unsignedBytes
      if (!Number.isSafeInteger(expectedSize) || Number(expectedSize) < 0) throw new Error(`signed resources: invalid unsigned native size: ${binaryPath}`)
      if (contents.split(expectedHash).length !== 2) throw new Error(`signed resources: native reference is missing or ambiguous: ${modulePath}`)
      const change = updatePin({ sha256: expectedHash, bytes: expectedSize }, binaryPath)
      if (!change) continue
      if (modulePath !== WRITER_CONTROL) {
        contents = updateAudioReceiptCondition(contents, binaryPath, { bytes: Number(expectedSize), sha256: expectedHash }, change.after)
        continue
      }
      if (change.before.bytes !== change.after.bytes) {
        const size = String(change.before.bytes)
        if (contents.split(size).length !== 2) throw new Error(`signed resources: native byte count is missing or ambiguous: ${modulePath}`)
        contents = contents.replace(size, String(change.after.bytes))
      }
      contents = contents.replace(expectedHash, change.after.sha256)
    }
    renderMetadata.set(modulePath, contents)
  }
  const portableText = originals.get(PORTABLE_PATHS[0]!)!
  if (originals.get(PORTABLE_PATHS[1]!) !== portableText) throw new Error('signed resources: cover manifest copies differ')
  const portable = object(JSON.parse(portableText), 'cover dependencies')
  if (!Array.isArray(portable.dependencies)) throw new Error('signed resources: invalid cover dependencies')
  const interpreters = portable.dependencies.map((value: unknown) => object(value, 'cover dependency'))
    .filter(item => item.id === 'bundled_python' || item.id === 'existing_python')
  const interpreter = interpreters[0]
  if (interpreters.length !== 1 || !interpreter || interpreter.id !== 'bundled_python' || interpreter.included !== true
    || interpreter.path_base !== 'packages_root' || interpreter.path !== 'dsh-asr-runtime-darwin-arm64/python/bin/python3.9'
    || typeof interpreter.size !== 'number') throw new Error('signed resources: invalid bundled cover interpreter')
  updatePin(interpreter, PACKAGES + interpreter.path, 'size')
  const signedPortable = JSON.stringify(portable, null, 2) + '\n'
  const updateResourcePin = (pin: Record<string, unknown>, path: string) => {
    const contents = PORTABLE_PATHS.includes(path) ? signedPortable : renderMetadata.get(path)
    if (contents === undefined) return updatePin(pin, path)
    const original = originals.get(path)!
    const before = { bytes: Buffer.byteLength(original), sha256: hashText(original) }
    if (pin.sha256 !== before.sha256 || pin.bytes !== undefined && pin.bytes !== before.bytes) throw new Error('signed resources: derived resource source pin mismatch')
    const after = { bytes: Buffer.byteLength(contents), sha256: hashText(contents) }
    if (before.sha256 === after.sha256) return null
    pin.sha256 = after.sha256
    if (pin.bytes !== undefined) pin.bytes = after.bytes
    return { before, after }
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
    updateResourcePin(pin, RESOURCES + 'baishang-entry/' + text(pin.runtimeRelativePath, 'ingest role path'))
  }
  const closureText = closure.replace(roleTable[0], () => 'const ROLES = ' + JSON.stringify(roles) + ';')
  const oldMediaHash = hashText(originals.get(MEDIA + 'runtime-manifest.json')!)
  const imageSource = originals.get(IMAGE_BINDING)!
  const imageHeader = '// Generated by tools/build-image-decoder.mjs.\nexport const imageDecoderBinding = Object.freeze('
  if (!imageSource.startsWith(imageHeader) || !imageSource.endsWith(');\n')) throw new Error('signed resources: image decoder binding format changed')
  const image = object(JSON.parse(imageSource.slice(imageHeader.length, -3)), 'image decoder binding')
  if (image.schemaVersion !== 1 || image.path !== 'bin/huizuo-image-decode' || typeof image.bytes !== 'number') throw new Error('signed resources: unexpected image decoder')
  updatePin(image, MEDIA + image.path)
  const signedImage = imageHeader + JSON.stringify(image, null, 2) + ');\n'

  // The publishing adapter carries its own verified media declaration in addition to the resolver's manifest.
  const originalMedia = object(JSON.parse(originals.get(MEDIA + 'runtime-manifest.json')!), 'original media manifest')
  const oldBinaries = object(originalMedia.binaries, 'original media binaries')
  let signedPublish = originals.get(PUBLISH_BINDING)!
  const replaceDeclaration = (before: string, after: string) => {
    if (signedPublish.split(before).length !== 2) throw new Error('signed resources: ambiguous publishing media declaration')
    signedPublish = signedPublish.replace(before, after)
  }
  replaceDeclaration(`const proofManifestSha256 = '${oldMediaHash}';`, `const proofManifestSha256 = '${hashText(mediaText)}';`)
  for (const key of ['ffprobe', 'ffmpeg']) {
    const old = text(object(oldBinaries[key], key).sha256, 'original media SHA-256')
    const verified = text(object(binaries[key], key).sha256, 'signed media SHA-256')
    replaceDeclaration(`${key}: Object.freeze({ sha256: '${old}', version:`, `${key}: Object.freeze({ sha256: '${verified}', version:`)
  }
  const binding = originals.get(MEDIA + 'binding.mjs')!
  if (binding !== `export const manifestSha256 = '${oldMediaHash}';\n`) throw new Error('signed resources: media binding is not bound to the sealed manifest')
  let templateText = originals.get(TEMPLATE)!
  const template: unknown = load(templateText)
  const replacements = new Map<string, {
    next: string
    count: number
    sizedCount: number
    sizeChange?: { before: number; after: number }
  }>()
  const replaceHash = (before: string, after: string, sizeChange?: { before: number; after: number }) => {
    const old = replacements.get(before)
    if (old && (old.next !== after || old.sizeChange && sizeChange && JSON.stringify(old.sizeChange) !== JSON.stringify(sizeChange))) throw new Error('signed resources: conflicting template pin changes')
    const retainedSize = sizeChange ?? old?.sizeChange
    replacements.set(before, {
      next: after,
      count: (old?.count ?? 0) + 1,
      sizedCount: (old?.sizedCount ?? 0) + (sizeChange ? 1 : 0),
      ...(retainedSize && { sizeChange: retainedSize }),
    })
  }
  const packagedPath = (path: string) => path.replace('{{appResources}}/', RESOURCES).replace('{{skillsRoot}}/', RESOURCES + 'baishang-entry/app/input/preset/skills/')
  let videoConfig: Record<string, unknown> | undefined
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (typeof value !== 'object' || value === null) return
    const row = object(value, 'template object')
    if (row.id === 'baishang-ark-generation') {
      const ark = object(row.config, 'Ark generation configuration')
      for (const name of ['ffmpeg', 'ffprobe']) {
        const path = packagedPath(text(ark[name + 'Path'], 'Ark media path'))
        if (path !== MEDIA + 'bin/' + name) throw new Error('signed resources: Ark media path mismatch')
        const pin = { sha256: text(ark[name + 'Sha256'], 'Ark media pin') }
        const change = updatePin(pin, path)
        if (change) replaceHash(change.before.sha256, change.after.sha256)
        ark[name + 'Sha256'] = pin.sha256
      }
    }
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
        const change = updateResourcePin(row, path)
        if (change) replaceHash(change.before.sha256, change.after.sha256,
          change.before.bytes !== undefined && change.before.bytes !== change.after.bytes ? {
            before: change.before.bytes,
            after: change.after.bytes,
          } : undefined)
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
  const identity = implementationIdentity(implementation.files.map((value) => {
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
      if (matches.length !== change.sizedCount) throw new Error('signed resources: template byte-count position changed')
      templateText = templateText.replace(pattern, `$1${change.sizeChange.after}$2${before}`)
    }
    templateText = templateText.replaceAll(before, change.next)
  }
  if (JSON.stringify(load(templateText)) !== JSON.stringify(template)) throw new Error('signed resources: template edit changed unrelated values')
  const planned = new Map([[ASR + 'manifest.json', asrText], [MEDIA + 'runtime-manifest.json', mediaText],
    [MEDIA + 'binding.mjs', `export const manifestSha256 = '${hashText(mediaText)}';\n`], [INGEST_CLOSURE, closureText], [TEMPLATE, templateText]])
  for (const path of PORTABLE_PATHS) planned.set(path, signedPortable)
  planned.set(IMAGE_BINDING, signedImage)
  planned.set(PUBLISH_BINDING, signedPublish)
  for (const [path, contents] of renderMetadata) planned.set(path, contents)
  const metadata = [...planned].map(([path, contents]) => {
    filePin(runtimePath(appPath, path))
    const current = readFileSync(runtimePath(appPath, path), 'utf8')
    if (current !== originals.get(path) && current !== contents) throw new Error(`signed resources: staging metadata changed outside this repair: ${path}`)
    return {
      path,
      before: { bytes: Buffer.byteLength(originals.get(path)!), sha256: hashText(originals.get(path)!) },
      after: { bytes: Buffer.byteLength(contents), sha256: hashText(contents) },
      needsWrite: current !== contents,
    }
  })
  if (options.apply) {
    if (!options.auditPath) throw new Error('signed resources: applying requires a new external audit path')
    const auditPath = resolve(options.auditPath)
    if (auditPath === appPath || auditPath.startsWith(appPath + '/')) throw new Error('signed resources: audit must be outside the staged app')
    // Reserve the receipt before mutation; a failed apply remains visibly incomplete.
    writeFileSync(auditPath, JSON.stringify({ status: 'APPLYING', metadata }, null, 2) + '\n', { flag: 'wx' })
    for (const [path, contents] of planned) if (metadata.find(item => item.path === path)!.needsWrite) writeFileSync(
      runtimePath(appPath, path),
      contents,
    )
  }
  const result = { schema: 'huizuo.signed-resource-refresh.v1', recordedAt: new Date().toISOString(), status: options.apply ? 'APPLIED_AWAITING_CONSUMER_CHECKS_AND_OUTER_SEAL' : 'DRY_RUN', appPath,
    nativeReceipt: { path: resolve(options.nativeReceiptPath), sha256: options.nativeReceiptSha256 }, signedBaselineApp: baseline,
    ...(options.packageReceipt && { unsignedPackageApp: metadataRoot, packageReceipt: options.packageReceipt }),
    nativeChanges, unchangedPins, metadata, profileTemplates: options.apply ? sealProfileTemplates(join(appPath, RESOURCES, 'profile-templates')) : undefined,
    descriptorRegenerated: false, outerSigned: false, installed: false }
  if (options.apply) writeFileSync(options.auditPath!, JSON.stringify(result, null, 2) + '\n')
  return result
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { app: { type: 'string' }, receipt: { type: 'string' }, 'receipt-sha256': { type: 'string' }, 'package-receipt': { type: 'string' }, 'package-receipt-sha256': { type: 'string' }, apply: { type: 'boolean', default: false }, audit: { type: 'string' } } })
  if (!values.app || !values.receipt || !values['receipt-sha256']) throw new Error('usage: --app <staged.app> --receipt <verified-native-receipt.json> --receipt-sha256 <sha256> [--apply --audit <new-receipt.json>]')
  const packagePath = values['package-receipt'], packageSha = values['package-receipt-sha256']
  if ((packagePath === undefined) !== (packageSha === undefined)) throw new Error('signed resources: both unsigned package receipt and SHA-256 are required')
  const result = await refreshHuizuoSignedResources({ ...(packagePath && packageSha ? { packageReceipt: { path: packagePath, sha256: packageSha } } : {}), appPath: values.app, nativeReceiptPath: values.receipt, nativeReceiptSha256: values['receipt-sha256'], apply: values.apply, ...(values.audit ? { auditPath: values.audit } : {}) })
  process.stdout.write(JSON.stringify({ status: result.status, nativeChanges: result.nativeChanges.length, unchangedPins: result.unchangedPins, metadata: result.metadata, audit: values.audit }, null, 2) + '\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: Error) => { process.stderr.write(JSON.stringify({ status: 'FAIL', message: error.message }) + '\n'); process.exitCode = 1 })
}
