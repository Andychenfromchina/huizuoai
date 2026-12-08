/** Validate compiler-face isolation across workspace Project Reference graphs. */

import { existsSync, globSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

type ProjectFace = 'host' | 'client'

interface ProjectReferenceConfig {
  readonly files?: readonly unknown[]
  readonly include?: unknown
  readonly extends?: unknown
  readonly references?: ReadonlyArray<{ readonly path?: unknown }>
}

const WORKSPACE_MANIFESTS = [
  'packages/*/*/package.json',
  'apps/*/package.json',
  'vendor/*/package.json',
] as const

/**
 * Find references that enter the wrong leaf of a split Host/Client project.
 *
 * A single-config project is neutral and may participate in either graph. Once
 * a package declares both face configs, every reachable reference must name
 * the matching leaf or a shared project whose files emit no runtime code.
 *
 * @param root - Repository root containing both aggregate tsconfigs.
 * @returns Repo-relative diagnostics for every mismatched reference edge.
 */
export function collectProjectReferenceFaceViolations(root: string): string[] {
  const splitRoots = splitProjectRoots(root)
  const sharedTypes = new Set(splitRoots.map(dir => resolve(dir, 'tsconfig.shared.json'))
    .filter(file => existsSync(file) && isSharedTypeProject(root, file, splitRoots)))
  const violations: string[] = []
  const pending = [resolve(root, 'tsconfig.host.json'), resolve(root, 'tsconfig.client.json')]
  const visited = new Set<string>()
  for (let configPath = pending.pop(); configPath !== undefined; configPath = pending.pop()) {
    if (visited.has(configPath) || !existsSync(configPath)) continue
    visited.add(configPath)
    const config = projectConfig(root, configPath)
    const face = projectFace(root, configPath, config)
    for (const reference of projectReferences(config)) {
      const targetConfig = referenceConfigPath(configPath, reference)
      const splitRoot = containingSplitRoot(splitRoots, targetConfig)
      if (splitRoot !== undefined && !sharedTypes.has(targetConfig)) {
        if (face === undefined) {
          violations.push(
            `${repoPath(root, configPath)}: Project Reference ${JSON.stringify(reference)} enters split project ${repoPath(root, splitRoot)} from a config with no Host/Client face`,
          )
          continue
        }
        const expected = resolve(splitRoot, `tsconfig.${face}.json`)
        if (targetConfig !== expected) {
          violations.push(
            `${repoPath(root, configPath)}: Project Reference ${JSON.stringify(reference)} enters split project ${repoPath(root, splitRoot)} from a ${faceLabel(face)} config; reference ${JSON.stringify(repoPath(root, expected))} instead`,
          )
          continue
        }
      }
      pending.push(targetConfig)
    }
  }

  return violations.sort()
}

/** Both faces may reference a closed set of type declarations that imports only its neutral prerequisites. */
function isSharedTypeProject(root: string, file: string, splitRoots: readonly string[]): boolean {
  const config = projectConfig(root, file)
  if (!Array.isArray(config.files) || config.include !== undefined) return false
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dirname(file), {}, file)
  if (parsed.errors.length || !parsed.fileNames.length) return false
  const prerequisiteDirs = projectReferences(config).map(ref => dirname(referenceConfigPath(file, ref)))
  if (prerequisiteDirs.some(dir => containingSplitRoot(splitRoots, resolve(dir, 'tsconfig.json')) !== undefined)) return false
  const src = resolve(dirname(file), 'src') + sep
  return parsed.fileNames.every((name) => {
    const text = ts.sys.readFile(name)
    if (!name.startsWith(src) || text === undefined) return false
    const refs = ts.preProcessFile(text)
    if (refs.referencedFiles.length || refs.typeReferenceDirectives.length || refs.libReferenceDirectives.length) return false
    if (!refs.importedFiles.every((ref) => {
      const target = ts.resolveModuleName(ref.fileName, name, parsed.options, ts.sys).resolvedModule?.resolvedFileName
      return target !== undefined && (parsed.fileNames.includes(target) || prerequisiteDirs.some(dir => target.startsWith(dir + sep)))
    })) return false
    if (name.endsWith('.d.ts')) return true
    const js = ts.transpileModule(text, { fileName: name, reportDiagnostics: true, compilerOptions: {
      module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true, removeComments: true,
    } })
    return !js.diagnostics?.length && ['', 'export {};'].includes(js.outputText.trim())
  })
}

