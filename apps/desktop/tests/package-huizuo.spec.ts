import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDesktopBuildSource } from '../scripts/desktop-build-commit.mjs'
import { validateDesktopPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { runHuizuoPackage } from '../scripts/package-huizuo.ts'
import { runDesktopPackage } from '../scripts/package-target.ts'
import { clientBuildProcessEnvironment, officialClientBuildEnvironment, repositoryClientBuildEnvironment, resolveClientBuildEnvironment } from '../../../scripts/client-build-environment.ts'

// Full packaging is the only replaced operation; the product entry and metadata resolvers remain real.
vi.mock('../scripts/package-target.ts', () => ({ runDesktopPackage: vi.fn() }))

const REPOSITORY = resolve(import.meta.dirname, '../../..')
const roots: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
})

function invocation() {
  const root = mkdtempSync(join(REPOSITORY, '.huizuo-entry-test-'))
  roots.push(root)
  const rows = ['package.json', 'app/agent-host/lib/profile-paths.mjs', 'apps/desktop/config/huizuo-product.json', 'apps/desktop/src/huizuo-product-adapter.ts'].map((name) => {
    const digest = createHash('sha256').update(readFileSync(join(REPOSITORY, name))).digest('hex')
    return `file\t${digest}\t${name}`
  })
  const manifest = join(root, 'source.tsv')
  writeFileSync(manifest, rows.join('\n') + '\n')
  const config = join(REPOSITORY, 'apps/desktop/config/huizuo-product.json')
  const upstream = JSON.parse(readFileSync(config, 'utf8')) as { upstreamCommit: string }
  const env = { ...process.env, HUIZUO_PRODUCT_CONFIG: config,
    HUIZUO_VERSION_POLICY: resolve(REPOSITORY, 'apps/desktop/config/huizuo-version-policy.json'),
    HUIZUO_SOURCE_MANIFEST: manifest, DSH_CLIENT_COMMIT_HASH: upstream.upstreamCommit,
    DSH_DESKTOP_APP_ID: 'ai.baishang.desktop', CSC_LINK: '', APPLE_ID: '' }
  return { env, manifest, upstream: upstream.upstreamCommit }
}

function check(env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, ['--import', 'tsx/esm', 'apps/desktop/scripts/package-huizuo.ts', 'mac-arm64', '--check'], {
    cwd: REPOSITORY, env, encoding: 'utf8', timeout: 60_000,
  })
}

describe('Huizuo normal CLI and source-delivery identity', () => {
  it('passes the product display identity from the real entry to both client build profiles', async () => {
    const { env } = invocation()
    const product = JSON.parse(readFileSync(env.HUIZUO_PRODUCT_CONFIG, 'utf8')) as { employeeVersion: string; buildNumber: string }
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
    vi.stubEnv('HUIZUO_DISPLAY_VERSION', undefined)
    vi.stubEnv('HUIZUO_BUILD_NUMBER', undefined)
    vi.stubEnv('DSH_CLIENT_VERSION', '0.2.2-rc.1')
    const beforePackaging = new Error('stopped before full packaging')
    let resolved: readonly Record<string, string>[] = []
    vi.mocked(runDesktopPackage).mockImplementation(async () => {
      const repository = repositoryClientBuildEnvironment(REPOSITORY)
      resolved = [undefined, 'local', 'official'].map(profile => resolveClientBuildEnvironment(repository, profile))
      resolved = [...resolved, officialClientBuildEnvironment(REPOSITORY)]
      for (const selected of resolved) {
        const child = clientBuildProcessEnvironment(process.env, selected)
        expect(child).toMatchObject({ DSH_CLIENT_VERSION: product.employeeVersion, DSH_CLIENT_BUILD_NUMBER: product.buildNumber })
      }
      throw beforePackaging
    })
    await expect(runHuizuoPackage()).rejects.toBe(beforePackaging)
    expect(runDesktopPackage).toHaveBeenCalledTimes(1)
    for (const environment of resolved) {
      expect(environment).toMatchObject({ DSH_CLIENT_VERSION: product.employeeVersion, DSH_CLIENT_BUILD_NUMBER: product.buildNumber })
    }
    expect(JSON.parse(readFileSync(join(REPOSITORY, 'package.json'), 'utf8'))).toHaveProperty('version', '0.2.2-rc.1')
    expect(JSON.parse(readFileSync(join(REPOSITORY, 'apps/desktop/package.json'), 'utf8'))).toHaveProperty('version', '0.2.2-rc.1')
  })

  it('reaches the real target runner without reading signing dotenv files', () => {
    const { env } = invocation()
    const result = check(env)
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('mac-arm64 would publish 0.2.2-rc.1')
    expect(result.stderr).not.toContain('.env.macos')
  })

  it('returns nonzero when the real downstream target rejects the environment', () => {
    const { env } = invocation()
    const result = check({ ...env, DSH_DESKTOP_PACKAGE_CACHE_DIR: 'relative-cache' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('DSH_DESKTOP_PACKAGE_CACHE_DIR')
    expect(result.stdout).not.toContain('toolchain valid')
  })

  it('keeps the upstream commit distinct from the actual source revision without Git', () => {
    const { env, manifest, upstream } = invocation()
    const sourceRevision = `sha256:${createHash('sha256').update(readFileSync(manifest)).digest('hex')}`
    const buildSource = resolveDesktopBuildSource(join(REPOSITORY, 'definitely-no-git'), { ...env,
      HUIZUO_SOURCE_REVISION: sourceRevision, HUIZUO_UPSTREAM_BASE_COMMIT: upstream,
      DSH_DESKTOP_BUILD_COMMIT: upstream, DSH_DESKTOP_BUILD_DIRTY: '1' })
    expect(buildSource).toEqual({ packaged: { commit: upstream, dirty: true }, commitRole: 'upstream-base', sourceRevision })
    expect(() => resolveDesktopBuildSource(REPOSITORY, { HUIZUO_PRODUCT_CONFIG: env.HUIZUO_PRODUCT_CONFIG })).toThrow('source-manifest')
  })

  it('admits only the explicit unsigned-credential-free preparation phase', () => {
    const { env } = invocation()
    const target = { platform: 'darwin', arch: 'arm64' } as const
    expect(() =>{  validateDesktopPackageEnvironment({ ...env, HUIZUO_PRE_SIGNING_PREPARE: '1' }, target, { prepareOnly: true }) }).not.toThrow()
    expect(() =>{  validateDesktopPackageEnvironment({ ...env, HUIZUO_PRE_SIGNING_PREPARE: '1' }, target, {}) }).toThrow('pre-signing preparation')
  })
})
