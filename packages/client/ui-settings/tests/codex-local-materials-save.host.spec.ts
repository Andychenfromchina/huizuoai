// @vitest-environment node
/** Real profile persistence and SettingsController failures through the shipping editor. */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import type { ComponentType } from 'react'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { readProfilePatches, reconcileProfilePatches } from '@deepseek-ai/dsh-app-boot'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import SettingsController from '../../../api/settings-controller/src/index.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { ConfigFormController, ConfigForms } from '../src/client/config-form.ts'
import type { ConfigFormSnapshot } from '../src/client/config-form-types.ts'
import { SettingsSchemaService } from '../src/client/schema.ts'
import { SettingsDescribeMirror } from '../src/client/settings-mirror.ts'

// Host composition needs Node import.meta URLs. Supply only the DOM browser
// surface while retaining Node's module environment for the real Host chain.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'Event'] as const) {
  vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
}
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')
const { TestRemote } = await import('../../../test-support/client-runtime/src/remote.ts')
const { bindSnapshotSelector } = await import('../../ui-renderer/src/client/bind.ts')
afterAll(() => { dom.window.close(); vi.unstubAllGlobals() })

const namespace = 'baishang-local-materials-settings'
const originalRoot = '/materials/original'
const candidateRoot = '/materials/next'
interface Materials { defaultRoot: string }
interface RowProps {
  useLocalMaterials: ReturnType<typeof bindSnapshotSelector<ConfigFormSnapshot<Materials>>>
  read: () => ConfigFormSnapshot<Materials>
  mutate: (ops: readonly SettingsPathOpView[], revision?: number) => Promise<boolean>
  readMirror: SettingsDescribeMirror['getSnapshot']
  refresh: () => Promise<void>
  t: (key: string) => string
}

// Only the browser module carrier is supplied by the test. The row is the real
// shipped source, React identity and snapshot binding are the normal renderer's.
let LocalMaterialsRow: ComponentType<RowProps>
let applyMaterials: (ctx: object) => void
runInNewContext(readFileSync(resolve('app/input/packages/dsh-local-materials-settings/lib/client.js'), 'utf8'), {
  window: { __ModuleLoader__: { load(
    module: { factory: (require: (id: string) => object) => { LocalMaterialsRow: ComponentType<RowProps>; apply: (ctx: object) => void } },
  ) {
    const exported = module.factory((id) => {
      if (id !== 'react') throw new Error(`Unexpected browser dependency: ${id}`)
      return React
    })
    LocalMaterialsRow = exported.LocalMaterialsRow
    applyMaterials = exported.apply
  } } },
})

afterEach(() => { cleanup(); vi.restoreAllMocks() })

/** Adapt the outer Remote result envelope without replacing Host persistence. */
async function answer<T>(call: () => T | Promise<T>) {
  try { return { ok: true as const, value: await call() } }
  catch (error) {
    const failure = remoteErrorOf(error)
    if (!failure) throw error
    return { ok: false as const, error: failure }
  }
}

async function bench() {
  const fixture = await configurationFixture({
    hmr: false,
    schema: z.object({ ordinary: z.string().required(), token: z.string().role('secret'), defaultRoot: z.string().default(originalRoot).volatile() }),
  })
  // Add the test-owned form through the normal profile/Loader seam, keeping
  // ConfigEditor, schema validation, revision/CAS, writes and reconciliation real.
  writeFileSync(fixture.profile.patchPath, JSON.stringify([{ insert: [{
    id: namespace, name: 'cordis:probe', config: { ordinary: 'materials', defaultRoot: originalRoot },
  }] }]))
  await reconcileProfilePatches(fixture.ctx, readProfilePatches('test', fixture.profile), 'test')
  await fixture.ctx.plugin(SettingsController)
  const controller = fixture.ctx.settingsController
  const client = new Context()
  onTestFinished(() => client.fiber.dispose())
  const mutateCall = vi.fn((ns: string, ops: SettingsPathOpView[], revision?: number) => answer(() => controller.mutate(ns, ops, revision)))
  new TestRemote(client, {
    settings: { describe: () => answer(() => controller.describe()), mutate: mutateCall },
  })
  const mirror = new SettingsDescribeMirror(client)
  const schema = new SettingsSchemaService(client)
  const forms = new ConfigForms(client, { mirror, schema })
  const form = forms.get<Materials>(namespace)
  await mirror.load()
  expect(mirror.getSnapshot().error).toBeNull()
  expect(form.getSnapshot()).toMatchObject({ status: 'ready', writable: true, value: { defaultRoot: originalRoot } })
  return { ...fixture, client, controller, mutateCall, mirror, forms, form, schema }
}

