import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { constants as osConstants } from 'node:os'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { recordPerformance } from './performance.ts'
import { canonicalJson, createDefaultStyles, styleSha256, validateStyle, validateStyles, validateTarget, targetFromKey } from './style.ts'
import type { GenerationCostPolicyInput, Draft, JsonValue, RenderReceipt, RenderSnapshot, Style, Styles, TaskRef } from './types.ts'

export interface TaskVersion {
  operationId?: string
  reservationId?: string
  workId?: string
  requestDigest?: string
  inputAuthorityRevision?: number
  inputUploadBindings?: JsonValue
  inputAuthorityDependencies?: JsonValue
  version: number
  snapshotId: string
  snapshotSha256: string
  requestSha256: string
  outputRoot: string
  status: 'FROZEN' | 'RENDERED' | 'FAILED'
  receipt?: RenderReceipt
}
export interface RenderAttempt {
  inputDigest: string
  inputRevision: string
  sourceDigest: string
  phase: 'CLAIMED' | 'REJECTED_BEFORE_MEDIA' | 'EFFECTS_POSSIBLE'
}
export interface TaskState {
  renderOperations?: Record<string, { revision: number; attempts: RenderAttempt[]; completedIngestResumed?: true }>

  task: TaskRef
  overrides: Record<string, Style>
  versions: TaskVersion[]
  createdDefaults?: { revision: string; styles: Styles; unselectedFontTargets?: string[] }
  /** Prospective defaults adopted for a verified unexecuted or completed local legacy task; never historical creation settings. */
  adoptedDefaults?: { revision: string; styles: Styles; adoptedAt: number }
  /** Only a Host tool execution can register the session's initial local task. */
  issued?: { callId: string; cwd: string }
}
export interface StoredSource { sessionId: string; path: string; sha256: string; kind: 'image' | 'video' | 'audio'; receiptId?: string; scope?: 'session' | 'member-default-audio' }
export interface GenerationGovernance {
  schema_version: 'ark-generation-governance.v1'
  migration_complete: true
  external_paid_generation_enabled: boolean
  require_explicit_paid_generation_approval: boolean
  allow_automatic_paid_retry: boolean
}
export interface VideoSettingsState {
  schemaVersion: 1
  /** Absent in legacy documents; an execution must retain its original revision. */
  authorityRevision?: number
  /** Per-dependency stamps survive deletion, so an old execution cannot regain authority through ABA. */
  authorityGenerations?: Record<string, number>
  /** R69 / UR-12: retained historical data only; no reader, no budget and no confirmation. */
  costPolicy?: GenerationCostPolicyInput & { revision: string }
  /** Retained historical data only; no reader, authority projection or execution consumer. */
  taskDefaults?: unknown
  /** R69 / UR-12: retained historical data only (an old private migration); no reader and no paid gate. */
  generationGovernance?: GenerationGovernance
  /** Member queue preference; unknown provider capacity still limits execution to one. */
  generationConcurrency?: { maxConcurrent: number; revision: string }
  defaultsRevision: string
  styles: Styles
  /** Present only when this store created the defaults; saved targets are removed, never inferred from font IDs. */
  unselectedFontTargets?: string[]
  drafts: Record<string, Draft>
  draftBindings: Record<string, string>
  /** Session authorization outlives the current selection; absent only in older v1 documents. */
  draftGrants?: Record<string, string[]>
  tasks: Record<string, TaskState>
  sources: Record<string, StoredSource>
}

const HASH = /^[a-f0-9]{64}$/
const FILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
// Target size of one task-history shard. It only decides where history is split; no stored document has a size limit.
const HISTORY_SHARD_BYTES = 8 * 1024 * 1024
type AssertCurrent = () => void
type AuthorityDependency = { key: string; revision: number; projection: string }
type DependencyScope = { expected?: JsonValue }

/** Storage errors expose only the stage and known errno, never local paths or underlying messages. */
export class VideoSettingsStoreError extends Error {
  readonly code: string
  constructor(code: string, readonly field?: string) { super(code); this.name = 'VideoSettingsStoreError'; this.code = code }
}
function fail(code: string, field?: string): never { throw new VideoSettingsStoreError(code, field) }
function uid(): number {
  if (!process.getuid) throw new TypeError('process.getuid is not a function')
  return process.getuid()
}
function missingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
function record(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
function text(value: unknown): value is string { return typeof value === 'string' && value.length > 0 }
function revision(value: unknown): value is string { return typeof value === 'string' && HASH.test(value) }
function version(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) > 0 }
function authorityRevision(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0 }
/** A split history names at least two distinct shards; a history that fits one file keeps the single pin. */
function historyShards(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 2 && value.every(revision) && new Set(value).size === value.length
}
function taskRef(value: unknown): value is TaskRef {
  return record(value) && text(value.sessionId) && text(value.taskId)
}
function map(value: unknown): value is Record<string, unknown> {
  return record(value) && Object.keys(value).every(key => !['__proto__', 'prototype', 'constructor'].includes(key))
}
export function validGenerationCostPolicy(value: unknown): value is GenerationCostPolicyInput {
  return record(value) && Object.keys(value).sort().join(',') === 'amount_scale,currency,max_amount_units,mode'
    && value.currency === 'CNY' && value.amount_scale === 1000000
    && (value.mode === 'always' ? value.max_amount_units === null : value.mode === 'threshold'
      && typeof value.max_amount_units === 'string' && /^(0|[1-9][0-9]{0,38})$/.test(value.max_amount_units))
}
export function validGenerationConcurrency(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 1
}
export function memberGenerationConcurrency(state: VideoSettingsState): { maxConcurrent: number; revision: string } {
  return state.generationConcurrency ? structuredClone(state.generationConcurrency)
    : { maxConcurrent: 2, revision: styleSha256({ maxConcurrent: 2 }) }
}
export function validGenerationGovernance(value: unknown): value is GenerationGovernance {
  return record(value) && Object.keys(value).sort().join(',') === 'allow_automatic_paid_retry,external_paid_generation_enabled,migration_complete,require_explicit_paid_generation_approval,schema_version'
    && value.schema_version === 'ark-generation-governance.v1' && value.migration_complete === true
    && typeof value.external_paid_generation_enabled === 'boolean'
    && typeof value.require_explicit_paid_generation_approval === 'boolean' && typeof value.allow_automatic_paid_retry === 'boolean'
}

