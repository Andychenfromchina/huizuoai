import { chmod, mkdtemp, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VideoSettingsStore } from '../src/store.ts'
import { VideoSettingsEngine, type VideoSettingsBindings } from '../src/engine.ts'
import { styleSha256 } from '../src/style.ts'
import { readCoverSourceAccess } from '../src/validation.ts'

const roots: string[] = []
const owner = 'a'.repeat(64)
const check = () => {}
const digest = (letter: string) => letter.repeat(64)

const taskMap = z.record(z.string(), z.unknown())
const singleIndex = z.looseObject({ tasks: taskMap, historySha256: z.string() })
const splitIndex = z.looseObject({ tasks: taskMap, historyShards: z.array(z.string()) })
async function readDisk<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return schema.parse(JSON.parse(await readFile(path, 'utf8')))
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function nearLimitFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'video-store-history-')))
  roots.push(root)
  const store = new VideoSettingsStore(root)
  await store.update(owner, check, () => {})
  const legacy = await store.read(owner, check)
  for (let index = 0; index < 110; index++) {
    const task = { sessionId: `session-${index}`, taskId: `task-${index}` }
    legacy.tasks[JSON.stringify([task.sessionId, task.taskId])] = {
      task, overrides: {}, versions: [{
        version: 1, snapshotId: `snapshot-${index}`, snapshotSha256: digest('b'), requestSha256: digest('c'),
        outputRoot: `/tmp/output-${index}`, status: 'RENDERED', inputUploadBindings: ['x'.repeat(70_000)],
      }],
    }
  }
  const statePath = join(root, 'members', owner, 'state.json')
  await writeFile(statePath, JSON.stringify(legacy), { mode: 0o600 })
  return { root, store, statePath, legacy }
}

/** A committed single shard a few kilobytes under the cap, like a long-lived member's normal history. */
async function atLimitFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'video-store-history-')))
  roots.push(root)
  const store = new VideoSettingsStore(root)
  await store.update(owner, check, (state) => {
    for (let index = 0; index < 152; index++) Object.assign(state.tasks, taskEntry(index, 54_500))
  })
  const statePath = join(root, 'members', owner, 'state.json'), historyDirectory = join(root, 'members', owner, 'history')
  return { root, store, statePath, historyDirectory }
}
function taskEntry(index: number, payload: number) {
  const task = { sessionId: `session-${String(index).padStart(4, '0')}`, taskId: `task-${index}` }
  return { [JSON.stringify([task.sessionId, task.taskId])]: {
    task, overrides: {}, versions: [{
      version: 1, snapshotId: `snapshot-${index}`, snapshotSha256: digest('b'), requestSha256: digest('c'),
      outputRoot: `/tmp/output-${index}`, status: 'RENDERED' as const, inputUploadBindings: ['x'.repeat(payload)],
    }],
  } }
}

