/** App policy for new Remote calls. The shared Host owner remains authoritative. */
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';

export const name = 'membership-gateway-admission';
export const inject = ['typertGateway'];
const identityEndpoints = new Set([
  'membership/getDisplay', 'membership/getOperation', 'membership/cancelOperation', 'membership/loginPassword', 'membership/refresh', 'membership/logout',
  'membership/getSavedLoginChoices', 'membership/loginSaved', 'membership/forgetSavedAccount',
]);
function rejected(reason) {
  return new RemoteError('membership/rejected', 'Membership operation unavailable.', { reason });
}
function safeCheck(check) {
  try { return check(); }
  catch (error) {
    throw rejected(error?.code === 'MEMBERSHIP_SESSION_CHANGED'
      ? 'MEMBERSHIP_SESSION_CHANGED' : 'MEMBERSHIP_LOGIN_REQUIRED');
  }
}
// These carry invalidation/catalog metadata only, never session contents or credential values.
const publicEvents = new Set([
  'commands/change', 'deepseek-account/session-expired', 'deepseek-account/model-sign-in-required',
  'credentials/reference-updated', 'credentials/record-updated', 'llm/adapters-updated',
  'membership-session/display-updated', 'permission-presets/catalog-changed',
  'plugin-manager/changed', 'settings/document-updated', 'schedule/changed',
]);
const operationEvents = new Set(['plugin-manager/install-log', 'plugin-manager/install-state']);
const sessionEvents = new Set([
  'api-session/added', 'api-session/removed', 'api-session/status', 'api-session/error', 'api-session/activity',
  'runReport/updated', 'agent-preset/selected', 'goal/activation-changed', 'approval/request', 'user-questions/request',
  'cordis/request-run', 'cordis/request-run-resolved', 'cordis/dynamic-package',
  'cordis/dynamic-retract', 'cordis/inspect-query', 'cordis/inspect-query-resolved',
]);

/** Register independently of owner presence; owner removal cannot remove the policy. */
export function apply(ctx) {
  let ownerRegistration = 0;
  ctx.on('internal/service', serviceName => {
    if (serviceName === 'membershipSession') ownerRegistration++;
  });
  function identity() {
    const implementation = ctx.reflect._getImpl('membershipSession');
    const value = implementation?.value, epoch = ownerRegistration;
    const owner = ctx.get('membershipSession');
    const generation = owner?.getSessionGeneration?.();
    return { owner, check() {
      if (epoch !== ownerRegistration || ctx.reflect._getImpl('membershipSession') !== implementation
        || implementation?.value !== value || owner?.getSessionGeneration?.() !== generation) {
        throw rejected('MEMBERSHIP_SESSION_CHANGED');
      }
    } };
  }
  ctx.effect(() => ctx.typertGateway.registerRemoteEventGuard({
    captureClient() { return identity().check; },
    captureEvent(event, source) {
      if (publicEvents.has(event)) return { public: true, assertCurrent() {} };
      const current = identity();
      if (typeof current.owner?.captureBusinessSession !== 'function') throw rejected('MEMBERSHIP_LOGIN_REQUIRED');
      const captured = safeCheck(() => current.owner.captureBusinessSession());
      let session, header;
      const originalReportSession = () => event !== 'runReport/updated'
        || (typeof session?.id === 'string' && ctx.get('sessions')?.get(session.id) === session);
      if (sessionEvents.has(event)) {
        session = source?.session ?? source;
        header = session?.header;
        if (!originalReportSession() || !header || !Object.hasOwn(header, 'accountOwner')
          || header.accountOwner?.platformOrigin !== captured.accountOwner.platformOrigin
          || header.accountOwner?.memberId !== captured.accountOwner.memberId) throw rejected('MEMBERSHIP_SESSION_CHANGED');
      } else if (!operationEvents.has(event) || source !== undefined) {
        throw rejected('MEMBERSHIP_SESSION_CHANGED');
      }
      return { public: false, assertCurrent() {
        current.check();
        safeCheck(() => captured.assertCurrent());
        if (session && (!originalReportSession() || (source?.session ?? source) !== session || session.header !== header
          || header.accountOwner?.platformOrigin !== captured.accountOwner.platformOrigin
          || header.accountOwner?.memberId !== captured.accountOwner.memberId)) {
          throw rejected('MEMBERSHIP_SESSION_CHANGED');
        }
      } };
    },
  }));
  ctx.effect(() => ctx.typertGateway.registerInvocationGuard(endpoint => {
    if (identityEndpoints.has(endpoint)) return () => {};
    const implementation = ctx.reflect._getImpl('membershipSession');
    const ownerValue = implementation?.value, registration = ownerRegistration;
    const owner = ctx.get('membershipSession');
    if (!implementation || typeof owner?.captureBusinessSession !== 'function') throw rejected('MEMBERSHIP_LOGIN_REQUIRED');
    const capture = () => {
      if (registration !== ownerRegistration || ctx.reflect._getImpl('membershipSession') !== implementation
        || implementation.value !== ownerValue) throw rejected('MEMBERSHIP_SESSION_CHANGED');
      const captured = safeCheck(() => owner.captureBusinessSession());
      return () => {
        if (registration !== ownerRegistration || ctx.reflect._getImpl('membershipSession') !== implementation
          || implementation.value !== ownerValue) throw rejected('MEMBERSHIP_SESSION_CHANGED');
        safeCheck(() => captured.assertCurrent());
      };
    };
    if (typeof owner.ensureAuthenticated !== 'function' || owner.getSession?.()) return capture();
    return owner.ensureAuthenticated().then(capture, error => {
      throw rejected(error?.code === 'MEMBERSHIP_SESSION_CHANGED' ? 'MEMBERSHIP_SESSION_CHANGED' : 'MEMBERSHIP_LOGIN_REQUIRED');
    });
  }));
}
