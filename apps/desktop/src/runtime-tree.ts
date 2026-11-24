/** Relocatable, integrity-recorded production packages carried by one Desktop release. */

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFile, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { valid } from 'semver'
import { DESKTOP_HOST_PACKAGE } from './core-package-set.ts'
import { parseDesktopRelease, type DesktopRelease } from './release.ts'
import { buildRuntimeExecution, readRuntimeExecution, type DesktopExecutionInputs, type DesktopRuntimeExecution } from './runtime-execution.ts'

/** Descriptor at the root of the immutable Desktop resource tree. */
export const DESKTOP_RUNTIME_FILE = 'desktop-runtime.json'

/** Host-owned package available to external plugins through a directory link. */
export interface DesktopSharedPackage {
  readonly name: string
  readonly version: string
  readonly path: string
}

/** Final bytes and executable permissions of a runtime file. */
export interface DesktopRuntimeFile {
  readonly path: string
  readonly bytes: number
  readonly sha256: string
  readonly executable: boolean
}

/** Relative link bytes and their final target, both bound by the runtime inventory. */
export interface DesktopRuntimeLink {
  readonly path: string
  readonly target: string
  readonly resolvedTarget: string
}

/** One signed application's production dependency tree. */
export interface DesktopRuntimeDescriptor {
  readonly schemaVersion: 1
  readonly release: DesktopRelease
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly sharedPackages: readonly DesktopSharedPackage[]
  readonly files: readonly DesktopRuntimeFile[]
  readonly links?: readonly DesktopRuntimeLink[]
  readonly execution?: DesktopRuntimeExecution
}

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/[a-z0-9][a-z0-9._~-]*|[a-z0-9][a-z0-9._~-]*)$/u
const readRuntimeFile = promisify(readFile)

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Resolve one portable resource path without permitting traversal or absolute paths.
 * @param root - Runtime root.
 * @param path - Slash-separated relative path from durable metadata.
 * @returns Absolute resource path.
 */
export function runtimePath(root: string, path: string): string {
  if (path === '' || isAbsolute(path) || path.includes('\\') || path.includes(':')
    || path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`desktop runtime: invalid relative path ${JSON.stringify(path)}`)
  }
  return join(root, ...path.split('/'))
}

function containedPath(root: string, path: string): string {
  const name = relative(root, path)
  if (isAbsolute(name) || name === '..' || name.startsWith(`..${sep}`)) {
    throw new Error('desktop runtime: link target escapes runtime root')
  }
  return name.split(sep).join('/')
}

function runtimeEntries(root: string): { files: { path: string; name: string }[]; links: DesktopRuntimeLink[] } {
  const canonicalRoot = realpathSync(root)
  const files: { path: string; name: string }[] = []
  const pending: { path: string; target: string }[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const name = relative(canonicalRoot, path).split(sep).join('/')
      if (name === DESKTOP_RUNTIME_FILE) {
        if (!entry.isFile()) throw new Error('desktop runtime: descriptor must be a regular file')
        continue
      }
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) files.push({ path, name })
      else if (entry.isSymbolicLink()) {
        const target = readlinkSync(path)
        if (target === '' || isAbsolute(target) || /[\\:\0]/u.test(target)) {
          throw new Error(`desktop runtime: invalid relative link ${name}`)
        }
        let namedComponent = false
        for (const part of target.split('/')) {
          if (part === '' || part === '.') continue
          if (part === '..') {
            if (namedComponent) throw new Error(`desktop runtime: link backtracks after a named component ${name}`)
          } else namedComponent = true
        }
        containedPath(canonicalRoot, resolve(dirname(path), target))
        pending.push({ path: name, target })
      } else throw new Error(`desktop runtime: unsupported filesystem entry ${name}`)
    }
  }
  visit(canonicalRoot)
  // Validate every raw hop before resolving chains; package dependency cycles are
  // valid, while dangling targets and path-resolution loops fail in realpath.
  const links = pending.map(link => ({ ...link,
    resolvedTarget: containedPath(canonicalRoot, realpathSync(runtimePath(canonicalRoot, link.path))),
  })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { files, links }
}

function runtimeFile(path: string, name: string, body: Buffer): DesktopRuntimeFile {
  return { path: name, bytes: body.byteLength, sha256: createHash('sha256').update(body).digest('hex'),
    // Windows has no portable Unix executable permission bits.
    executable: process.platform !== 'win32' && (lstatSync(path).mode & 0o111) !== 0 }
}

/**
 * Inventory regular files without following validated relative links or including its descriptor.
 * @param root - Self-contained runtime directory.
 * @returns Sorted final-file inventory; executable permissions are false on Windows.
 */
