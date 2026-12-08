// @vitest-environment jsdom
import * as React from 'react'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { webcrypto } from 'node:crypto'
import { Readable } from 'node:stream'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import * as store from '@deepseek-ai/dsh-client-store'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

type Navigate = (id: string, target?: { tab: string }) => void
type SlotDeclaration = { name: string; key?: string; id?: string; inject?: () => Record<string, unknown> }
type Panel = React.ComponentType<Record<string, unknown>>
type Slot = SlotDeclaration & { component: Panel }
type DesktopPlugin = { apply: (context: object) => void }
type DeliveryPlugin = DesktopPlugin & {
  technicalFailureUi: {
    readinessRefusal: (input: { schema_version: string; pipeline: string; items: object[] }) => object | null
    ReadinessRefusal: React.ComponentType<{ value: { readiness: object | null }; name: string; openPage: Navigate }>
  }
}
function desktopPlugin(name: 'dsh-delivery-results'): DeliveryPlugin
function desktopPlugin(name: 'dsh-character-settings'): DesktopPlugin
function desktopPlugin(name: string) {
  const entry = resolve(process.env.CANDIDATE_ROOT ?? '.', 'app/input/packages', name, 'lib/client.js')
  let plugin: DesktopPlugin | undefined
  const loader = { load({ factory }: { factory: (require: (id: string) => object) => DesktopPlugin }) {
    plugin = factory(id => id === 'react' ? React : id === '@deepseek-ai/dsh-client-store' ? store : {})
  } }
  const target = { __ModuleLoader__: loader, addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window) }
  runInNewContext(readFileSync(entry, 'utf8'), { __proto__: globalThis, window: target }, { filename: entry })
  if (!plugin) throw new Error(`Module did not register: ${name}`)
  return plugin
}

it('opens Ark video models from the original refusal and plan, keeping general model and role routes', () => {
  const slots = new Map<string, Slot>(), handlers = new Map<string, (...args: unknown[]) => void>()
  const emit = vi.fn((topic:string, ...args:unknown[]) => handlers.get(topic)?.(...args))
  const member = { allowed:true,ownerKey:'member',generation:1 }
  const ctx = { uiConversation: { events: { register() {} } }, inject() {}, emit,
    effect: (mount:()=>void,label:string) => { if (label === 'character main navigation') mount() },
    on: (topic:string, listener:(...args: unknown[]) => void) => handlers.set(topic, listener),
    layout: { selectPanel:vi.fn(() => true) }, uiWorkspace:{ directoryAccess:{ getSnapshot:()=>member } },
    slots: { inject: (_:string, fn: () => void) =>{  fn() }, register: (slot:SlotDeclaration, component:Panel) =>
      slots.set(slot.id ?? slot.key ?? slot.name, { ...slot, component }) } }
  const delivery = desktopPlugin('dsh-delivery-results'), characters = desktopPlugin('dsh-character-settings')
  delivery.apply(ctx); characters.apply(ctx)
  const openPage = slots.get('@baishang-ai/dsh-delivery-results/technical-failure')!.inject!().openPage as Navigate
  const { readinessRefusal, ReadinessRefusal } = delivery.technicalFailureUi
  const items = [
    { id:'credential', state:'blocked', page:'models', code:'CREDENTIAL_NOT_CONFIGURED' },
    { id:'provider', state:'blocked', page:'models', code:'PROVIDER_BINDING_UNAVAILABLE' },
    { id:'model_reachable', state:'blocked', page:'models', code:'MODEL_UNAVAILABLE' },
    { id:'role_persona', state:'blocked', page:'characters', code:'ROLE_NOT_FOUND' },
  ]
  const readiness = readinessRefusal({ schema_version:'huizuo-readiness.v1',pipeline:'generation',items })
  const card = render(<ReadinessRefusal value={{ readiness }} name="seedance_generate" openPage={openPage} />)
  const buttons = card.getAllByRole('button'), main = slots.get('characters')!
  fireEvent.click(buttons[0]!)
  expect(ctx.layout.selectPanel).toHaveBeenCalledWith('characters')
  const hooks = main.inject!().hooks as { roleNavigation: { getSnapshot: () => { target?: { tab: string } } } }
  const navigation = hooks.roleNavigation.getSnapshot().target
  for (const button of buttons.slice(1)) fireEvent.click(button)
  expect(emit.mock.calls.map(call => call.filter(value => value !== undefined))).toEqual([
    ['settings/open-section','characters',{ tab:'videoModels' }], ['settings/open-section','characters',{ tab:'videoModels' }],
    ['settings/open-section','models'], ['settings/open-section','characters'],
  ])
  card.unmount()
  const DramaPage = main.component
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no external requests')))
  const props = { t:(key:string)=>key, useMemberAccess:()=>member, openSection:emit,
    renderSlot: (key:string, owner:{ openSection: Navigate }) => key === 'settings.characters.plan'
      ? <button onClick={()=>{ owner.openSection('models') }}>Configure plan provider</button>
      : key === 'settings.characters.videoModels' ? <span>Ark video model controls</span> : null }
  const view = render(<DramaPage {...props} navigation={navigation} />)
  expect(view.getByRole('tab',{ name:'videoModels' }).getAttribute('aria-selected')).toBe('true')
  expect(view.getByRole('tabpanel',{ name:'videoModels' }).textContent).toContain('Ark video model controls')
  view.rerender(<DramaPage {...props} navigation={{ draftId:'original' }} />)
  fireEvent.click(view.getByRole('button',{ name:'Configure plan provider' }))
  expect(view.getByRole('tab',{ name:'videoModels' }).getAttribute('aria-selected')).toBe('true')
})

