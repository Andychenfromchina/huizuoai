import { MembershipApiError } from './index.js';
export const MEMBER_LEDGER_CONTRACT_VERSION = '2026-09-23.member-ledger.1';
const ledgerTypes = ['topup', 'manual_topup', 'realtime_debit', 'freeze', 'freeze_release', 'official_reconciliation_charge', 'official_reconciliation_refund', 'refund', 'void', 'other'];
function invalid() { throw new MembershipApiError('MEMBERSHIP_READ_CONTRACT_INVALID', 502); }
function parseResponse(raw, parse, onParseError) {
    try {
        return parse(raw);
    }
    catch (error) {
        try {
            onParseError?.(error, raw);
        }
        catch { /* Diagnostics cannot replace the original failure. */ }
        throw error;
    }
}
function string(value) { return typeof value === 'string' ? value : invalid(); }
function boolean(value) { return typeof value === 'boolean' ? value : invalid(); }
function object(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : invalid();
}
function oneOf(...values) {
    return (value) => values.includes(value) ? value : invalid();
}
function nullable(parse) { return (value) => value === null ? null : parse(value); }
function optional(parse) {
    return (value) => value === undefined ? undefined : parse(value);
}
function matches(pattern) { return (value) => pattern.test(string(value)) ? value : invalid(); }
const uuid = matches(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
const money = matches(/^-?\d+(?:\.\d{1,9})?$/);
const unsignedMoney = matches(/^\d+(?:\.\d{1,9})?$/);
const rate = matches(/^\d+$/);
function iso(value) {
    const text = string(value), time = Date.parse(text);
    return Number.isFinite(time) && new Date(time).toISOString() === text ? text : invalid();
}
function day(value) {
    const text = string(value), time = Date.parse(`${text}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === text ? text : invalid();
}
function counter(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}
function multiplier(value) {
    const text = string(value), trimmed = text.trim();
    if (!/^\d+(?:\.\d{1,4})?$/.test(trimmed))
        return invalid();
    const [whole, fraction = ''] = trimmed.split('.');
    const scaled = BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'));
    return scaled > 0n && scaled <= 1000000n ? text : invalid();
}
// Each map is the wire whitelist; extra server fields never cross this boundary.
function project(value, fields) {
    const source = object(value), result = {};
    for (const [key, parse] of Object.entries(fields)) {
        const parsed = parse(source[key]);
        if (parsed !== undefined)
            result[key] = parsed;
    }
    return Object.freeze(result);
}
function parseItem(value) {
    const item = project(value, {
        id: uuid, type: oneOf(...ledgerTypes), kind: string, description: string,
        amountCny: money, direction: oneOf('credit', 'debit', 'zero'), balanceAfterCny: nullable(money),
        balanceAfterSource: oneOf('recorded', 'unknown'), status: oneOf('completed', 'pending'),
        occurredAt: iso, timezone: oneOf('Asia/Shanghai'), referenceNo: nullable(string),
        authorizationId: nullable(uuid), requestId: nullable(uuid), usageEventId: nullable(uuid),
        parentTaskId: oneOf(null), parentTaskSource: oneOf('not_recorded'),
        associationStatus: oneOf('matched', 'conflict', 'unknown', 'not_applicable'),
        settlementStatus: oneOf('finalized', 'pending', 'unknown', 'not_applicable'), chargedCny: nullable(unsignedMoney),
    });
    const direction = /^-?0+(?:\.0+)?$/.test(item.amountCny) ? 'zero' : item.amountCny.startsWith('-') ? 'debit' : 'credit';
    if (item.direction !== direction || (item.balanceAfterCny === null) !== (item.balanceAfterSource === 'unknown')
        || (item.associationStatus === 'conflict' && item.requestId !== null)
        || (item.chargedCny !== null && item.usageEventId === null)
        || (item.settlementStatus === 'finalized') !== (item.usageEventId !== null))
        invalid();
    return item;
}
function parseRequest(value) {
    return project(value, {
        authorizationId: uuid, requestId: nullable(uuid), parentTaskId: oneOf(null), parentTaskSource: oneOf('not_recorded'),
        model: string, provider: string, usageAuthority: oneOf('client_reported', 'server_proxy', 'unknown'), status: string,
        createdAt: nullable(iso), sendingAt: nullable(iso), usageReceivedAt: nullable(iso), settledAt: nullable(iso), expiresAt: nullable(iso),
    });
}
function parseUsage(value) {
    const usage = project(value, {
        source: oneOf('usage_event', 'trusted_receipt'), eventId: nullable(uuid), requestId: nullable(uuid),
        counters: (v) => project(v, { prompt_tokens: nullable(counter), completion_tokens: nullable(counter),
            prompt_cache_hit_tokens: nullable(counter), prompt_cache_miss_tokens: nullable(counter) }),
        occurredAt: nullable(iso), settlementStatus: oneOf('finalized', 'pending'), reason: nullable(string),
    });
    if (usage.source === 'usage_event' ? usage.eventId === null || usage.settlementStatus !== 'finalized'
        : usage.eventId !== null || usage.settlementStatus !== 'pending')
        invalid();
    return usage;
}
function parsePricing(value) {
    return project(value, {
        source: oneOf('stored_authorization_snapshot'), provenance: oneOf('original_or_legacy_backfill'),
        pricingVersion: nullable(string), multiplier: nullable(multiplier), currency: nullable(string), unit: nullable(string),
        snapshotHash: nullable(matches(/^[a-f0-9]{64}$/)), pricingAt: nullable(iso),
        rates: (v) => project(v, { inputCacheHitNanoyuanPerMillion: nullable(rate), inputCacheMissNanoyuanPerMillion: nullable(rate), outputNanoyuanPerMillion: nullable(rate) }),
    });
}
function parseDetail(value, id) {
    const detail = project(value, {
        contractVersion: oneOf(MEMBER_LEDGER_CONTRACT_VERSION), item: parseItem,
        request: nullable(parseRequest), usage: nullable(parseUsage), usageUnavailableReason: oneOf('not_recorded', 'invalid_receipt', null),
        pricing: nullable(parsePricing), reconciliation: nullable((v) => project(v, {
            id: uuid, usageDate: nullable(day), currentStatus: nullable(string), scope: oneOf('cumulative_current_record'),
        })),
    });
    const { item, request, usage, pricing } = detail;
    if (item.id.toLowerCase() !== id.toLowerCase() || (usage === null) !== (detail.usageUnavailableReason !== null)
        || (request === null) !== (item.authorizationId === null)
        || (request !== null && request.authorizationId !== item.authorizationId)
        || (usage?.source === 'usage_event' && usage.eventId !== item.usageEventId)
        || (item.usageEventId !== null && usage?.source !== 'usage_event')
        || (usage !== null && (usage.settlementStatus === 'finalized') !== (item.settlementStatus === 'finalized'))
        || (usage?.source === 'trusted_receipt' && (!request || usage.requestId !== request.requestId))
        || (pricing !== null && request === null)
        || (item.associationStatus === 'conflict' && pricing !== null))
        invalid();
    // Conflict rows intentionally retain two distinct recorded request IDs in the detail.
    if (item.associationStatus !== 'conflict') {
        for (const recorded of [request?.requestId, usage?.requestId]) {
            if (recorded != null && item.requestId !== recorded)
                invalid();
        }
    }
    return detail;
}
function parseCursor(value) {
    const text = string(value);
    return text.length > 0 && text.length <= 512 ? text : invalid();
}
function parsePage(value, limit) {
    const page = project(value, {
        contractVersion: oneOf(MEMBER_LEDGER_CONTRACT_VERSION),
        items: (v) => {
            if (!Array.isArray(v) || v.length > limit)
                return invalid();
            const items = v.map(parseItem);
            if (new Set(items.map(item => item.id)).size !== items.length)
                invalid();
            return Object.freeze(items);
        }, nextCursor: nullable(parseCursor), hasMore: boolean,
    });
    if (page.hasMore !== (page.nextCursor !== null) || (page.hasMore && page.items.length === 0))
        invalid();
    return page;
}
function parseNotifications(value) {
    return project(value, {
        contractVersion: oneOf('1.0'),
        notifications: (v) => {
            if (!Array.isArray(v) || v.length > 20)
                return invalid();
            const items = v.map(entry => project(entry, {
                id: uuid, code: string, type: string,
                payload: (payload) => project(payload, {
                    action: oneOf('top_up'), scope: optional(oneOf('account', 'request')), message: string, reason: string,
                    availableCnyAtStop: optional(money), requiredCny: optional(unsignedMoney), availableCnyAtRequest: optional(money),
                    model: optional(string),
                }), createdAt: iso, acknowledgedAt: nullable(iso), resolvedAt: oneOf(null),
            }));
            if (new Set(items.map(item => item.id)).size !== items.length)
                invalid();
            return Object.freeze(items);
        },
    });
}
function normalizeQuery(query) {
    try {
        object(query);
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        const start = new Date(`${today}T00:00:00Z`);
        start.setUTCDate(start.getUTCDate() - 29);
        const type = oneOf('all', ...ledgerTypes)(query.type ?? 'all');
        const status = oneOf('all', 'completed', 'pending')(query.status ?? 'all');
        const from = day(query.from ?? start.toISOString().slice(0, 10)), to = day(query.to ?? today);
        const limit = query.limit ?? 20;
        if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || from > to)
            invalid();
        return Object.freeze({ type, status, limit: Math.min(50, Math.max(1, limit)), from, to });
    }
    catch {
        throw new MembershipApiError('MEMBERSHIP_LEDGER_QUERY_INVALID', 400);
    }
}
/** Internal constructor: the MembershipClient supplies a session-bound GET closure. */
export function createMemberReadonlyReader(memberId, query, read, onParseError) {
    const filters = normalizeQuery(query);
    return Object.freeze({
        memberId, filters,
        async ledgerPage(cursor, options = {}) {
            if (cursor !== undefined) {
                try {
                    parseCursor(cursor);
                }
                catch {
                    throw new MembershipApiError('MEMBERSHIP_LEDGER_CURSOR_INVALID', 400);
                }
            }
            const params = new URLSearchParams({ view: 'page', ...filters, limit: String(filters.limit) });
            if (cursor !== undefined)
                params.set('cursor', cursor);
            const page = parseResponse(await read(`/v1/ledger?${params}`, options.signal), raw => parsePage(raw, filters.limit), onParseError);
            return page;
        },
        async ledgerDetail(id, options = {}) {
            try {
                uuid(id);
            }
            catch {
                throw new MembershipApiError('MEMBERSHIP_LEDGER_ID_INVALID', 400);
            }
            return parseResponse(await read(`/v1/ledger/${encodeURIComponent(id)}`, options.signal), raw => parseDetail(raw, id), onParseError);
        },
        async notifications(options = {}) {
            return parseResponse(await read('/v1/harness/notifications', options.signal), parseNotifications, onParseError);
        },
    });
}
export function createRequestLedgerReadonlyReader(memberId, requestId, options, read, onParseError) {
    let canonicalRequestId;
    try {
        canonicalRequestId = uuid(requestId).toLowerCase();
    }
    catch {
        throw new MembershipApiError('MEMBERSHIP_LEDGER_REQUEST_ID_INVALID', 400);
    }
    let limit;
    try {
        const input = object(options);
        if (Object.keys(input).some(key => key !== 'limit'))
            invalid();
        limit = input.limit === undefined ? 20 : counter(input.limit);
        limit = Math.min(50, Math.max(1, limit));
    }
    catch {
        throw new MembershipApiError('MEMBERSHIP_LEDGER_QUERY_INVALID', 400);
    }
    return Object.freeze({
        memberId, requestId: canonicalRequestId, limit,
        async ledgerPage(cursor, options = {}) {
            if (cursor !== undefined) {
                try {
                    parseCursor(cursor);
                }
                catch {
                    throw new MembershipApiError('MEMBERSHIP_LEDGER_CURSOR_INVALID', 400);
                }
            }
            const params = new URLSearchParams({ requestId: canonicalRequestId, limit: String(limit) });
            if (cursor !== undefined)
                params.set('cursor', cursor);
            return parseResponse(await read(`/v1/ledger?${params}`, options.signal), (raw) => {
                const page = parsePage(raw, limit);
                // Conflicting rows intentionally hide the two recorded IDs; detail retains those facts.
                if (page.items.some(item => item.associationStatus !== 'conflict' && item.requestId?.toLowerCase() !== canonicalRequestId))
                    invalid();
                return page;
            }, onParseError);
        },
    });
}