export function inventoryDesktopRuntime(root: string): DesktopRuntimeFile[] {
  return runtimeEntries(root).files.map(({ path, name }) => runtimeFile(path, name, readFileSync(path)))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

async function inventoryRuntimeConcurrently(root: string): Promise<{ files: DesktopRuntimeFile[]; links: DesktopRuntimeLink[] }> {
  const entries = runtimeEntries(root)
  const files: DesktopRuntimeFile[] = []
  const remaining = entries.files.values()
  let failed = false
  const workers = Array.from({ length: Math.min(8, entries.files.length) }, async () => {
    while (!failed) {
      const next = remaining.next()
      if (next.done) return
      const { path, name } = next.value
      try {
        files.push(runtimeFile(path, name, await readRuntimeFile(path)))
      } catch (error) {
        failed = true
        throw error
      }
    }
  })
  // Failure returns only after every outstanding file read has closed its descriptor.
  const results = await Promise.allSettled(workers)
  for (const result of results) if (result.status === 'rejected') throw result.reason
  return { files: files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0), links: entries.links }
}

/**
 * Seal the final runtime tree after materialization and native signing.
 * @param root - Runtime output directory.
 * @param release - Matching shell, dsh, Host, and executable versions.
 * @param sharedNames - Shared package names, or their actual relative locations inside a common product root.
 * @param target - Platform and architecture selected by runtime preparation.
 * @param execution - Optional fixed release inputs and product skill roots supplied by the assembly.
 * @returns Descriptor written beside the production packages.
 */
export function writeDesktopRuntime(
  root: string, release: DesktopRelease, sharedNames: readonly (string | Pick<DesktopSharedPackage, 'name' | 'path'>)[],
  target: { platform: NodeJS.Platform; arch: string } = process,
  execution?: DesktopExecutionInputs,
): DesktopRuntimeDescriptor {
  const entries = runtimeEntries(root)
  const descriptor: DesktopRuntimeDescriptor = {
    ...runtimeMetadata(root, release, sharedNames, target),
    files: entries.files.map(({ path, name }) => runtimeFile(path, name, readFileSync(path)))
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    ...(entries.links.length === 0 ? {} : { links: entries.links }),
  }
  const result = execution === undefined ? descriptor : {
    ...descriptor, execution: buildRuntimeExecution(root, execution, descriptor.files),
  }
  return writeRuntimeDescriptor(root, result)
}

/**
 * Seal a materialized runtime with bounded concurrent reads, draining readers before failure returns.
 * @param root - Runtime output directory.
 * @param release - Matching shell, dsh, Host, and executable versions.
 * @param sharedNames - Release-owned packages supplied to plugins.
 * @param target - Platform and architecture selected by runtime preparation.
 * @returns Descriptor written after every final file has been inventoried.
 */
export async function writeDesktopRuntimeAsync(
  root: string, release: DesktopRelease, sharedNames: readonly string[],
  target: { platform: NodeJS.Platform; arch: string } = process,
): Promise<DesktopRuntimeDescriptor> {
  const metadata = runtimeMetadata(root, release, sharedNames, target)
  const inventory = await inventoryRuntimeConcurrently(root)
  return writeRuntimeDescriptor(root, {
    ...metadata, files: inventory.files,
    ...(inventory.links.length === 0 ? {} : { links: inventory.links }),
  })
}

function runtimeMetadata(
  root: string, release: DesktopRelease, sharedNames: readonly (string | Pick<DesktopSharedPackage, 'name' | 'path'>)[],
  target: { platform: NodeJS.Platform; arch: string },
): Omit<DesktopRuntimeDescriptor, 'files'> {
  const locations = new Map<string, string>()
  for (const entry of sharedNames) {
    const name = typeof entry === 'string' ? entry : entry.name
    const path = typeof entry === 'string' ? `node_modules/${entry}` : entry.path
    if (!PACKAGE_NAME.test(name)) throw new Error(`desktop runtime: invalid shared package ${name}`)
    runtimePath(root, path)
    if (locations.has(name) && locations.get(name) !== path) throw new Error('desktop runtime: conflicting shared package paths')
    locations.set(name, path)
  }
  const sharedPackages = [...locations].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, path]) => {
    const manifest: unknown = JSON.parse(readFileSync(join(runtimePath(root, path), 'package.json'), 'utf8'))
    if (!record(manifest) || manifest.name !== name || typeof manifest.version !== 'string' || valid(manifest.version) === null) {
      throw new Error(`desktop runtime: invalid shared package manifest ${name}`)
    }
    return { name, version: manifest.version, path }
  })
  return { schemaVersion: 1, release, platform: target.platform, arch: target.arch, sharedPackages }
}

function writeRuntimeDescriptor(root: string, descriptor: DesktopRuntimeDescriptor): DesktopRuntimeDescriptor {
  writeFileSync(join(root, DESKTOP_RUNTIME_FILE), `${JSON.stringify(descriptor, undefined, 2)}\n`)
  return descriptor
}