function initialState(): VideoSettingsState {
  const styles = createDefaultStyles()
  return {
    schemaVersion: 1,
    defaultsRevision: styleSha256(styles),
    styles,
    unselectedFontTargets: fontTargets(styles),
    drafts: {},
    draftBindings: {},
    draftGrants: {},
    tasks: {},
    sources: {},
  }
}
function fontTargets(styles: Styles): string[] {
  return ['subtitle', ...Object.keys(styles.subtitleRatios ?? {}).map(ratio => 'subtitle:' + ratio),
    ...Object.keys(styles.covers).flatMap(platform => ['cover:' + platform + ':vertical', 'cover:' + platform + ':horizontal'])]
}
function validUnselectedFontTargets(value: unknown, styles: Styles): boolean {
  return value === undefined || Array.isArray(value) && new Set(value).size === value.length
    && value.every(key => typeof key === 'string' && fontTargets(styles).includes(key))
}
/** The shared style validator remains the authority; this checks the persisted envelope. */
function validateState(value: unknown): VideoSettingsState {
  assertValidState(value)
  return value
}
function assertValidState(value: unknown): asserts value is VideoSettingsState {
  let field = 'storage.state.envelope'
  try {
    if (!record(value) || value.schemaVersion !== 1
      || !['defaultsRevision,draftBindings,drafts,schemaVersion,sources,styles,tasks',
        'defaultsRevision,draftBindings,draftGrants,drafts,schemaVersion,sources,styles,tasks'].includes(Object.keys(value).filter(key => key !== 'authorityRevision' && key !== 'authorityGenerations' && key !== 'costPolicy' && key !== 'taskDefaults' && key !== 'generationGovernance' && key !== 'generationConcurrency' && key !== 'unselectedFontTargets' && key !== 'historySha256' && key !== 'historyShards').sort().join(','))
      || value.authorityRevision !== undefined && !authorityRevision(value.authorityRevision)
      || value.authorityGenerations !== undefined && (!map(value.authorityGenerations)
        || Object.entries(value.authorityGenerations).some(([key, stamp]) => !dependencyKey(key) || !authorityRevision(stamp)
          || stamp > Number(value.authorityRevision ?? 0)))
      || value.historySha256 !== undefined && (!revision(value.historySha256) || !map(value.tasks) || Object.keys(value.tasks).length !== 0)
      || value.historyShards !== undefined && (value.historySha256 !== undefined || !historyShards(value.historyShards)
        || !map(value.tasks) || Object.keys(value.tasks).length !== 0)
      || !revision(value.defaultsRevision) || !map(value.drafts) || !map(value.draftBindings)
      || !map(value.tasks) || !map(value.sources)) fail('STORAGE_INVALID')
    field = 'storage.state.costPolicy'
    if (value.costPolicy !== undefined) {
      if (!record(value.costPolicy)) fail('STORAGE_INVALID')
      const { revision: stamp, ...policy } = value.costPolicy
      if (!revision(stamp) || !validGenerationCostPolicy(policy)) fail('STORAGE_INVALID')
    }
    field = 'storage.state.generationConcurrency'
    if (value.generationConcurrency !== undefined && (!record(value.generationConcurrency)
      || Object.keys(value.generationConcurrency).sort().join(',') !== 'maxConcurrent,revision'
      || !revision(value.generationConcurrency.revision)
      || !validGenerationConcurrency(value.generationConcurrency.maxConcurrent))) fail('STORAGE_INVALID')
    field = 'storage.state.generationGovernance'
    if (value.generationGovernance !== undefined && !validGenerationGovernance(value.generationGovernance)) fail('STORAGE_INVALID')
    field = 'storage.state.styles'
    const styles = validateStyles(value.styles)
    if (styleSha256(styles) !== value.defaultsRevision) fail('STORAGE_INVALID')
    field = 'storage.state.unselectedFontTargets'
    if (!validUnselectedFontTargets(value.unselectedFontTargets, styles)) fail('STORAGE_INVALID')
    field = 'storage.state.drafts'
    for (const [id, draft] of Object.entries(value.drafts)) {
      if (!record(draft) || draft.draftId !== id || !version(draft.version) || !revision(draft.baseRevision)
        || !record(draft.target) || !['preview', 'task', 'defaults'].includes(String(draft.scope))
        || !(draft.task === null || taskRef(draft.task)) || typeof draft.dirty !== 'boolean'
        || typeof draft.updatedAt !== 'number' || !Number.isFinite(draft.updatedAt)
        || !(draft.preview === null || record(draft.preview))) fail('STORAGE_INVALID')
      validateStyle(validateTarget(draft.target), draft.style)
    }
    field = 'storage.state.draftBindings'
    for (const id of Object.values(value.draftBindings)) {
      if (!text(id) || !Object.hasOwn(value.drafts, id)) fail('STORAGE_INVALID')
    }
    field = 'storage.state.draftGrants'
    if (Object.hasOwn(value, 'draftGrants')) {
      if (!map(value.draftGrants)) fail('STORAGE_INVALID')
      const drafts = value.drafts
      for (const ids of Object.values(value.draftGrants)) {
        if (!Array.isArray(ids) || new Set(ids).size !== ids.length
          || ids.some(id => !text(id) || !Object.hasOwn(drafts, id))) fail('STORAGE_INVALID')
      }
    } else value.draftGrants = {}
    // A persisted current binding already authorized this draft in v1. Retain that
    // grant when reading old documents and when committing an existing store caller.
    const grants = value.draftGrants as Record<string, string[]>
    for (const [sessionId, id] of Object.entries(value.draftBindings)) {
      const ids = grants[sessionId] ??= []
      if (!ids.includes(id as string)) ids.push(id as string)
    }
    field = 'storage.state.tasks'
    for (const [key, task] of Object.entries(value.tasks)) {
      if (!record(task) || !taskRef(task.task) || key !== JSON.stringify([task.task.sessionId, task.task.taskId])
        || !map(task.overrides) || !Array.isArray(task.versions)) fail('STORAGE_INVALID')
      if (task.issued !== undefined && (!record(task.issued) || Object.keys(task.issued).sort().join(',') !== 'callId,cwd'
        || !text(task.issued.callId) || !text(task.issued.cwd) || !isAbsolute(task.issued.cwd)
        || resolve(task.issued.cwd) !== task.issued.cwd)) fail('STORAGE_INVALID')
      if (task.renderOperations !== undefined) {
        if (!map(task.renderOperations)) fail('STORAGE_INVALID')
        for (const [operationId, operation] of Object.entries(task.renderOperations)) {
          if (!text(operationId) || !record(operation) || Object.keys(operation).filter(key=>key!=='completedIngestResumed').sort().join(',') !== 'attempts,revision'
            || !Number.isSafeInteger(operation.revision) || Number(operation.revision) < 1
            || !Array.isArray(operation.attempts) || operation.attempts.length < 1) fail('STORAGE_INVALID')
          const phases: unknown[] = []
          for (const attempt of operation.attempts) {
            if (!record(attempt) || Object.keys(attempt).sort().join(',') !== 'inputDigest,inputRevision,phase,sourceDigest'
              || !revision(attempt.inputDigest) || !revision(attempt.inputRevision) || !revision(attempt.sourceDigest)
              || !['CLAIMED','REJECTED_BEFORE_MEDIA','EFFECTS_POSSIBLE'].includes(String(attempt.phase))) fail('STORAGE_INVALID')
            phases.push(attempt.phase)
          }
          const lastPhase = phases.at(-1) ?? fail('STORAGE_INVALID')
          if (Object.hasOwn(operation,'completedIngestResumed') && (operation.completedIngestResumed !== true
            || operation.attempts.length !== 1 || lastPhase !== 'EFFECTS_POSSIBLE' || !/^generation-postprocess-[a-f0-9]{64}-recovery-1$/.test(operationId))) fail('STORAGE_INVALID')
          if (phases.slice(0,-1).some(phase => phase !== 'REJECTED_BEFORE_MEDIA')
            || operation.revision !== (operation.attempts.length - 1) * 2 + (lastPhase === 'CLAIMED' ? 1 : 2)) fail('STORAGE_INVALID')
        }
      }
      if (task.createdDefaults !== undefined) {
        if (!record(task.createdDefaults) || Object.keys(task.createdDefaults).filter(key => key !== 'unselectedFontTargets').sort().join(',') !== 'revision,styles'
          || !revision(task.createdDefaults.revision) || styleSha256(
          validateStyles(task.createdDefaults.styles),
        ) !== task.createdDefaults.revision
          || !validUnselectedFontTargets(task.createdDefaults.unselectedFontTargets, validateStyles(task.createdDefaults.styles))) fail('STORAGE_INVALID')
      }
      if (task.adoptedDefaults !== undefined) {
        const adopted = task.adoptedDefaults
        if (task.createdDefaults !== undefined || !record(adopted) || Object.keys(adopted).sort().join(',') !== 'adoptedAt,revision,styles'
          || !Number.isSafeInteger(adopted.adoptedAt) || Number(adopted.adoptedAt) < 0
          || !revision(adopted.revision) || styleSha256(validateStyles(adopted.styles)) !== adopted.revision) fail('STORAGE_INVALID')
      }
      for (const [key, style] of Object.entries(task.overrides)) {
        if (!record(style)) fail('STORAGE_INVALID')
        validateStyle(targetFromKey(key), style)
      }
      let previous = 0
      for (const entry of task.versions) {
        if (!record(entry) || !version(entry.version) || entry.version <= previous
          || !text(entry.snapshotId) || !revision(entry.snapshotSha256) || !revision(entry.requestSha256)
          || !text(entry.outputRoot) || !isAbsolute(entry.outputRoot)
          || !['FROZEN', 'RENDERED', 'FAILED'].includes(String(entry.status))
          || entry.operationId !== undefined && !text(entry.operationId)
          || entry.reservationId !== undefined && !text(entry.reservationId)
          || entry.workId !== undefined && !text(entry.workId)
          || entry.requestDigest !== undefined && !revision(entry.requestDigest)
          || entry.inputAuthorityRevision !== undefined && !authorityRevision(entry.inputAuthorityRevision)
          || entry.inputUploadBindings !== undefined && (!Array.isArray(entry.inputUploadBindings) || entry.inputUploadBindings.length > 16)
          || entry.inputAuthorityDependencies !== undefined && (!Array.isArray(entry.inputAuthorityDependencies) || entry.inputAuthorityDependencies.length > 128)) fail('STORAGE_INVALID')
        previous = entry.version
      }
    }
    field = 'storage.state.sources'
    for (const source of Object.values(value.sources)) {
      if (!record(source) || !text(source.sessionId) || !text(source.path) || !isAbsolute(source.path)
        || !revision(source.sha256) || !['image', 'video', 'audio'].includes(String(source.kind))
        || source.receiptId !== undefined && !text(source.receiptId)
        || source.scope !== undefined && source.scope !== 'session' && source.scope !== 'member-default-audio'
        || source.scope === 'member-default-audio' && source.kind !== 'audio') fail('STORAGE_INVALID')
    }
  } catch { fail('STORAGE_INVALID', field) }
}

