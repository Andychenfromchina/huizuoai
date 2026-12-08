import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { load, dump } from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { readHuizuoIngestBinding, verifyHuizuoIngestClosure } from '../scripts/verify-huizuo-ingest.mjs'

const repository = resolve(import.meta.dirname, '../../..')
const template = join(repository, 'apps/desktop/resources/profile-templates/profile-cordis.patch.yml')
const roots: string[] = []
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }) })

describe('normal preview closure adoption', () => {
  it('accepts all 138 actual reviewed files through the runtime validator and physical pin reader', async () => {
    const result = await verifyHuizuoIngestClosure(repository, template)
    expect(result.roleCount).toBe(138)
    const binding = await readHuizuoIngestBinding(repository, template)
    const font = binding.implementation.files.find((pin: { role: string }) => pin.role === 'font-resources-python')
    expect(font).toMatchObject({ bytes: 14152, sha256: 'cff87bf73e5132b9389b14e0a61e82b947b2496ebac588c2dbe9e7ec19acbbec' })
  })

  it('reaches the real writer launch boundary with the actual reviewed closure, without running a media process', () => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'fixtures/preview-closure-writer.mjs')], {
      cwd: repository, env: process.env, encoding: 'utf8', timeout: 15000,
    })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ calls: 1, mediaProcesses: 0, roles: 138 })
  })

  it.each(['stale font', 'missing role', 'duplicate binding'])('rejects %s without refreshing any pin', async (change) => {
    const root = mkdtempSync(join(repository, '.preview-closure-test-')); roots.push(root)
    const profile = load(readFileSync(template, 'utf8')) as { insert?: { id: string
      config: { ingest: { implementation: {
        sha256: string
        files: { role: string; bytes: number; sha256: string }[]
      } } } }[] }[]
    const section = profile.find(patch => patch.insert?.some(entry => entry.id === 'baishang-video-settings-bindings'))!
    const entry = section.insert!.find(entry => entry.id === 'baishang-video-settings-bindings')!
    if (change === 'stale font') {
      const font = entry.config.ingest.implementation.files.find(pin => pin.role === 'font-resources-python')!
      font.bytes = 14016; font.sha256 = 'fb33323776d45250dd21ee29c61acb5ba6b0c6d16c4908d43fe527455225e1e2'
      entry.config.ingest.implementation.sha256 = '2594998519e23e70c0caaecd8aad67171d557e5d57616aa93483ddbd7d873e1c'
    } else if (change === 'missing role') entry.config.ingest.implementation.files.pop()
    else section.insert!.push(structuredClone(entry))
    const path = join(root, 'profile.yml'); writeFileSync(path, dump(profile))
    const before = readFileSync(path)
    await expect(verifyHuizuoIngestClosure(repository, path)).rejects.toThrow()
    expect(readFileSync(path).equals(before)).toBe(true)
  })
})