it('opens the saved model on the original tab, edits a Flash draft and retains its six settings across model changes', async () => {
  const slots = new Map<string, Slot>()
  const member = { allowed:true,ownerKey:'test-settings',generation:1 }
  const captured = { layout:{ registerNavigationGuard:()=>()=>{} },uiConversation:{ events:{ register(){} } },inject(){},effect(){},on(){},
    uiWorkspace:{ directoryAccess:{ getSnapshot:()=>member } },slots:{ inject:(_:string,fn:()=>void)=>{ fn() },
      register:(slot:SlotDeclaration,component:Panel)=>slots.set(slot.id??slot.name,{ ...slot,component }) } }
  desktopPlugin('dsh-character-settings').apply(captured)
  const slot = slots.get('baishang-video-providers')!, Component = slot.component
  const props={ ...slot.inject!(),t:(s:string)=>s,useMemberAccess:()=>member }
  const defaults={ ratio:'9:16',resolution:'720p',format:'mp4',duration:30,seconds:30,generateAudio:true,count:1 }
  const flash='doubao-seedance-2-5-flash-261115', standard='doubao-seedance-2-5-260628'
  const config={ ok:true,revision:'0'.repeat(64),availableModels:[standard,flash],defaultConfigId:'legacy-standard',flashDefaults:defaults,
    providers:[{ id:'legacy-standard',name:'Old',model:standard,endpointId:'ep-ready',endpointModel:flash,credential:{ configured:true },verification:[] }] }
  const fetches=vi.fn(async()=>({ ok:true,json:async()=>config }))
  vi.stubGlobal('fetch',fetches)
  Object.defineProperty(navigator,'locks',{ configurable:true,value:{ request:async(_:string,fn:()=>Promise<unknown>)=>fn() } })
  const view=render(<Component {...props}/>)
  try {
    const saved=await view.findByDisplayValue('Old')
    expect(saved).toBeTruthy()
    expect((view.getByRole('radio',{ name:'Seedance 2.5' }) as HTMLInputElement).checked).toBe(true)
    expect(view.getByRole('alert').textContent).toContain('videoEndpointWrong Seedance 2.5 Flash')
    expect(view.queryByText('presetTitle')).toBeNull()
    expect(view.getByText('keyConfigured · keyNeedsVerify')).toBeTruthy()
    fireEvent.click(view.getByText('videoAdd'))
    expect(view.getByText('keyNotConfigured · keyUnverified')).toBeTruthy()
    expect(view.getByText('9:16｜720P｜MP4｜30presetSec｜presetVoiced｜1presetItems')).toBeTruthy()
    fireEvent.click(view.getByText('presetTitle'))
    const option=(name:string,value:string)=>view.container.querySelector('input[name="'+name+'"][value="'+value+'"]')!
    fireEvent.click(option('flash-count','8'))
    fireEvent.click(option('flash-seconds','24'))
    fireEvent.click(option('flash-duration','auto'))
    fireEvent.click(option('video-provider-model',standard))
    expect(view.queryByText('presetTitle')).toBeNull()
    fireEvent.click(option('video-provider-model',flash))
    expect(view.getByText('9:16｜720P｜MP4｜presetAuto｜presetVoiced｜8presetItems')).toBeTruthy()
    fireEvent.click(view.getByText('presetTitle'))
    fireEvent.click(option('flash-duration','fixed'))
    expect(view.getByText('9:16｜720P｜MP4｜24presetSec｜presetVoiced｜8presetItems')).toBeTruthy()
    const details=view.getByText('presetTitle').closest('details')!
    details.open=true
    fireEvent.keyDown(details,{ key:'Escape' })
    expect(details.open).toBe(false)
    expect(document.activeElement).toBe(details.querySelector('summary'))
    expect(fetches.mock.calls.length).toBe(1)
  } finally { localStorage.clear(); Reflect.deleteProperty(navigator,'locks') }
})

