import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
export function emptyMemberReads(status = 'unavailable') {
    return { turn: { status, error: null, coverage: null, query: null, attempts: [], requestId: null, ledger: { status, error: null, items: [], filters: null, hasMore: false, nextCursor: null, loadingMore: false } }, recent: { status, error: null, items: [], filters: null, hasMore: false, nextCursor: null, loadingMore: false }, ledger: { status, error: null, items: [], filters: null, hasMore: false, nextCursor: null, loadingMore: false }, detail: { status, error: null, id: null, value: null }, notifications: { status, error: null, value: null } };
}
function validDirectUsage(value) {
    if (value === undefined)
        return true;
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const usage = value;
    if (Object.keys(usage).length !== 3 || usage.source !== 'local_request'
        || ![null, 'sending', 'unknown', 'usage_received'].includes(usage.lifecycle))
        return false;
    if (usage.receipt === null)
        return true;
    if (!usage.receipt || typeof usage.receipt !== 'object' || Array.isArray(usage.receipt))
        return false;
    const receipt = usage.receipt;
    return Object.keys(receipt).length === 3 && receipt.settlementStatus === 'finalized'
        && typeof receipt.eventId === 'string' && /^[a-f0-9-]{36}$/i.test(receipt.eventId)
        && typeof receipt.chargedCny === 'string' && /^\d+(?:\.\d{1,9})?$/.test(receipt.chargedCny);
}
/** Preserve the Host's exact known-link coverage; unsupported kinds never become main calls. */
function validTurnCoverage(value) {
    const old = value.coverage === 'known_main_compaction_and_auto_review_requests_only';
    const oneShot = value.coverage === 'known_main_compaction_auto_review_and_one_shot_requests_only';
    const search = value.coverage === 'known_main_compaction_auto_review_one_shot_and_web_search_requests_only';
    if (!old && !oneShot && !search)
        return false;
    return Array.isArray(value.attempts) && value.attempts.every(attempt => attempt && validDirectUsage(attempt.directUsage) && (attempt.callKind === 'compaction' ||
        (['main', 'auto_review', ...(oneShot || search ? ['subagent_one_shot'] : []),
            ...(search ? ['web_search'] : [])].includes(attempt.callKind) && attempt.compaction === null)));
}
/** One instance belongs to the root membership plugin and observes its verified session mirror. */
export class MemberReads {
    ctx;
    session;
    source = createSnapshotStore(emptyMemberReads());
    epoch = 0;
    listIds = { ledger: 0, recent: 0 };
    detailId = 0;
    noticeId = 0;
    turnId = 0;
    requestPageId = 0;
    query = {};
    member = null;
    revision = -1;
    closed = false;
    blocked = false;
    waits = new Set();
    unsubscribe;
    constructor(ctx, session) {
        this.ctx = ctx;
        this.session = session;
        this.unsubscribe = session.source.subscribe(() => this.sync());
        this.sync();
    }
    sync() {
        const display = this.session.source.getSnapshot().display;
        const member = display.status === 'authenticated' ? display.identity?.memberId ?? null : null;
        if (member === this.member && display.revision === this.revision)
            return;
        this.member = member;
        this.revision = display.revision;
        this.blocked = false;
        this.query = {};
        this.invalidate(member ? 'idle' : 'unavailable');
    }
    invalidate(status) {
        for (const finish of this.waits)
            finish();
        this.epoch++;
        this.listIds.ledger++;
        this.listIds.recent++;
        this.detailId++;
        this.noticeId++;
        this.turnId++;
        this.requestPageId++;
        this.source.set(emptyMemberReads(status));
    }
    identity() {
        this.sync();
        return !this.closed && !this.blocked && this.member ? { memberId: this.member, revision: this.revision } : null;
    }
    current(epoch, identity) {
        this.sync();
        return !this.closed && !this.blocked && epoch === this.epoch && identity.memberId === this.member && identity.revision === this.revision;
    }
    /** Loading is explicit on entry/refresh. Page switches do not recreate the identity authority. */
    enter(page, entryId) {
        if (!this.identity())
            return;
        if (page === 'ledger' && !this.source.getSnapshot().turn.query && this.source.getSnapshot().ledger.status === 'idle')
            void this.loadLedger();
        if (page === 'overview' && this.source.getSnapshot().recent.status === 'idle')
            void this.loadPage('recent', {}, false);
        if (page === 'overview' && this.source.getSnapshot().notifications.status === 'idle')
            void this.loadNotifications();
        if (page === 'ledger' && entryId && entryId !== this.source.getSnapshot().detail.id)
            void this.selectDetail(entryId);
    }
    /** Explicit tail/open/refresh only; the original selectors are never inferred from a tail sequence. */
    async openTurn(query, expected) {
        const identity = this.identity();
        if (!identity || identity.memberId !== expected.memberId || identity.revision !== expected.revision)
            return;
        const captured = { sessionId: query.sessionId, turnStartSeq: query.turnStartSeq };
        if (!captured.sessionId.trim() || captured.sessionId.length > 200 || !Number.isSafeInteger(captured.turnStartSeq) || captured.turnStartSeq < 0)
            return;
        this.closeTurn();
        const epoch = this.epoch, id = ++this.turnId;
        this.source.update(s => { s.turn = { ...emptyMemberReads('loading').turn, query: captured }; });
        if (!this.current(epoch, identity) || id !== this.turnId)
            return;
        const { result, localFailure } = await this.read(() => this.ctx.remote.membership.turnRequests(captured, identity.memberId, identity.revision));
        if (!this.current(epoch, identity) || id !== this.turnId)
            return;
        if (!result?.ok) {
            await this.failed('turn', result, false, localFailure);
            return;
        }
        if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision || !this.sameTurn(result.value.query, captured) || !validTurnCoverage(result.value) || result.value.totalCny !== null) {
            await this.failed('turn', null);
            return;
        }
        this.source.update(s => { s.turn = { ...s.turn, status: 'ready', error: null, localFailure: undefined, coverage: result.value.coverage, attempts: result.value.attempts, ledger: emptyMemberReads('idle').ledger }; });
    }
    refreshTurn() {
        const identity = this.identity(), query = this.source.getSnapshot().turn.query;
        return identity && query ? this.openTurn(query, identity) : Promise.resolve();
    }
    /** Closing/query replacement invalidates list, request pages and their selected detail. */
    closeTurn(query) {
        const selected = this.source.getSnapshot().turn.query;
        if (query && (!selected || !this.sameTurn(query, selected)))
            return;
        this.turnId++;
        this.requestPageId++;
        this.closeDetail();
        this.source.update(s => { s.turn = emptyMemberReads(this.member ? 'idle' : 'unavailable').turn; });
    }
    sameTurn(a, b) { return a.sessionId === b.sessionId && a.turnStartSeq === b.turnStartSeq; }
    /** Preserve every original row/page. Repeated charge observations are neither deduplicated nor summed. */
    async loadTurnRequest(requestId, more = false) {
        const identity = this.identity(), turn = this.source.getSnapshot().turn;
        if (!identity || turn.status !== 'ready' || !turn.query || !turn.attempts.some(attempt => attempt.requestId === requestId))
            return;
        const previous = turn.ledger;
        if (more && (turn.requestId !== requestId || previous.loadingMore || previous.status === 'loading' || !previous.hasMore || !previous.nextCursor))
            return;
        this.closeDetail();
        const query = { ...turn.query }, cursor = more ? previous.nextCursor : null, epoch = this.epoch, turnId = this.turnId, id = ++this.requestPageId;
        this.source.update(s => { s.turn.requestId = requestId; s.turn.ledger = more ? { ...previous, loadingMore: true, error: null, localFailure: undefined } : emptyMemberReads('loading').ledger; });
        if (!this.current(epoch, identity) || turnId !== this.turnId || id !== this.requestPageId)
            return;
        const { result, localFailure } = await this.read(() => this.ctx.remote.membership.turnRequestLedgerPage(query, requestId, cursor, identity.memberId, identity.revision));
        if (!this.current(epoch, identity) || turnId !== this.turnId || id !== this.requestPageId)
            return;
        if (!result?.ok) {
            await this.failed('turn', result, true, localFailure);
            return;
        }
        if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision || !this.sameTurn(result.value.query, query) || result.value.requestId !== requestId) {
            await this.failed('turn', null, true);
            return;
        }
        this.source.update(s => { s.turn.ledger = { status: 'ready', error: null, filters: null, items: [...(more ? previous.items : []), ...result.value.page.items], hasMore: result.value.page.hasMore, nextCursor: result.value.page.nextCursor, loadingMore: false }; });
    }
    nextTurnPage() {
        const requestId = this.source.getSnapshot().turn.requestId;
        return requestId ? this.loadTurnRequest(requestId, true) : Promise.resolve();
    }
    /** Fixed query per page chain; normalized first-page filters are used on every next page. */
    async loadLedger(filters = this.query, more = false) {
        return this.loadPage('ledger', filters, more);
    }
    async loadPage(part, filters, more) {
        const identity = this.identity();
        if (!identity)
            return;
        const previous = this.source.getSnapshot()[part];
        if (more && (previous.loadingMore || previous.status === 'loading' || !previous.hasMore || !previous.nextCursor || !previous.filters))
            return;
        if (!more && part === 'ledger') {
            this.query = { ...filters };
            this.closeDetail();
        }
        const query = more ? previous.filters : filters, cursor = more ? previous.nextCursor : null;
        const epoch = this.epoch, id = ++this.listIds[part];
        this.source.update(s => { s[part] = more ? { ...s[part], loadingMore: true, error: null, localFailure: undefined } : { ...emptyMemberReads('loading').ledger }; });
        if (!this.current(epoch, identity) || id !== this.listIds[part])
            return;
        const { result, localFailure } = await this.read(() => this.ctx.remote.membership.ledgerPage(query, cursor, identity.memberId, identity.revision));
        if (!this.current(epoch, identity) || id !== this.listIds[part])
            return;
        if (!result?.ok) {
            await this.failed(part, result, false, localFailure);
            return;
        }
        if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision) {
            await this.failed(part, null);
            return;
        }
        if (part === 'ledger')
            this.query = { ...result.value.filters };
        const seen = new Set(more ? previous.items.map(item => item.id) : []);
        const items = more ? [...previous.items] : [];
        for (const item of result.value.page.items)
            if (!seen.has(item.id)) {
                seen.add(item.id);
                items.push(item);
            }
        this.source.update(s => { s[part] = { status: 'ready', error: null, items, filters: result.value.filters, nextCursor: result.value.page.nextCursor, hasMore: result.value.page.hasMore, loadingMore: false }; });
    }
    nextPage() { return this.loadLedger(this.query, true); }
    /** A newly selected ID invalidates old details immediately, even within the same member. */
    async selectDetail(entryId) {
        const identity = this.identity();
        if (!identity)
            return;
        const epoch = this.epoch, id = ++this.detailId;
        this.source.update(s => { s.detail = { status: 'loading', error: null, id: entryId, value: null }; });
        if (!this.current(epoch, identity) || id !== this.detailId)
            return;
        const { result, localFailure } = await this.read(() => this.ctx.remote.membership.ledgerDetail(entryId, identity.memberId, identity.revision));
        if (!this.current(epoch, identity) || id !== this.detailId)
            return;
        if (!result?.ok) {
            await this.failed('detail', result, false, localFailure);
            return;
        }
        if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision || result.value.detail.item.id !== entryId) {
            await this.failed('detail', null);
            return;
        }
        this.source.update(s => { s.detail = { status: 'ready', error: null, id: entryId, value: result.value.detail }; });
    }
    closeDetail() { this.detailId++; this.source.update(s => { s.detail = { status: this.member ? 'idle' : 'unavailable', error: null, id: null, value: null }; }); }
    /** Replace the mutable top-20 snapshot; never append a made-up notification history. */
    async loadNotifications() {
        const identity = this.identity();
        if (!identity || this.source.getSnapshot().notifications.status === 'loading')
            return;
        const epoch = this.epoch, id = ++this.noticeId;
        this.source.update(s => { s.notifications = { status: 'loading', error: null, value: null }; });
        if (!this.current(epoch, identity) || id !== this.noticeId)
            return;
        const { result, localFailure } = await this.read(() => this.ctx.remote.membership.notifications(identity.memberId, identity.revision));
        if (!this.current(epoch, identity) || id !== this.noticeId)
            return;
        if (!result?.ok) {
            await this.failed('notifications', result, false, localFailure);
            return;
        }
        if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision) {
            await this.failed('notifications', null);
            return;
        }
        this.source.update(s => { s.notifications = { status: 'ready', error: null, value: result.value.snapshot }; });
    }
    /** Bound UI waiting only; never retry or assert that a remote request was cancelled. */
    read(call) {
        return new Promise(resolve => {
            const finish = (outcome) => { clearTimeout(timer); this.waits.delete(cancelWait); resolve(outcome); };
            const cancelWait = () => finish({});
            const timer = setTimeout(() => finish({ localFailure: 'wait_timeout' }), 15_000);
            this.waits.add(cancelWait);
            // Keep only the locally observed phase, never the exception or transport text.
            const callFailed = () => finish({ localFailure: 'call_failed' });
            try {
                void call().then(result => finish({ result }), callFailed);
            }
            catch {
                callFailed();
            }
        });
    }
    async failed(part, result, requestPage = false, localFailure) {
        const reason = result === undefined ? 'MEMBERSHIP_READ_FAILED' : result === null ? 'MEMBERSHIP_READ_CONTRACT_INVALID' : result.error.code === 'membership/rejected' ? result.error.details.reason : 'MEMBERSHIP_READ_FAILED';
        if (['MEMBERSHIP_LOGIN_REQUIRED', 'MEMBERSHIP_SESSION_CHANGED', 'MEMBERSHIP_READ_SESSION_CHANGED', 'MEMBERSHIP_READ_ABORTED', 'MEMBERSHIP_CREDENTIALS_UNAVAILABLE'].includes(reason)) {
            this.invalidate('unavailable');
            this.blocked = true;
            this.source.update(s => { for (const read of Object.values(s)) {
                read.status = 'error';
                read.error = reason;
            } });
            const epoch = this.epoch;
            await this.session.load();
            if (epoch === this.epoch)
                this.blocked = false;
            return;
        }
        this.source.update(s => { if (requestPage) {
            s.turn.ledger.status = 'error';
            s.turn.ledger.error = reason;
            s.turn.ledger.localFailure = localFailure;
            s.turn.ledger.loadingMore = false;
        }
        else {
            s[part].status = 'error';
            s[part].error = reason;
            s[part].localFailure = localFailure;
            if (part === 'ledger' || part === 'recent')
                s[part].loadingMore = false;
        } });
    }
    dispose() { this.closed = true; this.unsubscribe(); this.invalidate('unavailable'); }
}
//# sourceMappingURL=member-reads.js.map