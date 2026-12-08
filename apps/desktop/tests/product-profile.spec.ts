import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { load } from 'js-yaml'
import { resolveDesktopPaths } from '../src/paths.ts'
import { DesktopProjectManager } from '../src/project-manager.ts'
import { prepareDesktopProductProfile } from '../src/product-profile.ts'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { composeEntries, readProfilePatches, type Profile, type ProfileContext } from '@deepseek-ai/dsh-app-boot'

// Real product bytes adopted from the R71 bundle: the in-code pins in product-profile.ts
// (WORKSPACE_RESOURCES sha256) match these files, so the happy path runs without any mock.
const FIXTURE = join(__dirname, 'fixtures', 'product-profile')

const roots: string[] = []
function temporaryRoot(): string {
  // directoryChain rejects symlink ancestors; macOS /var is one, so anchor at the real path.
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-desktop-product-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Assemble the product runtime layout in a private temporary root from the real fixture bytes. */
function productLayout(): {
  profileDir: string
  paths: { resourcesRoot: string; entryRoot: string; dshHome: string; workspaceRoot: string }
} {
  const root = temporaryRoot()
  const resourcesRoot = join(root, 'resources')
  cpSync(FIXTURE, resourcesRoot, { recursive: true })
  const helper = 'app/agent-host/lib/profile-paths.mjs'
  const entryRoot = join(resourcesRoot, 'baishang-entry')
  mkdirSync(join(entryRoot, 'app/agent-host/lib'), { recursive: true })
  cpSync(join(__dirname, '../../..', helper), join(entryRoot, helper))
  const browser = 'browser-use/browser-use'
  const scope = join(entryRoot, 'core/node_modules/@deepseek-ai')
  const browserRoot = join(scope, 'dsh-browser-use')
  mkdirSync(join(browserRoot, 'lib'), { recursive: true })
  for (const file of ['package.json', 'lib/index.js']) {
    cpSync(join(__dirname, '../../../packages', browser, file), join(browserRoot, file))
  }
  const cordisRoot = join(__dirname, '../../../vendor/cordis')
  symlinkSync(cordisRoot, join(entryRoot, 'core/node_modules/@deepseek-ai/cordis'), 'junction')
  const dataRoot = join(root, 'user-data')
  const dshHome = join(dataRoot, 'harness')
  const workspaceRoot = join(dataRoot, 'workspace')
  mkdirSync(join(dshHome, 'profiles', 'desktop'), { recursive: true, mode: 0o700 })
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 })
  return {
    profileDir: join(dshHome, 'profiles', 'desktop'),
    paths: { resourcesRoot, entryRoot: join(resourcesRoot, 'baishang-entry'), dshHome, workspaceRoot },
  }
}

