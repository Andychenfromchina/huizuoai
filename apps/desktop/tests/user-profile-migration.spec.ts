import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { load } from 'js-yaml'
import { composeEntries } from '@deepseek-ai/dsh-app-boot'
import { migrateLegacyLocalMaterialsUserPatch } from '../src/user-profile-migration.ts'

// Only filesystem IO is replaced. The production migration and YAML parser run unchanged.
const io = vi.hoisted(() => ({
  files: new Map<string, string>(), writes: [] as string[], symlink: false,
  stats: 0, changeAt: 0, backupConflict: false,
}))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  lstatSync: vi.fn((path: string) => {
    io.stats += 1
    return { dev: 1, ino: 2, size: io.files.get(path)?.length ?? 0,
      mtimeMs: io.changeAt === io.stats ? 2 : 1, ctimeMs: 1, mode: 0o100600,
      isFile: () => true, isSymbolicLink: () => io.symlink }
  }),
  readFileSync: vi.fn((path: string) => {
    if (!io.files.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    return io.files.get(path)
  }),
  realpathSync: { native: vi.fn((path: string) => path) },
  writeFileSync: vi.fn((path: string, content: string, options: { mode: number; flag: string }) => {
    expect(options).toEqual({ mode: 0o600, flag: 'wx' })
    if (io.backupConflict) {
      io.files.set(path, 'unrelated backup')
      throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    }
    if (io.files.has(path)) throw Object.assign(new Error('exists'), { code: 'EEXIST' })
    io.files.set(path, content); io.writes.push(path)
  }),
}))
vi.mock('@deepseek-ai/dsh-atomic-write', () => ({
  writeFileAtomic: vi.fn(async (path: string, content: string, options: { mode: number }) => {
    expect(options).toEqual({ mode: 0o600 })
    io.files.set(path, content); io.writes.push(path)
  }),
}))
const PROFILE = '/inert/profile'
const ENTRY = '/inert/汇作AI.app/Contents/Resources/baishang-entry'
const PATH = join(PROFILE, 'cordis.patch.yml')
const LEGACY = 'file:///Applications/%E7%99%BE%E5%95%86AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-local-materials-settings/lib/index.js'
const CURRENT = pathToFileURL(join(ENTRY, 'app/input/packages/dsh-local-materials-settings/lib/index.js')).href
const row = (name: string, root = '/inert/materials') => `- id: baishang-local-materials-settings\n  name: ${JSON.stringify(name)}\n  config:\n    defaultRoot: ${root}\n`
const other = '- id: agent-default-model\n  config:\n    provider: deepseek-official\n'
function seed(original: string): void { io.files.set(PATH, original) }
async function migrate(original: string): Promise<string> {
  seed(original)
  await migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)
  const result = io.files.get(PATH)
  if (result === undefined) throw new Error('migration lost user patch')
  return result
}
function checkBackup(original: string): void {
  const digest = createHash('sha256').update(original).digest('hex').slice(0, 16)
  const backup = join(PROFILE, `cordis.patch.yml.bak-huizuo-${digest}`)
  expect(io.files.get(backup)).toBe(original)
  expect(io.writes).toEqual([backup, PATH])
}
beforeEach(() => {
  io.files.clear(); io.writes.length = 0; io.symlink = false
  io.stats = 0; io.changeAt = 0; io.backupConflict = false
})
describe('legacy materials migration through production function', () => {
  it.each([false, true])('canonicalizes an equivalent file URL before real profile composition (legacy=%s)', async (withLegacy) => {
    const alias = CURRENT.replace(/%[0-9A-F]{2}/g, value => value.toLowerCase())
    const original = '# keep user notes\n' + (withLegacy ? row(LEGACY) : '') + row(alias) + other
    const migrated = await migrate(original)
    const patches = load(migrated) as Parameters<typeof composeEntries>[0][number]
    const warnings: string[] = []
    const entries = composeEntries([[{ insert: [{
      id: 'baishang-local-materials-settings', name: CURRENT, config: { memoryOnly: false },
    }, { id: 'agent-default-model', name: '@deepseek-ai/dsh-agent-default-model' }] }], patches], warning => warnings.push(warning))
    expect(entries.find(entry => entry.id === 'baishang-local-materials-settings')?.config)
      .toEqual({ defaultRoot: '/inert/materials' })
    expect(warnings).toEqual([])
    expect(migrated).toBe('# keep user notes\n' + row(CURRENT) + other)
    checkBackup(original)
    await migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)
    checkBackup(original)
  })
  it('leaves a different file URL and its explicit configuration untouched', async () => {
    const original = row('file:///somewhere/else/index.js', '/user-choice')
    expect(await migrate(original)).toBe(original)
    expect(io.writes).toEqual([])
  })
  it('does not choose between conflicting equivalent current file URLs', async () => {
    const alias = CURRENT.replace(/%[0-9A-F]{2}/g, value => value.toLowerCase())
    const original = row(CURRENT, '/choice-one') + row(alias, '/choice-two')
    seed(original)
    await expect(migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)).rejects.toThrow('ambiguous')
    expect(io.files.get(PATH)).toBe(original)
    expect(io.writes).toEqual([])
  })
  it('keeps the existing legacy-first behavior and unrelated following entry', async () => {
    const original = row(LEGACY) + row(CURRENT) + other
    expect(await migrate(original)).toBe(row(CURRENT) + other)
    checkBackup(original)
  })
  it('removes the obsolete entry when the current entry comes first', async () => {
    const original = row(CURRENT) + row(LEGACY)
    expect(await migrate(original)).toBe(row(CURRENT))
    checkBackup(original)
    await migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)
    checkBackup(original)
  })
  it('replaces a lone legacy entry after leading comments without dropping them', async () => {
    const prefix = '# keep user notes\n\n'
    const original = prefix + row(LEGACY)
    expect(await migrate(original)).toBe(prefix + row(CURRENT))
    checkBackup(original)
  })
  it('preserves unrelated entries before, between and after material entries', async () => {
    const unrelated = '- id: unknown-user-plugin\n  config:\n    enabled: false\n'
    const original = other + row(CURRENT) + unrelated + row(LEGACY) + other
    expect(await migrate(original)).toBe(other + row(CURRENT) + unrelated + other)
    checkBackup(original)
  })
  it('removes multiple identical legacy entries without removing another plugin', async () => {
    const original = row(LEGACY) + other + row(CURRENT) + row(LEGACY)
    expect(await migrate(original)).toBe(other + row(CURRENT))
    checkBackup(original)
  })
  it.each([
    `- name: ${JSON.stringify(LEGACY)}\n  id: baishang-local-materials-settings\n`,
    `- {id: baishang-local-materials-settings, name: ${JSON.stringify(LEGACY)}}\n`,
  ])('refuses unsupported legacy layout without reporting a successful migration: %s', async (original) => {
    seed(original)
    await expect(migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)).rejects.toThrow('unsupported local-materials patch layout')
    expect(io.files.get(PATH)).toBe(original); expect(io.writes).toEqual([])
  })
  it('preserves another plugin even when its URL equals the legacy URL', async () => {
    const unrelated = row(LEGACY).replace('id: baishang-local-materials-settings', 'id: user-authored-plugin')
    const original = row(CURRENT) + unrelated + row(LEGACY)
    expect(await migrate(original)).toBe(row(CURRENT) + unrelated)
    checkBackup(original)
  })
  it('keeps configuration conflicts intact and writes no backup', async () => {
    const original = row(CURRENT, '/current') + row(LEGACY, '/different')
    seed(original)
    await expect(migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)).rejects.toThrow('ambiguous')
    expect(io.files.get(PATH)).toBe(original); expect(io.writes).toEqual([])
  })
  it('refuses a symlink without changing the user file', async () => {
    const original = row(LEGACY); seed(original); io.symlink = true
    await expect(migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)).rejects.toThrow('not regular')
    expect(io.files.get(PATH)).toBe(original); expect(io.writes).toEqual([])
  })
  it('refuses a change before commit and retains the original backup', async () => {
    const original = row(LEGACY); seed(original); io.changeAt = 3
    await expect(migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)).rejects.toThrow('changed before migration')
    expect(io.files.get(PATH)).toBe(original)
    expect(io.writes).toHaveLength(1); expect(io.writes[0]).toContain('.bak-huizuo-')
  })
  it('does not overwrite a conflicting backup', async () => {
    const original = row(LEGACY); seed(original); io.backupConflict = true
    await expect(migrateLegacyLocalMaterialsUserPatch(PROFILE, ENTRY)).rejects.toThrow('exists')
    expect(io.files.get(PATH)).toBe(original); expect(io.writes).toEqual([])
  })
  it('preserves no-legacy patches byte for byte', async () => {
    const original = '# user notes\n' + other + row(CURRENT)
    expect(await migrate(original)).toBe(original); expect(io.writes).toEqual([])
  })
  it('keeps a long migrated URL valid without a folded scalar', async () => {
    const longEntry = ENTRY + '/'.repeat(1) + 'r'.repeat(240)
    const original = row(LEGACY); seed(original)
    await migrateLegacyLocalMaterialsUserPatch(PROFILE, longEntry)
    expect(load(io.files.get(PATH) ?? '')).toEqual([{
      id: 'baishang-local-materials-settings',
      name: pathToFileURL(join(longEntry, 'app/input/packages/dsh-local-materials-settings/lib/index.js')).href,
      config: { defaultRoot: '/inert/materials' },
    }])
    checkBackup(original)
  })
})
