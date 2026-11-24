import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dynamicClientPackagePaths, runClientBundles } from './build-client-bundles.ts'

const roots: string[] = []
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'client-bundles-'))
  roots.push(root)
  const entries: readonly (readonly [string, boolean])[] = [
    ['packages/a/one', true], ['packages/b/two', false], ['packages/c/three', true],
  ]
  for (const [path, client] of entries) {
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, path, 'package.json'), JSON.stringify({ name: path, ...client ? { dsh: { client: { platform: 'web' } } } : {} }))
  }
  return root
}

describe('dynamic Client bundle runner', () => {
  it('discovers only declared dynamic Client packages and rejects an empty corpus', () => {
    const root = fixture()
    expect(dynamicClientPackagePaths(root)).toEqual(['packages/a/one', 'packages/c/three'])
    const empty = mkdtempSync(join(tmpdir(), 'client-bundles-empty-'))
    roots.push(empty)
    expect(() => dynamicClientPackagePaths(empty)).toThrow('no dynamic Client packages')
  })

  it('uses the ordinary bundler for every package and stops at the first failure', () => {
    const root = fixture()
    const spawn = vi.fn((..._args: unknown[]) => ({ status: 0, signal: null }))
    runClientBundles(root, spawn as never)
    expect(spawn).toHaveBeenCalledTimes(2)
    for (const [index, path] of ['packages/a/one', 'packages/c/three'].entries()) {
      expect(spawn.mock.calls[index]?.[1]).toEqual([
        'node_modules/pnpm/bin/pnpm.mjs', 'exec', 'tsdown', '--config-loader', 'native',
        '--env.DSH_BUILD_FACE', 'client', '--filter', path,
      ])
      expect(spawn.mock.calls[index]?.[2]).toMatchObject({ cwd: root, stdio: 'inherit' })
    }
    spawn.mockReturnValue({ status: 1, signal: null })
    expect(() => runClientBundles(root, spawn as never)).toThrow('packages/a/one exited with status 1')
    expect(spawn).toHaveBeenCalledTimes(3)
  })
})
