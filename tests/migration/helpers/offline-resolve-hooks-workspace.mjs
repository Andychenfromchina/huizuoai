/**
 * Offline module resolution for the golden workspace-binding fixtures and their
 * recovery regression: workspace specifiers resolve to this repository's real
 * sources (vendor/cordis, vendor/cosmokit, vendor/schemastery, storage,
 * storage-domain, storage-json, workspace, util/brand). `zod` resolves to the
 * real installed 4.4.3 package bytes inside the read-only R71 source tree —
 * the exact version the candidate pins (packages/workspace/workspace/package.json,
 * pnpm-lock.yaml) — never a stub, because the zod schemas ARE the durable
 * boundary under test. No installed dependencies in the candidate tree, no
 * network, no package installation.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const repoRoot = new URL('../../../', import.meta.url)

function real(specifier, relative) {
  const url = new URL(relative, repoRoot)
  if (!existsSync(fileURLToPath(url))) {
    throw new Error(`offline resolve hook: real source missing: ${fileURLToPath(url)}`)
  }
  return url.href
}

// The candidate tree carries no node_modules; the only offline copy of the
// pinned zod 4.4.3 is the real installed package inside the read-only R71
// source tree. Read-only usage: nothing in that tree is ever written.
const zodUrl = new URL(
  '../../../../../r71-implementation/source/core/node_modules/.pnpm/zod@4.4.3/node_modules/zod/index.js',
  import.meta.url,
)
if (!existsSync(fileURLToPath(zodUrl))) {
  throw new Error(
    'offline resolve hook: the read-only R71 copy of zod@4.4.3 is missing at '
    + fileURLToPath(zodUrl),
  )
}

const specifiers = new Map([
  ['@deepseek-ai/cordis', real('@deepseek-ai/cordis', 'vendor/cordis/src/index.ts')],
  ['@deepseek-ai/cosmokit', real('@deepseek-ai/cosmokit', 'vendor/cosmokit/src/index.ts')],
  ['@deepseek-ai/schemastery', real('@deepseek-ai/schemastery', 'vendor/schemastery/src/index.ts')],
  ['@deepseek-ai/dsh-storage', real('@deepseek-ai/dsh-storage', 'packages/storage/storage/src/index.ts')],
  ['@deepseek-ai/dsh-storage-domain', real('@deepseek-ai/dsh-storage-domain', 'packages/storage/storage-domain/src/index.ts')],
  ['@deepseek-ai/dsh-storage-json', real('@deepseek-ai/dsh-storage-json', 'packages/storage/storage-json/src/index.ts')],
  ['@deepseek-ai/dsh-workspace', real('@deepseek-ai/dsh-workspace', 'packages/workspace/workspace/src/index.ts')],
  ['@deepseek-ai/dsh-brand', real('@deepseek-ai/dsh-brand', 'packages/util/brand/src/index.ts')],
  // Only type-only imports exist against these two in the loaded graph; map
  // them to the real entry so a stray runtime import resolves to real code
  // instead of silently becoming a stub.
  ['@deepseek-ai/dsh-session', real('@deepseek-ai/dsh-session', 'packages/core/session/src/types.ts')],
  ['@deepseek-ai/dsh-session/types', real('@deepseek-ai/dsh-session/types', 'packages/core/session/src/types.ts')],
  ['zod', zodUrl.href],
])

/** Resolve workspace specifiers to real sources; everything else resolves normally. */
export function installOfflineResolveHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = specifiers.get(specifier)
      if (mapped !== undefined) return { url: mapped, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
}
