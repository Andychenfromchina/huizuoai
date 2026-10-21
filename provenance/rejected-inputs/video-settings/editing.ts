/** Editable preferences and generation plans; no execution or provider calls. */
import type { EditingPreferences, GenerationPlan } from './types.ts'

function fail(field: string): never { throw Object.assign(new Error(field), { code: 'INVALID_STYLE' }) }
function object(value: unknown, keys: string[], field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(field)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    if (typeof key !== 'string' || !keys.includes(key) || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail(field)
  }
  if (Object.keys(value).length !== keys.length) fail(field)
  return value as Record<string, unknown>
}
function numeric(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(field)
  return value
}
function text(value: unknown, max: number, field: string, empty = false): string {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail(field)
  return value
}
function choice(value: unknown, values: readonly string[], field: string): string {
  if (typeof value !== 'string' || !values.includes(value)) fail(field)
  return value
}
function bool(value: unknown, field: string): boolean { if (typeof value !== 'boolean') fail(field); return value }
function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || value.length > 256 || Reflect.ownKeys(value).length !== value.length + 1) fail(field)
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) fail(field)
  }
  return value
}
function mode(value: unknown): unknown {
  if (!value || typeof value !== 'object') return undefined
  return Object.getOwnPropertyDescriptor(value, 'mode')?.value
}

export function classicEditing(): EditingPreferences {
  return { pace: 'natural', pause: 'moderate', targetDuration: { mode: 'smart' }, color: { mode: 'auto' },
    audio: { originalEnabled: true, originalVolume: 1, music: { mode: 'none' } } }
}
export function validateEditing(value: unknown): EditingPreferences {
  const v = object(value, ['pace', 'pause', 'targetDuration', 'color', 'audio'], 'editing')
  choice(v.pace, ['soothing', 'natural', 'tight'], 'pace')
  choice(v.pause, ['preserve', 'moderate', 'tight'], 'pause')
  const durationMode = mode(v.targetDuration)
  const duration = object(v.targetDuration, durationMode === 'smart' ? ['mode'] : ['mode', 'minSeconds', 'maxSeconds'], 'targetDuration')
  choice(duration.mode, ['smart', 'range'], 'targetDuration.mode')
  if (duration.mode === 'range') {
    const min = numeric(duration.minSeconds, Number.MIN_VALUE, 600, 'targetDuration.minSeconds')
    numeric(duration.maxSeconds, min, 600, 'targetDuration.maxSeconds')
  }
  const colorMode = mode(v.color)
  const color = object(v.color, colorMode === 'custom' ? ['mode', 'brightness', 'contrast', 'saturation'] : ['mode'], 'color')
  choice(color.mode, ['auto', 'original', 'custom'], 'color.mode')
  if (color.mode === 'custom') for (const key of ['brightness', 'contrast', 'saturation']) numeric(color[key], 0, 2, 'color.' + key)
  const audio = object(v.audio, ['originalEnabled', 'originalVolume', 'music'], 'audio')
  bool(audio.originalEnabled, 'audio.originalEnabled'); numeric(audio.originalVolume, 0, 2, 'audio.originalVolume')
  const musicMode = mode(audio.music)
  const music = object(audio.music, musicMode === 'none' ? ['mode'] : ['mode', 'sourceId', 'volume'], 'audio.music')
  choice(music.mode, ['none', 'selected'], 'audio.music.mode')
  if (music.mode === 'selected') { text(music.sourceId, 128, 'audio.music.sourceId'); numeric(music.volume, 0, 2, 'audio.music.volume') }
  return structuredClone(value) as EditingPreferences
}