type RoleOwner = { accountOwner: { platformOrigin: string; memberId: string }; assertCurrent: () => void }
type RoleSnapshot = { revision: string; config: { characters: { id: string; arkExcludedConfigIds: string[] }[] } }
type RoleStore = {
  read: (owner: RoleOwner) => Promise<RoleSnapshot>
  mutate: (input: { action: 'createCharacter'; expectedRevision: string; character: object }, owner: RoleOwner) => Promise<RoleSnapshot>
  readPreparationBinding: (name: string, revision: undefined, configId: string, ref: string, owner: RoleOwner) => Promise<object>
  resolveVideoBinding: (name: string, revision: string, configId: string, ref: string, owner: RoleOwner) =>
  Promise<{ personAssetId: string; voiceAssetId: string }>
}
type RoleRequest = Readable & { url: string; method: string; headers: Record<string, string>; socket: { remoteAddress: string } }
type RoleRoute = (req: RoleRequest, res: { writeHead: (code: number) => void; end: (json: string) => void }) => Promise<unknown>

async function roleEditor() {
  const lib = '../../../../app/input/packages/dsh-character-settings/lib/'
  const { apply } = createRequire(import.meta.url)(lib + 'index.js') as { apply: (context: object, options: { storagePath: string }) => void }
  const directory = await realpath(await mkdtemp(resolve(tmpdir(), 'ark-role-editor-')))
  onTestFinished(() => rm(directory, { recursive:true, force:true }))
  const auth = { accountOwner:{ platformOrigin:'https://qa.invalid', memberId:'role-owner' }, assertCurrent(){} }
  const a = { id:'legacy-ark', name:'Ark A', credentialRef:'ARK_API_KEY', revision:'legacy' }
  const b = { id:'10000000-0000-4000-8000-000000000002', name:'Ark B',
    credentialRef:'BAISHANG_VIDEO_' + 'B'.repeat(32) + '_API_KEY', revision:'b'.repeat(64) }
  const providers = [a,b].map((profile, index) => ({ ...profile, ownership:'owned', credential:{ configured:true },
    model:index === 0 ? 'doubao-seedance-2-0-260128' : 'doubao-seedance-2-5-flash-261115' }))
  const routes = new Map<string, RoleRoute>(), services = new Map<string, unknown>()
  const disposers: Array<()=>void> = []
  services.set('membershipSession', { captureBusinessSession:()=>auth,getSessionGeneration:()=>1 })
  services.set('arkProviderConfigs', {
    readCurrent:async()=>({ providers,defaultConfigId:a.id }),
    read:async()=>({ providers,defaultConfigId:a.id }), describeBinding:async()=>({ configured:true }),
    resolveActiveSelection:async ({ configId,revision }:{ configId:string;revision:string })=>{
      const profile = providers.find(p=>p.id === configId && p.revision === revision)!
      return { configId, revision, credentialRef:profile.credentialRef, model:profile.model, endpointId:null, schemaVersion:1,
        kind:'volcengine-ark', baseUrl:'https://ark.cn-beijing.volces.com/api/v3' }
    },
  })
  apply({ get:(name:string)=>services.get(name), provide:(name:string,value:unknown)=>services.set(name,value),on(){},
    effect:(mount:()=>unknown)=>{const dispose=mount(); if (typeof dispose === 'function') disposers.push(dispose as () => void)},
    webServer:{ register:({ path,handler }:{ path:string;handler:RoleRoute })=>{
      routes.set(path,handler);return ()=>routes.delete(path)} } },
  { storagePath:resolve(directory,'characters.json') })
  onTestFinished(()=>{for(const dispose of disposers.reverse()) dispose()})
  const route = routes.get('/api/baishang/characters')!
  const roles = services.get('characterSettings') as RoleStore
  const requests: { action: string; character?: object }[] = []
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', async (url:string, opts:RequestInit={}) => {
    if (url === '/api/baishang/video-providers') return Response.json({ ok:true,revision:'c'.repeat(64),providers,defaultConfigId:a.id })
    if (opts.body != null && typeof opts.body !== 'string') throw new Error('Expected a JSON request')
    const body = opts.body ?? ''
    if (body) requests.push(JSON.parse(body) as { action: string; character?: object })
    const request = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      url,method:opts.method ?? 'GET',headers:{ host:'localhost',origin:'http://localhost','content-type':'application/json' },
      socket:{ remoteAddress:'127.0.0.1' },
    })
    let status = 0, data = ''
    await route(request, { writeHead(code:number) {status=code}, end(json:string) {data=json} })
    return new Response(data,{ status })
  })
  const member = { allowed:true,ownerKey:'role-owner',generation:1 }
  const slots = new Map<string,Panel>()
  let locale:Record<string,string> = {}
  desktopPlugin('dsh-character-settings').apply({ uiConversation:{ events:{ register(){} } }, inject(){}, on(){},
    locale:{ register:(_:string, messages:{ zh:Record<string,string> })=>{locale=messages.zh} },
    effect:(fn:()=>void,label:string)=>{if (['character main navigation','baishang-character-settings: locale'].includes(label)) fn()},
    uiWorkspace:{ directoryAccess:{ getSnapshot:()=>member } },layout:{},
    slots:{ inject:(_:string,fn:()=>void)=>{ fn() }, register:(slot:SlotDeclaration,component:Panel)=>
      slots.set(slot.id??slot.key??slot.name,component) } })
  const Page = slots.get('characters')!
  const open = () => render(<Page t={(key:string)=>locale[key] ?? key} useMemberAccess={()=>member} renderSlot={()=>null}/>)
  return { roles, auth, a, b, providers, requests, open }
}

