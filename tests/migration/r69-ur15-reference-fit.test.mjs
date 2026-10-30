// Chat E, R69 UR-15 (media half): reference images are FITTED at plan time, never refused, and the fitting is listed.
// Code under test (r6 = R67): dsh-ark-generation/lib/prepare.js (freezeReference :95-111, prepare :209-293),
//   seedance-contract-v6.js (referenceContent :427-450, buildOrdinaryPayload 64 MB check :517, preparationInputV7 :320).
// New in R69 (DESIGN.md §2.3): dsh-ark-generation/lib/media-fit.mjs, wired as createGenerationPreparer({fitMedia}).
// R68 files depended on: none (prepare.js and seedance-contract-v6.js are not on R68's hot list).
// RED on r6: oversize/tiny/ratio/mislabeled images are frozen unchanged (the provider would refuse them); a >30 MB image and
//   an AVIF are refused (API_REFERENCE_TOO_LARGE / API_REFERENCE_FORMAT); three 22 MB images prepare, then the request
//   is refused at submit time (API_REQUEST_TOO_LARGE). GREEN after R69: every case prepares with fitted copies whose
//   SHA/size are re-bound, the originals untouched, each fitting listed in receipt.adaptations and job.media_fit.
// Run: HUIZUO_SOURCE=<tree> HUIZUO_FFMPEG=<ffmpeg> node --test tests/ur15-reference-fit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOURCE_SKIP, lib, loadFitter, ffmpegPin, FIXTURES } from './helpers/r69-media-source.mjs';
import { png, brokenPng, imageInfo, sha, withinImageLimits, LIMITS } from './helpers/r69-media-images.mjs';
import { makePreparer, providerBinding, bindingsFor } from './helpers/r69-media-preparer.mjs';

const fitter = await loadFitter();
const skip = SOURCE_SKIP || (fitter && !ffmpegPin() ? 'media-fit.mjs exists but no ffmpeg for it: set HUIZUO_FFMPEG' : false);

async function fitted({ files, reason, onlyChanged = false }) {
  const p = await makePreparer();
  const refs = files.map(([name, bytes]) => ({ kind: 'image', path: p.write(name, bytes) }));
  const before = files.map(([name]) => sha(readFileSync(join(p.root, name))));
  const prep = await p.prepare({ references: refs });                       // r6: may throw API_REFERENCE_TOO_LARGE / _FORMAT
  assert.equal(prep.result.status, 'PREPARED_OFFLINE');
  const C = await import(lib('seedance-contract-v6.js'));
  for (const [i, [name]] of files.entries()) {
    const ref = prep.job.references[i], bytes = readFileSync(ref.path), info = imageInfo(bytes);
    assert.equal(sha(bytes), ref.sha256, `reference ${i}: the frozen SHA is the fitted file's`);
    assert.equal(info.mime, ref.mimeType, `reference ${i}: declared ${ref.mimeType} but the bytes are ${info.mime}`);
    assert.ok(withinImageLimits(info, bytes.length), `reference ${i}: ${info.mime} ${info.width}x${info.height}, ${bytes.length} bytes is outside the provider contract ${JSON.stringify(LIMITS)}`);
    assert.equal(sha(readFileSync(join(p.root, name))), before[i], `reference ${i}: the original file changed`);
  }
  // The provider request is built from the frozen files (referenceContent re-reads and re-checks each SHA) and fits 64 MB.
  const payload = C.buildArkPayloadV6({ job: prep.job, providerBinding: providerBinding(), prompt: prep.prompt, lockedDialogueBytes: prep.locked, bindings: bindingsFor() });
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= LIMITS.requestBytes);
  // Every fitting is recorded in the frozen job (bound into its identity) and listed for the report.
  const media = prep.job.media_fit?.items ?? [], adaptations = prep.result.adaptations ?? [];
  let changed = 0;
  for (const [i, [name]] of files.entries()) {
    const ref = prep.job.references[i];
    assert.notEqual(ref.path, join(p.root, name), `reference ${i}: the job points at the original, not a frozen copy`);
    // A request-size fitting may leave some references as they were; those need no record. Every changed one does.
    if (onlyChanged && ref.sha256 === before[i]) continue;
    changed++;
    const item = media.find(x => x.subject === `reference:${i}`);
    assert.ok(item, `reference ${i}: no job.media_fit item (the fitting is not recorded in the frozen job)`);
    assert.equal(item.source.sha256, before[i]); assert.equal(item.fitted.sha256, ref.sha256);
    assert.equal(item.fitted.bytes, readFileSync(ref.path).length, `reference ${i}: the fitted size is not re-bound`);
    assert.equal(ref.size_bytes, item.fitted.bytes, `reference ${i}: job.references[].size_bytes is not the fitted size`);
    const listed = adaptations.find(a => a.subject === `reference:${i}`);
    assert.ok(listed, `reference ${i}: not listed in receipt.adaptations (the report would not show it)`);
    if (reason && i === 0) assert.ok(listed.reasons.includes(reason), `reference ${i}: reasons ${JSON.stringify(listed.reasons)} lack ${reason}`);
  }
  assert.ok(changed > 0, 'no reference was fitted');
  assert.deepEqual(C.preparationInputV7(prep.job).media_fit, prep.job.media_fit, 'media_fit is not part of the preparation identity (input_sha256)');
  return prep;
}