function draftAuthority(draft: Draft) {
  return { version: draft.version, target: draft.target, style: draft.style, scope: draft.scope,
    task: draft.task, baseRevision: draft.baseRevision }
}
function authorityProjection(state: VideoSettingsState): string {
  return styleSha256({ generationConcurrency: memberGenerationConcurrency(state), sources: state.sources,
    draftBindings: state.draftBindings, draftGrants: state.draftGrants ?? {},
    drafts: Object.fromEntries(Object.entries(state.drafts).map(([id, draft]) => [id, draftAuthority(draft)])) })
}
function dependencyKey(key: string): boolean {
  try {
    const parts: unknown = JSON.parse(key)
    return Array.isArray(parts) && parts.every(part => text(part) && !['__proto__', 'prototype', 'constructor'].includes(part))
      && ((parts.length === 1 && (parts[0] === 'generationConcurrency' || parts[0] === 'taskDefaults')) || (parts.length === 2 && (parts[0] === 'source' || parts[0] === 'draft')) || (parts.length === 3 && parts[0] === 'draftGrant'))
      && canonicalJson(parts) === key
  } catch { return false }
}
function dependencyProjections(state: VideoSettingsState): Map<string, string> {
  const values = new Map<string, string>([[canonicalJson(['generationConcurrency']), styleSha256(memberGenerationConcurrency(state))]])
  for (const [id, source] of Object.entries(state.sources)) values.set(canonicalJson(['source', id]), styleSha256(source))
  for (const [id, draft] of Object.entries(state.drafts)) values.set(canonicalJson(['draft', id]), styleSha256(draftAuthority(draft)))
  for (const [sessionId, ids] of Object.entries(state.draftGrants ?? {}))
    for (const id of ids) values.set(canonicalJson(['draftGrant', sessionId, id]), styleSha256(true))
  return values
}
function physical(info: BigIntStats): string {
  return [info.dev, info.ino, info.mode, info.uid, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(':')
}
function immutable<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) immutable(child)
    Object.freeze(value)
  }
  return value
}

