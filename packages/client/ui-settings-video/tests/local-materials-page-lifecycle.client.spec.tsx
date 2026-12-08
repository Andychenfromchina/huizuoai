// @vitest-environment jsdom
/** Exercise the actual page, normal material plugin and renderer-owned slot lifecycle. */
import * as React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import type { Context } from '@deepseek-ai/cordis'
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { apply, inject } from '../src/client/index.ts'

afterEach(cleanup)

const identity = { ownerKey: 'host-owner', ownerEpoch: 'epoch-a', defaultsRevision: 'defaults-a' }
const draft = { draftId: 'draft-subtitle', version: 1, target: { kind: 'subtitle', ratio: '9:16' },
  task: null, scope: 'global', style: {}, dirty: false }

async function setup() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('zh')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const material = stubConfigForm<{ defaultRoot: string }>()
  material.publish({ status: 'ready', value: { defaultRoot: '/tmp/materials' }, revision: 1, writable: true })
  const refresh = vi.fn(async () => {})
  const mirror = createSnapshotStore({ error: null, view: { namespaces: [
    { ns: 'baishang-local-materials-settings', value: { defaultRoot: '/tmp/materials' }, revision: 1 },
  ] } })
  runtime.ctx.provide('configForms', { get: () => material.scope,
    describe: () => mirror, refresh } as never)
  const member = createSnapshotStore({ allowed: true, ownerKey: 'member-a', generation: '1' })
  runtime.ctx.provide('uiWorkspace', { directoryAccess: member } as never)
  const guards = new Set<() => boolean>()
  runtime.ctx.provide('layout', { selectPanel: vi.fn(), registerNavigationGuard: (guard: () => boolean) => {
    guards.add(guard); return () => { guards.delete(guard) }
  } } as never)
  const call = vi.fn(async (request: { action: string; projection?: string }) => {
    if (request.action === 'read' && request.projection === 'metadata') return { ok: true,
      value: { ok: true, action: 'read', ...identity, draft,
        styles: { subtitle: {}, subtitleRatios: {}, covers: {}, editing: {} },
        platforms: [], currentTask: null, samples: [] } }
    if (request.action === 'read' && request.projection === 'fonts') return { ok: true,
      value: { ok: true, action: 'read', ...identity, fonts: [], limits: {} } }
    throw new Error(`Unexpected RPC: ${request.action}/${request.projection ?? ''}`)
  })
  runtime.remote.provideNamespaces({ videoSettings: { call } })
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } },
    ({ renderSlot }) => <>{renderSlot('main', {}, { entryKey: 'video' })}</>)
  await runtime.mount({ inject: [...inject], apply })
  let materialsPlugin: { inject: string[]; apply: (ctx: Context) => void } | undefined
  runInNewContext(readFileSync(resolve('app/input/packages/dsh-local-materials-settings/lib/client.js'), 'utf8'), {
    window: { confirm: vi.fn(() => false), __ModuleLoader__: { load(
      module: { factory: (require: (id: string) => typeof React) => typeof materialsPlugin },
    ) {
      materialsPlugin = module.factory((id) => { if (id !== 'react') throw new Error(id); return React })
    } } },
  })
  if (!materialsPlugin) throw new Error('Materials plugin did not register')
  const materials = await runtime.mount(materialsPlugin)
  const view = runtime.renderRoot()
  await waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  await act(async () => {})
  return { runtime, view, material, refresh, mirror, member, guards, call, materials }
}

it.each(['synchronous', 'asynchronous'])('keeps a %s initial refresh failure visible and recovers by read only', async (mode) => {
  const { view, material, refresh, mirror } = await setup()
  await act(async () => { material.publish({ status: 'loading', value: undefined, revision: undefined, writable: false }) })
  if (mode === 'synchronous') refresh.mockImplementationOnce(() => { throw new Error('settings refresh unavailable') })
  else refresh.mockRejectedValueOnce(new Error('settings refresh unavailable'))
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toContain('重新加载失败，草稿已保留。') })
  expect(view.getByRole('textbox', { name: '本地素材' })).toBeTruthy()
  expect(view.container.querySelector('[data-slot-error]')).toBeNull()
  refresh.mockImplementationOnce(async () => {
    material.publish({ status: 'ready', value: { defaultRoot: '/tmp/recovered' }, revision: 2, writable: true })
    mirror.set({ error: null, view: { namespaces: [
      { ns: 'baishang-local-materials-settings', value: { defaultRoot: '/tmp/recovered' }, revision: 2 },
    ] } })
  })
  fireEvent.click(view.getByRole('button', { name: '重新加载' }))
  await waitFor(() => { expect((view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement).value).toBe('/tmp/recovered') })
  expect(view.queryByRole('alert')).toBeNull()
  expect(material.mutate).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('preserves a draft and does not write when the save preflight read throws', async () => {
  const { view, material } = await setup()
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  const input = view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement
  fireEvent.change(input, { target: { value: '/tmp/preserved-draft' } })
  const read = vi.spyOn(material.scope, 'getSnapshot')
  read.mockImplementationOnce(() => { throw new Error('settings read unavailable') })
  fireEvent.click(view.getByRole('button', { name: '保存' }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toContain('读取设置失败，本次未发起保存；草稿已保留。') })
  expect(input.value).toBe('/tmp/preserved-draft')
  expect(material.mutate).not.toHaveBeenCalled()
  expect(view.container.querySelector('[data-slot-error]')).toBeNull()
  fireEvent.click(view.getByRole('button', { name: '核对保存结果（保留草稿）' }))
  await waitFor(() => { expect(view.getByText('已读取最新设置，草稿已保留。请核对后再保存。')).toBeTruthy() })
  expect(input.value).toBe('/tmp/preserved-draft')
  expect(material.mutate).not.toHaveBeenCalled()
})

