// @vitest-environment jsdom
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import * as React from 'react'
import { readFileSync } from 'node:fs'
import { runInThisContext } from 'node:vm'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as clientStore from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'

// The desktop JavaScript plugin declares this slot on its characters panel.
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'settings.characters.videoModels': { kind: 'single'; scope: 'root'; owner: { active: boolean; openSection: (id: string) => void } }
  }
}

const arkPath = '../../../../app/input/packages/dsh-ark-generation/lib/'
type ProviderView = { id: string; name: string; flashPreset: object }
type CreateConfig = { action: 'create'
  expectedRevision: string
  operationId: string
  name: string
  kind: 'volcengine-ark'
  model: string
  endpointId: null }
type SetDefault = { action: 'set-default'; expectedRevision: string; id: string }
type Owner = { platformOrigin: string; memberId: string }
type Binding = { model: string; configId: string; revision: string; credentialRef: string }
type Verification = { binding: Binding; verificationKind: string; operationId: string }
interface ProviderStore {
  read(): Promise<{ revision: string; providers: ProviderView[]; defaultConfigId: string | null }>
  mutate(input: CreateConfig): Promise<{ revision: string; pending: { configId: string; credentialRef: string } }>
  mutate(input: SetDefault): Promise<{ revision: string }>
  activate(input: { operationId: string; expectedRevision: string }): Promise<object>
  select(id: string, model: string): Promise<Binding>
  recordVerification(input: Verification): Promise<unknown>
  resolveBinding(binding: Binding): Promise<Binding>
}
type ProviderModule = {
  createVideoProviderStore: (options: {
    path: string
    captureOwner: () => { accountOwner: Owner; assertCurrent: () => void }
    describeCredential: () => object
    queryCredentialWrite: (ref: string, op: string) => Promise<object>
    readVerification: (input: Verification) => Promise<object>
  }) => ProviderStore
}
type ProviderRequest = Readable & { method: string; headers: Record<string, string>; socket: { remoteAddress: string } }
type RouteModule = {
  createVideoProviderRoute: (store: ProviderStore) =>
  (req: ProviderRequest, res: { writeHead: (code: number) => void; end: (json: string) => void }) => Promise<unknown>
}
function requestBody(options?: RequestInit) {
  if (options?.body == null) return ''
  if (typeof options.body !== 'string') throw new Error('Expected a JSON text request')
  return options.body
}
function requestAction(options?: RequestInit): string {
  const value: unknown = JSON.parse(requestBody(options))
  if (!value || typeof value !== 'object' || !('action' in value) || typeof value.action !== 'string') {
    throw new Error('No action in the settings request')
  }
  return value.action
}
const { createVideoProviderStore } = await import(new URL(arkPath + 'provider-config.js', import.meta.url).href) as ProviderModule
const { createVideoProviderRoute } = await import(new URL(arkPath + 'provider-route.js', import.meta.url).href) as RouteModule
const flash = 'doubao-seedance-2-5-flash-261115'
const sample = 'local-qa-credential-unused'
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

