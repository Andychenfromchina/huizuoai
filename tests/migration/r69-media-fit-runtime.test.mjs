// R69 (pre-M4 fix): the plan-time image fitter runs on the App's pinned ffmpeg (dsh-media-runtime-darwin-arm64/bin/ffmpeg,
// the same binary and sha256 the profile passes as ffmpegPath/ffmpegSha256). It may use only what that binary has, as its
// runtime-manifest.json lists it. Build 89's first R69 fitter asked for the pgm and mjpeg encoders and the `color` source,
// which the binary does not have, so every reference image and role portrait would have been left out in the App.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = rel => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const manifest = JSON.parse(read('app/input/packages/dsh-media-runtime-darwin-arm64/runtime-manifest.json'));
const fitter = read('app/input/packages/dsh-ark-generation/lib/media-fit.mjs');
const code = fitter.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('the fitter is driven by the pinned runtime binary named in the profile', () => {
  const profile = read('profile-templates/profile-cordis.patch.yml');
  const ffmpeg = manifest.binaries?.ffmpeg ?? manifest.files?.ffmpeg;
  assert.ok(ffmpeg?.sha256, 'runtime-manifest.json names the ffmpeg binary and its sha256');
  assert.match(profile, new RegExp('ffmpegPath: .*dsh-media-runtime-darwin-arm64/bin/ffmpeg'));
  assert.match(profile, new RegExp('ffmpegSha256: ' + ffmpeg.sha256));
});

test('every encoder the fitter asks for is in the pinned binary', () => {
  const used = [...code.matchAll(/'-c:v',\s*'([a-z0-9_]+)'/g)].map(m => m[1]);
  assert.ok(used.length > 0, 'the fitter names its encoders');
  for (const encoder of used) assert.ok(manifest.capabilities.encoders.includes(encoder), `encoder ${encoder} is not in the pinned ffmpeg`);
});

test('every filter in the fitter graphs is in the pinned binary, and no source filter is needed', () => {
  const graphs = [...code.matchAll(/`([^`]*)`/g)].map(m => m[1]).filter(s => /\[(?:bg|fg|out|\d:v)\]/.test(s));
  const orient = [...code.matchAll(/'(hflip|vflip|transpose)/g)].map(m => m[1]);
  const names = new Set(orient);
  for (const graph of graphs) for (const m of graph.matchAll(/(?:^|[,;\]])\s*([a-z][a-z0-9_]*)(?==|,|\[|$)/g)) names.add(m[1]);
  assert.ok(names.size >= 5, [...names].join(','));
  for (const name of names) assert.ok(manifest.capabilities.filters.includes(name), `filter ${name} is not in the pinned ffmpeg`);
  assert.doesNotMatch(code, /\bcolor=c=|lavfi|'pgm'|'mjpeg'/, 'a source filter or an encoder the pinned ffmpeg lacks');
});

test('inputs are opened through the image2 demuxer by their extension (the binary has no *_pipe image demuxers)', () => {
  assert.ok(manifest.capabilities.demuxers.includes('image2'));
  assert.ok(!manifest.capabilities.demuxers.some(d => /_pipe$/.test(d)));
  assert.match(code, /inputName\('input', bytes\)/);
  assert.match(code, /inputName\('input-' \+ next\.index, next\.item\.data\)/);
  assert.doesNotMatch(code, /join\(dir, 'input'\)|join\(dir, 'input-' \+ next\.index\)/);
});
