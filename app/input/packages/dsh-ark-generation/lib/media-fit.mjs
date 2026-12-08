// R69 / UR-15, media half (chat E, huizuoediting/dev-e-r69/DESIGN.md §2.2–2.3): the one fitter for what the provider
// accepts. Durations are fitted to whole seconds inside the model's range; images are fitted when the plan is frozen
// (format from the bytes, padded to the ratio, scaled into the edge range, encoded PNG under the byte limit); the
// request body is fitted to its budget. Fitting never refuses; the only refusals are a file no decoder can read
// (MEDIA_UNDECODABLE: the plan leaves it out and lists it, owner Q3), a malformed duration and a request that cannot fit.
//
// Deterministic: the same input bytes and the same pinned ffmpeg give the same output bytes (the fitted file is part of
// the frozen preparation identity). The input is never written; scratch work stays in a private 0700 folder that is
// removed afterwards; only the final file is written, O_EXCL 0600, into the caller's folder (the freeze folder).
// The pinned full-primary ImageIO decoder handles additional image formats; the pinned ffmpeg
// applies orientation, white alpha compositing and fitting. Neither path uses an embedded thumbnail.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const LIMITS = {
  schemaVersion: 1,
  image: Object.freeze({ minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5, maxBytes: 29_000_000,
    outputs: Object.freeze(['image/png', 'image/jpeg']), role: 'image/png', pad: '#FFFFFF' }),
  request: Object.freeze({ maxBytes: 64 * 1024 * 1024, budgetBytes: 60 * 1024 * 1024 }),
};
/** The provider image and request contract as the code enforces it (executor.js validateLocalReferenceImage,
 *  seedance-contract-v6.js buildOrdinaryPayload). One table; `revision` changes whenever a value changes. */
export const MEDIA_FIT_LIMITS = Object.freeze({ ...LIMITS,
  revision: createHash('sha256').update(JSON.stringify(LIMITS)).digest('hex') });

/** Adaptation reasons (not failures): chat A maps them to member text, chat D lists them in the run report. */
export const MEDIA_FIT_REASONS = Object.freeze(['FORMAT_UNSUPPORTED', 'FORMAT_MISLABELED', 'LONG_EDGE_ABOVE_MAX', 'SHORT_EDGE_BELOW_MIN',
  'RATIO_OUTSIDE_RANGE', 'FILE_ABOVE_MAX', 'REQUEST_ABOVE_MAX', 'DURATION_NOT_WHOLE_SECONDS', 'DURATION_ABOVE_MODEL_MAX', 'DURATION_BELOW_MODEL_MIN']);

const fail = (code, message, extra = {}) => { throw Object.assign(new Error(code + ': ' + message), { code, status: 409, retryable: false, ...extra }); };
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * Pure. `requested`: seconds, or -1 = automatic. `caps`: seedanceModelCapabilities(model, catalog) (duration_min,
 * duration_max, auto). Rounds half up (owner Q1: 12.5 → 13, 12.4 → 12), then clamps to the model's range.
 * → { seconds, adaptation: null | { subject: 'duration', kind: 'duration', requested, fitted, reasons } }
 */
export function fitDurationSeconds(requested, caps) {
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested === 0 || (requested < 0 && requested !== -1))
    fail('GENERATION_DURATION_INVALID', '生成时长不是有效的秒数');
  const min = caps?.duration_min, max = caps?.duration_max;
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) fail('MODEL_CAPABILITY_UNVERIFIED', '模型时长范围未知');
  // Automatic duration is not a number to fit; a model without it is refused by validateSeedanceSpec as before.
  if (requested === -1) return { seconds: -1, adaptation: null };
  const reasons = [];
  let seconds = Math.floor(requested + 0.5);
  if (seconds !== requested) reasons.push('DURATION_NOT_WHOLE_SECONDS');
  if (seconds > max) { seconds = max; reasons.push('DURATION_ABOVE_MODEL_MAX'); }
  else if (seconds < min) { seconds = min; reasons.push('DURATION_BELOW_MODEL_MIN'); }
  return { seconds, adaptation: reasons.length ? { subject: 'duration', kind: 'duration', requested, fitted: seconds, reasons } : null };
}

