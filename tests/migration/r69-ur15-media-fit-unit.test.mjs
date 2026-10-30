// Chat E, R69 UR-15: unit tests of the new fitter, dsh-ark-generation/lib/media-fit.mjs (DESIGN.md §2.3).
// RED on r6: the module does not exist. GREEN after R69: every case below holds.
// Image cases need an ffmpeg (the App passes its pinned bundled one): HUIZUO_FFMPEG or VM_FFMPEG_DIR; without it they skip
// with that reason once the module exists. R68 files depended on: none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SOURCE_SKIP, loadFitter, ffmpegPin, FIXTURES } from './helpers/r69-media-source.mjs';
import { png, brokenPng, imageInfo, sha, withinImageLimits } from './helpers/r69-media-images.mjs';

const M = await loadFitter(), pin = ffmpegPin();
const need = () => assert.ok(M, 'dsh-ark-generation/lib/media-fit.mjs does not exist (R69 adds it; DESIGN.md §2.3)');
const fitter = () => { need(); return M.createMediaFitter({ ffmpeg: pin }); };
const media = t => { need(); if (!pin) t.skip('no ffmpeg for the fitter: set HUIZUO_FFMPEG'); return !pin; };
const out = () => mkdtempSync(join(tmpdir(), 'r69-e-fit-'));
const CAPS_20 = { duration_min: 4, duration_max: 15, auto: true }, CAPS_25 = { duration_min: 4, duration_max: 30, auto: true };

