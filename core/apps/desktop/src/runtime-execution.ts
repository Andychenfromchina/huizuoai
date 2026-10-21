/** Build identity and explicit skill inputs recorded in the existing runtime descriptor. */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { load } from 'js-yaml'
import { runtimePath, type DesktopRuntimeFile } from './runtime-tree.ts'

/** One explicitly declared execution reference, relative to the runtime root. */
export interface DesktopSkillReference {
  readonly path: string
  readonly sha256: string
}

/** One product skill and the exact files contributing to its revision. */
export interface DesktopSkillRevision {
  readonly name: string
  readonly path: string
  readonly bodySha256: string
  readonly referenceSetSha256: string
  readonly interfaceVersion: string
  readonly references: readonly DesktopSkillReference[]
}

/** Inputs supplied by the existing release assembly, never inferred from user documents. */
export interface DesktopExecutionInputs {
  readonly buildId: string
  readonly sourceRevision: string
  readonly patchIds: readonly string[]
  readonly rulesRevision: string
  readonly toolInterfaceVersions: Readonly<Record<string, string>>
  readonly skillRoots: readonly string[]
}

/** Build identity with the derived product skill file inventory. */
export interface DesktopRuntimeExecution extends DesktopExecutionInputs {
  readonly skillSetSha256: string
  readonly skills: readonly DesktopSkillRevision[]
}

const SHA256 = /^[a-f0-9]{64}$/u
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const comparePath = (a: { path: string }, b: { path: string }): number => a.path < b.path ? -1 : a.path > b.path ? 1 : 0
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && !value.includes('\0')
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text)
const hash = (value: unknown): value is string => typeof value === 'string' && SHA256.test(value)

function referenceDigest(refs: readonly DesktopSkillReference[]): string {
  return digest(refs.map(row => [row.path, row.sha256]))
}

function skillDigest(skills: readonly DesktopSkillRevision[]): string {
  return digest(skills.map(row => [row.path, row.name, row.bodySha256, row.referenceSetSha256, row.interfaceVersion]))
}

function inRoot(path: string, root: string): boolean {
  return path.startsWith(root + '/')
}

function validateInputs(value: unknown, root: string): DesktopExecutionInputs {
  if (!object(value) || !text(value.buildId) || !text(value.sourceRevision) || !text(value.rulesRevision)
    || !strings(value.patchIds) || !strings(value.skillRoots) || value.skillRoots.length === 0
    || !object(value.toolInterfaceVersions) || !Object.values(value.toolInterfaceVersions).every(text)) {
    throw new Error('desktop runtime: invalid execution inputs')
  }
  const roots = value.skillRoots
  for (const path of roots) runtimePath(root, path)
  if (new Set(roots).size !== roots.length || new Set(value.patchIds).size !== value.patchIds.length) {
    throw new Error('desktop runtime: duplicate execution inputs')
  }
  if (roots.some((a, i) => roots.some((b, j) => i !== j && inRoot(a, b)))) {
    throw new Error('desktop runtime: overlapping skill roots')
  }
  const versions: Record<string, string> = {}
  for (const [name, version] of Object.entries(value.toolInterfaceVersions)) {
    if (!text(name) || !text(version)) throw new Error('desktop runtime: invalid tool interface')
    Object.defineProperty(versions, name, { value: version, enumerable: true })
  }
  return { buildId: value.buildId, sourceRevision: value.sourceRevision, rulesRevision: value.rulesRevision,
    patchIds: [...value.patchIds], skillRoots: [...roots], toolInterfaceVersions: versions }
}

/**
 * Validate persisted execution fields against their recorded file inventory without reading file bodies.
 * @param value - Optional decoded descriptor field.
 * @param root - Runtime directory containing the descriptor.
 * @param files - Existing descriptor file inventory.
 * @returns Validated execution fields, or undefined for a legacy descriptor.
 */
