// Real writer-control checks in a Node test process; the external media process is never started.
import { registerHooks } from 'node:module'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readHuizuoIngestBinding } from '../../scripts/verify-huizuo-ingest.mjs'
const repository = resolve(import.meta.dirname, '../../../..')
const mediaRoot = join(repository, 'app/input/packages/dsh-local-media-drawing')
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '../../../../../core/packages/settings/video-settings/lib/index.js'
    && context.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js')) {
    return { url: pathToFileURL(join(repository, 'packages/settings/video-settings/src/performance.ts')).href, shortCircuit: true }
  }
  return next(specifier, context)
} })
const { validateIngestBinding } = await import(pathToFileURL(join(mediaRoot, 'ingest-closure.mjs')).href)
const { createWriterControl } = await import(pathToFileURL(join(mediaRoot, 'writer-control.mjs')).href)
const binding = validateIngestBinding(await readHuizuoIngestBinding(repository,
  join(repository, 'apps/desktop/resources/profile-templates/profile-cordis.patch.yml')))
const root = mkdtempSync(join(repository, '.preview-closure-test-')); chmodSync(root, 0o700)
let calls = 0
try {
  mkdirSync(join(root, 'tmp'), { mode: 0o700 })
  const bytes = process.env.HUIZUO_PREVIEW_REGRESSION_REQUEST
    ? readFileSync(process.env.HUIZUO_PREVIEW_REGRESSION_REQUEST)
    : Buffer.from(JSON.stringify({ schemaVersion: 1, mode: 'preview', targets: [{ kind: 'cover', orientation: 'vertical', platform: 'douyin' }] }))
  const requestPath = join(root, 'render-request.json'); writeFileSync(requestPath, bytes, { mode: 0o600 })
  const requestSha256 = createHash('sha256').update(bytes).digest('hex')
  const stopped = new Error('external media process boundary; no process started')
  const controller = createWriterControl(binding, { runProcess: async () => { calls++; throw stopped } })
  try {
    await controller.launch({ runRoot: root, kind: 'settings', request: { path: requestPath, bytes: bytes.length, sha256: requestSha256 },
      workerExecution: { budgetMs: 600000, remainingTimeoutMs: 599811 }, ownerKey: 'preview-closure-regression', operationId: 'cover',
      recordRoot: join(root, 'records'), check: async () => {}, remaining: () => 599811,
    })
    throw new Error('writer unexpectedly returned')
  } catch (error) { if (error !== stopped) throw error }
  if (calls !== 1) throw new Error('writer did not reach the expected external boundary')
  console.log(JSON.stringify({ calls, mediaProcesses: 0, requestSha256, roles: binding.implementation.files.length }))
} finally { rmSync(root, { recursive: true, force: true }) }
