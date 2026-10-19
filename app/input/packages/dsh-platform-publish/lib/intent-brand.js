// PB-01: only the Host's confirm-card gate can mark an authority object as
// verified. The mark lives in this module's WeakMap (never on the object, never
// serializable), carries what the user approved, and is checked by the publisher.
const verified = new WeakMap();

export function brandVerifiedAuthority(authority, approval) {
  if (!authority || typeof authority !== 'object') throw new TypeError('authority must be an object');
  verified.set(authority, Object.freeze({ ...approval }));
  return authority;
}

export function verifiedApprovalOf(authority) {
  return authority && typeof authority === 'object' ? verified.get(authority) ?? null : null;
}
