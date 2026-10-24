import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry, { type SkillProviderControl } from '@deepseek-ai/dsh-skill'
import { FileSystemSkillProvider } from '../src/index.ts'
import { readSkillRuntimeManifest } from '../src/runtime-manifest.ts'

const directories: string[] = []
const dispose: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of dispose.splice(0)) await close()
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true })
})
const sha = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

async function fixture(sharedReference = false) {
  const entry = await realpath(await mkdtemp(join(tmpdir(), 'skill-runtime-revision-')))
  directories.push(entry)
  const root = join(entry, 'skills')
  await mkdir(join(root, 'alpha', 'references'), { recursive: true })
  await mkdir(join(root, 'beta'), { recursive: true })
  if (sharedReference) await mkdir(join(root, 'shared'))
  const referencePath = sharedReference ? 'shared/rules.md' : 'alpha/references/rules.md'
  const declaredReference = sharedReference ? '../shared/rules.md' : 'references/rules.md'
  await writeFile(join(root, 'alpha', 'SKILL.md'), `---\nname: alpha\ndescription: Alpha\nmetadata:\n  executionReferences: [${declaredReference}]\n---\nAlpha body\n`)
  await writeFile(join(root, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta\n---\nBeta body\n')
  await writeFile(join(root, referencePath), 'Current explicit contract\n')
  const paths = ['skills/alpha/SKILL.md', 'skills/beta/SKILL.md', 'skills/' + referencePath]
  const files = await Promise.all(paths.map(async (path) => {
    const bytes = await readFile(join(entry, path))
    return { path, bytes: bytes.length, sha256: sha(bytes), executable: false }
  }))
  const references = [{ path: paths[2]!, sha256: files[2]!.sha256 }]
  const skills = [
    { name: 'alpha', path: paths[0]!, bodySha256: files[0]!.sha256, referenceSetSha256: sha(JSON.stringify(references.map(row => [row.path, row.sha256]))), interfaceVersion: '1', references },
    { name: 'beta', path: paths[1]!, bodySha256: files[1]!.sha256, referenceSetSha256: sha('[]'), interfaceVersion: '1', references: [] },
  ]
  const descriptor = {
    schemaVersion: 1, release: 'fixture', platform: 'darwin', arch: 'arm64', sharedPackages: [], links: [], files,
    execution: {
      buildId: 'fixture-build-1', sourceRevision: 'fixture', patchIds: [], rulesRevision: 'fixture',
      toolInterfaceVersions: { skill: '1' }, skillRoots: ['skills'], skills,
      skillSetSha256: sha(JSON.stringify(skills.map(row =>
        [row.path, row.name, row.bodySha256, row.referenceSetSha256, row.interfaceVersion]))),
    },
  }
  const manifest = join(entry, 'desktop-runtime.json')
  const save = (): Promise<void> => writeFile(manifest, JSON.stringify(descriptor))
  await save()
  return { entry, root, manifest, descriptor, save }
}

async function provider(root: string, runtimeManifest?: string) {
  const ctx = new Context()
  const fiber = ctx.plugin(SkillRegistry)
  await fiber
  let instance!: FileSystemSkillProvider
  let control!: SkillProviderControl
  const unregister = ctx.skills.registerProvider((given) => {
    control = given
    instance = new FileSystemSkillProvider(ctx, given, {
      includeDefaultRoots: false, customSkillDirs: [root], watch: false,
      ...runtimeManifest === undefined ? {} : { runtimeManifest },
    })
    return instance
  })
  dispose.push(async () => { unregister(); await instance.dispose(); await fiber.dispose() })
  return { ctx, instance, control }
}

describe('configured immutable product skill revisions', () => {
  it('loads a skill whose explicit reference is in a shared directory without SKILL.md', async () => {
    const f = await fixture(true)
    const { ctx } = await provider(f.root, f.manifest)
    expect((await ctx.skills.snapshot()).complete).toBe(true)
    expect((await ctx.skills.list()).map(row => row.name)).toEqual(['alpha', 'beta'])
    expect((await ctx.skills.get('alpha'))?.revision?.referenceSetSha256)
      .toBe(f.descriptor.execution.skills[0]!.referenceSetSha256)
  })

  it('rejects an actual unlisted SKILL.md in a shared reference directory', async () => {
    const f = await fixture(true)
    await writeFile(join(f.root, 'shared', 'SKILL.md'), '---\nname: unlisted\ndescription: Unlisted\n---\nUnexpected body\n')
    const { instance } = await provider(f.root, f.manifest)
    await expect(instance.list({})).rejects.toThrow('unlisted product instruction')
  })

  it('binds complete SKILL bytes and explicit references to the current descriptor', async () => {
    const f = await fixture()
    const { ctx } = await provider(f.root, f.manifest)
    const rows = await ctx.skills.list()
    expect(rows[0]?.revision).toEqual({ bodySha256: f.descriptor.files[0]!.sha256, referenceSetSha256: f.descriptor.execution.skills[0]!.referenceSetSha256, buildId: 'fixture-build-1', interfaceVersion: '1' })
    expect(rows[0]?.source).toBe('custom')
    expect((await ctx.skills.get('alpha'))?.content).toBe('Alpha body')
    expect((await ctx.skills.get('alpha'))?.revision).toEqual(rows[0]?.revision)
  })

  it('does not grant revisions from frontmatter or legacy descriptors', async () => {
    const f = await fixture()
    await writeFile(join(f.root, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Beta\nmetadata:\n  revision: forged\n  executionReferences: [/outside/secret]\n---\nNo authority\n')
    const plain = await provider(f.root)
    expect((await plain.ctx.skills.get('beta'))?.revision).toBeUndefined()
    await writeFile(f.manifest, JSON.stringify({ schemaVersion: 1, files: f.descriptor.files }))
    const legacy = await provider(f.root, f.manifest)
    expect((await legacy.ctx.skills.get('beta'))?.revision).toBeUndefined()
  })

  it('reports a changed body and a changed explicit reference instead of attesting old bytes', async () => {
    const f = await fixture()
    const { ctx, instance } = await provider(f.root, f.manifest)
    await ctx.skills.list()
    const changes: unknown[] = []
    ctx.on('skills/change', (change) => { changes.push(change) })
    const reference = join(f.root, 'alpha', 'references', 'rules.md')
    await writeFile(reference, 'Changed contract\n')
    await expect(ctx.skills.get('alpha')).rejects.toThrow('reference bytes changed')
    instance.observeHostMutation(reference)
    expect(changes).toEqual([{ names: ['alpha'] }])
    await writeFile(reference, 'Current explicit contract\n')
    await ctx.skills.list()
    await writeFile(join(f.root, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\nChanged body\n')
    await expect(ctx.skills.get('alpha')).rejects.toThrow('instruction bytes changed')
  })

  it('retains its immutable descriptor until a new provider lifecycle', async () => {
    const f = await fixture()
    const first = await provider(f.root, f.manifest)
    await first.ctx.skills.list()
    f.descriptor.execution.buildId = 'fixture-build-2'
    await f.save()
    first.control.invalidate()
    expect((await first.ctx.skills.get('alpha'))?.revision?.buildId).toBe('fixture-build-1')
    const next = await provider(f.root, f.manifest)
    expect((await next.ctx.skills.get('alpha'))?.revision?.buildId).toBe('fixture-build-2')
  })

  it('rejects roots that are not explicitly configured and unsafe reference paths', async () => {
    const f = await fixture()
    await expect(readSkillRuntimeManifest(f.manifest, [])).rejects.toThrow('unconfigured product root')
    for (const path of ['../outside', '/outside', 'https://example.invalid/x', 'skills\\secret', 'skills/../outside']) {
      f.descriptor.execution.skills[0]!.references[0]!.path = path
      await f.save()
      await expect(readSkillRuntimeManifest(f.manifest, [f.root])).rejects.toThrow('invalid entry-relative path')
    }
  })

  it('rejects inventory mismatch, unsupported interfaces, and aggregate digest mismatch', async () => {
    const f = await fixture()
    const original = structuredClone(f.descriptor)
    f.descriptor.execution.skills[0]!.bodySha256 = '0'.repeat(64)
    await f.save()
    await expect(readSkillRuntimeManifest(f.manifest, [f.root])).rejects.toThrow('inventory mismatch')
    Object.assign(f.descriptor, structuredClone(original))
    f.descriptor.execution.skills[0]!.interfaceVersion = 'future'
    await f.save()
    await expect(readSkillRuntimeManifest(f.manifest, [f.root])).rejects.toThrow('invalid skill row')
    Object.assign(f.descriptor, structuredClone(original))
    f.descriptor.execution.skillSetSha256 = '0'.repeat(64)
    await f.save()
    await expect(readSkillRuntimeManifest(f.manifest, [f.root])).rejects.toThrow('skill-set digest mismatch')
  })

  it('rejects an explicit dependency symlink outside its product root before reading its bytes', async () => {
    const f = await fixture()
    const reference = join(f.root, 'alpha', 'references', 'rules.md')
    const outside = join(f.entry, 'outside.md')
    await writeFile(outside, 'outside fixture')
    await rm(reference)
    await symlink(outside, reference)
    await expect(readSkillRuntimeManifest(f.manifest, [f.root])).rejects.toThrow('reference escapes product root')
  })
})
