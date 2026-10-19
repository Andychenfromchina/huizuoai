import { open } from 'node:fs/promises';

// Read the movie duration from an MP4/MOV `moov/mvhd` box without decoding.
// Returns seconds (3 decimals) or null when the file is not a parseable ISO-BMFF.
export async function readMp4DurationSeconds(path, { maxScanBytes = 64 * 1024 * 1024 } = {}) {
  let handle;
  try {
    handle = await open(path, 'r');
    const { size } = await handle.stat();
    const read = async (position, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    };
    const boxes = async (start, end, visit) => {
      let offset = start;
      while (offset + 8 <= end && offset - start <= maxScanBytes) {
        const header = await read(offset, 16);
        if (header.length < 8) return null;
        let length = header.readUInt32BE(0);
        const type = header.toString('latin1', 4, 8);
        let headerSize = 8;
        if (length === 1) { if (header.length < 16) return null; length = Number(header.readBigUInt64BE(8)); headerSize = 16; }
        else if (length === 0) length = end - offset;
        if (length < headerSize || offset + length > end) return null;
        const found = await visit(type, offset + headerSize, offset + length);
        if (found !== undefined) return found;
        offset += length;
      }
      return null;
    };
    return await boxes(0, size, async (type, bodyStart, bodyEnd) => {
      if (type !== 'moov') return undefined;
      return boxes(bodyStart, bodyEnd, async (inner, start) => {
        if (inner !== 'mvhd') return undefined;
        const body = await read(start, 32);
        const version = body[0];
        const timescale = version === 1 ? body.readUInt32BE(20) : body.readUInt32BE(12);
        const duration = version === 1 ? Number(body.readBigUInt64BE(24)) : body.readUInt32BE(16);
        if (!timescale || !Number.isFinite(duration)) return null;
        return Math.round((duration / timescale) * 1000) / 1000;
      });
    });
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}
