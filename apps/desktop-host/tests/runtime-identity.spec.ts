import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostRuntimeIdentity } from '../src/runtime-identity.ts'

let dir: string

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'dsh-host-identity-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function file(name: string, content: string): string {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

describe('hostRuntimeIdentity', () => {
  it('observes the entry and each layer through post-boot file bytes', () => {
    const entry = file('host.mjs', 'entry-bytes')
    const patch = file('cordis.patch.yml', 'patch: true\n')
    const identity = hostRuntimeIdentity(entry, [{ kind: 'home', path: patch }], '2026-11-06T00:00:00.000Z')
    expect(identity).toMatchObject({
      schemaVersion: 1,
      kind: 'desktop/host-runtime',
      pid: process.pid,
      parentPid: process.ppid,
      configurationBinding: 'post-boot-file-observation',
      additionalRuntimeLayers: 'NOT_CAPTURED',
      startedAt: '2026-11-06T00:00:00.000Z',
      entry: {
        path: realpathSync(entry),
        bytes: Buffer.byteLength('entry-bytes'),
        sha256: createHash('sha256').update('entry-bytes').digest('hex'),
      },
      layers: [{
        kind: 'home',
        order: 0,
        path: realpathSync(patch),
        bytes: Buffer.byteLength('patch: true\n'),
        sha256: createHash('sha256').update('patch: true\n').digest('hex'),
      }],
    })
    expect(typeof identity.observedAt).toBe('string')
  })

  it('reports an unavailable layer without failing the observation', () => {
    const missing = join(dir, 'absent.yml')
    const identity = hostRuntimeIdentity(undefined, [{ kind: 'profile', path: missing }], 't0')
    expect(identity.entry).toEqual({ unavailable: 'ENTRY_NOT_SPECIFIED' })
    expect(identity.layers).toEqual([{ kind: 'profile', order: 0, path: missing, unavailable: 'ENOENT' }])
  })

  it('preserves layer order for repeated kinds', () => {
    const first = file('a.yml', 'a')
    const second = file('b.yml', 'b')
    const identity = hostRuntimeIdentity(undefined, [
      { kind: 'bundle', path: first },
      { kind: 'bundle', path: second },
    ], 't0')
    expect(identity.layers.map(layer => layer.order)).toEqual([0, 1])
    expect(identity.layers.map(layer => 'path' in layer ? layer.path : '')).toEqual([realpathSync(first), realpathSync(second)])
  })
})
