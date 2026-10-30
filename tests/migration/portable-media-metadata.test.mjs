import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { manifestSha256 } from '../../app/input/packages/dsh-media-runtime-darwin-arm64/binding.mjs';
import { resolveFixedRuntime } from '../../app/input/packages/dsh-media-runtime-darwin-arm64/lib/resolve.mjs';

const root = new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/', import.meta.url);
const bytes = readFileSync(new URL('runtime-manifest.json', root));
const manifest = JSON.parse(bytes);
const hash = value => createHash('sha256').update(value).digest('hex');
const developerHome = new RegExp('/' + 'Users/[^/]+(?:/|$)');

test('native build references do not require the original developer home', () => {
  const names = ['runtime-manifest.json', ...readdirSync(new URL('build/', root)).map(n => `build/${n}`),
    'licenses/AUDIO-SPEC-NOTICES.txt', 'licenses/COLOR-METADATA-NOTICES.txt'];
  for (const name of names) assert.doesNotMatch(readFileSync(new URL(name, root), 'utf8'), developerHome, name);
  assert.match(manifest.source.compiled_source_archive.path, /^historical-builds\//);
});

test('metadata migration retains native binary and corresponding source pins', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(manifest.binaries).map(([k,v]) => [k, v.sha256])), {
    ffmpeg: '00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04',
    ffprobe: '61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8',
    helper: '20adccaa85c9c9a80ee336684a473a9f0214b7fe0f8f210b0633fd69ba6fc423',
  });
  assert.equal(manifest.source.compiled_source_archive.sha256, '96319c2706d19436f5d337f15c4f6981f35d10075a6fae65a425739559e0ff2b');
  assert.equal(manifest.distribution, 'LGPL_ONLY_NO_NONFREE');
  assert.equal(manifest.network_protocols, false);
  assert.equal(manifest.binaries.ffmpeg.size, 11727536);
  assert.equal(manifest.binaries.ffprobe.size, 11519328);
  assert.equal(manifest.source.signature_verified, false);
  assert.equal(manifest.audio_representation_support.alac_preserve_source_s32_or_float, false);
  const recipe = JSON.parse(readFileSync(new URL('build/recipe-audio-spec.json', root)));
  assert.equal(recipe.configure.length, 39);
  assert.ok(recipe.configure.includes('--extra-cflags=-mmacosx-version-min=13.0 @../prefix-map.rsp'));
  assert.equal(recipe.prefixMapEvidence.recipeSha256, 'd461b497175d11d70a112897dbaa69c5d7a72f811b1b9842535998a4f1b9e447');
});

test('fixed resolver binding covers the exact migrated manifest bytes', () => {
  assert.equal(manifestSha256, hash(bytes));
});

test('resolver still rejects changed manifest before trying native binaries', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'huizuo-media-pin-')));
  try {
    writeFileSync(join(dir, 'runtime-manifest.json'), Buffer.concat([bytes, Buffer.from(' ')]));
    const code = process.platform === 'darwin' && process.arch === 'arm64'
      ? 'MEDIA_RUNTIME_MANIFEST_HASH_MISMATCH' : 'MEDIA_RUNTIME_TARGET_UNSUPPORTED';
    assert.throws(() => resolveFixedRuntime(dir, manifestSha256), { code });
  } finally { rmSync(dir, { recursive: true }); }
});
