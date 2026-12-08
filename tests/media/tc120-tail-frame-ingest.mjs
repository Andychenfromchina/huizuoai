// Controlled TC-120 verification: one real ingest of an equivalent constructed source
// (252 frames at the planned rational rate, audio slightly longer so two tail frames are added).
// It uses the formal regenerated pins, then checks the working MOV facts independently.
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readHuizuoIngestBinding } from '../../apps/desktop/scripts/verify-huizuo-ingest.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '')
const typesUrl = pathToFileURL(join(root, 'packages/settings/video-settings/src/types.ts')).href
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './types.js' && context.parentURL?.endsWith('/video-settings/src/tool-schema.js')) return { url: typesUrl, shortCircuit: true }
    if (specifier === '../../../../../core/packages/settings/video-settings/lib/index.js'
      && context.parentURL?.endsWith('/dsh-delivery-results/lib/performance.js')) {
      return { url: pathToFileURL(join(root, 'packages/settings/video-settings/src/performance.ts')).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    const loaded = next(url, context)
    if (url.includes('/video-settings/src/') && url.endsWith('.ts'))
      return { format: 'module', source: stripTypeScriptTypes(Buffer.from(loaded.source).toString(), { mode: 'transform' }), shortCircuit: true }
    return loaded
  },
})
const mediaRoot = join(root, 'app/input/packages/dsh-local-media-drawing')
const { createMediaIngest } = await import(pathToFileURL(join(mediaRoot, 'media-ingest.mjs')).href)
const { createWriterControl } = await import(pathToFileURL(join(mediaRoot, 'writer-control.mjs')).href)
const { validateIngestBinding } = await import(pathToFileURL(join(mediaRoot, 'ingest-closure.mjs')).href)
const { verifyIngestPin } = await import(pathToFileURL(join(mediaRoot, 'media-files.mjs')).href)

const evidence = process.env.TC120_EVIDENCE
if (!evidence) throw new Error('TC120_EVIDENCE_REQUIRED')
const sourcePath = join(evidence, 'source-252-plus-audio.mp4')
const memberRoot = join(evidence, 'member')
const ownerKey = 'c'.repeat(64)
const operationId = 'ingest-tc120-equivalent-r1'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const binding = validateIngestBinding(await readHuizuoIngestBinding(root,
  join(root, 'apps/desktop/resources/profile-templates/profile-cordis.patch.yml')))
for (const pin of binding.implementation.files) await verifyIngestPin(pin, async () => {})
const writerControl = createWriterControl(binding)
const mediaIngest = createMediaIngest(binding, { writerControl })

const sourceBytes = await readFile(sourcePath)
const probeJson = (args) => JSON.parse(execFileSync(binding.runtime.ffprobe.path, ['-v', 'error', ...args, '-of', 'json', sourcePath], { maxBuffer: 1 << 26 }))
const sourceProbe = probeJson(['-show_entries', 'format=duration:stream=index,codec_type'])
const durationSeconds = Number(sourceProbe.format.duration)

const controller = new AbortController()
const check = async () => { controller.signal.throwIfAborted() }
await mkdir(memberRoot, { recursive: true, mode: 0o700 })
const prepared = await mediaIngest.prepare({
  kind: 'video', path: sourcePath, sha256: sha256(sourceBytes),
}, {
  durationSeconds, ownerKey, memberRoot, operationId,
  signal: controller.signal, assertCurrent: check, assertTick: async () => {},
})

const working = prepared.workingSource.path
const timeline = prepared.normalization.parameters.timeline
const rate = prepared.normalization.parameters.targetFrameRate
const period = { numerator: rate.denominator, denominator: rate.numerator }
const receipt = prepared.normalization.receipt
const workingProbe = JSON.parse(execFileSync(binding.runtime.ffprobe.path,
  ['-v', 'error', '-count_frames', '-show_entries', 'stream=index,codec_type,codec_name,avg_frame_rate,r_frame_rate,nb_read_frames,duration,duration_ts,time_base,sample_rate,channels:format=duration', '-of', 'json', working], { maxBuffer: 1 << 26 }))
