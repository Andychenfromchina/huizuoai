/** Build every dynamic Client package through its ordinary package-local tsdown config. */
import { spawnSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Return the dynamic Client package directories in deterministic order. */
export function dynamicClientPackagePaths(root: string): string[] {
  const packages = globSync('packages/*/*/package.json', { cwd: root }).sort().filter(path => {
    const manifest = JSON.parse(readFileSync(join(root, path), 'utf8')) as { dsh?: { client?: unknown } }
    return Boolean(manifest.dsh?.client)
  })
  if (packages.length === 0) throw new Error('client bundle: no dynamic Client packages found')
  return packages.map(path => path.slice(0, -'/package.json'.length))
}

/**
 * Run the normal bundler once per package so concurrent Rolldown instances do
 * not fail with an anonymous binding error. The first failure stops the build.
 */
export function runClientBundles(root: string, spawn: typeof spawnSync = spawnSync): void {
  for (const path of dynamicClientPackagePaths(root)) {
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

if (import.meta.main) runClientBundles(process.cwd())
