import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { create } from 'tar'
import { releaseFamily, tarballName, type ReleaseMember } from './families.ts'
import { packedManifest } from './tarball.ts'

const roots: string[] = []
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value))
}

describe('Huizuo staging release family', () => {
  it('preserves source versions and binds staged packages to the upstream runtime version', async () => {
    const root = mkdtempSync(join(process.cwd(), '.huizuo-release-test-'))
    roots.push(root)
    write(join(root, 'package.json'), { version: '0.2.2-rc.1' })
    write(join(root, 'packages/group/legacy/package.json'), { name: '@deepseek-ai/dsh-legacy', version: '0.1.7-rc.2' })
    write(join(root, 'packages/group/current/package.json'), { name: '@deepseek-ai/dsh-current', version: '0.2.2-rc.1',
      dependencies: { '@deepseek-ai/dsh-legacy': '0.1.7-rc.2', 'left-pad': '^1.3.0' } })
    const family = releaseFamily('huizuo-dsh')
    const members = family.members(root)
    expect(members.map(member => [member.version, member.sourceVersion])).toEqual([
      ['0.2.2-rc.1', '0.2.2-rc.1'], ['0.2.2-rc.1', '0.1.7-rc.2'],
    ])
    expect(() => { family.verifyVersions(members) }).not.toThrow()
    const destination = join(root, 'packed')
    mkdirSync(destination)
    const member = members.find(entry => entry.name.endsWith('legacy'))!
    const originalManifest = { name: member.name, version: member.sourceVersion,
      dependencies: { '@deepseek-ai/dsh-current': '0.2.2-rc.1', 'left-pad': '^1.3.0' } }
    write(join(root, 'source/package/package.json'), originalManifest)
    write(join(root, 'source/package/index.js'), 'export {}\n')
    await create({ cwd: join(root, 'source'), file: join(destination, tarballName({ ...member, version: member.sourceVersion! })), gzip: true }, ['package'])
    await family.preparePackedMember(member, destination)
    const packed = packedManifest(join(destination, tarballName(member)))
    expect(packed).toMatchObject({ name: member.name, version: '0.2.2-rc.1', huizuoSourceVersion: '0.1.7-rc.2',
      dependencies: { '@deepseek-ai/dsh-current': '0.2.2-rc.1', 'left-pad': '^1.3.0' } })
    expect(() => { family.validatePackedManifest(member, packed) }).not.toThrow()
    expect(existsSync(join(destination, tarballName({ ...member, version: member.sourceVersion! })))).toBe(false)
    expect(JSON.parse(readFileSync(join(root, 'source/package/package.json'), 'utf8'))).toEqual(originalManifest)
    expect(JSON.parse(readFileSync(join(destination, 'huizuo-version-map.json'), 'utf8'))).toMatchObject({
      schema: 'huizuo-staging-version-map.v1', upstreamVersion: '0.2.2-rc.1',
      packages: { '@deepseek-ai/dsh-legacy': { sourceVersion: '0.1.7-rc.2', packageVersion: '0.2.2-rc.1' } },
    })
  })

  it('does not change upstream member discovery or validation', () => {
    const member: ReleaseMember = { directory: 'packages/example', name: '@deepseek-ai/dsh-example', version: '0.2.2-rc.1', manifest: {} }
    expect(typeof releaseFamily('dsh').members).toBe('function')
    expect(member.sourceVersion).toBeUndefined()
    expect(tarballName(member)).toBe('deepseek-ai-dsh-example-0.2.2-rc.1.tgz')
  })
})
