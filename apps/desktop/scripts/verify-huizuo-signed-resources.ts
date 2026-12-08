/** Read-only checks through the packaged ASR/media consumers and profile resource pins. */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { load } from 'js-yaml'
import { sealProfileTemplates } from '../src/huizuo-product-adapter.ts'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const APP_ROOT = resolve(import.meta.dirname, '..')

/** One accepted native signing role: the packaged file and the entitlements it must carry. */
interface NativeSigningRole {
  readonly path: string
  readonly entitlementsFile: string
}

/** Read the accepted native signing roles from the product packaging configuration. */
function nativeSigningRoles(): NativeSigningRole[] {
  const raw: unknown = JSON.parse(readFileSync(new URL('../config/huizuo-product.json', import.meta.url), 'utf8'))
  if (!record(raw) || !Array.isArray(raw.nativeSigningRoles) || raw.nativeSigningRoles.length === 0) {
    throw new Error('signed resources: product configuration has no native signing roles')
  }
  return raw.nativeSigningRoles.map((value: unknown) => {
    if (!record(value) || typeof value.path !== 'string' || value.path === ''
      || typeof value.entitlementsFile !== 'string' || value.entitlementsFile === '') {
      throw new Error('signed resources: invalid native signing role')
    }
    return { path: value.path, entitlementsFile: value.entitlementsFile }
  })
}

/** Read the entitlements one signed executable carries; a signed file without them carries none. */
function signedEntitlements(path: string): unknown {
  const signed = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', '--entitlements', '-', '--xml', path], { encoding: 'utf8' })
  if (signed.error !== undefined || signed.status !== 0) throw new Error(`signed resources: cannot read the signature of ${path}`)
  if (signed.stdout.trim() === '') return {}
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], { input: signed.stdout, encoding: 'utf8' }))
}

/** Reject a packaged native file whose signing role differs from the accepted one. */
function verifyNativeSigningRoles(entryRoot: string): number {
  const roles = nativeSigningRoles()
  for (const role of roles) {
    const approved = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(APP_ROOT, role.entitlementsFile)], { encoding: 'utf8' }))
    if (!isDeepStrictEqual(signedEntitlements(join(entryRoot, role.path)), approved)) {
      throw new Error(`signed resources: native signing role mismatch: ${role.path}`)
    }
  }
  return roles.length
}

/**
 * Resolve only the packaged video bindings, without writing or opening a profile.
 * @param appPath Staged application bundle.
 * @param profilePaths Existing normal product data and managed workspace paths; neither is written.
 * @returns Resources root, entry root and the actual template's video configuration.
 */
export async function readPackagedVideoBindings(appPath: string, profilePaths: { dataRoot: string; workspaceRoot: string }) {
  const resourcesRoot = join(resolve(appPath), 'Contents', 'Resources')
  const entryRoot = join(resourcesRoot, 'baishang-entry')
  const document: unknown = load(readFileSync(join(resourcesRoot, 'profile-templates', 'profile-cordis.patch.yml'), 'utf8'))
  const matches: Record<string, unknown>[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (!record(value)) return
    if (value.id === 'baishang-video-settings-bindings' && record(value.config)) matches.push(value.config)
    for (const item of Object.values(value)) visit(item)
  }
  visit(document)
  if (matches.length !== 1) throw new Error('signed resources: expected one video binding')
  const { fillProfilePlaceholders, rootsFromHostPaths } = await import(pathToFileURL(join(entryRoot, 'app/agent-host/lib/profile-paths.mjs')).href)
  const config = matches[0]!
  const resources: unknown = fillProfilePlaceholders({ asr: config.asr, runtime: config.runtime, ingest: config.ingest },
    rootsFromHostPaths({ resourcesRoot, ...profilePaths }), { homeDir: homedir() })
  if (!record(resources) || !record(resources.asr) || !record(resources.runtime)) throw new Error('signed resources: invalid video bindings')
  return { resourcesRoot, entryRoot, asr: resources.asr, runtime: resources.runtime, ingest: resources.ingest }
}

