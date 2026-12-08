import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const typesUrl = new URL('../../packages/settings/video-settings/src/types.ts', import.meta.url)
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './types.js' && context.parentURL?.endsWith('/video-settings/src/tool-schema.js'))
      return { url: typesUrl.href, shortCircuit: true }
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    if (url.includes('/video-settings/src/') && url.endsWith('.ts'))
      return { format: 'module', source: stripTypeScriptTypes(Buffer.from(loaded.source).toString(), { mode: 'transform' }), shortCircuit: true }
    return loaded
  },
})
const { VideoSettingsStore } = await import(new URL('../../packages/settings/video-settings/src/store.ts', import.meta.url).href)
const { renderRequestSha256 } = await import(new URL('../../app/input/packages/dsh-local-media-drawing/video-settings.mjs', import.meta.url).href)
const output = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/prds-four-tasks-20261205/evidence/t20-controlled-m1'
const snapshot = JSON.parse(readFileSync(join(output, 'snapshot.json'), 'utf8'))
const receipt = JSON.parse(readFileSync('/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/prds-four-tasks-20261205/evidence/t20-controlled-m1-receipt.json', 'utf8'))
const task = { sessionId: snapshot.sessionId, taskId: snapshot.taskId }
const taskKey = JSON.stringify([task.sessionId, task.taskId])
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
function outputIdentity() {
  return readdirSync(output, { recursive: true }).sort().map(name => {
    const stat = statSync(join(output, name), { bigint: true })
    return [name, String(stat.size), String(stat.mtimeNs)]
  })
}

test('two new VideoSettingsStore instances read the same T20 M1 result without changing its media', async t => {
  const root = mkdtempSync(join(tmpdir(), 'task2-m1-cold-store-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const initial = new VideoSettingsStore(root)
  await initial.writeSnapshot(snapshot.ownerKey, () => {}, snapshot.id, snapshot)
  const requestDigest = renderRequestSha256({ scope: 'task2-controlled-publication-m1', operationId: snapshot.operationId })
  await initial.update(snapshot.ownerKey, () => {}, state => {
    state.tasks[taskKey] = { task, overrides: {}, versions: [{
      version: receipt.version, snapshotId: snapshot.id, snapshotSha256: snapshot.sha256,
      requestSha256: receipt.request_sha256, outputRoot: receipt.output_root,
      status: 'RENDERED', workId: receipt.work_id, operationId: receipt.operation_id,
      reservationId: receipt.reservation_id, requestDigest, receipt,
    }] }
  })
  const before = outputIdentity()
  for (const coldOpen of [1, 2]) await t.test(`cold open ${coldOpen}`, async () => {
    const store = new VideoSettingsStore(root)
    const state = await store.read(snapshot.ownerKey, () => {})
    const entry = state.tasks[taskKey].versions[0]
    assert.equal(entry.status, 'RENDERED')
    assert.equal(entry.receipt.manifest_sha256, receipt.manifest_sha256)
    assert.equal(entry.receipt.artifacts.length, 24)
    assert.equal(entry.receipt.redo_of_version, 2)
    const restored = await store.readSnapshot(snapshot.ownerKey, () => {}, entry, task)
    assert.deepEqual(restored, snapshot)
    assert.equal(sha(readFileSync(join(output, 'manifest.json'))), receipt.manifest_sha256)
    assert.deepEqual(outputIdentity(), before)
    t.diagnostic(JSON.stringify({ coldOpen, version: entry.version, snapshotSha256: snapshot.sha256,
      manifestSha256: receipt.manifest_sha256, artifacts: entry.receipt.artifacts.length }))
  })
})
