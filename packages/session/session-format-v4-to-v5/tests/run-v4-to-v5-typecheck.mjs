import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
const offline = process.env.WS02_OFFLINE_DSH
  ? path.resolve(process.env.WS02_OFFLINE_DSH)
  : path.resolve(root, '../../../r71-implementation/source/core')
const tsc = path.join(root, 'node_modules/typescript/bin/tsc')
const project = 'packages/session/session-format-v4-to-v5'
const created = []
let phase = 0

function projectClosure() {
  const seen = new Set()
  const queue = [path.join(root, project)]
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

/** Phase 1: wholesale offline root link plus per-package offline links, mirroring WS02 batch 1. */
function setupBuildDependencies(projects) {
  const rootModules = path.join(root, 'node_modules')
  if (!fs.existsSync(rootModules)) {
    fs.symlinkSync(path.join(offline, 'node_modules'), rootModules, 'dir')
    created.push({ target: rootModules, kind: 'symlink' })
  }
  if (!fs.existsSync(tsc)) throw new Error(`offline TypeScript is unavailable at ${tsc}`)

  const additions = new Map([
    ['packages/typert/protocol', { zod: 'node_modules/.pnpm/zod@4.4.3/node_modules/zod' }],
    ['packages/core/agent', { zod: 'node_modules/.pnpm/zod@4.4.3/node_modules/zod' }],
    ['packages/sandbox/sandbox-windows-acl', { yaml: 'node_modules/.pnpm/yaml@2.9.0/node_modules/yaml' }],
    // Exact lockfile version reused from the offline store; rrule@2.8.1 remains absent.
    ['packages/util/time', { '@js-temporal/polyfill': 'node_modules/.pnpm/@js-temporal+polyfill@0.5.1/node_modules/@js-temporal/polyfill' }],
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
      if (name.includes('/')) fs.mkdirSync(path.dirname(destination), { recursive: true })
      if (!fs.existsSync(destination)) fs.symlinkSync(path.join(offline, store), destination, 'dir')
    }
  }
}

/** Phase 2: workspace-style root links so consumer imports resolve to this tree's built declarations. */
function setupConsumerDependencies() {
  const rootModules = path.join(root, 'node_modules')
  fs.mkdirSync(rootModules, { recursive: true })
  created.push({ target: rootModules, kind: 'directory' })
  for (const entry of fs.readdirSync(path.join(offline, 'node_modules'), { withFileTypes: true })) {
    if (entry.name === '@deepseek-ai') continue
    fs.symlinkSync(path.join(offline, 'node_modules', entry.name), path.join(rootModules, entry.name), 'dir')
  }
  const scope = path.join(rootModules, '@deepseek-ai')
  fs.mkdirSync(scope, { recursive: true })
  for (const area of ['apps', 'packages', 'vendor']) {
    for (const group of fs.readdirSync(path.join(root, area), { withFileTypes: true })) {
      if (!group.isDirectory()) continue
      const members = area === 'packages'
        ? fs.readdirSync(path.join(root, area, group.name), { withFileTypes: true }).map((entry) => [entry.name, path.join(area, group.name, entry.name)])
        : [[group.name, path.join(area, group.name)]]
      for (const [, location] of members) {
        const manifest = path.join(root, location, 'package.json')
        if (!fs.existsSync(manifest)) continue
        const name = JSON.parse(fs.readFileSync(manifest, 'utf8')).name
        if (typeof name !== 'string' || !name.startsWith('@deepseek-ai/')) continue
        const link = path.join(scope, name.slice('@deepseek-ai/'.length))
        if (!fs.existsSync(link)) fs.symlinkSync(path.join(root, location), link, 'dir')
      }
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

function removeCreated() {
  for (const { target, kind } of [...created].reverse()) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false })
    if (!stat) continue
    if (kind === 'symlink' && stat.isSymbolicLink()) fs.unlinkSync(target)
    else if (kind === 'directory' && stat.isDirectory() && !stat.isSymbolicLink()) fs.rmSync(target, { recursive: true })
    else throw new Error(`refusing unexpected cleanup target ${target}`)
  }
  created.length = 0
}

function cleanup(projects) {
  let failure
  try {
    if (phase >= 1 && fs.existsSync(path.join(offline, 'node_modules/typescript/bin/tsc'))) {
      const result = spawnSync(process.execPath, [path.join(offline, 'node_modules/typescript/bin/tsc'), '-b', `${project}/tsconfig.json`, '--clean', '--pretty', 'false'], {
        cwd: root,
        stdio: 'inherit',
      })
      if (result.status !== 0) throw new Error(`TypeScript cleanup exited with status ${result.status ?? result.signal}`)
    }
  } catch (error) {
    failure = error
  }
  try {
    removeCreated()
  } catch (error) {
    failure ??= error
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

const projects = projectClosure()
try {
  setupBuildDependencies(projects)
  phase = 1
  runTypeScript(['-b', `${project}/tsconfig.json`, '--force', '--pretty', 'false'])
  console.log('WS02_B2_BUILD: PASS; forced referenced project build of the v4-to-v5 closure')
  removeCreated()
  setupConsumerDependencies()
  phase = 2
  runTypeScript(['-p', `${project}/tests/tsconfig.v4-to-v5.json`, '--pretty', 'false'])
  console.log('WS02_B2_TYPECHECK: PASS; consumer type regression against the built declarations')
} finally {
  cleanup(projects)
  console.log('WS02_B2_TYPECHECK_CLEANUP: PASS')
}
