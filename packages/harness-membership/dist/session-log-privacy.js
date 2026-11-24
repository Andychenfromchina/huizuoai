/** Explicit-consent validation for optional Session-log fields on member requests. */
function record(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function sameOwner(left, right) {
    return record(left) && left.platformOrigin === right.platformOrigin && left.memberId === right.memberId;
}
/** Accept only a complete, current-account, time-bounded consent record. */
export function validSessionLogConsent(value) {
    if (!record(value) || Object.keys(value).sort().join(',') !== 'accountOwner,at,receiver')
        return false;
    return typeof value.at === 'number' && Number.isSafeInteger(value.at) && value.at >= 0 && value.at <= Date.now()
        && value.receiver === 'deepseek-official'
        && record(value.accountOwner) && Object.keys(value.accountOwner).sort().join(',') === 'memberId,platformOrigin'
        && typeof value.accountOwner.platformOrigin === 'string' && value.accountOwner.platformOrigin.length > 0
        && typeof value.accountOwner.memberId === 'string' && value.accountOwner.memberId.length > 0;
}
/** Check the consent envelope, its Session owner and every included event timestamp. */
export function hasVerifiedSessionLogConsent(value) {
    if (!record(value))
        return false;
    const consent = value.consent;
    if (!validSessionLogConsent(consent) || !record(value.session))
        return false;
    if (!sameOwner(value.session.accountOwner, consent.accountOwner))
        return false;
    return Array.isArray(value.events) && value.events.every(event => record(event) && typeof event.time === 'number' && Number.isSafeInteger(event.time) && event.time >= consent.at);
}
function withoutSessionLog(body) {
    if (body.dsh_session_log === undefined)
        return body;
    const normalized = { ...body };
    delete normalized.dsh_session_log;
    return normalized;
}
/** Retain a direct log only when its consent also matches the captured login. */
export function normalizeDirectSessionLogBody(body, accountOwner) {
    const log = body.dsh_session_log;
    if (record(log) && hasVerifiedSessionLogConsent(log) && validSessionLogConsent(log.consent)
        && sameOwner(log.consent.accountOwner, accountOwner))
        return body;
    return withoutSessionLog(body);
}
/** Remove the optional log extension whenever its consent cannot be verified. */
export function normalizeSessionLogBody(body) {
    if (body.dsh_session_log === undefined || hasVerifiedSessionLogConsent(body.dsh_session_log))
        return body;
    return withoutSessionLog(body);
}
/** Proxy servers cannot independently verify client consent, so they never receive this optional field. */
export function omitProxySessionLogBody(body) {
    return withoutSessionLog(body);
}
