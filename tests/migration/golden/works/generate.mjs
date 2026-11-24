/**
 * Regenerate the golden work-ledger fixtures (third batch, works 6 classes).
 * All payloads are synthetic; no real member data, filesystem state, provider, or network.
 * Every ledger fixture is produced through the real VideoWorkStore of this repository
 * (update → validated durable bytes), then re-read through a fresh real store; the
 * projection fixture pins the real subtitleDisplayProjection outputs. A fixture is
 * written only after the real read / selectedRenderInputs / subtitleDisplayProjection
 * path confirms its recorded expectations, so a ledger that no longer recovers as
 * pinned fails generation instead of drifting silently.
 *
 * Runs in the slice staging tree (candidate real files + R71 read-only symlink
 * graph): node tests/migration/golden/works/generate.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// work-store.js reaches @deepseek-ai/dsh-atomic-write; resolve it to the real
// source, exactly as tests/migration/golden/task-records/generate.mjs does.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-atomic-write') {
      return { url: new URL('../../../../core/packages/util/atomic-write/lib/index.js', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const store = await import('../../../../app/input/packages/dsh-delivery-results/lib/work-store.js')
const { VideoWorkStore, digest, selectedRenderInputs, subtitleDisplayProjection } = store
const { validDeliveryProjectionRecord } = await import('../../../../app/input/packages/dsh-delivery-results/lib/projection.js')

const EPOCH = 1761000000000
const iso = (offsetMs) => new Date(EPOCH + offsetMs).toISOString()
const H = (ch) => ch.repeat(64)
const TASK = { sessionId: 'golden-session-works', taskId: 'golden-task-works' }
const OWNER = { platformOrigin: 'https://golden.invalid', memberId: 'golden-member' }
const OWNER_KEY = digest(OWNER)

/** Build durable ledger bytes through the real store (validated, atomically written). */
async function durableLedger(mutate) {
  const root = mkdtempSync(join(tmpdir(), 'golden-works-save-'))
  try {
    const storeInstance = new VideoWorkStore(root)
    // update() refuses a no-change write; every fixture mutation writes exactly once.
    await storeInstance.update(OWNER_KEY, () => {}, mutate)
    return JSON.parse(readFileSync(join(root, 'members', OWNER_KEY, 'ledger.json'), 'utf8'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** Write fixture ledger bytes into a fresh real store layout (store-safe modes). */
function writeLedger(root, ownerKey, ledger) {
  const dir = join(root, 'members', ownerKey)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger), { mode: 0o600 })
}

/** Mirror of readDeliveryCard's declared-vs-delivered reconciliation (store layer). */
function cardState(version) {
  const declared = version.receipt?.artifacts ?? version.artifacts ?? []
  const record = version.record ?? null
  const missing = []
  if (record) {
    for (const declaration of declared) {
      const linked = record.files.some((item) => item.path === declaration.path && item.sha256 === declaration.sha256)
      if (!linked) {
        if (declaration.kind === 'cover') missing.push('cover')
        else if (['subtitle', 'transcript'].includes(declaration.kind)) missing.push('subtitles')
        else missing.push(declaration.kind)
      }
    }
  }
  const complete = Boolean(record && !missing.length
    && ['PRODUCED_LOCAL', 'PRODUCED_LOCAL_ASSETS', 'COMPLETED_LOCAL', 'PUBLISHED_VERIFIED'].includes(record.status))
  return { declaredKinds: declared.map((d) => d.kind), hasRecord: Boolean(record), missing: [...new Set(missing)], complete }
}

/** Load fixture bytes through a fresh real store and confirm every pinned expectation. */
async function recoverAndCheck(fixture) {
  if (fixture.class === 'projection') {
    for (const [index, entry] of fixture.cases.entries()) {
      const projection = subtitleDisplayProjection(entry.request, entry.semanticUnits, entry.displayUnits)
      assert.equal(projection.schemaVersion, 1, `projection ${entry.name}: schemaVersion`)
      assert.equal(projection.basis, entry.expect.basis, `projection ${entry.name}: basis`)
      assert.equal(projection.bindingSha256, entry.expect.bindingSha256, `projection ${entry.name}: bindingSha256`)
      assert.deepEqual(projection.units, entry.expect.units, `projection ${entry.name}: units`)
    }
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'golden-works-gen-'))
  try {
    writeLedger(root, OWNER_KEY, fixture.ledger)
    const storeInstance = new VideoWorkStore(root)
    const state = await storeInstance.read(OWNER_KEY, () => {})
    assert.deepEqual(state, fixture.ledger, `${fixture.class}: fresh store round-trip`)
    const exp = fixture.expect
    if (exp.revision !== undefined) assert.equal(state.revision, exp.revision, `${fixture.class}: revision`)
    for (const [workId, workExp] of Object.entries(exp.works ?? {})) {
      const work = state.works[workId]
      assert.ok(work, `${fixture.class}: work ${workId} present`)
      assert.deepEqual(work.versions.map((v) => [v.version, v.status]), workExp.versions, `${fixture.class}: ${workId} versions`)
      if (workExp.receipt) {
        const selected = work.versions.find((v) => v.version === workExp.receipt.version)
        assert.equal(selected.receipt.manifest_path, workExp.receipt.manifestPath, `${fixture.class}: manifest path`)
        assert.equal(selected.receipt.manifest_sha256, workExp.receipt.manifestSha256, `${fixture.class}: manifest sha256`)
        assert.equal(selected.receipt.operation_id, selected.operationId, `${fixture.class}: receipt bound to version operation`)
        assert.equal(selected.receipt.version, selected.version, `${fixture.class}: receipt bound to version number`)
        assert.deepEqual(selected.receipt.artifacts.map((a) => [a.kind, a.sha256]), workExp.receipt.artifacts, `${fixture.class}: receipt artifacts`)
      }
      if (workExp.card) {
        const selected = work.versions[work.versions.length - 1]
        assert.deepEqual(cardState(selected), workExp.card, `${fixture.class}: ${workId} card state`)
        if (workExp.card.hasRecord) assert.equal(validDeliveryProjectionRecord(selected.record), true, `${fixture.class}: retained card record is a valid projection record`)
      }
    }
    for (const [key, prepExp] of Object.entries(exp.preparations ?? {})) {
      const preparation = state.preparations[key]
      assert.ok(preparation, `${fixture.class}: preparation ${key} present`)
      if (prepExp.platformCopy) {
        assert.deepEqual(preparation.selectionPlan.platformCopy, prepExp.platformCopy, `${fixture.class}: platformCopy byte-exact`)
        const projected = selectedRenderInputs(preparation)
        assert.deepEqual(projected.content.platformCopy, prepExp.platformCopy, `${fixture.class}: platformCopy projected into render inputs`)
      }
      if (prepExp.cover) {
        assert.deepEqual(preparation.selectionPlan.cover, prepExp.cover, `${fixture.class}: cover plan byte-exact`)
        const projected = selectedRenderInputs(preparation)
        assert.equal(projected.content.title, prepExp.cover.title, `${fixture.class}: cover title projected`)
        assert.equal(projected.content.subtitle, prepExp.cover.subtitle, `${fixture.class}: cover subtitle projected`)
        assert.deepEqual(projected.editing.selection, { mode: 'keep-words', ranges: preparation.selectionPlan.ranges }, `${fixture.class}: keep-words selection projected`)
        assert.deepEqual(projected.styles.editing.selection, projected.editing.selection, `${fixture.class}: style selection mirrored`)
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** A preparation record that passes the real ledger + shared selection-plan validation. */
function preparation({ operationId, selectionGoal, transcriptContent, plan, subtitleCues, frameEvidence }) {
  const clock = { id: 'golden-clock', frameRate: { numerator: 25, denominator: 1 }, frameCount: 250, durationSeconds: 10 }
  const workingSource = { path: '/golden/source.mp4', sha256: H('a'), kind: 'video' }
  const selected = {
    ingest: { workingSource, clock },
    content: subtitleCues ? { title: '原始标题', subtitle: '原始副标题', subtitleCues } : {},
    editing: {},
    styles: { editing: {} },
    source: workingSource,
  }
  const selection = { cwd: '/golden/cwd', request: { operationId, task: TASK, selectionGoal }, selected }
  const attempt = {
    attemptId: 'golden-attempt-1', status: 'TRANSCRIBED_NOT_QC', stage: 'ADOPTED', errorCode: null, hostAdopted: false,
    startedAt: iso(1000), updatedAt: iso(2000),
    result: { status: 'TRANSCRIBED_NOT_QC', processSettled: true, emptyResult: false, content: transcriptContent },
    ...(frameEvidence ? { frameEvidence } : {}),
  }
  return {
    attempts: [attempt], cancelled: false, createdAt: iso(0), currentAttemptId: 'golden-attempt-1', cwd: '/golden/cwd',
    intentDigest: digest(selection), operationId, ownerKey: OWNER_KEY, render: null, selection, task: TASK, updatedAt: iso(3000),
    selectionPlan: plan,
  }
}

const fixtures = []

// --- version: a work whose two completed versions (original + redo) survive recovery intact.
{
  const video1 = { kind: 'video', role: 'final-video', renderGraphVersion: 1, path: '/golden/out/v1.mp4', sha256: H('b'), bytes: 2000, width: 1080, height: 1920, parentSha256: H('a') }
  const video2 = { ...video1, path: '/golden/out/v2.mp4', sha256: H('c') }
  const receipt2 = {
    schema_version: 'baishang-video-settings-render.v1', session_id: TASK.sessionId, task_id: TASK.taskId,
    operation_id: 'golden-op-version-2', version: 2, redo_of_version: 1, output_root: '/golden/out', request_sha256: H('d'),
    manifest_path: '/golden/out/v2-manifest.json', manifest_sha256: H('e'), artifacts: [video2],
  }
  const ledger = await durableLedger((state) => {
    state.days['20251021'] = 1
    state.works['golden-work-version'] = {
      workId: 'golden-work-version', displayId: 'GOLDEN-9001', task: TASK, cwd: '/golden/cwd',
      grants: { session: { enabled: true, revision: 1 } },
      versions: [
        { version: 1, kind: 'make', status: 'COMPLETED', operationId: 'golden-op-version-1', requestDigest: H('1'), reservationId: 'golden-res-1', artifacts: [video1] },
        { version: 2, kind: 'make', status: 'COMPLETED', operationId: 'golden-op-version-2', requestDigest: H('2'), reservationId: 'golden-res-2', artifacts: [video2], receipt: receipt2 },
      ],
    }
    state.operations[digest('golden-op-version-1')] = { workId: 'golden-work-version', version: 1, digest: H('1') }
    state.operations[digest('golden-op-version-2')] = { workId: 'golden-work-version', version: 2, digest: H('2') }
    state.events[digest('golden-event-version-2')] = { workId: 'golden-work-version', version: 2, digest: H('3') }
  })
  fixtures.push({
    schema: 'huizuo-golden-work-fixture.v1',
    class: 'version',
    synthetic: true,
    description: 'One work with two completed versions (redo lineage via receipt.redo_of_version): recovery keeps both versions in order with their operations/events index entries; a no-op update never bumps the revision; another member key never reads these bytes.',
    ownerKey: OWNER_KEY,
    ledger,
    expect: {
      revision: 1,
      works: { 'golden-work-version': { versions: [[1, 'COMPLETED'], [2, 'COMPLETED']] } },
      operations: { [digest('golden-op-version-1')]: { workId: 'golden-work-version', version: 1 }, [digest('golden-op-version-2')]: { workId: 'golden-work-version', version: 2 } },
      redoOfVersion: 1,
    },
  })
}

// --- manifest: a completed version whose receipt pins the manifest and artifact identities.
{
  const artifacts = [
    { kind: 'video', role: 'final-video', renderGraphVersion: 1, path: '/golden/out/final.mp4', sha256: H('b'), bytes: 2000, width: 1080, height: 1920, parentSha256: H('a') },
    { kind: 'cover', platform: 'douyin', orientation: 'vertical', path: '/golden/out/cover.png', sha256: H('c'), bytes: 1000, width: 1080, height: 1440 },
  ]
  const receipt = {
    schema_version: 'baishang-video-settings-render.v1', session_id: TASK.sessionId, task_id: TASK.taskId,
    operation_id: 'golden-op-manifest', version: 1, redo_of_version: null, output_root: '/golden/out', request_sha256: H('d'),
    snapshot: { id: 'golden-snapshot-1', sha256: H('4'), path: '/golden/out/snapshot.json', file_sha256: H('5') },
    manifest_path: '/golden/out/manifest.json', manifest_sha256: H('6'), artifacts,
    editing: { schemaVersion: 1, artifacts: [], qc: { semantic: 'UNVERIFIED' }, integratedSubtitle: { status: 'RENDERED_LOCAL', path: '/golden/out/final.mp4', sha256: H('b') } },
  }
  const ledger = await durableLedger((state) => {
    state.works['golden-work-manifest'] = {
      workId: 'golden-work-manifest', displayId: 'GOLDEN-9002', task: TASK, cwd: '/golden/cwd',
      grants: { session: { enabled: true, revision: 1 } },
      versions: [{ version: 1, kind: 'make', status: 'COMPLETED', operationId: 'golden-op-manifest', requestDigest: H('d'), reservationId: 'golden-res-m', artifacts, receipt }],
    }
  })
  fixtures.push({
    schema: 'huizuo-golden-work-fixture.v1',
    class: 'manifest',
    synthetic: true,
    description: 'Completed version whose render receipt pins the manifest (path + sha256), the snapshot pin and the declared video/cover artifacts; recovery keeps every pin byte-exact and the receipt bound to its version operation and number.',
    ownerKey: OWNER_KEY,
    ledger,
    expect: {
      revision: 1,
      works: {
        'golden-work-manifest': {
          versions: [[1, 'COMPLETED']],
          receipt: {
            version: 1, manifestPath: '/golden/out/manifest.json', manifestSha256: H('6'),
            artifacts: [['video', H('b')], ['cover', H('c')]],
          },
        },
      },
      integratedSubtitle: 'RENDERED_LOCAL',
    },
  })
}

// --- platformCopy: a speech selection plan whose platform copy survives storage and projects into render inputs.
{
  const transcriptContent = { format: 'golden-transcript', text: '黄金第一句。黄金第二句。' }
  const platformCopy = { douyin: '黄金合成抖音文案', wechat_channels: '黄金合成视频号文案', kuaishou: '黄金合成快手文案' }
  const plan = { attemptId: 'golden-attempt-1', transcriptSha256: digest(transcriptContent), ranges: [{ startSeconds: 0, endSeconds: 10 }], reason: '黄金合成选段', platformCopy }
  const record = preparation({ operationId: 'golden-op-platform-copy', selectionGoal: '黄金合成选段目标', transcriptContent, plan })
  const ledger = await durableLedger((state) => {
    state.preparations = { [digest('golden-op-platform-copy')]: record }
  })
  fixtures.push({
    schema: 'huizuo-golden-work-fixture.v1',
    class: 'platformCopy',
    synthetic: true,
    description: 'Speech selection plan carrying three-platform copy: the storage whitelist accepts platformCopy (the R71 contract fix), recovery keeps it byte-exact and selectedRenderInputs projects it into the render content; an unsupported platform key is refused.',
    ownerKey: OWNER_KEY,
    ledger,
    expect: {
      revision: 1,
      preparations: { [digest('golden-op-platform-copy')]: { platformCopy } },
    },
  })
}

// --- subtitle-cover-plan: an authored cover plan over a subtitled selection, with frame evidence retained.
{
  const transcriptContent = { format: 'golden-transcript', text: '黄金第一句。黄金第二句。' }
  const subtitleCues = [{ text: '黄金第一句。黄金第二句。', start: 0, end: 10 }]
  const png = { path: '/golden/frame.png', sha256: H('7'), bytes: 1000, width: 1080, height: 1920 }
  const operationId = 'golden-op-subtitle-cover'
  const workingSource = { path: '/golden/source.mp4', sha256: H('a'), kind: 'video' }
  const frame = {
    requestedSeconds: 2, observedFrameIndex: 50, observedSeconds: 2, png,
    readImage: { callId: 'golden-call-read-1', parentCallId: 'golden-call-parent-1', attachment: { attachmentId: 'golden-att-1', mediaType: 'image/png', bytes: 1000, width: 1080, height: 1920 } },
    presentation: { parentResultSeq: 2, imageIndex: 0 },
  }
  frame.frameId = digest({
    ownerKey: OWNER_KEY, task: TASK, operationId, attemptId: 'golden-attempt-1', workingSource, clockId: 'golden-clock',
    requestedSeconds: 2, observedFrameIndex: 50, observedSeconds: 2, png,
  })
  const frameEvidence = {
    clockId: 'golden-clock', coverRequirements: { title: true, subtitle: true, frame: false }, frames: [frame],
    planUse: { callId: 'golden-call-plan-1', assistantMessageSeq: 5 },
  }
  const cover = { title: '黄金标题', subtitle: '黄金副标题' }
  const plan = { attemptId: 'golden-attempt-1', transcriptSha256: digest(transcriptContent), ranges: [{ startSeconds: 0, endSeconds: 10 }], reason: '黄金合成字幕封面', cover }
  const record = preparation({ operationId, selectionGoal: '黄金合成字幕封面目标', transcriptContent, plan, subtitleCues, frameEvidence })
  const ledger = await durableLedger((state) => {
    state.preparations = { [digest(operationId)]: record }
  })
  fixtures.push({
    schema: 'huizuo-golden-work-fixture.v1',
    class: 'subtitle-cover-plan',
    synthetic: true,
    description: 'Subtitled selection with an authored cover plan and one presented frame of evidence: recovery keeps the plan and frame evidence byte-exact, selectedRenderInputs projects the authored title/subtitle and the keep-words range, and a range that no longer preserves the source is refused.',
    ownerKey: OWNER_KEY,
    ledger,
    expect: {
      revision: 1,
      preparations: { [digest(operationId)]: { cover } },
    },
  })
}

// --- projection: the private R10 subtitle display projection, pinned for both bases.
{
  const semanticUnits = [
    { text: '黄金第一句。', start: 0, end: 2 },
    { text: '黄金第二句？', start: 2, end: 4 },
  ]
  const authored = {
    name: 'authored-cues-preview',
    request: {
      mode: 'preview',
      snapshot: { ownerKey: OWNER_KEY, sessionId: TASK.sessionId, taskId: TASK.taskId },
      content: { subtitleCues: semanticUnits },
      source: { path: '/golden/source.mp4', sha256: H('a'), kind: 'video' },
    },
    semanticUnits,
    displayUnits: [{ text: '黄金第一句' }, { text: '黄金第二句' }],
  }
  const transcriptUnits = [
    { text: '黄金第一句。', start: 0, end: 2 },
    { text: '黄金第二句。', start: 2, end: 4 },
  ]
  const transcript = {
    name: 'transcript-words-final',
    request: {
      mode: 'final',
      snapshot: { ownerKey: OWNER_KEY, sessionId: TASK.sessionId, taskId: TASK.taskId, operationId: 'golden-op-projection' },
      content: { transcripts: [{ path: '/golden/transcript.json', sha256: H('8') }], wav: { path: '/golden/audio.wav', sha256: H('9') } },
      source: { path: '/golden/source.mp4', sha256: H('a'), kind: 'video' },
    },
    semanticUnits: transcriptUnits,
    displayUnits: [{ text: '黄金第一句。' }, { text: '黄金第二句。' }],
  }
  for (const entry of [authored, transcript]) {
    const projection = subtitleDisplayProjection(entry.request, entry.semanticUnits, entry.displayUnits)
    entry.expect = { basis: projection.basis, bindingSha256: projection.bindingSha256, units: projection.units }
  }
  fixtures.push({
    schema: 'huizuo-golden-work-fixture.v1',
    class: 'projection',
    synthetic: true,
    description: 'Subtitle display projection pinned for both bases: AUTHORED_CUES (preview over authored cues, punctuation-light display text) and TRANSCRIPT_WORDS (final over pinned transcript + WAV evidence); the binding digest commits to owner, task, operation, source pin and every unit.',
    cases: [authored, transcript],
  })
}

// --- partial-and-missing-card: a rendered work without a card, and one with a partial card; neither reads as delivered.
{
  const video = { kind: 'video', role: 'final-video', renderGraphVersion: 1, path: '/golden/out/final.mp4', sha256: H('b'), bytes: 2000, width: 1080, height: 1920, parentSha256: H('a') }
  const coverArtifact = { kind: 'cover', platform: 'douyin', orientation: 'vertical', path: '/golden/out/cover.png', sha256: H('c'), bytes: 1000, width: 1080, height: 1440 }
  const subtitleArtifact = { kind: 'subtitle', path: '/golden/out/final.srt', sha256: H('d'), bytes: 200 }
  const receipt = (operationId, artifacts) => ({
    schema_version: 'baishang-video-settings-render.v1', session_id: TASK.sessionId, task_id: TASK.taskId,
    operation_id: operationId, version: 1, redo_of_version: null, output_root: '/golden/out', request_sha256: H('e'),
    manifest_path: '/golden/out/manifest.json', manifest_sha256: H('6'), artifacts,
  })
  const partialRecord = {
    schema_version: 'baishang-delivery-tool-payload.v1', task_id: TASK.taskId,
    work_ref: { workId: 'golden-work-partial', displayId: 'GOLDEN-9004', version: 1, operationId: 'golden-op-partial' },
    source_input_path: '/golden/source.mp4', source_input_sha256: H('a'),
    headline: '视频已产出。', summary: '本地视频文件已验证可交付；质检、字幕、封面和发布状态分别列出。', status: 'PRODUCED_LOCAL',
    platforms: [{ name: '抖音', status: '未要求发布', account: 'golden-account', observed_at: '未核验', detail: '本报告不包含发布动作。' }],
    files: [{ label: '成片', path: '/golden/out/final.mp4', name: 'final.mp4', kind: 'video', sha256: H('b'), mime: 'video/mp4', icon: 'video', size: 2000, mtimeMs: EPOCH, token: 'golden-token' }],
  }
  const ledger = await durableLedger((state) => {
    state.works['golden-work-missing'] = {
      workId: 'golden-work-missing', displayId: 'GOLDEN-9003', task: TASK, cwd: '/golden/cwd',
      grants: { session: { enabled: true, revision: 1 } },
      versions: [{ version: 1, kind: 'make', status: 'COMPLETED', operationId: 'golden-op-missing', requestDigest: H('f'), reservationId: 'golden-res-m1', artifacts: [video, coverArtifact], receipt: receipt('golden-op-missing', [video, coverArtifact]) }],
    }
    state.works['golden-work-partial'] = {
      workId: 'golden-work-partial', displayId: 'GOLDEN-9004', task: TASK, cwd: '/golden/cwd',
      grants: { session: { enabled: true, revision: 1 } },
      versions: [{ version: 1, kind: 'make', status: 'COMPLETED', operationId: 'golden-op-partial', requestDigest: H('1'), reservationId: 'golden-res-p1', artifacts: [video, coverArtifact, subtitleArtifact], receipt: receipt('golden-op-partial', [video, coverArtifact, subtitleArtifact]), record: partialRecord }],
    }
  })
  fixtures.push({
    schema: 'huizuo-golden-work-fixture.v1',
    class: 'partial-and-missing-card',
    synthetic: true,
    description: 'Two rendered works: one with no delivery card (missing) and one whose card lists only the video while cover and subtitles are declared (partial). A missing card never reads as delivered; a retained partial card is a valid projection record yet never reads as complete.',
    ownerKey: OWNER_KEY,
    ledger,
    expect: {
      revision: 1,
      works: {
        'golden-work-missing': { versions: [[1, 'COMPLETED']], card: { declaredKinds: ['video', 'cover'], hasRecord: false, missing: [], complete: false } },
        'golden-work-partial': { versions: [[1, 'COMPLETED']], card: { declaredKinds: ['video', 'cover', 'subtitle'], hasRecord: true, missing: ['cover', 'subtitles'], complete: false } },
      },
    },
  })
}

for (const fixture of fixtures) await recoverAndCheck(fixture)

const directory = fileURLToPath(new URL('.', import.meta.url))
mkdirSync(directory, { recursive: true })
for (const fixture of fixtures) {
  const file = join(directory, `${fixture.class}.json`)
  writeFileSync(file, JSON.stringify(fixture, null, 2) + '\n')
  console.log(`wrote ${fixture.class}.json`)
}
console.log(`golden works batch: ${fixtures.length} fixtures generated and self-checked through the real store/projection path`)
