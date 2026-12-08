/** Run the duplicate-code gate on authored TypeScript, including standalone declarations. */
import { spawnSync } from 'node:child_process'
import { globSync, lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pnpmInvocation } from './pnpm-invocation.ts'

/**
 * Recognize an emitted sibling declaration only when its TypeScript source, map
 * and declaration agree. Declarations lacking this provenance stay in the gate.
 * @param mapPath - path to a declaration map beneath a checked source root
 * @returns the emitted declaration path when all three files agree
 */
export function emittedDeclaration(mapPath: string): string | undefined {
  const declaration = mapPath.slice(0, -'.map'.length)
  const name = basename(declaration)
  if (!name.endsWith('.d.ts') || !lstatSync(declaration, { throwIfNoEntry: false })?.isFile()) return
  let map: unknown
  try { map = JSON.parse(readFileSync(mapPath, 'utf8')) } catch (error) {
    if (error instanceof SyntaxError) return
    throw error
  }
  if (map === null || typeof map !== 'object' || !('version' in map) || map.version !== 3
    || !('file' in map) || map.file !== name || ('sourceRoot' in map && (map.sourceRoot ?? '') !== '')
    || !('sources' in map) || !Array.isArray(map.sources) || map.sources.length !== 1) return
  const source: unknown = map.sources[0]
  const stem = name.slice(0, -'.d.ts'.length)
  if (typeof source !== 'string' || (source !== stem + '.ts' && source !== stem + '.tsx')) return
  if (!lstatSync(join(dirname(mapPath), source), { throwIfNoEntry: false })?.isFile()) return
  const marker = '//# sourceMappingURL=' + basename(mapPath)
  if (readFileSync(declaration, 'utf8').trimEnd().split(/\r?\n/u).at(-1) !== marker) return
  return declaration
}

function main(): void {
  const config = JSON.parse(readFileSync('.jscpd.json', 'utf8')) as { ignore: string[] }
  const ignore = [...config.ignore]
  // Package lib/ is the compiler and bundler's output tree. Only its declarations
  // are emitted TypeScript inputs; a source subdirectory named lib still counts.
  const manifests = globSync(['packages/*/package.json', 'packages/*/*/package.json'])
  if (!manifests.length) throw new Error('duplication: no workspace package manifests')
  for (const manifest of manifests) {
    const directory = dirname(manifest).split(sep).join('/')
    ignore.push(directory + '/lib/**/*.d.ts')
  }
  if (!lstatSync('scripts/build.ts').isFile()) throw new Error('duplication: missing build script source')
  for (const root of ['packages', 'scripts']) {
    for (const map of globSync('**/*.d.ts.map', { cwd: root, exclude: config.ignore })) {
      const declaration = emittedDeclaration(join(root, map))
      if (!declaration) continue
      const path = declaration.split(sep).join('/')
      // Leave names containing glob or delimiter characters in the checked corpus.
      if (/^[a-zA-Z0-9_./@-]+$/u.test(path)) ignore.push(path)
    }
  }
  const invocation = pnpmInvocation(['exec', 'jscpd', '--config', '.jscpd.json', '--ignore', ignore.join(','), 'packages', 'scripts'])
  const result = spawnSync(invocation.command, invocation.args, { stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
