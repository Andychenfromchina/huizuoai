/** Build every declared dynamic or statically linked Client package through its ordinary package-local tsdown config. */
import { spawnSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readStaticLinkedRoster } from './verify-client-packages.ts'

/**
 * Gather the Client bundle packages in deterministic order.
 * @param root - Repository root containing the Client package declarations.
 * @returns Directories of the packages built by the Client bundler.
 * @throws If no Client package is declared.
 */
export async function clientBundlePackagePaths(root: string): Promise<string[]> {
  const staticPackages = await readStaticLinkedRoster(root)
  const packages = globSync('packages/*/*/package.json', { cwd: root }).sort().filter((path) => {
    const manifest = JSON.parse(readFileSync(join(root, path), 'utf8')) as { name: string; dsh?: { client?: unknown } }
    return Boolean(manifest.dsh?.client) || staticPackages.has(manifest.name)
  })
  if (packages.length === 0) throw new Error('client bundle: no Client bundle packages found')
  return packages.map(path => path.slice(0, -'/package.json'.length))
}

/**
 * Run the normal bundler once per package so concurrent Rolldown instances do
 * not fail with an anonymous binding error. The first failure stops the build.
 * @param root - Repository root used to discover and build the packages.
 * @param spawn - Process launcher for the package-local bundler.
 * @throws If a package fails to build.
 */
export async function runClientBundles(root: string, spawn: typeof spawnSync = spawnSync): Promise<void> {
  for (const path of await clientBundlePackagePaths(root)) {
    const result = spawn(process.execPath, [
      'node_modules/pnpm/bin/pnpm.mjs', 'exec', 'tsdown', '--config-loader', 'native',
      '--env.DSH_BUILD_FACE', 'client', '--filter', path,
    ], { cwd: root, env: process.env, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) {
      throw new Error(`client bundle: ${path} exited with status ${String(result.status)}, signal ${String(result.signal)}`)
    }
  }
}

if (import.meta.main) await runClientBundles(process.cwd())
