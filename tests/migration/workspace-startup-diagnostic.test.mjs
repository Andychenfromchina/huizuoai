import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../../app/workspace-startup-diagnostic.mjs'

const ids = ['storage-json', 'storage-domain', 'session-persistence-jsonl', 'workspace-registry', 'workspace-controller']

function healthy(id) {
  return { options: { id }, fiber: { state: 2, inject: {}, ctx: { get: () => ({}) }, await: async () => {} } }
}

async function fixture(t, entry) {
  const root = await mkdtemp(join(tmpdir(), 'workspace-startup-diagnostic-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const entries = ids.map(id => id === entry.options.id ? entry : healthy(id))
  ctx.provide('loader', { await: async () => {}, entries: () => entries.values() })
  ctx.provide('workspaceController', {})
  const path = join(root, 'nested', 'workspace-startup.jsonl')
  apply(ctx, { path })
  return { ctx, path, diagnostics: ctx.get('workspaceStartupDiagnostics') }
}

test('persists the first inactive Workspace dependency with bounded non-secret causes', async t => {
  const cause = new TypeError('sensitive /private/path must not be retained')
  const error = new Error('workspace init failed', { cause })
  const { path, diagnostics } = await fixture(t, {
    options: { id: 'workspace-registry' },
    fiber: { state: 3, inject: {}, ctx: { get: () => ({}) }, await: async () => { throw error } },
  })
  const result = await diagnostics.inspect()
  assert.equal(result.status, 'failed')
  const lines = (await readFile(path, 'utf8')).trim().split('\n')
  assert.equal(lines.length, 1)
  const record = JSON.parse(lines[0])
  assert.equal(record.event, 'workspace.startup.first_failure')
  assert.equal(record.service, 'workspace-registry')
  assert.deepEqual(record.dependencies, ['storageDomain', 'sessionPersistence'])
  assert.equal(record.stage, 'activation')
  assert.deepEqual(record.causes.map(item => item.errorType), ['Error', 'TypeError'])
  assert.match(record.diagnosticId, /^[a-f0-9-]{36}$/)
  assert.equal(lines[0].includes('/private/path'), false)
  assert.equal(lines[0].includes('workspace init failed'), false)
  assert.equal((await diagnostics.inspect()).diagnosticId, record.diagnosticId)
  assert.equal((await readFile(path, 'utf8')).trim().split('\n').length, 1)
})

test('reports a pending dependency instead of falsely declaring Workspace ready', async t => {
  const { path, diagnostics } = await fixture(t, {
    options: { id: 'workspace-controller' },
    fiber: { state: 0, inject: { workspaceRegistry: true }, ctx: { get: () => undefined }, await: async () => {} },
  })
  const result = await diagnostics.inspect()
  assert.equal(result.service, 'workspace-controller')
  assert.equal(result.stage, 'dependency')
  assert.deepEqual(result.missingDependencies, ['workspaceRegistry'])
  assert.equal((await readFile(path, 'utf8')).trim().split('\n').length, 1)
})

test('returns ready for a healthy Workspace chain without creating a failure record', async t => {
  const { path, diagnostics } = await fixture(t, healthy('workspace-controller'))
  assert.deepEqual(await diagnostics.inspect(), { status: 'ready' })
  await assert.rejects(readFile(path, 'utf8'), { code: 'ENOENT' })
})


test('reports the actual missing Loader service instead of defaulting to workspace-controller', async t => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-startup-diagnostic-missing-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const entries = ids.filter(id => id !== 'workspace-registry').map(id => healthy(id))
  ctx.provide('loader', { await: async () => {}, entries: () => entries.values() })
  ctx.provide('workspaceController', {})
  apply(ctx, { path: join(root, 'startup.jsonl') })
  const result = await ctx.get('workspaceStartupDiagnostics').inspect()
  assert.equal(result.status, 'failed')
  assert.equal(result.service, 'workspace-registry')
  assert.equal(result.stage, 'import')
})

test('re-evaluates current status after remove and re-add while retaining one immutable first failure', async t => {
  const entry = {
    options: { id: 'workspace-controller' },
    fiber: { state: 3, inject: {}, ctx: { get: () => ({}) }, await: async () => { throw new Error('offline startup failure') } },
  }
  const { ctx, path, diagnostics } = await fixture(t, entry)
  const first = await diagnostics.inspect()
  assert.equal(first.status, 'failed')
  entry.fiber = healthy('workspace-controller').fiber
  await ctx.emit('internal/service', 'workspaceController')
  const ready = await diagnostics.inspect()
  assert.equal(ready.status, 'ready')
  assert.equal(ready.firstFailure.diagnosticId, first.diagnosticId)
  assert.equal(diagnostics.firstFailure().diagnosticId, first.diagnosticId)
  entry.fiber = { ...healthy('workspace-controller').fiber, state: 4 }
  await ctx.emit('internal/service', 'workspaceController')
  assert.equal((await diagnostics.inspect()).status, 'failed')
  entry.fiber = healthy('workspace-controller').fiber
  await ctx.emit('internal/service', 'workspaceController')
  assert.equal((await diagnostics.inspect()).status, 'ready')
  const lines = (await readFile(path, 'utf8')).trim().split('\n')
  assert.equal(lines.length, 1)
  assert.equal(JSON.parse(lines[0]).diagnosticId, first.diagnosticId)
})
