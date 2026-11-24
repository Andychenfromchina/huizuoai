/**
 * stage1-r28 offline module resolution for the JSONL persistence format/lease
 * focused tests. Workspace specifiers resolve to the candidate's real sources
 * (or the real narrow dsh-session facade beside this file); the two modules
 * that leave the tested domain plus the native flock entry resolve as
 * documented below. No installed dependencies, no network, no package install.
 *
 * - rrule / @js-temporal/polyfill: load-only doubles (pre-existing offline gap;
 *   util/time recurrence paths are never exercised by these tests).
 * - @deepseek-ai/dsh-llm: load-only double (V1 assistant streams only; V5
 *   artifacts never construct it — same double as the v4-to-v5 hooks).
 * - @deepseek-ai/node-addon-system/flock: the offline R71 store's real prebuilt
 *   darwin-arm64 binding (lazy loader + system.node), used by lease tests.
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
  const url = `r28-double:${id}`
  specifiers.set(specifier, url)
  sources.set(url, source)
}

real('@deepseek-ai/dsh-session', 'tests/migration/helpers/dsh-session-format-deps.ts')
real('@deepseek-ai/dsh-session-format', 'packages/session/session-format/src/index.ts')
real('@deepseek-ai/dsh-session-format-catalog', 'packages/session/session-format-catalog/src/index.ts')
real('@deepseek-ai/dsh-session-format-v0-to-v1', 'packages/session/session-format-v0-to-v1/src/index.ts')
real('@deepseek-ai/dsh-session-format-v1-to-v2', 'packages/session/session-format-v1-to-v2/src/index.ts')
real('@deepseek-ai/dsh-session-format-v2-to-v3', 'packages/session/session-format-v2-to-v3/src/index.ts')
real('@deepseek-ai/dsh-session-format-v3-to-v4', 'packages/session/session-format-v3-to-v4/src/index.ts')
real('@deepseek-ai/dsh-session-format-v4-to-v5', 'packages/session/session-format-v4-to-v5/src/index.ts')
real('@deepseek-ai/dsh-session-persistence', 'packages/session/session-persistence/src/errors.ts')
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

double('@deepseek-ai/dsh-llm', 'dsh-llm', `
export class AssistantStreamAccumulator {
  constructor() { throw new Error('offline stub: dsh-llm is not exercised by r28 jsonl tests') }
}
`)

double('@js-temporal/polyfill', 'js-temporal', `
const stub = name => () => { throw new Error(\`offline stub: \${name} is not exercised by r28 jsonl tests\`) }
export const Temporal = new Proxy({}, {
  get: (_, outer) => new Proxy({}, { get: (__, inner) => stub(\`Temporal.\${String(outer)}.\${String(inner)}\`) }),
})
`)

double('rrule', 'rrule', `
const unused = name => () => { throw new Error(\`offline stub: rrule \${name} is not exercised by r28 jsonl tests\`) }
class Weekday {
  constructor() { throw new Error('offline stub: rrule Weekday is not exercised by r28 jsonl tests') }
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
      throw new Error(`r28 offline hooks: unmapped specifier ${specifier}`)
    },
    load(url, context, nextLoad) {
      const source = sources.get(url)
      if (source !== undefined) return { format: 'module', source, shortCircuit: true }
      return nextLoad(url, context)
    },
  })
}
