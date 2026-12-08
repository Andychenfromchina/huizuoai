// T6 authored-cue render/projection regression. Original media is cloned read-only;
// only bounded test metadata and tiny PNGs are created under test-output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { constants as fsConstants, readFileSync } from 'node:fs';
import { cp, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Context } from '../../vendor/cordis/lib/index.js';
import VideoSettingsService from '../../packages/settings/video-settings/dist/index.mjs';
import { getStyle } from '../../packages/settings/video-settings/lib/types/style.js';
import { reviseAuthoredCues } from '../../packages/settings/video-settings/src/authored-cue-revision.js';
import { subtitleDisplayProjection } from '../../app/input/packages/dsh-delivery-results/lib/work-store.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const evidence = process.env.T6_ORIGINAL_EVIDENCE ?? join(root, '../../evidence-original');
const originalRun = '/Users/andy/Documents/视频素材/media-output/run-81zrE5';
const replacements = [
  { wordIndex: 2, endWordIndex: 2, text: '老铁这次', split: { rightText: '真的有福了', sourceWordIndex: 19 } },
  { wordIndex: 10, endWordIndex: 10, text: '自己先被这些重复的' },
];
const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const sha = value => createHash('sha256').update(value).digest('hex');
const clone = async (source, target) => {
  try { await cp(source, target, { mode: fsConstants.COPYFILE_CLONE }); }
  catch { await copyFile(source, target); }
};