it('opens a legacy manual role to all member configs by default and excludes or restores only the chosen config', async () => {
  const { roles, auth, a, b, providers, requests, open } = await roleEditor()
  const start = await roles.mutate({ action:'createCharacter', expectedRevision:(await roles.read(auth)).revision,
    character:{ name:'大陈',description:'测试角色',arkProviderConfigId:a.id,arkProviderCredentialRef:a.credentialRef,
      arkPersonId:'person-one',arkVoiceId:'voice-one' } }, auth)
  const id = start.config.characters[0]!.id
  const readAssets = (profile:typeof a) => roles.readPreparationBinding('大陈', undefined, profile.id, profile.credentialRef, auth)
  const original = { roleId:id, personAssetId:'person-one', voiceAssetId:'voice-one' }
  expect(await readAssets(b)).toMatchObject(original)
  providers[1]!.credential.configured = false
  let view = open()
  const openRole = async () => {
    const edit = await view.findByRole('button',{ name:'编辑角色 大陈' })
    expect(view.queryByText(/默认适用于当前会员已有和新增的方舟账号及配置/)).toBeNull()
    fireEvent.click(edit)
    expect(view.queryByText(/默认适用于当前会员已有和新增的方舟账号及配置/)).toBeNull()
    expect(view.queryByText(/具体账号能否使用此形象和声音/)).toBeNull()
    expect(view.queryByRole('list',{ name:'角色就绪状态' })).toBeNull()
    expect(view.getByRole('button',{ name:'查看更换影响' })).toBeTruthy()
    fireEvent.click(view.getByText('高级绑定设置'))
  }
  await openRole()
  expect(view.getByRole('button',{ name:'排除 Ark A' })).toBeTruthy()
  fireEvent.click(view.getByRole('button',{ name:'排除 Ark B' }))
  expect(await view.findByRole('button',{ name:'恢复 Ark B' })).toBeTruthy()
  expect(view.getByText('Ark B · 已排除')).toBeTruthy()
  const after = (await roles.read(auth)).config.characters[0]!
  expect(after).toMatchObject({ id,arkProviderConfigId:a.id,arkExcludedConfigIds:[b.id] })
  await expect(readAssets(b)).rejects.toMatchObject({ code:'ROLE_CONFIG_EXCLUDED' })
  expect(await readAssets(a)).toMatchObject(original)
  expect(requests.filter(req=>req.action === 'updateCharacter').map(req=>req.character)).toEqual([
    { arkConfigExclusion:{ configId:b.id,revision:b.revision,credentialRef:b.credentialRef,excluded:true } }])
  view.unmount()
  const c = { ...providers[1]!, id:'10000000-0000-4000-8000-000000000003',name:'Ark C',
    model:'doubao-seedance-2-5-260628',credentialRef:'BAISHANG_VIDEO_' + 'C'.repeat(32) + '_API_KEY' }
  providers.push(c)
  expect(await readAssets(c)).toMatchObject(original)
  view = open()
  await openRole()
  expect(view.getByRole('button',{ name:'排除 Ark C' })).toBeTruthy()
  fireEvent.click(view.getByRole('button',{ name:'恢复 Ark B' }))
  expect(await view.findByRole('button',{ name:'排除 Ark B' })).toBeTruthy()
  const restored = (await roles.read(auth)).config.characters[0]!
  expect(restored.id).toBe(id)
  expect(restored.arkExcludedConfigIds).toEqual([])
  expect(await readAssets(b)).toMatchObject(original)
  expect(requests.filter(req=>req.action === 'updateCharacter')).toHaveLength(2)
  const fields = view.container.querySelectorAll('input[type="password"]')
  fireEvent.change(fields[0]!,{ target:{ value:'person-updated' } })
  expect(view.queryByRole('list',{ name:'角色就绪状态' })).toBeNull()
  fireEvent.click(view.getByRole('button',{ name:'检查本地配置' }))
  expect(await view.findByText('本地检查不可用，请稍后重新检查。')).toBeTruthy()
  fireEvent.click(view.getByRole('button',{ name:'保存角色' }))
  await vi.waitFor(async()=>{
    const { revision, config } = await roles.read(auth)
    expect(config.characters).toHaveLength(1)
    const primary = await roles.resolveVideoBinding('大陈',revision,a.id,a.credentialRef,auth)
    expect([primary.personAssetId,primary.voiceAssetId]).toEqual(['person-updated','voice-one'])
  })
})

