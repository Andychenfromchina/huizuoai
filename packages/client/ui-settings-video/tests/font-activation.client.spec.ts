/** The actual video-settings activation loads preview fonts without a dropdown gesture. */
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { expect, it, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import type { VideoSettingsInjected } from '../src/client/VideoSettings.tsx'

const Empty = () => null
const identity = { ownerKey: 'host-owner', ownerEpoch: 'epoch-a', defaultsRevision: 'defaults-a' }
const subtitleDraft = {
  draftId: 'draft-subtitle', version: 1, target: { kind: 'subtitle', ratio: '9:16' },
  task: null, scope: 'global', style: {}, dirty: false,
}

function assertActivationFace(value: Record<string, unknown>): asserts value is Pick<VideoSettingsInjected, 'activate' | 'deactivate' | 'preview' | 'hooks'> {
  if (typeof value.activate !== 'function' || typeof value.preview !== 'function' || typeof value.deactivate !== 'function' || value.hooks === null || typeof value.hooks !== 'object') {
    throw new Error('video settings activation actions were not registered')
  }
}

it('loads fonts after the real page activation and keeps the request out of the metadata projection', async () => {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const call = vi.fn(async (request: { action: string; projection?: string }) => {
    if (request.action === 'read' && request.projection === 'metadata') {
      return { ok: true, value: { ok: true, action: 'read', ...identity,
        draft: subtitleDraft, styles: { subtitle: {}, subtitleRatios: {}, covers: {}, editing: {} },
        platforms: [], currentTask: null, samples: [] } }
    }
    if (request.action === 'read' && request.projection === 'fonts') {
      return { ok: true, value: { ok: true, action: 'read', ...identity,
        fonts: [{ fontId: 'classic-cover-title', family: 'Classic Cover', style: 'normal', available: true }], limits: {} } }
    }
    throw new Error(`Unexpected request: ${request.action}/${request.projection ?? ''}`)
  })
  const videoSettings = { call }
  ctx.provide('remote', { videoSettings, $on: vi.fn(() => () => {}) } as never)
  ctx.provide('remote.videoSettings', videoSettings as never)
  ctx.provide('sessions', {
    list: createSnapshotStore({ ids: [], byId: {}, phase: 'ready', state: 'idle', projectionsBySession: {} }),
    retainInfo: () => createSnapshotStore({ retainedBy: {} }),
    subscribeStatus: () => () => {},
  } as never)
  ctx.provide('fileUpload', {} as never)
  ctx.provide('uiWorkspace', {
    directoryAccess: createSnapshotStore({ allowed: true, ownerKey: 'member-a', generation: '1' }),
  } as never)
  ctx.provide('layout', { selectPanel: vi.fn(), registerNavigationGuard: () => () => {} } as never)
  ctx.slots.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } } as never, Empty)
  try {
    await ctx.plugin({ inject: [...inject], apply }).await()
    const entry = ctx.slots.entries('main')[0]!
    const injected = entry.inject?.()
    if (injected === undefined) throw new Error('video settings actions were not registered')
    assertActivationFace(injected)
    await injected.activate()
    expect(call.mock.calls.map(([request]) => request.projection)).toEqual(['metadata', 'fonts'])
    expect(injected.hooks.videoSettings.getSnapshot().fontStatus).toBe('ready')
    expect(injected.hooks.videoSettings.getSnapshot().fonts[0]).toMatchObject({ fontId: 'classic-cover-title', available: true })
  } finally {
    await ctx.fiber.dispose()
  }
})