describe('desktop product profile preparation', () => {
  it('rejects a non-callable path filler before writing a product patch', async () => {
    const { profileDir, paths } = productLayout()
    writeFileSync(join(paths.entryRoot, 'app/agent-host/lib/profile-paths.mjs'), 'export const fillProfilePlaceholders = null')
    await expect(prepareDesktopProductProfile(profileDir, paths)).rejects.toThrow('packaged profile path export is unavailable')
    expect(existsSync(join(profileDir, 'baishang-product.patch.yml'))).toBe(false)
  })

  it('applies the real materials registration before saved preferences while keeping product policy last', async () => {
    const { profileDir, paths } = productLayout()
    cpSync(join(__dirname, '../resources/profile-templates/profile-cordis.patch.yml'),
      join(paths.resourcesRoot, 'profile-templates/profile-cordis.patch.yml'))
    const name = pathToFileURL(join(paths.entryRoot, 'app/input/packages/dsh-local-materials-settings/lib/index.js')).href
    const user = `- id: baishang-local-materials-settings\n  name: ${JSON.stringify(name)}\n  config:\n    memoryOnly: false\n    defaultRoot: /Users/andy/Documents/视频素材\n`
    writeFileSync(join(profileDir, 'cordis.patch.yml'), user)
    await prepareDesktopProductProfile(profileDir, paths)
    const defaultsPath = join(profileDir, 'baishang-product-defaults.patch.yml')
    const defaults = (existsSync(defaultsPath) ? load(readFileSync(defaultsPath, 'utf8')) : []) as ProfileContext['overlays']
    const overlays = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')) as ProfileContext['overlays']
    const profile: Profile = {
      name: 'desktop', dir: profileDir, patchPath: join(profileDir, 'cordis.patch.yml'),
      layers: [], patches: load(user) as Profile['patches'], skippedBundles: [],
    }
    const context = {
      name: 'desktop', dir: profileDir, patchPath: join(profileDir, 'cordis.patch.yml'),
      installAnchor: join(profileDir, 'package.json'), cwd: paths.workspaceRoot, home: paths.dshHome,
      startedBundles: [], defaults, overlays, telemetryDisabledEnv: undefined,
    }
    const materials = composeEntries([readProfilePatches('test', context, profile)])
      .filter(row => row.id === 'baishang-local-materials-settings')
    expect(materials).toHaveLength(1)
    expect(materials[0]?.name).toBe(name)
    expect(materials[0]?.config).toEqual({ memoryOnly: false, defaultRoot: '/Users/andy/Documents/视频素材' })
    expect(JSON.stringify(defaults)).not.toContain('membership')
    expect(JSON.stringify(overlays)).not.toContain('baishang-local-materials-settings')
    expect(JSON.stringify(overlays)).toContain('membership')
    for (const [id, directory] of [
      ['video-settings', 'settings/video-settings'],
      ['ui-settings-video', 'client/ui-settings-video'],
    ] as const) {
      const rows = composeEntries([readProfilePatches('test', context, profile)])
      expect(rows.filter(row => row.id === id).map(row => row.name)).toEqual([
        join(paths.resourcesRoot, 'baishang-entry', 'core', 'packages', directory, 'lib/index.js'),
      ])
    }
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(user)
    expect(lstatSync(join(profileDir, 'baishang-product-defaults.patch.yml')).mode & 0o777).toBe(0o600)
    // A later user edit remains effective after another normal profile preparation.
    const edited = user.replace('/Users/andy/Documents/视频素材', '/Users/andy/Documents/素材2')
    writeFileSync(join(profileDir, 'cordis.patch.yml'), edited)
    await prepareDesktopProductProfile(profileDir, paths)
    const rows = composeEntries([readProfilePatches('test', context, { ...profile, patches: load(edited) as Profile['patches'] })])
    expect(rows.find(row => row.id === 'baishang-local-materials-settings')?.config)
      .toMatchObject({ defaultRoot: '/Users/andy/Documents/素材2' })
  })

  it('materializes the fixed product layer from real bundle bytes with private modes', async () => {
    const { profileDir, paths } = productLayout()
    await expect(prepareDesktopProductProfile(profileDir, paths)).resolves.toBeUndefined()

    for (const name of ['package.json', 'cordis.yml', 'pnpm-workspace.yaml', 'cordis.patch.yml', 'baishang-product.patch.yml']) {
      const stat = lstatSync(join(profileDir, name))
      expect(stat.isFile() && (stat.mode & 0o777) === 0o600, name).toBe(true)
    }
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe('[]\n')

    const patch: unknown = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8'))
    expect(Array.isArray(patch)).toBe(true)
    const serialized = JSON.stringify(patch)
    expect(serialized).not.toMatch(/\{\{(?:appResources|userData|workspace|skillsRoot)\}\}/)
    expect(serialized).toContain(JSON.stringify(paths.workspaceRoot).slice(1, -1))

    // Fixed public resources arrive byte-identical to the in-code pins.
    expect(sha256(join(paths.workspaceRoot, 'config/contracts/video-generation-policy.v1.json')))
      .toBe('6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349')
    expect(sha256(join(paths.workspaceRoot, 'config/contracts/video-generation-policy.v1.lock.json')))
      .toBe('c1a3782abcf8babad87e8a95be8e00aed756a79c98d03a069036d828aee51cf3')
    expect(sha256(join(paths.workspaceRoot, '.dsh/skills/ark-seedance-video-generation/references/official-doc-index.json')))
      .toBe('011ba1029a4291f03e5b5eef91be0ffe1b75d6a693e71184b5c1e367750ef323')
    for (const name of ['materials', 'media-output']) {
      const stat = lstatSync(join(paths.workspaceRoot, name))
      expect(stat.isDirectory() && (stat.mode & 0o777) === 0o700, name).toBe(true)
    }
  })

  it('renders the new-media persona with only registered model variables', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths)
    const patch = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')) as {
      insert?: {
        id?: string
        config?: { plugins?: { id?: string; config?: { prefix?: string } }[] }
      }[]
    }[]
    const preset = patch.flatMap(row => row.insert ?? []).find(row => row.id === 'preset-new-media')
    const prefix = preset?.config?.plugins?.find(plugin => plugin.id === 'persona')?.config?.prefix
    if (typeof prefix !== 'string') throw new Error('new-media persona prefix is missing')
    expect(prefix).toContain('{{model}}')
    expect(prefix).not.toContain('{{cwd}}')
    const rendered = renderPrompt({
      sections: [{ name: 'deployment:persona-prefix', text: prefix }],
      contexts: [],
      variables: { provider: 'deepseek-official', model: 'deepseek-flash' },
      tools: [],
    })
    expect(rendered).toContain('当前模型配置为 deepseek-flash；')
    expect(rendered).toContain('默认托管根为 $BAISHANG_WORKSPACE')
    expect(rendered).toContain('当前会话执行目录以 working-directory:current 上下文为准')

    const productPath = join(profileDir, 'baishang-product.patch.yml')
    const legacy = readFileSync(productPath, 'utf8').replace('当前模型配置为 {{model}}；', '当前模型配置为 {{model}}，工作目录为 {{cwd}}；')
    writeFileSync(productPath, legacy, { mode: 0o600 })
    await prepareDesktopProductProfile(profileDir, paths)
    expect(readFileSync(productPath, 'utf8')).not.toContain('{{cwd}}')
    expect(readFileSync(productPath, 'utf8')).toContain('当前模型配置为 {{model}}；')
  })

  it('loads the built-in browser registry from the packaged runtime instead of profile dependencies', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths)
    const patch = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')) as Record<string, unknown>[]
    const browser = patch.flatMap(row => Array.isArray(row.insert) ? row.insert as Record<string, unknown>[] : [])
      .find(row => row.id === 'browser-use')
    const expected = realpathSync.native(join(paths.entryRoot, 'core/node_modules/@deepseek-ai/dsh-browser-use/lib/index.js'))
    expect(browser?.name).toBe(expected)
    if (typeof browser?.name !== 'string') throw new Error('browser registry entry has no module URL')
    const { default: plugin } = await import(browser.name) as { default: { name: string } }
    expect(plugin.name).toBe('BrowserUseRegistry')
    expect(JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))).toHaveProperty('dependencies', {})
  })

  it.skipIf(process.platform !== 'darwin')('uses one native package spelling across case aliases', async () => {
    const { profileDir, paths } = productLayout()
    const alias = (path: string) => path.replace('dsh-desktop-product-', 'DSH-desktop-product-')
    if (lstatSync(alias(paths.entryRoot), { throwIfNoEntry: false }) === undefined) return
    await prepareDesktopProductProfile(
      profileDir,
      { ...paths, resourcesRoot: alias(paths.resourcesRoot), entryRoot: alias(paths.entryRoot) },
    )
    const patch = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')) as Record<string, unknown>[]
    const browser = patch.flatMap(row => Array.isArray(row.insert) ? row.insert as Record<string, unknown>[] : [])
      .find(row => row.id === 'browser-use')
    expect(browser?.name).toBe(realpathSync.native(join(paths.entryRoot, 'core/node_modules/@deepseek-ai/dsh-browser-use/lib/index.js')))
    expect(browser?.name).not.toContain('DSH-desktop-product-')
  })

  it('keeps user-authored profile files on repeat preparation and refreshes the product layer', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths)
    writeFileSync(join(profileDir, 'cordis.patch.yml'), '# user patch\n[]\n', { mode: 0o600 })
    await expect(prepareDesktopProductProfile(profileDir, paths)).resolves.toBeUndefined()
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe('# user patch\n[]\n')
    expect(lstatSync(join(profileDir, 'baishang-product.patch.yml')).isFile()).toBe(true)
  })

  it('migrates only the known duplicate legacy materials URL and remains idempotent', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths)
    const current = pathToFileURL(join(paths.entryRoot, 'app/input/packages/dsh-local-materials-settings/lib/index.js')).href
    const original = `- id: baishang-local-materials-settings\n  name: "file:///Applications/%E7%99%BE%E5%95%86AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-local-materials-settings/lib/index.js"\n  config:\n    defaultRoot: /Users/andy/Documents/视频素材\n- id: baishang-local-materials-settings\n  name: ${JSON.stringify(current)}\n  config:\n    defaultRoot: /Users/andy/Documents/视频素材\n- id: agent-default-model\n  config:\n    provider: deepseek-official\n`
    writeFileSync(join(profileDir, 'cordis.patch.yml'), original, { mode: 0o600 })
    await prepareDesktopProductProfile(profileDir, paths)
    const migrated = load(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')) as Record<string, unknown>[]
    const materials = migrated.filter(row => row.id === 'baishang-local-materials-settings')
    expect(materials).toEqual([{ id: 'baishang-local-materials-settings', name: current, config: { defaultRoot: '/Users/andy/Documents/视频素材' } }])
    expect(migrated.find(row => row.id === 'agent-default-model')).toEqual({ id: 'agent-default-model', config: { provider: 'deepseek-official' } })
    const backup = join(profileDir, `cordis.patch.yml.bak-huizuo-${createHash('sha256').update(original).digest('hex').slice(0, 16)}`)
    expect(readFileSync(backup, 'utf8')).toBe(original)
    const once = readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    await prepareDesktopProductProfile(profileDir, paths)
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(once)
  })

  it('keeps long current material URLs on one valid YAML line', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths)
    const resourcesRoot = `${paths.resourcesRoot}-${'r'.repeat(240)}`
    cpSync(paths.resourcesRoot, resourcesRoot, { recursive: true })
    const longPaths = { ...paths, resourcesRoot, entryRoot: join(resourcesRoot, 'baishang-entry') }
    const longPackage = join(longPaths.entryRoot, 'app/input/packages/dsh-local-materials-settings/lib')
    mkdirSync(longPackage, { recursive: true })
    writeFileSync(join(longPackage, 'index.js'), 'export {}\n')
    const current = pathToFileURL(join(longPackage, 'index.js')).href
    const legacy = 'file:///Applications/%E7%99%BE%E5%95%86AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-local-materials-settings/lib/index.js'
    const original = `- id: baishang-local-materials-settings\n  name: ${JSON.stringify(legacy)}\n  config:\n    defaultRoot: /inert/materials\n- id: baishang-local-materials-settings\n  name: ${JSON.stringify(current)}\n  config:\n    defaultRoot: /inert/materials\n`
    writeFileSync(join(profileDir, 'cordis.patch.yml'), original, { mode: 0o600 })
    await prepareDesktopProductProfile(profileDir, longPaths)
    const migrated = load(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')) as Record<string, unknown>[]
    const materials = migrated.filter(row => row.id === 'baishang-local-materials-settings')
    expect(materials).toEqual([{ id: 'baishang-local-materials-settings', name: current, config: { defaultRoot: '/inert/materials' } }])
  })

  it('refuses conflicting legacy materials configuration without overwriting it', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths)
    const current = pathToFileURL(join(paths.entryRoot, 'app/input/packages/dsh-local-materials-settings/lib/index.js')).href
    const original = `- id: baishang-local-materials-settings\n  name: "file:///Applications/%E7%99%BE%E5%95%86AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-local-materials-settings/lib/index.js"\n  config:\n    defaultRoot: /first\n- id: baishang-local-materials-settings\n  name: ${JSON.stringify(current)}\n  config:\n    defaultRoot: /second\n`
    writeFileSync(join(profileDir, 'cordis.patch.yml'), original, { mode: 0o600 })
    await expect(prepareDesktopProductProfile(profileDir, paths)).rejects.toThrow('ambiguous local-materials user configuration')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(original)
    const backup = join(profileDir, `cordis.patch.yml.bak-huizuo-${createHash('sha256').update(original).digest('hex').slice(0, 16)}`)
    expect(lstatSync(backup, { throwIfNoEntry: false })).toBeUndefined()
  })

  it('appends the strict-local sandbox entries without enabling agents', async () => {
    const { profileDir, paths } = productLayout()
    await prepareDesktopProductProfile(profileDir, paths, 'strict-local')
    const patch = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')) as Record<string, unknown>[]
    expect(patch).toContainEqual({ id: 'schedule', disabled: true })
    expect(patch).toContainEqual({ id: 'time-context', disabled: true })
    const agentLoop = patch.filter(entry => entry.id === 'agent-loop')
    expect(agentLoop.length).toBeGreaterThan(0)
    for (const entry of agentLoop) {
      expect((entry.config as Record<string, unknown>).agents).toEqual([])
    }
  })

  it('rejects an unknown local acceptance mode before touching the filesystem', async () => {
    const { profileDir, paths } = productLayout()
    await expect(prepareDesktopProductProfile(profileDir, paths, 'legacy' as 'normal'))
      .rejects.toThrow('desktop product: invalid local acceptance mode')
  })

  it('rejects runtime roots that do not match the product layout', async () => {
    const { paths } = productLayout()
    const elsewhere = join(temporaryRoot(), 'elsewhere')
    mkdirSync(elsewhere, { recursive: true, mode: 0o700 })
    await expect(prepareDesktopProductProfile(elsewhere, paths))
      .rejects.toThrow('desktop product: runtime roots do not match')
  })

  it('manager refuses incomplete product runtime paths instead of skipping the product layer', async () => {
    const root = temporaryRoot()
    const manager = new DesktopProjectManager(resolveDesktopPaths(join(root, '.dsh')), {
      dsh: join(root, 'dsh'), entryRoot: join(root, 'resources', 'baishang-entry'),
    })
    await expect(manager.disableAllPlugins()).rejects.toThrow('desktop product: runtime paths are incomplete')
    // The profile lock is released after the refusal.
    expect(lstatSync(join(root, '.dsh', 'profiles', 'desktop', 'lock'), { throwIfNoEntry: false })).toBeUndefined()
  })

  it('manager without product paths keeps the legacy sanitize-only behavior', async () => {
    const root = temporaryRoot()
    const manager = new DesktopProjectManager(resolveDesktopPaths(join(root, '.dsh')), { dsh: join(root, 'dsh') })
    await expect(manager.disableAllPlugins()).resolves.toBeUndefined()
    expect(lstatSync(join(root, '.dsh', 'profiles', 'desktop', 'baishang-product.patch.yml'), { throwIfNoEntry: false }))
      .toBeUndefined()
  })
})