describe('VideoSettingsStore task history beyond one shard', () => {
  it('accepts the task that crosses the single-file limit and keeps every earlier record', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    const single = await readDisk(statePath, singleIndex)
    expect(single.historySha256).toMatch(/^[a-f0-9]{64}$/)
    expect(single.historyShards).toBeUndefined()
    const singleBytes = (await readFile(join(historyDirectory, `${single.historySha256}.json`))).byteLength
    expect(singleBytes).toBeGreaterThan(8 * 1024 * 1024 - 60_000)
    expect(singleBytes).toBeLessThanOrEqual(8 * 1024 * 1024)
    const before = await store.read(owner, check)

    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(152, 55_000)) })

    const split = await readDisk(statePath, splitIndex)
    expect(split.historySha256).toBeUndefined()
    expect(split.historyShards).toHaveLength(2)
    expect(Object.keys(split.tasks)).toHaveLength(0)
    const names = (await readdir(historyDirectory)).sort()
    expect(names).toEqual(split.historyShards.map((value: string) => `${value}.json`).sort())
    for (const name of names) expect((await readFile(join(historyDirectory, name))).byteLength).toBeLessThanOrEqual(8 * 1024 * 1024)
    const after = await store.read(owner, check)
    expect(Object.keys(after.tasks)).toHaveLength(153)
    for (const [key, value] of Object.entries(before.tasks)) expect(after.tasks[key]).toEqual(value)
    expect(await store.readAuthority(owner, check)).toEqual(after)
    expect(after.authorityRevision).toBe(before.authorityRevision)
  })

  it('rewrites only the shard a later task lands in and reclaims the replaced one', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(152, 55_000)) })
    const first = (await readDisk(statePath, splitIndex)).historyShards
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(153, 55_000)) })
    const second = (await readDisk(statePath, splitIndex)).historyShards
    expect(second).toHaveLength(2)
    expect(second[0]).toBe(first[0])
    expect(second[1]).not.toBe(first[1])
    expect((await readdir(historyDirectory)).sort()).toEqual(second.map(value => `${value}.json`).sort())
    expect(Object.keys((await store.read(owner, check)).tasks)).toHaveLength(154)
  })

  it('returns to the single pin when the history fits one file again', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(152, 55_000)) })
    await store.update(owner, check, (state) => {
      const last = Object.keys(state.tasks).sort().at(-1)
      if (last === undefined) throw new Error('Missing task to remove')
      expect(Reflect.deleteProperty(state.tasks, last)).toBe(true)
    })
    const compact = await readDisk(statePath, singleIndex)
    expect(compact.historyShards).toBeUndefined()
    expect(compact.historySha256).toMatch(/^[a-f0-9]{64}$/)
    expect(await readdir(historyDirectory)).toEqual([`${compact.historySha256}.json`])
  })

  it('serializes concurrent writers across the limit without losing either task', async () => {
    const { store } = await atLimitFixture()
    await Promise.all([152, 153, 154].map(index =>
      store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(index, 55_000)) })))
    expect(Object.keys((await store.read(owner, check)).tasks)).toHaveLength(155)
  })

  it('refuses a split history with a missing, altered or overlapping shard', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(152, 55_000)) })
    const state = await readDisk(statePath, splitIndex)
    const [head, tail] = state.historyShards
    const tailPath = join(historyDirectory, `${tail}.json`), tailBytes = await readFile(tailPath)
    await writeFile(tailPath, '{}', { mode: 0o600 })
    await expect(store.read(owner, check)).rejects.toMatchObject({ code: 'STORAGE_INVALID', field: 'storage.history' })
    await rm(tailPath)
    await expect(store.read(owner, check)).rejects.toMatchObject({ code: 'STORAGE_INVALID', field: 'storage.history' })
    await writeFile(tailPath, tailBytes, { mode: 0o600 })
    expect(Object.keys((await store.read(owner, check)).tasks)).toHaveLength(153)
    await writeFile(statePath, JSON.stringify({ ...state, historyShards: [head, head] }), { mode: 0o600 })
    await expect(store.read(owner, check)).rejects.toMatchObject({ code: 'STORAGE_INVALID' })
  })

  it.each(['read', 'readAuthority'] as const)('%s returns the new complete view when a writer reclaims the shards it captured', async (method) => {
    const { root, store, statePath } = await atLimitFixture()
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(152, 55_000)) })
    const captured = (await readDisk(statePath, splitIndex)).historyShards
    let release!: () => void, reached!: () => void
    const paused = new Promise<void>((resolve) => { release = resolve }), atIndex = new Promise<void>((resolve) => { reached = resolve })
    const reader = store
    const readBytes = reader['readBytes'].bind(store)
    let stateReads = 0
    reader['readBytes'] = async (path: string, replacements?: number) => {
      const bytes = await readBytes(path, replacements)
      if (path === statePath && ++stateReads === 1) { reached(); await paused }
      return bytes
    }
    const reading = store[method](owner, check)
    await atIndex
    await new VideoSettingsStore(root).update(owner, check, (state) => {
      for (const key of Object.keys(state.tasks)) state.tasks[key]!.overrides = {}
      Object.assign(state.tasks, taskEntry(0, 60_000), taskEntry(153, 55_000))
    })
    const published = (await readDisk(statePath, splitIndex)).historyShards
    expect(published.some(value => captured.includes(value))).toBe(false)
    release()
    const view = await reading
    expect(Object.keys(view.tasks)).toHaveLength(154)
    expect(view).toEqual(await new VideoSettingsStore(root).read(owner, check))
    expect(stateReads).toBe(3)
  })

  it('fails a reader whose captured shard is missing while the index is unchanged', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    const { historySha256 } = await readDisk(statePath, singleIndex)
    await rm(join(historyDirectory, `${historySha256}.json`))
    const reader = store
    const readBytes = reader['readBytes'].bind(store)
    let stateReads = 0
    reader['readBytes'] = async (path: string, replacements?: number) => { if (path === statePath) stateReads++; return readBytes(path, replacements) }
    await expect(store.read(owner, check)).rejects.toMatchObject({ code: 'STORAGE_INVALID', field: 'storage.history' })
    expect(stateReads).toBe(2)
  })

  it('stores one task larger than a shard whole and reads it back', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(999, 9 * 1024 * 1024)) })
    const { historyShards } = await readDisk(statePath, splitIndex)
    const sizes = await Promise.all(historyShards.map(async value => (await readFile(join(historyDirectory, `${value}.json`))).byteLength))
    expect(Math.max(...sizes)).toBeGreaterThan(9 * 1024 * 1024)
    const view = await store.read(owner, check)
    expect(Object.keys(view.tasks)).toHaveLength(153)
    expect(view.tasks[Object.keys(taskEntry(999, 0))[0]!]!.versions[0]!.inputUploadBindings).toEqual(['x'.repeat(9 * 1024 * 1024)])
  })

  it('keeps growing past any shard count without refusing a task', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'video-store-history-')))
    roots.push(root)
    const store = new VideoSettingsStore(root, 64_000)
    for (let index = 0; index < 40; index++) await store.update(
      owner,
      check,
      (state) => { Object.assign(state.tasks, taskEntry(index, 54_500)) },
    )
    const { historyShards } = await readDisk(join(root, 'members', owner, 'state.json'), splitIndex)
    expect(historyShards).toHaveLength(40)
    expect(await readdir(join(root, 'members', owner, 'history'))).toHaveLength(40)
    const view = await new VideoSettingsStore(root).read(owner, check)
    expect(Object.keys(view.tasks)).toHaveLength(40)
    expect(view.tasks[Object.keys(taskEntry(0, 0))[0]!]!.versions[0]!.outputRoot).toBe('/tmp/output-0')
  })

  it('accepts a main state document and a render snapshot larger than 8 MiB', async () => {
    const { root, store, statePath } = await atLimitFixture()
    await store.update(owner, check, (state) => {
      for (let index = 0; index < 9_000; index++) state.sources[`source-${index}`] = { sessionId: 'session-0000', path: `/tmp/${'p'.repeat(1_000)}-${index}.mp4`, sha256: digest('d'), kind: 'video' }
    })
    expect((await readFile(statePath)).byteLength).toBeGreaterThan(8 * 1024 * 1024)
    const view = await new VideoSettingsStore(root).read(owner, check)
    expect(Object.keys(view.sources)).toHaveLength(9_000)
    expect(Object.keys(view.tasks)).toHaveLength(152)
    ;(await store.captureAuthority(owner, check)).check()

    const unsigned = { id: 'snapshot-large', ownerKey: owner, sessionId: 'session-0000', taskId: 'task-0', version: 1,
      defaultsRevision: view.defaultsRevision, styles: view.styles, targets: [], fonts: [], draftRefs: [],
      rendererIdentity: { schemaVersion: 1 as const, files: [] }, operationId: 'x'.repeat(9 * 1024 * 1024) }
    const snapshot = { ...unsigned, sha256: styleSha256(unsigned) }
    const written = await store.writeSnapshot(owner, check, 'snapshot-large', snapshot)
    expect((await readFile(written.path)).byteLength).toBeGreaterThan(9 * 1024 * 1024)
    const entry = { version: 1, snapshotId: 'snapshot-large', snapshotSha256: snapshot.sha256, requestSha256: digest('c'), outputRoot: '/tmp/o', status: 'FROZEN' as const }
    expect((await store.readSnapshot(owner, check, entry, { sessionId: 'session-0000', taskId: 'task-0' }))?.sha256).toBe(snapshot.sha256)
  })

  it('keeps the last committed view when the state write fails, then recovers on retry', async () => {
    const { root, store, statePath } = await atLimitFixture()
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(152, 55_000)) })
    const committed = await readFile(statePath), before = await store.read(owner, check)
    const writer = store
    const commit = writer['commit'].bind(store)
    writer['commit'] = async (path: string, bytes: Buffer, current: () => void) => {
      if (path === statePath) throw Object.assign(new Error('WRITE_FAILED'), { code: 'ENOSPC' })
      return commit(path, bytes, current)
    }
    await expect(store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(153, 55_000)) })).rejects.toMatchObject({ code: 'ENOSPC' })
    expect((await readFile(statePath)).equals(committed)).toBe(true)
    expect(await new VideoSettingsStore(root).read(owner, check)).toEqual(before)
    writer['commit'] = commit
    await store.update(owner, check, (state) => { Object.assign(state.tasks, taskEntry(153, 55_000)) })
    expect(Object.keys((await new VideoSettingsStore(root).read(owner, check)).tasks)).toHaveLength(154)
  })
})

