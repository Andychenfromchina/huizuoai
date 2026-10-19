/** Host persistence policy; identity stays in the shared membership session owner. */
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';

export const name = 'membership-session-persistence-admission';
export const inject = ['sessionPersistence'];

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

/** Register even without an owner; removal never makes persistence permissive. */
export function apply(ctx) {
  let ownerRegistration = 0;
  ctx.on('internal/service', (serviceName) => {
    if (serviceName === 'membershipSession') ownerRegistration++;
  });
  ctx.effect(() => ctx.sessionPersistence.registerAdmissionPolicy(() => {
    const implementation = ctx.reflect._getImpl('membershipSession');
    const ownerValue = implementation?.value;
    const owner = ctx.get('membershipSession');
    if (!implementation || typeof owner?.captureBusinessSession !== 'function') throw rejected('MEMBERSHIP_LOGIN_REQUIRED');
    const registration = ownerRegistration;
    const captured = safeCheck(() => owner.captureBusinessSession());
    return Object.freeze({
      accountOwner: captured.accountOwner,
      assertCurrent() {
        if (registration !== ownerRegistration || ctx.reflect._getImpl('membershipSession') !== implementation
          || implementation.value !== ownerValue) {
          throw rejected('MEMBERSHIP_SESSION_CHANGED');
        }
        safeCheck(() => captured.assertCurrent());
      },
    });
  }));
}
