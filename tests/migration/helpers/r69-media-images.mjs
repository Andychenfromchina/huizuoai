// Chat E, R69: synthetic image fixtures and a small format sniffer for the UR-15 fitting tests. No member media.
import { deflateSync, crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
export const sha = b => createHash('sha256').update(b).digest('hex');
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
/** An RGB PNG. fill 'flat' compresses well; fill 'noise' with level 0 is ≈ width*height*3 bytes (for size limits). */
export function png(width, height, { fill = 'flat', level = 9, seed = 1 } = {}) {
  const row = 1 + width * 3, raw = Buffer.alloc(row * height); let s = seed >>> 0;
  for (let y = 0; y < height; y++) { raw[y * row] = 0; for (let x = 0; x < width * 3; x++) {
    if (fill === 'noise') { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; raw[y * row + 1 + x] = s & 255; } else raw[y * row + 1 + x] = fill === 'solid' ? 120 : (x * 7 + y * 3) & 255; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}
/** A PNG signature and header followed by garbage: sniffs as PNG, no decoder can read it (owner Q3: such a file is left out). */
export function brokenPng(seed = 7) { const head = png(400, 400).subarray(0, 33), tail = Buffer.alloc(4096); let s = seed;
  for (let i = 0; i < tail.length; i++) { s = (s * 1103515245 + 12345) >>> 0; tail[i] = s >>> 24; } return Buffer.concat([head, tail]); }
/** {mime, width, height} from the bytes (never the file name). Width/height null when the format is not parsed here. */
export function imageInfo(b) {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) && b.toString('ascii', 12, 16) === 'IHDR')
    return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]; if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(m)) return { mime: 'image/jpeg', width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
    return { mime: 'image/jpeg', width: null, height: null };
  }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', width: null, height: null };
  if (b.toString('ascii', 4, 12) === 'ftypavif') return { mime: 'image/avif', width: null, height: null };
  return { mime: null, width: null, height: null };
}
/** The provider image contract as the r6 code encodes it (executor.js validateLocalReferenceImage / validateLocalImageSource;
 *  prepare.js freezeReference) — what a fitted image must satisfy. */
export const LIMITS = Object.freeze({ minEdge: 300, maxEdge: 6000, minRatio: 0.4, maxRatio: 2.5, maxBytes: 30_000_000, requestBytes: 64 * 1024 * 1024 });
export function withinImageLimits(info, bytes) {
  const r = info.width / info.height;
  return ['image/png', 'image/jpeg'].includes(info.mime) && Math.min(info.width, info.height) >= LIMITS.minEdge && Math.max(info.width, info.height) <= LIMITS.maxEdge
    && r >= LIMITS.minRatio && r <= LIMITS.maxRatio && bytes < LIMITS.maxBytes;
}
