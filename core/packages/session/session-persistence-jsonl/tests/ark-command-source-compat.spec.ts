/** Read-only compatibility for the exact legacy generate-current self-run reference. */
import { Context } from '@deepseek-ai/cordis'
import { CommandId } from '@deepseek-ai/dsh-commands'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionFormatJsonValue } from '@deepseek-ai/dsh-session-format'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generationLogPath, type JsonlCompression } from '../src/format.ts'
import { compressZstdFrame, decompressZstdFrame, scanZstdFrames } from '../src/zstd.ts'

type Row = { type: string; data: Record<string, SessionFormatJsonValue>; surfaceOp?: SessionFormatJsonValue; sourceEventSeqs?: number[] }
const roots: string[] = []
const contexts = new Set<Context>()
const id = SessionId('ark-command-source-compat')
const user = (messageId = 'human'): Row => ({ type: 'user/message', surfaceOp: 'append', data: {
  id: messageId, role: 'user', content: [{ type: 'text', text: 'Continue the synthetic job' }], source: { kind: 'user' },
} })
const run = (commandId: string, name = 'generate-current'): Row => ({ type: 'command/run', data: {
  commandId, name, args: ' start 11111111-1111-4111-8111-111111111111', source: { kind: 'user' },
} })
const done = (commandId: string, sourceEventSeq: number): Row => ({ type: 'command/done', data: {
  commandId, kind: 'success', text: `Synthetic outcome ${commandId}`, sourceEventSeq,
} })
const legacy = (): Row[] => [user(), run('ark-a'), done('ark-a', 1), run('ark-b'), done('ark-b', 3)]

afterEach(async () => {
  try { await Promise.all([...contexts].map(ctx => ctx.fiber.dispose())) }
  finally {
    contexts.clear()
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  }
})

async function mount(root: string, compression: JsonlCompression): Promise<Context> {
  const ctx = new Context()
  contexts.add(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root, compression })
  return ctx
}

async function close(ctx: Context): Promise<void> {
  await ctx.fiber.dispose()
  contexts.delete(ctx)
}

async function seed(rows: Row[], compression: JsonlCompression) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-ark-command-compat-'))
  roots.push(root)
  const path = generationLogPath(root, undefined, id, SESSION_FORMAT_VERSION, compression)
  const header = { type: 'session', version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false, delegationDepth: 0 }
  const events = rows.map((row, seq) => ({ ...row, seq, time: seq + 2 }))
  const headerLine = `${JSON.stringify(header)}\n`
  // JSON.stringify erases negative zero, so preserve that forbidden literal in the physical negative fixture.
  const body = events.map(event => `${Object.is(event.data['sourceEventSeq'], -0)
    ? JSON.stringify(event).replace('"sourceEventSeq":0', '"sourceEventSeq":-0') : JSON.stringify(event)}\n`).join('')
  const bytes = compression === 'none' ? Buffer.from(headerLine + body) : Buffer.concat([
    await compressZstdFrame(headerLine), await compressZstdFrame(body),
  ])
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes, { mode: 0o600 })
  return { root, path, bytes, events, identity: await stat(path, { bigint: true }) }
}

async function read(ctx: Context) {
  const handle = await ctx.sessionPersistence.open(id, 'read')
  try { return (await handle.read()).events }
  finally { await handle.close() }
}

async function unchanged(f: Awaited<ReturnType<typeof seed>>): Promise<void> {
  expect(await readFile(f.path)).toEqual(f.bytes)
  const current = await stat(f.path, { bigint: true })
  for (const key of ['dev', 'ino', 'size', 'mode', 'mtimeNs', 'ctimeNs'] as const) expect(current[key]).toBe(f.identity[key])
}

