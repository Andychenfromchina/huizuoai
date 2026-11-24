/**
 * stage1-r49a offline module resolution for the JSONL storage.ts focused
 * tests. Workspace specifiers resolve to the candidate's real sources through
 * the narrow r49a facades (see the facade headers); the only remaining
 * non-domain module resolves as a load-only double. No installed
 * dependencies, no network, no package install.
 *
 * - @deepseek-ai/dsh-llm: load-only double (storage.ts uses only errorChain,
 *   a pure message-formatting helper; the double preserves its signature and
 *   is exercised only on non-Error failure paths).
 */
import { registerHooks } from 'node:module'

const repoRoot = new URL('../../../', import.meta.url)
const specifiers = new Map()
const sources = new Map()

function real(specifier, relative) {
  specifiers.set(specifier, new URL(relative, repoRoot).href)
}

function double(specifier, id, source) {
  const url = `r49a-double:${id}`
  specifiers.set(specifier, url)
  sources.set(url, source)
}

real('@deepseek-ai/dsh-session', 'tests/migration/helpers/dsh-session-jsonl-r49a-facade.ts')
real('@deepseek-ai/dsh-session-persistence', 'tests/migration/helpers/dsh-session-persistence-jsonl-r49a-facade.ts')
real('@deepseek-ai/dsh-util-values', 'packages/util/values/src/index.ts')
real('@deepseek-ai/dsh-brand', 'packages/util/brand/src/index.ts')

double('@deepseek-ai/dsh-llm', 'dsh-llm', `
export function errorChain(failure) {
  if (failure instanceof Error) return failure.message
  return String(failure)
}
`)

/** Resolve workspace specifiers to real sources and load-only doubles for the rest. */
export function installOfflineResolveHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = specifiers.get(specifier)
      if (mapped !== undefined) return { url: mapped, shortCircuit: true }
      if (specifier.startsWith('node:')) return nextResolve(specifier, context)
      if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:')) return nextResolve(specifier, context)
      throw new Error(`r49a offline hooks: unmapped specifier ${specifier}`)
    },
    load(url, context, nextLoad) {
      const source = sources.get(url)
      if (source !== undefined) return { format: 'module', source, shortCircuit: true }
      return nextLoad(url, context)
    },
  })
}