it('uses the existing Host preview and adjacent flow without re-versioning unchanged sample inputs', async () => {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx); locale.setLocale('zh'); ctx.provide('locale', locale)
  const target = { kind: 'cover', platform: 'douyin', orientation: 'vertical' }
  const selected = { ...subtitleDraft, draftId: 'cover-vertical', target }
  const adjacent = { ...selected, draftId: 'cover-horizontal', target: { ...target, orientation: 'horizontal' } }
  let previewSequence = 0
  const call = vi.fn(async (request: {
    action: string
    projection?: string
    draftId?: string
    ref?: {
      draftId: string
      version: number
    }
    source?: { sampleId: string }
  }) => {
    if (request.action === 'read' && request.projection === 'fonts')
      return { ok: true, value: { ok: true, action: 'read', ...identity, fonts: [], limits: {} } }
    if (request.action === 'read' && request.projection === 'capabilities')
      return { ok: true, value: { ok: true, action: 'read', ...identity, fonts: [], limits: {},
        sampleAvailability: { status: 'AVAILABLE', code: null }, samples: [{ sampleId: 'classic-cover-sample', kind: 'image' }] } }
    if (request.action === 'read')
      return { ok: true, value: { ok: true, action: 'read', ...identity,
        draft: request.draftId === adjacent.draftId ? adjacent : selected,
        styles: { subtitle: {}, subtitleRatios: {}, covers: {}, editing: {} }, platforms: [], currentTask: null } }
    if (request.action === 'openDraft') return { ok: true, value: { ok: true, action: 'openDraft', ...identity, draft: adjacent } }
    if (request.action === 'preview') {
      expect(request.source).toEqual({ sampleId: 'classic-cover-sample' })
      const draft = request.ref!.draftId === adjacent.draftId ? adjacent : selected
      const preview = { previewId: `preview-${++previewSequence}`, draftId: draft.draftId, draftVersion: 1,
        target: draft.target, sourceSha256: 'sample-sha', artifacts: [], measurements: {}, warnings: [], status: 'RENDERED_LOCAL' }
      return { ok: true, value: { ok: true, action: 'preview', ...identity, draft: { ...draft, preview }, preview } }
    }
    throw new Error(`Unexpected request ${request.action}`)
  })
  const videoSettings = { call }
  ctx.provide('remote', { videoSettings, $on: vi.fn(() => () => {}) } as never)
  ctx.provide('remote.videoSettings', videoSettings as never)
  ctx.provide('sessions', {
    list: createSnapshotStore({ ids: [], byId: {}, phase: 'ready', state: 'idle', projectionsBySession: {} }),
    retainInfo: () => createSnapshotStore({ retainedBy: {} }), subscribeStatus: () => () => {},
  } as never)
  ctx.provide('fileUpload', {} as never)
  ctx.provide('uiWorkspace', { directoryAccess: createSnapshotStore({ allowed: true, ownerKey: 'member-a', generation: '1' }) } as never)
  ctx.provide('layout', { selectPanel: vi.fn(), registerNavigationGuard: () => () => {} } as never)
  ctx.slots.register({ name: 'root', children: { main: { kind: 'keyed', scope: 'root' } } } as never, Empty)
  try {
    await ctx.plugin({ inject: [...inject], apply }).await()
    const injected = ctx.slots.entries('main')[0]!.inject?.()
    if (!injected) throw new Error('Missing actions')
    assertActivationFace(injected)
    await injected.activate()
    await injected.preview()
    const inputVersion = injected.hooks.videoSettings.getSnapshot().inputVersion
    expect(injected.hooks.videoSettings.getSnapshot().draft?.preview?.previewId).toBe('preview-1')
    expect(injected.hooks.videoSettings.getSnapshot().adjacentPreview?.previewId).toBe('preview-2')
    await injected.preview()
    expect(injected.hooks.videoSettings.getSnapshot().inputVersion).toBe(inputVersion)
    expect(injected.hooks.videoSettings.getSnapshot().draft?.preview?.previewId).toBe('preview-3')
    expect(injected.hooks.videoSettings.getSnapshot().adjacentPreview?.previewId).toBe('preview-4')
    expect(call.mock.calls.filter(([r]) => ['saveDefault', 'applyTask', 'patchDraft'].includes(r.action))).toEqual([])
    injected.deactivate()
  } finally { await ctx.fiber.dispose() }
})
