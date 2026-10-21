import { defineConfig } from 'tsdown'
import { typertPlugin } from './packages/typert/generator/lib/types/tsdown-plugin.js'

function resolveBuildFace(value: unknown): 'host' | 'client' | 'session' {
  if (value === undefined) return 'host'
  if (value === 'host' || value === 'client' || value === 'session') return value
  throw new Error(`tsdown: --env.DSH_BUILD_FACE must be host, client or session, received ${String(value)}`)
}

/**
 * The ordinary workspace build consumes JavaScript emitted by the Host
 * TypeScript project and runs Typert. The Client pass selects packages that
 * declare a browser bundle and lets their package-local configs emit both
 * their Node loader entry and browser artifact. `apps/desktop` bundles after
 * this pass (root package.json `build:lib:host`): its main bundle inlines
 * workspace devDependencies from their lib/ output, and tsdown builds
 * workspace members concurrently without ordering them.
 */
export default defineConfig(({ env }) => {
  const face = resolveBuildFace(env?.DSH_BUILD_FACE)
  const client = face === 'client'
  return {
    workspace: {
      include: face === 'session' ? ['packages/core/session'] : client
        ? ['vendor/*', 'packages/*/*', 'apps/cli']
        : ['vendor/*', 'packages/*/*', 'apps/cli', 'apps/desktop-host'],
      exclude: [
        // Session is compiled and finalized before any consumer may inline its validators.
        ...(face === 'session' ? [] : ['packages/core/session']),
        // Host finalization applies the sealed terminal-retry producer to this package.
        ...(client ? ['packages/core/agent-loop'] : []),
        '**/node_modules/**',
        '**/dist/**',
        '**/test?(s)/**',
        '**/t?(e)mp/**',
        // These standalone tsc packages emit dist; their src directories are not workspace packages.
        'packages/harness-membership/**',
        'packages/dsh-horizon-membership-rc2/**',
      ],
    },
    entry: client ? '' : ['lib/types/{index,invariant,startup}.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    plugins: client ? [] : [typertPlugin({ mode: face === 'session' ? 'package' : 'workspace', faces: ['host'] })],
  }
})
