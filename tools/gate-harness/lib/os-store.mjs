// Login fixture: the App's native secure-store helper, as seen by the Host on its FD-4 channel.
// Electron relays FD 4 to BaishangMembershipStore (Keychain). The harness answers instead,
// from a JSON file in the run root, so a restart (gate G4) finds the same member and keys.
//
// Wire format (baishang-entry/app/membership-native-channel.mjs): newline-delimited JSON.
//   Host -> helper   {"id":N,"request":R}
//   helper -> Host   {"id":N,"reply":{"exitCode":0|1,"stdout":"<JSON string>"}}
// R is a membership-store request ({op:'read'} | {op:'cas',expectedBase64,nextBase64}) or a
// credential request ({op:'credential',action:'capabilities'|'read'|'queryWrite'|'writeOnce',...}).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

export const PLATFORM_ORIGIN = 'https://bot8.ssslemon.com';

/** The grant record the App stores for a logged-in member (membership-os-store.mjs decode()). */
export function grantBase64(accessToken) {
  return Buffer.from(JSON.stringify({ kind: 'grant', payload: { origin: PLATFORM_ORIGIN, accessToken } })).toString('base64');
}

export function createOsStore(file, { accessToken = null } = {}) {
  let state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { membership: accessToken ? grantBase64(accessToken) : null, credentials: {}, writes: {} };
  const save = () => writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 });
  save();
  const log = [];
  const ok = (value) => ({ exitCode: 0, stdout: JSON.stringify({ ok: true, ...value }) });
  const credKey = (r) => `${r.accountOwner.memberId}|${r.ref}`;

  function answer(request) {
    log.push({ at: new Date().toISOString(), op: request?.op, action: request?.action ?? null, ref: request?.ref ?? null });
    if (request?.op === 'read') return state.membership ? ok({ status: 'found', valueBase64: state.membership }) : ok({ status: 'missing' });
    if (request?.op === 'cas') {
      if ((state.membership ?? null) !== (request.expectedBase64 ?? null)) {
        return { exitCode: 1, stdout: JSON.stringify({ ok: false, code: 'CONFLICT', commit: 'not_attempted' }) };
      }
      const unchanged = request.expectedBase64 === request.nextBase64;
      state.membership = request.nextBase64 ?? null; save();
      return ok({ status: unchanged ? 'unchanged' : 'committed', commit: 'confirmed' });
    }
    if (request?.op === 'credential') {
      if (request.action === 'capabilities') return ok({ status: 'available', version: 1 });
      const k = credKey(request);
      if (request.action === 'read') {
        const value = state.credentials[k];
        return value ? ok({ status: 'found', accountOwner: request.accountOwner, ref: request.ref, valueBase64: value }) : ok({ status: 'missing' });
      }
      const receipt = (status) => ok({ accountOwner: request.accountOwner, ref: request.ref, operationId: request.operationId, status });
      if (request.action === 'queryWrite') return receipt(state.writes[`${k}|${request.operationId}`] ? 'confirmed' : 'not-attempted');
      if (request.action === 'writeOnce') {
        state.credentials[k] = request.valueBase64; state.writes[`${k}|${request.operationId}`] = true; save();
        return receipt('confirmed');
      }
    }
    return { exitCode: 1, stdout: JSON.stringify({ ok: false, code: 'INVALID_REQUEST', commit: 'not_attempted' }) };
  }

  /** Attach to the Host's FD-4 stream (child.stdio[4]). */
  function attach(stream) {
    let buffer = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        if (!line.trim()) continue;
        let frame;
        try { frame = JSON.parse(line); } catch { log.push({ at: new Date().toISOString(), op: 'MALFORMED' }); continue; }
        stream.write(JSON.stringify({ id: frame.id, reply: answer(frame.request) }) + '\n');
      }
    });
    stream.on('error', () => {});
  }

  return {
    attach, answer, log,
    /** Put a provider key into the store, as the App does when the member saves it. */
    putCredential(accountOwner, ref, value) { state.credentials[`${accountOwner.memberId}|${ref}`] = Buffer.from(value).toString('base64'); save(); },
    /** Record that the helper confirmed this write operation (queryWrite answers `confirmed`). */
    markWritten(accountOwner, ref, operationId) { state.writes[`${accountOwner.memberId}|${ref}|${operationId}`] = true; save(); },
    signOut() { state.membership = null; save(); },
  };
}
