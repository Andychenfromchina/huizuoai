import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFixedRuntime } from '../../app/input/packages/dsh-media-runtime-darwin-arm64/lib/resolve.mjs';
import { localEditCanonicalSha256 } from '../../app/input/packages/dsh-platform-publish/lib/local-edit-secure-json.js';
import { BUNDLED_MEDIA_RUNTIME_PINS, missingMediaCapabilities, resolveBundledMediaRuntime } from '../../app/input/packages/dsh-platform-publish/lib/media-runtime.js';
import { LOCAL_EDIT_FIXED_MEDIA_EDL_SCHEMA, LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256, LOCAL_EDIT_FIXED_MEDIA_PROVIDER_CONTRACT_JSON, LOCAL_EDIT_FIXED_MEDIA_RUNTIME_NEEDS, createLocalEditFixedMediaProvider } from '../../app/input/packages/dsh-platform-publish/lib/local-edit-fixed-media-provider.js';
import { verifyLocalEditMediaReplay } from '../../app/input/packages/dsh-platform-publish/lib/local-edit-media-replay.js';
import { TRANSCODE_CONTRACT, TRANSCODE_CONTRACT_SHA256, TRANSCODE_DECODER_NEEDS, verifyTranscodedSource } from '../../app/input/packages/dsh-platform-publish/lib/adapters/transcoded-source-proof.js';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestBytes = readFileSync(new URL('../../app/input/packages/dsh-media-runtime-darwin-arm64/runtime-manifest.json', import.meta.url));
const manifest = JSON.parse(manifestBytes);
const sample = fileURLToPath(new URL('../../app/input/packages/dsh-local-media-drawing/samples/user-portrait-static-9x16.mp4', import.meta.url));

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "baishang-fixed-media-provider-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trusted = join(root, "trusted");
  const packageRoot = join(root, "package");
  mkdirSync(trusted);
  mkdirSync(packageRoot);
  const sourcePath = join(trusted, "source.mp4");
  const cleanPath = join(packageRoot, "clean.mp4");
  const finalPath = join(packageRoot, "final.mp4");
  copyFileSync(sample, sourcePath);
  copyFileSync(sourcePath, cleanPath);
  copyFileSync(sourcePath, finalPath);

  const asset = (path, bytes) => {
    const target = join(packageRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    const value = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    writeFileSync(target, value);
    return { path, sha256: sha256(value) };
  };
  const edl = {
    schema_version: LOCAL_EDIT_FIXED_MEDIA_EDL_SCHEMA,
    source_sha256: sha256(readFileSync(sourcePath)),
    clean_sha256: sha256(readFileSync(cleanPath)),
    segments: [{
      id: "segment-001",
      source_start_ms: 0,
      source_end_ms: 2000,
      clean_start_ms: 0,
      clean_end_ms: 2000,
    }],
  };
  const editPlanBytes = Buffer.from(`${JSON.stringify(edl, null, 2)}\n`);
  const manifest = {
    schema_version: "local-edit-publish-manifest.v1",
    package_id: "local-edit-fixed-media-v1",
    source_run_id: "local-edit-fixed-media-v1",
    media_kind: "HUMAN_REAL_FOOTAGE_EDIT",
    requested_platforms: ["douyin", "wechat_channels"],
    source_video: {
      path: sourcePath,
      sha256: sha256(readFileSync(sourcePath)),
      size: readFileSync(sourcePath).length,
    },
    final_video: { path: "final.mp4", sha256: sha256(readFileSync(finalPath)) },
    clean_video: { path: "clean.mp4", sha256: sha256(readFileSync(cleanPath)) },
    content_manifest: asset("content-package.json", "{}\n"),
    edit_plan: asset("edit-plan.json", editPlanBytes),
    checksum_manifest: asset("qa/sha256-manifest.txt", "fixed fixture\n"),
    ffprobe: asset("qa/ffprobe-final.json", "{}\n"),
    packaging_qc: asset("qa/packaging-qc.json", "{}\n"),
    machine_qc: asset("qa/machine-qc.json", "{}\n"),
    visual_evidence: asset("review/visual.json", "{}\n"),
    human_final_review: asset("qa/human-final-review.json", "{}\n"),
    rights_attestation: asset("qa/local-real-footage-rights.json", "{}\n"),
    source_edit_lineage: asset("qa/source-edit-lineage.json", "{}\n"),
    platform_copy: {
      douyin: asset("package/douyin-copy.txt", "douyin\n"),
      wechat_channels: asset("package/wechat-channels-copy.txt", "wechat-channels\n"),
    },
    covers: {
      portrait_3_4: asset("package/portrait.png", "portrait\n"),
      landscape_4_3: asset("package/landscape.png", "landscape\n"),
    },
    aigc_disclosure: "NOT_APPLICABLE_REAL_FOOTAGE",
  };
  return { trusted, packageRoot, sourcePath, manifest };
}

