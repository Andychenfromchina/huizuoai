import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, cp as copyFile } from 'node:fs/promises'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, dirname, relative, isAbsolute, resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { platform, mod, createWorld, createHost } from './one-sentence-prd-t6-r1-modules.mjs'

const { createHostManifestAccess } = await platform('host-manifest.js')
const { createDirectHumanPublisher } = await platform('direct-human-publisher.js')
const { createPublishSessionAuthority } = await platform('publish-session-authority.js')
const execute = promisify(execFile)
await mkdir(join(process.cwd(), '.test-output'), { recursive: true })
const originalRoot = process.env.T12_ORIGINAL_ROOT
  ? resolve(process.env.T12_ORIGINAL_ROOT)
  : fileURLToPath(new URL('../../../evidence/original-media12/run-b0amv4', import.meta.url))
const originalManifest = JSON.parse(readFileSync(join(originalRoot, 'manifest.json'), 'utf8'))
const originalBytes = readFileSync(join(originalRoot, 'manifest.json'))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const identity = { sessionId: originalManifest.session_id, taskId: originalManifest.task_id }

// Build only the publisher's read path. The imported fixture's browser factories are
// used by existing tests; this file never calls fixture() or starts an upload.
async function readingHost(t, manifestPath, allowedRoots) {
  const caseRoot = await mkdtemp(join(process.cwd(), '.test-output', 't12-host-'))
  t.after(() => rm(caseRoot, { recursive: true, force: true }))
  await mkdir(join(caseRoot, 'workspace'))
  await mkdir(join(caseRoot, 'host'))
  const world = createWorld()
  world.task = identity
  const h = createHost(mod, world, { userData: join(caseRoot, 'host'), text: '只读原清单', workspace: join(caseRoot, 'workspace') })
  t.after(() => rm(h.userData, { recursive: true, force: true }))
  let agent
  h.ctx.tools.register({ name: 'capture-reader', execute: (_args, exec) => { agent = exec.agent } })
  await h.call('capture-reader')
  agent.id = identity.sessionId
  agent.session.id = identity.sessionId
  agent.session.header.id = identity.sessionId
  h.ctx.agents = { get: id => id === identity.sessionId ? agent : undefined, roots: () => [agent] }
  h.ctx.sessions.get = id => id === identity.sessionId ? agent.session : undefined
  h.ctx.effect = fn => fn()
  const check = () => {}
  h.services.set('membershipSession', { captureBusinessSession: () => ({ accountOwner: { ...agent.session.header.accountOwner }, assertCurrent: check }) })
  const grants = new Map()
  h.services.set('credentials', { readRecord: async key => grants.get(key), modifyRecord: async (key, fn) => grants.set(key, fn(grants.get(key))) })
  h.services.set('videoSettingsBindings', {
    assertContentReadPath(path) {
      if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path) throw Object.assign(new Error('UNREGISTERED_READ_ROOT'), { code: 'UNREGISTERED_READ_ROOT' })
      const info = lstatSync(path)
      if (!info.isFile() || info.isSymbolicLink()) throw Object.assign(new Error('UNSAFE_ARTIFACT'), { code: 'UNSAFE_ARTIFACT' })
      const actual = realpathSync(path)
      if (actual !== path || !allowedRoots.some(root => {
        const rel = relative(root, actual)
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
      })) throw Object.assign(new Error('UNREGISTERED_READ_ROOT'), { code: 'UNREGISTERED_READ_ROOT' })
    },
  })
  const bytes = await readFile(manifestPath)
  const receipt = {
    schema_version: 'baishang-video-settings-render.v1', work_id: originalManifest.work_id,
    session_id: identity.sessionId, task_id: identity.taskId, version: originalManifest.version,
    redo_of_version: originalManifest.redo_of_version, operation_id: originalManifest.operation_id,
    reservation_id: originalManifest.reservation_id, request_sha256: originalManifest.request_sha256,
    output_root: dirname(manifestPath), manifest_path: basename(manifestPath), manifest_sha256: sha(bytes), artifacts: [],
  }
  const bound = {
    task: identity, status: 'COMPLETED',
    reservation: { workId: originalManifest.work_id, version: originalManifest.version,
      operationId: originalManifest.operation_id, reservationId: originalManifest.reservation_id, displayId: originalManifest.display_id },
    receipt, snapshot: null, identities: {}, authority: { check, assertCurrent: async () => check() },
  }
  h.services.set('videoWorks', { async getBoundExecution(task, version) {
    assert.deepEqual(task, identity)
    assert.equal(version, originalManifest.version)
    return bound
  } })
  const adapter = { platforms: ['douyin'] }
  const publisher = createDirectHumanPublisher({ workspaceRoot: join(caseRoot, 'workspace'), hostStateRoot: h.userData, adapter })
  t.after(() => publisher.close())
  const sessionAuthority = createPublishSessionAuthority(h.ctx)
  const access = createHostManifestAccess(h.ctx, sessionAuthority, () => false)
  publisher.bindHostManifestAccess(access)
  const binding = { ...identity, workId: originalManifest.work_id, version: originalManifest.version, sha256: sha(bytes) }
  const read = (requestedPath = manifestPath) => access.withManifest(manifestPath, { agent }, binding,
    () => publisher.readManifestBinding(requestedPath, ['douyin'], { workIdentityOnly: true }))
  return { read, h, publisher }
}

