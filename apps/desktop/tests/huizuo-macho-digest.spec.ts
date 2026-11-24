import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { huizuoMachONonSignatureDigest } from '../src/huizuo-signed-helper.ts'

const original = readFileSync(resolve(import.meta.dirname, '../resources/BaishangMembershipStore.app/Contents/MacOS/BaishangMembershipStore'))
const roots: string[] = []
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }) })

function fixture(data: Buffer): string {
  const root = mkdtempSync(join(tmpdir(), 'huizuo-macho-digest-'))
  roots.push(root)
  const path = join(root, 'helper')
  writeFileSync(path, data)
  return path
}

function enlargedSignature(data: Buffer): Buffer {
  const commandCount = data.readUInt32LE(16)
  let offset = 32
  let signatureCommand = -1
  let signatureOffset = -1
  let oldSignatureSize = -1
  const linkedits: number[] = []
  for (let index = 0; index < commandCount; index++) {
    const command = data.readUInt32LE(offset)
    const size = data.readUInt32LE(offset + 4)
    if (command === 25 && data.subarray(offset + 8, offset + 24).toString('utf8').startsWith('__LINKEDIT')) linkedits.push(offset)
    if (command === 29) {
      signatureCommand = offset
      signatureOffset = data.readUInt32LE(offset + 8)
      oldSignatureSize = data.readUInt32LE(offset + 12)
    }
    offset += size
  }
  expect(signatureCommand).toBeGreaterThan(0)
  expect(linkedits).toHaveLength(1)
  const nextSize = oldSignatureSize + 17784
  const delta = BigInt(nextSize - oldSignatureSize)
  const result = Buffer.concat([data.subarray(0, signatureOffset), Buffer.alloc(nextSize, 0x5a)])
  result.writeUInt32LE(nextSize, signatureCommand + 12)
  for (const command of linkedits) {
    result.writeBigUInt64LE(result.readBigUInt64LE(command + 32) + delta, command + 32)
    result.writeBigUInt64LE(result.readBigUInt64LE(command + 48) + delta, command + 48)
  }
  return result
}

describe('Mach-O non-signature digest', () => {
  it('accepts signature-only growth while rejecting whole-file hash equality', () => {
    const enlarged = enlargedSignature(original)
    expect(createHash('sha256').update(original).digest('hex')).not.toBe(createHash('sha256').update(enlarged).digest('hex'))
    expect(huizuoMachONonSignatureDigest(fixture(original))).toBe(huizuoMachONonSignatureDigest(fixture(enlarged)))
  })

  it('rejects a non-signature payload byte change', () => {
    const changed = enlargedSignature(original)
    changed[1024] = changed[1024]! ^ 1
    expect(huizuoMachONonSignatureDigest(fixture(original))).not.toBe(huizuoMachONonSignatureDigest(fixture(changed)))
  })

  it('rejects an invalid or missing terminal signature layout', () => {
    expect(() => huizuoMachONonSignatureDigest(fixture(Buffer.from('not a Mach-O')))).toThrow('invalid Mach-O')
    expect(() => huizuoMachONonSignatureDigest(fixture(original.subarray(0, 32)))).toThrow('invalid Mach-O')
  })
})
