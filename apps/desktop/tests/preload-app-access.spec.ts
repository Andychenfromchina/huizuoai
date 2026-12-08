// @vitest-environment jsdom
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isSessionObservation, type SessionObservationRecord } from '../src/session-observation.ts'
import { DESKTOP_IPC, type DshDesktopProductApi } from '../src/ipc.ts'

// Restored base/R71 access-slot, extension-setup, and runtime-identity members
// of the preload product API, exercised through the same Electron bridge mock
// pattern as preload-app.spec.ts.

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn<(name: string, value: unknown) => void>() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), off: vi.fn(), send: vi.fn<(channel: string, entry: unknown) => void>() },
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


const observationMessage = 'old-message-id'
const observationSession = 'original-session-id'
const observationTarget = '15:' + [observationSession, observationMessage]
  .map(value => createHash('sha256').update(value).digest('hex')).join(':')
type ObservationBridge = {
  sequence: number
  record: (stage: string, message: string | null, occurrence: number | null, source: SessionObservationRecord['source'], session?: string) => unknown
}

function isObserver(value: unknown): value is ObservationBridge {
  return typeof value === 'object' && value !== null && 'record' in value && typeof value.record === 'function'
    && 'sequence' in value && typeof value.sequence === 'number'
}

function exposedObserver() {
  const value = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshSessionObservation')?.[1]
  if (!isObserver(value)) throw new Error('Missing observation bridge')
  return value
}

function receivedObservation(value: unknown) {
  if (!isSessionObservation(value)) throw new Error('Invalid observation record')
  return value
}

const observationArgument = '--dsh-session-observation=' + observationTarget

it('records only the selected message through the native observation bridge without disclosing its ID', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('process', { ...process, isMainFrame: true, argv: [...process.argv, observationArgument] })
  vi.stubGlobal('crypto', webcrypto)
  await import('../src/preload-app.ts')
  const bridge = exposedObserver()
  expect(Object.keys(bridge).sort()).toEqual(['record', 'sequence'])
  expect(bridge.sequence).toBe(15)
  const from = performance.now()
  expect(bridge.record('queued', observationMessage, 2, 'snapshot', observationSession)).toBeUndefined()
  bridge.record('owner-changed', null, null, null)
  bridge.record('dom-committed', observationMessage, null, null, 'another-session')
  bridge.record('dom-committed', observationMessage, null, null, observationSession)
  bridge.record('queued', 'another-message', 3, 'entry', observationSession)
  bridge.record('received-raw-body', observationMessage, 2, 'entry')
  bridge.record('owner-changed', observationMessage, null, null)
  const to = performance.now()
  await vi.waitFor(() =>{  expect(electron.ipcRenderer.send).toHaveBeenCalledTimes(3) })
  const records = electron.ipcRenderer.send.mock.calls.map(([channel, payload]) => {
    const record = receivedObservation(payload)
    expect(channel).toBe('dsh-desktop:session-observation')
    expect(record.monotonicMs).toBeGreaterThanOrEqual(from)
    expect(record.monotonicMs).toBeLessThanOrEqual(to)
    expect(record.timeOriginMs).toBe(performance.timeOrigin)
    expect(JSON.stringify(record)).not.toContain(observationMessage)
    expect(JSON.stringify(record)).not.toContain(observationSession)
    return record
  }).sort((a, b) => a.ordinal - b.ordinal)
  expect(records).toEqual([
    expect.objectContaining({ stage: 'queued', source: 'snapshot', occurrence: 2 }),
    expect.objectContaining({ stage: 'owner-changed', source: null, occurrence: null }),
    expect.objectContaining({ stage: 'dom-committed', source: null, occurrence: null }),
  ])
})

it('excludes another session sharing the target message ID and ignores missing session IDs at every message stage', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('process', { ...process, isMainFrame: true, argv: [...process.argv, observationArgument] })
  vi.stubGlobal('crypto', webcrypto)
  await import('../src/preload-app.ts')
  const bridge = exposedObserver()
  const stages = [
    'queued', 'queue-cancelled', 'queue-failed', 'dequeued', 'aborted-before-yield', 'yielded',
    'handle-disposed', 'generation-rejected', 'state-accepted', 'dom-committed',
  ]
  for (const stage of stages) {
    bridge.record(stage, observationMessage, 1, 'entry')
    bridge.record(stage, observationMessage, 2, 'entry', 'fork-of-original-session')
    bridge.record(stage, observationMessage, 3, 'entry', observationSession)
  }
  await vi.waitFor(() => {
    const matches = electron.ipcRenderer.send.mock.calls.filter(([, payload]) => receivedObservation(payload).occurrence === 3)
    expect(matches).toHaveLength(stages.length)
  })
  const records = electron.ipcRenderer.send.mock.calls.map(([, record]) => receivedObservation(record))
  expect(records.map(record => record.occurrence)).toEqual(stages.map(() => 3))
  expect(records.map(record => record.stage).sort()).toEqual(stages.sort())
})

it('does not interrupt an owner change if the local observation sink is unavailable', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('process', { ...process, isMainFrame: true, argv: [...process.argv, observationArgument] })
  vi.stubGlobal('crypto', webcrypto)
  await import('../src/preload-app.ts')
  const bridge = exposedObserver()
  electron.ipcRenderer.send.mockImplementationOnce(() => { throw new Error('renderer teardown') })
  expect(() => bridge.record('owner-changed', null, null, null)).not.toThrow()
})

it.each([
  ['dsh-app://app/', true, ''],
  ['dsh-app://app/', true, '--dsh-session-observation=15:invalid'],
  ['dsh-app://shell/plugin-manager.html', true, observationArgument],
  ['dsh-app://app/preview.html', true, observationArgument],
  ['dsh-app://app/', false, observationArgument],
])('withholds the session observer for %s, mainFrame=%s, argument=%s', async (url, main, arg) => {
  vi.stubGlobal('location', new URL(url))
  vi.stubGlobal('process', { ...process, isMainFrame: main, argv: [...process.argv, arg] })
  await import('../src/preload-app.ts')
  const exposed = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshSessionObservation')
  expect(exposed?.[1]).toBeNull()
})