/** The image type from the bytes; the file name and the declared type are never trusted. */
export function sniffImageType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.subarray(0, 4).equals(Buffer.from('49492a00', 'hex')) || bytes.subarray(0, 4).equals(Buffer.from('4d4d002a', 'hex'))) return 'image/tiff';
  if (bytes.toString('ascii', 4, 8) === 'ftyp') {
    const brand = bytes.toString('ascii', 8, 12);
    if (['avif', 'avis'].includes(brand)) return 'image/avif';
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'image/heic';
  }
  return null;
}
const EXTENSION = { 'image/png': '.png', 'image/jpeg': '.jpg' };
// The pinned ffmpeg opens an image file through the image2 demuxer, which goes by the extension.
const INPUT_EXTENSION = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp',
  'image/tiff': '.tiff', 'image/avif': '.avif', 'image/heic': '.heic' };
const inputName = (stem, bytes) => stem + (INPUT_EXTENSION[sniffImageType(bytes)] ?? '.img');
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex'), PNG_IEND = Buffer.from('0000000049454e44ae426082', 'hex');

/** JPEG EXIF orientation (1–8), read from the APP1 segment; 1 when absent or unreadable. */
export function jpegOrientation(bytes) {
  if (sniffImageType(bytes) !== 'image/jpeg') return 1;
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[i + 1], length = bytes.readUInt16BE(i + 2);
    if (marker === 0xda || length < 2) break;
    if (marker === 0xe1 && bytes.toString('ascii', i + 4, i + 10) === 'Exif\0\0') {
      const tiff = i + 10, little = bytes.toString('ascii', tiff, tiff + 2) === 'II';
      const u16 = at => little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at), u32 = at => little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
      try {
        const ifd = tiff + u32(tiff + 4), count = u16(ifd);
        for (let n = 0; n < count; n++) {
          const entry = ifd + 2 + n * 12;
          if (u16(entry) === 0x0112) { const value = u16(entry + 8); return value >= 1 && value <= 8 ? value : 1; }
        }
      } catch { return 1; }
      return 1;
    }
    i += 2 + length;
  }
  return 1;
}
// EXIF orientation → filters that make the pixels upright; the output carries no metadata.
const ORIENT = { 1: [], 2: ['hflip'], 3: ['hflip', 'vflip'], 4: ['vflip'], 5: ['transpose=0'], 6: ['transpose=1'], 7: ['transpose=3'], 8: ['transpose=2'] };

function run(ffmpeg, args, { signal, keepStdout = 0, maxStderr = 64 * 1024 } = {}) {
  return new Promise((resolvePromise, reject) => {
    signal?.throwIfAborted();
    const child = spawn(ffmpeg.path, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, windowsHide: true });
    let childError, stdoutBytes = 0, stderr = '', head = Buffer.alloc(0), tail = Buffer.alloc(0);
    child.stdout.on('data', chunk => {
      if (head.length < keepStdout) head = Buffer.concat([head, chunk.subarray(0, keepStdout - head.length)]);
      if (keepStdout) tail = Buffer.concat([tail, chunk]).subarray(-16);
      stdoutBytes += chunk.length;
    });
    child.stderr.on('data', chunk => { if (stderr.length < maxStderr) stderr += chunk.toString('utf8').slice(0, maxStderr - stderr.length); });
    child.on('error', error => { childError = error; });
    child.on('close', code => {
      if (signal?.aborted) reject(signal.reason);
      else if (childError) reject(childError);
      else resolvePromise({ code, stdoutBytes, head, tail, stderr });
    });
  });
}
const BASE = ['-nostdin', '-hide_banner', '-threads', '1', '-noautorotate'];

