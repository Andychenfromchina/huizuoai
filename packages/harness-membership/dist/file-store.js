import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { MembershipApiError } from './index.js';
const fileMembershipBindings = new WeakMap();
/** Read-only admission proof; only this module's FileMembershipStore can register. */
export function isFileMembershipBinding(requestStore, usageOutbox, receipts) {
    const binding = fileMembershipBindings.get(receipts);
    return binding?.requestStore === requestStore && binding?.usageOutbox === usageOutbox
        && requestStore.usageReceipts === receipts;
}
/**
 * Node/Host-only adapter. Create one owner per protected directory, not in the
 * renderer or multiple Host processes. Tokens and provider keys are not stored.
 * Every mutation is fsynced to a mode-0600 file and atomically renamed; parse or
 * I/O failures propagate, never reset the only accounting evidence to empty.
 */
export class FileMembershipStore {
    directory;
    tail = Promise.resolve();
    file;
    receiptCapability;
    directoriesSynced = false;
    oneQuestionArmAttempted = false;
    oneQuestionAdmitAttempted = false;
    oneQuestionConsumeAttempted = false;
    oneQuestionArmed = false;
    oneQuestionAdmitted = false;
    constructor(directory) {
        this.directory = directory;
        this.directory = resolve(directory);
        this.file = join(this.directory, 'membership-recovery.json');
        this.receiptCapability = this.requestStore.usageReceipts;
        fileMembershipBindings.set(this.receiptCapability, { requestStore: this.requestStore, usageOutbox: this.usageOutbox });
    }
    // Trusted composition only: never pass this capability to renderer/login code.
    // One original FileStore owner is required, as for the recovery queue itself.
    // Latches are spent before any await; a failed/uncertain write is not retryable.
    oneQuestionAllowance = Object.freeze({
        arm: async (binding) => {
            if (this.oneQuestionArmAttempted)
                allowanceError('USED');
            this.oneQuestionArmAttempted = true;
            const captured = structuredClone(binding);
            validateAllowanceBinding(captured);
            await this.change((data) => {
                // Even an unknown or malformed old slot is evidence, never free capacity.
                if (Object.hasOwn(data, 'oneQuestionAllowance'))
                    allowanceError('USED');
                data.oneQuestionAllowance = { version: 1, binding: captured };
            });
            this.oneQuestionArmed = true;
        },
        admit: async (binding, admission) => {
            if (this.oneQuestionAdmitAttempted)
                allowanceError('USED');
            this.oneQuestionAdmitAttempted = true;
            if (!this.oneQuestionArmed)
                allowanceError('UNAVAILABLE');
            const capturedBinding = structuredClone(binding), capturedAdmission = structuredClone(admission);
            validateAllowanceBinding(capturedBinding);
            validateAllowanceAdmission(capturedAdmission);
            await this.change((data) => {
                const slot = allowanceSlot(data);
                if (!slot || !isDeepStrictEqual(slot.binding, capturedBinding))
                    allowanceError('CONFLICT');
                if (slot.admission !== undefined || slot.consumption !== undefined)
                    allowanceError('USED');
                data.oneQuestionAllowance = { ...slot, admission: capturedAdmission };
            });
            this.oneQuestionAdmitted = true;
        },
        consume: async (binding, admission, turn) => {
            if (this.oneQuestionConsumeAttempted)
                allowanceError('USED');
            this.oneQuestionConsumeAttempted = true;
            if (!this.oneQuestionArmed || !this.oneQuestionAdmitted)
                allowanceError('UNAVAILABLE');
            const capturedBinding = structuredClone(binding), capturedAdmission = structuredClone(admission), capturedTurn = structuredClone(turn);
            validateAllowanceBinding(capturedBinding);
            validateAllowanceAdmission(capturedAdmission);
            validateAllowanceTurn(capturedTurn);
            await this.change((data) => {
                const slot = allowanceSlot(data);
                if (!slot || !isDeepStrictEqual(slot.binding, capturedBinding)
                    || !isDeepStrictEqual(slot.admission, capturedAdmission)
                    || capturedTurn.sessionId !== slot.binding.sessionId)
                    allowanceError('CONFLICT');
                if (slot.consumption !== undefined)
                    allowanceError('USED');
                data.oneQuestionAllowance = { ...slot, consumption: capturedTurn };
            });
        },
        read: () => this.read(data => structuredClone(allowanceSlot(data))),
    });
    requestStore = {
        list: () => this.read(data => structuredClone(Object.values(data.requests))),
        save: state => this.change((data) => {
            data.requests[state.requestId] = mergeRequest(data.requests[state.requestId], structuredClone(state));
        }),
        load: requestId => this.read(data => Object.hasOwn(data.requests, requestId) ? structuredClone(data.requests[requestId]) : null),
        remove: requestId => this.change((data) => {
            const state = data.requests[requestId];
            if (state?.usageReceipt !== undefined) {
                validateReceipt(state);
                const queues = relatedQueues(data, state);
                if (queues.pending || queues.deadLetter || state.lifecycle !== undefined
                    || (state.messagesUsageEvidence?.length ?? 0) > 0 || state.usageReceipt.archive
                    || state.usageReceipt.firstAck || state.usageReceipt.replay || state.directResult) {
                    throw new MembershipApiError('USAGE_RECEIPT_REQUEST_RETAINED', 409);
                }
            }
            delete data.requests[requestId];
        }),
        usageReceipts: Object.freeze({
            isBoundTo: (requestStore, usageOutbox) => requestStore === this.requestStore && usageOutbox === this.usageOutbox
                && this.requestStore.usageReceipts === this.receiptCapability,
            archive: (event, platformOrigin) => this.change((data) => {
                const state = receiptRequest(data, event.requestId, platformOrigin);
                // This string is the wire body. Never stringify its parsed copy for a send.
                const bodyText = JSON.stringify(event);
                const normalized = JSON.parse(bodyText);
                validateTuple(state, normalized);
                const prior = validateReceipt(state);
                if (prior)
                    assertSameEvent(prior, normalized);
                validateRelatedEvents(data, state, normalized);
                if (terminal(data, state)) {
                    if (!prior)
                        throw new MembershipApiError('USAGE_RECEIPT_CORRUPT', 500);
                    return structuredClone(state.usageReceipt.archive);
                }
                if (!prior) {
                    const bytes = new TextEncoder().encode(bodyText);
                    const archive = { bodyText, bodySha256: sha256(bytes), bodyBytes: bytes.byteLength };
                    state.usageReceipt.archive = archive;
                }
                return structuredClone(state.usageReceipt.archive);
            }),
            read: (requestId) => this.read((data) => {
                const state = data.requests[requestId];
                if (!state)
                    return null;
                const event = validateReceipt(state);
                if (state.usageReceipt !== undefined)
                    validateRelatedEvents(data, state, event);
                return { state: structuredClone(state), ...relatedQueues(data, state) };
            }),
            claim: (requestId, bodySha256, platformOrigin) => this.change((data) => {
                const state = receiptRequest(data, requestId, platformOrigin);
                validateReceipt(state);
                const receipt = state.usageReceipt;
                const queues = relatedQueues(data, state);
                if (!receipt.archive || receipt.archive.bodySha256 !== bodySha256 || !receipt.firstAck
                    || queues.pending || queues.deadLetter || receipt.replay !== undefined) {
                    throw new MembershipApiError('USAGE_RECEIPT_NOT_REPLAYABLE', 409);
                }
                receipt.replay = { attempted: true };
                return structuredClone(receipt.archive);
            }),
        }),
    };
    usageOutbox = {
        enqueue: event => this.change((data) => {
            if (guardOrdinaryEvent(data, event))
                return;
            const prior = data.pending[event.idempotencyKey] ?? data.deadLetters[event.idempotencyKey]?.event;
            if (prior && !isDeepStrictEqual(prior, JSON.parse(JSON.stringify(event)))) {
                throw new MembershipApiError('USAGE_IDEMPOTENCY_CONFLICT', 409);
            }
            if (!prior)
                data.pending[event.idempotencyKey] = structuredClone(event);
        }),
        list: () => this.read(data => structuredClone(Object.values(data.pending))),
        remove: key => this.change((data) => { delete data.pending[key]; }),
        deadLetter: (event, failure) => this.change((data) => {
            if (guardOrdinaryEvent(data, event))
                return;
            const prior = data.pending[event.idempotencyKey] ?? data.deadLetters[event.idempotencyKey]?.event;
            if (prior && !isDeepStrictEqual(prior, JSON.parse(JSON.stringify(event))))
                throw new MembershipApiError('USAGE_IDEMPOTENCY_CONFLICT', 409);
            data.deadLetters[event.idempotencyKey] = structuredClone({ event, failure });
            // Moving to the archive and removing the active entry is one durable write.
            delete data.pending[event.idempotencyKey];
        }),
    };
    listDeadLetters() { return this.read(data => structuredClone(Object.values(data.deadLetters))); }
    async load() {
        let text;
        try {
            text = await readFile(this.file, 'utf8');
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return { version: 1, requests: Object.create(null), pending: Object.create(null), deadLetters: Object.create(null) };
            throw error;
        }
        const data = JSON.parse(text);
        if (data.version !== 1 || !isRecord(data.requests) || !isRecord(data.pending) || !isRecord(data.deadLetters)) {
            throw new Error('MEMBERSHIP_STORE_CORRUPT');
        }
        for (const [key, state] of Object.entries(data.requests)) {
            if (!isRecord(state) || state.requestId !== key || typeof state.requestDigest !== 'string')
                throw new Error('MEMBERSHIP_STORE_CORRUPT');
        }
        for (const [key, event] of Object.entries(data.pending))
            validateEvent(key, event);
        for (const [key, record] of Object.entries(data.deadLetters)) {
            if (!isRecord(record) || !isRecord(record.failure))
                throw new Error('MEMBERSHIP_STORE_CORRUPT');
            validateEvent(key, record.event);
        }
        for (const records of [data.requests, data.pending, data.deadLetters])
            Object.setPrototypeOf(records, null);
        return data;
    }
    read(fn) {
        const operation = this.tail.then(async () => fn(await this.load()));
        this.tail = operation.catch(() => undefined);
        return operation;
    }
    change(fn) {
        const operation = this.tail.then(async () => {
            const data = await this.load();
            const result = fn(data);
            const created = await mkdir(this.directory, { recursive: true, mode: 0o700 });
            if (created)
                this.directoriesSynced = false;
            const temporary = join(this.directory, `.membership-${randomUUID()}.tmp`);
            const handle = await open(temporary, 'wx', 0o600);
            try {
                await handle.writeFile(JSON.stringify(data));
                await handle.sync();
            }
            finally {
                await handle.close();
            }
            try {
                await rename(temporary, this.file);
            }
            catch (error) {
                await unlink(temporary).catch(() => undefined);
                throw error;
            }
            const directory = await open(this.directory, 'r');
            try {
                await directory.sync();
            }
            finally {
                await directory.close();
            }
            // A previous process/failed write may have created entries without syncing
            // their parents. Prove the whole chain once per instance, and after recreation.
            if (!this.directoriesSynced) {
                let parent = this.directory;
                do {
                    parent = dirname(parent);
                    const handle = await open(parent, 'r');
                    try {
                        await handle.sync();
                    }
                    finally {
                        await handle.close();
                    }
                } while (parent !== dirname(parent));
                this.directoriesSynced = true;
            }
            return result;
        });
        this.tail = operation.catch(() => undefined);
        return operation;
    }
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function allowanceError(reason) {
    throw new MembershipApiError(`ONE_QUESTION_ALLOWANCE_${reason}`, reason === 'INVALID' ? 400 : reason === 'CORRUPT' ? 500 : 409);
}
function allowanceShape(value, required, optional = []) {
    return isRecord(value) && required.every(key => Object.hasOwn(value, key))
        && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
function allowanceString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
function validateAllowanceBinding(value) {
    if (!allowanceShape(value, ['controlId', 'ownerId', 'platformOrigin', 'route', 'memberId', 'sessionId', 'generation'])
        || !['controlId', 'ownerId', 'memberId', 'sessionId'].every(key => allowanceString(value[key]))
        || (value.route !== 'direct_key:messages' && value.route !== 'platform_proxy:messages') || !validOrigin(value.platformOrigin)
        || !Number.isSafeInteger(value.generation) || value.generation < 0)
        allowanceError('INVALID');
}
function validateAllowanceAdmission(value) {
    if (!allowanceShape(value, ['messageId', 'rpcId']) || !allowanceString(value.messageId) || !allowanceString(value.rpcId))
        allowanceError('INVALID');
}
function validateAllowanceTurn(value) {
    if (!allowanceShape(value, ['sessionId', 'turn', 'turnStartSeq']) || !allowanceString(value.sessionId)
        || !Number.isSafeInteger(value.turn) || value.turn < 0
        || !Number.isSafeInteger(value.turnStartSeq) || value.turnStartSeq < 0)
        allowanceError('INVALID');
}
function allowanceSlot(data) {
    if (!Object.hasOwn(data, 'oneQuestionAllowance'))
        return null;
    const slot = data.oneQuestionAllowance;
    try {
        if (!allowanceShape(slot, ['version', 'binding'], ['admission', 'consumption']) || slot.version !== 1)
            allowanceError('CORRUPT');
        validateAllowanceBinding(slot.binding);
        if (Object.hasOwn(slot, 'admission'))
            validateAllowanceAdmission(slot.admission);
        if (Object.hasOwn(slot, 'consumption')) {
            validateAllowanceTurn(slot.consumption);
            if (!slot.admission || slot.consumption.sessionId !== slot.binding.sessionId)
                allowanceError('CORRUPT');
        }
        return slot;
    }
    catch {
        allowanceError('CORRUPT');
    }
}
function validateEvent(key, event) {
    if (!isRecord(event) || event.idempotencyKey !== key || typeof event.requestId !== 'string'
        || typeof event.requestDigest !== 'string' || !isRecord(event.usage))
        throw new Error('MEMBERSHIP_STORE_CORRUPT');
}
function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}
function conflict() { throw new MembershipApiError('USAGE_RECEIPT_CONFLICT', 409); }
function validOrigin(value) {
    if (typeof value !== 'string')
        return false;
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
    }
    catch {
        return false;
    }
}
function validateTuple(state, event) {
    if (state.usageAuthority !== 'client_reported' || state.clientContractVersion !== 'messages-rc2'
        || !(event.usageFormat === 'chat' || event.usageFormat === 'messages' && event.usageEvidenceStatus === 'pending') || !isRecord(event.usage) || typeof event.occurredAt !== 'string'
        || !Number.isFinite(Date.parse(event.occurredAt)))
        conflict();
    for (const key of ['requestId', 'requestDigest', 'finalRequestDigest', 'authorizationId', 'memberId',
        'pricingVersion', 'attemptId', 'model', 'provider', 'endpoint', 'clientContractVersion']) {
        if (typeof state[key] !== 'string' || !state[key] || event[key] !== state[key])
            conflict();
    }
    if (event.idempotencyKey !== state.usageIdempotencyKey || event.parentTaskId !== state.parentTaskId
        || event.billingPolicyVersion !== state.billingPolicyVersion)
        conflict();
}
function assertSameEvent(prior, event) {
    if (!isDeepStrictEqual(prior, event))
        throw new MembershipApiError('USAGE_IDEMPOTENCY_CONFLICT', 409);
}
function validateReceipt(state) {
    const receipt = state.usageReceipt;
    if (receipt === undefined)
        return undefined;
    if (!isRecord(receipt) || receipt.version !== 1 || !validOrigin(receipt.platformOrigin)) {
        throw new MembershipApiError('USAGE_RECEIPT_CORRUPT', 500);
    }
    const archive = receipt.archive;
    if (archive === undefined) {
        if (receipt.firstAck !== undefined || receipt.pendingAck !== undefined || receipt.replay !== undefined
            || state.directResult !== undefined)
            conflict();
        return undefined;
    }
    if (!isRecord(archive) || typeof archive.bodyText !== 'string' || !/^[a-f0-9]{64}$/.test(archive.bodySha256)
        || !Number.isSafeInteger(archive.bodyBytes))
        throw new MembershipApiError('USAGE_RECEIPT_CORRUPT', 500);
    const bytes = new TextEncoder().encode(archive.bodyText);
    if (archive.bodyBytes !== bytes.byteLength || archive.bodySha256 !== sha256(bytes)) {
        throw new MembershipApiError('USAGE_RECEIPT_CORRUPT', 500);
    }
    let event;
    try {
        event = JSON.parse(archive.bodyText);
        validateEvent(state.usageIdempotencyKey, event);
    }
    catch {
        throw new MembershipApiError('USAGE_RECEIPT_CORRUPT', 500);
    }
    validateTuple(state, event);
    if (receipt.pendingAck !== undefined && (!isRecord(receipt.pendingAck)
        || ![200, 202].includes(receipt.pendingAck.httpStatus) || receipt.pendingAck.settlementStatus !== 'pending'
        || receipt.pendingAck.bodySha256 !== archive.bodySha256))
        conflict();
    const ack = receipt.firstAck;
    if (event.usageEvidenceStatus === 'pending' && (ack !== undefined || state.directResult !== undefined || receipt.replay !== undefined))
        conflict();
    if (ack !== undefined) {
        if (!isRecord(ack) || ack.httpStatus !== 200 || ack.settlementStatus !== 'finalized'
            || typeof ack.eventId !== 'string' || !/^[a-f0-9-]{36}$/i.test(ack.eventId)
            || typeof ack.chargedCny !== 'string' || !/^\d+(?:\.\d{1,9})?$/.test(ack.chargedCny)
            || ack.bodySha256 !== archive.bodySha256 || !isDeepStrictEqual(state.directResult, { settlementStatus: 'finalized', eventId: ack.eventId, chargedCny: ack.chargedCny }))
            conflict();
    }
    else {
        // Existing 201/legacy-compatible settlements remain ordinary successes, but
        // cannot become strong ACKs or admit a manual replay.
        if (state.directResult !== undefined && (!isRecord(state.directResult)
            || state.directResult.settlementStatus !== 'finalized' || typeof state.directResult.eventId !== 'string'
            || !/^[a-f0-9-]{36}$/i.test(state.directResult.eventId) || typeof state.directResult.chargedCny !== 'string'
            || !/^\d+(?:\.\d{1,9})?$/.test(state.directResult.chargedCny)))
            conflict();
        if (receipt.replay !== undefined)
            conflict();
    }
    if (receipt.replay !== undefined) {
        if (!isRecord(receipt.replay) || receipt.replay.attempted !== true || !ack)
            conflict();
        const result = receipt.replay.result;
        if (result !== undefined && (!isRecord(result) || result.requestId !== state.requestId
            || result.bodySha256 !== archive.bodySha256 || !['unknown', 'finalized'].includes(result.outcome)
            || (result.httpStatus !== undefined && (!Number.isInteger(result.httpStatus) || result.httpStatus < 100 || result.httpStatus > 599))
            || (result.eventId !== undefined && result.eventId !== ack.eventId)
            || (result.chargedCny !== undefined && result.chargedCny !== ack.chargedCny)
            || (result.outcome === 'finalized' && (result.httpStatus !== 200 || result.eventId !== ack.eventId || result.chargedCny !== ack.chargedCny))))
            conflict();
    }
    return event;
}
function receiptRequest(data, requestId, origin) {
    const state = data.requests[requestId];
    if (!state || state.usageReceipt === undefined)
        throw new MembershipApiError('USAGE_RECEIPT_UNAVAILABLE', 412);
    validateReceipt(state);
    if (state.usageReceipt.platformOrigin !== origin)
        conflict();
    return state;
}
function relatedQueues(data, state) {
    const related = (event) => event.requestId === state.requestId || event.idempotencyKey === state.usageIdempotencyKey;
    return {
        pending: Object.values(data.pending).some(related),
        deadLetter: Object.values(data.deadLetters).some(item => related(item.event)),
    };
}
function validateRelatedEvents(data, state, original) {
    for (const event of [...Object.values(data.pending), ...Object.values(data.deadLetters).map(item => item.event)]) {
        if (event.requestId !== state.requestId && event.idempotencyKey !== state.usageIdempotencyKey)
            continue;
        validateTuple(state, event);
        if (original)
            assertSameEvent(original, event);
    }
}
function terminal(data, state) {
    const queues = relatedQueues(data, state);
    return state.usageReceipt?.replay?.attempted === true
        || (!!state.usageReceipt?.firstAck && !queues.pending && !queues.deadLetter);
}
function guardOrdinaryEvent(data, event) {
    const state = data.requests[event.requestId];
    if (state?.usageReceipt === undefined) {
        // Do not route a changed requestId around the new-version association guard.
        if (Object.values(data.requests).some(item => item.usageReceipt !== undefined && item.usageIdempotencyKey === event.idempotencyKey))
            conflict();
        return false;
    }
    const normalized = JSON.parse(JSON.stringify(event));
    validateTuple(state, normalized);
    const archived = validateReceipt(state);
    if (archived)
        assertSameEvent(archived, normalized);
    validateRelatedEvents(data, state, normalized);
    return terminal(data, state);
}
function mergeRequest(prior, next) {
    if (!prior) {
        validateReceipt(next);
        if (next.usageReceipt?.archive || next.usageReceipt?.pendingAck || next.usageReceipt?.firstAck || next.usageReceipt?.replay)
            conflict();
        return next;
    }
    // Missing legacy policy is part of the original tuple, not an upgrade opportunity.
    if (next.billingPolicyVersion !== prior.billingPolicyVersion)
        conflict();
    if (prior.usageReceipt === undefined) {
        if (next.usageReceipt !== undefined)
            conflict(); // Never upgrade an old request after its first send.
        if (prior.usageAuthority === 'server_proxy' && prior.proxyContractVersion === 'chat-text-v1'
            && prior.serverContractVersion === 'horizon-adapter-v1.1') {
            if (next.usageAuthority !== prior.usageAuthority || next.proxyContractVersion !== prior.proxyContractVersion
                || next.serverContractVersion !== prior.serverContractVersion || next.memberId !== prior.memberId
                || next.proxyBaseUrl !== prior.proxyBaseUrl || next.requestDigest !== prior.requestDigest)
                conflict();
            const observed = prior.proxyTransport;
            const incoming = next.proxyTransport;
            const transport = observed && (!incoming || observed.failedAt !== undefined
                || (observed.acknowledgedAt !== undefined && incoming.acknowledgedAt === undefined)) ? observed : incoming;
            if (prior.authorizationId && next.authorizationId && prior.authorizationId !== next.authorizationId
                || prior.finalRequestDigest && next.finalRequestDigest && prior.finalRequestDigest !== next.finalRequestDigest)
                conflict();
            const priorResult = prior.proxyResult;
            const nextResult = next.proxyResult;
            const priorAdapterId = priorResult?.attemptId && priorResult.attemptId === nextResult?.attemptId
                ? priorResult.adapterRequestId : undefined;
            if (priorAdapterId && nextResult?.adapterRequestId && priorAdapterId !== nextResult.adapterRequestId)
                conflict();
            // Serialize comparison with the committed receipt, including requests saved before transport diagnostics existed.
            if (priorResult?.settlementStatus === 'finalized' && nextResult
                && (next.attemptId !== prior.attemptId || next.authorizationIdempotencyKey !== prior.authorizationIdempotencyKey
                    || next.usageIdempotencyKey !== prior.usageIdempotencyKey
                    || (nextResult.settlementStatus === 'finalized'
                        && (nextResult.eventId !== priorResult.eventId || nextResult.chargedCny !== priorResult.chargedCny))))
                conflict();
            const keepResult = priorResult && (!nextResult
                || (priorResult.settlementStatus === 'finalized' && nextResult.settlementStatus !== 'finalized'));
            return { ...next, ...(transport === undefined ? {} : { proxyTransport: transport }),
                ...(priorAdapterId && nextResult && !nextResult.adapterRequestId
                    ? { proxyResult: { ...nextResult, adapterRequestId: priorAdapterId } }
                    : {}),
                ...(prior.authorizationId === undefined ? {} : { authorizationId: prior.authorizationId }),
                ...(prior.finalRequestDigest === undefined ? {} : { finalRequestDigest: prior.finalRequestDigest }),
                ...(prior.lifecycle === 'unknown' && next.lifecycle === 'sending' ? { lifecycle: prior.lifecycle } : {}),
                ...(keepResult ? { proxyResult: prior.proxyResult, attemptId: prior.attemptId,
                    authorizationIdempotencyKey: prior.authorizationIdempotencyKey, usageIdempotencyKey: prior.usageIdempotencyKey } : {}),
            };
        }
        return next;
    }
    validateReceipt(prior);
    const merged = { ...prior, ...next };
    const tupleKeys = ['requestId', 'requestDigest', 'authorizationIdempotencyKey', 'usageIdempotencyKey',
        'model', 'inputTokensEstimate', 'maxOutputTokens', 'provider', 'endpoint', 'memberId', 'parentTaskId',
        'clientContractVersion', 'inputKind', 'attemptId', 'billingMode', 'billingPolicyVersion', 'usageAuthority', 'nativeContext',
        'authorizationId', 'finalRequestDigest', 'expectedFinalRequestDigest', 'pricingVersion', 'expiresAt'];
    for (const key of tupleKeys) {
        if (prior[key] === undefined)
            continue;
        if (next[key] !== undefined && !isDeepStrictEqual(prior[key], next[key]))
            conflict();
        Object.assign(merged, { [key]: prior[key] });
    }
    const evidence = next.messagesUsageEvidence;
    if (prior.messagesUsageEvidence !== undefined) {
        const old = prior.messagesUsageEvidence;
        if (evidence !== undefined && !isDeepStrictEqual(old.slice(0, evidence.length), evidence.slice(0, old.length)))
            conflict();
        merged.messagesUsageEvidence = evidence && evidence.length > old.length ? evidence : old;
    }
    const rank = { sending: 1, unknown: 2, usage_received: 3 };
    if (prior.lifecycle && (!next.lifecycle || rank[prior.lifecycle] > rank[next.lifecycle]))
        merged.lifecycle = prior.lifecycle;
    const old = prior.usageReceipt;
    const incoming = next.usageReceipt;
    if (incoming !== undefined && (incoming.version !== old.version || incoming.platformOrigin !== old.platformOrigin))
        conflict();
    for (const key of ['archive', 'pendingAck', 'firstAck']) {
        if (old[key] !== undefined && incoming?.[key] !== undefined && !isDeepStrictEqual(old[key], incoming[key]))
            conflict();
    }
    // Body creation and attempted claims are reserved to this instance's atomic methods.
    if (!old.archive && incoming?.archive !== undefined || !old.replay && incoming?.replay !== undefined)
        conflict();
    if (old.replay && incoming?.replay && incoming.replay.attempted !== true)
        conflict();
    const oldResult = old.replay?.result, newResult = incoming?.replay?.result;
    if (oldResult && newResult && !isDeepStrictEqual(oldResult, newResult))
        conflict();
    merged.usageReceipt = { ...old, ...(incoming ?? {}), archive: old.archive,
        pendingAck: old.pendingAck ?? incoming?.pendingAck,
        firstAck: old.firstAck ?? incoming?.firstAck,
        replay: old.replay ? { attempted: true, ...(oldResult || newResult ? { result: oldResult ?? newResult } : {}) } : undefined };
    if (prior.directResult && next.directResult && !isDeepStrictEqual(prior.directResult, next.directResult))
        conflict();
    merged.directResult = prior.directResult ?? next.directResult;
    validateReceipt(merged); // ACK, body hash, original tuple and directResult commit together.
    return merged;
}
