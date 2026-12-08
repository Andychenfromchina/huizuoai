import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectProjectReferenceFaceViolations, sharedTypeRuntimeFile } from './project-reference-faces.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function workspaceFixture(options: {
  readonly host: readonly string[]
  readonly client: readonly string[]
}): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-project-reference-faces-'))
  roots.push(root)
  const shared = join(root, 'packages/core/shared')
  const split = join(root, 'packages/api/split')
  mkdirSync(shared, { recursive: true })
  mkdirSync(split, { recursive: true })
  writeJson(join(root, 'tsconfig.base.json'), {})
  writeJson(join(root, 'tsconfig.base.client.json'), { extends: './tsconfig.base.json' })
  writeJson(join(shared, 'package.json'), { name: '@deepseek-ai/dsh-shared' })
  writeJson(join(shared, 'tsconfig.json'), {
    extends: '../../../tsconfig.base.json',
    references: [],
  })
  writeJson(join(split, 'package.json'), { name: '@deepseek-ai/dsh-split' })
  writeJson(join(split, 'tsconfig.json'), {
    files: [],
    references: [{ path: './tsconfig.host.json' }, { path: './tsconfig.client.json' }],
  })
  writeJson(join(split, 'tsconfig.host.json'), { references: [{ path: '../../core/shared' }] })
  writeJson(join(split, 'tsconfig.client.json'), { references: [{ path: '../../core/shared' }] })
  writeJson(join(root, 'tsconfig.host.json'), {
    references: options.host.map(path => ({ path })),
  })
  writeJson(join(root, 'tsconfig.client.json'), {
    references: options.client.map(path => ({ path })),
  })
  return root
}

describe('Project Reference compiler faces', () => {
  it('allows neutral projects in either graph and matching split leaves', () => {
    const root = workspaceFixture({
      host: ['./packages/core/shared', './packages/api/split/tsconfig.host.json'],
      client: ['./packages/core/shared', './packages/api/split/tsconfig.client.json'],
    })

    expect(collectProjectReferenceFaceViolations(root)).toEqual([])
  })

  it('admits a shared declaration leaf in both graphs and rejects runtime or face-specific dependencies', () => {
    const shared = './packages/api/split/tsconfig.shared.json'
    const root = workspaceFixture({ host: [shared], client: [shared] })
    const directory = join(root, 'packages/api/split')
    mkdirSync(join(directory, 'src'), { recursive: true })
    const config = join(directory, 'tsconfig.shared.json')
    const file = join(directory, 'src/types.ts')
    writeJson(config, { files: ['src/types.ts'] })
    writeFileSync(file, 'export interface Notice { id: string }')
    expect(collectProjectReferenceFaceViolations(root)).toEqual([])
    for (const source of ["import './side-effect.ts'; export type Notice = string",
      'export const trigger = 1', "export type Notice = import('node:fs').Stats"]) {
      writeFileSync(file, source)
      expect(collectProjectReferenceFaceViolations(root)).toHaveLength(2)
    }
    writeFileSync(file, 'export interface Notice { id: string }')
    writeJson(config, { files: ['src/types.ts'], references: [{ path: './tsconfig.host.json' }] })
    expect(collectProjectReferenceFaceViolations(root)).toHaveLength(2)
  })

  it('derives the sole empty runtime export from the effective shared compiler project', () => {
    const root = workspaceFixture({ host: [], client: [] })
    const directory = join(root, 'packages/api/split')
    const config = join(directory, 'tsconfig.shared.json')
    mkdirSync(join(directory, 'src'), { recursive: true })
    const file = join(directory, 'src/types.ts')
    writeJson(config, { compilerOptions: { rootDir: 'src', outDir: 'lib/types' }, files: ['src/types.ts'] })
    writeFileSync(file, 'export interface Contract { value: number }')
    expect(sharedTypeRuntimeFile(root, directory)).toBe('lib/types/types.js')
    writeFileSync(file, 'export const value = 1')
    expect(sharedTypeRuntimeFile(root, directory)).toBeUndefined()
    writeFileSync(file, "import './side-effect.js'; export interface Contract {}")
    expect(sharedTypeRuntimeFile(root, directory)).toBeUndefined()
  })

  it('rejects the opposite leaf and the solution root of a split project', () => {
    const root = workspaceFixture({
      host: [
        './packages/api/split/tsconfig.host.json',
        './packages/api/split/tsconfig.client.json',
      ],
      client: ['./packages/api/split'],
    })

    expect(collectProjectReferenceFaceViolations(root)).toEqual([
      'tsconfig.client.json: Project Reference "./packages/api/split" enters split project packages/api/split from a Client config; reference "packages/api/split/tsconfig.client.json" instead',
      'tsconfig.host.json: Project Reference "./packages/api/split/tsconfig.client.json" enters split project packages/api/split from a Host config; reference "packages/api/split/tsconfig.host.json" instead',
    ])
  })

  it('uses the referencing project face throughout the reachable graph', () => {
    const root = workspaceFixture({
      host: ['./packages/core/host-consumer'],
      client: ['./packages/core/client-consumer'],
    })
    const hostConsumer = join(root, 'packages/core/host-consumer')
    mkdirSync(hostConsumer, { recursive: true })
    writeJson(join(hostConsumer, 'package.json'), { name: '@deepseek-ai/dsh-host-consumer' })
    writeJson(join(hostConsumer, 'tsconfig.json'), {
      extends: '../../../tsconfig.base.json',
      references: [{ path: '../../api/split/tsconfig.client.json' }],
    })
    const clientConsumer = join(root, 'packages/core/client-consumer')
    mkdirSync(clientConsumer, { recursive: true })
    writeJson(join(clientConsumer, 'package.json'), { name: '@deepseek-ai/dsh-client-consumer' })
    writeJson(join(clientConsumer, 'tsconfig.json'), {
      extends: '../../../tsconfig.base.client.json',
      references: [{ path: '../../api/split/tsconfig.host.json' }],
    })

    expect(collectProjectReferenceFaceViolations(root)).toEqual([
      'packages/core/client-consumer/tsconfig.json: Project Reference "../../api/split/tsconfig.host.json" enters split project packages/api/split from a Client config; reference "packages/api/split/tsconfig.client.json" instead',
      'packages/core/host-consumer/tsconfig.json: Project Reference "../../api/split/tsconfig.client.json" enters split project packages/api/split from a Host config; reference "packages/api/split/tsconfig.host.json" instead',
    ])
  })
})
