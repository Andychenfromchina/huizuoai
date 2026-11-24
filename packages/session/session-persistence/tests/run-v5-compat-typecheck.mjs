import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const offline = process.env.WS02_OFFLINE_DSH
  ? path.resolve(process.env.WS02_OFFLINE_DSH)
  : path.resolve(root, '../../../r71-implementation/source/core')
const tsc = path.join(root, 'node_modules/typescript/bin/tsc')
const created = []
let rootLinked = false
let buildAttempted = false

function sshProjectClosure() {
  const seen = new Set()
  const queue = [path.join(root, 'packages/ssh/ssh')]
  while (queue.length > 0) {
    const directory = queue.shift()
    if (seen.has(directory)) continue
    seen.add(directory)
    const file = path.join(directory, 'tsconfig.json')
    if (!fs.existsSync(file)) continue
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const reference of config.references ?? []) queue.push(path.resolve(directory, reference.path))
  }
  return seen
}

function setupDependencies(projects) {
  const rootModules = path.join(root, 'node_modules')
  if (!fs.existsSync(rootModules)) {
    fs.symlinkSync(path.join(offline, 'node_modules'), rootModules, 'dir')
    rootLinked = true
  }
  if (!fs.existsSync(tsc)) throw new Error(`offline TypeScript is unavailable at ${tsc}`)

  const additions = new Map([
    ['packages/typert/protocol', { zod: 'node_modules/.pnpm/zod@4.4.3/node_modules/zod' }],
    ['packages/core/agent', { zod: 'node_modules/.pnpm/zod@4.4.3/node_modules/zod' }],
    ['packages/sandbox/sandbox-windows-acl', { yaml: 'node_modules/.pnpm/yaml@2.9.0/node_modules/yaml' }],
  ])
  for (const directory of [...projects].sort()) {
    const relative = path.relative(root, directory)
    const source = path.join(offline, relative, 'node_modules')
    const target = path.join(directory, 'node_modules')
    if (!fs.existsSync(source) || fs.existsSync(target) || fs.lstatSync(target, { throwIfNoEntry: false })) continue
    const extra = additions.get(relative)
    if (extra === undefined) {
      fs.symlinkSync(source, target, 'dir')
      created.push({ target, kind: 'symlink' })
      continue
    }

    fs.mkdirSync(target, { recursive: true })
    created.push({ target, kind: 'directory' })
    for (const name of fs.readdirSync(source)) fs.symlinkSync(path.join(source, name), path.join(target, name), 'dir')
    for (const [name, store] of Object.entries(extra)) {
      const destination = path.join(target, name)
      if (!fs.existsSync(destination)) fs.symlinkSync(path.join(offline, store), destination, 'dir')
    }
  }
}

function runTypeScript(arguments_) {
  const result = spawnSync(process.execPath, [tsc, ...arguments_], { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`TypeScript exited with status ${result.status ?? result.signal}`)
}

function pruneEmptyDirectories(directory) {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isDirectory()) throw new Error(`build residue remains at ${directory}`)
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name)
    if (!entry.isDirectory()) throw new Error(`build residue remains at ${child}`)
    pruneEmptyDirectories(child)
  }
  if (fs.readdirSync(directory).length === 0) fs.rmdirSync(directory)
}

function cleanup(projects) {
  let failure
  try {
    if (buildAttempted && fs.existsSync(tsc)) {
      const result = spawnSync(process.execPath, [tsc, '-b', 'packages/ssh/ssh/tsconfig.json', '--clean', '--pretty', 'false'], {
        cwd: root,
        stdio: 'inherit',
      })
      if (result.status !== 0) throw new Error(`TypeScript cleanup exited with status ${result.status ?? result.signal}`)
    }
  } catch (error) {
    failure = error
  }
  for (const { target, kind } of [...created].reverse()) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false })
    if (!stat) continue
    if (kind === 'symlink' && stat.isSymbolicLink()) fs.unlinkSync(target)
    else if (kind === 'directory' && stat.isDirectory() && !stat.isSymbolicLink()) fs.rmSync(target, { recursive: true })
    else throw new Error(`refusing unexpected cleanup target ${target}`)
  }
  if (rootLinked) {
    const stat = fs.lstatSync(path.join(root, 'node_modules'), { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) fs.unlinkSync(path.join(root, 'node_modules'))
  }
  try {
    for (const directory of projects) {
      const output = path.join(directory, 'lib')
      if (fs.existsSync(output)) pruneEmptyDirectories(output)
    }
  } catch (error) {
    failure ??= error
  }
  if (failure) throw failure
}

const projects = sshProjectClosure()
try {
  setupDependencies(projects)
  runTypeScript(['-p', 'packages/session/session-persistence/tests/tsconfig.v5-compat.json', '--pretty', 'false'])
  buildAttempted = true
  runTypeScript(['-b', 'packages/ssh/ssh/tsconfig.json', '--force', '--pretty', 'false'])
  console.log('WS02_TYPECHECK: PASS; exact-optional regression and forced SSH project build')
} finally {
  cleanup(projects)
  console.log('WS02_TYPECHECK_CLEANUP: PASS')
}
