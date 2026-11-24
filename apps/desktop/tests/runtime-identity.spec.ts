import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { desktopLaunchIdentity, runtimeFileIdentity } from '../src/runtime-identity.ts'
import { readDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import type { DesktopExecutionInputs } from '../src/runtime-execution.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const roots: string[] = []
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'runtime-identity-'))
  roots.push(root)
  runtimeFixture(root)
  return root
}
function put(root: string, path: string, body: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), body)
}
const inputs: DesktopExecutionInputs = {
  buildId: 'candidate-execution-1', sourceRevision: 'frozen-source-1', patchIds: ['req06-09'],
  rulesRevision: 'rules-1', toolInterfaceVersions: { skill: '1' }, skillRoots: ['product/skills'],
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('records the actual bytes of one file, or an explicit unavailable result', () => {
  const root = fixture()
  const target = join(root, 'package.json')
  const identity = runtimeFileIdentity(target)
  expect(identity).toEqual({ path: realpathSync(target), bytes: readFileSync(target).length,
    sha256: createHash('sha256').update(readFileSync(target)).digest('hex') })
  const missing = runtimeFileIdentity(join(root, 'absent.js'))
  expect(missing.path).toBe(join(root, 'absent.js'))
  expect((missing as { unavailable: string }).unavailable).toBe('ENOENT')
})

it('projects build identity from a recorded execution without blocking fields', () => {
  const root = fixture()
  put(root, 'product/skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo\n---\nBody\n')
  const old = readDesktopRuntime(root)
  writeDesktopRuntime(root, old.release, old.sharedPackages, process, inputs)
  const identity = desktopLaunchIdentity(join(root, 'shell.js'), join(root, 'host.js'), root, 4321, 'runtime')
  expect(identity.schemaVersion).toBe(1)
  expect(identity.kind).toBe('desktop/runtime-launch')
  expect(identity.hostPid).toBe(4321)
  expect(identity.hostBranch).toBe('runtime')
  expect(identity.descriptor.state).toBe('recorded')
  expect(identity.build).toMatchObject({
    buildId: inputs.buildId, sourceRevision: inputs.sourceRevision, patchIds: inputs.patchIds,
    rulesRevision: inputs.rulesRevision, toolInterfaceVersions: inputs.toolInterfaceVersions,
  })
  expect(typeof identity.build!.skillSetSha256).toBe('string')
  expect(identity.mainEntry.path).toBe(join(root, 'shell.js'))
  expect((identity.mainEntry as { unavailable?: string }).unavailable).toBe('ENOENT')
  expect(JSON.stringify(identity)).not.toMatch(/process\.env|https?:\/\//u)
})

it('reads a legacy descriptor without execution as legacy and projects no build', () => {
  const root = fixture()
  const identity = desktopLaunchIdentity(join(root, 'shell.js'), join(root, 'host.js'), root, undefined, 'node_modules')
  expect(identity.descriptor.state).toBe('legacy')
  expect(identity.build).toBeUndefined()
  expect(identity.hostPid).toBeUndefined()
  expect(identity.hostBranch).toBe('node_modules')
})

it('keeps a missing or rejected descriptor explicit instead of failing the launch log', () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-identity-empty-'))
  roots.push(root)
  const absent = desktopLaunchIdentity(join(root, 'shell.js'), join(root, 'host.js'), root, undefined, 'runtime')
  expect(absent.descriptor.state).toBe('ENOENT')
  expect(absent.build).toBeUndefined()
  const root2 = fixture()
  writeFileSync(join(root2, 'desktop-runtime.json'), '{')
  const invalid = desktopLaunchIdentity(join(root2, 'shell.js'), join(root2, 'host.js'), root2, 7, 'runtime')
  expect(invalid.descriptor.state).toBe('INVALID_DESCRIPTOR')
  expect(invalid.build).toBeUndefined()
})

it('degrades an altered execution attestation to INVALID_DESCRIPTOR rather than trusting it', () => {
  const root = fixture()
  put(root, 'product/skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo\n---\nBody\n')
  const old = readDesktopRuntime(root)
  const written = writeDesktopRuntime(root, old.release, old.sharedPackages, process, inputs)
  const path = join(root, 'desktop-runtime.json')
  writeFileSync(path, JSON.stringify({ ...written, execution: { ...written.execution!, skillSetSha256: '0'.repeat(64) } }))
  const identity = desktopLaunchIdentity(join(root, 'shell.js'), join(root, 'host.js'), root, 7, 'runtime')
  expect(identity.descriptor.state).toBe('INVALID_DESCRIPTOR')
  expect(identity.build).toBeUndefined()
})
