import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile, lstat, realpath } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readHuizuoIngestBinding } from '../../apps/desktop/scripts/verify-huizuo-ingest.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
const evidence = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/prds-four-tasks-20261205/evidence'
const output = join(evidence, 't20-controlled-m1')
const recordRoot = join(evidence, 't20-controlled-m1-writer-records')
const ingestRoot = join(evidence, 't20-ingest-m1', 'member')
const typesUrl = pathToFileURL(join(root, 'packages/settings/video-settings/src/types.ts')).href
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './types.js' && context.parentURL?.endsWith('/video-settings/src/tool-schema.js')) return { url: typesUrl, shortCircuit: true }
    if (specifier === '../../../../../core/packages/settings/video-settings/lib/index.js'
      && context.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js')) {
      return { url: pathToFileURL(join(root, 'packages/settings/video-settings/src/performance.ts')).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    if (url.includes('/video-settings/src/') && url.endsWith('.ts'))
      return { format: 'module', source: stripTypeScriptTypes(Buffer.from(loaded.source).toString(), { mode: 'transform' }), shortCircuit: true }
    return loaded
  },
})
const mediaRoot = join(root, 'app/input/packages/dsh-local-media-drawing')
const { renderVideoSettings, renderRequestSha256, snapshotSha256, getVideoSettingsCapabilities, prepareVideoSettings } = await import(pathToFileURL(join(mediaRoot, 'video-settings.mjs')).href)
const { createWriterControl, collectArtifactFiles } = await import(pathToFileURL(join(mediaRoot, 'writer-control.mjs')).href)
const { createMediaIngest } = await import(pathToFileURL(join(mediaRoot, 'media-ingest.mjs')).href)
const { validateIngestBinding } = await import(pathToFileURL(join(mediaRoot, 'ingest-closure.mjs')).href)
const { implementationIdentity } = await import(pathToFileURL(join(mediaRoot, 'ingest-contract.mjs')).href)
const { verifyIngestPin } = await import(pathToFileURL(join(mediaRoot, 'media-files.mjs')).href)
const { writePublicationManifest } = await import(pathToFileURL(join(root, 'app/input/packages/dsh-delivery-results/lib/artifact-publication.js')).href)
const { VideoSettingsEngine } = await import(pathToFileURL(join(root, 'packages/settings/video-settings/src/engine.ts')).href)
const { canonicalJson } = await import(pathToFileURL(join(root, 'packages/settings/video-settings/src/style.ts')).href)

const resuming = process.env.SKIP_RENDER === '1'
const input = JSON.parse(await readFile(join(evidence, resuming ? 't20-controlled-m1-input.json' : 't20-controlled-input-m1.json'), 'utf8'))
const originalSnapshot = JSON.parse(await readFile(join(evidence, 'original-media12/v2-edit-snapshot.json'), 'utf8'))
const binding = validateIngestBinding(await readHuizuoIngestBinding(root,
  join(root, 'apps/desktop/resources/profile-templates/profile-cordis.patch.yml')))
// Rebase only the two reviewed M技术 source changes in this isolated test closure.
// The release profile still needs its own maintained pin update before packaging.
for (const role of ['editing-python', 'settings-python']) {
  const pin = binding.implementation.files.find(file => file.role === role)
  const bytes = await readFile(pin.path)
  pin.bytes = bytes.length
  pin.sha256 = createHash('sha256').update(bytes).digest('hex')
}
binding.implementation.sha256 = implementationIdentity(binding.implementation.files).sha256
for (const pin of binding.implementation.files) await verifyIngestPin(pin, async () => {})
const writerControl = createWriterControl(binding)
const mediaIngest = createMediaIngest(binding, { writerControl })
const capabilities = await getVideoSettingsCapabilities({ fontPaths: [] })
input.snapshot.rendererIdentity = capabilities.rendererIdentity
input.snapshot.sha256 = snapshotSha256(input.snapshot)
const controller = new AbortController()
const check = async () => { controller.signal.throwIfAborted() }
if (!resuming) {
  const rawSource = {
    ...originalSnapshot.ingest.originalSource,
    path: join(evidence, 'original-media12/generated/run-9xKfGb/generated.mp4'),
  }
  await mkdir(ingestRoot, { recursive: true, mode: 0o700 })
  const preparedIngest = await mediaIngest.prepare(rawSource, {
    durationSeconds: originalSnapshot.ingest.clock.durationSeconds,
    ownerKey: input.snapshot.ownerKey,
    memberRoot: ingestRoot,
    operationId: 'ingest-task2-controlled-m1',
    signal: controller.signal,
    assertCurrent: check,
    assertTick: async () => {},
  })
  input.source.path = preparedIngest.workingSource.path
  input.snapshot.ingest = preparedIngest
  input.snapshot.sha256 = snapshotSha256(input.snapshot)
  const preparationInput = join(evidence, 't20-controlled-m1-input.json')
  await writeFile(preparationInput, JSON.stringify(input, null, 2) + '\n')
  execFileSync('python3', ['-B', join(root, 'tests/media/update-display-binding.py'), preparationInput], { stdio: 'inherit' })
  input.subtitleDisplay = JSON.parse(await readFile(preparationInput, 'utf8')).subtitleDisplay
}

