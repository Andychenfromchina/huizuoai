/** Published product skill revisions from the existing desktop runtime descriptor. */
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isSkillName, isSkillRevision, type SkillRevision } from '@deepseek-ai/dsh-skill'

interface RuntimeReference {
  path: string
  sha256: string
}

/** One descriptor row after its inventory and configured-root checks. */
export interface RuntimeSkill {
  name: string
  path: string
  root: string
  resolvedPath: string
  revision: SkillRevision
  references: RuntimeReference[]
}

/** Immutable descriptor subset retained for one provider lifecycle. */
export interface SkillRuntimeManifest {
  roots: ReadonlySet<string>
  skills: ReadonlyMap<string, RuntimeSkill>
  affectedNames: ReadonlyMap<string, readonly string[]>
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`skill runtime manifest: invalid ${label}`)
  return value as Record<string, unknown>
}

function entryPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\\') || value.includes('\0')
    || /^[a-z][a-z0-9+.-]*:/i.test(value) || isAbsolute(value)
    || value.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('skill runtime manifest: invalid entry-relative path')
  }
  return value
}

function within(root: string, path: string): boolean {
  const child = relative(root, path)
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/**
 * Read the immutable execution subset and bind its rows to configured product roots.
 * @param path - explicitly configured existing desktop-runtime.json path.
 * @param configuredRoots - explicit provider roots, without implicit user or project roots.
 * @returns verified revision metadata, or undefined for a legacy descriptor without execution.
 */
export async function readSkillRuntimeManifest(
  path: string, configuredRoots: readonly string[],
): Promise<SkillRuntimeManifest | undefined> {
  const descriptor = record(JSON.parse(await readFile(path, 'utf8')), 'descriptor')
  if (descriptor.execution === undefined) return undefined
  if (descriptor.schemaVersion !== 1 || !Array.isArray(descriptor.files)) throw new Error('skill runtime manifest: unsupported descriptor')
  const execution = record(descriptor.execution, 'execution')
  if (typeof execution.buildId !== 'string' || execution.buildId.trim() === ''
    || !Array.isArray(execution.skillRoots) || !Array.isArray(execution.skills)) {
    throw new Error('skill runtime manifest: invalid execution fields')
  }
  const entryRoot = dirname(resolve(path))
  const roots = new Set<string>()
  const resolvedRoots = new Map<string, string>()
  for (const value of execution.skillRoots) {
    const root = resolve(entryRoot, entryPath(value))
    if (!configuredRoots.some(configured => resolve(configured) === root)) throw new Error(`skill runtime manifest: unconfigured product root ${root}`)
    const resolvedRoot = await realpath(root)
    if (!within(await realpath(entryRoot), resolvedRoot)) throw new Error(`skill runtime manifest: product root escapes entry ${root}`)
    roots.add(root)
    resolvedRoots.set(root, resolvedRoot)
  }
  const inventory = new Map<string, Record<string, unknown>>()
  for (const value of descriptor.files) {
    const file = record(value, 'inventory row')
    const filePath = entryPath(file.path)
    if (inventory.has(filePath)) throw new Error(`skill runtime manifest: duplicate inventory path ${filePath}`)
    inventory.set(filePath, file)
  }
  const skills = new Map<string, RuntimeSkill>()
  const affectedNames = new Map<string, string[]>()
  const setRows: [string, string, string, string, string][] = []
  const affect = (filePath: string, name: string): void => {
    const names = affectedNames.get(filePath) ?? []
    if (!names.includes(name)) names.push(name)
    affectedNames.set(filePath, names)
  }
  for (const value of execution.skills) {
    const row = record(value, 'skill row')
    const rowPath = entryPath(row.path)
    const absolutePath = resolve(entryRoot, rowPath)
    const owner = [...resolvedRoots].find(([candidate]) => within(candidate, absolutePath))
    const revision = { bodySha256: row.bodySha256, referenceSetSha256: row.referenceSetSha256,
      buildId: execution.buildId, interfaceVersion: row.interfaceVersion }
    if (owner === undefined || typeof row.name !== 'string' || !isSkillName(row.name)
      || !isSkillRevision(revision) || revision.interfaceVersion !== '1' || !Array.isArray(row.references)) {
      throw new Error(`skill runtime manifest: invalid skill row ${rowPath}`)
    }
    const [root, resolvedRoot] = owner
    if (skills.has(absolutePath)) throw new Error(`skill runtime manifest: duplicate skill path ${rowPath}`)
    if (inventory.get(rowPath)?.sha256 !== revision.bodySha256) throw new Error(`skill runtime manifest: inventory mismatch ${rowPath}`)
    const resolvedPath = await realpath(absolutePath)
    if (!within(resolvedRoot, resolvedPath)) throw new Error(`skill runtime manifest: skill escapes product root ${rowPath}`)
    const references: RuntimeReference[] = []
    const pairs: [string, string][] = []
    const seen = new Set<string>()
    for (const item of row.references) {
      const reference = record(item, 'reference')
      const referencePath = entryPath(reference.path)
      const absoluteReference = resolve(entryRoot, referencePath)
      if (seen.has(referencePath) || typeof reference.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(reference.sha256)
        || !within(root, absoluteReference) || inventory.get(referencePath)?.sha256 !== reference.sha256) {
        throw new Error(`skill runtime manifest: invalid reference ${referencePath}`)
      }
      if (!within(resolvedRoot, await realpath(absoluteReference))) throw new Error(`skill runtime manifest: reference escapes product root ${referencePath}`)
      seen.add(referencePath)
      pairs.push([referencePath, reference.sha256])
      references.push({ path: absoluteReference, sha256: reference.sha256 })
      affect(absoluteReference, row.name)
    }
    pairs.sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)
    if (digest(pairs) !== revision.referenceSetSha256) throw new Error(`skill runtime manifest: reference digest mismatch ${rowPath}`)
    skills.set(absolutePath, { name: row.name, path: absolutePath, root: resolvedRoot, resolvedPath, revision, references })
    affect(absolutePath, row.name)
    affect(resolvedPath, row.name)
    setRows.push([rowPath, row.name, revision.bodySha256, revision.referenceSetSha256, revision.interfaceVersion])
  }
  setRows.sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)
  if (digest(setRows) !== execution.skillSetSha256) throw new Error('skill runtime manifest: skill-set digest mismatch')
  return { roots, skills, affectedNames }
}

/**
 * Verify bytes used for one loaded product instruction and its explicit references.
 * @param skill - inventory-bound descriptor row.
 * @param path - canonical path of the instruction bytes actually parsed.
 * @param bodySha256 - digest of those exact bytes, before text decoding.
 */
export async function verifyRuntimeSkill(skill: RuntimeSkill, path: string, bodySha256: string | undefined): Promise<void> {
  if (path !== skill.resolvedPath || bodySha256 !== skill.revision.bodySha256) throw new Error(`skill runtime manifest: instruction bytes changed ${skill.path}`)
  for (const reference of skill.references) {
    const resolvedPath = await realpath(reference.path)
    if (!within(skill.root, resolvedPath)) throw new Error(`skill runtime manifest: reference escapes product root ${reference.path}`)
    const actual = createHash('sha256').update(await readFile(resolvedPath)).digest('hex')
    if (actual !== reference.sha256) throw new Error(`skill runtime manifest: reference bytes changed ${reference.path}`)
  }
}