async function setup(withSaved: boolean) {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const member = clientStore.createSnapshotStore({ allowed: true, ownerKey: 'qa-member-A', generation: '1' })
  const account = () => ({ platformOrigin: 'https://example.invalid', memberId: member.getSnapshot().ownerKey })
  const written = new Set<string>()
  const credentials = {
    set: vi.fn(async (_ref: string, _value: string, op: string) => { written.add(op); return { ok: true } }),
    queryWrite: vi.fn(async (ref: string, operationId: string) => ({ ok: true,
      value: { ref, operationId, status: written.has(operationId) ? 'confirmed' : 'not-attempted' } })),
  }
  const directory = await mkdtemp(join(tmpdir(), 'flash-settings-ui-'))
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
  let result = { status: 'passed', verifiedAt: 1 }
  const store = createVideoProviderStore({ path: join(directory, 'providers.json'),
    captureOwner: () => { const owner = account(); return { accountOwner: owner, assertCurrent() {
      if (owner.memberId !== account().memberId) throw new Error('Member changed')
    } } },
    describeCredential: () => ({ configured: true, writable: true, source: 'os-secure' }),
    queryCredentialWrite: async (ref: string, op: string) => ({
      ...(await credentials.queryWrite(ref, op)).value,
      accountOwner: account(),
    }),
    readVerification: async (
      { binding, verificationKind, operationId }: Verification,
    ) =>
      ({ ...binding, modelId: binding.model, accountOwner: account(), verificationKind, operationId, ...result }),
  })
  let savedId: string
  if (withSaved) {
    const operationId = randomUUID()
    const prepared = await store.mutate({ action: 'create', operationId, expectedRevision: (await store.read()).revision,
      kind: 'volcengine-ark', name: 'QA saved A', model: flash, endpointId: null })
    savedId = prepared.pending.configId
    written.add(operationId)
    await store.activate({ operationId, expectedRevision: prepared.revision })
    await store.recordVerification({ binding: await store.select(prepared.pending.configId, flash),
      verificationKind: 'model-call', operationId: 'fixture-call' })
  }

  const route = createVideoProviderRoute(store)
  const requests = vi.fn(async (path: string, options: RequestInit = {}) => {
    if (path !== '/api/baishang/video-providers') throw new Error('Unexpected settings request')
    const body = requestBody(options)
    const req = Object.assign(Readable.from(body ? [body] : []), {
      method: options.method ?? 'GET', headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
    })
    let status = 0, data = ''
    await route(req, { writeHead(code: number) { status = code }, end(json: string) { data = json } })
    return new Response(data, { status })
  })
  vi.stubGlobal('fetch', requests)
  onTestFinished(() => {
    expect(requests.mock.calls.every(([path, opts]) =>
      path === '/api/baishang/video-providers' && !requestBody(opts).includes(sample))).toBe(true)
  })
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, fn: () => unknown) => fn() } })
  onTestFinished(() => { Reflect.deleteProperty(navigator, 'locks') })
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('zh')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('uiWorkspace', { directoryAccess: member } as never)
  runtime.ctx.provide('layout', { registerNavigationGuard: () => () => {}, selectPanel: () => true } as never)
  runtime.remote.provideNamespaces({ credentials })
  await runtime.root.declare({ 'settings.characters.videoModels': { kind: 'single', scope: 'root' } },
    owner => <>{owner.renderSlot('settings.characters.videoModels', { active: true, openSection: () => {} })}</>)
  const entry = resolve(process.env.CANDIDATE_ROOT ?? '.', 'app/input/packages/dsh-character-settings/lib/client.js')
  let plugin: { inject: string[]; apply: (ctx: Context) => void } | undefined
  const loader = { load(module: { factory: (require: (id: string) => typeof React | typeof clientStore) => NonNullable<typeof plugin> }) {
    plugin = module.factory((id) => { if (id === 'react') return React
      if (id === '@deepseek-ai/dsh-client-store') return clientStore
      throw new Error(id) })
  } }
  vi.stubGlobal('__ModuleLoader__', loader)
  runInThisContext(readFileSync(entry, 'utf8'), { filename: entry })
  if (!plugin) throw new Error('Video settings plugin did not register')
  await runtime.mount(plugin)
  const view = runtime.renderRoot()
  return { view, member, runtime, requests, credentials, store, recordFailedCheck: async () => {
    result = { status: 'failed', verifiedAt: 2 }
    await store.recordVerification({ binding: await store.select(savedId, flash),
      verificationKind: 'credential-check', operationId: 'fixture-recheck' })
  } }
}

const assertState = async (credential: string, verification: string) => {
  const label = credential + ' · ' + verification
  await waitFor(() => {
    expect(screen.getAllByRole('status').map(el => el.textContent)).toContain(label)
  })
}

