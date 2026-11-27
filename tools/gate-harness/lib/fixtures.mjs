// Media fixtures. All synthetic; no user media is read.
//   quick  ≈ 200 MB: one camera clip DJI_0001.MP4 (+ its .LRF proxy) with spoken Chinese audio,
//          made once and cached. For every candidate.
//   full   the 3.9 GB folder-20260808-class set from chat E (huizuoediting/dev-e-settings/FIXTURES.md),
//          passed with --media <dir>. This is the release gate (A1 ≤ 20 min).
//   ark    the 15 s clip the Ark mock "generates" (spoken audio, so subtitles can be made).
// Speech: macOS `say` (Tingting) when present; otherwise a tone (marked NO_SPEECH in the manifest,
// which means ASR-based selection cannot be judged from that run).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync, readFileSync, readdirSync, createReadStream } from 'node:fs';
import { join, resolve } from 'node:path';

/** Chat E's pinned synthetic fixtures must be supplied explicitly; never search neighboring projects. */
export function chatEFixturesDir() {
  const dir = process.env.HARNESS_FIXTURES;
  return dir && existsSync(join(resolve(dir), 'MANIFEST-quick.json')) ? resolve(dir) : null;
}
async function sha256File(file) {
  const h = createHash('sha256');
  await new Promise((ok, fail) => createReadStream(file).on('data', (c) => h.update(c)).on('end', ok).on('error', fail));
  return h.digest('hex');
}
/** One of chat E's sets ('quick' | 'full' | 'gen15'), checked against its manifest (size always; sha256 when `verify`). */
export async function chatESet(fixturesDir, set, { verify = true } = {}) {
  const manifest = JSON.parse(readFileSync(join(fixturesDir, `MANIFEST-${set}.json`), 'utf8'));
  // manifest.folder is relative to the fixtures folder: 'quick/20260808', 'full/20260808', 'gen15'.
  const dir = join(fixturesDir, manifest.folder ?? (set === 'gen15' ? 'gen15' : `${set}/20260808`));
  const files = [];
  for (const f of manifest.files) {
    const path = join(dir, f.name);
    if (!existsSync(path) || statSync(path).size !== f.bytes) throw Object.assign(new Error(`FIXTURE_MISMATCH ${set}/${f.name}: missing or wrong size`), { code: 'FIXTURE_MISMATCH' });
    if (verify && (await sha256File(path)) !== f.sha256) throw Object.assign(new Error(`FIXTURE_MISMATCH ${set}/${f.name}: sha256`), { code: 'FIXTURE_MISMATCH' });
    files.push(path);
  }
  return { kind: set, source: 'chat E', verified: verify ? 'sha256' : 'size', speech: true, files, bytes: manifest.totalBytes ?? files.reduce((n, f) => n + statSync(f).size, 0),
    truth: Array.isArray(manifest.truth) ? manifest.truth.length : null };
}

const SPEECH = '大家好，我是大陈。今天讲一个很实用的道理：做事情之前先把规矩写清楚，再动手。比如我们拍视频，先定好主题、时长和要说的三个重点，拍的时候就不会乱。第二点，讲完一段就停一下，给观众留出思考的时间。第三点，结尾一定要把结论再说一遍。好，今天就讲到这里。';

export function findFfmpeg(resourcesRoot) {
  const bundled = join(resourcesRoot, 'baishang-entry/app/input/packages/dsh-media-runtime-darwin-arm64/bin');
  if (process.platform === 'darwin' && existsSync(join(bundled, 'ffmpeg'))) return { ffmpeg: join(bundled, 'ffmpeg'), ffprobe: join(bundled, 'ffprobe') };
  return { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };
}
function encoder(ffmpeg) {
  const list = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '';
  if (/h264_videotoolbox/.test(list)) return ['-c:v', 'h264_videotoolbox', '-b:v'];
  if (/libx264/.test(list)) return ['-c:v', 'libx264', '-preset', 'veryfast', '-b:v'];
  return ['-c:v', 'mpeg4', '-b:v'];
}
function speechTrack(dir, ffmpeg) {
  const aiff = join(dir, 'speech.aiff');
  if (process.platform === 'darwin' && spawnSync('which', ['say']).status === 0) {
    // Tingting is macOS's built-in Mandarin voice; fall back to the default voice, then to a tone.
    for (const voice of [['-v', 'Tingting'], []]) {
      if (existsSync(aiff)) break;
      spawnSync('say', [...voice, '-o', aiff, SPEECH], { timeout: 120_000 });
    }
    if (existsSync(aiff) && statSync(aiff).size > 1000) return { input: ['-stream_loop', '-1', '-i', aiff], speech: true };
  }
  return { input: ['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000'], speech: false };
}
function make(ffmpeg, args) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw Object.assign(new Error(`FIXTURE_FFMPEG_FAILED: ${r.stderr?.slice(0, 400)}`), { code: 'FIXTURE_FFMPEG_FAILED' });
}