test('UR-15 oversize image (7000x7000 PNG) is downscaled to the 6000 px long edge', { skip }, async () => {
  await fitted({ files: [['big.png', png(7000, 7000)]], reason: 'LONG_EDGE_ABOVE_MAX' });
});
test('UR-15 image file over 30 MB is recompressed below the per-image limit, not refused', { skip }, async () => {
  await fitted({ files: [['heavy.png', png(3300, 3300, { fill: 'noise', level: 0 })]], reason: 'FILE_ABOVE_MAX' });   // ≈ 32.7 MB
});
test('UR-15 image below the 300 px short edge is upscaled', { skip }, async () => {
  await fitted({ files: [['tiny.png', png(200, 200)]], reason: 'SHORT_EDGE_BELOW_MIN' });
});
test('UR-15 image outside the 0.4–2.5 ratio is padded (content kept, not cropped)', { skip }, async () => {
  const prep = await fitted({ files: [['strip.png', png(3000, 500)]], reason: 'RATIO_OUTSIDE_RANGE' });
  const info = imageInfo(readFileSync(prep.job.references[0].path));
  assert.equal(info.width, 3000, 'padding keeps the original width (no crop, no downscale needed)');
});
test('UR-15 wrong format (AVIF) is transcoded to PNG or JPEG', { skip }, async () => {
  await fitted({ files: [['photo.avif', readFileSync(FIXTURES + 'reference-800x600.avif')]], reason: 'FORMAT_UNSUPPORTED' });
});
test('UR-15 mislabeled file (JPEG bytes named .png) is sent with its real type', { skip }, async () => {
  await fitted({ files: [['looks-like.png', readFileSync(FIXTURES + 'reference-jpeg-named.png')]], reason: 'FORMAT_MISLABELED' });
});
test('UR-15 request over 64 MB (three 22 MB images) is compressed at plan time to fit, not refused at submit', { skip }, async () => {
  const files = [0, 1, 2].map(i => [`r${i}.png`, png(2700, 2700, { fill: 'noise', level: 0, seed: i + 1 })]);
  const prep = await fitted({ files, onlyChanged: true });
  assert.ok((prep.result.adaptations ?? []).some(a => a.subject === 'request' && a.reasons.includes('REQUEST_ABOVE_MAX')), 'the request-size fitting is not listed');
});
test('GUARD (GREEN on r6, must stay): an image already inside the contract is frozen byte-for-byte, nothing listed', { skip }, async () => {
  const p = await makePreparer(), bytes = png(1280, 720), prep = await p.prepare({ references: [{ kind: 'image', path: p.write('ok.png', bytes) }] });
  assert.equal(prep.job.references[0].sha256, sha(bytes));
  assert.deepEqual((prep.result.adaptations ?? []).filter(a => a.subject.startsWith('reference')), []);
});
test('UR-15 owner Q3 (24 Oct): an undecodable image is left out, the rest is generated, and the omission is listed', { skip }, async () => {
  const p = await makePreparer(), good = png(1280, 720), broken = brokenPng();
  const refs = [{ kind: 'image', path: p.write('ok.png', good) }, { kind: 'image', path: p.write('broken.png', broken) }];
  const prep = await p.prepare({ references: refs });                    // r6: both frozen; the broken one would go to the provider
  assert.equal(prep.result.status, 'PREPARED_OFFLINE');
  assert.equal(prep.job.references.length, 1, `the undecodable file is still in the request (${prep.job.references.length} references)`);
  assert.equal(prep.job.references[0].sha256, sha(good));
  assert.equal(sha(readFileSync(join(p.root, 'broken.png'))), sha(broken), 'the original file changed');
  const listed = (prep.result.adaptations ?? []).find(a => a.subject === 'reference:1');
  assert.ok(listed && listed.omitted === true && listed.reasons.includes('MEDIA_UNDECODABLE'), `the omission is not listed: ${JSON.stringify(prep.result.adaptations)}`);
  const item = (prep.job.media_fit?.items ?? []).find(x => x.subject === 'reference:1');
  assert.ok(item?.omitted === true && item.source.sha256 === sha(broken), 'the omission is not recorded in the frozen job');
  const C = await import(lib('seedance-contract-v6.js'));
  C.buildArkPayloadV6({ job: prep.job, providerBinding: providerBinding(), prompt: prep.prompt, lockedDialogueBytes: prep.locked, bindings: bindingsFor() });
});