// A source export carries only manifest metadata. A provisioned package must pass
// the real resolver, even when its files or pins are damaged.
const resolverRequire = createRequire(new URL('../../app/input/packages/dsh-platform-publish/lib/media-runtime.js', import.meta.url));
let mediaSkip = process.platform !== 'darwin' || process.arch !== 'arm64' ? 'requires darwin-arm64 release tools' : false;
if (!mediaSkip) {
  try { resolverRequire.resolve('@baishang-ai/dsh-media-runtime-darwin-arm64'); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    mediaSkip = 'source export without the bundled runtime package';
  }
}

test('both publishing consumers execute with the current release media runtime', {skip: mediaSkip}, async t => {
  const runtime = await resolveBundledMediaRuntime({needs: LOCAL_EDIT_FIXED_MEDIA_RUNTIME_NEEDS});
  assert.equal(runtime.ffmpeg.sha256, manifest.binaries.ffmpeg.sha256);
  assert.equal(runtime.ffprobe.sha256, manifest.binaries.ffprobe.sha256);
  assert.equal(runtime.manifestSha256, sha256(manifestBytes));
  assert.equal(runtime.version, manifest.version);
  await assert.rejects(resolveBundledMediaRuntime({needs:{filters:['__missing_filter__']}}), {code:'MEDIA_RUNTIME_CAPABILITY_MISSING',missing:['filters:__missing_filter__']});
  const value = fixture(t);
  const receipt = await verifyLocalEditMediaReplay({
    manifest: value.manifest, packageRoot: value.packageRoot, trustedSourceRoots: [value.trusted],
    expectedProviderSha256: LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256, provider: createLocalEditFixedMediaProvider(),
  });
  assert.equal(receipt.provider.sha256, LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256);
  assert.equal(receipt.source_to_clean.status, 'PASS_BOUNDED_PERCEPTUAL_AV_LINEAGE');
  assert.equal(receipt.clean_to_final.status, 'PASS_PCM_AND_VISUAL_DERIVATION');
  assert.equal(receipt.publish_authorized, false);
  const previewPath = join(value.packageRoot, 'preview.mp4');
  execFileSync(runtime.ffmpeg.path, ['-v','error','-nostdin','-i',value.sourcePath,'-map','0:v','-map','0:a','-c:v','libopenh264','-b:v','2M','-c:a','copy',previewPath]);
  const preview = readFileSync(previewPath);
  const sourceSha256 = value.manifest.source_video.sha256;
  assert.notEqual(sha256(preview), sourceSha256);
  const proof = await verifyTranscodedSource({sourcePath:value.sourcePath,sourceSha256,previewBytes:preview,previewSha256:sha256(preview)});
  assert.equal(proof.status, 'CONTENT_CORRESPONDENCE_VERIFIED', JSON.stringify(proof));
  assert.equal(proof.frames_compared, 50);
  assert.equal(proof.decoder_sha256, runtime.ffmpeg.sha256);
  assert.equal(proof.decoder_override, undefined);
  assert.equal(proof.source_sha256, sourceSha256);
  t.diagnostic(JSON.stringify({manifest:runtime.manifestSha256,source:sourceSha256,provider:receipt.provider,probe:receipt.final_probe,fullDecode:receipt.full_decode,preview:proof.preview_sha256,frames:proof.frames_compared,audio:proof.audio,contract:proof.contract_sha256,proof:proof.proof_sha256}));
});

