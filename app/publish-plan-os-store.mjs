/** Host-only PLAN signing/revocation storage over the existing authenticated native pipe. */
const ORIGIN = 'https://bot8.ssslemon.com';
const intentId = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const fields = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const owner = value => fields(value, ['platformOrigin', 'memberId']) && value.platformOrigin === ORIGIN
  && typeof value.memberId === 'string' && value.memberId.length > 0 && Buffer.byteLength(value.memberId) <= 256
  && !/[\u0000-\u001f\u007f]/.test(value.memberId);
const original = value => value?.[Symbol.for('cordis.original')] ?? value;
const failure = (code, commit = 'not_attempted') => Object.assign(new Error(code), { code, commit });

export function publishPlanRequestFields(value) {
  if (!value || value.op !== 'publish-plan' || !owner(value.accountOwner)) return false;
  return value.action === 'key' ? fields(value, ['op', 'action', 'accountOwner'])
    : ['status', 'revoke'].includes(value.action) && intentId(value.intentId)
      && typeof value.keySha256 === 'string' && /^[0-9a-f]{64}$/.test(value.keySha256)
      && fields(value, ['op', 'action', 'accountOwner', 'intentId', 'keySha256']);
}

export function createPublishPlanOSStore(ctx, exchange) {
  let closed = false;
  const service = Object.freeze({ read: () => call('key'), isRevoked: (id, pin) => call('status', id, pin), revoke: (id, pin) => call('revoke', id, pin) });
  async function call(action, id, pin) {
    const membership = ctx.get('membershipSession');
    const member = membership?.captureBusinessSession?.();
    if (!owner(member?.accountOwner) || typeof member.assertCurrent !== 'function') throw failure('PUBLISH_PLAN_OWNER_UNAVAILABLE');
    const accountOwner = Object.freeze({ ...member.accountOwner });
    const request = { op: 'publish-plan', action, accountOwner, ...(id === undefined ? {} : { intentId: id, keySha256: pin }) };
    if (!publishPlanRequestFields(request)) throw failure('PUBLISH_PLAN_REQUEST_INVALID');
    const check = () => {
      if (closed || original(ctx.get('membershipSession')) !== original(membership)
        || original(ctx.get('publishPlanSecrets')) !== service) throw failure('PUBLISH_PLAN_OWNER_CHANGED');
      member.assertCurrent();
    };
    check();
    let reply;
    try { reply = await exchange(request, check); }
    catch { check(); throw failure('PUBLISH_PLAN_STORE_UNCONFIRMED', action === 'status' ? 'not_attempted' : 'unknown'); }
    check();
    if (!fields(reply, ['exitCode', 'stdout']) || ![0, 1].includes(reply.exitCode)
      || typeof reply.stdout !== 'string' || Buffer.byteLength(reply.stdout) > 4096) throw failure('PUBLISH_PLAN_STORE_PROTOCOL', 'unknown');
    let result;
    try { result = JSON.parse(reply.stdout); } catch { throw failure('PUBLISH_PLAN_STORE_PROTOCOL', 'unknown'); }
    if (!result || result.ok !== true || reply.exitCode !== 0) throw failure('PUBLISH_PLAN_STORE_UNCONFIRMED', action === 'status' ? 'not_attempted' : 'unknown');
    if (action === 'key') {
      if (!fields(result, ['ok', 'keyBase64']) || typeof result.keyBase64 !== 'string') throw failure('PUBLISH_PLAN_STORE_PROTOCOL', 'unknown');
      const bytes = Buffer.from(result.keyBase64, 'base64');
      if (bytes.length !== 32 || bytes.toString('base64') !== result.keyBase64) throw failure('PUBLISH_PLAN_STORE_PROTOCOL', 'unknown');
      return bytes;
    }
    if (!fields(result, ['ok', 'revoked']) || typeof result.revoked !== 'boolean'
      || (action === 'revoke' && !result.revoked)) throw failure('PUBLISH_PLAN_STORE_PROTOCOL', 'unknown');
    return result.revoked;
  }
  return Object.freeze({ service, dispose() { closed = true; } });
}