/**
 * createMediaFitter({ ffmpeg: { path, sha256 }, signal }) → { fitImage, fitRequest }. `ffmpeg` is the App's pinned
 * bundled binary; its sha256 is checked before every run, so a replaced binary never fits a plan.
 */
export function createMediaFitter({ ffmpeg, ffprobe, signal: defaultSignal } = {}) {
  if (!ffmpeg || typeof ffmpeg.path !== 'string' || !/^[a-f0-9]{64}$/.test(ffmpeg.sha256 ?? '')) fail('MEDIA_FITTER_UNAVAILABLE', '缺少固定版本的 ffmpeg');
  const pinned = (binary = ffmpeg) => {
    let matches = false;
    try { matches = sha256(readFileSync(binary.path)) === binary.sha256; } catch {}
    if (!matches) fail('MEDIA_FITTER_UNAVAILABLE', '媒体工具与固定版本不一致');
  };
  const execute = async (binary, args, options) => {
    options?.signal?.throwIfAborted();
    pinned(binary);
    const result = await run(binary, args, options);
    pinned(binary);
    return result;
  };
  const scratch = () => mkdtempSync(join(tmpdir(), 'huizuo-media-fit-'));   // mode 0700

  /** Decode the first frame; → { width, height } as displayed (EXIF orientation applied), or MEDIA_UNDECODABLE.
   *  The decoded frame itself is measured (the IHDR of a grey PNG written from it, a complete stream ending in IEND),
   *  never the container's claim. PNG because the pinned ffmpeg has no pgm encoder. */
  async function probe(file, orientation, signal) {
    const result = await execute(ffmpeg, [...BASE, '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-frames:v', '1',
      '-pix_fmt', 'gray', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { signal, keepStdout: 33 });
    const h = result.head, ok = result.code === 0 && h.length === 33 && h.subarray(0, 8).equals(PNG_SIGNATURE) && h.toString('ascii', 12, 16) === 'IHDR'
      && result.tail.length >= 12 && result.tail.subarray(-12).equals(PNG_IEND);
    const width = ok ? h.readUInt32BE(16) : 0, height = ok ? h.readUInt32BE(20) : 0;
    if (!ok || !width || !height) fail('MEDIA_UNDECODABLE', '文件无法读取');
    return orientation >= 5 ? { width: height, height: width } : { width, height };
  }
  async function decodeInput(input, bytes, dir, name, signal) {
    let orientation = jpegOrientation(bytes);
    if (['image/webp','image/avif','image/gif','image/bmp','image/tiff','image/heic'].includes(sniffImageType(bytes))) {
      const { resolveImageDecoder } = await import('../../dsh-media-runtime-darwin-arm64/image-decoder.mjs');
      const decoder = resolveImageDecoder(), decoded = join(dir, name + '-primary.png');
      const result = await execute(decoder, [input, decoded], { signal, keepStdout: 4096 });
      if (result.code !== 0 || result.stdoutBytes > 4096) fail('MEDIA_UNDECODABLE', '文件无法读取');
      let facts;
      try { facts = JSON.parse(result.head.toString('utf8')); } catch { fail('MEDIA_UNDECODABLE', '主图解码结果无效'); }
      if (!Number.isSafeInteger(facts.primary) || !Number.isSafeInteger(facts.count) ||
        facts.primary < 0 || facts.primary >= facts.count || !Number.isInteger(facts.orientation) ||
        facts.orientation < 1 || facts.orientation > 8) fail('MEDIA_UNDECODABLE', '主图解码结果无效');
      orientation = facts.orientation;
      const pixels = await probe(decoded, 1, signal);
      if (pixels.width !== facts.width || pixels.height !== facts.height) fail('MEDIA_UNDECODABLE', '主图像素核对未通过');
      return { input: decoded, orientation, size: orientation >= 5 ? {width: pixels.height, height: pixels.width} : pixels };
    }
    return { input, orientation, size: await probe(input, orientation, signal) };
  }
  /** The fitted dimensions: pad to the ratio first (never crop), then scale into the edge range. */
  function geometry({ width, height }) {
    const L = MEDIA_FIT_LIMITS.image, actions = [], reasons = [];
    let w = width, h = height;
    if (w / h > L.maxRatio) { h = Math.ceil(w / L.maxRatio); reasons.push('RATIO_OUTSIDE_RANGE'); }
    else if (w / h < L.minRatio) { w = Math.ceil(h * L.minRatio); reasons.push('RATIO_OUTSIDE_RANGE'); }
    const padded = { width: w, height: h };
    if (w !== width || h !== height) actions.push(`pad:${w}x${h}`);
    let scale = 1;
    if (Math.max(w, h) > L.maxEdge) { scale = L.maxEdge / Math.max(w, h); reasons.push('LONG_EDGE_ABOVE_MAX'); }
    else if (Math.min(w, h) < L.minEdge) { scale = L.minEdge / Math.min(w, h); reasons.push('SHORT_EDGE_BELOW_MIN'); }
    return { padded, scale, actions, reasons };
  }
  /** Scaled size for a factor, kept inside every limit (a rounding pixel never leaves the ratio range). */
  function scaled({ width, height }, factor) {
    const L = MEDIA_FIT_LIMITS.image;
    let w = Math.max(1, Math.round(width * factor)), h = Math.max(1, Math.round(height * factor));
    if (Math.max(w, h) > L.maxEdge) { if (w >= h) w = L.maxEdge; else h = L.maxEdge; }
    if (w / h > L.maxRatio) h = Math.ceil(w / L.maxRatio);
    if (w / h < L.minRatio) w = Math.ceil(h * L.minRatio);
    if (Math.min(w, h) < L.minEdge) { if (w <= h) w = L.minEdge; else h = L.minEdge; }
    return { width: w, height: h };
  }
  /** One deterministic encode: orientation, white canvas (pad + alpha flattened), Lanczos scale, PNG. */
  async function encode({ input, dir, orientation, source, padded, size, mimeType, quality, signal }) {
    const out = join(dir, 'out-' + size.width + 'x' + size.height + '-' + (mimeType === 'image/png' ? 'png' : 'q' + quality) + EXTENSION[mimeType]);
    const ox = Math.floor((padded.width - source.width) / 2), oy = Math.floor((padded.height - source.height) / 2);
    if (mimeType !== 'image/png') fail('MEDIA_FIT_INVARIANT', '只输出 PNG');
    const upright = [...ORIENT[orientation] ?? [], 'format=rgba'].join(',');
    // No `color` source in the pinned ffmpeg: the canvas is a second read of the image, levelled to opaque white and
    // padded with white to the canvas size; the image (alpha kept) is then flattened onto it.
    const graph = `[1:v]${upright},colorlevels=romin=1:gomin=1:bomin=1:aomin=1,pad=${padded.width}:${padded.height}:${ox}:${oy}:color=white[bg];`
      + `[0:v]${upright}[fg];[bg][fg]overlay=x=${ox}:y=${oy}:format=rgb,`
      + `scale=${size.width}:${size.height}:flags=lanczos+accurate_rnd+full_chroma_int,format=rgb24[out]`;
    const codec = ['-c:v', 'png', '-pred', 'paeth'];
    const result = await execute(ffmpeg, [...BASE, '-v', 'error', '-xerror', '-i', input, '-i', input, '-filter_complex', graph, '-map', '[out]', '-frames:v', '1',
      '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', ...codec, '-f', 'image2', '-update', '1', '-y', out], { signal });
    if (result.code !== 0) fail('MEDIA_UNDECODABLE', '文件无法转换');
    const bytes = readFileSync(out);
    rmSync(out, { force: true });
    return bytes;
  }
  /** Header facts of an encoded PNG or JPEG, to verify what is written. */
  function encodedSize(bytes) {
    const type = sniffImageType(bytes);
    if (type === 'image/png' && bytes.toString('ascii', 12, 16) === 'IHDR') return { mimeType: type, width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (type === 'image/jpeg') for (let i = 2; i + 9 < bytes.length;) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const m = bytes[i + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(m)) return { mimeType: type, width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) };
      i += 2 + bytes.readUInt16BE(i + 2);
    }
    return { mimeType: type, width: 0, height: 0 };
  }
  function within({ width, height }, length, maxBytes) {
    const L = MEDIA_FIT_LIMITS.image, ratio = width / height;
    return Math.min(width, height) >= L.minEdge && Math.max(width, height) <= L.maxEdge && ratio >= L.minRatio && ratio <= L.maxRatio && length <= maxBytes;
  }
  /** Write the final bytes once (O_EXCL, 0600), then re-read and verify them. */
  function writeVerified(outDir, name, bytes, expected) {
    const path = resolve(outDir, name + EXTENSION[expected.mimeType]);
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    const back = readFileSync(path), facts = encodedSize(back);
    if (!back.equals(bytes) || facts.mimeType !== expected.mimeType || facts.width !== expected.width || facts.height !== expected.height)
      fail('MEDIA_FIT_WRITE_UNVERIFIED', '适配后的文件核对未通过');
    return { path, sha256: sha256(back), bytes: back.length, mimeType: facts.mimeType, width: facts.width, height: facts.height };
  }

  /**
   * Fit one image. purpose 'reference' or 'role' (PNG out; a PNG or JPEG already inside the contract is sent as it is).
   * → { unchanged: true, mimeType, source, reasons }   the bytes already fit (FORMAT_MISLABELED when only the declared type was wrong)
   * → { fitted: { path, sha256, bytes, mimeType, width, height }, source, actions, reasons }
   * Throws MEDIA_UNDECODABLE for bytes no decoder can read (the plan leaves the file out and lists it, owner Q3).
   */
  async function fitImage({ bytes, declaredMimeType, purpose = 'reference', subject, outDir, name, maxBytes = MEDIA_FIT_LIMITS.image.maxBytes, signal = defaultSignal }) {
    signal?.throwIfAborted();
    if (!Buffer.isBuffer(bytes) || !bytes.length) fail('MEDIA_UNDECODABLE', '文件为空或无法读取');
    if (!['reference', 'role'].includes(purpose) || typeof outDir !== 'string' || typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(name)
      || !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MEDIA_FIT_LIMITS.image.maxBytes) fail('MEDIA_FIT_INPUT_INVALID', '适配参数无效');
    pinned();
    const sniffed = sniffImageType(bytes);
    const dir = scratch(); let input = join(dir, inputName('input', bytes));
    try {
      writeFileSync(input, bytes, { mode: 0o600 });
      const primary = await decodeInput(input, bytes, dir, 'input', signal);
      input = primary.input; const orientation = primary.orientation, decoded = primary.size;
      const source = { sha256: sha256(bytes), bytes: bytes.length, mimeType: sniffed ?? declaredMimeType ?? null, width: decoded.width, height: decoded.height };
      const reasons = [], allowed = purpose === 'role' ? [MEDIA_FIT_LIMITS.image.role] : MEDIA_FIT_LIMITS.image.outputs;
      if (sniffed && declaredMimeType && declaredMimeType !== sniffed) reasons.push('FORMAT_MISLABELED');
      if (!allowed.includes(sniffed)) reasons.push('FORMAT_UNSUPPORTED');
      const fit = geometry(decoded);
      const fitsBytes = bytes.length <= maxBytes;
      // Inside the contract already: the bytes are sent as they are (a mislabeled file only gets its real type). An EXIF
      // orientation stays in such a file, as in R67; a file that is re-encoded for another reason is written upright.
      if (allowed.includes(sniffed) && !fit.reasons.length && fitsBytes)
        return { unchanged: true, mimeType: sniffed, source, reasons };
      reasons.push(...fit.reasons);
      if (!fitsBytes) reasons.push('FILE_ABOVE_MAX');
      const target = scaled(fit.padded, fit.scale);
      const actions = [...fit.actions, ...(target.width !== fit.padded.width || target.height !== fit.padded.height ? [`scale:${target.width}x${target.height}`] : []),
        ...(orientation !== 1 ? [`orient:${orientation}`] : [])];
      // Encoding steps, in order, until the bytes fit: PNG at the fitted size, then 0.8× steps (the pinned ffmpeg has
      // no JPEG encoder).
      const steps = [{ mimeType: 'image/png', quality: null, factor: 1 }];
      for (let factor = 0.8; factor > 0.05; factor *= 0.8) steps.push({ mimeType: 'image/png', quality: null, factor });
      for (const step of steps) {
        // Never below the 300 px short edge: the shrinking steps end there.
        if (step.factor !== 1 && Math.min(target.width, target.height) * step.factor < MEDIA_FIT_LIMITS.image.minEdge) break;
        const size = step.factor === 1 ? target : scaled(target, step.factor);
        const out = await encode({ input, dir, orientation, source: decoded, padded: fit.padded, size, mimeType: step.mimeType, quality: step.quality, signal });
        if (out.length > maxBytes) continue;
        const facts = encodedSize(out);
        if (facts.mimeType !== step.mimeType || !within(facts, out.length, maxBytes)) fail('MEDIA_FIT_INVARIANT', '适配结果超出供应商契约');
        if (step.mimeType !== sniffed) actions.push(`encode:${step.mimeType}`);
        if (step.quality !== null) actions.push(`quality:${step.quality}`);
        if (step.factor !== 1) actions.push(`shrink:${facts.width}x${facts.height}`);
        signal?.throwIfAborted();
        const fitted = writeVerified(outDir, name, out, facts);
        return { fitted, source, actions, reasons: [...new Set(reasons)] };
      }
      fail('REQUEST_UNFITTABLE', '图片无法压缩到供应商上限以内', { subject });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  /**
   * Fit the request body to its budget. items: [{ subject, data: Buffer, sha256, mimeType }]; fixedBytes: the prompt,
   * the inlined voice data and the local role images (chat C's plan). While the base64 estimate is over budget, the
   * largest item that can still shrink takes its next step (PNG at 0.8× steps; a step that does not shrink is skipped); ties go to the lower
   * subject index. → { items: [{ subject, path?, sha256, bytes, mimeType, width?, height?, changed, actions? }],
   *   adaptation: null | { subject: 'request', kind: 'request', reasons: ['REQUEST_ABOVE_MAX'], estimatedBytes, budgetBytes } }
   */
  async function fitRequest({ items, fixedBytes = 0, outDir, budgetBytes = MEDIA_FIT_LIMITS.request.budgetBytes, signal = defaultSignal }) {
    signal?.throwIfAborted();
    if (!Array.isArray(items) || items.some(item => !Buffer.isBuffer(item?.data) || typeof item.subject !== 'string')
      || !Number.isSafeInteger(fixedBytes) || fixedBytes < 0 || !Number.isSafeInteger(budgetBytes) || budgetBytes > MEDIA_FIT_LIMITS.request.maxBytes)
      fail('MEDIA_FIT_INPUT_INVALID', '请求适配参数无效');
    const encoded = length => 4 * Math.ceil(length / 3);
    const state = items.map((item, index) => ({ item, index, data: item.data, mimeType: item.mimeType, step: 0, size: null, changed: false, actions: [] }));
    const estimate = () => fixedBytes + state.reduce((n, s) => n + encoded(s.data.length), 0);
    const first = estimate();
    if (first <= budgetBytes) return { items: items.map(item => ({ subject: item.subject, sha256: item.sha256 ?? sha256(item.data), bytes: item.data.length, mimeType: item.mimeType, changed: false })), adaptation: null };
    pinned();
    const STEPS = [];   // PNG only (no JPEG encoder in the pinned ffmpeg)
    for (let factor = 0.8; factor > 0.05; factor *= 0.8) STEPS.push({ quality: null, factor });
    const dir = scratch();
    try {
      const index = subject => { const n = /:(\d+)$/.exec(subject); return n ? Number(n[1]) : Number.MAX_SAFE_INTEGER; };
      while (estimate() > budgetBytes) {
        const candidates = state.filter(s => s.step < STEPS.length).sort((a, b) => b.data.length - a.data.length || index(a.item.subject) - index(b.item.subject));
        const next = candidates[0];
        if (!next) fail('REQUEST_UNFITTABLE', '请求内容无法压缩到供应商上限以内', { estimatedBytes: estimate(), budgetBytes });
        let input = next.input ?? join(dir, inputName('input-' + next.index, next.item.data));
        if (!next.size) {
          writeFileSync(input, next.item.data, { mode: 0o600 });
          const primary = await decodeInput(input, next.item.data, dir, 'input-' + next.index, signal);
          input = next.input = primary.input;
          next.orientation = primary.orientation;
          next.size = primary.size;
        }
        const step = STEPS[next.step++];
        const size = scaled(next.size, step.factor);
        if (step.factor !== 1 && Math.min(next.size.width, next.size.height) * step.factor < MEDIA_FIT_LIMITS.image.minEdge) { next.step = STEPS.length; continue; }
        const out = await encode({ input, dir, orientation: next.orientation, source: next.size, padded: next.size, size, mimeType: 'image/png', quality: null, signal });
        if (out.length >= next.data.length) continue;   // a step that does not shrink is skipped
        next.data = out; next.mimeType = 'image/png'; next.changed = true;
        next.actions = ['encode:image/png', `shrink:${size.width}x${size.height}`];
      }
      signal?.throwIfAborted();
      const result = state.map(s => {
        if (!s.changed) return { subject: s.item.subject, sha256: s.item.sha256 ?? sha256(s.item.data), bytes: s.item.data.length, mimeType: s.item.mimeType, changed: false };
        const facts = encodedSize(s.data);
        const fitted = writeVerified(outDir, s.item.subject.replace(/[^A-Za-z0-9._-]/g, '-') + '-request', s.data, facts);
        return { subject: s.item.subject, ...fitted, changed: true, actions: s.actions, source: { sha256: s.item.sha256 ?? sha256(s.item.data), bytes: s.item.data.length, mimeType: s.item.mimeType } };
      });
      return { items: result, adaptation: { subject: 'request', kind: 'request', reasons: ['REQUEST_ABOVE_MAX'], estimatedBytes: first, budgetBytes } };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  // Called on the local file already frozen by prepare, never on a caller-supplied URL.
  async function referenceAudioDuration(path, signal = defaultSignal) {
    if (!ffprobe) fail('MEDIA_FITTER_UNAVAILABLE', '缺少固定版本的 ffprobe');
    const result = await execute(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file',
      '-format_whitelist', 'wav,mp3', '-select_streams', 'a:0', '-show_entries', 'stream=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', '-i', path], { signal, keepStdout: 128 });
    const seconds = Number(result.head.toString().trim());
    if (result.code !== 0 || result.stdoutBytes > 128 || !Number.isFinite(seconds) || seconds <= 0)
      fail('API_REFERENCE_FORMAT', '无法从参考音频读取有效时长');
    return seconds;
  }
  return Object.freeze({ fitImage, fitRequest, referenceAudioDuration });
}