describe('Ark command source compatibility through the JSONL provider', () => {
  it.each(['none', 'zstd'] as const)('legacy %s: projects only invalid own-run references, preserves bytes, and safely appends after reopening', async (compression) => {
    const f = await seed(legacy(), compression)
    const expected = structuredClone(f.events)
    delete expected[2]!.data['sourceEventSeq']
    delete expected[4]!.data['sourceEventSeq']
    const first = await mount(f.root, compression)
    expect(await read(first)).toEqual(expected)
    await close(first)
    await unchanged(f)

    const second = await mount(f.root, compression)
    const writer = await second.sessionPersistence.open(id, 'write')
    const appended: SessionEvent[] = [
      { type: 'command/run', seq: SessionSeq(5), time: 20, data: { commandId: CommandId('ordinary'), name: 'status', source: { kind: 'user' } } },
      { type: 'command/done', seq: SessionSeq(6), time: 21, data: { commandId: CommandId('ordinary'), kind: 'success', text: 'read-only status', sourceEventSeq: SessionSeq(0) } },
    ]
    try {
      expect((await writer.read()).events).toEqual(expected)
      await writer.append(appended)
    } finally { await writer.close() }
    await close(second)
    const afterAppend = await readFile(f.path)
    expect(afterAppend.length).toBeGreaterThan(f.bytes.length)
    expect(afterAppend.subarray(0, f.bytes.length)).toEqual(f.bytes)
    expect((await stat(f.path, { bigint: true })).ino).toBe(f.identity.ino)

    const third = await mount(f.root, compression)
    expect(await read(third)).toEqual([...expected, ...appended])
    await close(third)
    expect(await readFile(f.path)).toEqual(afterAppend)
  })

  it('torn zstd: projects in memory but rewrites recovered records with their original optional source field', async () => {
    const f = await seed([user()], 'zstd')
    const recovered = [run('torn-ark'), done('torn-ark', 1)].map((row, index) => ({ ...row, seq: index + 1, time: index + 3 }))
    const frame = await compressZstdFrame(recovered.map(row => `${JSON.stringify(row)}\n`).join(''))
    await appendFile(f.path, frame.subarray(0, -1))
    const tornBytes = await readFile(f.path), tornIdentity = await stat(f.path, { bigint: true })
    const expected = structuredClone([...f.events, ...recovered])
    delete expected[2]!.data['sourceEventSeq']
    const reader = await mount(f.root, 'zstd')
    expect(await read(reader)).toEqual(expected)
    await close(reader)
    expect(await readFile(f.path)).toEqual(tornBytes)
    expect(await stat(f.path, { bigint: true })).toMatchObject({
      ino: tornIdentity.ino, size: tornIdentity.size, mtimeNs: tornIdentity.mtimeNs,
    })

    const ctx = await mount(f.root, 'zstd')
    const writer = await ctx.sessionPersistence.open(id, 'write')
    const appended: SessionEvent[] = [
      { type: 'command/run', seq: SessionSeq(3), time: 10, data: { commandId: CommandId('status-after-torn'), name: 'status', source: { kind: 'user' } } },
      { type: 'command/done', seq: SessionSeq(4), time: 11, data: { commandId: CommandId('status-after-torn'), kind: 'success', text: 'status only', sourceEventSeq: SessionSeq(0) } },
    ]
    try { await writer.append(appended) }
    finally { await writer.close() }
    await close(ctx)
    const repaired = await readFile(f.path)
    expect(repaired.subarray(0, f.bytes.length)).toEqual(f.bytes)
    // B84 repairs complete recovered records through a synced temporary file
    // and atomic rename; read-only access above must still preserve the inode.
    const repairedIdentity = await stat(f.path, { bigint: true })
    expect(repairedIdentity.ino).not.toBe(tornIdentity.ino)
    expect(repairedIdentity.mode).toBe(tornIdentity.mode)
    const scan = scanZstdFrames(repaired)
    expect(scan.tornStart).toBeUndefined()
    const decoded = Buffer.concat(await Promise.all(scan.frames.map(part => decompressZstdFrame(repaired.subarray(part.start, part.end)))))
    const physical = decoded.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line) as unknown)
    expect(physical.slice(1)).toEqual([...f.events, ...recovered, ...appended])

    const reopened = await mount(f.root, 'zstd')
    expect(await read(reopened)).toEqual([...expected, ...appended])
    await close(reopened)
    expect(await readFile(f.path)).toEqual(repaired)
  })

  it('preserves a legitimate compaction-summary domain reference and every surrounding event', async () => {
    const rows: Row[] = [
      run('compact', 'compact'), { type: 'turn/start', data: { turn: 1 } }, user(),
      { type: 'compaction/start', data: { compactionId: 'c', turn: 1, sourceCommandId: 'compact' } },
      { type: 'compaction/summary', data: { compactionId: 'c', sourceCommandId: 'compact', summary: [{ type: 'text', text: 'summary' }], shadowedRange: { start: 2, end: 2 }, shadowedSeqs: [2], shadowedTokenCount: 1, provider: 'mock', model: 'mock' } },
      { ...user('checkpoint'), data: { ...user('checkpoint').data, source: { kind: 'compact-checkpoint', compactionId: 'c', sourceCommandId: 'compact' } }, surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, sourceEventSeqs: [2, 3, 4] },
      { type: 'compaction/end', data: { compactionId: 'c', sourceCommandId: 'compact', turn: 1 } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }, done('compact', 4),
    ]
    const f = await seed(rows, 'none')
    const ctx = await mount(f.root, 'none')
    expect(await read(ctx)).toEqual(f.events)
    await close(ctx)
    await unchanged(f)
  })

  const refused: Array<[string, () => Row[]]> = [
    ['other command name', () => [user(), run('a', 'other-command'), done('a', 1)]],
    ['foreign command reference', () => [user(), run('a'), run('b'), done('a', 2)]],
    ['duplicate paired run', () => [user(), run('a'), run('a'), done('a', 1)]],
    ['command/done target', () => [user(), run('a'), done('a', 0), run('b'), done('b', 2)]],
    ['self reference', () => [user(), run('a'), done('a', 2)]],
    ['future reference', () => [user(), run('a'), done('a', 3), user('later')]],
    ['error outcome', () => [user(), run('a'), { ...done('a', 1), data: { ...done('a', 1).data, kind: 'error' } }]],
    ['missing paired run', () => [user(), run('b'), done('a', 1)]],
    ['non-user command source', () => [user(), { ...run('a'), data: { ...run('a').data, source: { kind: 'tool' } } }, done('a', 1)]],
    ['preview arguments', () => [user(), { ...run('a'), data: { ...run('a').data, args: ' preview' } }, done('a', 1)]],
    ['list arguments', () => [user(), { ...run('a'), data: { ...run('a').data, args: ' list' } }, done('a', 1)]],
    ['malformed start arguments', () => [user(), { ...run('a'), data: { ...run('a').data, args: ' start not-an-option' } }, done('a', 1)]],
    ['negative-zero source', () => [run('a'), done('a', -0)]],
    ...[-1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1].map((source): [string, () => Row[]] => [
      `invalid source ${JSON.stringify(source)}`, () => [user(), run('a'), { ...done('a', 1), data: { ...done('a', 1).data, sourceEventSeq: source } }],
    ]),
  ]
  it.each(refused)('refuses %s without modifying the committed file', async (_label, rows) => {
    const f = await seed(rows(), 'none')
    for (const access of ['read', 'write'] as const) {
      const ctx = await mount(f.root, 'none')
      const operation = async () => {
        const handle = await ctx.sessionPersistence.open(id, access)
        try { await handle.read() }
        finally { await handle.close() }
      }
      await expect(operation()).rejects.toThrow()
      await close(ctx)
      await unchanged(f)
    }
  })
})
