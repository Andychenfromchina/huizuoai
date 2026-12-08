import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createMediaFitter } from '../lib/media-fit.mjs';
import { canonicalDigest } from '../lib/executor.js';
import { buildArkPayloadV6, JOB_V7, preparationInputV7 } from '../lib/seedance-contract-v6.js';
import { SINGLE_SUBMISSION_RETRY } from '../lib/seedance-queue.mjs';
import { LEGACY_BUILTIN_CATALOG_SHA256, readBuiltinPreview } from '../../dsh-character-settings/lib/builtin-assets.js';

const hash = value => createHash('sha256').update(value).digest('hex');
function binary(name) {
  const path = fileURLToPath(new URL('../../dsh-media-runtime-darwin-arm64/bin/' + name, import.meta.url));
  return { path, sha256: hash(readFileSync(path)) };
}
const catalog = JSON.parse(readFileSync(new URL('../data/seedance-catalog.v1.json', import.meta.url)));
const contracts = { catalog, sha256: canonicalDigest(catalog) };
const flashProvider = {
  schemaVersion: 1, configId: '01234567-89ab-4000-8000-000000000001', revision: '01234567-89ab-4000-8000-000000000002',
  credentialRef: 'BAISHANG_VIDEO_' + 'A'.repeat(32) + '_API_KEY', endpointId: null, kind: 'volcengine-ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-5-flash-261115'
};
const roles = [
  { characterId: 'qa-dachen', characterName: '大陈', personAssetId: 'qa-private-person', voiceAssetId: 'qa-private-voice' },
  { characterId: 'qa-sofia', characterName: '苏菲', personAssetId: 'asset-20260720212443-9sv82', voiceAssetId: 'asset-20260224190657-4vxtg' }
];
function flashVoicePayload(bindings, references = []) {
  const prompt = '大陈和苏菲分别介绍同一件展品。';
  const characters = roles.map(role => ({ character_id: role.characterId, character_name: role.characterName, uses_voice: true,
    image: { kind: 'ark_person', reference_sha256: hash(role.personAssetId) },
    voice: { kind: 'ark_video_voice', reference_sha256: hash(role.voiceAssetId) } }));
  const settings = { model: flashProvider.model, resolution: '720p', ratio: '9:16', duration_seconds: 5,
    generate_audio: true, return_last_frame: false, watermark: false, output_format: 'mp4', input_video_ms: 0 };
  const job = { schema_version: JOB_V7, job_id: 'qa-role-audio', version: 'V1', output_dir: 'output', provider: 'volcengine-ark',
    prompt: { path: 'prompt.txt', sha256: hash(prompt) }, provider_binding: flashProvider, settings, characters, references, retry: SINGLE_SUBMISSION_RETRY };
  job.preparation = { schema_version: 'ark-preparation.v2', job_id: job.job_id, job_version: job.version, owner_id: '1'.repeat(64),
    created_at: '2026-11-30T00:00:00Z', spec_sha256: canonicalDigest(settings), characters_sha256: canonicalDigest(characters),
    provider_sha256: canonicalDigest(flashProvider), input_sha256: canonicalDigest(preparationInputV7(job)) };
  return buildArkPayloadV6({ job, providerBinding: flashProvider, prompt, bindings, catalog: contracts });
}

