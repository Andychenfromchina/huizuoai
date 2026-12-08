import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { WorkspaceTypertGenerator } from '../../packages/typert/generator/lib/types/workspace.js'
import VideoSettingsService from '../../packages/settings/video-settings/lib/types/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const lib = resolve(root, 'packages/settings/video-settings/lib')
const require = createRequire(resolve(lib, '../package.json'))
const dependencies = new Map([
  ["from 'zod'", () => require.resolve('zod')],
  ["from '@deepseek-ai/dsh-typert-protocol/remote-info'", () => require.resolve('@deepseek-ai/dsh-typert-protocol/remote-info')],
  ["from '@deepseek-ai/dsh-video-settings/remote-codecs'", () => require.resolve('@deepseek-ai/dsh-video-settings/remote-codecs')],
])

async function load(name) {
  let source = await readFile(resolve(lib, name), 'utf8')
  for (const [specifier, resolveDependency] of dependencies) {
    source = source.replaceAll(specifier, `from ${JSON.stringify(pathToFileURL(resolveDependency()).href)}`)
  }
  return import(`data:text/javascript,${encodeURIComponent(source)}`)
}

test('normal producer persists both video faces from source-owned business codecs', async () => {
  const options = { checkDiagnostics: false, rejectBuildOutputs: true }
  const first = new WorkspaceTypertGenerator(root, options).generate(['@deepseek-ai/dsh-video-settings'], ['host'])
  const second = new WorkspaceTypertGenerator(root, options).generate(['@deepseek-ai/dsh-video-settings'], ['host'])
  assert.equal(first.length, 1)
  const artifact = first[0]
  assert.equal(artifact.face, 'host')
  assert.ok(artifact.remote)
  assert.equal(artifact.js, await readFile(resolve(lib, 'typert.host.js'), 'utf8'))
  assert.equal(artifact.dts, await readFile(resolve(lib, 'typert.host.d.ts'), 'utf8'))
  assert.equal(artifact.remote.js, await readFile(resolve(lib, 'typert.remote-client.js'), 'utf8'))
  assert.equal(artifact.remote.dts, await readFile(resolve(lib, 'typert.remote-client.d.ts'), 'utf8'))
  assert.deepEqual(second.map(row => ({ js: row.js, dts: row.dts, remote: row.remote })),
    first.map(row => ({ js: row.js, dts: row.dts, remote: row.remote })))
  assert.match(artifact.js, /import \{ videoWorksRequest as \$codec0 \} from '@deepseek-ai\/dsh-video-settings\/remote-codecs'/u)
  assert.match(artifact.remote.js, /import \{ videoWorksResult as \$codec1 \} from '@deepseek-ai\/dsh-video-settings\/remote-codecs'/u)

  const { TYPERT } = await load('typert.host.js')
  const { TYPERT_REMOTE } = await load('typert.remote-client.js')
  const host = TYPERT.invocations.find(row => row.id.endsWith('#videoSettings/works'))
  const remote = TYPERT_REMOTE.descriptors.find(row => row.id.endsWith('#videoSettings/works'))
  assert.ok(host)
  assert.ok(remote)
  const request = remote.parameters[0].codec.create()
  const result = remote.result.create()
  assert.equal(host.parameters[0].codec.create(), request)
  assert.equal(host.result.create(), result)
  const hash = 'a'.repeat(64)
  const validRequest = { action: 'deliveryCheck.getMode', ownerEpoch: 'owner-epoch' }
  const validResult = { ok: true, ownerKey: hash, ownerEpoch: 'owner-epoch', action: 'deliveryCheck.getMode', mode: 'off' }
  assert.deepEqual(request.parse(validRequest), validRequest)
  assert.deepEqual(result.parse(validResult), validResult)
  assert.equal(request.safeParse({ ...validRequest, ownerEpoch: '   ' }).success, false)
  assert.equal(request.safeParse({ ...validRequest, extra: true }).success, false)
  assert.equal(result.safeParse({ ...validResult, ownerKey: 'short' }).success, false)
  assert.equal(result.safeParse({ ...validResult, mode: 'unknown' }).success, false)
  const sentenceRequest = {action:'reviseSubtitle',ownerEpoch:'owner-epoch',workId:'work',version:5,operationId:'sentence-op',
    replacements:[{wordIndex:19,endWordIndex:24,text:'剪辑视频、发布视频'},{wordIndex:25,endWordIndex:33,text:'运营视频号跟抖音号'}]}
  assert.deepEqual(request.parse(sentenceRequest),sentenceRequest)
  assert.equal(request.safeParse({...sentenceRequest,replacements:[{...sentenceRequest.replacements[0],text:''}]}).success,true)
  assert.equal(request.safeParse({...sentenceRequest,replacements:[sentenceRequest.replacements[0],{wordIndex:25,text:'词'}]}).success,false)
  const proofread = {...sentenceRequest,coverTitles:{title:'新主标题',subtitle:'新副标题'},draftRefs:[{draftId:'music-edit',version:1}]}
  assert.deepEqual(request.parse(proofread),proofread)
  assert.deepEqual(request.parse({...proofread,replacements:[]}),{...proofread,replacements:[]})
  assert.equal(request.safeParse({...proofread,coverTitles:{platformCopy:{}}}).success,false)
  assert.equal(request.safeParse({...proofread,draftRefs:[...proofread.draftRefs,...proofread.draftRefs]}).success,false)
  const recordedRepair = {action:'repair',ownerEpoch:'owner-epoch',workId:'work',version:7,operationId:'original',recoveryOnly:true}
  for (const descriptor of [host, remote]) {
    const codec = descriptor.parameters[0].codec.create()
    assert.deepEqual(codec.parse(recordedRepair), recordedRepair)
    assert.equal(codec.safeParse({...recordedRepair,recoveryOnly:false}).success, false)
    assert.equal(codec.safeParse({...recordedRepair,unexpected:true}).success, false)
  }
  const repair = {
    action: 'repair', ownerEpoch: 'owner-epoch', workId: 'work', version: 1, operationId: 'operation',
    coverRevision: { editedCover: { imageReceiptId: 'same', projectReceiptId: 'same' } },
    draftRefs: [{ draftId: 'draft', version: 1 }],
    targets: [{ kind: 'cover', platform: 'douyin', orientation: 'vertical' }],
  }
  assert.equal(request.safeParse(repair).success, false)
  const originalResult = {
    ok: true, ownerKey: hash, ownerEpoch: 'owner-epoch', action: 'listOriginalRecovery', sessionId: 'session-a',
    source: { status: 'available', reason: null },
    items: [{ task: { sessionId: 'session-b', taskId: 'task-a' }, operationId: 'operation', sourceSha256: null,
      status: 'PREPARED', attemptId: 'attempt', workId: null, canRecover: false }],
    works: [], reason: null,
  }
  assert.equal(result.safeParse(originalResult).success, false)
  const matching = structuredClone(originalResult)
  matching.items[0].task.sessionId = 'session-a'
  assert.deepEqual(result.parse(matching), matching)
  for (const action of ['deliveryCheck.getMode', 'deliveryCheck.setMode', 'deliveryCheck.list', 'deliveryCheck.sweep', 'deliveryCheck.logs']) {
    const failure = { ok: false, action, error: { code: 'DELIVERY_CHECK_FAILED', message: 'Operation unavailable.', retryable: false } }
    assert.deepEqual(result.parse(failure), failure)
    assert.equal(result.safeParse({ ...failure, error: { ...failure.error, retryable: 'yes' } }).success, false)
  }
  const service = Object.create(VideoSettingsService.prototype)
  Object.defineProperty(service, 'engine', { value: { bindings: { works: async () => {
    throw Object.assign(new Error('internal detail must not leak'), { code: 'DELIVERY_SWEEP_FAILED' })
  } } } })
  const failure = await service.workCall({ action: 'deliveryCheck.sweep', ownerEpoch: 'owner-epoch' })
  assert.equal(failure.ok, false)
  assert.equal(failure.action, 'deliveryCheck.sweep')
  assert.equal(failure.error.code, 'DELIVERY_SWEEP_FAILED')
  assert.doesNotMatch(JSON.stringify(failure), /internal detail must not leak/u)
  assert.deepEqual(host.result.create().parse(failure), failure)
  assert.deepEqual(result.parse(failure), failure)
})
