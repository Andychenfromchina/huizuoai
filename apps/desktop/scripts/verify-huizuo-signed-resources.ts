/** Read-only checks through the packaged ASR/media consumers and profile resource pins. */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { load } from 'js-yaml'
import { sealProfileTemplates } from '../src/huizuo-product-adapter.ts'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Resolve only the packaged video bindings, without writing or opening a profile.
 * @param appPath Staged application bundle.
 * @param profilePaths Existing normal product data and managed workspace paths; neither is written.
 * @returns Resources root, entry root and the actual template's video configuration.
 */
export async function readPackagedVideoBindings(appPath: string, profilePaths: { dataRoot: string, workspaceRoot: string }) {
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
  profilePaths: { dataRoot: string, workspaceRoot: string }) {
  const bindings = await readPackagedVideoBindings(appPath, profilePaths)
  const packageRoot = join(bindings.entryRoot, 'app/input/packages')
  if (kind === 'asr') {
    const consumer = await import(pathToFileURL(join(packageRoot, 'dsh-local-media-drawing/video-settings.mjs')).href)
    const work = consumer.prewarmMediaReadiness({ asrRuntime: bindings.asr, runtime: bindings.runtime })
    if (!work) throw new Error('signed resources: ASR verification did not start on this platform')
    await work
    const verification = consumer.asrRuntimeVerification(bindings.asr)
    return { status: verification?.state === 'VERIFIED' ? 'PASS' : 'FAIL', kind, state: verification?.state, code: verification?.code }
  }
  if (kind === 'media') {
    const { resolveMediaRuntime } = await import(pathToFileURL(join(packageRoot, 'dsh-media-runtime-darwin-arm64/index.mjs')).href)
    const runtime = resolveMediaRuntime()
    return { status: 'PASS', kind, state: 'RESOLVED', keys: Object.keys(runtime) }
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
  const result = { recordedAt: new Date().toISOString(), appPath: resolve(values.app), ...await verifyHuizuoSignedResources(values.app, kind, values.audit,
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