/**
 * Verify one real packaged resource consumer; this never starts a Host or media job.
 * @param appPath Staged application bundle.
 * @param kind ASR full verification, media resolver, or all template resource pins.
 * @param auditPath Optional signed-resource receipt whose template seals must match.
 * @param profilePaths Existing normal product paths for the shipped placeholder resolver.
 * @returns The observed verification result; ASR completion alone is never a pass.
 */
export async function verifyHuizuoSignedResources(appPath: string, kind: 'asr' | 'media' | 'template', auditPath: string | undefined,
  profilePaths: { dataRoot: string; workspaceRoot: string }) {
  const bindings = await readPackagedVideoBindings(appPath, profilePaths)
  const packageRoot = join(bindings.entryRoot, 'app/input/packages')
  if (kind === 'asr') {
    const signingRoles = verifyNativeSigningRoles(bindings.entryRoot)
    const consumer = await import(pathToFileURL(join(packageRoot, 'dsh-local-media-drawing/video-settings.mjs')).href)
    const work = consumer.prewarmMediaReadiness({ asrRuntime: bindings.asr, runtime: bindings.runtime })
    if (!work) throw new Error('signed resources: ASR verification did not start on this platform')
    await work
    const verification = consumer.asrRuntimeVerification(bindings.asr)
    return { status: verification?.state === 'VERIFIED' ? 'PASS' : 'FAIL', kind, state: verification?.state, code: verification?.code, signingRoles }
  }
  if (kind === 'media') {
    const { resolveMediaRuntime } = await import(pathToFileURL(join(packageRoot, 'dsh-media-runtime-darwin-arm64/index.mjs')).href)
    const runtime = resolveMediaRuntime()
    const { resolveImageDecoder } = await import(pathToFileURL(join(packageRoot, 'dsh-media-runtime-darwin-arm64/image-decoder.mjs')).href)
    const { resolveBundledMediaRuntime } = await import(pathToFileURL(join(packageRoot, 'dsh-platform-publish/lib/media-runtime.js')).href)
    const decoder = resolveImageDecoder()
    const published = await resolveBundledMediaRuntime()
    if (published.manifestSha256 !== runtime.manifestSha256
      || published.ffmpeg.path !== runtime.ffmpeg.path || published.ffprobe.path !== runtime.ffprobe.path) {
      throw new Error('signed resources: publishing adapter resolved a different packaged runtime')
    }
    const { getVideoSettingsFontCatalog, runVideoSettingsProcess } = await import(pathToFileURL(join(packageRoot, 'dsh-local-media-drawing/video-settings.mjs')).href)
    const { mediaResource } = await import(pathToFileURL(join(packageRoot, 'dsh-local-media-drawing/media-resources.mjs')).href)
    const manifest = JSON.parse(readFileSync(mediaResource('references/portable-dependencies.json'), 'utf8'))
    const fonts = manifest.dependencies.filter((item: { id: string }) => ['title_font', 'subtitle_font', 'video_subtitle_font'].includes(item.id))
    const paths = fonts.map((item: { installed_path: string }) => mediaResource(item.installed_path))
    const catalog = await getVideoSettingsFontCatalog({ fontPaths: paths })
    if (new Set(paths).size !== 3 || catalog.fonts.length < 3 || catalog.fonts.some((font: { reason?: string }) => font.reason)) {
      throw new Error('signed resources: packaged renderer font catalog is incomplete')
    }
    const interpreter = manifest.dependencies.find((item: { id: string }) => item.id === 'bundled_python')
    if (!interpreter) throw new Error('signed resources: bundled interpreter is missing')
    const modulePath = JSON.stringify(join(packageRoot, 'dsh-local-media-drawing'))
    const vendorPath = JSON.stringify(join(packageRoot, 'dsh-local-media-drawing/vendor'))
    const autoEditor = await runVideoSettingsProcess(join(packageRoot, interpreter.path), ['-I', '-B', '-c',
      `import json,sys;sys.path.insert(0,${vendorPath});sys.path.insert(0,${modulePath});from auto_editor_planner import resolve_auto_editor;print(json.dumps(resolve_auto_editor()))`])
    if (autoEditor.error || autoEditor.exitCode !== 0) throw new Error(`signed resources: auto-editor runtime resolution failed: ${autoEditor.error || autoEditor.stderr.trim().split('\n').at(-1) || 'unknown error'}`)
    const autoEditorPin = JSON.parse(autoEditor.stdout)
    if (typeof autoEditorPin.path !== 'string' || !/^[a-f0-9]{64}$/u.test(autoEditorPin.sha256)) throw new Error('signed resources: invalid auto-editor binding')
    return { status: 'PASS', kind, state: 'RESOLVED', keys: Object.keys(runtime), renderedFontCount: catalog.fonts.length,
      imageDecoderSha256: decoder.sha256, publishManifestSha256: published.manifestSha256, autoEditor: true }
  }
  let checkedPins = 0
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    if (!record(value)) return
    if (typeof value.path === 'string' && typeof value.sha256 === 'string') {
      const path = value.path
      const info = lstatSync(path)
      if (!path.startsWith(bindings.resourcesRoot + sep) || realpathSync(path) !== path || !info.isFile() || info.isSymbolicLink()) {
        throw new Error(`signed resources: template pin is not a packaged regular file: ${path}`)
      }
      if (value.bytes !== undefined && (typeof value.bytes !== 'number' || info.size !== value.bytes)
        || createHash('sha256').update(readFileSync(path)).digest('hex') !== value.sha256) {
        throw new Error(`signed resources: template pin mismatch: ${path}`)
      }
      checkedPins += 1
    }
    for (const item of Object.values(value)) visit(item)
  }
  visit({ asr: bindings.asr, runtime: bindings.runtime, ingest: bindings.ingest })
  if (!record(bindings.ingest) || !record(bindings.ingest.implementation) || !Array.isArray(bindings.ingest.implementation.files)) {
    throw new Error('signed resources: invalid ingest implementation')
  }
  const { verifyHuizuoIngestClosure } = await import(new URL('./verify-huizuo-ingest.mjs', import.meta.url).href)
  const ingestClosure = await verifyHuizuoIngestClosure(bindings.entryRoot,
    join(bindings.resourcesRoot, 'profile-templates', 'profile-cordis.patch.yml'))
  const templates = sealProfileTemplates(join(bindings.resourcesRoot, 'profile-templates'))
  if (auditPath !== undefined) {
    const audit: unknown = JSON.parse(readFileSync(auditPath, 'utf8'))
    if (!record(audit) || JSON.stringify(audit.profileTemplates) !== JSON.stringify(templates)) throw new Error('signed resources: template seal mismatch')
  }
  return { status: 'PASS', kind, state: 'PINNED', checkedPins, ingestClosure, profileTemplates: templates }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { app: { type: 'string' }, kind: { type: 'string' }, audit: { type: 'string' }, output: { type: 'string' }, 'user-data': { type: 'string' }, workspace: { type: 'string' } } })
  if (!values.app || !values['user-data'] || !values.workspace || !['asr', 'media', 'template'].includes(values.kind ?? '')) throw new Error('usage: --app <staged.app> --kind asr|media|template --user-data <existing-data-root> --workspace <existing-managed-workspace> [--audit <receipt.json>] [--output <result.json>]')
  const kind = values.kind
  if (kind !== 'asr' && kind !== 'media' && kind !== 'template') throw new Error('signed resources: invalid verification kind')
  const result = { recordedAt: new Date().toISOString(), appPath: resolve(values.app), ...await verifyHuizuoSignedResources(
    values.app, kind, values.audit,
    { dataRoot: resolve(values['user-data']), workspaceRoot: resolve(values.workspace) }) }
  const text = JSON.stringify(result, null, 2) + '\n'
  if (values.output) writeFileSync(values.output, text, { flag: 'wx' })
  process.stdout.write(text)
  if (result.status !== 'PASS') process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: Error & { code?: string }) => {
    process.stderr.write(JSON.stringify({ status: 'FAIL', code: error.code, message: error.message }) + '\n')
    process.exitCode = 1
  })
}
