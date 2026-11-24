/**
 * Offline module resolution for the golden plugin-state fixtures (desktop
 * batch, class plugin-state) and their recovery regression: workspace
 * specifiers resolve to this repository's real sources (vendor
 * cordis/group/include/loader, app-boot, cmdline, atomic-write, home-paths,
 * http-proxy, launch-environment, official-bundles, package-manifest,
 * subprocess). npm specifiers resolve to real package bytes inside the
 * read-only R71 source tree's pnpm store — never stubs, because patch-layer
 * parsing (js-yaml at boot, the `yaml` package in plugin-manager's
 * comment-preserving enablement writer) and semver compatibility evaluation
 * ARE part of the durable boundary under test. No installed dependencies in
 * the candidate tree, no network, no package installation.
 *
 * This batch additionally imports plugin-manager's operations.ts for the real
 * saveManifest (the atomic 0600 manifest writer selectBundle/reconcile use),
 * which module-loads execa and dsh-subprocess without ever invoking them on
 * the saveManifest path.
 *
 * Version parity against the candidate pnpm-lock.yaml, recorded per package:
 * - semver@7.8.5, ajv@8.20.0, resolve.exports@2.0.3,
 *   @eslint-community/regexpp@4.12.2, commander@15.0.0,
 *   @standard-schema/spec@1.1.0, yaml@2.9.0: exact lockfile match
 *   (yaml re-serializes the profile patch layer in writePluginEnabled, so the
 *   mapped bytes must be the locked ones — they are).
 * - js-yaml: lockfile pins 4.3.2; the offline store's newest copy is 4.3.1
 *   (registered offline gap, stage1-r33). js-yaml only PARSES patch layers
 *   here — no fixture byte is serialized by it — so the patch-release delta
 *   cannot alter durable bytes.
 * - undici: lockfile pins 8.11.2 for dsh-http-proxy; the store's newest copy
 *   is 8.10.0 (registered offline gap, stage1-r33). http-proxy imports undici
 *   only dynamically inside installProxyFromEnvironment, which no fixture or
 *   test in this batch calls; the mapping exists so a stray call resolves to
 *   real code instead of failing obscurely.
 * - execa: lockfile pins 10.0.1; the offline store's only copy is 10.0.0
 *   (registered offline gap, this batch). operations.ts imports execa at
 *   module level but the exercised surface (saveManifest, bundleManifest)
 *   never calls it — package execution is not part of any fixture byte or
 *   expectation in this batch — so the patch-release delta cannot alter
 *   durable bytes or observed behavior.
 * - commander / @standard-schema/spec: referenced through `import type` only
 *   (elided by --experimental-transform-types); mapped to the real entry so a
 *   stray runtime import resolves to real code instead of becoming a stub.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const repoRoot = new URL('../../../', import.meta.url)
const workspaceRoot = new URL('../../../../../', import.meta.url)

function real(specifier, relative) {
  const url = new URL(relative, repoRoot)
  if (!existsSync(fileURLToPath(url))) {
    throw new Error(`offline resolve hook: real source missing: ${fileURLToPath(url)}`)
  }
  return url.href
}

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
  ['@deepseek-ai/cordis', real('@deepseek-ai/cordis', 'vendor/cordis/src/index.ts')],
  ['@deepseek-ai/cordis-plugin-group', real('@deepseek-ai/cordis-plugin-group', 'vendor/group/src/index.ts')],
  ['@deepseek-ai/cordis-plugin-include', real('@deepseek-ai/cordis-plugin-include', 'vendor/include/src/index.ts')],
  ['@deepseek-ai/cordis-plugin-loader', real('@deepseek-ai/cordis-plugin-loader', 'vendor/loader/src/index.ts')],
  ['@deepseek-ai/cosmokit', real('@deepseek-ai/cosmokit', 'vendor/cosmokit/src/index.ts')],
  ['@deepseek-ai/schemastery', real('@deepseek-ai/schemastery', 'vendor/schemastery/src/index.ts')],
  ['@deepseek-ai/dsh-app-boot', real('@deepseek-ai/dsh-app-boot', 'packages/boot/app-boot/src/index.ts')],
  ['@deepseek-ai/dsh-atomic-write', real('@deepseek-ai/dsh-atomic-write', 'packages/util/atomic-write/src/index.ts')],
  ['@deepseek-ai/dsh-cmdline', real('@deepseek-ai/dsh-cmdline', 'packages/boot/cmdline/src/index.ts')],
  ['@deepseek-ai/dsh-home-paths', real('@deepseek-ai/dsh-home-paths', 'packages/util/home-paths/src/index.ts')],
  ['@deepseek-ai/dsh-http-proxy', real('@deepseek-ai/dsh-http-proxy', 'packages/util/http-proxy/src/index.ts')],
  ['@deepseek-ai/dsh-launch-environment', real('@deepseek-ai/dsh-launch-environment', 'packages/util/launch-environment/src/index.ts')],
  ['@deepseek-ai/dsh-official-bundles', real('@deepseek-ai/dsh-official-bundles', 'packages/util/official-bundles/src/index.ts')],
  ['@deepseek-ai/dsh-package-manifest', real('@deepseek-ai/dsh-package-manifest', 'packages/util/package-manifest/src/index.ts')],
  ['@deepseek-ai/dsh-subprocess', real('@deepseek-ai/dsh-subprocess', 'packages/subprocess/subprocess/src/index.ts')],
  ['semver', store('semver', 'semver@7.8.5', 'semver/index.js')],
  ['js-yaml', store('js-yaml', 'js-yaml@4.3.1', 'js-yaml/dist/js-yaml.mjs')],
  ['yaml', store('yaml', 'yaml@2.9.0', 'yaml/dist/index.js')],
  ['ajv', store('ajv', 'ajv@8.20.0', 'ajv/dist/ajv.js')],
  ['ajv/dist/2020.js', store('ajv/dist/2020.js', 'ajv@8.20.0', 'ajv/dist/2020.js')],
  ['resolve.exports', store('resolve.exports', 'resolve.exports@2.0.3', 'resolve.exports/dist/index.mjs')],
  ['@eslint-community/regexpp', store('@eslint-community/regexpp', '@eslint-community+regexpp@4.12.2', '@eslint-community/regexpp/index.mjs')],
  ['@standard-schema/spec', store('@standard-schema/spec', '@standard-schema+spec@1.1.0', '@standard-schema/spec/dist/index.js')],
  ['commander', store('commander', 'commander@15.0.0', 'commander/index.js')],
  ['undici', store('undici', 'undici@8.10.0', 'undici/index.js')],
  ['execa', store('execa', 'execa@10.0.0', 'execa/index.js')],
])

/** Resolve workspace specifiers and mapped npm packages to real sources; everything else resolves normally. */
export function installOfflineResolveHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const mapped = specifiers.get(specifier)
      if (mapped !== undefined) return { url: mapped, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
}