test('T12 original registered manifest and video digest are read through the real Host binding', async t => {
  const manifestPath = join(originalRoot, 'manifest.json')
  const { read } = await readingHost(t, manifestPath, [originalRoot])
  const result = await read()
  assert.equal(result.manifest_sha256, sha(originalBytes))
  assert.equal(result.package_id, originalManifest.package_id)
  assert.equal(result.content.video_sha256, originalManifest.video.sha256)
  t.diagnostic(JSON.stringify({ manifestSha256: result.manifest_sha256, videoSha256: result.content.video_sha256 }))
})

test('T12 historical wrong relative root and a foreign absolute path stay refused', async t => {
  const manifestPath = join(originalRoot, 'manifest.json')
  const { read } = await readingHost(t, manifestPath, [originalRoot])
  await assert.rejects(read('media-output/run-b0amv4/manifest.json'), { code: 'DIRECT_PUBLISH_MANIFEST_MISSING' })
  await assert.rejects(read(join(dirname(manifestPath), 'editing', 'edited-final.mp4')), { code: 'DIRECT_PUBLISH_MANIFEST_PATH_INVALID' })
})

async function clonedCase(t) {
  const parent = await mkdtemp(join(process.cwd(), '.test-output', 't12-original-'))
  t.after(() => rm(parent, { recursive: true, force: true }))
  const root = join(parent, 'run-b0amv4')
  await execute('/bin/cp', ['-cR', originalRoot, root])
  return { parent, root, manifestPath: join(root, 'manifest.json') }
}

test('T12 symlinked final video is refused before any publication action', async t => {
  const { parent, root, manifestPath } = await clonedCase(t)
  const video = join(root, 'editing', 'edited-final.mp4')
  const outside = join(parent, 'outside.mp4')
  await copyFile(video, outside)
  await rm(video)
  await symlink(outside, video)
  const { read } = await readingHost(t, manifestPath, [root])
  await assert.rejects(read(), error => {
    t.diagnostic(JSON.stringify({ code: error.code ?? null, message: error.message }))
    return true
  })
})

test('T12 one-byte copy drift is refused and the baseline copy remains unchanged', async t => {
  const { root, manifestPath } = await clonedCase(t)
  const copy = join(root, 'publish-copy-douyin.json')
  await writeFile(copy, Buffer.concat([await readFile(copy), Buffer.from(' ')]))
  const { read } = await readingHost(t, manifestPath, [root])
  await assert.rejects(read(), error => {
    t.diagnostic(JSON.stringify({ code: error.code ?? null, message: error.message }))
    return true
  })
  assert.equal(sha(await readFile(join(originalRoot, 'publish-copy-douyin.json'))), originalManifest.platforms.douyin.copy.sha256)
})