test('the release proof contracts use the same manifest and preserve the old receipt identities', () => {
  for (const name of ['ffmpeg', 'ffprobe']) {
    assert.equal(BUNDLED_MEDIA_RUNTIME_PINS[name].sha256, manifest.binaries[name].sha256);
    assert.equal(BUNDLED_MEDIA_RUNTIME_PINS[name].version, manifest.ffmpeg_version);
  }
  const oldFfmpeg = '06b7d793c16814b834df46eb481b66e24e8c96a1481f1641239854fd1b3c1c64';
  const oldFfprobe = 'a1f30e8cd21e08413fe5ec33dc9575c4eaf285f3d5379fb9a4be1e142486920c';
  const historicalProvider = JSON.parse(LOCAL_EDIT_FIXED_MEDIA_PROVIDER_CONTRACT_JSON);
  historicalProvider.ffmpeg = {...historicalProvider.ffmpeg, sha256: oldFfmpeg, version: '8.0.3'};
  historicalProvider.ffprobe = {...historicalProvider.ffprobe, sha256: oldFfprobe, version: '8.0.3'};
  const previousProvider = localEditCanonicalSha256(historicalProvider, 'historical provider');
  const previousTranscode = sha256(JSON.stringify({...TRANSCODE_CONTRACT, decoderSha256: oldFfmpeg}));
  assert.equal(previousProvider, 'c6f6659ec8ca0ac00854c0920fbb2a4ac14a66264b4e1fd59dd6847ca88634bc');
  assert.equal(previousTranscode, '52e688deb5d8f43588d3816eaf04cab8ae64c84f2c3a18a43530ca261863d742');
  assert.notEqual(previousProvider, LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256);
  assert.notEqual(previousTranscode, TRANSCODE_CONTRACT_SHA256);
});

test('package resolution and missing capabilities retain their own failure stages', async () => {
  await assert.rejects(resolveBundledMediaRuntime({importRuntime: () => import('./no-such-media-package.mjs')}), {code:'MEDIA_RUNTIME_UNAVAILABLE'});
  assert.deepEqual(missingMediaCapabilities(manifest, TRANSCODE_DECODER_NEEDS), []);
  assert.deepEqual(missingMediaCapabilities(manifest, LOCAL_EDIT_FIXED_MEDIA_RUNTIME_NEEDS), []);
});

test('the fixed resolver reports actual manifest and binary drift before media execution', {skip: process.platform !== 'darwin' || process.arch !== 'arm64'}, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'publish-media-drift-')));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const path = join(root, 'runtime-manifest.json');
  mkdirSync(join(root, 'bin'));
  writeFileSync(path, manifestBytes);
  writeFileSync(join(root, 'bin/ffmpeg'), 'bad binary', {mode:0o500});
  // Feed malformed release inputs to the product verifier. No copy of a working
  // native runtime is needed for either refusal.
  const resolveUsing = expected => resolveBundledMediaRuntime({importRuntime: async () => ({resolveMediaRuntime: () => resolveFixedRuntime(root, expected)})});
  await assert.rejects(resolveUsing('f'.repeat(64)), {code:'MEDIA_RUNTIME_MANIFEST_HASH_MISMATCH'});
  await assert.rejects(resolveUsing(sha256(manifestBytes)), {code:'MEDIA_RUNTIME_BINARY_HASH_MISMATCH'});
  const wrongTarget = JSON.stringify({...manifest,target:'linux-x64'});
  writeFileSync(path, wrongTarget);
  await assert.rejects(resolveUsing(sha256(wrongTarget)), {code:'MEDIA_RUNTIME_MANIFEST_INVALID'});
});

test('both package declarations select the release runtime version', () => {
  for (const [pkg, kind] of [['dsh-platform-publish', 'optionalDependencies'], ['dsh-reference-media-analysis', 'dependencies']]) {
    const file = new URL(`../../app/input/packages/${pkg}/package.json`, import.meta.url);
    const declaration = JSON.parse(readFileSync(file))[kind]['@baishang-ai/dsh-media-runtime-darwin-arm64'];
    assert.equal(declaration, manifest.version, pkg);
  }
});