it('keeps Sophie editable across configurations without printing a model list in the library or editor', async () => {
  const { roles, auth, open } = await roleEditor()
  await roles.mutate({ action:'createCharacter', expectedRevision:(await roles.read(auth)).revision,
    character:{ name:'苏菲',description:'',builtinAssets:{
      source:'BUNDLED_ARK_PUBLIC', catalogVersion:'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c',
      avatar:{ groupId:'group-20260720212443-bhfbz',assetId:'asset-20260720212443-9sv82' },
      voice:{ assetId:'asset-20260224190657-4vxtg' } } } },auth)
  const view = open()
  const edit = await view.findByRole('button',{ name:'编辑角色 苏菲' })
  expect(view.queryByText(/各方舟账号均可使用/)).toBeNull()
  fireEvent.click(edit)
  expect(view.queryByText(/各方舟账号均可使用/)).toBeNull()
  expect(view.queryByLabelText('方舟资产所属配置')).toBeNull()
})

it('keeps real and public creation controls visible without permanent scope or setup instructions', async () => {
  const { open } = await roleEditor()
  const view = open()
  fireEvent.click(await view.findByText('筛选与管理'))
  fireEvent.click(view.getByRole('button',{ name:'添加真人角色' }))
  expect(view.getByRole('button',{ name:'选择本地图片' })).toBeTruthy()
  expect(view.queryByText(/默认适用于当前会员|请先在方舟完成认证/)).toBeNull()
  fireEvent.click(view.getByRole('button',{ name:'取消' }))
  fireEvent.click(await view.findByRole('button',{ name:'创建角色' }))
  expect(view.getByRole('button',{ name:'更改视频模型' })).toBeTruthy()
  expect(view.queryByText(/各方舟账号均可使用/)).toBeNull()
})
