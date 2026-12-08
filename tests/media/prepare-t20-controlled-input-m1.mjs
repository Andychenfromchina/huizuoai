import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
const evidence = '/Users/andy/Documents/Kimi/Workspaces/汇作AI技术/prds-four-tasks-20261205/evidence'
const originalRoot = join(evidence, 'original-media12/run-YEbDpa')
const input = JSON.parse(await readFile(join(originalRoot, 'host-request.json'), 'utf8'))
const r19 = JSON.parse(await readFile(join(evidence, 't22-controlled-r19/host-request.json'), 'utf8'))
const originalSnapshotSha256 = input.snapshot.sha256
const times = [[6.46, 10.70], [11.44, 12.48], [12.48, 16.12], [17.42, 18.66], [20.98, 23.54], [23.54, 25.78], [28.06, 29.82]]
if (input.content.subtitleCues.length !== 7) throw new Error('EXPECTED_SEVEN_ORIGINAL_CUES')
input.content.subtitleCues.forEach((cue, index) => {
  [cue.start, cue.end] = times[index]
})
const displayNumber = value => {
  const bytes = Buffer.alloc(8)
  bytes.writeDoubleBE(Object.is(value, -0) ? 0 : value)
  return bytes.toString('hex')
}
const displayHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
input.subtitleDisplay.units.forEach((unit, index) => {
  const cue = input.content.subtitleCues[index]
  unit.sourceSha256 = displayHash(['huizuo-subtitle-display-unit.v1', String(index), cue.text,
    displayNumber(cue.start), displayNumber(cue.end), null])
})
input.editing.selection = { mode: 'keep', ranges: [{ startSeconds: 0, endSeconds: 722 / 24 }] }
input.editing.pause = 'preserve'
delete input.pauseAsr
delete input.lockedDialogue
delete input.requestSha256
input.outputRoot = join(evidence, 't20-controlled-m1')
input.runtime = r19.runtime
input.snapshot.id = '00000000-0000-4000-8000-000000000028'
input.snapshot.version = 3
input.snapshot.operationId = 'produce-task2-controlled-m1'
input.snapshot.reservationId = '00000000-0000-4000-8000-000000000029'
input.snapshot.targets = [
  { kind: 'editing' }, { kind: 'subtitle', ratio: '9:16' },
  ...['douyin', 'wechat_channels', 'kuaishou'].flatMap(platform => ['vertical', 'horizontal'].map(orientation => ({ kind: 'cover', platform, orientation }))),
]
input.snapshot.rendererIdentity = r19.snapshot.rendererIdentity
for (const font of input.snapshot.fonts) {
  font.path = font.path.replace('/Applications/汇作AI.app/Contents/Resources/baishang-entry', root)
  const actual = createHash('sha256').update(await readFile(font.path)).digest('hex')
  if (actual !== font.sha256) throw new Error('FONT_PIN_MISMATCH')
}
// Use this copy's bundled runtime binaries; the recorded pins must stay byte-identical.
for (const [key, pin] of Object.entries(input.runtime)) {
  if (!pin || typeof pin.path !== 'string') continue
  const marker = 'app/input/'
  const index = pin.path.indexOf(marker)
  if (index < 0) { console.log(JSON.stringify({ status: 'RUNTIME_PIN_LEFT_AS_IS', key, path: pin.path })); continue }
  pin.path = join(root, pin.path.slice(index))
  const actual = createHash('sha256').update(await readFile(pin.path)).digest('hex')
  if (actual !== pin.sha256) throw new Error('RUNTIME_PIN_MISMATCH: ' + key)
  console.log(JSON.stringify({ status: 'RUNTIME_PIN_RELOCATED', key, path: pin.path, sha256: pin.sha256 }))
}
const coverPath = join(originalRoot, 'cover-douyin-vertical/cover.png')
const coverSha256 = createHash('sha256').update(await readFile(coverPath)).digest('hex')
const originalReceipt = JSON.parse(await readFile(join(originalRoot, 'render-result.json'), 'utf8'))
const originalCover = originalReceipt.artifacts.find(artifact => artifact.kind === 'cover' && artifact.platform === 'douyin' && artifact.orientation === 'vertical')
if (!originalCover || originalCover.sha256 !== coverSha256) throw new Error('ORIGINAL_COVER_IDENTITY_MISMATCH')
input.reusedCovers = [{ path: coverPath, sha256: coverSha256, platform: 'douyin', orientation: 'vertical', snapshotSha256: originalSnapshotSha256 }]
const { snapshotSha256 } = await import(pathToFileURL(join(root, 'app/input/packages/dsh-local-media-drawing/video-settings.mjs')).href)
input.snapshot.sha256 = snapshotSha256(input.snapshot)
const path = join(evidence, 't20-controlled-input-m1.json')
await writeFile(path, JSON.stringify(input, null, 2) + '\n', { mode: 0o600 })
console.log(JSON.stringify({ status: 'T20_INPUT_PREPARED_NOT_RENDERED', path,
  originalV2SnapshotSha256: originalSnapshotSha256, revisionSnapshotSha256: input.snapshot.sha256,
  cues: input.content.subtitleCues, frames: 722, reusedCover: input.reusedCovers[0],
  newCoverTargets: input.snapshot.targets.filter(target => target.kind === 'cover').length - input.reusedCovers.length }))