function show({ forms }: Awaited<ReturnType<typeof bench>>) {
  let injection!: { hooks: { localMaterials: ReturnType<typeof forms.get<Materials>> } } & Omit<RowProps, 'useLocalMaterials' | 't'>
  // Exercise the real plugin registration; only the surrounding slot/locale
  // carrier is supplied here. In particular refresh and mutation come from it.
  applyMaterials({
    configForms: forms,
    effect: (effect: () => unknown) => effect(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name: string, register: () => void) =>{  register() },
      register: (slot: { inject: () => typeof injection }) => { injection = slot.inject(); return () => {} },
    },
  })
  const mutate = vi.fn(injection.mutate)
  const view = render(React.createElement(LocalMaterialsRow, {
    useLocalMaterials: bindSnapshotSelector(injection.hooks.localMaterials), read: injection.read, mutate,
    readMirror: injection.readMirror, refresh: injection.refresh, t: key => key,
  }))
  const input = view.getByRole('textbox') as HTMLInputElement
  const save = view.getByRole('button', { name: 'save' }) as HTMLButtonElement
  fireEvent.change(input, { target: { value: candidateRoot } })
  return { ...view, input, save, mutate }
}

describe('settings save disposition across the real controller and local-materials editor', () => {
  it('accepts only the normal committed write and matching readback', async () => {
    const scope = await bench()
    const ui = show(scope)
    fireEvent.click(ui.save)
    await waitFor(() => {
      expect(ui.getByRole('status').textContent).toBe('saved')
    })
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toContain(candidateRoot)
    expect(ui.input.value).toBe(candidateRoot)
    expect(ui.save.disabled).toBe(true)
  })

  it('keeps a real CAS conflict as definitely unwritten and preserves the draft for manual readback', async () => {
    const scope = await bench()
    const ui = show(scope)
    await scope.controller.mutate(namespace, [{ op: 'set', path: ['defaultRoot'], value: '/materials/concurrent' }], scope.form.getSnapshot().revision)
    fireEvent.click(ui.save)
    await waitFor(() => {
      expect(ui.getByRole('alert').textContent).toBe('failed refused')
    })
    expect((await scope.mutateCall.mock.results[0]!.value)).toMatchObject({ ok: false, error: { code: 'settings/conflict' } })
    expect(readFileSync(scope.profile.patchPath, 'utf8')).not.toContain(candidateRoot)
    expect(ui.input.value).toBe(candidateRoot)
    fireEvent.click(ui.getByRole('button', { name: 'check' }))
    await waitFor(() => {
      expect(ui.getByRole('status').textContent).toBe('checked')
    })
    expect(ui.input.value).toBe(candidateRoot)
    expect(ui.container.textContent).toContain('/materials/concurrent')
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
  })

  it('keeps controller namespace validation rejection as definitely unwritten', async () => {
    const scope = await bench()
    const invalid = new ConfigFormController<Materials>(scope.client, { namespace: '' }, scope.mirror, scope.schema)
    onTestFinished(() => invalid.dispose())
    const before = readFileSync(scope.profile.patchPath, 'utf8')
    await expect(invalid.mutate([{ op: 'set', path: ['defaultRoot'], value: candidateRoot }], undefined, { rejectUncertain: true })).resolves.toBe(false)
    expect((await scope.mutateCall.mock.results[0]!.value)).toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toBe(before)
  })

  it('does not turn a committed write followed by a generic Host failure into a safe refusal', async () => {
    const scope = await bench()
    const actual = scope.ctx.settings.mutate.bind(scope.ctx.settings)
    vi.spyOn(scope.ctx.settings, 'mutate').mockImplementation(async (...args) => {
      await actual(...args)
      throw new Error('post-commit reconciliation outcome unavailable')
    })
    const ui = show(scope)
    fireEvent.click(ui.save)
    await waitFor(() => {
      expect(ui.getByRole('alert').textContent).toBe('failed transport')
    })
    expect((await scope.mutateCall.mock.results[0]!.value)).toMatchObject({ ok: false, error: { code: 'settings/rejected' } })
    await expect(ui.mutate.mock.results[0]!.value).rejects.toMatchObject({ code: 'settings/rejected' })
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toContain(candidateRoot)
    expect(ui.input.value).toBe(candidateRoot)
    expect(ui.input.disabled).toBe(true)
    expect(ui.save.disabled).toBe(true)
    fireEvent.click(ui.save)
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
    fireEvent.click(ui.getByRole('button', { name: 'check' }))
    await waitFor(() => {
      expect(ui.getByRole('status').textContent).toBe('currentMatches')
    })
    expect(ui.input.disabled).toBe(false)
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
  })

  it('preserves UNKNOWN when the real namespace disappears after persistence', async () => {
    const scope = await bench()
    const actual = scope.ctx.settings.mutate.bind(scope.ctx.settings)
    const entry = scope.ctx.configEditor.entries().find(row => row.options.id === namespace)!
    vi.spyOn(scope.ctx.settings, 'mutate').mockImplementation(async (...args) => {
      await actual(...args)
      entry.parent.remove(entry.options.id)
    })
    await expect(scope.form.mutate([{ op: 'set', path: ['defaultRoot'], value: candidateRoot }], undefined, { rejectUncertain: true })).rejects.toMatchObject({ code: 'gateway/internal' })
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toContain(candidateRoot)
    expect(scope.form.getSnapshot().status).toBe('unavailable')
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
  })

  it('preserves the existing boolean contract for callers that do not opt into uncertainty rejection', async () => {
    const scope = await bench()
    const actual = scope.ctx.settings.mutate.bind(scope.ctx.settings)
    vi.spyOn(scope.ctx.settings, 'mutate').mockImplementation(async (...args) => {
      await actual(...args)
      throw new Error('post-commit outcome unavailable')
    })
    await expect(scope.form.set('defaultRoot', candidateRoot)).resolves.toBe(false)
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toContain(candidateRoot)
    expect(scope.form.getSnapshot().value?.defaultRoot).toBe(candidateRoot)
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
  })

  it('fixes the uncertainty policy when queued instead of retaining the mutable options object', async () => {
    const scope = await bench()
    const actual = scope.ctx.settings.mutate.bind(scope.ctx.settings)
    vi.spyOn(scope.ctx.settings, 'mutate').mockImplementation(async (...args) => {
      await actual(...args)
      throw new Error('post-commit outcome unavailable')
    })
    const options = { rejectUncertain: true }
    const pending = scope.form.mutate([{ op: 'set', path: ['defaultRoot'], value: candidateRoot }], undefined, options)
    options.rejectUncertain = false
    await expect(pending).rejects.toMatchObject({ code: 'settings/rejected' })
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toContain(candidateRoot)
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
  })

  it('keeps a lost Remote acknowledgement uncertain until an explicit current-state read', async () => {
    const scope = await bench()
    scope.mutateCall.mockImplementationOnce(async (ns, ops, revision) => {
      await scope.controller.mutate(ns, ops, revision)
      throw new RemoteError('gateway/internal', 'connection lost after sending the mutation', {})
    })
    const ui = show(scope)
    fireEvent.click(ui.save)
    await waitFor(() => {
      expect(ui.getByRole('alert').textContent).toBe('failed transport')
    })
    expect(ui.input.value).toBe(candidateRoot)
    expect(ui.save.disabled).toBe(true)
    expect(readFileSync(scope.profile.patchPath, 'utf8')).toContain(candidateRoot)
    await act(async () => { fireEvent.click(ui.getByRole('button', { name: 'check' })) })
    await waitFor(() => {
      expect(ui.getByRole('status').textContent).toBe('currentMatches')
    })
    expect(scope.mutateCall).toHaveBeenCalledTimes(1)
  })
})
