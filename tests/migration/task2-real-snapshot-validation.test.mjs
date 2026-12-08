import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const { VideoSettingsEngine } = await import(new URL('../../packages/settings/video-settings/src/engine.ts', import.meta.url).href)
const { VideoSettingsStore } = await import(new URL('../../packages/settings/video-settings/src/store.ts', import.meta.url).href)
const snapshot = JSON.parse(readFileSync(new URL('../../../evidence/original-media12/v2-edit-snapshot.json', import.meta.url), 'utf8'))
const task = { sessionId: snapshot.sessionId, taskId: snapshot.taskId }

function taskState(snapshotSha256 = snapshot.sha256) {
  return { task, versions: [{ version: 2, snapshotId: snapshot.id, snapshotSha256 }] }
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'task2-real-snapshot-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new VideoSettingsStore(root)
  const written = await store.writeSnapshot(snapshot.ownerKey, () => {}, snapshot.id, snapshot)
  const engine = Object.create(VideoSettingsEngine.prototype)
  engine.store = store
  engine.bindings = {}
  const id = { ownerKey: snapshot.ownerKey, check() {} }
  return { engine, id, written }
}

test('real engine taskStyles reads the original registered V2 snapshot', async t => {
  const { engine, id } = await fixture(t)
  const selected = await engine.taskStyles(taskState(), id, undefined, 2, [])
  assert.equal(selected.revision, snapshot.defaultsRevision)
  assert.equal(selected.source, 'execution')
  t.diagnostic(JSON.stringify({ version: snapshot.version, snapshotId: snapshot.id, revision: selected.revision }))
})

test('real engine taskStyles rejects a drifted registered V2 digest', async t => {
  const { engine, id } = await fixture(t)
  await assert.rejects(engine.taskStyles(taskState('0'.repeat(64)), id, undefined, 2, []), { code: 'SNAPSHOT_CHANGED' })
})

test('real engine taskStyles rejects drift in the stored V2 snapshot', async t => {
  const { engine, id, written } = await fixture(t)
  writeFileSync(written.path, JSON.stringify({ ...snapshot, sha256: '0'.repeat(64) }))
  await assert.rejects(engine.taskStyles(taskState(), id, undefined, 2, []), { code: 'SNAPSHOT_CHANGED' })
})
