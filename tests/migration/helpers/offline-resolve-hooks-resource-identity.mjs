/**
 * Offline module resolution for the golden resource-and-loading-identity
 * fixtures (desktop batch, class resource-and-loading-identity) and their
 * recovery regression. The code under test — apps/desktop/src/runtime-tree.ts,
 * runtime-execution.ts, runtime-identity.ts, plus the real
 * readDesktopRuntimeIdentity extracted from main.ts — is imported from this
 * repository's real sources by relative path; only its bare npm specifiers are
 * mapped here, to real package bytes inside the read-only R71 source tree's
 * pnpm store — never stubs, because descriptor release validation (semver) and
 * product-skill frontmatter parsing (js-yaml in buildRuntimeExecution) ARE part
 * of the durable boundary under test. No installed dependencies in the
 * candidate tree, no network, no package installation.
 *
 * Version parity against the candidate pnpm-lock.yaml, recorded per package:
 * - semver@7.8.5: exact lockfile match (apps/desktop declares ^7.8.5).
 * - js-yaml: lockfile pins 4.3.2; the offline store's newest copy is 4.3.1
 *   (registered offline gap, stage1-r33). js-yaml only PARSES skill
 *   frontmatter here — every durable byte is serialized by JSON.stringify —
 *   so the patch-release delta cannot alter durable bytes; the fixture
 *   frontmatter is plain key/value YAML that both versions parse identically.
 * - typescript@6.0.3: exact lockfile match. Used only to locate and transpile
 *   the real readDesktopRuntimeIdentity function text out of main.ts (the same
 *   shell-boundary technique as apps/desktop/tests/runtime-execution.spec.ts);
 *   it never touches durable bytes.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const workspaceRoot = new URL('../../../../../', import.meta.url)

/**
 * Real npm package bytes from the read-only R71 pnpm store. Read-only usage:
 * nothing in that tree is ever written.
 */
function store(specifier, pnpmDir, entry) {
  const url = new URL(
    `r71-implementation/source/core/node_modules/.pnpm/${pnpmDir}/node_modules/${entry}`,
    workspaceRoot,
  )
  if (!existsSync(fileURLToPath(url))) {
    throw new Error(`offline resolve hook: R71 store package missing: ${fileURLToPath(url)}`)
  }
  return url.href
}

const specifiers = new Map([
  ['semver', store('semver', 'semver@7.8.5', 'semver/index.js')],
  ['js-yaml', store('js-yaml', 'js-yaml@4.3.1', 'js-yaml/dist/js-yaml.mjs')],
  ['typescript', store('typescript', 'typescript@6.0.3', 'typescript/lib/typescript.js')],
])

/** Resolve the mapped npm packages to real store bytes; everything else resolves normally. */
export function installOfflineResolveHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = specifiers.get(specifier)
      if (mapped !== undefined) return { url: mapped, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
}
