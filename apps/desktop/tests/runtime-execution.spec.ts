import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it } from 'vitest'
import { DESKTOP_IPC, assertDesktopSender, type DshDesktopProductApi } from '../src/ipc.ts'
import { readDesktopRuntime, verifyDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import type { DesktopExecutionInputs } from '../src/runtime-execution.ts'
import { runtimeFixture } from './runtime-fixture.ts'
import { readPrimaryRuntime, workspaceDependencyPaths } from '@deepseek-ai/dsh-tool-workspace-dependencies'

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
  'rejects an explicit execution reference that is outside the fixed root or absent: %s', (ref) => {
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

// Execute the actual shell functions/registration without importing main.ts and booting Electron.
// Only Electron objects are supplied by this boundary; descriptor/filesystem reads remain real.
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
const identityTypeScript = createRequire(import.meta.url)('typescript') as typeof import('typescript')
async function shellIdentityBoundary(resourcesRoot: string) {
  const ts = identityTypeScript
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true)
  const find = (predicate: (node: import('typescript').Node) => boolean) => {
    const found: import('typescript').Node[] = []
    const visit = (node: import('typescript').Node): void => { if (predicate(node)) found.push(node); ts.forEachChild(node, visit) }
    visit(ast)
    return found
  }
  const declaration = (name: string) => {
    const nodes = find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
    if (nodes.length !== 1) throw Error('MISSING_RUNTIME_IDENTITY_API: ' + name)
    return nodes[0]!.getText(ast)
  }
  const registrations = find(node => ts.isCallExpression(node) && node.expression.getText(ast) === 'ipcMain.handle'
    && node.arguments[0]?.getText(ast) === 'DESKTOP_IPC.runtimeIdentity')
  if (registrations.length !== 1) throw Error('MISSING_RUNTIME_IDENTITY_API: registration')
  const guards = find(node => ts.isVariableDeclaration(node) && node.name.getText(ast) === 'assertProductSender')
  expect(guards).toHaveLength(1)
  const compile = (text: string) => ts.transpileModule(
    text,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  const mainFrame = { url: 'dsh-app://app/' }, webContents = { mainFrame }
  const mainWindow = { webContents, isDestroyed: () => false }
  const event = { sender: webContents, senderFrame: mainFrame }
  const entryRootDeclaration = find(node => ts.isVariableStatement(node)
    && node.declarationList.declarations.some(item => item.name.getText(ast) === 'productEntryRoot'))
  expect(entryRootDeclaration).toHaveLength(1)
  const resourceProgram = [entryRootDeclaration[0]!.getText(ast), declaration('runtimeResources'), 'runtimeResources()'].join('\n')
  const resources: unknown = await runInNewContext(compile(resourceProgram), {
    app: { isPackaged: true, getPath: () => join(resourcesRoot, 'unused-profile') },
    process: { resourcesPath: resourcesRoot, env: {} }, join, readPrimaryRuntime, workspaceDependencyPaths,
  })
  if (typeof resources !== 'object' || resources === null || !('entryRoot' in resources) || !('node' in resources) || !('pnpm' in resources)) {
    throw new Error('Missing packaged runtime resource paths')
  }
  const reads: string[] = [], effects: string[] = []
  let handler: (event: unknown, ...args: unknown[]) => Promise<unknown>
  const program = declaration('readDesktopRuntimeIdentity') + '\nconst ' + guards[0]!.getText(ast) + ';\n' + registrations[0]!.getText(ast)
  runInNewContext(compile(program), {
    resources, mainWindow, assertDesktopSender, DESKTOP_IPC, join,
    ipcMain: { handle: (channel: string, value: typeof handler) => { expect(channel).toBe(DESKTOP_IPC.runtimeIdentity); handler = value } },
    readDesktopRuntime: (root: string, strict: boolean) => { reads.push(join(root, 'desktop-runtime.json')); return readDesktopRuntime(root, strict) },
    readFile: (path: string, encoding: BufferEncoding) => { reads.push(path); return readFile(path, encoding) },
    prepareDesktopExtension: () => { effects.push('extension-install'); throw Error('Identity must not install extensions') },
  })
  return { handler: handler!, event, mainWindow, resources, reads, effects, compile }
}
function identityBundle(buildNumber: string, buildId: string) {
  const resourcesRoot = mkdtempSync(join(tmpdir(), 'runtime-identity-'))
  roots.push(resourcesRoot)
  const entryRoot = join(resourcesRoot, 'baishang-entry')
  mkdirSync(entryRoot)
  const runtime = runtimeFixture(entryRoot)
  put(entryRoot, 'product/skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo\nmetadata:\n  executionReferences: []\n---\nBody\n')
  writeDesktopRuntime(entryRoot, runtime.release, runtime.sharedPackages, process, { ...inputs, buildId })
  put(resourcesRoot, 'release-info.json', JSON.stringify({ buildNumber, buildId, employee_version: 'not-the-product-build', secret: 'must-not-be-projected' }))
  put(resourcesRoot, 'runtime/primary-runtime/runtime.json', JSON.stringify({ desktopVersion: '0.2.2.1.91',
    platform: process.platform, arch: process.arch, node: '24.19.0', pnpm: '11.28.5', python: '3.9.25', pythonPackages: {} }))
  return { resourcesRoot, entryRoot }
}

it('R67 runtime identity: exposes a no-argument typed operation through the real preload', async () => {
  const { resourcesRoot } = identityBundle('91.2', 'release-alpha-full-identity')
  const b = await shellIdentityBoundary(resourcesRoot)
  const ts = identityTypeScript, source = readFileSync(new URL('../src/preload-app.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('preload-app.ts', source, ts.ScriptTarget.Latest, true)
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'createProductApi')!
  const invokes: unknown[][] = []
  const api = runInNewContext(b.compile(declaration.getText(ast)) + '\ncreateProductApi()', {
    ipcRenderer: {
      invoke: (channel: string, ...args: unknown[]) => { invokes.push([channel, ...args]); return b.handler(b.event, ...args) },
    },
    DESKTOP_IPC, createDesktopBrowserBridge: () => ({ retained: true }),
  }) as DshDesktopProductApi
  if (!api.runtimeIdentity) throw new Error('Missing runtime identity operation')
  expect(await api.runtimeIdentity.read()).toEqual({ status: 'recorded', buildNumber: '91.2', buildId: 'release-alpha-full-identity' })
  expect(invokes).toEqual([[DESKTOP_IPC.runtimeIdentity]])
  expect(api.protocolVersion).toBe(1)
  expect(api.requireAccess).toBe(true)
  expect(typeof api.extensionSetup.install).toBe('function')
  expect(typeof api.updates.status).toBe('function')
  expect(typeof api.keyboard.subscribe).toBe('function')
  const exposure = ast.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && node.expression.expression.getText(ast) === 'contextBridge.exposeInMainWorld'
    && node.expression.arguments[0]?.getText(ast) === "'dshDesktop'")!
  for (const [protocol, hostname, isMainFrame, allowed] of [['dsh-app:', 'app', true, true], ['https:', 'app', true, false], ['dsh-app:', 'other', true, false], ['dsh-app:', 'app', false, false]] as const) {
    const exposed: unknown[] = []
    runInNewContext(b.compile(exposure.getText(ast)), {
      contextBridge: { exposeInMainWorld: (_name: string, value: unknown) => { exposed.push(value) } },
      location: { protocol, hostname }, process: { isMainFrame }, SCHEME: 'dsh-app', createProductApi: () => api,
    })
    const [actual] = exposed
    expect(typeof actual === 'object' && actual !== null && 'runtimeIdentity' in actual && actual.runtimeIdentity !== undefined).toBe(allowed)
  }
})

it('R67 runtime identity: reads two different actual bundles and projects no other metadata', async () => {
  for (const [number, id] of [['91.2', 'release-alpha-full-identity'], ['92.7', 'release-beta-' + 'b'.repeat(180)]]) {
    const { resourcesRoot, entryRoot } = identityBundle(number!, id!)
    const b = await shellIdentityBoundary(resourcesRoot)
    expect(b.resources.entryRoot).toBe(entryRoot)
    expect(b.resources.node).toBe(join(resourcesRoot, 'runtime/primary-runtime/dependencies/node/bin/node'))
    expect(b.resources.pnpm).toBe(join(resourcesRoot, 'runtime/primary-runtime/dependencies/pnpm/bin/pnpm.mjs'))
    expect(await b.handler(b.event)).toEqual({ status: 'recorded', buildNumber: number, buildId: id })
    expect(b.reads).toEqual([join(entryRoot, 'desktop-runtime.json'), join(resourcesRoot, 'release-info.json')])
    expect(b.effects).toEqual([])
  }
})

it('R67 runtime identity: missing fields never become the core version or another bundle number', async () => {
  const { resourcesRoot, entryRoot } = identityBundle('91.2', 'release-alpha-full-identity')
  const b = await shellIdentityBoundary(resourcesRoot)
  for (const release of [{ buildId: 'release-alpha-full-identity', employee_version: '9.9.9' }, { buildNumber: '91.2' }]) {
    put(resourcesRoot, 'release-info.json', JSON.stringify(release))
    expect(await b.handler(b.event)).toEqual({ status: 'incomplete', buildNumber: null, buildId: 'release-alpha-full-identity' })
  }
  const { execution: _execution, ...descriptor } = readDesktopRuntime(entryRoot, true)
  put(entryRoot, 'desktop-runtime.json', JSON.stringify(descriptor))
  expect(await b.handler(b.event)).toEqual({ status: 'incomplete', buildNumber: null, buildId: null })
})

it('R67 runtime identity: mismatched, malformed and absent metadata stay explicit', async () => {
  const { resourcesRoot, entryRoot } = identityBundle('91.2', 'release-alpha-full-identity')
  const b = await shellIdentityBoundary(resourcesRoot)
  put(resourcesRoot, 'release-info.json', JSON.stringify({ buildNumber: '91.2', buildId: 'different-bundle' }))
  expect(await b.handler(b.event)).toEqual({ status: 'mismatch', buildNumber: null, buildId: 'release-alpha-full-identity' })
  for (const text of ['{broken', '[]', JSON.stringify({ buildNumber: 'x'.repeat(65), buildId: 'release-alpha-full-identity' }), JSON.stringify({ buildNumber: '91.2', buildId: 'bad\nidentity' })]) {
    put(resourcesRoot, 'release-info.json', text)
    expect(await b.handler(b.event)).toEqual({ status: 'unavailable', buildNumber: null, buildId: 'release-alpha-full-identity' })
  }
  rmSync(join(resourcesRoot, 'release-info.json'))
  expect(await b.handler(b.event)).toEqual({ status: 'unavailable', buildNumber: null, buildId: 'release-alpha-full-identity' })
  const descriptor = readDesktopRuntime(entryRoot, true)
  for (const execution of [{ ...descriptor.execution, skillSetSha256: '0'.repeat(64) }, { ...descriptor.execution, buildId: 'x'.repeat(513) }]) {
    put(entryRoot, 'desktop-runtime.json', JSON.stringify({ ...descriptor, execution }))
    expect(await b.handler(b.event)).toEqual({ status: 'unavailable', buildNumber: null, buildId: null })
  }
  put(entryRoot, 'desktop-runtime.json', '{broken')
  expect(await b.handler(b.event)).toEqual({ status: 'unavailable', buildNumber: null, buildId: null })
})

it('R67 runtime identity: rejects foreign origins, windows, subframes and arguments before any reads', async () => {
  const { resourcesRoot } = identityBundle('91.2', 'release-alpha-full-identity')
  const b = await shellIdentityBoundary(resourcesRoot)
  for (const event of [
    { ...b.event, senderFrame: null }, { ...b.event, senderFrame: { url: 'https://example.invalid/' } },
    { ...b.event, senderFrame: { url: 'dsh-app://other/' } }, { ...b.event, sender: {} },
    { ...b.event, senderFrame: { url: 'dsh-app://app/' } },
  ]) await expect(b.handler(event)).rejects.toThrow()
  for (const args of [['another-root'], [undefined], [{}]]) await expect(b.handler(b.event, ...args)).rejects.toThrow(/arguments/u)
  b.mainWindow.isDestroyed = () => true
  await expect(b.handler(b.event)).rejects.toThrow()
  expect(b.reads).toEqual([])
  expect(b.effects).toEqual([])
})

it('R67 runtime identity: rechecks the owning frame before returning an asynchronous read', async () => {
  const { resourcesRoot } = identityBundle('91.2', 'release-alpha-full-identity')
  const b = await shellIdentityBoundary(resourcesRoot)
  const pending = b.handler(b.event)
  b.event.senderFrame = { url: 'dsh-app://app/' }
  await expect(pending).rejects.toThrow(/unowned renderer/u)
})

