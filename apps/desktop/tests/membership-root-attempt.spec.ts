import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  consumeRootDispatchPermit,
  createRootDispatchAttempt,
  fixedRootAcceptanceIntent,
  readRootDispatchAttempt,
  type RootAcceptanceIntent,
  type RootDispatchPermit,
  trustedPath,
} from '../src/membership-root-attempt.ts'

// The attempt seam is a durable wx+ receipt plus an in-process permit latch, so
// the spec drives real temporary directories and never fakes the filesystem.

const roots: string[] = []
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
})

function attemptDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-attempt-'))
  roots.push(dir)
  return dir
}

function validIntent(): RootAcceptanceIntent {
  return {
    controlId: 'ctl-0001',
    platformOrigin: 'https://platform.example.com',
    route: 'direct_key:messages',
    memberId: 'member-1',
    sessionId: 'session-1',
    releaseRef: { path: '/opt/huizuo/release.bin', bytes: 128, sha256: 'a'.repeat(64) },
  }
}

it('fixes a valid intent as a frozen deep copy taken before any await', () => {
  const input = { ...validIntent(), releaseRef: { ...validIntent().releaseRef } }
  const fixed = fixedRootAcceptanceIntent(input)
  input.releaseRef.bytes = 999
  expect(fixed.releaseRef.bytes).toBe(128)
  expect(fixed.route).toBe('direct_key:messages')
  expect(Object.isFrozen(fixed)).toBe(true)
  expect(Object.isFrozen(fixed.releaseRef)).toBe(true)
})

it('preserves an explicitly selected proxy Messages route', () => {
  const fixed = fixedRootAcceptanceIntent({ ...validIntent(), route: 'platform_proxy:messages' })
  expect(fixed.route).toBe('platform_proxy:messages')
  expect(Object.isFrozen(fixed)).toBe(true)
})

it('rejects intents that violate the exact six-field shape or field rules', () => {
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), extra: 1 })).toThrow('invalid fixed intent')
  const missing: Record<string, unknown> = { ...validIntent() }
  delete missing.controlId
  expect(() => fixedRootAcceptanceIntent(missing)).toThrow('invalid fixed intent')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), memberId: '   ' })).toThrow('invalid fixed intent')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), route: 'direct_key:other' })).toThrow('invalid fixed intent')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), releaseRef: { path: '/opt/huizuo/release.bin', bytes: 0, sha256: 'a'.repeat(64) } })).toThrow('invalid fixed intent')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), releaseRef: { path: '/opt/huizuo/release.bin', bytes: 1.5, sha256: 'a'.repeat(64) } })).toThrow('invalid fixed intent')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), releaseRef: { path: '/opt/huizuo/release.bin', bytes: 128, sha256: 'A'.repeat(64) } })).toThrow('invalid fixed intent')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), releaseRef: { path: 'relative/release.bin', bytes: 128, sha256: 'a'.repeat(64) } })).toThrow('invalid fixed intent')
})

it('rejects origins with path, credentials, or a non-http(s) protocol', () => {
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), platformOrigin: 'https://platform.example.com/path' })).toThrow('invalid fixed origin')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), platformOrigin: 'https://user:pass@platform.example.com' })).toThrow('invalid fixed origin')
  expect(() => fixedRootAcceptanceIntent({ ...validIntent(), platformOrigin: 'ftp://platform.example.com' })).toThrow('invalid fixed origin')
})

it('trustedPath accepts only absolute normalized paths without NUL', () => {
  expect(trustedPath('/var/root/attempt.receipt')).toBe(true)
  expect(trustedPath('var/root/attempt.receipt')).toBe(false)
  expect(trustedPath('/var/root/../attempt.receipt')).toBe(false)
  expect(trustedPath('/var/root/at\0tempt.receipt')).toBe(false)
  expect(trustedPath(42)).toBe(false)
  expect(trustedPath(undefined)).toBe(false)
})

it('dispatch writes a durable 0600 receipt and the permit consumes exactly once', async () => {
  const dir = attemptDir()
  const marker = join(dir, 'attempt.receipt')
  const dispatch = createRootDispatchAttempt(marker, validIntent())
  const permit = await dispatch()
  const raw = await readFile(marker, 'utf8')
  expect(raw.endsWith('\n')).toBe(true)
  const receipt: unknown = JSON.parse(raw)
  expect(receipt).toHaveProperty('schemaVersion', 1)
  expect(receipt).toHaveProperty('recordKind', 'root.g4.controlled_question.dispatch_attempt')
  expect(receipt).toHaveProperty('state', 'ATTEMPTED')
  expect(receipt).toHaveProperty('retryAllowed', false)
  expect(receipt).toHaveProperty('startedAt', expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/))
  expect(receipt).toHaveProperty('intent', validIntent())
  expect((await stat(marker)).mode & 0o777).toBe(0o600)
  consumeRootDispatchPermit(permit)
  expect(() =>{  consumeRootDispatchPermit(permit) }).toThrow('permit unavailable')
})

it('denies replay from the same closure, from a fresh closure, and over a pre-existing marker', async () => {
  const dir = attemptDir()
  const marker = join(dir, 'attempt.receipt')
  const dispatch = createRootDispatchAttempt(marker, validIntent())
  await dispatch()
  await expect(dispatch()).rejects.toThrow('already attempted')
  const fresh = createRootDispatchAttempt(marker, validIntent())
  await expect(fresh()).rejects.toThrow('already attempted')

  const occupied = join(dir, 'occupied.receipt')
  writeFileSync(occupied, 'sentinel')
  await expect(createRootDispatchAttempt(occupied, validIntent())()).rejects.toThrow()
  expect(await readFile(occupied, 'utf8')).toBe('sentinel')
})

it('rejects forged permits and invalid attempt paths', async () => {
  expect(() =>{  consumeRootDispatchPermit(Object.create(null) as RootDispatchPermit) }).toThrow('permit unavailable')
  expect(() => createRootDispatchAttempt('relative/attempt.receipt', validIntent())).toThrow('invalid attempt path')
  await expect(readRootDispatchAttempt('relative/attempt.receipt', validIntent())).rejects.toThrow('invalid attempt path')
})

it('reads MISSING, ATTEMPTED, and UNKNOWN without ever authorizing a new dispatch', async () => {
  const dir = attemptDir()
  const marker = join(dir, 'attempt.receipt')
  await expect(readRootDispatchAttempt(marker, validIntent())).resolves.toBe('MISSING')
  await createRootDispatchAttempt(marker, validIntent())()
  await expect(readRootDispatchAttempt(marker, validIntent())).resolves.toBe('ATTEMPTED')
  await expect(readRootDispatchAttempt(marker, { ...validIntent(), memberId: 'member-2' })).resolves.toBe('UNKNOWN')

  const corrupt = join(dir, 'corrupt.receipt')
  writeFileSync(corrupt, '{not json')
  await expect(readRootDispatchAttempt(corrupt, validIntent())).resolves.toBe('UNKNOWN')

  const wrongKind = join(dir, 'wrong-kind.receipt')
  writeFileSync(wrongKind, JSON.stringify({ schemaVersion: 1, recordKind: 'other', state: 'ATTEMPTED', startedAt: new Date().toISOString(), intent: validIntent(), retryAllowed: false }) + '\n')
  await expect(readRootDispatchAttempt(wrongKind, validIntent())).resolves.toBe('UNKNOWN')
})
