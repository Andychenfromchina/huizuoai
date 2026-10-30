// Chat E, R69: the real r6 createGenerationPreparer (dsh-ark-generation/lib/prepare.js) with fake Host services.
// No provider, no network, no member data: the workspace is a temp folder and every role/binding is synthetic.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { lib, loadFitter, ffmpegPin } from './r69-media-source.mjs';
const h = v => createHash('sha256').update(v).digest('hex');
export const MODEL_20 = 'doubao-seedance-2-0-260128', MODEL_25 = 'doubao-seedance-2-5-260628';
export const providerBinding = (model = MODEL_20) => ({ schemaVersion: 1, configId: '11111111-1111-4111-8111-111111111111', revision: '22222222-2222-4222-8222-222222222222',
  kind: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model, endpointId: null, credentialRef: 'BAISHANG_VIDEO_' + 'A'.repeat(32) + '_API_KEY' });
export const ARK_PERSON = 'person-dachen', ARK_VOICE = 'voice-dachen', CATALOG = 'c'.repeat(64);
/** 大陈 bound to an Ark person asset (asset://, provider-hosted) unless roleImage gives a local portrait. */
export function roleStatus({ roleImage } = {}) {
  return { character_id: 'role-dachen', character_name: '大陈', catalog_revision: CATALOG, credential_configured: true,
    image: roleImage ? { kind: 'local_reference_image', reference_sha256: h(roleImage.bytes) } : { kind: 'ark_person', reference_sha256: h(ARK_PERSON) },
    voice: { kind: 'ark_video_voice', reference_sha256: h(ARK_VOICE) } };
}
export async function makePreparer({ model = MODEL_20, roleImage, roleImageServed, servedRoleId = 'role-dachen', withFitter = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'r69-e-prep-')); let n = 0;
  const runs = { allocate() { const p = join(root, 'run-' + (++n)); mkdirSync(p); return p; }, finish() {} };
  const fit = withFitter ? await loadFitter() : null, pin = ffmpegPin();
  const calls = { characterImageReads: 0 };
  const service = (await import(lib('prepare.js'))).createGenerationPreparer({
    workspaceRoot: root, runs, selectProvider: async () => providerBinding(model),
    readCharacterBinding: async () => roleStatus({ roleImage }),
    // R69 (DESIGN.md §2.4): the Host hands the selected role's own portrait bytes to the plan, which fits a copy.
    // → the role the Host resolved (id + catalog revision) and that role's own file; the plan checks both against the status.
    readCharacterReferenceImage: async () => { calls.characterImageReads++; const r = roleImageServed ?? roleImage; return r ? { roleId: servedRoleId, catalogRevision: CATALOG, sha256: h(r.bytes), mimeType: r.mimeType, size: r.bytes.length, bytes: Buffer.from(r.bytes) } : null; },
    readCharacterDirectory: async () => ({ config: { characters: [{ id: 'role-dachen', name: '大陈' }] } }),
    readOwner: () => ({ ownerId: 'a'.repeat(64) }), readContracts: async () => undefined,
    savePreparation: async () => ({ durableJobId: 'job-1', revision: 1 }), loadPreparation: async () => null,
    ...(fit && pin ? { fitMedia: fit.createMediaFitter({ ffmpeg: pin }) } : {}),
  });
  const write = (name, bytes) => { writeFileSync(join(root, name), bytes); return name; };
  async function prepare({ references = [], duration = 5, text = `用大陈生成${duration}秒视频`, settings = {} } = {}) {
    const result = await service.prepare({ taskId: 'task-1', version: 'V1', characterNames: ['大陈'], settings: { duration_seconds: duration, ...settings }, references },
      { readHuman: () => ({ sessionId: 'session-r69', humanMessageId: 'human-1', contentSha256: 'f'.repeat(64), rawText: text }) });
    const job = JSON.parse(readFileSync(join(root, result.job_path), 'utf8'));
    const freeze = join(root, result.job_path, '..');
    return { result, job, freeze, prompt: readFileSync(join(freeze, 'prompt.txt'), 'utf8'), locked: readFileSync(join(freeze, 'locked-dialogue.v2.json')) };
  }
  return { root, write, prepare, calls, fitterLoaded: Boolean(fit), ffmpeg: pin };
}
export const bindingsFor = () => [{ characterId: 'role-dachen', characterName: '大陈', catalogRevision: CATALOG, personAssetId: ARK_PERSON, voiceAssetId: ARK_VOICE }];