async function fixture(t) {
  const out = join(root, 'test-output');
  await mkdir(out, { recursive: true });
  const directory = await mkdtemp(join(out, 'authored-cue-render-'));
  const host = new Context();
  host.provide('videoSettingsBindings', { root: directory, assertContentReadPath() {} });
  host.provide('tools', { register: () => () => {} });
  const service = new VideoSettingsService(host);
  t.after(async () => { await host.fiber.dispose(); await rm(directory, { recursive: true, force: true }); });

  const original = JSON.parse(readFileSync(join(evidence, 'v3-host-request.json'), 'utf8'));
  const source = { ...original.source, path: join(directory, 'source.mp4') };
  await clone(original.source.path, source.path);
  const videoPath = join(directory, 'final.mp4'), wavPath = join(directory, 'analysis.wav');
  await clone(join(originalRun, 'editing/edited-final.mp4'), videoPath);
  await clone(join(originalRun, 'editing/edited-analysis.wav'), wavPath);
  const transcript = JSON.parse(readFileSync(join(evidence, 'v1-host-request.json'), 'utf8'));
  const words = JSON.parse(readFileSync(transcript.content.transcripts[0].path, 'utf8')).words;
  const revised = reviseAuthoredCues({
    cues: original.content.subtitleCues,
    replacements,
    wordIndices: null,
    sourceWords: words.map((word, wordIndex) => ({ wordIndex, text: word.word, start: word.start, end: word.end })),
    segments: [
      { sourceStartFrame: 44, sourceEndFrame: 1736 }, { sourceStartFrame: 1755, sourceEndFrame: 1805 },
      { sourceStartFrame: 1814, sourceEndFrame: 2070 }, { sourceStartFrame: 2085, sourceEndFrame: 2995 },
    ],
    sourceFps: 30000 / 1001,
  });
  assert.equal(revised.ok, true);
  assert.equal(revised.cues.length, 47);
  const content = { ...original.content, subtitleCues: revised.cues };
  const snapshot = { ...original.snapshot, version: 4, redoOfVersion: 3,
    targets: [{ kind: 'subtitle' }] };
  const input = { ...original, content, snapshot, source, outputRoot: directory, runtime: {} };
  const semantic = revised.cues.map(cue => ({ text: cue.text, start: cue.start, end: cue.end,
    ...(cue.layers === undefined ? {} : { layers: cue.layers }) }));
  const displayed = semantic.map(unit => ({ text: unit.text, ...(unit.layers === undefined ? {} : { layers: unit.layers }) }));
  input.subtitleDisplay = subtitleDisplayProjection(input, semantic, displayed);
  assert.equal(input.subtitleDisplay.basis, 'AUTHORED_CUES');
  assert.equal(input.subtitleDisplay.units.length, 47);
  const target = { kind: 'subtitle' }, requestSha256 = 'a'.repeat(64);
  const style = getStyle(snapshot.styles, target);
  const videoSha256 = sha(await readFile(videoPath)), wavSha256 = sha(await readFile(wavPath));
  const bindingSnapshot = Object.fromEntries(['id', 'sha256', 'version', 'defaultsRevision', 'ownerKey', 'sessionId', 'taskId',
    'workId', 'displayId', 'operationId', 'reservationId'].filter(key => Object.hasOwn(snapshot, key)).map(key => [key, snapshot[key]]));
  const binding = { snapshot: bindingSnapshot, target, requestSha256, mode: 'final' };
  const decode = { outputSha256: videoSha256 }, canvas = { width: 1080, height: 1920 };
  const font = snapshot.fonts.find(item => item.fontId === style.fontId);
  const cues = revised.cues.map((cue, index) => ({ ...cue,
    png: join(directory, `cue-${index}.png`), png_sha256: sha(pngBytes),
    display: { sourceIndices: [index], text: cue.text } }));
  const measurements = cues.map((cue, index) => ({ cue: index + 1, start: cue.start, end: cue.end,
    durationSeconds: cue.end - cue.start, charCount: Array.from(cue.display.text).length,
    enabled: true, width: canvas.width, height: canvas.height, font,
    bbox: [0, 0, canvas.width, canvas.height], lines: [cue.display.text], warnings: [] }));
  const timeline = {
    status: 'RENDERED_LOCAL', renderStatus: 'RENDERED_AND_DECODED', binding, settings: style,
    runtime: input.runtime, measurements, decode, dimensions: canvas,
    video: { path: source.path, sha256: source.sha256 }, wav_sha256: wavSha256,
    transcripts: [], finalSubtitles: { path: 'final-subtitles.json', sha256: '' }, cues,
    artifacts: [{ kind: 'video', path: basename(videoPath), sha256: videoSha256 }],
  };
  const finalData = { binding, transcripts: [], wavSha256, subtitleSemantic: 'UNVERIFIED', readability: 'UNVERIFIED',
    cues: cues.map(cue => ({ ...cue, png: basename(cue.png) })) };
  const finalPath = join(directory, 'final-subtitles.json');
  await writeFile(finalPath, JSON.stringify(finalData));
  timeline.finalSubtitles.sha256 = sha(await readFile(finalPath));
  const qcPath = join(directory, 'subtitle-qc.json');
  await writeFile(qcPath, JSON.stringify(timeline));
  for (const cue of cues) await writeFile(cue.png, pngBytes);
  const artifacts = [
    { kind: 'video', role: 'final-video', path: videoPath, sha256: videoSha256, width: canvas.width, height: canvas.height },
    { kind: 'audio', role: 'edited-analysis', path: wavPath, sha256: wavSha256 },
    { kind: 'receipt', role: 'subtitle-qc', path: qcPath, sha256: sha(await readFile(qcPath)) },
    { kind: 'transcript', role: 'final-subtitle', path: finalPath, sha256: timeline.finalSubtitles.sha256 },
  ];
  const measurementsDocument = { targets: [{ target, canvas, subtitle: measurements, decode }] };
  const verify = async () => {
    finalData.cues = cues.map(cue => ({ ...cue, png: basename(cue.png) }));
    await writeFile(finalPath, JSON.stringify(finalData));
    timeline.finalSubtitles.sha256 = sha(await readFile(finalPath));
    await writeFile(qcPath, JSON.stringify(timeline));
    artifacts.find(item => item.role === 'subtitle-qc').sha256 = sha(await readFile(qcPath));
    artifacts.find(item => item.role === 'final-subtitle').sha256 = timeline.finalSubtitles.sha256;
    return service.engine.verifySubtitleFacts(measurementsDocument, artifacts, input, requestSha256, { check() {} });
  };
  return { verify, cues, measurements };
}

test('Host verifies the actual authored result without reapplying parent-row edits', async t => {
  const f = await fixture(t);
  await f.verify();
});

test('Host rejects a missing right half, adjacent-row text substitution and changed timing', async t => {
  const f = await fixture(t);
  const originalCues = structuredClone(f.cues), originalMeasurements = structuredClone(f.measurements);
  f.cues.splice(3, 1); f.measurements.splice(3, 1);
  await assert.rejects(f.verify(), { code: 'INVALID_RENDER_FACTS' });
  f.cues.splice(0, f.cues.length, ...originalCues); f.measurements.splice(0, f.measurements.length, ...originalMeasurements);
  await f.verify();
  f.cues[11].display.text = '自己先被这些宠物的';
  await assert.rejects(f.verify(), { code: 'INVALID_RENDER_FACTS' });
  f.cues[11].display.text = '自己先被这些重复的';
  await f.verify();
  f.cues[2].end += 0.01;
  await assert.rejects(f.verify(), { code: 'INVALID_RENDER_FACTS' });
});