it('opens the unconfigured Flash form and resumes or discards its unsaved credential', async () => {
  const { requests, credentials } = await setup(false)
  await assertState('未配置', '未验证')
  expect((screen.getByRole<HTMLInputElement>('radio', { name: /Seedance 2\.5 Flash/ })).checked).toBe(true)
  const key = screen.getByLabelText('API Key')
  expect(key.getAttribute('type')).toBe('password')
  fireEvent.change(key, { target: { value: sample } })
  await assertState('待保存', '待验证')
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(screen.queryByLabelText('API Key')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }))
  expect(screen.getByLabelText<HTMLInputElement>('API Key').value).toBe(sample)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  fireEvent.click(screen.getByRole('button', { name: '放弃草稿' }))
  await assertState('未配置', '未验证')
  expect(screen.getByLabelText<HTMLInputElement>('API Key').value).toBe('')
  expect(JSON.stringify(localStorage)).not.toContain(sample)
  expect(requests.mock.calls.every(([path, opts]) => path === '/api/baishang/video-providers' && !opts?.method)).toBe(true)
  expect(credentials.set).not.toHaveBeenCalled()
})

it('retains matched evidence for a rename, invalidates endpoint or key changes, and reopens the saved replacement pending verification', async () => {
  const { requests, credentials, view, runtime, store } = await setup(true)
  await assertState('已配置', '已验证')
  expect(screen.queryByLabelText('API Key')).toBeNull()
  fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: 'QA renamed A' } })
  await assertState('已配置', '已验证')
  fireEvent.click(screen.getByRole('radio', { name: /Seedance 2\.0/ }))
  await assertState('已配置', '待验证')
  fireEvent.click(screen.getByRole<HTMLInputElement>('radio', { name: /Seedance 2\.5 Flash/ }))
  await assertState('已配置', '已验证')
  const endpoint = screen.getByLabelText(/推理接入点/)
  fireEvent.change(endpoint, { target: { value: 'ep-qa-other' } })
  await assertState('已配置', '待验证')
  fireEvent.change(endpoint, { target: { value: '' } })
  await assertState('已配置', '已验证')
  fireEvent.click(screen.getByText('视频生成默认设置'))
  fireEvent.click(screen.getByRole('radio', { name: 'MOV' }))
  await assertState('已配置', '已验证')
  fireEvent.click(screen.getByRole('button', { name: /^更换(?:凭据|\s*Key)$/ }))
  await assertState('待更换', '待验证')
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: sample } })
  await assertState('待保存', '待验证')
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await assertState('已配置', '待验证')
  expect(credentials.set).toHaveBeenCalledTimes(1)
  expect(credentials.set.mock.calls[0]?.[1]).toBe(sample)
  expect((await store.read()).providers[0]!.flashPreset).toEqual({
    ratio: '9:16', resolution: '720p', format: 'mov', duration: 30, seconds: 30, generateAudio: true, count: 1,
  })
  const actions = requests.mock.calls.flatMap(([, opts]) => opts?.body ? [requestAction(opts)] : [])
  expect(actions).toEqual(['update', 'activate'])
  expect(JSON.stringify(localStorage)).not.toContain(sample)
  view.unmount()
  runtime.renderRoot()
  await assertState('已配置', '待验证')
  expect(screen.getByText('9:16｜720P｜MOV｜30秒｜有声｜1条')).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('配置名称').value).toBe('QA renamed A')
  expect(screen.queryByLabelText('API Key')).toBeNull()
})

it('drops the previous member’s draft key and verification when the same tab changes owner', async () => {
  const { member, credentials } = await setup(true)
  await assertState('已配置', '已验证')
  fireEvent.click(screen.getByRole('button', { name: /^更换(?:凭据|\s*Key)$/ }))
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: sample } })
  fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: 'only-A-draft' } })
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  await act(async () => { member.set({ allowed: true, ownerKey: 'qa-member-B', generation: '2' }) })
  await assertState('未配置', '未验证')
  expect(screen.getByLabelText<HTMLInputElement>('配置名称').value).toBe('')
  expect(screen.getByLabelText<HTMLInputElement>('API Key').value).toBe('')
  expect(screen.queryByDisplayValue('only-A-draft')).toBeNull()
  expect(screen.queryByText('已验证')).toBeNull()
  expect(credentials.set).not.toHaveBeenCalled()
})

it('removes the verified label on refresh when the same connection has a more recent failed check', async () => {
  const { recordFailedCheck, requests, credentials } = await setup(true)
  await assertState('已配置', '已验证')
  await recordFailedCheck()
  fireEvent.click(screen.getByRole('button', { name: '刷新配置' }))
  await assertState('已配置', '待验证')
  expect(requests.mock.calls.every(([, opts]) => !opts?.method)).toBe(true)
  expect(credentials.set).not.toHaveBeenCalled()
})