/**
 * Read packaged metadata and check shared package records.
 * @param root - Current application's runtime resources.
 * @param strictExecution - Reject invalid optional execution metadata at assembly and diagnostic boundaries.
 * @returns Runtime metadata whose release compatibility is verified during packaging.
 */
export function readDesktopRuntime(root: string, strictExecution = false): DesktopRuntimeDescriptor {
  const descriptorPath = join(root, DESKTOP_RUNTIME_FILE)
  if (!lstatSync(descriptorPath).isFile()) throw new Error('desktop runtime: descriptor must be a regular file')
  const value: unknown = JSON.parse(readFileSync(descriptorPath, 'utf8'))
  if (!record(value) || typeof value.platform !== 'string' || typeof value.arch !== 'string'
    || !Array.isArray(value.sharedPackages) || !Array.isArray(value.files)
    || (value.links !== undefined && !Array.isArray(value.links))) {
    throw new Error('desktop runtime: invalid descriptor')
  }
  if (!record(value.release) || typeof value.release.version !== 'string'
    || typeof value.release.nodeVersion !== 'string' || typeof value.release.pnpmVersion !== 'string') {
    throw new Error('desktop runtime: invalid release fields')
  }
  const release = value.release as unknown as DesktopRelease
  const sharedPackages = value.sharedPackages.map((entry: unknown): DesktopSharedPackage => {
    if (!record(entry) || typeof entry.name !== 'string' || !PACKAGE_NAME.test(entry.name)
      || typeof entry.version !== 'string' || valid(entry.version) === null || typeof entry.path !== 'string') {
      throw new Error('desktop runtime: invalid shared package record')
    }
    runtimePath(root, entry.path)
    return { name: entry.name, version: entry.version, path: entry.path }
  })
  if (new Set(sharedPackages.map(entry => entry.name)).size !== sharedPackages.length) {
    throw new Error('desktop runtime: duplicate shared package')
  }
  const files = value.files as DesktopRuntimeFile[]
  let execution: DesktopRuntimeExecution | undefined
  try { execution = readRuntimeExecution(value.execution, root, files) }
  catch (error) {
    // Optional product attestation must not become a new global startup gate.
    // The skill provider rejects its own invalid contract; assembly remains strict.
    if (strictExecution) throw error
  }
  for (const name of ['@deepseek-ai/dsh', DESKTOP_HOST_PACKAGE]) {
    if (sharedPackages.find(entry => entry.name === name)?.version !== release.version) {
      throw new Error(`desktop runtime: missing or mismatched ${name}`)
    }
  }
  return { schemaVersion: value.schemaVersion as 1, release, platform: value.platform as NodeJS.Platform,
    arch: value.arch, sharedPackages, files,
    ...(value.links === undefined ? {} : { links: value.links as DesktopRuntimeLink[] }),
    ...(execution === undefined ? {} : { execution }) }
}

/**
 * Verify every packaged runtime file against its recorded bytes and permissions at build time.
 * @param root - Materialized runtime resources.
 * @param expectedVersion - Version the bundled runtime must declare: the product version ordinarily,
 * and a rewritten one for installed-update qualification.
 * @param target - Required execution target; defaults to the current process.
 * @returns Validated runtime descriptor.
 */
export async function verifyDesktopRuntime(
  root: string, expectedVersion: string, target: { platform: NodeJS.Platform; arch: string } = process,
): Promise<DesktopRuntimeDescriptor> {
  const descriptor = readDesktopRuntime(root, true)
  // readDesktopRuntime preserves the disk schema value without validating release compatibility.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (descriptor.schemaVersion !== 1 || descriptor.platform !== target.platform || descriptor.arch !== target.arch) {
    throw new Error('desktop runtime: invalid descriptor or incompatible platform/architecture')
  }
  const release = parseDesktopRelease(descriptor.release)
  if (release.version !== expectedVersion) throw new Error(`desktop runtime: bundled ${release.version} is not the expected ${expectedVersion}`)
  const actual = await inventoryRuntimeConcurrently(root)
  for (const entry of descriptor.sharedPackages) {
    const manifest: unknown = JSON.parse(readFileSync(join(runtimePath(root, entry.path), 'package.json'), 'utf8'))
    if (!record(manifest) || manifest.name !== entry.name || manifest.version !== entry.version) {
      throw new Error(`desktop runtime: shared package metadata mismatch for ${entry.name}`)
    }
  }
  // Windows has no portable Unix executable permission bits.
  const comparable = (items: readonly DesktopRuntimeFile[]): unknown => process.platform === 'win32'
    ? items.map(({ executable: _executable, ...item }) => item) : items
  if (JSON.stringify(comparable(descriptor.files)) !== JSON.stringify(comparable(actual.files))
    || JSON.stringify(descriptor.links ?? []) !== JSON.stringify(actual.links)) {
    throw new Error('desktop runtime: integrity verification failed')
  }
  return descriptor
}