test('Flash payload requires verified duration for both selected role voices', async t => {
  const { readVerifiedRoleVoice } = await import('../lib/verified-role-voice.js');
  const hostStateRoot = realpathSync(mkdtempSync(join(tmpdir(), 'flash-role-voice-')));
  t.after(() => rmSync(hostStateRoot, {recursive:true, force:true}));
  const accountOwner = {platformOrigin:'https://qa.invalid', memberId:'qa-member'};
  const [manual, builtin] = roles;
  const ffmpeg=binary('ffmpeg'), ffprobe=binary('ffprobe'), fitter=createMediaFitter({ffmpeg,ffprobe});
  const source = join(hostStateRoot,'qa-source.wav');
  const wav = fileURLToPath(new URL('../../dsh-character-settings/assets/builtin/audio/asset-20260224190656-7n7cg.wav',import.meta.url));
  execFileSync(ffmpeg.path,['-v','error','-stream_loop','-1','-i',wav,'-t','10','-ar','48000','-ac','1','-c:a','pcm_s16le',source]);
  const probe = JSON.parse(execFileSync(ffprobe.path,['-v','error','-select_streams','a:0','-show_entries',
    'stream=codec_type,codec_name,sample_rate,channels,time_base,duration_ts,duration:format=duration','-of','json',source]));
  execFileSync(ffmpeg.path,['-v','error','-xerror','-i',source,'-f','null','-']);
  const media = readFileSync(source), stream = probe.streams[0];
  const measurement = {at:'2026-11-30T15:31:32.821Z', region:'cn-beijing', project:'default', action:'GetAsset',
    assetId:manual.voiceAssetId, assetIdSha256:hash(manual.voiceAssetId), groupId:'qa-voice-group', consoleName:'qa voice',
    consoleStatus:'已入库', generationCreates:0, metadataMatch:true, httpStatus:200, requestId:'qa-voice-query',
    assetType:'Audio', status:'Active', mediaSha256:hash(media), mediaBytes:media.length, source:'MEDIA_METADATA',
    durationSeconds:Number(stream.duration), sampleFrames:stream.duration_ts, sampleRateHz:Number(stream.sample_rate),
    channels:stream.channels, fullDecodeExit:0, ffprobe:probe};
  const {configId,credentialRef,baseUrl} = flashProvider;
  const scope = {accountOwner, binding:flashProvider, roleId:manual.characterId, voiceAssetId:manual.voiceAssetId};
  const lookupKey = ({accountOwner,binding,roleId,voiceAssetId}) => canonicalDigest([accountOwner.platformOrigin,
    accountOwner.memberId,roleId,voiceAssetId,binding.configId,binding.credentialRef,binding.baseUrl]);
  const key = lookupKey(scope);
  const receipt = {schemaVersion:1, ownerKey:canonicalDigest(accountOwner), roleIdSha256:hash(manual.characterId),
    assetIdSha256:hash(manual.voiceAssetId), connections:[{configId,credentialRef,baseUrl}],region:'cn-beijing',project:'default',
    sourceReceiptSha256:hash(JSON.stringify(measurement,null,2)+'\n'), measurement};
  const bytes = Buffer.from(JSON.stringify(receipt));
  const dir = join(hostStateRoot,'role-voice-receipts'), digest = hash(bytes);
  mkdirSync(dir,{mode:0o700}); writeFileSync(join(dir,digest+'.json'),bytes,{mode:0o600});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const statement = Buffer.from('huizuo.role-asset.v1\n'+key+'\n'+digest);
  const approval = {sha256:digest,signature:sign(null,statement,privateKey).toString('base64')};
  writeFileSync(join(dir,key+'.approval.json'),JSON.stringify(approval),{mode:0o600});
  const request = {...scope,hostStateRoot,issuerPublicKey:publicKey};
  const privateSeconds = await readVerifiedRoleVoice(request);
  assert.equal(privateSeconds, 10);
  const audio = await readBuiltinPreview({kind:'audio',usage:'audio',assetId:builtin.voiceAssetId,
    catalogVersion:LEGACY_BUILTIN_CATALOG_SHA256},{accountOwner,assertCurrent(){}});
  const file = fileURLToPath(new URL('../../dsh-character-settings/assets/builtin/audio/' + builtin.voiceAssetId + '.mp3',import.meta.url));
  assert.equal(await fitter.referenceAudioDuration(file), audio.durationSeconds);
  assert.equal(audio.durationSeconds, 7.44);
  assert.equal(audio.durationSeconds + privateSeconds, 17.44);
  const builtinBinding = {...builtin,voiceReference:{assetId:audio.assetId,bytes:Buffer.from(audio.base64,'base64'),
    sha256:audio.sha256,mimeType:audio.mimeType,durationSeconds:audio.durationSeconds}};
  const bindings = [{...manual,voiceDurationSeconds:privateSeconds},builtinBinding];
  const body = flashVoicePayload(bindings);
  const voices = body.content.filter(item => item.type === 'audio_url');
  assert.equal(voices.length, 2);
  assert.equal(voices[0].role, 'reference_audio');
  assert.equal(voices[0].audio_url.url, 'asset://' + manual.voiceAssetId);
  const [header,data] = voices[1].audio_url.url.split(',');
  assert.equal(voices[1].role, 'reference_audio');
  assert.equal(header, 'data:audio/mp3;base64');
  assert.equal(hash(Buffer.from(data,'base64')), '6580d8d3933e86777bfc368940ded77041d08839453441edac04bb409a920e52');
  const emptyRoot=join(hostStateRoot,'empty');
  mkdirSync(emptyRoot,{mode:0o700});
  for (const override of [
    {accountOwner:{...accountOwner,memberId:'other-member'}}, {binding:{...flashProvider,credentialRef:'BAISHANG_VIDEO_'+'B'.repeat(32)+'_API_KEY'}},
    {roleId:builtin.characterId}, {voiceAssetId:'other-private-voice'}, {hostStateRoot:emptyRoot},
    {issuerPublicKey:generateKeyPairSync('ed25519').publicKey}
  ]) {
    const other = {...request,...override}, otherKey=lookupKey(other);
    if (otherKey !== key) writeFileSync(join(dir,otherKey+'.approval.json'),JSON.stringify(approval),{mode:0o600});
    const missing = await readVerifiedRoleVoice(other);
    assert.equal(missing, undefined);
    assert.throws(()=>flashVoicePayload([{...manual,voiceDurationSeconds:missing},builtinBinding]),{code:'REFERENCE_DURATION_UNVERIFIED'});
  }
  writeFileSync(join(dir,digest+'.json'),JSON.stringify({...receipt,measurement:{...measurement,durationSeconds:3}}),{mode:0o600});
  await assert.rejects(readVerifiedRoleVoice(request),{code:'BUNDLE_DIGEST_MISMATCH'});
  const extra = {kind:'audio',role:'reference_audio',url:'asset://qa-third-voice',durationSeconds:12.56};
  assert.throws(()=>flashVoicePayload(bindings,[{...extra,durationSeconds:12.561}]),{code:'API_PARAMETER_UNSUPPORTED'});
  assert.equal(flashVoicePayload(bindings,[extra]).content.filter(item=>item.type==='audio_url').length,3);
});

test('frozen reference WAV duration matches the sample count', async () => {
  const fitter = createMediaFitter({ ffmpeg: binary('ffmpeg'), ffprobe: binary('ffprobe') });
  const wav = fileURLToPath(new URL('../../dsh-character-settings/assets/builtin/audio/asset-20260224190656-7n7cg.wav', import.meta.url));
  const bytes = readFileSync(wav);
  let byteRate, dataBytes;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(offset + 4);
    const tag = bytes.toString('ascii', offset, offset + 4);
    if (tag === 'fmt ') byteRate = bytes.readUInt32LE(offset + 16);
    if (tag === 'data') dataBytes = size;
    offset += 8 + size + size % 2;
  }
  assert.ok(Math.abs(await fitter.referenceAudioDuration(wav) - dataBytes / byteRate) < 0.000001);
  await assert.rejects(fitter.referenceAudioDuration(fileURLToPath(import.meta.url)), { code: 'API_REFERENCE_FORMAT' });
});
