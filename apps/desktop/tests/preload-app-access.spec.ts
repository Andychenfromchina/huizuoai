// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DESKTOP_IPC, type DshDesktopProductApi } from '../src/ipc.ts'

// Restored base/R71 access-slot, extension-setup, and runtime-identity members
// of the preload product API, exercised through the same Electron bridge mock
// pattern as preload-app.spec.ts.

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), off: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}))
vi.mock('electron', () => electron)
vi.mock('../src/preload-platform.ts', () => ({ markDocumentPlatform: vi.fn(), syncWindowFullscreen: vi.fn() }))
vi.mock('../src/preload-theme.ts', () => ({ syncNativeTheme: vi.fn() }))
vi.mock('../src/preload-windows.ts', () => ({ syncWindowsAppearance: vi.fn() }))
vi.mock('../src/preload-mandatory-overlay.ts', () => ({ installMandatoryUpdateOverlay: vi.fn() }))

beforeEach(() => { vi.stubGlobal('process', { ...process, isMainFrame: true }) })
afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.resetModules() })

it('keeps the restored channel names private and stable', () => {
  expect(DESKTOP_IPC.extensionSetup).toBe('dsh-desktop:extension-setup')
  expect(DESKTOP_IPC.runtimeIdentity).toBe('dsh-desktop:runtime-identity')
})

it('exposes the access-slot marker and extension setup bridge to the application document', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  const prepared = { status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: false, opened: false }
  const identity = { status: 'recorded', buildNumber: '91', buildId: 'abc' }
  electron.ipcRenderer.invoke.mockImplementation(async (channel: string) => {
    if (channel === DESKTOP_IPC.extensionSetup) return prepared
    if (channel === DESKTOP_IPC.runtimeIdentity) return identity
    throw new Error(`unexpected invoke: ${channel}`)
  })
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as DshDesktopProductApi
  expect(api.requireAccess).toBe(true)
  await expect(api.extensionSetup.install()).resolves.toEqual(prepared)
  await expect(api.runtimeIdentity?.read()).resolves.toEqual(identity)
  expect(electron.ipcRenderer.invoke.mock.calls).toEqual([[DESKTOP_IPC.extensionSetup], [DESKTOP_IPC.runtimeIdentity]])
})

it('withholds the restored members from non-application documents', async () => {
  vi.stubGlobal('location', new URL('dsh-app://shell/plugin-manager.html'))
  await import('../src/preload-app.ts')
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')?.[1] as Record<string, unknown>
  expect(api).toEqual({ protocolVersion: 1 })
  expect(api).not.toHaveProperty('requireAccess')
  expect(api).not.toHaveProperty('extensionSetup')
  expect(api).not.toHaveProperty('runtimeIdentity')
})