it('sets the selected saved configuration as default beside its selector and keeps the old binding', async () => {
  const { store, credentials, requests, view, runtime } = await setup(true)
  const original = (await store.read()).providers[0]!
  const operationId = randomUUID()
  const pending = await store.mutate({ action: 'create', operationId, expectedRevision: (await store.read()).revision,
    kind: 'volcengine-ark', name: 'QA saved B', model: flash, endpointId: null })
  await credentials.set(pending.pending.credentialRef, sample, operationId)
  await store.activate({ operationId, expectedRevision: pending.revision })
  const secondId = pending.pending.configId
  await store.mutate({ action: 'set-default', id: secondId, expectedRevision: (await store.read()).revision })
  const oldBinding = await store.select(secondId, flash)

  fireEvent.click(screen.getByRole('button', { name: '刷新配置' }))
  const selector = await screen.findByRole('combobox', { name: '切换配置' })
  fireEvent.change(selector, { target: { value: original.id } })
  const button = await screen.findByRole('button', { name: /^设为默认配置$/u })
  expect(button.closest('.bs-provider-heading')).toContain(selector)
  fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: 'QA unsaved name' } })
  expect((button as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('配置名称'), { target: { value: original.name } })
  await waitFor(() => {
    expect((button as HTMLButtonElement).disabled).toBe(false)
  })
  fireEvent.click(button)

  await waitFor(async () =>{  expect((await store.read()).defaultConfigId).toBe(original.id) })
  expect(await store.resolveBinding(oldBinding)).toEqual(oldBinding)
  expect(requests.mock.calls.flatMap(([, options]) => options?.body ? [requestAction(options)] : []))
    .toEqual(['set-default'])
  view.unmount()
  runtime.renderRoot()
  expect(await screen.findByRole('option', { name: 'QA saved A · 默认配置' })).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '默认配置' }).disabled).toBe(true)

  fireEvent.change(screen.getByRole('combobox', { name: '切换配置' }), { target: { value: secondId } })
  const originalFetch = requests
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    const response = await originalFetch(path, options)
    if (options?.method === 'POST' && requestAction(options) === 'set-default')
      throw new Error('Response lost after commit')
    return response
  })
  fireEvent.click(await screen.findByRole('button', { name: /^设为默认配置$/u }))
  await waitFor(async () =>{  expect((await store.read()).defaultConfigId).toBe(secondId) })
  expect(await store.resolveBinding(oldBinding)).toEqual(oldBinding)
  expect(await screen.findByRole('option', { name: 'QA saved B · 默认配置' })).toBeTruthy()
  expect(await screen.findByText('配置已保存')).toBeTruthy()
  expect(screen.queryByText(/视频配置保存结果未确认/)).toBeNull()
  expect(requests.mock.calls.flatMap(([, options]) => options?.body ? [requestAction(options)] : []))
    .toEqual(['set-default', 'set-default'])

  fireEvent.change(screen.getByRole('combobox', { name: '切换配置' }), { target: { value: original.id } })
  for (const failure of ['lost', 'conflict', 'unreadable']) {
    const attempt = vi.fn(async (path: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        if (failure === 'conflict') return new Response('{}', { status: 409 })
        throw new Error('Response lost before commit')
      }
      if (failure === 'unreadable') throw new Error('Readback unavailable')
      return originalFetch(path, options)
    })
    vi.stubGlobal('fetch', attempt)
    fireEvent.click(await screen.findByRole('button', { name: /^设为默认配置$/u }))
    expect(await screen.findByText(failure === 'conflict' ? /配置已变化/ : /视频配置保存结果未确认/)).toBeTruthy()
    expect(screen.queryByText('配置已保存')).toBeNull()
    expect(attempt.mock.calls.map(([, opts]) => opts?.method ?? 'GET')).toEqual(['POST', 'GET'])
    expect((await store.read()).defaultConfigId).toBe(secondId)
  }
})
