// Chat E, R69 UR-15 (media half) + UR-16 identity: a role's own local portrait is fitted at plan time to what the
// provider accepts (PNG, 300–6000 px, ratio 0.4–2.5, < 30 MB), the job binds the FITTED copy's SHA, and the right-role /
// right-file checks stay (UR-16 removes consent, not identity).
// Code under test: dsh-ark-generation/lib/prepare.js (characterFromStatus :88-94, prepare :253-256) and the submit-time
//   check executor.js validateLocalReferenceImage (:884-898 in the 19 Oct r54 tree; executor.js is not in the r6 snapshot,
//   so it equals the git base bed896ea there). New in R69: createGenerationPreparer({readCharacterReferenceImage, fitMedia}).
// R68 files depended on: none.
// RED on r6: the job binds the original JPEG/WebP SHA, which validateLocalReferenceImage refuses at submit
//   (LOCAL_REFERENCE_INVALID: PNG only / size out of contract). GREEN after R69: a fitted PNG in the freeze folder,
//   its SHA in job.characters[].image, the role's own SHA kept as the identity (job.media_fit source.sha256).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOURCE_SKIP, lib, loadFitter, ffmpegPin, FIXTURES } from './helpers/r69-media-source.mjs';
import { imageInfo, sha, withinImageLimits, brokenPng } from './helpers/r69-media-images.mjs';
import { makePreparer, CATALOG } from './helpers/r69-media-preparer.mjs';

const fitter = await loadFitter();
const skip = SOURCE_SKIP || (fitter && !ffmpegPin() ? 'media-fit.mjs exists but no ffmpeg for it: set HUIZUO_FFMPEG' : false);
const role = (file, mimeType) => ({ bytes: readFileSync(FIXTURES + file), mimeType });

async function fittedRole(roleImage, reasons) {
  const p = await makePreparer({ roleImage }), prep = await p.prepare();
  const image = prep.job.characters[0].image, item = (prep.job.media_fit?.items ?? []).find(x => x.subject === 'character:role-dachen');
  const { validateLocalReferenceImage } = await import(lib('executor.js'));
  assert.ok(item, `the role portrait (${roleImage.mimeType}) was not fitted: the job binds the original SHA ${image.reference_sha256.slice(0, 12)}…, which submit refuses`
    + ` (${(() => { try { validateLocalReferenceImage({ characterName: '大陈', catalogRevision: CATALOG, sha256: sha(roleImage.bytes), mimeType: roleImage.mimeType, size: roleImage.bytes.length, bytes: roleImage.bytes }, '大陈', CATALOG); return 'accepted'; } catch (e) { return e.code + ': ' + e.message; } })()})`);
  assert.equal(item.source.sha256, sha(roleImage.bytes), 'identity: the fitted copy is bound to the selected role\'s own portrait');
  const bytes = readFileSync(join(prep.freeze, item.fitted.path)), info = imageInfo(bytes);   // media_fit paths are relative to the freeze folder
  assert.equal(bytes.length, item.fitted.bytes, 'the fitted size is not re-bound');
  assert.equal(info.mime, 'image/png'); assert.ok(withinImageLimits(info, bytes.length), `${info.width}x${info.height}`);
  assert.equal(sha(bytes), image.reference_sha256, 'job.characters[].image binds the fitted SHA');
  // What submit will check, on the fitted bytes (executor.js): passes.
  validateLocalReferenceImage({ characterName: '大陈', catalogRevision: CATALOG, sha256: sha(bytes), mimeType: 'image/png', size: bytes.length, bytes }, '大陈', CATALOG);
  const listed = (prep.result.adaptations ?? []).find(a => a.subject === 'character:role-dachen');
  assert.ok(listed && reasons.every(r => listed.reasons.includes(r)), `adaptations ${JSON.stringify(listed?.reasons)} lack ${reasons}`);
}

test('UR-15 role portrait in JPEG (role library accepts PNG/JPEG/WebP) is transcoded to PNG for generation', { skip }, async () => {
  await fittedRole(role('role-1600x1200.jpg', 'image/jpeg'), ['FORMAT_UNSUPPORTED']);
});
test('UR-15 role portrait 7000x2000 WebP is transcoded, padded to ratio 2.5 and kept within 6000 px', { skip }, async () => {
  await fittedRole(role('role-7000x2000.webp', 'image/webp'), ['FORMAT_UNSUPPORTED', 'LONG_EDGE_ABOVE_MAX', 'RATIO_OUTSIDE_RANGE']);
});
test('UR-16 identity kept: a portrait whose bytes are not the selected role\'s is refused (CHARACTER_DRIFT), never fitted', { skip: SOURCE_SKIP }, async () => {
  const mine = role('role-1600x1200.jpg', 'image/jpeg'), other = role('role-7000x2000.webp', 'image/webp');
  const p = await makePreparer({ roleImage: mine, roleImageServed: other });
  await assert.rejects(p.prepare(), e => e.code === 'CHARACTER_DRIFT', 'the plan read a different file than the role\'s bound portrait and did not refuse');
  assert.ok(p.calls.characterImageReads >= 1, 'the plan never read the role portrait, so it cannot check it (r6: no read at plan time)');
});
test('UR-16 identity kept: a portrait that belongs to another role is refused (CHARACTER_DRIFT), even with matching bytes', { skip: SOURCE_SKIP }, async () => {
  const mine = role('role-1600x1200.jpg', 'image/jpeg');
  const p = await makePreparer({ roleImage: mine, servedRoleId: 'role-xiaohong' });
  await assert.rejects(p.prepare(), e => e.code === 'CHARACTER_DRIFT', 'the plan used a portrait the Host resolved for a different role');
  assert.ok(p.calls.characterImageReads >= 1, 'the plan never read the role portrait (r6: no read at plan time)');
});
test('UR-15 owner Q3 (24 Oct): an undecodable role portrait is left out; the role still speaks with its bound voice; the omission is listed', { skip }, async () => {
  const p = await makePreparer({ roleImage: { bytes: brokenPng(), mimeType: 'image/png' } }), prep = await p.prepare();
  const c = prep.job.characters[0];
  assert.equal(c.image, null, `the undecodable portrait is still bound (${JSON.stringify(c.image)}); submit would refuse it`);
  assert.equal(c.uses_voice, true, 'the role lost its voice too');
  const listed = (prep.result.adaptations ?? []).find(a => a.subject === 'character:role-dachen');
  assert.ok(listed && listed.omitted === true && listed.reasons.includes('MEDIA_UNDECODABLE'), JSON.stringify(prep.result.adaptations));
});
