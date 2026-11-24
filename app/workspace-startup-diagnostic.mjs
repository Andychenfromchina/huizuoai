/** Persist the first Workspace service startup failure without credentials, paths or message payloads. */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'

export const name = 'workspace-startup-diagnostic'

const watched = ['storage-json', 'storage-domain', 'session-persistence-jsonl', 'workspace-registry', 'workspace-controller']
const watchedServices = new Set(['storage', 'storageDomain', 'sessionPersistence', 'workspaceRegistry', 'workspaceController'])
const dependencies = {
  'storage-json': ['storage'],
  'storage-domain': ['storage'],
  'session-persistence-jsonl': ['sessionFormatCatalog'],
  'workspace-registry': ['storageDomain', 'sessionPersistence'],
  'workspace-controller': ['workspaceRegistry', 'typert', 'remoteAccess'],
}

function safeType(value) {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(value) ? value : 'Error'
}

function safeCode(value) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : undefined
}

function causes(error) {
  const result = []
  const seen = new Set()
  let current = error
  while (current !== undefined && current !== null && !seen.has(current) && result.length < 5) {
    seen.add(current)
    const name = safeType(current?.name ?? current?.constructor?.name)
    const code = safeCode(current?.code)
    result.push(Object.freeze({ errorType: name, ...(code === undefined ? {} : { errorCode: code }) }))
    current = current?.cause
  }
  return result
}

async function outcome(id, entry) {
  const fiber = entry?.fiber
  if (fiber === undefined || fiber.state === 4) {
    return { service: id, stage: 'import', errorType: 'ServiceImportError', causes: [] }
  }
  if (fiber.state === 0) {
    const missing = Object.keys(fiber.inject ?? {}).filter(name => fiber.ctx.get(name) === undefined)
    return { service: id, stage: 'dependency', errorType: 'ServiceDependencyPending', missingDependencies: missing, causes: [] }
  }
  if (fiber.state === 2) return undefined
  let error
  try { await fiber.await() } catch (cause) { error = cause }
  return { service: id, stage: 'activation', errorType: safeType(error?.name ?? error?.constructor?.name), causes: causes(error) }
}

/** Observe Loader settlement and service replacement; the diagnostic file is append-only. */
export function apply(ctx, config) {
  if (typeof config?.path !== 'string' || !isAbsolute(config.path) || resolve(config.path) !== config.path) {
    throw new Error('workspace startup diagnostic path must be absolute and normalized')
  }
  let latest = { status: 'waiting' }
  let firstFailure
  let currentFailure
  let currentKey
  let inspection
  let disposed = false
  ctx.effect(() => () => { disposed = true })
  const inspect = () => inspection ??= (async () => {
    const present = async failure => {
      const key = JSON.stringify([failure.service, failure.stage, failure.errorType, failure.missingDependencies ?? [], failure.causes])
      if (currentFailure !== undefined && currentKey === key) return latest
      const record = Object.freeze({
        schemaVersion: 1,
        event: 'workspace.startup.first_failure',
        diagnosticId: randomUUID(),
        observedAt: new Date().toISOString(),
        service: failure.service,
        dependencies: dependencies[failure.service] ?? [],
        stage: failure.stage,
        errorType: failure.errorType,
        ...(failure.missingDependencies === undefined ? {} : { missingDependencies: failure.missingDependencies }),
        causes: failure.causes,
      })
      currentFailure = record
      currentKey = key
      if (firstFailure === undefined) {
        firstFailure = record
        await mkdir(dirname(config.path), { recursive: true, mode: 0o700 })
        await appendFile(config.path, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 })
      }
      latest = Object.freeze({ status: 'failed', ...record, firstFailure })
      return latest
    }
    const loader = ctx.get('loader')
    if (loader === undefined) throw new Error('workspace startup diagnostic requires Loader')
    await loader.await()
    const entries = new Map([...loader.entries()].map(entry => [entry.options.id, entry]))
    for (const id of watched) {
      const failure = await outcome(id, entries.get(id))
      if (failure !== undefined) return present(failure)
    }
    if (ctx.get('workspaceController') === undefined) {
      return present({ service: 'workspace-controller', stage: 'activation', errorType: 'ServiceUnavailable', causes: [] })
    }
    currentFailure = undefined
    currentKey = undefined
    latest = Object.freeze({ status: 'ready', ...(firstFailure === undefined ? {} : { firstFailure }) })
    return latest
  })().finally(() => { inspection = undefined })
  ctx.on('internal/service', service => {
    if (disposed || !watchedServices.has(service) || latest.status === 'waiting') return
    void inspect().catch(() => {})
  })
  ctx.provide('workspaceStartupDiagnostics', {
    inspect: () => inspect(),
    latest: () => latest,
    firstFailure: () => firstFailure,
  })
  void inspect().catch(error => {
    latest = Object.freeze({ status: 'diagnostic_failed', errorType: safeType(error?.name ?? error?.constructor?.name) })
  })
}
