import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { emittedDeclaration } from './check-duplication.ts'

describe('declaration provenance for the duplication gate', () => {
  let directory: string
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'duplication-declarations-')) })
  afterEach(() => { rmSync(directory, { recursive: true, force: true }) })
  const map = (sources: string[]) => {
    const path = join(directory, 'model.d.ts.map')
    writeFileSync(path, JSON.stringify({ version: 3, file: 'model.d.ts', sources }))
    return path
  }
  const declaration = () => join(directory, 'model.d.ts')
  it.each(['model.ts', 'model.tsx'])('recognizes the compiler output next to %s', (source) => {
    writeFileSync(join(directory, source), 'export type Model = string')
    writeFileSync(declaration(), 'export type Model = string\n//# sourceMappingURL=model.d.ts.map\n')
    expect(emittedDeclaration(map([source]))).toBe(declaration())
  })
  it('continues checking standalone, stale, and unrelated declarations', () => {
    writeFileSync(declaration(), 'export type Model = string\n//# sourceMappingURL=model.d.ts.map\n')
    expect(emittedDeclaration(map(['model.ts']))).toBeUndefined()
    writeFileSync(join(directory, 'other.ts'), 'export type Other = string')
    expect(emittedDeclaration(map(['other.ts']))).toBeUndefined()
    writeFileSync(join(directory, 'model.ts'), 'export type Model = string')
    writeFileSync(declaration(), 'export type Model = string\n')
    expect(emittedDeclaration(map(['model.ts']))).toBeUndefined()
  })
})