/**
 * Resolve the emitted JavaScript of a single closed, runtime-empty shared source file.
 * @param root - Workspace root used to resolve compiler faces.
 * @param directory - Package directory containing both faces and their shared type project.
 * @returns The package-relative output file when one empty JavaScript module suffices.
 */
export function sharedTypeRuntimeFile(root: string, directory: string): string | undefined {
  const file = resolve(directory, 'tsconfig.shared.json')
  if (!existsSync(file) || !existsSync(resolve(directory, 'tsconfig.host.json'))
    || !existsSync(resolve(directory, 'tsconfig.client.json')) || !isSharedTypeProject(root, file, splitProjectRoots(root))) return
  const parsed = ts.parseJsonConfigFileContent(projectConfig(root, file), ts.sys, directory, {}, file)
  const [input] = parsed.fileNames
  if (parsed.fileNames.length !== 1 || input === undefined || input.endsWith('.d.ts')) return
  const js = ts.getOutputFileNames(parsed, input, !ts.sys.useCaseSensitiveFileNames).find(output => output.endsWith('.js'))
  if (js !== undefined && js.startsWith(directory + sep)) return repoPath(directory, js)
}

function splitProjectRoots(root: string): string[] {
  return globSync(WORKSPACE_MANIFESTS, { cwd: root })
    .map(manifest => resolve(root, dirname(manifest)))
    .filter(dir => existsSync(resolve(dir, 'tsconfig.host.json'))
      && existsSync(resolve(dir, 'tsconfig.client.json')))
    .sort((left, right) => right.length - left.length)
}

function projectConfig(root: string, configPath: string): ProjectReferenceConfig {
  const read = ts.readConfigFile(configPath, path => ts.sys.readFile(path))
  if (read.error !== undefined) {
    const message = ts.flattenDiagnosticMessageText(read.error.messageText, '\n')
    throw new Error(`${repoPath(root, configPath)}: ${message}`)
  }
  return read.config as ProjectReferenceConfig
}

function projectReferences(config: ProjectReferenceConfig): string[] {
  return (config.references ?? [])
    .map(reference => reference.path)
    .filter((path): path is string => typeof path === 'string')
}

function projectFace(
  root: string,
  configPath: string,
  config: ProjectReferenceConfig,
  seen = new Set<string>(),
): ProjectFace | undefined {
  if (basename(configPath) === 'tsconfig.host.json') return 'host'
  if (basename(configPath) === 'tsconfig.client.json') return 'client'
  if (configPath === resolve(root, 'tsconfig.base.json')) return 'host'
  if (configPath === resolve(root, 'tsconfig.base.client.json')) return 'client'
  if (seen.has(configPath)) return undefined
  seen.add(configPath)
  const parent = localExtendsConfig(configPath, config.extends)
  if (parent === undefined || !existsSync(parent)) return undefined
  return projectFace(root, parent, projectConfig(root, parent), seen)
}

function localExtendsConfig(configPath: string, value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('.')) return undefined
  const target = resolve(dirname(configPath), value)
  return target.endsWith('.json') ? target : `${target}.json`
}

function referenceConfigPath(sourceConfig: string, reference: string): string {
  const target = resolve(dirname(sourceConfig), reference)
  return target.endsWith('.json') ? target : resolve(target, 'tsconfig.json')
}

function containingSplitRoot(splitRoots: readonly string[], targetConfig: string): string | undefined {
  return splitRoots.find((root) => {
    const path = relative(root, targetConfig)
    return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
  })
}

function repoPath(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

function faceLabel(face: ProjectFace): string {
  return face === 'host' ? 'Host' : 'Client'
}
