/**
 * stage1-r50 offline module resolution for the JSONL index.ts G-B read-surface
 * admission focused tests. Identical mappings to the r49b hooks except that
 * @deepseek-ai/dsh-session resolves to the r50 facade (structural Session
 * double for the catalog's installed-validation seam; see the facade header).
 * No installed dependencies, no network, no package install.
 *
 * - @deepseek-ai/cordis: narrow Service/Context double (see r49b).
 * - @deepseek-ai/schemastery: load-only double (self-returning chain).
 * - p-limit: load-only double running tasks immediately (pre-existing offline
 *   gap; listing-concurrency behavior is not part of the G-B surface).
 * - @deepseek-ai/dsh-llm: load-only double (errorChain message helper kept
 *   real-shaped; BlockAssembler/expandAssistantStream never invoked).
 * - rrule / @js-temporal/polyfill: load-only doubles (pre-existing offline gap).
 * - @deepseek-ai/node-addon-system/flock: the offline R71 store's real prebuilt
 *   darwin-arm64 binding (lazy loader + system.node).
 */
import { registerHooks } from 'node:module'

const repoRoot = new URL('../../../', import.meta.url)
const workspace = new URL('../../../../../', import.meta.url)
const specifiers = new Map()
const sources = new Map()

function real(specifier, relative) {
  specifiers.set(specifier, new URL(relative, repoRoot).href)
}

function double(specifier, id, source) {
  const url = `r50-double:${id}`
  specifiers.set(specifier, url)
  sources.set(url, source)
}

real('@deepseek-ai/dsh-session', 'tests/migration/helpers/dsh-session-jsonl-r50-facade.ts')
real('@deepseek-ai/dsh-session-persistence', 'packages/session/session-persistence/src/index.ts')
real('@deepseek-ai/dsh-session-format', 'packages/session/session-format/src/index.ts')
real('@deepseek-ai/dsh-session-format-catalog', 'packages/session/session-format-catalog/src/index.ts')
real('@deepseek-ai/dsh-session-format-catalog/message-projections', 'packages/session/session-format-catalog/src/message-projections.ts')
real('@deepseek-ai/dsh-session-format-v0-to-v1', 'packages/session/session-format-v0-to-v1/src/index.ts')
real('@deepseek-ai/dsh-session-format-v1-to-v2', 'packages/session/session-format-v1-to-v2/src/index.ts')
real('@deepseek-ai/dsh-session-format-v2-to-v3', 'packages/session/session-format-v2-to-v3/src/index.ts')
real('@deepseek-ai/dsh-session-format-v3-to-v4', 'packages/session/session-format-v3-to-v4/src/index.ts')
real('@deepseek-ai/dsh-session-format-v4-to-v5', 'packages/session/session-format-v4-to-v5/src/index.ts')
real('@deepseek-ai/dsh-compaction-image-offload/projection', 'packages/compaction/compaction-image-offload/src/projection.ts')
real('@deepseek-ai/dsh-util-values', 'packages/util/values/src/index.ts')
real('@deepseek-ai/dsh-util-time', 'packages/util/time/src/index.ts')
real('@deepseek-ai/dsh-brand', 'packages/util/brand/src/index.ts')

// Real prebuilt native flock from the offline R71 store (lazy: loading this
// module does not load the addon until tryLockExclusive is first called).
specifiers.set('@deepseek-ai/node-addon-system/flock',
  new URL('r71-implementation/source/core/native/system/packages/entry/lib/flock.js', workspace).href)
// The flock loader's createRequire resolves the platform package by name and
// then requires bin/system.node by absolute path; both are real offline files.
specifiers.set('@deepseek-ai/node-addon-system-darwin-arm64/package.json',
  new URL('r71-implementation/source/core/native/system/packages/darwin-arm64/package.json', workspace).href)

double('@deepseek-ai/cordis', 'cordis', `
export class Service {
  constructor(ctx, name) {
    this.ctx = ctx
    Object.defineProperty(ctx, name, { value: this, configurable: true, writable: true })
  }
}
export class Context {}
`)

double('@deepseek-ai/schemastery', 'schemastery', `
const chain = new Proxy(function () {}, {
  get: () => chain,
  apply: () => chain,
})
export default new Proxy({}, { get: () => chain })
`)

double('p-limit', 'p-limit', `
export default function pLimit() {
  return (fn) => fn()
}
`)

double('@deepseek-ai/dsh-llm', 'dsh-llm', `
export function errorChain(failure) {
  if (failure instanceof Error) return failure.message
  return String(failure)
}
export class BlockAssembler {
  constructor() { throw new Error('offline stub: BlockAssembler is not exercised by r50 jsonl tests') }
}
export class AssistantStreamAccumulator {
  constructor() { throw new Error('offline stub: AssistantStreamAccumulator is not exercised by r50 jsonl tests') }
}
export function expandAssistantStream() {
  throw new Error('offline stub: expandAssistantStream is not exercised by r50 jsonl tests')
}
`)

double('@js-temporal/polyfill', 'js-temporal', `
const stub = name => () => { throw new Error(\`offline stub: \${name} is not exercised by r50 jsonl tests\`) }
export const Temporal = new Proxy({}, {
  get: (_, outer) => new Proxy({}, { get: (__, inner) => stub(\`Temporal.\${String(outer)}.\${String(inner)}\`) }),
})
`)

double('rrule', 'rrule', `
const unused = name => () => { throw new Error(\`offline stub: rrule \${name} is not exercised by r50 jsonl tests\`) }
class Weekday {
  constructor() { throw new Error('offline stub: rrule Weekday is not exercised by r50 jsonl tests') }
}
const rrulestr = unused('rrulestr')
export default { Weekday, rrulestr }
`)

/** Resolve workspace specifiers to real sources and load-only doubles for the rest. */
export function installOfflineResolveHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = specifiers.get(specifier)
      if (mapped !== undefined) return { url: mapped, shortCircuit: true }
      if (specifier.startsWith('node:')) return nextResolve(specifier, context)
      if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:')) return nextResolve(specifier, context)
      throw new Error(`r50 offline hooks: unmapped specifier ${specifier}`)
    },
    load(url, context, nextLoad) {
      const source = sources.get(url)
      if (source !== undefined) return { format: 'module', source, shortCircuit: true }
      return nextLoad(url, context)
    },
  })
}
