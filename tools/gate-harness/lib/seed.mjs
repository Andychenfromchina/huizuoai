// Seed a fresh profile through the Host's own routes, the way the member would in the UI:
// an Ark provider configuration with its key, and the roles. Nothing is written into Host
// files directly, so the Host's own validation runs on every value.
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync, copyFileSync, constants } from 'node:fs';
import { join, basename } from 'node:path';
import { PLATFORM_ORIGIN } from './os-store.mjs';
import { MEMBER, ARK_KEY } from './mock-server.mjs';

export const OWNER = Object.freeze({ platformOrigin: PLATFORM_ORIGIN, memberId: MEMBER.id });
export const ARK_MODEL = 'doubao-seedance-2-5-260628';

async function ok(promise, what) {
  const r = await promise;
  if (r.status !== 200 || r.body?.ok !== true) throw Object.assign(new Error(`SEED_FAILED ${what}: ${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 300)}`), { code: 'SEED_FAILED' });
  return r.body;
}

/** Create, key and activate one Ark configuration, then make it the default. */
export async function seedArkProvider(client, store, { name = '测试方舟', model = ARK_MODEL } = {}) {
  const route = '/api/baishang/video-providers';
  let catalog = await ok(client.route(route), 'read providers');
  const operationId = `harness-${randomUUID()}`;
  const created = await ok(client.route(route, { method: 'POST', body: { action: 'create', expectedRevision: catalog.revision, operationId, name, kind: 'volcengine-ark', model } }), 'create provider');
  // The member types the key; the App's helper stores it (writeOnce). The fixture stores it the same way.
  store.putCredential(OWNER, created.pending.credentialRef, ARK_KEY);
  store.markWritten(OWNER, created.pending.credentialRef, operationId);
  const activated = await ok(client.route(route, { method: 'POST', body: { action: 'activate', expectedRevision: created.revision, operationId } }), 'activate provider');
  catalog = await ok(client.route(route), 'read providers');
  await ok(client.route(route, { method: 'POST', body: { action: 'set-default', expectedRevision: catalog.revision, id: created.pending.configId } }), 'default provider');
  return { configId: created.pending.configId, credentialRef: created.pending.credentialRef, revision: activated.revision };
}

/** Roles as the owner keeps them: 大陈 and 苏菲 (alias 助理苏菲). `provider` omitted = 人设-only roles (A4). */
export async function seedRoles(client, { provider = null, roles = defaultRoles() } = {}) {
  const route = '/api/baishang/characters';
  let current = await ok(client.route(route), 'read roles');
  const ids = {};
  for (const role of roles) {
    const character = { name: role.name, description: role.description, ...(role.aliases ? { aliases: role.aliases } : {}),
      ...(provider && role.arkPersonId ? { arkPersonId: role.arkPersonId, arkVoiceId: role.arkVoiceId, arkProviderConfigId: provider.configId, arkProviderCredentialRef: provider.credentialRef } : {}) };
    const result = await ok(client.route(route, { method: 'POST', body: { action: 'createCharacter', expectedRevision: current.revision, character } }), `create role ${role.name}`);
    ids[role.name] = result.changedId;
    current = await ok(client.route(route), 'read roles');
  }
  return ids;
}
export function defaultRoles() {
  return [
    // The 人设 chat E's fixture speech assumes (FIXTURES.md): about 70% of its lines are on it.
    { name: '大陈', description: '讲 AI 新媒体员工与企业内容增长的创业者；剪辑保留讲解重点和结论，删掉口误、停顿和无关闲聊。', arkPersonId: 'harness-person-dachen', arkVoiceId: 'harness-voice-dachen' },
    { name: '苏菲', aliases: ['助理苏菲'], description: '大陈的助理，提问清楚，帮观众追问关键点。', arkPersonId: 'harness-person-sophie', arkVoiceId: 'harness-voice-sophie' },
  ];
}

/** Put the media fixture into the default materials root (<workspace>/materials/<folder>).
 * Copy-on-write clones (APFS clonefile; instant, no extra space) so a run can never change the
 * fixture; a plain copy where the file system has no clones. Never a hard link or symlink. */
export function placeMaterials(workspaceRoot, folder, files) {
  const dir = join(workspaceRoot, 'materials', folder);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const placed = [];
  for (const file of files) {
    const to = join(dir, basename(file));
    if (!existsSync(to)) {
      copyFileSync(file, to, constants.COPYFILE_FICLONE);
    }
    placed.push(to);
  }
  return placed;
}