/** The quick set (cached in `cacheDir`). Returns { folderFiles, manifest }. */
export function quickSet(cacheDir, resourcesRoot, { targetBytes = 200 * 1024 * 1024, seconds = 120 } = {}) {
  const dir = join(cacheDir, `quick-20260808-${Math.round(targetBytes / 1048576)}mb`);
  const manifestPath = join(dir, 'FIXTURE.json');
  if (existsSync(manifestPath)) return JSON.parse(readFileSync(manifestPath, 'utf8'));
  mkdirSync(dir, { recursive: true });
  const { ffmpeg } = findFfmpeg(resourcesRoot);
  const { input, speech } = speechTrack(dir, ffmpeg);
  const bitrate = `${Math.round((targetBytes * 8) / seconds / 1000)}k`;
  const mp4 = join(dir, 'DJI_0001.MP4');
  make(ffmpeg, ['-f', 'lavfi', '-i', `testsrc2=size=1920x1080:rate=30`, ...input, '-t', String(seconds),
    ...encoder(ffmpeg), bitrate, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-shortest', '-movflags', '+faststart', '-f', 'mp4', mp4]);
  const lrf = join(dir, 'DJI_0001.LRF');
  make(ffmpeg, ['-i', mp4, '-vf', 'scale=640:360', ...encoder(ffmpeg), '600k', '-c:a', 'aac', '-f', 'mp4', lrf]);
  const manifest = { kind: 'quick', source: 'harness (chat E fixtures not found)', speech, files: [mp4, lrf], bytes: statSync(mp4).size + statSync(lrf).size, seconds };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

/** The full set from chat E: every media file directly in `dir` becomes folder 20260808. */
export function fullSet(dir) {
  const files = readdirSync(dir).filter((n) => /\.(mp4|mov|m4v|lrf)$/i.test(n)).map((n) => join(dir, n));
  if (!files.length) throw Object.assign(new Error(`FIXTURE_FULL_EMPTY: no media in ${dir}`), { code: 'FIXTURE_FULL_EMPTY' });
  return { kind: 'full', speech: null, files, bytes: files.reduce((n, f) => n + statSync(f).size, 0) };
}

/** A 15 s 720p clip with speech that the Ark mock delivers, in the requested ratio (9:16 or 16:9).
 * The Host's source QC refuses a clip whose aspect ratio differs from the job's (VIDEO_ASPECT_RATIO_MISMATCH). */
export const ARK_CLIP_SIZES = Object.freeze({ '9:16': '720x1280', '16:9': '1280x720', '1:1': '960x960' });
export function arkClip(cacheDir, resourcesRoot, { ratio = '9:16' } = {}) {
  const dir = join(cacheDir, 'ark');
  const size = ARK_CLIP_SIZES[ratio];
  if (!size) throw Object.assign(new Error(`FIXTURE_RATIO_UNSUPPORTED ${ratio}`), { code: 'FIXTURE_RATIO_UNSUPPORTED' });
  const mp4 = join(dir, `seedance-15s-${ratio.replace(':', 'x')}.mp4`);
  if (existsSync(mp4)) return mp4;
  mkdirSync(dir, { recursive: true });
  const { ffmpeg } = findFfmpeg(resourcesRoot);
  const { input } = speechTrack(dir, ffmpeg);
  make(ffmpeg, ['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`, ...input, '-t', '15', ...encoder(ffmpeg), '4000k',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-shortest', '-movflags', '+faststart', '-f', 'mp4', mp4]);
  return mp4;
}
