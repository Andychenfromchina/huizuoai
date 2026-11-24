/**
 * Offline module resolution for the v4-to-v5 synthetic tests: workspace
 * specifiers resolve to this repository's real sources; the three modules that
 * leave the Session-format domain resolve to load-only doubles that throw on
 * any use. No installed dependencies, no network, no package installation.
 */
import { registerHooks } from 'node:module'

const repoRoot = new URL('../../../../', import.meta.url)
const specifiers = new Map()
const sources = new Map()

function real(specifier, relative) {
  specifiers.set(specifier, new URL(relative, repoRoot).href)
}

function double(specifier, id, source) {
  const url = `ws02-b2-double:${id}`
  specifiers.set(specifier, url)
  sources.set(url, source)
}

real('@deepseek-ai/dsh-session-format', 'packages/session/session-format/src/index.ts')
real('@deepseek-ai/dsh-session-format-v0-to-v1', 'packages/session/session-format-v0-to-v1/src/index.ts')
real('@deepseek-ai/dsh-session-format-v1-to-v2', 'packages/session/session-format-v1-to-v2/src/index.ts')
real('@deepseek-ai/dsh-session-format-v2-to-v3', 'packages/session/session-format-v2-to-v3/src/index.ts')
real('@deepseek-ai/dsh-session-format-v3-to-v4', 'packages/session/session-format-v3-to-v4/src/index.ts')
real('@deepseek-ai/dsh-util-values', 'packages/util/values/src/index.ts')
real('@deepseek-ai/dsh-util-time', 'packages/util/time/src/index.ts')

// session-format-v1-to-v2/src/migration.ts imports this for V1 assistant streams
// only; V4/V5 artifacts never construct it. Throws if that ever changes.
double('@deepseek-ai/dsh-llm', 'dsh-llm', `
export class AssistantStreamAccumulator {
  constructor() { throw new Error('offline stub: dsh-llm is not exercised by v4-to-v5 tests') }
}
`)

// util/time parses recurrences with these; fourDigitYearEpoch and the instant
// helpers never call them at module scope or on the tested paths.
double('@js-temporal/polyfill', 'js-temporal', `
const stub = name => () => { throw new Error(\`offline stub: \${name} is not exercised by v4-to-v5 tests\`) }
export const Temporal = new Proxy({}, {
  get: (_, outer) => new Proxy({}, { get: (__, inner) => stub(\`Temporal.\${String(outer)}.\${String(inner)}\`) }),
})
`)

double('rrule', 'rrule', `
const unused = name => () => { throw new Error(\`offline stub: rrule \${name} is not exercised by v4-to-v5 tests\`) }
class Weekday {
  constructor() { throw new Error('offline stub: rrule Weekday is not exercised by v4-to-v5 tests') }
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
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      const source = sources.get(url)
      if (source !== undefined) return { format: 'module', source, shortCircuit: true }
      return nextLoad(url, context)
    },
  })
}