it('R37 loads the original-generation postprocess route into the effective employee prompt on profile refresh', async () => {
  const { profileDir, paths } = productLayout()
  const user = '- insert:\n    - id: user-preference\n      name: example-user-plugin\n      config:\n        retained: true\n'
  writeFileSync(join(profileDir, 'cordis.patch.yml'), user)
  const effectivePrompt = () => {
    const defaults = load(readFileSync(join(profileDir, 'baishang-product-defaults.patch.yml'), 'utf8')) as ProfileContext['overlays']
    const overlays = load(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')) as ProfileContext['overlays']
    const profile: Profile = { name: 'desktop', dir: profileDir, patchPath: join(profileDir, 'cordis.patch.yml'), layers: [], patches: load(user) as Profile['patches'], skippedBundles: [] }
    const context = { name: 'desktop', dir: profileDir, patchPath: join(profileDir, 'cordis.patch.yml'), installAnchor: join(profileDir, 'package.json'), cwd: paths.workspaceRoot, home: paths.dshHome, startedBundles: [], defaults, overlays, telemetryDisabledEnv: undefined }
    const rows = composeEntries([readProfilePatches('test', context, profile)])
    expect(rows.find(row => row.id === 'user-preference')?.config).toEqual({ retained: true })
    const preset = rows.find(row => row.id === 'preset-new-media') as { config?: { plugins?: { id?: string; config?: { prefix?: string; customSkillDirs?: string[] } }[] } } | undefined
    const plugins = preset?.config?.plugins ?? []
    const prefix = plugins.find(row => row.id === 'persona')?.config?.prefix
    if (typeof prefix !== 'string') throw new Error('effective employee persona is missing')
    expect(plugins.find(row => row.id === 'skill-filesystem')?.config?.customSkillDirs).toEqual([join(paths.entryRoot, 'app/input/preset/skills')])
    return renderPrompt({ sections: [{ name: 'deployment:persona-prefix', text: prefix }], contexts: [], variables: { provider: 'fixture', model: 'fixture' }, tools: [] })
  }
  await prepareDesktopProductProfile(profileDir, paths)
  expect(effectivePrompt()).not.toContain('取回原生成任务并承接已有后期')
  const source = process.env.R37_TEMPLATE_ROOT ?? process.env.R37_TREE
  cpSync(source ? join(source, 'apps/desktop/resources/profile-templates/profile-cordis.patch.yml') : join(__dirname, '../resources/profile-templates/profile-cordis.patch.yml'), join(paths.resourcesRoot, 'profile-templates/profile-cordis.patch.yml'))
  await prepareDesktopProductProfile(profileDir, paths)
  const prompt = effectivePrompt()
  expect(prompt).toContain('通过 seedance_generate 取回原生成任务并承接已有后期')
  expect(prompt).toContain('取得原选段上下文后再用 produce_video 的计划续作')
  expect(prompt).toContain('已完成作品的后续封面修订用 produce_video')
  expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(user)
  const retained = readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')
  await prepareDesktopProductProfile(profileDir, paths)
  expect(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')).toBe(retained)
})
