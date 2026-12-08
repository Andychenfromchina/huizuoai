// Resolve workspace modules from this checkout and npm dependencies from each importer.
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