describe('VideoSettingsStore task history shards', () => {
  it.each(['state permissions', 'history content'] as const)('rechecks %s after awaiting a sample without draft or music grants', async (change) => {
    const { root, store, statePath, historyDirectory } = await atLimitFixture()
    const state = await readDisk(statePath, singleIndex)
    const historyPath = join(historyDirectory, state.historySha256 + '.json')
    const source = { path: '/fixture/sample', sha256: digest('b'), kind: 'video' as const }
    const sessionId = 'sample-session'
    const accountOwner = { platformOrigin: 'https://example.test', memberId: 'member-a' }
    const unavailable = (): never => { throw new Error('unexpected host call') }
    const rendererIdentity = { schemaVersion: 1 as const, files: [] }
    const bindings: VideoSettingsBindings = {
      root, runtime: { ffmpeg: source, ffprobe: source },
      captureOwner: unavailable, assertContentReadPath: unavailable, assertGenerationDialogue: unavailable,
      resolveUpload: unavailable, prepareComposition: unavailable, verifyComposition: unavailable,
      prepareIngest: unavailable, verifyIngest: unavailable, inspectSource: unavailable,
      prepareExecution: unavailable, releaseExecution: unavailable, render: unavailable, injectContext: unavailable,
      requestSha256: unavailable, allocateRun: unavailable, finishRun: unavailable,
      session: () => ({ id: sessionId, cwd: root, accountOwner, currentTask: null }),
      capabilities: async () => {
        if (change === 'state permissions') await chmod(statePath, 0o644)
        else {
          const history = await readFile(historyPath)
          history[history.indexOf('snapshot-0')] = 'S'.charCodeAt(0)
          await writeFile(historyPath, history)
        }
        return { rendererIdentity, limits: {}, fonts: [], samples: [{ sampleId: 'sample', label: 'Sample', source }] }
      },
    }
    const engine = new VideoSettingsEngine(bindings)
    await store.readAuthority(owner, check)
    const frozen = { source, snapshot: { sourceBinding: { sampleId: 'sample' }, sessionId, draftRefs: [] } }
    expect(readCoverSourceAccess({ ...frozen, source: { ...source, sha256: 'invalid' } })).toBeNull()
    expect(readCoverSourceAccess({ ...frozen, snapshot: { ...frozen.snapshot, sourceBinding: { sampleId: 'sample', sourceId: 'other' } } })).toBeNull()
    const input = readCoverSourceAccess(frozen)
    if (!input) throw new Error('valid frozen source grant rejected')
    const id = { ownerKey: owner, ownerEpoch: 'fixture', check, captured: { accountOwner, generation: 'fixture', assertCurrent: check } }
    try {
      await expect(engine['inputAccess'](input, id, { sessionId }, false, false)).rejects.toMatchObject({
        code: change === 'state permissions' ? 'STORAGE_UNSAFE' : 'STORAGE_INVALID',
      })
    } finally { await engine.close() }
  })

  it('reuses decoded state and history across grant checks while detecting same-size edits', async () => {
    const { store, statePath, historyDirectory } = await atLimitFixture()
    const state = await store.readAuthority(owner, check)
    const decode = vi.spyOn(JSON, 'parse')
    let largeParses: number
    try {
      expect(await store.readAuthority(owner, check)).toBe(state)
      largeParses = decode.mock.calls.filter(([value]) => value.length > 1000).length
    } finally { decode.mockRestore() }
    expect(largeParses).toBe(0)

    const index = await readDisk(statePath, singleIndex)
    const path = join(historyDirectory, index.historySha256 + '.json')
    const original = await readFile(path)
    const edited = Buffer.from(original)
    edited[edited.indexOf('snapshot-0')] = 'S'.charCodeAt(0)
    expect(edited.equals(original)).toBe(false)
    const time = await stat(path)
    await writeFile(path, edited)
    await utimes(path, time.atime, time.mtime)
    await expect(store.readAuthority(owner, check)).rejects.toMatchObject({ field: 'storage.history' })
    await writeFile(path + '.replacement', original, { mode: 0o600 })
    await rename(path + '.replacement', path)
    expect(await store.readAuthority(owner, check)).toEqual(state)
    await writeFile(path + '.replacement', edited, { mode: 0o600 })
    await rename(path + '.replacement', path)
    await expect(store.readAuthority(owner, check)).rejects.toMatchObject({ field: 'storage.history' })
  })

  it('migrates a near-limit legacy document losslessly and accepts another version', async () => {
    const { root, store, statePath, legacy } = await nearLimitFixture()
    const before = await store.read(owner, check)
    expect(Object.keys(before.tasks)).toHaveLength(110)
    await store.update(owner, check, () => {})

    const compact = await readDisk(statePath, singleIndex)
    expect(Object.keys(compact.tasks)).toHaveLength(0)
    expect(compact.historySha256).toMatch(/^[a-f0-9]{64}$/)
    expect(compact.historySha256.length).toBe(64)
    const historyPath = join(root, 'members', owner, 'history', `${compact.historySha256}.json`)
    const history = await readDisk(historyPath, taskMap)
    expect(Object.keys(history)).toHaveLength(110)
    expect(compact.historySha256).toHaveLength(64)
    expect((await readFile(statePath)).byteLength).toBeLessThan(100_000)
    expect((await readFile(historyPath)).byteLength).toBeGreaterThan(7_000_000)
    expect(await store.read(owner, check)).toEqual(before)
    expect(await store.readAuthority(owner, check)).toEqual(before)
    const authority = await store.captureAuthority(owner, check)
    authority.check()

    const firstKey = Object.keys(before.tasks)[0]!
    await store.update(owner, check, (state) => {
      state.tasks[firstKey]!.versions.push({
        version: 2, snapshotId: 'snapshot-new', snapshotSha256: digest('d'), requestSha256: digest('e'),
        outputRoot: '/tmp/output-new', status: 'RENDERED', inputUploadBindings: ['new version'],
      })
    })
    const first = Object.keys(before.tasks)[0]!
    expect((await store.read(owner, check)).tasks[first]!.versions).toHaveLength(2)
    expect(await readdir(join(root, 'members', owner, 'history'))).toHaveLength(1)
    expect(legacy.tasks[firstKey]!.versions).toHaveLength(1)
  })

  it('refuses a history shard whose bytes differ from the state pin', async () => {
    const { root, store, statePath } = await nearLimitFixture()
    await store.update(owner, check, () => {})
    const compact = await readDisk(statePath, singleIndex)
    const historyPath = join(root, 'members', owner, 'history', `${compact.historySha256}.json`)
    await writeFile(historyPath, '{}', { mode: 0o600 })
    await expect(store.read(owner, check)).rejects.toMatchObject({ code: 'STORAGE_INVALID' })
  })
})