const video = workingProbe.streams.find(s => s.codec_type === 'video')
const packets = execFileSync(binding.runtime.ffprobe.path,
  ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts,duration', '-of', 'csv=p=0', working], { maxBuffer: 1 << 26 })
  .toString().trim().split('\n').filter(Boolean).map(line => line.split(',').map(Number))
const lastPacket = packets.at(-1)
const timeBase = video.time_base.split('/').map(Number)
const lastPacketSeconds = lastPacket[1] * timeBase[0] / timeBase[1]
const periodSeconds = period.numerator / period.denominator

const pcmCodec = receipt.audioEvidence.pcmCodec ?? prepared.normalization.parameters.nativePcmCodec ?? 'pcm_s16le'
// The bundled FFmpeg muxes WAV only, so the PCM bytes come from the RIFF data chunk.
const decode = (path, streamIndex) => {
  const wav = execFileSync(binding.runtime.ffmpeg.path,
    ['-v', 'error', '-i', path, '-map', '0:' + String(streamIndex), '-vn', '-c:a', pcmCodec, '-f', 'wav', '-'], { maxBuffer: 1 << 28 })
  for (let offset = 12; offset + 8 <= wav.length;) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    if (id === 'data') return wav.subarray(offset + 8, offset + 8 + size)
    offset += 8 + size + (size % 2)
  }
  throw new Error('WAV_DATA_CHUNK_MISSING')
}
const sourceAudioIndex = prepared.normalization.parameters.audioStreamIndex
const workingAudioIndex = prepared.clock.audioStreamIndex
const sourcePcm = decode(sourcePath, sourceAudioIndex)
const workingPcm = decode(working, workingAudioIndex)
const sampleWidth = pcmCodec === 'pcm_s16le' ? 2 : pcmCodec === 'pcm_s24le' ? 3 : 4
const channels = receipt.audioEvidence.nativeAudioChannels
const frameBytes = channels * sampleWidth
const prefixFrames = timeline.audioPrefixSamples
const sourceFrames = receipt.audioEvidence.sourceSampleFrames
const originalInterval = workingPcm.subarray(prefixFrames * frameBytes, (prefixFrames + sourceFrames) * frameBytes)

const checks = []
const record = (name, passed, detail) => checks.push({ name, status: passed ? 'PASS' : 'FAIL', detail })
record('timeline added tail frames', timeline.videoSuffixFrames === 2 && timeline.videoBaseFrames === 252 && timeline.workingFrames === 254, timeline)
record('working MOV frame count is 254', Number(video.nb_read_frames) === 254, video.nb_read_frames)
record('working MOV average frame rate equals the planned rational rate',
  video.avg_frame_rate === rate.numerator + '/' + rate.denominator, { avg: video.avg_frame_rate, planned: rate })
record('last frame keeps a complete period', Math.abs(lastPacketSeconds - periodSeconds) < 1e-9, { lastPacketSeconds, periodSeconds })
record('container duration covers every frame period',
  Math.abs(Number(workingProbe.format.duration) - timeline.workingFrames * periodSeconds) < periodSeconds / 2,
  { duration: workingProbe.format.duration, expected: timeline.workingFrames * periodSeconds })
record('source PCM digest matches the receipt', sha256(sourcePcm) === receipt.audioEvidence.sourcePcmSha256, receipt.audioEvidence.sourcePcmSha256)
record('working PCM digest matches the receipt', sha256(workingPcm) === receipt.audioEvidence.workingPcmSha256, receipt.audioEvidence.workingPcmSha256)
record('original audio interval is byte identical', originalInterval.equals(sourcePcm) && receipt.audioEvidence.originalSamplesPreserved === true,
  { prefixFrames, sourceFrames, intervalBytes: originalInterval.length, sourceBytes: sourcePcm.length })

const report = {
  scope: 'Controlled local TC-120 equivalent case. No production UI, no paid generation, no upload or publication.',
  source: { path: sourcePath, sha256: sha256(sourceBytes), bytes: sourceBytes.length, durationSeconds },
  working: { path: working, sha256: prepared.workingSource.sha256, bytes: prepared.workingSource.bytes },
  implementationSha256: binding.implementation.sha256,
  plannedRate: rate, timeline, clock: prepared.clock,
  workingProbe: { video, format: workingProbe.format, lastPacket },
  audio: { pcmCodec, channels, sampleWidth, prefixFrames, sourceFrames, workingSampleFrames: receipt.audioEvidence.sampleFrames },
  passed: checks.filter(c => c.status === 'PASS').length,
  failed: checks.filter(c => c.status === 'FAIL').length,
  checks,
}
await writeFile(join(evidence, 'tc120-equivalent-r1-report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ passed: report.passed, failed: report.failed, implementationSha256: report.implementationSha256 }, null, 2))
for (const row of checks) console.log((row.status === 'PASS' ? 'PASS ' : 'FAIL ') + row.name + (row.status === 'FAIL' ? ' :: ' + JSON.stringify(row.detail) : ''))
process.exitCode = report.failed === 0 ? 0 : 1