test('limits: the provider contract the r6 code enforces, in one frozen table', { skip: SOURCE_SKIP }, () => {
  need(); const L = M.MEDIA_FIT_LIMITS;
  assert.ok(Object.isFrozen(L) && Object.isFrozen(L.image));
  assert.deepEqual([L.image.minEdge, L.image.maxEdge, L.image.minRatio, L.image.maxRatio], [300, 6000, 0.4, 2.5]);
  assert.ok(L.image.maxBytes < 30_000_000 && L.request.maxBytes === 64 * 1024 * 1024 && L.request.budgetBytes < L.request.maxBytes);
});
test('fitDurationSeconds: whole seconds, inside the model range, adaptation only when changed', { skip: SOURCE_SKIP }, () => {
  need();
  for (const [req, caps, sec, reasons] of [[12.5, CAPS_20, 13, ['DURATION_NOT_WHOLE_SECONDS']], [12.4, CAPS_20, 12, ['DURATION_NOT_WHOLE_SECONDS']],
    [20, CAPS_20, 15, ['DURATION_ABOVE_MODEL_MAX']], [20.6, CAPS_20, 15, ['DURATION_NOT_WHOLE_SECONDS', 'DURATION_ABOVE_MODEL_MAX']],
    [1, CAPS_20, 4, ['DURATION_BELOW_MODEL_MIN']], [20, CAPS_25, 20, null], [-1, CAPS_20, -1, null]]) {
    const r = M.fitDurationSeconds(req, caps);
    assert.equal(r.seconds, sec, String(req));
    assert.deepEqual(r.adaptation && r.adaptation.reasons, reasons, String(req));
    if (reasons) assert.deepEqual([r.adaptation.subject, r.adaptation.requested, r.adaptation.fitted], ['duration', req, sec]);
  }
  for (const bad of [0, NaN, Infinity, '15']) assert.throws(() => M.fitDurationSeconds(bad, CAPS_20), e => e.code === 'GENERATION_DURATION_INVALID', String(bad));
});
for (const [label, make, purpose, reasons, check] of [
  ['7000x7000 PNG → long edge 6000', () => png(7000, 7000, { fill: 'solid' }), 'reference', ['LONG_EDGE_ABOVE_MAX'], i => assert.equal(Math.max(i.width, i.height), 6000)],
  ['200x200 PNG → short edge 300', () => png(200, 200), 'reference', ['SHORT_EDGE_BELOW_MIN'], i => assert.equal(Math.min(i.width, i.height), 300)],
  ['3000x500 PNG → padded to 2.5, width kept', () => png(3000, 500), 'reference', ['RATIO_OUTSIDE_RANGE'], i => assert.deepEqual([i.width, i.height], [3000, 1200])],
  ['AVIF → PNG/JPEG', () => readFileSync(FIXTURES + 'reference-800x600.avif'), 'reference', ['FORMAT_UNSUPPORTED'], i => assert.deepEqual([i.width, i.height], [800, 600])],
  ['JPEG role portrait → PNG', () => readFileSync(FIXTURES + 'role-1600x1200.jpg'), 'role', ['FORMAT_UNSUPPORTED'], i => assert.equal(i.mime, 'image/png')],
  ['7000x2000 WebP role → PNG ≤ 6000 at 2.5', () => readFileSync(FIXTURES + 'role-7000x2000.webp'), 'role', ['FORMAT_UNSUPPORTED', 'LONG_EDGE_ABOVE_MAX', 'RATIO_OUTSIDE_RANGE'],
    i => { assert.equal(i.mime, 'image/png'); assert.equal(i.width, 6000); assert.ok(Math.abs(i.width / i.height - 2.5) < 0.01); }],
  ['33 MB PNG → under the per-image byte limit', () => png(3300, 3300, { fill: 'noise', level: 0 }), 'reference', ['FILE_ABOVE_MAX'], () => {}],
]) {
  test(`fitImage: ${label}; SHA/size re-bound, input untouched, deterministic`, { skip: SOURCE_SKIP }, async t => {
    if (media(t)) return;
    const bytes = make(), copy = Buffer.from(bytes), f = fitter(), dir = out();
    const r = await f.fitImage({ bytes, purpose, subject: 'x', outDir: dir, name: 'fit-1' });
    const fitted = readFileSync(r.fitted.path), info = imageInfo(fitted);
    assert.ok(bytes.equals(copy), 'the input bytes were modified');
    assert.equal(sha(fitted), r.fitted.sha256); assert.equal(fitted.length, r.fitted.bytes); assert.equal(info.mime, r.fitted.mimeType);
    assert.deepEqual([info.width, info.height], [r.fitted.width, r.fitted.height]);
    assert.ok(withinImageLimits(info, fitted.length), `${info.mime} ${info.width}x${info.height} ${fitted.length}`);
    assert.equal(r.source.sha256, sha(bytes));
    for (const reason of reasons) assert.ok(r.reasons.includes(reason), `${JSON.stringify(r.reasons)} lacks ${reason}`);
    check(info);
    const again = await f.fitImage({ bytes, purpose, subject: 'x', outDir: out(), name: 'fit-1' });
    assert.equal(again.fitted.sha256, r.fitted.sha256, 'the same input must give the same fitted bytes (stable plan identity)');
  });
}
test('fitImage: an in-contract JPEG declared as image/png is unchanged in bytes but re-typed (FORMAT_MISLABELED)', { skip: SOURCE_SKIP }, async t => {
  if (media(t)) return;
  const bytes = readFileSync(FIXTURES + 'reference-jpeg-named.png');
  const r = await fitter().fitImage({ bytes, declaredMimeType: 'image/png', purpose: 'reference', subject: 'x', outDir: out(), name: 'mis' });
  assert.equal(r.unchanged, true); assert.deepEqual(r.reasons, ['FORMAT_MISLABELED']); assert.equal(r.mimeType, 'image/jpeg'); assert.equal(r.source.sha256, sha(bytes));
});
test('fitImage: an image already inside the contract is returned unchanged (no copy, no reasons)', { skip: SOURCE_SKIP }, async t => {
  if (media(t)) return;
  const bytes = png(1280, 720), r = await fitter().fitImage({ bytes, declaredMimeType: 'image/png', purpose: 'reference', subject: 'x', outDir: out(), name: 'ok' });
  assert.equal(r.unchanged, true); assert.deepEqual(r.reasons, []); assert.equal(r.source.sha256, sha(bytes));
});
test('fitRequest: three 22 MB images are recompressed so the base64 request fits the budget; listed once as REQUEST_ABOVE_MAX', { skip: SOURCE_SKIP }, async t => {
  if (media(t)) return;
  const f = fitter(), dir = out(), items = [];
  for (let i = 0; i < 3; i++) { const bytes = png(2700, 2700, { fill: 'noise', level: 0, seed: i + 1 });
    items.push({ subject: `reference:${i}`, data: bytes, sha256: sha(bytes), mimeType: 'image/png' }); }   // input: data = Buffer; output: bytes = count
  const r = await f.fitRequest({ items, fixedBytes: 64 * 1024, outDir: dir });
  const total = r.items.reduce((n, x) => n + Math.ceil(x.bytes / 3) * 4, 64 * 1024);
  assert.ok(total <= M.MEDIA_FIT_LIMITS.request.budgetBytes, `${total} > budget`);
  for (const x of r.items) { const b = x.path ? readFileSync(x.path) : null; if (b) assert.equal(sha(b), x.sha256); }
  assert.deepEqual([r.adaptation.subject, r.adaptation.reasons], ['request', ['REQUEST_ABOVE_MAX']]);
  assert.ok(existsSync(dir));
});
test('fitImage: bytes no decoder can read are MEDIA_UNDECODABLE (the plan then leaves the file out and lists it; owner Q3)', { skip: SOURCE_SKIP }, async t => {
  if (media(t)) return;
  await assert.rejects(fitter().fitImage({ bytes: brokenPng(), declaredMimeType: 'image/png', purpose: 'reference', subject: 'x', outDir: out(), name: 'broken' }),
    e => e.code === 'MEDIA_UNDECODABLE');
});