it('does not let a late initial read failure replace a successful manual reload', async () => {
  const { view, material, refresh, mirror } = await setup()
  let rejectInitial: ((error: Error) => void) | undefined
  refresh.mockImplementationOnce(() => new Promise((_, reject) => { rejectInitial = reject }))
  await act(async () => { material.publish({ status: 'loading', value: undefined, revision: undefined, writable: false }) })
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  refresh.mockImplementationOnce(async () => {
    material.publish({ status: 'ready', value: { defaultRoot: '/tmp/latest-read' }, revision: 2, writable: true })
    mirror.set({ error: null, view: { namespaces: [
      { ns: 'baishang-local-materials-settings', value: { defaultRoot: '/tmp/latest-read' }, revision: 2 },
    ] } })
  })
  fireEvent.click(view.getByRole('button', { name: '重新加载' }))
  await waitFor(() => { expect((view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement).value).toBe('/tmp/latest-read') })
  await act(async () => { rejectInitial?.(new Error('late read failure')) })
  expect(view.queryByRole('alert')).toBeNull()
  expect(view.container.querySelector('[data-slot-error]')).toBeNull()
  expect(material.mutate).not.toHaveBeenCalled()
})

it('renders the actual materials form through the normal parent and keeps a draft across tabs', async () => {
  const { view, material } = await setup()
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  const input = view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement
  expect(input.value).toBe('/tmp/materials')
  fireEvent.change(input, { target: { value: '/tmp/edited-materials' } })
  fireEvent.click(view.getByRole('tab', { name: '默认字幕' }))
  expect(view.queryByRole('textbox', { name: '本地素材' })).toBeNull()
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  expect(view.getByRole('textbox', { name: '本地素材' })).toBe(input)
  expect(input.value).toBe('/tmp/edited-materials')
  expect(material.mutate).not.toHaveBeenCalled()
  expect(view.container.querySelector('[data-slot-error]')).toBeNull()
})

it('keeps an unavailable materials service visible and permits a later normal read', async () => {
  const { view, material, refresh } = await setup()
  await act(async () => { material.publish({ status: 'loading', value: undefined, revision: undefined, writable: false }) })
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  expect((view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement).disabled).toBe(true)
  expect(view.getByText('设置当前不可用')).toBeTruthy()
  expect(view.getByRole('button', { name: '重新加载' })).toBeTruthy()
  await waitFor(() => { expect(refresh).toHaveBeenCalledTimes(1) })
  await act(async () => { material.publish({ status: 'ready', value: { defaultRoot: '/tmp/reconnected' }, revision: 2, writable: true }) })
  expect((view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement).value).toBe('/tmp/reconnected')
  expect(view.queryByText('设置当前不可用')).toBeNull()
})

it('shows the parent fallback if the normal materials registration is unloaded', async () => {
  const { view, materials } = await setup()
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  expect(view.getByRole('textbox', { name: '本地素材' })).toBeTruthy()
  await materials.dispose()
  expect(view.queryByRole('textbox', { name: '本地素材' })).toBeNull()
  expect(view.getByText('本地素材设置暂不可用，请检查配置服务。')).toBeTruthy()
})

it('preserves an in-flight save through tab changes and never resends it', async () => {
  const { view, material, guards } = await setup()
  let resolveWrite: ((accepted: boolean) => void) | undefined
  material.mutate.mockImplementationOnce(() => new Promise((resolve) => { resolveWrite = resolve }))
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  fireEvent.change(view.getByRole('textbox', { name: '本地素材' }), { target: { value: '/tmp/updated' } })
  fireEvent.click(view.getByRole('button', { name: '保存' }))
  expect([...guards].some(guard => !guard())).toBe(true)
  fireEvent.click(view.getByRole('tab', { name: '默认字幕' }))
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  expect((view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement).value).toBe('/tmp/updated')
  expect((view.getByRole('button', { name: '保存中…' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => {
    material.publish({ value: { defaultRoot: '/tmp/updated' }, revision: 2 })
    resolveWrite?.(true)
  })
  expect(view.getByText('设置已保存；目录可用性未验证。')).toBeTruthy()
  expect(material.mutate).toHaveBeenCalledTimes(1)
})

it('does not reuse another member draft when the parent ownership generation changes', async () => {
  const { view, material, member } = await setup()
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  fireEvent.change(view.getByRole('textbox', { name: '本地素材' }), { target: { value: '/tmp/previous-member-draft' } })
  await act(async () => {
    material.publish({ value: { defaultRoot: '/tmp/current-member' }, revision: 2 })
    member.set({ allowed: true, ownerKey: 'member-b', generation: '2' })
  })
  fireEvent.click(view.getByRole('tab', { name: '本地素材' }))
  expect((view.getByRole('textbox', { name: '本地素材' }) as HTMLInputElement).value).toBe('/tmp/current-member')
  expect(material.mutate).not.toHaveBeenCalled()
})