/** One file per verified member; callers never supply a path or a credential. */
export class VideoSettingsStore {
  readonly root: string
  private lastRead: { path: string; bytes: Buffer; history: string[]; state: VideoSettingsState } | undefined
  /** @param historyShardBytes - split target for task history; a task larger than the target is stored whole in its own shard. */
  constructor(root: string, private readonly historyShardBytes = HISTORY_SHARD_BYTES) {
    if (!isAbsolute(root) || root.includes('\0') || !Number.isSafeInteger(historyShardBytes) || historyShardBytes < 1) fail('STORAGE_INVALID')
    this.root = resolve(root)
  }
  /** Host-only path for owned preview runs and immutable snapshots. */
  memberRoot(ownerKey: string): string {
    if (!revision(ownerKey)) fail('MEMBER_CHANGED')
    return join(this.root, 'members', ownerKey)
  }
  /** Host-only capture; its returned check is synchronous for atomic-write's final callback. */
  async captureAuthority(ownerKey: string, assertCurrent: AssertCurrent, expectedRevision?: number,
    dependencyScope?: DependencyScope): Promise<{ revision: number
    check: AssertCurrent
    retainDependency(key: string): void
    readonly dependencies: JsonValue }> {
    const member = this.memberRoot(ownerKey), path = join(member, 'state.json')
    if (expectedRevision !== undefined && !authorityRevision(expectedRevision)) fail('SOURCE_NOT_AUTHORIZED')
    const scoped = dependencyScope !== undefined
    if (scoped && (!record(dependencyScope) || Object.keys(dependencyScope).some(key => key !== 'expected')
      || (expectedRevision !== undefined) !== Object.hasOwn(dependencyScope, 'expected'))) fail('SOURCE_NOT_AUTHORIZED')
    const expected = dependencyScope?.expected
    if (scoped && expectedRevision !== undefined && (!Array.isArray(expected) || expected.length > 128)) fail('SOURCE_NOT_AUTHORIZED')
    const dependencies = new Map<string, AuthorityDependency>()
    if (Array.isArray(expected)) for (const item of expected) {
      if (!record(item) || Object.keys(item).sort().join(',') !== 'key,projection,revision'
        || typeof item.key !== 'string' || !dependencyKey(item.key) || !authorityRevision(item.revision)
        || item.revision > Number(expectedRevision) || !revision(item.projection) || dependencies.has(item.key)) fail('SOURCE_NOT_AUTHORIZED')
      dependencies.set(item.key, { key: item.key, revision: item.revision, projection: item.projection })
    }
    const parents = (allowMissing = false) => {
      let path = '/'
      const identities: string[] = []
      for (const part of ['', ...member.split('/').filter(Boolean)]) {
        if (part) path = join(path, part)
        let info: BigIntStats
        try { info = lstatSync(path, { bigint: true }) }
        catch (error) {
          if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') break
          throw error
        }
        if (!info.isDirectory() || info.isSymbolicLink()
          || (path === this.root || path.startsWith(`${this.root}/`))
            && (info.uid !== BigInt(uid()) || (info.mode & 0o077n) !== 0n)) fail('SOURCE_NOT_AUTHORIZED')
        identities.push([path, info.dev, info.ino, info.mode, info.uid].join(':'))
      }
      return identities.join('\n')
    }
    assertCurrent()
    try {
      parents(true)
      lstatSync(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || expectedRevision !== undefined) {
        assertCurrent(); fail('SOURCE_NOT_AUTHORIZED')
      }
      // Only a genuinely absent first-use document is initialized; recovery never invents an epoch.
      await this.update(ownerKey, assertCurrent, () => {})
    }
    let cached: { hash: string
      derived: { revision: number
        projection: string | undefined
        generations: Record<string, number>
        dependencies: Map<string, string> } } | undefined
    const load = () => {
      assertCurrent()
      const beforeParents = parents(), before = lstatSync(path, { bigint: true })
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n
        || before.uid !== BigInt(uid()) || (before.mode & 0o077n) !== 0n) fail('SOURCE_NOT_AUTHORIZED')
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        if (physical(fstatSync(fd, { bigint: true })) !== physical(before)) fail('SOURCE_NOT_AUTHORIZED')
        const read = () => {
          const bytes = Buffer.alloc(Number(before.size) + 1)
          let length = 0
          while (length < bytes.length) {
            const count = readSync(fd, bytes, length, bytes.length - length, length)
            if (!count) break
            length += count
          }
          if (BigInt(length) !== before.size) fail('SOURCE_NOT_AUTHORIZED')
          return bytes.subarray(0, length)
        }
        const bytes = read(), hash = createHash('sha256').update(bytes).digest('hex')
        if (hash !== createHash('sha256').update(read()).digest('hex')
          || physical(fstatSync(fd, { bigint: true })) !== physical(before)
          || physical(lstatSync(path, { bigint: true })) !== physical(before)
          || parents() !== beforeParents) fail('SOURCE_NOT_AUTHORIZED')
        // Reuse only private derived data after fresh full reads and physical checks.
        if (cached?.hash !== hash) {
          const state = validateState(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
          assertCurrent()
          cached = { hash, derived: {
            revision: state.authorityRevision ?? 0,
            projection: scoped ? undefined : authorityProjection(state),
            generations: state.authorityGenerations ?? {},
            dependencies: scoped ? dependencyProjections(state) : new Map<string, string>(),
          } }
        } else {
          assertCurrent()
        }
        return { ...cached.derived, parents: beforeParents }
      } finally { closeSync(fd) }
    }
    let captured: ReturnType<typeof load>
    try { captured = load() } catch { assertCurrent(); fail('SOURCE_NOT_AUTHORIZED') }
    if (!scoped && expectedRevision !== undefined && captured.revision !== expectedRevision) fail('SOURCE_NOT_AUTHORIZED')
    let failed = false, failure: unknown
    const check = () => {
      if (failed) throw failure
      try {
        const current = load()
        if (current.parents !== captured.parents || !scoped
          && (current.revision !== captured.revision || current.projection !== captured.projection)) fail('SOURCE_NOT_AUTHORIZED')
        if (scoped) for (const dependency of dependencies.values())
          if ((current.generations[dependency.key] ?? 0) !== dependency.revision
            || current.dependencies.get(dependency.key) !== dependency.projection) fail('SOURCE_NOT_AUTHORIZED')
      } catch {
        failed = true
        try { assertCurrent(); failure = new VideoSettingsStoreError('SOURCE_NOT_AUTHORIZED') }
        catch (currentError) { failure = currentError }
        throw failure
      }
    }
    const retainDependency = (key: string): void => {
      check()
      if (!scoped || typeof key !== 'string' || !dependencyKey(key)) fail('SOURCE_NOT_AUTHORIZED')
      if (dependencies.has(key)) return
      // Cold recovery is sealed to its persisted dependencies; never adopt a newly current grant.
      if (expectedRevision !== undefined || dependencies.size >= 128) fail('SOURCE_NOT_AUTHORIZED')
      const projection = captured.dependencies.get(key)
      if (projection === undefined) fail('SOURCE_NOT_AUTHORIZED')
      dependencies.set(key, { key, revision: captured.generations[key] ?? 0, projection })
      check()
    }
    if (scoped) check()
    return Object.freeze({ revision: scoped ? expectedRevision ?? captured.revision : captured.revision, check, retainDependency,
      get dependencies(): JsonValue { return [...dependencies.values()].sort(
        (a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
      ).map(item => ({ ...item })) } })
  }
  private async directory(path: string, create: boolean): Promise<boolean> {
    try {
      if (create) await mkdir(path, { recursive: true, mode: 0o700 })
      const info = await lstat(path)
      if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) fail('STORAGE_UNSAFE')
      return true
    } catch (error) {
      if (!create && missingFile(error)) return false
      if (error instanceof VideoSettingsStoreError) throw error
      fail(create ? 'WRITE_FAILED' : 'STORAGE_INVALID')
    }
  }
  private async prepare(ownerKey: string, create: boolean): Promise<string> {
    const member = this.memberRoot(ownerKey)
    for (const path of [this.root, join(this.root, 'members'), member]) {
      if (!await this.directory(path, create)) break
    }
    return member
  }
  private async readBytes(path: string, replacements = 0): Promise<Buffer | undefined> {
    let handle, observed = false
    const metadataField = 'storage.read.metadata.' + (path.endsWith('/state.json') ? 'state.' : 'snapshot.')
    try {
      const before = await lstat(path)
      observed = true
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== uid() || (before.mode & 0o077) !== 0) fail('STORAGE_UNSAFE', 'storage.read.metadata')
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = await handle.stat()
      if (!info.isFile()) fail('STORAGE_INVALID', metadataField + 'type')
      if (info.nlink !== 1 && info.nlink !== 0) fail('STORAGE_INVALID', metadataField + 'links')
      if (info.uid !== uid()) fail('STORAGE_INVALID', metadataField + 'owner')
      if ((info.mode & 0o077) !== 0) fail('STORAGE_INVALID', metadataField + 'mode')
      if (info.nlink === 0 || info.ino !== before.ino || info.dev !== before.dev) {
        // Atomic replacement can unlink the opened inode before fstat; discard it and recheck the live path.
        await handle.close(); handle = undefined
        if (replacements >= 2) fail('STORAGE_INVALID', 'storage.read.changed')
        return await this.readBytes(path, replacements + 1)
      }
      return await handle.readFile()
    } catch (error) {
      if (!observed && replacements === 0 && missingFile(error)) return undefined
      if (error instanceof VideoSettingsStoreError) throw error
      fail('STORAGE_INVALID', 'storage.read.io')
    } finally { await handle?.close().catch(() => {}) }
  }
  private historyDigests(value: unknown): string[] {
    if (!record(value) || value.historySha256 === undefined && value.historyShards === undefined) return []
    const digests: unknown[] = value.historyShards === undefined ? [value.historySha256]
      : value.historySha256 === undefined && historyShards(value.historyShards) ? value.historyShards : []
    if (!digests.length || !digests.every(revision) || !map(value.tasks) || Object.keys(value.tasks).length !== 0) fail('STORAGE_INVALID', 'storage.history')
    return digests
  }
  /** Verify every referenced shard on every read. Decode only when building a new view. */
  private async readHistory(member: string, digests: string[], decode: boolean): Promise<Record<string, unknown>> {
    const tasks: Record<string, unknown> = {}
    if (!digests.length) return tasks
    const directory = join(member, 'history')
    if (!await this.directory(directory, false)) fail('STORAGE_INVALID', 'storage.history')
    for (const digest of digests) {
      const bytes = await this.readBytes(join(directory, `${digest}.json`))
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== digest) fail('STORAGE_INVALID', 'storage.history')
      if (!decode) continue
      try {
        const shard: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        if (!map(shard) || Object.keys(shard).some(key => Object.hasOwn(tasks, key))) fail('STORAGE_INVALID', 'storage.history')
        Object.assign(tasks, shard)
      } catch (error) {
        if (error instanceof VideoSettingsStoreError) throw error
        fail('STORAGE_INVALID', 'storage.history')
      }
    }
    return tasks
  }
  /** Fill shards in key order, so an unchanged run of tasks keeps its bytes and its file. */
  private splitHistory(tasks: VideoSettingsState['tasks']): Buffer[] {
    const shards: Buffer[] = []
    let shard: VideoSettingsState['tasks'] = {}, size = 3
    for (const [key, task] of Object.entries(tasks).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const entry = Buffer.byteLength(`${JSON.stringify(key)}:${canonicalJson(task)},`)
      if (size > 3 && size + entry - 1 > this.historyShardBytes) { shards.push(this.bytes(shard)); shard = {}; size = 3 }
      shard[key] = task
      size += entry
    }
    shards.push(this.bytes(shard))
    return shards
  }
  /** Persist task history separately; the main state carries only its immutable content hashes. */
  private async writeHistory(
    member: string,
    state: VideoSettingsState,
    assertCurrent: AssertCurrent,
  ): Promise<VideoSettingsState & ({ historySha256: string } | { historyShards: string[] })> {
    const whole = Buffer.byteLength(canonicalJson(state.tasks)) + 1
    const shards = whole > this.historyShardBytes ? this.splitHistory(state.tasks) : [this.bytes(state.tasks)]
    const directory = join(member, 'history')
    await this.directory(directory, true)
    const digests: string[] = []
    for (const bytes of shards) {
      const digest = createHash('sha256').update(bytes).digest('hex')
      const path = join(directory, `${digest}.json`)
      await this.locked(path, async () => {
        assertCurrent()
        const previous = await this.readBytes(path)
        if (previous && !previous.equals(bytes)) fail('STORAGE_INVALID', 'storage.history')
        if (!previous) await this.commit(path, bytes, assertCurrent)
      })
      digests.push(digest)
    }
    const [first] = digests
    return first !== undefined && digests.length === 1
      ? { ...state, tasks: {}, historySha256: first }
      : { ...state, tasks: {}, historyShards: digests }
  }
  /** A committed state owns only its current shards; older shards are reclaimable. */
  private async pruneHistory(member: string, current: string[]): Promise<void> {
    const directory = join(member, 'history')
    let names: string[]
    try { names = await readdir(directory) }
    catch { recordPerformance('settings.history-cleanup-error'); return }
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name) || current.includes(name.slice(0, 64))) continue
      const path = join(directory, name)
      try {
        const info = await lstat(path)
        if (info.isFile() && !info.isSymbolicLink()) await unlink(path)
      } catch { recordPerformance('settings.history-cleanup-error') }
    }
  }
  private async load(path: string, borrow = false, rereads = 0): Promise<VideoSettingsState> {
    let started=performance.now()
    const bytes = await this.readBytes(path)
    recordPerformance('settings.read',performance.now()-started);recordPerformance('settings.bytes',0,bytes?.length??0)
    if (bytes === undefined) { this.lastRead = undefined; return borrow ? immutable(initialState()) : initialState() }
    try {
      const cached = this.lastRead
      let view: VideoSettingsState
      if (cached?.path === path && bytes.equals(cached.bytes)) {
        await this.readHistory(dirname(path), cached.history, false)
        recordPerformance('settings.cache-hit')
        view = cached.state
      } else {
        started = performance.now()
        const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        const history = this.historyDigests(decoded)
        if (record(decoded) && history.length) {
          decoded.tasks = await this.readHistory(dirname(path), history, true)
          delete decoded.historySha256
          delete decoded.historyShards
        }
        recordPerformance('settings.parse', performance.now() - started)
        started = performance.now()
        view = immutable(validateState(decoded))
        recordPerformance('settings.validate', performance.now() - started)
        this.lastRead = { path, bytes, history, state: view }
      }
      if (borrow) return view
      started = performance.now()
      const copy = structuredClone(view)
      recordPerformance('settings.clone', performance.now() - started)
      return copy
    }
    catch (error) {
      if (!(error instanceof VideoSettingsStoreError)) fail('STORAGE_INVALID', 'storage.decode')
      // A writer can publish a new index and reclaim the shards this read captured. Only a changed index is read again.
      if (error.field !== 'storage.history' || rereads >= 2 || (await this.readBytes(path))?.equals(bytes)) throw error
      return this.load(path, borrow, rereads + 1)
    }
  }
  private bytes(value: unknown): Buffer {
    let bytes: Buffer
    try { bytes = Buffer.from(`${canonicalJson(value)}\n`) }
    catch { fail('STORAGE_INVALID', 'storage.serialize') }
    return bytes
  }
  private async locked<T>(path: string, operation: () => Promise<T>): Promise<T> {
    let operationError: unknown
    const started=performance.now()
    try {
      return await withFileLock(path, async () => {
        recordPerformance('settings.queue',performance.now()-started)
        try { return await operation() }
        catch (error) { operationError = error; throw error }
      })
    } catch (error) {
      if (error === operationError) throw error
      const code = (error as NodeJS.ErrnoException | null)?.code
      const safeCode = code === 'FILE_LOCK_TIMEOUT' || typeof code === 'string' && Object.hasOwn(osConstants.errno, code) ? code : undefined
      fail('WRITE_FAILED', safeCode ? 'storage.lock.' + safeCode : 'storage.lock')
    }
  }
  private async commit(path: string, bytes: Buffer, assertCurrent: AssertCurrent): Promise<void> {
    await this.readBytes(path) // Refuse a changed, linked, or non-regular target before commit.
    assertCurrent()
    try {
      await writeFileAtomic(path, bytes.toString('utf8'), { mode: 0o600, dirMode: 0o700, assertCurrent })
      // The state lock remains held until both the new inode and its directory
      // entry are durable. A lost acknowledgement never releases an operation.
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = await file.stat(), current = await lstat(path)
        if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== current.ino || stat.dev !== current.dev
          || !(await file.readFile()).equals(bytes)) fail('WRITE_FAILED')
        await file.sync()
      } finally { await file.close() }
      const directory = await open(dirname(path), constants.O_RDONLY | constants.O_NOFOLLOW)
      try { await directory.sync() } finally { await directory.close() }
      assertCurrent()
    }
    catch (error) {
      assertCurrent()
      const code = (error as NodeJS.ErrnoException | null)?.code
      const safeCode = code === 'WRITE_FAILED' || typeof code === 'string' && Object.hasOwn(osConstants.errno, code) ? code : undefined
      fail('WRITE_FAILED', safeCode ? 'storage.commit.' + safeCode : 'storage.commit')
    }
  }
  async read(ownerKey: string, assertCurrent: AssertCurrent): Promise<VideoSettingsState> {
    assertCurrent()
    const member = await this.prepare(ownerKey, false)
    const state = await this.load(join(member, 'state.json'))
    assertCurrent()
    return state
  }
  /** Read-only authority view; every call still validates and reads the complete physical document. */
  async readAuthority(ownerKey: string, assertCurrent: AssertCurrent): Promise<VideoSettingsState> {
    assertCurrent()
    const member = await this.prepare(ownerKey, false)
    const state = await this.load(join(member, 'state.json'), true)
    assertCurrent()
    return state
  }
  async update<T>(ownerKey: string, assertCurrent: AssertCurrent,
    change: (state: VideoSettingsState) => T | Promise<T>): Promise<T> {
    assertCurrent()
    const member = await this.prepare(ownerKey, true)
    const path = join(member, 'state.json')
    return this.locked(path, async () => {
      assertCurrent()
      const state = await this.load(path)
      assertCurrent()
      const hadRevision = state.authorityRevision !== undefined
      const previousRevision = state.authorityRevision ?? 0, previousAuthority = authorityProjection(state)
      const previousDependencies = dependencyProjections(state), previousGenerations = { ...state.authorityGenerations }
      const result = await change(state)
      assertCurrent()
      state.defaultsRevision = styleSha256(state.styles)
      // These stamps belong to the Store, not to a caller mutating its domain data.
      if (hadRevision) state.authorityRevision = previousRevision
      else delete state.authorityRevision
      state.authorityGenerations = previousGenerations
      validateState(state)
      // The member counter still serves legacy captures and allocates stamps; scoped checks ignore unrelated edits.
      const changed = authorityProjection(state) !== previousAuthority
      if (changed && previousRevision === Number.MAX_SAFE_INTEGER) fail('STORAGE_LIMIT')
      if (changed || hadRevision) state.authorityRevision = previousRevision + Number(changed)
      else delete state.authorityRevision
      const currentDependencies = dependencyProjections(state)
      state.authorityGenerations = previousGenerations
      for (const key of new Set([...previousDependencies.keys(), ...currentDependencies.keys()]))
        if (previousDependencies.get(key) !== currentDependencies.get(key)) state.authorityGenerations[key] = previousRevision + 1
      const persisted = await this.writeHistory(member, state, assertCurrent)
      validateState(persisted)
      await this.commit(path, this.bytes(persisted), assertCurrent)
      await this.pruneHistory(member, 'historyShards' in persisted ? persisted.historyShards : [persisted.historySha256])
      assertCurrent()
      return result
    })
  }
  /** Read an existing immutable member snapshot; missing evidence is never replaced with defaults. */
  async readSnapshot(ownerKey: string, assertCurrent: AssertCurrent, entry: Pick<TaskVersion,'version' | 'snapshotId' | 'snapshotSha256'>, task: TaskRef): Promise<RenderSnapshot | undefined> {
    assertCurrent()
    if (!FILE_ID.test(entry.snapshotId)) fail('STORAGE_INVALID')
    const member = await this.prepare(ownerKey, false), directory = join(member, 'snapshots')
    if (!await this.directory(directory, false)) return undefined
    const bytes = await this.readBytes(join(directory, `${entry.snapshotId}.json`)); assertCurrent()
    if (!bytes) return undefined
    try {
      const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as RenderSnapshot
      const { sha256, ...unsigned } = snapshot
      if (snapshot.id !== entry.snapshotId || snapshot.ownerKey !== ownerKey || snapshot.sessionId !== task.sessionId
        || snapshot.taskId !== task.taskId || snapshot.version !== entry.version || sha256 !== entry.snapshotSha256
        || sha256 !== styleSha256(unsigned) || !revision(snapshot.defaultsRevision)) fail('SNAPSHOT_CHANGED')
      validateStyles(snapshot.styles)
      return snapshot
    } catch { fail('SNAPSHOT_CHANGED') }
  }
  /** Same snapshot id is idempotent only for identical bytes; the result hash is the file hash. */
  async writeSnapshot(ownerKey: string, assertCurrent: AssertCurrent, id: string,
    snapshot: RenderSnapshot): Promise<{ path: string; sha256: string }> {
    assertCurrent()
    if (typeof id !== 'string' || !FILE_ID.test(id) || !record(snapshot)
      || snapshot.id !== id || snapshot.ownerKey !== ownerKey) fail('STORAGE_INVALID')
    const { sha256, ...unsigned } = snapshot
    if (!revision(sha256) || sha256 !== styleSha256(unsigned)) fail('STORAGE_INVALID')
    validateStyles(snapshot.styles)
    const bytes = this.bytes(snapshot)
    const member = await this.prepare(ownerKey, true)
    const directory = join(member, 'snapshots')
    await this.directory(directory, true)
    const path = join(directory, `${id}.json`)
    return this.locked(path, async () => {
      assertCurrent()
      const previous = await this.readBytes(path)
      assertCurrent()
      if (previous && !previous.equals(bytes)) fail('SNAPSHOT_CONFLICT')
      if (!previous) await this.commit(path, bytes, assertCurrent)
      assertCurrent()
      return { path, sha256: createHash('sha256').update(bytes).digest('hex') }
    })
  }
}
