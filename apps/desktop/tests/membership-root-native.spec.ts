import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BaseWindow, Dialog, MessageBoxOptions } from 'electron'
import type { DesktopHostProcess } from '../src/host-process.ts'
import type { RootAcceptanceIntent, RootAcceptanceReceipt } from '../src/membership-root-attempt.ts'
import { createRootAcceptanceNativeActions } from '../src/membership-root-native.ts'

// The native seam drives two explicit macOS dialog actions against a real intent
// file; the spec uses real temporary files and records dialog/host interactions.

const roots: string[] = []
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
})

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

function armedReceipt(): RootAcceptanceReceipt {
  const { controlId, platformOrigin, memberId, sessionId, releaseRef } = validIntent()
  return { controlId, platformOrigin, memberId, sessionId, releaseRef, state: 'armed' }
}

function intentFile(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-intent-'))
  roots.push(dir)
  const file = join(dir, 'intent.json')
  writeFileSync(file, body)
  return file
}

function attemptPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'root-attempt-'))
  roots.push(dir)
  return join(dir, 'attempt.receipt')
}

function dialogStub(file: string, confirmResponses: number[], openCanceled = false) {
  const confirmOptions: MessageBoxOptions[] = []
  const showOpenDialog = vi.fn(async () => ({ canceled: openCanceled, filePaths: [file] }))
  const showMessageBox = vi.fn(async (windowOrOptions: BaseWindow | MessageBoxOptions, windowOptions?: MessageBoxOptions) => {
    const options = 'webContents' in windowOrOptions ? windowOptions : windowOrOptions
    if (options === undefined) throw new Error('message-box options missing')
    if (!('message' in options)) throw new Error('message-box payload missing')
    confirmOptions.push(options)
    return { response: confirmResponses.shift() ?? 0, checkboxChecked: false }
  })
  const dialog: Pick<Dialog, 'showOpenDialog' | 'showMessageBox'> = { showOpenDialog, showMessageBox }
  return { dialog, showOpenDialog, showMessageBox, confirmOptions }
}

function hostStub(receipt: RootAcceptanceReceipt) {
  const execute = vi.fn(async () => receipt)
  const bindRootAcceptanceOnce = vi.fn(async (_intent: RootAcceptanceIntent, _path: string) => execute)
  const host = { bindRootAcceptanceOnce } as unknown as DesktopHostProcess
  return { host, bindRootAcceptanceOnce, execute }
}

it('returns null without binding when the open dialog is canceled', async () => {
  const stub = dialogStub('unused.json', [], true)
  const { host, bindRootAcceptanceOnce } = hostStub(armedReceipt())
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => host, attemptPath(), () => true)
  await expect(actions.loadIntent()).resolves.toBeNull()
  expect(stub.showMessageBox).not.toHaveBeenCalled()
  expect(bindRootAcceptanceOnce).not.toHaveBeenCalled()
  await expect(actions.execute()).rejects.toThrow('未完成本次绑定')
})

it('treats confirm-cancel as unspent and keeps the action retryable', async () => {
  const file = intentFile(JSON.stringify(validIntent()))
  const stub = dialogStub(file, [0, 1])
  const { host, bindRootAcceptanceOnce } = hostStub(armedReceipt())
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => host, attemptPath(), () => true)
  await expect(actions.loadIntent()).resolves.toBeNull()
  expect(bindRootAcceptanceOnce).not.toHaveBeenCalled()
  const bound = await actions.loadIntent()
  expect(bound?.state).toBe('bound')
  expect(bindRootAcceptanceOnce).toHaveBeenCalledTimes(1)
})

it('binds the exact file bytes once and pins the digest in the confirm copy', async () => {
  const body = JSON.stringify(validIntent())
  const file = intentFile(body)
  const stub = dialogStub(file, [1])
  const { host, bindRootAcceptanceOnce } = hostStub(armedReceipt())
  const path = attemptPath()
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => host, path, () => true)
  const bound = await actions.loadIntent()
  expect(bound?.state).toBe('bound')
  expect(bound?.bodySha256).toBe(createHash('sha256').update(body).digest('hex'))
  expect(bound?.bodyBytes).toBe(Buffer.byteLength(body))
  expect(bound?.intent).toEqual(validIntent())
  expect(bindRootAcceptanceOnce).toHaveBeenCalledTimes(1)
  expect(bindRootAcceptanceOnce.mock.calls[0]?.[0]).toEqual(validIntent())
  expect(bindRootAcceptanceOnce.mock.calls[0]?.[1]).toBe(path)
  const confirm = stub.confirmOptions[0]
  expect(confirm?.detail).toContain(createHash('sha256').update(body).digest('hex'))
  expect(confirm?.detail).toContain('不启用限额、不提交问答、不代表扣费')
})

it('refuses a second bind once one intent is bound', async () => {
  const file = intentFile(JSON.stringify(validIntent()))
  const stub = dialogStub(file, [1])
  const { host } = hostStub(armedReceipt())
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => host, attemptPath(), () => true)
  await actions.loadIntent()
  await expect(actions.loadIntent()).rejects.toThrow('已绑定或操作进行中')
})

it('execute consumes the armed action exactly once and pins the quota-only copy', async () => {
  const file = intentFile(JSON.stringify(validIntent()))
  const stub = dialogStub(file, [1, 1])
  const receipt = armedReceipt()
  const { host, execute } = hostStub(receipt)
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => host, attemptPath(), () => true)
  await actions.loadIntent()
  await expect(actions.execute()).resolves.toBe(receipt)
  const quotaConfirm = stub.confirmOptions[1]
  expect(quotaConfirm?.detail).toContain('仅启用限额，不自动提交问答')
  await expect(actions.execute()).rejects.toThrow('执行权已耗用')
  expect(execute).toHaveBeenCalledTimes(1)
})

it('refuses every action while the gate is disabled, before any dialog', async () => {
  const file = intentFile(JSON.stringify(validIntent()))
  const stub = dialogStub(file, [1])
  const { host } = hostStub(armedReceipt())
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => host, attemptPath(), () => false)
  await expect(actions.loadIntent()).rejects.toThrow('当前不可用')
  expect(stub.showOpenDialog).not.toHaveBeenCalled()
})

it('rejects dispatch when the original host changed after binding', async () => {
  const file = intentFile(JSON.stringify(validIntent()))
  const stub = dialogStub(file, [1, 1])
  const first = hostStub(armedReceipt())
  const second = hostStub(armedReceipt())
  let current = first.host
  const actions = createRootAcceptanceNativeActions(stub.dialog, () => current, attemptPath(), () => true)
  await actions.loadIntent()
  current = second.host
  await expect(actions.execute()).rejects.toThrow('原 Host 已变更，拒绝派发')
  expect(first.execute).not.toHaveBeenCalled()
})

it('rejects oversized and malformed intent files during binding', async () => {
  const oversized = intentFile(JSON.stringify({ ...validIntent(), pad: 'x'.repeat(20 * 1024) }))
  const stubA = dialogStub(oversized, [1])
  const { host: hostA } = hostStub(armedReceipt())
  await expect(createRootAcceptanceNativeActions(stubA.dialog, () => hostA, attemptPath(), () => true).loadIntent()).rejects.toThrow('大小无效')

  const malformed = intentFile('{not json')
  const stubB = dialogStub(malformed, [1])
  const { host: hostB } = hostStub(armedReceipt())
  await expect(createRootAcceptanceNativeActions(stubB.dialog, () => hostB, attemptPath(), () => true).loadIntent()).rejects.toThrow(SyntaxError)
})
