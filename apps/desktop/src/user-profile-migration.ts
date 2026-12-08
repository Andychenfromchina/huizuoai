/** Precise, idempotent migration and canonicalization of the local-materials App URL. */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { load } from 'js-yaml'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const ID = 'baishang-local-materials-settings'
const LEGACY = 'file:///Applications/%E7%99%BE%E5%95%86AI.app/Contents/Resources/baishang-entry/app/input/packages/dsh-local-materials-settings/lib/index.js'
const ROW = /^- /u

interface Row {
  id?: unknown
  name?: unknown
  config?: unknown
}

function isLocalMaterialsRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && 'id' in value && value.id === ID
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function sameFile(before: NonNullable<ReturnType<typeof lstatSync>>, after: NonNullable<ReturnType<typeof lstatSync>>): boolean {
  return after.isFile() && !after.isSymbolicLink() && before.dev === after.dev && before.ino === after.ino
    && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs
}

/** Recognize another file URL spelling only when it resolves to the same current module. */
function sameCurrentModule(name: unknown, current: string): boolean {
  if (name === current) return true
  if (typeof name !== 'string') return false
  try {
    return realpathSync.native(fileURLToPath(name)) === realpathSync.native(fileURLToPath(current))
  } catch (_unavailableOrNonFileURL) {
    return false
  }
}

/**
 * Remove only a byte-known obsolete duplicate or rebind its unique old URL.
 * Canonicalize equivalent current URLs so the Loader's exact name guard matches.
 * A conflicting custom configuration is never selected or overwritten.
 */
export async function migrateLegacyLocalMaterialsUserPatch(profileDir: string, entryRoot: string): Promise<void> {
  const path = join(profileDir, 'cordis.patch.yml')
  const before = lstatSync(path)
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('desktop product: user patch is not regular')
  const original = readFileSync(path, 'utf8')
  if (!sameFile(before, lstatSync(path))) throw new Error('desktop product: user patch changed while reading')
  const parsed: unknown = load(original)
  if (parsed === undefined || parsed === null) return
  if (!Array.isArray(parsed)) throw new Error('desktop product: user patch must be an array')
  const current = pathToFileURL(join(entryRoot, 'app/input/packages/dsh-local-materials-settings/lib/index.js')).href
  const rows = parsed.filter(isLocalMaterialsRow)
  const currentRows = rows.filter(row => sameCurrentModule(row.name, current))
  const aliasRows = currentRows.filter(row => row.name !== current)
  const legacyRows = rows.filter(row => row.name === LEGACY)
  if (legacyRows.length === 0 && aliasRows.length === 0) return
  if (currentRows.length > 1 || currentRows.length === 0 && legacyRows.length !== 1
    || legacyRows.some(row => currentRows.length > 0
      && currentRows.some(candidate => !same(row.config, candidate.config)))) {
    throw new Error('desktop product: ambiguous local-materials user configuration')
  }

  const lines = original.split(/(?<=\n)/u)
  const starts = lines.flatMap((line, index) => ROW.test(line.replace(/\r?\n$/u, '')) ? [index] : [])
  const next = [...starts.slice(1), lines.length]
  const legacyIndexes = starts.filter((index) => {
    const value: unknown = load(lines.slice(index, next[starts.indexOf(index)]).join(''))
    return Array.isArray(value) && value.length === 1
      && isLocalMaterialsRow(value[0]) && value[0].name === LEGACY
  })
  const aliasIndexes = starts.filter((index) => {
    const value: unknown = load(lines.slice(index, next[starts.indexOf(index)]).join(''))
    return Array.isArray(value) && value.length === 1 && aliasRows.some(row => same(row, value[0]))
  })
  if (legacyIndexes.length !== legacyRows.length || aliasIndexes.length !== aliasRows.length) {
    throw new Error('desktop product: unsupported local-materials patch layout')
  }
  const obsolete = new Set(currentRows.length > 0 ? legacyIndexes : [])
  const rebound = new Set([...aliasIndexes, ...(currentRows.length === 0 ? legacyIndexes : [])])
  const migrated = lines.flatMap((line, index) => {
    const start = starts.findLast(start => start <= index)
    if (start !== undefined && obsolete.has(start)) return []
    return start !== undefined && rebound.has(start) && /^  name:/u.test(line)
      ? [`  name: ${JSON.stringify(current)}\n`] : [line]
  }).join('')
  if (migrated === original) throw new Error('desktop product: unsupported local-materials patch layout')
  const migratedRows: unknown = load(migrated)
  if (!Array.isArray(migratedRows)) throw new Error('desktop product: migrated user patch is invalid')
  const resulting = migratedRows.filter(isLocalMaterialsRow)
  if (resulting.some(row => row.name !== current)
    || resulting.length !== (currentRows.length > 0 ? currentRows.length : 1)) {
    throw new Error('desktop product: migrated local-materials entries differ')
  }
  const digest = createHash('sha256').update(original).digest('hex')
  const backup = join(profileDir, `cordis.patch.yml.bak-huizuo-${digest.slice(0, 16)}`)
  try {
    writeFileSync(backup, original, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(backup, 'utf8') !== original) throw error
  }
  if (!sameFile(before, lstatSync(path))) throw new Error('desktop product: user patch changed before migration')
  await writeFileAtomic(path, migrated, { mode: before.mode & 0o777 })
}