export function readRuntimeExecution(
  value: unknown, root: string, files: readonly DesktopRuntimeFile[],
): DesktopRuntimeExecution | undefined {
  if (value === undefined) return undefined
  const inputs = validateInputs(value, root)
  if (!object(value) || !Array.isArray(value.skills) || !hash(value.skillSetSha256)) {
    throw new Error('desktop runtime: invalid skill inventory')
  }
  const inventory = new Map(files.map(file => [file.path, file.sha256]))
  const skills = value.skills.map((row: unknown): DesktopSkillRevision => {
    if (!object(row) || !text(row.name) || !skillName.test(row.name) || !text(row.path)
      || !hash(row.bodySha256) || !hash(row.referenceSetSha256) || !text(row.interfaceVersion)
      || !Array.isArray(row.references)) throw new Error('desktop runtime: invalid skill revision')
    runtimePath(root, row.path)
    const ownerRoot = inputs.skillRoots.find(path => inRoot(row.path as string, path))
    if (ownerRoot === undefined || inventory.get(row.path) !== row.bodySha256) {
      throw new Error('desktop runtime: skill is not bound to the inventory')
    }
    const references = row.references.map((ref: unknown): DesktopSkillReference => {
      if (!object(ref) || !text(ref.path) || !hash(ref.sha256)) throw new Error('desktop runtime: invalid skill reference')
      runtimePath(root, ref.path)
      if (!inRoot(ref.path, ownerRoot) || inventory.get(ref.path) !== ref.sha256) {
        throw new Error('desktop runtime: reference is not bound to the skill root inventory')
      }
      return { path: ref.path, sha256: ref.sha256 }
    })
    if (new Set(references.map(ref => ref.path)).size !== references.length
      || JSON.stringify(references) !== JSON.stringify([...references].sort(comparePath))
      || referenceDigest(references) !== row.referenceSetSha256) {
      throw new Error('desktop runtime: skill reference digest mismatch')
    }
    return { name: row.name, path: row.path, bodySha256: row.bodySha256,
      referenceSetSha256: row.referenceSetSha256, interfaceVersion: row.interfaceVersion, references }
  })
  if (new Set(skills.map(row => row.path)).size !== skills.length
    || JSON.stringify(skills) !== JSON.stringify([...skills].sort(comparePath))
    || skillDigest(skills) !== value.skillSetSha256) throw new Error('desktop runtime: skill set digest mismatch')
  return { ...inputs, skillSetSha256: value.skillSetSha256, skills }
}

/**
 * Derive revisions only for immediate skill entries under the assembly's fixed product roots.
 * @param root - Existing runtime output root.
 * @param inputs - Explicit release inputs from the assembly.
 * @param files - Already hashed final runtime files.
 * @returns Execution fields bound to that file inventory.
 */
export function buildRuntimeExecution(
  root: string, inputs: DesktopExecutionInputs, files: readonly DesktopRuntimeFile[],
): DesktopRuntimeExecution {
  root = realpathSync(root)
  const identity = validateInputs(inputs, root)
  const inventory = new Map(files.map(file => [file.path, file]))
  const skills: DesktopSkillRevision[] = []
  for (const skillRoot of identity.skillRoots) {
    const absoluteRoot = realpathSync(runtimePath(root, skillRoot))
    const selected = files.filter(file => inRoot(file.path, skillRoot)
      && /^(?:[^/]+\/SKILL\.md|[^/]+\.md)$/u.test(file.path.slice(skillRoot.length + 1)))
    for (const file of selected) {
      const absolute = runtimePath(root, file.path)
      const bytes = readFileSync(absolute)
      if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
        throw new Error('desktop runtime: skill changed during assembly')
      }
      const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(bytes.toString('utf8'))
      const data: unknown = header?.[1] === undefined ? undefined : load(header[1])
      if (!object(data) || !text(data.name) || !skillName.test(data.name)
        || !text(data.description)) throw new Error('desktop runtime: invalid product skill ' + file.path)
      if (data.metadata !== undefined && !object(data.metadata)) throw new Error('desktop runtime: invalid skill metadata')
      const declared: unknown = object(data.metadata) ? data.metadata.executionReferences : undefined
      if (declared !== undefined && (!Array.isArray(declared) || !declared.every(text))) {
        throw new Error('desktop runtime: invalid explicit references for ' + file.path)
      }
      const refs = declared ?? []
      const references: DesktopSkillReference[] = refs.map((ref) => {
        if (isAbsolute(ref) || /[\\:\0]/u.test(ref)) throw new Error('desktop runtime: invalid explicit reference ' + ref)
        const target = resolve(dirname(absolute), ref)
        const relativeTarget = relative(absoluteRoot, target)
        if (relativeTarget === '' || isAbsolute(relativeTarget) || relativeTarget === '..' || relativeTarget.startsWith('..' + sep)) {
          throw new Error('desktop runtime: reference escapes skill root')
        }
        const resolved = relative(absoluteRoot, realpathSync(target))
        if (resolved === '' || isAbsolute(resolved) || resolved === '..' || resolved.startsWith('..' + sep)) {
          throw new Error('desktop runtime: reference link escapes skill root')
        }
        const path = relative(root, target).split(sep).join('/')
        const recorded = inventory.get(path)
        if (recorded === undefined) throw new Error('desktop runtime: reference absent from inventory ' + path)
        return { path, sha256: recorded.sha256 }
      }).sort(comparePath)
      if (new Set(references.map(ref => ref.path)).size !== references.length) {
        throw new Error('desktop runtime: duplicate explicit references for ' + file.path)
      }
      skills.push({ name: data.name, path: file.path, bodySha256: file.sha256,
        referenceSetSha256: referenceDigest(references), interfaceVersion: '1', references })
    }
  }
  skills.sort(comparePath)
  return { ...identity, skillSetSha256: skillDigest(skills), skills }
}

