/**
 * stage1-r28 focused behavior pins for the newly ported R71
 * admitted-snapshot.ts (header-admitted physical reads). Real candidate
 * sources; this module's only runtime dependency is ./zstd.ts (node:zlib), so
 * no resolve hooks are needed. Real temp files, synthetic contents.
 *
 * Run: node --experimental-transform-types --test tests/migration/jsonl-r28-admitted-snapshot.test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { readAdmittedJsonlFile } =
  await import('../../packages/session/session-persistence-jsonl/src/admitted-snapshot.ts')
const { compressZstdFrame } =
  await import('../../packages/session/session-persistence-jsonl/src/zstd.ts')

const HEADER = '{"type":"session","version":5,"id":"r28-snapshot","createdAt":1,"isSeeded":false,"delegationDepth":0}\n'
const BODY = '{"type":"turn/start","seq":0,"time":1000,"data":{"turn":1}}\n'

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'r28-admitted-'))
  try { return await run(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

const noopCurrent = () => {}

test('stable plain read returns exact bytes and matching fd identity', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl')
  await writeFile(path, HEADER + BODY)
  const seen = []
  const result = await readAdmittedJsonlFile(path, 'none', line => seen.push(Buffer.from(line)), noopCurrent)
  assert.equal(result.bytes.toString('utf8'), HEADER + BODY)
  const st = await stat(path, { bigint: true })
  assert.equal(result.identity.dev, st.dev)
  assert.equal(result.identity.ino, st.ino)
  assert.equal(result.identity.size, st.size)
  assert.equal(seen.length, 1, 'validateHeader runs exactly once for a stable file')
  assert.equal(seen[0].toString('utf8'), HEADER, 'validation receives exactly the newline-terminated header line')
}))

test('stable zstd read validates the decoded first frame line', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl.zstd')
  const bytes = Buffer.concat([await compressZstdFrame(HEADER), await compressZstdFrame(BODY)])
  await writeFile(path, bytes)
  const seen = []
  const result = await readAdmittedJsonlFile(path, 'zstd', line => seen.push(Buffer.from(line)), noopCurrent)
  assert.equal(result.bytes.equals(bytes), true, 'returned bytes are the raw physical file')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].toString('utf8'), HEADER, 'zstd supplies the decoded header line to validation')
}))

test('a header change during validation rejects without authorizing the body', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl')
  await writeFile(path, HEADER + BODY)
  const replacement = '{"type":"session","version":5,"id":"r28-replaced","createdAt":1,"isSeeded":false,"delegationDepth":0}\n'
  assert.equal(replacement.length, HEADER.length, 'test setup: same-length header replacement')
  const read = readAdmittedJsonlFile(path, 'none', async () => {
    await writeFile(path, replacement + BODY)
  }, noopCurrent)
  await assert.rejects(read, /session artifact header changed during admitted read/)
}))

test('one body-only revision change permits exactly one retry with revalidation', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl')
  const bodyV2 = '{"type":"turn/start","seq":0,"time":1001,"data":{"turn":2}}\n'
  assert.equal(bodyV2.length, BODY.length, 'test setup: same-length body replacement')
  await writeFile(path, HEADER + BODY)
  let validations = 0
  const result = await readAdmittedJsonlFile(path, 'none', () => {
    validations += 1
    if (validations === 1) return writeFile(path, HEADER + bodyV2)
  }, noopCurrent)
  assert.equal(validations, 2, 'the retry revalidates the header on the same fd')
  assert.equal(result.bytes.toString('utf8'), HEADER + bodyV2, 'the retried read returns the new stable content')
}))

test('assertCurrent aborts the admitted read synchronously', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl')
  await writeFile(path, HEADER + BODY)
  const gone = new Error('admission withdrawn')
  await assert.rejects(
    readAdmittedJsonlFile(path, 'none', () => {}, () => { throw gone }),
    error => error === gone,
  )
}))

test('a pre-aborted signal rejects before any read', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl')
  await writeFile(path, HEADER + BODY)
  await assert.rejects(
    readAdmittedJsonlFile(path, 'none', () => {}, noopCurrent, AbortSignal.abort()),
    /aborted|abort/i,
  )
}))

test('a non-regular file is refused', () => withTempDir(async dir => {
  await assert.rejects(
    readAdmittedJsonlFile(dir, 'none', () => {}, noopCurrent),
    /session artifact is not a regular file/,
  )
}))

test('an artifact without a complete header line is refused', () => withTempDir(async dir => {
  const path = join(dir, 's.jsonl')
  await writeFile(path, Buffer.from('{"type":"session"', 'utf8'))
  await assert.rejects(
    readAdmittedJsonlFile(path, 'none', () => {}, noopCurrent),
    /session artifact has no complete header/,
  )
}))