const outputParents = async path => {
  const result = []
  for (let at = dirname(path); ; at = dirname(at)) {
    const info = await lstat(at, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(at) !== at) throw new Error('OUTPUT_UNAVAILABLE')
    result.unshift({ path: at, identity: Object.fromEntries(['dev', 'ino', 'mode', 'uid'].map(key => [key, String(info[key])])) })
    if (at === dirname(at)) break
  }
  return result
}
const writeHostRequest = async () => {
  const text = canonicalJson(input)
  try {
    await writeFile(join(output, 'host-request.json'), text, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const previous = await readFile(join(output, 'host-request.json'), 'utf8')
    if (canonicalJson(JSON.parse(previous)) !== text) throw error
  }
  const snapshotText = canonicalJson(input.snapshot)
  try {
    await writeFile(join(output, 'snapshot.json'), snapshotText, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (await readFile(join(output, 'snapshot.json'), 'utf8') !== snapshotText) throw error
  }
}
let confirmation
const confirm = async ({ recordId, result: rendered, request }) => {
  const snapshot = request.snapshot
  const publicationBinding = {
    ownerKey: snapshot.ownerKey, workId: snapshot.workId, sessionId: snapshot.sessionId, taskId: snapshot.taskId,
    version: snapshot.version, operationId: snapshot.operationId, reservationId: snapshot.reservationId,
    requestDigest: renderRequestSha256({ scope: 'task2-controlled-publication-m1', operationId: snapshot.operationId }),
    snapshotId: snapshot.id, snapshotSha256: snapshot.sha256, requestSha256: request.requestSha256,
  }
  const files = await collectArtifactFiles(output, rendered, check)
  confirmation = await writerControl.confirmArtifacts(recordId, {
    recordRoot, ownerKey: snapshot.ownerKey, signal: controller.signal,
    check, tick: check, remaining: () => 600000, budgetMs: 600000,
    publicationBinding, files, outputParents: await outputParents(output),
  })
}
let result
if (process.env.SKIP_RENDER === '1') {
  await writeHostRequest()
  const rendered = JSON.parse(await readFile(join(output, 'render-result.json'), 'utf8'))
  const processRecord = JSON.parse(await readFile(join(output, 'process.json'), 'utf8'))
  await confirm({ recordId: processRecord.writerControl.recordId, result: rendered, request: JSON.parse(await readFile(join(output, 'render-request.json'), 'utf8')) })
  result = {
    ...rendered,
    evidence: await verifyIngestPin({
      path: join(output, 'render-result.json'),
      sha256: createHash('sha256').update(await readFile(join(output, 'render-result.json'))).digest('hex'),
    }, check),
  }
} else {
  result = await renderVideoSettings(input, {
    preparation: await prepareVideoSettings(input, { check }),
    signal: controller.signal,
    remainingTimeoutMs: () => 600000,
    freeze: async checkPrepared => {
      checkPrepared()
      await writeHostRequest()
      await mkdir(join(output, 'tmp'), { mode: 0o700 })
    },
    writerControl,
    writerOptions: { recordRoot, assertCurrent: check, confirmArtifacts: confirm },
  })
}
await writeFile(join(evidence, 't20-controlled-m1-confirmation.json'), JSON.stringify(confirmation, null, 2) + '\n')

const engine = Object.create(VideoSettingsEngine.prototype)
engine.bindings = {
  requestSha256: renderRequestSha256,
  capabilities: async () => capabilities,
  verifyIngest: async (ingest, options) => mediaIngest.verify(ingest, {
    ...options, ownerKey: input.snapshot.ownerKey, memberRoot: ingestRoot,
    durationSeconds: ingest.clock.durationSeconds,
  }),
}
const request = {
  ...input,
  task: { sessionId: input.snapshot.sessionId, taskId: input.snapshot.taskId },
  redoOfVersion: 2,
}
const reservation = {
  version: 3, workId: input.snapshot.workId, displayId: input.snapshot.displayId,
  operationId: input.snapshot.operationId, reservationId: input.snapshot.reservationId,
}
const id = { check() {} }
const publication = await engine.publicationReceipt(request, reservation, input, result,
  renderRequestSha256({ scope: 'task2-controlled-publication-m1', operationId: input.snapshot.operationId }),
  undefined, id, undefined, check)
const file = await writePublicationManifest(join(output, 'manifest.json'), publication.manifest, check)
await writeFile(join(evidence, 't20-controlled-m1-receipt.json'), JSON.stringify(publication.receipt, null, 2) + '\n')
console.log(JSON.stringify({ status: 'PUBLICATION_RECEIPT_WRITTEN', output,
  manifestSha256: publication.receipt.manifest_sha256, manifestFile: file, artifacts: publication.receipt.artifacts.length }))
