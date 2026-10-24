import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readDesktopRuntime, verifyDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import type { DesktopExecutionInputs } from '../src/runtime-execution.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const roots: string[] = []
const inputs: DesktopExecutionInputs = {
  buildId: 'candidate-execution-1', sourceRevision: 'frozen-source-1', patchIds: ['req06-09'],
  rulesRevision: 'rules-1', toolInterfaceVersions: { skill: '1' }, skillRoots: ['product/skills'],
}
function put(root: string, path: string, body: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), body)
}
function fixture(refs: string[] = ['references/rules.md']): string {
  const root = mkdtempSync(join(tmpdir(), 'runtime-execution-'))
  roots.push(root)
  runtimeFixture(root)
  put(root, 'product/skills/demo/SKILL.md',
    '---\nname: demo\ndescription: Demo\nmetadata:\n  executionReferences: ' + JSON.stringify(refs) + '\n---\nOriginal body\n')
  put(root, 'product/skills/demo/references/rules.md', 'current rules')
  put(root, 'product/skills/demo/unused.md', 'not an execution dependency')
  return root
}
function seal(root: string) {
  const old = readDesktopRuntime(root)
  return writeDesktopRuntime(root, old.release, old.sharedPackages, process, inputs)
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('writes and reads exact build identity and explicit skill bytes through the existing descriptor', async () => {
  const root = fixture()
  const written = seal(root)
  expect(readDesktopRuntime(root)).toEqual(written)
  expect(await verifyDesktopRuntime(root, '1.0.0')).toEqual(written)
  const skill = written.execution!.skills[0]!
  expect(skill.bodySha256).toBe(createHash('sha256').update(readFileSync(join(root, skill.path))).digest('hex'))
  expect(skill.references.map(ref => ref.path)).toEqual(['product/skills/demo/references/rules.md'])
  expect(written.execution).toMatchObject(inputs)
})

it('distinguishes body and explicit-reference changes without including an unrelated document in the skill revision', () => {
  const root = fixture()
  const before = seal(root).execution!
  put(root, 'product/skills/demo/unused.md', 'changed but not referenced')
  expect(seal(root).execution).toEqual(before)
  put(root, 'product/skills/demo/references/rules.md', 'revised execution rules')
  const reference = seal(root).execution!
  expect(reference.skills[0]!.bodySha256).toBe(before.skills[0]!.bodySha256)
  expect(reference.skills[0]!.referenceSetSha256).not.toBe(before.skills[0]!.referenceSetSha256)
  expect(reference.skillSetSha256).not.toBe(before.skillSetSha256)
  const path = join(root, 'product/skills/demo/SKILL.md')
  writeFileSync(path, readFileSync(path, 'utf8').replace('Original body', 'Current body'))
  const body = seal(root).execution!
  expect(body.skills[0]!.bodySha256).not.toBe(reference.skills[0]!.bodySha256)
  expect(body.skills[0]!.referenceSetSha256).toBe(reference.skills[0]!.referenceSetSha256)
})

it.each(['/outside.md', '../../../outside.md', 'https://example.invalid/rules', 'references\\rules.md', 'references/missing.md'])(
  'rejects an explicit execution reference that is outside the fixed root or absent: %s', ref => {
    const root = fixture([ref])
    expect(() => seal(root)).toThrow()
  },
)

it('allows an explicitly declared sibling dependency inside the same fixed skill root', () => {
  const root = fixture(['../shared/rules.md'])
  put(root, 'product/skills/shared/rules.md', 'shared rule')
  expect(seal(root).execution!.skills[0]!.references[0]!.path).toBe('product/skills/shared/rules.md')
})

it('rejects a reference link outside its fixed skill root even if its target is inside the runtime', () => {
  const root = fixture(['references/elsewhere.md'])
  put(root, 'outside/rules.md', 'outside skill root')
  symlinkSync('../../../../outside/rules.md', join(root, 'product/skills/demo/references/elsewhere.md'))
  expect(() => seal(root)).toThrow(/escapes skill root/u)
})

it('rejects altered revisions at strict boundaries without blocking ordinary metadata reads', async () => {
  const root = fixture()
  expect(readDesktopRuntime(root).execution).toBeUndefined()
  const written = seal(root)
  const path = join(root, 'desktop-runtime.json')
  const altered = { ...written, execution: { ...written.execution!, skillSetSha256: '0'.repeat(64) } }
  writeFileSync(path, JSON.stringify(altered))
  expect(readDesktopRuntime(root).execution).toBeUndefined()
  expect(() => readDesktopRuntime(root, true)).toThrow(/skill set digest/u)
  await expect(verifyDesktopRuntime(root, '1.0.0')).rejects.toThrow(/skill set digest/u)
})

it('takes build identity from assembly inputs rather than skill frontmatter', () => {
  const root = fixture([])
  put(root, 'product/skills/demo/SKILL.md',
    '---\nname: demo\ndescription: Demo\nmetadata:\n  buildId: spoofed\n  executionReferences: []\n---\nBody\n')
  expect(seal(root).execution!.buildId).toBe(inputs.buildId)
})

