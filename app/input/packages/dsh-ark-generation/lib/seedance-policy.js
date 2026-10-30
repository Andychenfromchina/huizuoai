import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { parseJsonNoDuplicates } from './executor.js';
import { contractError } from './seedance-catalog.js';

// R69 / UR-12 (C §1, §6.1): the generation-governance migration and the member cost-policy binding check are removed;
// nothing gates a paid run on them. A historical preparation that names them is read by its own legacy reader.
/** Paths and expected digest must come from the signed Host profile, never workspace input. */
export async function readSignedBundleJson({ bundleRoot, relativePath, expectedSha256, maxBytes = 1048576 }) {
  if (typeof bundleRoot !== 'string' || !bundleRoot.startsWith('/') || typeof relativePath !== 'string'
      || relativePath.startsWith('/') || relativePath.split('/').some(part => !part || part === '.' || part === '..')
      || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '') || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1048576)
    contractError('BUNDLE_PATH_INVALID','bundle');
  const root = await realpath(bundleRoot), path = resolve(root,relativePath);
  if (!path.startsWith(root+sep) || await realpath(path) !== path) contractError('BUNDLE_PATH_INVALID','bundle');
  const file = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size < 2 || before.size > maxBytes) contractError('BUNDLE_FILE_INVALID','bundle');
    const bytes = await file.readFile(), after = await file.stat();
    if (bytes.length !== before.size || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs
        || createHash('sha256').update(bytes).digest('hex') !== expectedSha256)
      contractError('BUNDLE_DIGEST_MISMATCH','bundle');
    return parseJsonNoDuplicates(new TextDecoder('utf-8',{fatal:true}).decode(bytes),'signed_bundle');
  } finally { await file.close(); }
}
