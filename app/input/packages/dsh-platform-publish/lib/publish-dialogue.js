// PB-01: continuation choices are structured. Whether the user accepted the
// page's visible preview comes from the confirm card they clicked (bound to the
// authority by the Host), never from the wording of a chat message.
const continuationScopes = new WeakMap();

/**
 * Host-only: attach the card-derived continuation scope to an authority object. `recoveryMessageId` names the explicit
 * user continuation under which an unfinished stage is attempted again; it identifies the attempt and confers no
 * authority.
 */
export function bindContinuationScope(authority, { acceptVisiblePreview = false, recoveryMessageId = null } = {}) {
  if (authority && typeof authority === 'object') continuationScopes.set(authority, Object.freeze({ acceptPreview: acceptVisiblePreview === true,
    recoveryMessageId: typeof recoveryMessageId === 'string' && recoveryMessageId ? recoveryMessageId : null }));
  return authority;
}

export function parsePublishContinuation(authority) {
  const scope = authority && typeof authority === 'object' ? continuationScopes.get(authority) : undefined;
  return { action: 'CONTINUE', acceptPreview: scope?.acceptPreview === true, recoveryMessageId: scope?.recoveryMessageId ?? null, requestedPlatforms: [], legacy: false };
}

export function assertPublishContinuationScope(authority, input) {
  // Scope is bound by the Host task/card and the publisher, not reparsed from prose.
  return { ...parsePublishContinuation(authority),
    action: input?.retireFailedUpload === true ? 'RETIRE_FAILED_UPLOAD' : input?.coverAction ?? 'CONTINUE' };
}