export function classicGeneration(): GenerationPlan {
  return { provider: null, ratio: '9:16', resolution: '720p', duration: { mode: 'fixed', seconds: 5 },
    generateAudio: true, count: 1, format: 'mp4', roles: [], references: [], shots: [] }
}
/** Field validity is independent from current capability/readiness inspection. */
export function validateGeneration(value: unknown): GenerationPlan {
  const v = object(value, ['provider', 'ratio', 'resolution', 'duration', 'generateAudio', 'count', 'format', 'roles', 'references', 'shots'], 'generation')
  if (v.provider !== null) {
    const p = object(v.provider, ['configId', 'revision', 'model', ...(v.provider && typeof v.provider === 'object' && Object.hasOwn(v.provider, 'endpointId') ? ['endpointId'] : [])], 'provider')
    for (const field of ['configId', 'revision', 'model']) text(p[field], 512, 'provider.' + field)
    if (Object.hasOwn(p, 'endpointId') && p.endpointId !== null) text(p.endpointId, 512, 'provider.endpointId')
  }
  text(v.ratio, 64, 'ratio'); text(v.resolution, 64, 'resolution')
  const durationMode = mode(v.duration)
  const duration = object(v.duration, durationMode === 'auto' ? ['mode'] : ['mode', 'seconds'], 'duration')
  choice(duration.mode, ['auto', 'fixed'], 'duration.mode')
  if (duration.mode === 'fixed') numeric(duration.seconds, Number.MIN_VALUE, 600, 'duration.seconds')
  bool(v.generateAudio, 'generateAudio')
  if (v.count !== 1 || v.format !== 'mp4') fail('generation.output')
  const roleIds = new Set<string>(), sourceIds = new Set<string>(), shotIds = new Set<string>()
  for (const item of list(v.roles, 'roles')) {
    const role = object(item, ['roleId', 'roleRevision'], 'role')
    const id = text(role.roleId, 128, 'roleId'); text(role.roleRevision, 256, 'roleRevision')
    if (roleIds.has(id)) fail('duplicate roleId'); roleIds.add(id)
  }
  for (const item of list(v.references, 'references')) {
    const reference = object(item, ['sourceId', 'kind'], 'reference')
    const id = text(reference.sourceId, 128, 'sourceId')
    choice(reference.kind, ['image', 'video', 'audio'], 'reference.kind')
    if (sourceIds.has(id)) fail('duplicate sourceId'); sourceIds.add(id)
  }
  for (const item of list(v.shots, 'shots')) {
    const shot = object(item, ['id', 'roleId', 'voice', 'text', 'durationSeconds', 'referenceSourceIds'], 'shot')
    const id = text(shot.id, 128, 'shot.id')
    if (shotIds.has(id)) fail('duplicate shot.id'); shotIds.add(id)
    if (shot.roleId !== null) text(shot.roleId, 128, 'shot.roleId')
    choice(shot.voice, ['video', 'doubao', 'none'], 'shot.voice'); text(shot.text, 10000, 'shot.text', true)
    if (shot.durationSeconds !== null) numeric(shot.durationSeconds, Number.MIN_VALUE, 600, 'shot.durationSeconds')
    const refs = list(shot.referenceSourceIds, 'shot.referenceSourceIds')
    for (const ref of refs) text(ref, 128, 'shot.referenceSourceIds')
    if (new Set(refs).size !== refs.length) fail('duplicate shot.referenceSourceIds')
  }
  return structuredClone(value) as GenerationPlan
}

/** Changing a discriminant starts a new branch; partial updates keep other fields. */
export function patchPreferences<T>(before: T, patch: unknown, validate: (value: unknown) => T): T {
  const merge = (base: unknown, changed: unknown): unknown => {
    if (!changed || typeof changed !== 'object' || Array.isArray(changed)) return changed
    const descriptors = Object.getOwnPropertyDescriptors(changed)
    for (const key of Reflect.ownKeys(changed)) {
      const descriptor = Object.getOwnPropertyDescriptor(changed, key)!
      if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
        || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('patch')
    }
    if (![Object.prototype, null].includes(Object.getPrototypeOf(changed))) fail('patch')
    const old = base && typeof base === 'object' && !Array.isArray(base) ? base as Record<string, unknown> : {}
    const branchChanged = Object.hasOwn(descriptors, 'mode') && descriptors.mode!.value !== old.mode
    const next: Record<string, unknown> = branchChanged ? {} : { ...old }
    for (const [key, descriptor] of Object.entries(descriptors)) next[key] = merge(next[key], descriptor.value)
    return next
  }
  return validate(merge(before, patch))
}
