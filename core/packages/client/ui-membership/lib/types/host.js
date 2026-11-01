var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
const failures = ['MEMBERSHIP_LOGIN_CANCELLED', 'MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE', 'MEMBERSHIP_CREDENTIALS_UNAVAILABLE', 'MEMBERSHIP_SESSION_CHANGED', 'MEMBERSHIP_PHONE_INVALID', 'MEMBERSHIP_LOGIN_INPUT_INVALID', 'MEMBERSHIP_SMS_UNAVAILABLE', 'MEMBERSHIP_SESSION_UNAVAILABLE', 'MEMBERSHIP_LOGIN_CREDENTIALS_INVALID', 'MEMBERSHIP_PASSWORD_SETUP_REQUIRED', 'MEMBERSHIP_LOGIN_DENIED', 'MEMBERSHIP_LOGOUT_UNCONFIRMED', 'MEMBERSHIP_SESSION_EXPIRED', 'MEMBERSHIP_CREDENTIAL_INVALID'];
const readFailures = [...failures, 'MEMBERSHIP_LOGIN_REQUIRED', 'MEMBERSHIP_READ_SESSION_CHANGED', 'MEMBERSHIP_READ_ABORTED', 'MEMBERSHIP_LEDGER_QUERY_INVALID', 'MEMBERSHIP_LEDGER_CURSOR_INVALID', 'MEMBERSHIP_LEDGER_ID_INVALID', 'MEMBERSHIP_READ_CONTRACT_INVALID', 'MEMBERSHIP_READ_FAILED', 'MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE', 'MEMBERSHIP_USAGE_RECOVERY_FAILED', 'LEDGER_ENTRY_NOT_FOUND', 'INVALID_LEDGER_CURSOR', 'INVALID_LEDGER_QUERY', 'INVALID_LEDGER_ID'];
const statuses = ['unavailable', 'verifying', 'signed_out', 'error', 'authenticated'];
const effective = ['active', 'balance_paused', 'service_opening', 'manual_frozen', 'disabled', 'freeze_reason_unknown'];
function rejected(reason = 'MEMBERSHIP_SESSION_UNAVAILABLE') { return new RemoteError('membership/rejected', 'Membership operation unavailable.', { reason }); }
function record(value) { if (!value || typeof value !== 'object' || Array.isArray(value))
    throw rejected(); return value; }
function string(value) { if (typeof value !== 'string' || value.length > 200)
    throw rejected(); return value; }
function decimal(value) { const s = string(value); if (!/^-?\d+(?:\.\d+)?$/.test(s))
    throw rejected(); return s; }
const operationMethods = ['requestSms', 'login', 'loginPassword', 'loginSaved', 'forgetSavedAccount', 'refresh', 'logout'];
function scope(value) { const result = string(value); if (!result)
    throw rejected(); return result; }
/** Reject malformed references before invoking the owner; preserve the caller's exact identity. */
function operationRef(value, method, expectedMemberId) {
    const v = record(value);
    if (Object.keys(v).length !== 4 || Object.keys(v).some(key => !['id', 'scope', 'method', 'expectedMemberId'].includes(key))
        || typeof v.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.id)
        || !operationMethods.includes(v.method)
        || (v.expectedMemberId !== null && (typeof v.expectedMemberId !== 'string' || !v.expectedMemberId || v.expectedMemberId.length > 200))
        || (method !== undefined && (v.method !== method || v.expectedMemberId !== expectedMemberId)))
        throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
    return Object.freeze({ id: v.id, scope: scope(v.scope), method: v.method, expectedMemberId: v.expectedMemberId });
}
/** Project only a matching operation's credential-free result; a different reference is never evidence. */
export function safeOperation(value, ref) {
    const v = record(value), echo = operationRef(v.ref);
    if (echo.id !== ref.id || echo.scope !== ref.scope || echo.method !== ref.method || echo.expectedMemberId !== ref.expectedMemberId)
        return { ref, state: 'unknown' };
    if (v.state === 'pending' || v.state === 'unknown')
        return { ref, state: v.state };
    const settledScope = scope(v.settledScope);
    if (v.state === 'failed') {
        const reason = failures.find(item => item === v.reason);
        if (!reason || (reason === 'MEMBERSHIP_LOGIN_CANCELLED' && !['login', 'loginPassword', 'loginSaved'].includes(ref.method)))
            throw rejected();
        return { ref, state: 'failed', settledScope, reason };
    }
    if (v.state !== 'succeeded')
        throw rejected();
    const result = record(v.value);
    if (ref.method === 'requestSms') {
        if (result.kind !== 'sms' || result.sent !== true || typeof result.expiresAt !== 'string' || result.expiresAt.length > 200 || !Number.isFinite(Date.parse(result.expiresAt)))
            throw rejected();
        return { ref, state: 'succeeded', settledScope, value: { kind: 'sms', sent: true, expiresAt: result.expiresAt } };
    }
    if (ref.method === 'logout') {
        if (result.kind !== 'logout' || result.local !== 'signed_out' || (result.remote !== 'revoked' && result.remote !== 'not_requested'))
            throw rejected();
        return { ref, state: 'succeeded', settledScope, value: { kind: 'logout', local: 'signed_out', remote: result.remote } };
    }
    if (result.kind !== 'none')
        throw rejected();
    return { ref, state: 'succeeded', settledScope, value: { kind: 'none' } };
}
/** Select and validate every outgoing field; an over-wide owner object cannot leak credentials. */
export function safeDisplay(value) {
    const v = record(value);
    if (v.schemaVersion !== 1 || !Number.isSafeInteger(v.revision) || v.revision < 0 || !statuses.includes(v.status))
        throw rejected();
    const base = { schemaVersion: 1, revision: v.revision, status: v.status, identity: null, availableCny: null };
    if (v.operationScope !== undefined)
        base.operationScope = scope(v.operationScope);
    if (v.notificationVersion !== undefined || v.identityScope !== undefined) {
        if (v.notificationVersion !== 1 || typeof v.identityScope !== 'string' || !/^[0-9a-f]{64}$/.test(v.identityScope))
            throw rejected();
        base.notificationVersion = 1;
        base.identityScope = v.identityScope;
    }
    if (v.priorLogoutRecoveryAvailable !== undefined) {
        if (typeof v.priorLogoutRecoveryAvailable !== 'boolean'
            || (v.priorLogoutRecoveryAvailable && (base.status !== 'signed_out' || v.identity !== null || !base.operationScope)))
            throw rejected();
        base.priorLogoutRecoveryAvailable = v.priorLogoutRecoveryAvailable;
    }
    if (base.status === 'signed_out' && v.reason !== undefined) {
        if (v.reason !== 'login_required' && v.reason !== 'session_expired')
            throw rejected();
        base.reason = v.reason;
    }
    if (v.rememberedAccounts !== undefined) {
        if (!Array.isArray(v.rememberedAccounts) || v.rememberedAccounts.length > 16)
            throw rejected();
        const ids = new Set();
        base.rememberedAccounts = v.rememberedAccounts.map(value => {
            const account = record(value), id = string(account.id), maskedPhone = string(account.maskedPhone), lastUsedAt = string(account.lastUsedAt);
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) || ids.has(id)
                || !/^1\d{2}\*{4}\d{4}$/.test(maskedPhone) || !Number.isFinite(Date.parse(lastUsedAt)) || typeof account.needsPassword !== 'boolean'
                || account.current !== undefined && typeof account.current !== 'boolean')
                throw rejected();
            ids.add(id);
            return { id, maskedPhone, lastUsedAt, needsPassword: account.needsPassword, ...account.current === undefined ? {} : { current: account.current } };
        });
    }
    if (v.passwordStorageStatus !== undefined) {
        if (v.passwordStorageStatus !== 'saved' && v.passwordStorageStatus !== 'not_saved')
            throw rejected();
        base.passwordStorageStatus = v.passwordStorageStatus;
    }
    if (v.sessionPersistence !== undefined) {
        if (v.sessionPersistence !== 'temporary')
            throw rejected();
        base.sessionPersistence = 'temporary';
    }
    if (base.status !== 'authenticated')
        return base;
    if (v.billingRefreshStatus !== undefined) {
        if (v.billingRefreshStatus !== 'refreshing' && v.billingRefreshStatus !== 'ready' && v.billingRefreshStatus !== 'failed')
            throw rejected();
        base.billingRefreshStatus = v.billingRefreshStatus;
    }
    const identity = record(v.identity), account = record(v.account), maskedPhone = string(identity.maskedPhone), memberId = string(identity.memberId);
    if (!memberId || !/^(?:\d{3}\*{4}\d{4}|\*{4})$/.test(maskedPhone) || !effective.includes(account.effectiveStatus) || typeof account.canTopup !== 'boolean' || typeof account.canLogin !== 'boolean')
        throw rejected();
    return { ...base, identity: { memberId, maskedPhone }, availableCny: decimal(v.availableCny), account: { effectiveStatus: account.effectiveStatus, canTopup: account.canTopup, canLogin: account.canLogin, reservedCny: decimal(account.reservedCny), accessCode: string(account.accessCode), nextAction: string(account.nextAction), topupReason: account.topupReason === null ? null : string(account.topupReason) } };
}
/** Register a Remote even when native/BYOK has no owner; no endpoint is inferred. */
let MembershipController = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _getDisplay_decorators;
    let _getOperation_decorators;
    let _cancelOperation_decorators;
    let _requestSms_decorators;
    let _login_decorators;
    let _loginPassword_decorators;
    let _loginSaved_decorators;
    let _forgetSavedAccount_decorators;
    let _checkConnection_decorators;
    let _recoverUsage_decorators;
    let _readUsageReceipt_decorators;
    let _replayFinalizedUsage_decorators;
    let _refresh_decorators;
    let _logout_decorators;
    let _ledgerPage_decorators;
    let _ledgerDetail_decorators;
    let _notifications_decorators;
    let _turnRequests_decorators;
    let _turnRequestLedgerPage_decorators;
    return class MembershipController extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _getDisplay_decorators = [Remote];
            _getOperation_decorators = [Remote];
            _cancelOperation_decorators = [Remote];
            _requestSms_decorators = [Remote];
            _login_decorators = [Remote];
            _loginPassword_decorators = [Remote];
            _loginSaved_decorators = [Remote];
            _forgetSavedAccount_decorators = [Remote];
            _checkConnection_decorators = [Remote];
            _recoverUsage_decorators = [Remote];
            _readUsageReceipt_decorators = [Remote];
            _replayFinalizedUsage_decorators = [Remote];
            _refresh_decorators = [Remote];
            _logout_decorators = [Remote];
            _ledgerPage_decorators = [Remote];
            _ledgerDetail_decorators = [Remote];
            _notifications_decorators = [Remote];
            _turnRequests_decorators = [Remote];
            _turnRequestLedgerPage_decorators = [Remote];
            __esDecorate(this, null, _getDisplay_decorators, { kind: "method", name: "getDisplay", static: false, private: false, access: { has: obj => "getDisplay" in obj, get: obj => obj.getDisplay }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _getOperation_decorators, { kind: "method", name: "getOperation", static: false, private: false, access: { has: obj => "getOperation" in obj, get: obj => obj.getOperation }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _cancelOperation_decorators, { kind: "method", name: "cancelOperation", static: false, private: false, access: { has: obj => "cancelOperation" in obj, get: obj => obj.cancelOperation }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _requestSms_decorators, { kind: "method", name: "requestSms", static: false, private: false, access: { has: obj => "requestSms" in obj, get: obj => obj.requestSms }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _login_decorators, { kind: "method", name: "login", static: false, private: false, access: { has: obj => "login" in obj, get: obj => obj.login }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _loginPassword_decorators, { kind: "method", name: "loginPassword", static: false, private: false, access: { has: obj => "loginPassword" in obj, get: obj => obj.loginPassword }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _loginSaved_decorators, { kind: "method", name: "loginSaved", static: false, private: false, access: { has: obj => "loginSaved" in obj, get: obj => obj.loginSaved }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _forgetSavedAccount_decorators, { kind: "method", name: "forgetSavedAccount", static: false, private: false, access: { has: obj => "forgetSavedAccount" in obj, get: obj => obj.forgetSavedAccount }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _checkConnection_decorators, { kind: "method", name: "checkConnection", static: false, private: false, access: { has: obj => "checkConnection" in obj, get: obj => obj.checkConnection }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _recoverUsage_decorators, { kind: "method", name: "recoverUsage", static: false, private: false, access: { has: obj => "recoverUsage" in obj, get: obj => obj.recoverUsage }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _readUsageReceipt_decorators, { kind: "method", name: "readUsageReceipt", static: false, private: false, access: { has: obj => "readUsageReceipt" in obj, get: obj => obj.readUsageReceipt }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _replayFinalizedUsage_decorators, { kind: "method", name: "replayFinalizedUsage", static: false, private: false, access: { has: obj => "replayFinalizedUsage" in obj, get: obj => obj.replayFinalizedUsage }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _refresh_decorators, { kind: "method", name: "refresh", static: false, private: false, access: { has: obj => "refresh" in obj, get: obj => obj.refresh }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _logout_decorators, { kind: "method", name: "logout", static: false, private: false, access: { has: obj => "logout" in obj, get: obj => obj.logout }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _ledgerPage_decorators, { kind: "method", name: "ledgerPage", static: false, private: false, access: { has: obj => "ledgerPage" in obj, get: obj => obj.ledgerPage }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _ledgerDetail_decorators, { kind: "method", name: "ledgerDetail", static: false, private: false, access: { has: obj => "ledgerDetail" in obj, get: obj => obj.ledgerDetail }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _notifications_decorators, { kind: "method", name: "notifications", static: false, private: false, access: { has: obj => "notifications" in obj, get: obj => obj.notifications }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _turnRequests_decorators, { kind: "method", name: "turnRequests", static: false, private: false, access: { has: obj => "turnRequests" in obj, get: obj => obj.turnRequests }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _turnRequestLedgerPage_decorators, { kind: "method", name: "turnRequestLedgerPage", static: false, private: false, access: { has: obj => "turnRequestLedgerPage" in obj, get: obj => obj.turnRequestLedgerPage }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        constructor(ctx) {
            super(ctx, 'membershipController', { namespace: 'membership' });
            __runInitializers(this, _instanceExtraInitializers);
        }
        /** Generated object codecs may strip keys; inspect the original call before owner admission. */
        captureOperation(value, method, expectedMemberId) {
            const invocation = this.ctx.invocation;
            const query = method === 'getOperation' || method === 'cancelOperation';
            let raw = value;
            if (invocation) {
                if (invocation.service !== 'membershipController' || invocation.request.namespace !== 'membership' || invocation.request.method !== method)
                    throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
                raw = invocation.request.args[query ? 'ref' : 'operation'];
            }
            if (!query && raw === undefined && value === undefined)
                return undefined;
            const mutation = query ? undefined : method;
            const captured = operationRef(raw, mutation, expectedMemberId), decoded = operationRef(value, mutation, expectedMemberId);
            if (captured.id !== decoded.id || captured.scope !== decoded.scope || captured.method !== decoded.method || captured.expectedMemberId !== decoded.expectedMemberId)
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            return captured;
        }
        /** Return a safe snapshot, or explicit unavailable while the trusted owner is absent. */
        getDisplay() {
            const owner = this.ctx.get('membershipSession');
            return owner ? safeDisplay(owner.getDisplay()) : { schemaVersion: 1, revision: 0, status: 'unavailable', identity: null, availableCny: null };
        }
        /** Read only the original owner's in-memory evidence; never infer it from the current display. */
        async getOperation(ref) {
            const captured = this.captureOperation(ref, 'getOperation');
            if (!captured)
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            const unknown = { ref: captured, state: 'unknown' };
            const codec = this.ctx.get('typert')?.local.get('membership/getOperation')?.result;
            if (!codec || codec.mode !== 'strict')
                throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
            const project = (value) => {
                try {
                    return codec.create().parse(value);
                }
                catch {
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                }
            };
            const registration = this.ctx.reflect._getImpl('membershipSession');
            if (!registration)
                return project(unknown);
            const ownerValue = registration.value;
            const current = () => this.ctx.reflect._getImpl('membershipSession') === registration && registration.value === ownerValue;
            try {
                const owner = this.ctx.get('membershipSession');
                if (!owner || typeof owner.getOperation !== 'function' || !current())
                    return project(unknown);
                const result = await owner.getOperation(captured);
                if (!current())
                    return project(unknown);
                const safe = project(safeOperation(result, captured));
                return current() ? safe : project(unknown);
            }
            catch {
                if (!current())
                    return project(unknown);
                throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
            }
        }
        /** Request cancellation of the original attempt; only its later operation receipt establishes completion. */
        async cancelOperation(ref) {
            const captured = this.captureOperation(ref, 'cancelOperation');
            if (!captured)
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            const unknown = { ref: captured, decision: 'unknown' };
            const codec = this.ctx.get('typert')?.local.get('membership/cancelOperation')?.result;
            if (!codec || codec.mode !== 'strict')
                throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
            const project = (value) => {
                try {
                    return codec.create().parse(value);
                }
                catch {
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                }
            };
            const registration = this.ctx.reflect._getImpl('membershipSession');
            if (!registration)
                return project(unknown);
            const ownerValue = registration.value;
            const current = () => this.ctx.reflect._getImpl('membershipSession') === registration && registration.value === ownerValue;
            try {
                const owner = this.ctx.get('membershipSession');
                if (!owner || typeof owner.cancelOperation !== 'function' || !current())
                    return project(unknown);
                const value = record(await owner.cancelOperation(captured));
                if (!current())
                    return project(unknown);
                const echo = operationRef(value.ref);
                if (echo.id !== captured.id || echo.scope !== captured.scope || echo.method !== captured.method || echo.expectedMemberId !== captured.expectedMemberId)
                    return project(unknown);
                const login = ['login', 'loginPassword', 'loginSaved'].includes(captured.method);
                if ((value.decision === 'requested' && !login)
                    || (value.decision === 'not_cancellable' && (value.reason === 'method_not_supported' ? login : !login)))
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                let safe;
                if (value.decision === 'requested' || value.decision === 'settled' || value.decision === 'unknown')
                    safe = { ref: captured, decision: value.decision };
                else if (value.decision === 'not_cancellable' && (value.reason === 'cleanup_pending' || value.reason === 'commit_started' || value.reason === 'method_not_supported'))
                    safe = { ref: captured, decision: value.decision, reason: value.reason };
                else
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                const result = project(safe);
                return current() ? result : project(unknown);
            }
            catch {
                if (!current())
                    return project(unknown);
                throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
            }
        }
        /** Request a code for the form's phone, bound to its observed member. Never return the code. */
        async requestSms(phone, expectedMemberId, operation) {
            const captured = this.captureOperation(operation, 'requestSms', expectedMemberId);
            if (!captured && !/^1\d{10}$/.test(phone))
                throw rejected('MEMBERSHIP_PHONE_INVALID');
            return this.invoke(async (owner) => { const result = record(await (captured ? owner.requestSms(phone, expectedMemberId, captured) : owner.requestSms(phone, expectedMemberId))); if (result.sent !== true || typeof result.expiresAt !== 'string' || !Number.isFinite(Date.parse(result.expiresAt)))
                throw rejected(); return { sent: true, expiresAt: result.expiresAt }; }, captured);
        }
        /** ROOT verifies and persists a login. This adapter receives no token or raw identity response. */
        async login(phone, code, expectedMemberId, operation) {
            const captured = this.captureOperation(operation, 'login', expectedMemberId);
            if (!captured && (!/^1\d{10}$/.test(phone) || !/^\d{6}$/.test(code)))
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            await this.invoke(owner => captured ? owner.login(phone, code, expectedMemberId, captured) : owner.login(phone, code, expectedMemberId), captured);
        }
        /** Password goes only to the trusted Host owner; no credential response crosses Remote. */
        async loginPassword(phone, password, expectedMemberId, operation, acknowledgeUnconfirmedLogout, rememberPassword) {
            const captured = this.captureOperation(operation, 'loginPassword', expectedMemberId);
            const raw = this.ctx.invocation?.request.args.acknowledgeUnconfirmedLogout;
            if ((rememberPassword !== undefined && typeof rememberPassword !== 'boolean')
                || this.ctx.invocation && this.ctx.invocation.request.args.rememberPassword !== rememberPassword)
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            if ((acknowledgeUnconfirmedLogout !== undefined && typeof acknowledgeUnconfirmedLogout !== 'boolean')
                || (this.ctx.invocation && (raw !== acknowledgeUnconfirmedLogout || (raw !== undefined && typeof raw !== 'boolean')))
                || (acknowledgeUnconfirmedLogout === true && (!captured || expectedMemberId !== null)))
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            if (!captured && (typeof phone !== 'string' || !/^1\d{10}$/.test(phone) || typeof password !== 'string' || !password.length))
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            await this.invoke(async (owner) => {
                if (typeof owner.loginPassword !== 'function')
                    throw rejected('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE');
                if (acknowledgeUnconfirmedLogout === true) {
                    const display = safeDisplay(owner.getDisplay());
                    if (display.priorLogoutRecoveryAvailable !== true || display.operationScope !== captured.scope)
                        throw rejected('MEMBERSHIP_SESSION_CHANGED');
                }
                await owner.loginPassword(phone, password, expectedMemberId, captured, acknowledgeUnconfirmedLogout, rememberPassword);
            }, captured);
        }
        async loginSaved(accountId, expectedMemberId, operation, acknowledgeUnconfirmedLogout) {
            const captured = this.captureOperation(operation, 'loginSaved', expectedMemberId);
            if (typeof accountId !== 'string' || (acknowledgeUnconfirmedLogout !== undefined && typeof acknowledgeUnconfirmedLogout !== 'boolean')
                || this.ctx.invocation && this.ctx.invocation.request.args.acknowledgeUnconfirmedLogout !== acknowledgeUnconfirmedLogout
                || acknowledgeUnconfirmedLogout === true && (!captured || expectedMemberId !== null))
                throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID');
            await this.invoke(async (owner) => {
                if (typeof owner.loginSaved !== 'function')
                    throw rejected('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE');
                if (acknowledgeUnconfirmedLogout === true) {
                    const display = safeDisplay(owner.getDisplay());
                    if (display.priorLogoutRecoveryAvailable !== true || display.operationScope !== captured.scope)
                        throw rejected('MEMBERSHIP_SESSION_CHANGED');
                }
                await owner.loginSaved(accountId, expectedMemberId, captured, acknowledgeUnconfirmedLogout);
            }, captured);
        }
        async forgetSavedAccount(accountId, expectedMemberId, operation) {
            const captured = this.captureOperation(operation, 'forgetSavedAccount', expectedMemberId);
            await this.invoke(async (owner) => {
                if (typeof owner.forgetSavedAccount !== 'function')
                    throw rejected('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE');
                await owner.forgetSavedAccount(accountId, expectedMemberId, captured);
            }, captured);
        }
        /** Check the captured identity, wallet and account using read-only SDK requests. */
        async checkConnection(expectedMemberId, expectedRevision) {
            return this.read('checkConnection', expectedMemberId, expectedRevision, owner => owner.checkConnection(expectedMemberId, expectedRevision));
        }
        /** Explicitly attempt recovery for this identity; this receipt does not confirm settlement or an empty queue. */
        async recoverUsage(expectedMemberId, expectedRevision) {
            return this.read('recoverUsage', expectedMemberId, expectedRevision, owner => {
                if (typeof owner.recoverUsage !== 'function')
                    throw rejected('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE');
                return owner.recoverUsage(expectedMemberId, expectedRevision);
            });
        }
        /** Read the original local archive only; neither a new usage body nor a URL is accepted. */
        async readUsageReceipt(requestId, expectedMemberId, expectedRevision) {
            this.captureUsageReceiptRequest('readUsageReceipt', requestId, expectedMemberId, expectedRevision);
            return this.read('readUsageReceipt', expectedMemberId, expectedRevision, owner => {
                if (typeof owner.readUsageReceipt !== 'function')
                    throw rejected('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE');
                return owner.readUsageReceipt(requestId, expectedMemberId, expectedRevision);
            }, value => value.receipt.requestId === requestId);
        }
        /** Explicitly replay only the finalized request's archived SHA; the SDK owns claim and dispatch. */
        async replayFinalizedUsage(requestId, expectedBodySha, expectedMemberId, expectedRevision) {
            this.captureUsageReceiptRequest('replayFinalizedUsage', requestId, expectedMemberId, expectedRevision, expectedBodySha);
            return this.read('replayFinalizedUsage', expectedMemberId, expectedRevision, owner => {
                if (typeof owner.replayFinalizedUsage !== 'function')
                    throw rejected('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE');
                return owner.replayFinalizedUsage(requestId, expectedBodySha, expectedMemberId, expectedRevision);
            }, value => value.replay.requestId === requestId && value.replay.bodySha256 === expectedBodySha);
        }
        /** Compare raw arguments before generated codecs can strip an extra payload or credential. */
        captureUsageReceiptRequest(method, requestId, expectedMemberId, expectedRevision, expectedBodySha) {
            if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
                || (method === 'replayFinalizedUsage' && (typeof expectedBodySha !== 'string' || !/^[a-f0-9]{64}$/.test(expectedBodySha))))
                throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
            const invocation = this.ctx.invocation;
            if (!invocation)
                return;
            const expected = method === 'readUsageReceipt' ? { requestId, expectedMemberId, expectedRevision } : { requestId, expectedBodySha, expectedMemberId, expectedRevision };
            const raw = invocation.request.args;
            if (invocation.service !== 'membershipController' || invocation.request.namespace !== 'membership' || invocation.request.method !== method
                || !raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== Object.keys(expected).length
                || Object.keys(raw).some(key => !Object.hasOwn(expected, key) || raw[key] !== expected[key]))
                throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
        }
        /** Refresh only the member observed by the initiating renderer. */
        async refresh(expectedMemberId, operation) {
            const captured = this.captureOperation(operation, 'refresh', expectedMemberId);
            await this.invoke(owner => captured ? owner.refresh(expectedMemberId, captured) : owner.refresh(expectedMemberId), captured);
        }
        /** Preserve the distinction between local clearing and confirmed server revocation. */
        async logout(expectedMemberId, operation) {
            const captured = this.captureOperation(operation, 'logout', expectedMemberId);
            return this.invoke(async (owner) => { const v = record(await (captured ? owner.logout(expectedMemberId, captured) : owner.logout(expectedMemberId))); if (v.local !== 'signed_out' || !['revoked', 'unconfirmed', 'not_requested'].includes(v.remote))
                throw rejected(); return { local: 'signed_out', remote: v.remote }; }, captured);
        }
        /** Read a member-bound page; only the SDK chooses HTTP and normalizes filters. */
        async ledgerPage(filters, cursor, expectedMemberId, expectedRevision) {
            return this.read('ledgerPage', expectedMemberId, expectedRevision, owner => owner.ledgerPage(filters, cursor === null ? undefined : cursor, expectedMemberId, expectedRevision));
        }
        /** Preserve request, usage and stored-price provenance without reconstructing it. */
        async ledgerDetail(id, expectedMemberId, expectedRevision) {
            return this.read('ledgerDetail', expectedMemberId, expectedRevision, owner => owner.ledgerDetail(id, expectedMemberId, expectedRevision));
        }
        /** Current open notification snapshot; no acknowledgement or inferred ledger link. */
        async notifications(expectedMemberId, expectedRevision) {
            return this.read('notifications', expectedMemberId, expectedRevision, owner => owner.notifications(expectedMemberId, expectedRevision));
        }
        /** Enumerate protected original main-call links without inferring a total. */
        async turnRequests(query, expectedMemberId, expectedRevision) {
            const captured = this.turnQuery(query);
            return this.read('turnRequests', expectedMemberId, expectedRevision, owner => owner.turnRequests(captured, expectedMemberId, expectedRevision), value => this.sameTurn(value, captured));
        }
        /** Keep the exact original request and cursor; existing detail reads take actual ledger IDs. */
        async turnRequestLedgerPage(query, requestId, cursor, expectedMemberId, expectedRevision) {
            const captured = this.turnQuery(query);
            if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))
                throw rejected('MEMBERSHIP_LEDGER_QUERY_INVALID');
            const canonical = requestId.toLowerCase();
            return this.read('turnRequestLedgerPage', expectedMemberId, expectedRevision, owner => owner.turnRequestLedgerPage(captured, canonical, cursor === null ? undefined : cursor, expectedMemberId, expectedRevision), value => this.sameTurn(value, captured) && value.requestId === canonical);
        }
        turnQuery(query) {
            if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).some(key => key !== 'sessionId' && key !== 'turnStartSeq') || typeof query.sessionId !== 'string' || !query.sessionId.trim() || query.sessionId.length > 200 || !Number.isSafeInteger(query.turnStartSeq) || query.turnStartSeq < 0)
                throw rejected('MEMBERSHIP_LEDGER_QUERY_INVALID');
            return Object.freeze({ sessionId: query.sessionId, turnStartSeq: query.turnStartSeq });
        }
        sameTurn(value, query) {
            const echo = value.query;
            return !!echo && echo.sessionId === query.sessionId && echo.turnStartSeq === query.turnStartSeq;
        }
        checkRead(memberId, revision) {
            if (typeof memberId !== 'string' || !memberId || memberId.length > 200 || !Number.isSafeInteger(revision) || revision < 0)
                throw rejected('MEMBERSHIP_READ_SESSION_CHANGED');
            const display = this.getDisplay();
            if (display.status !== 'authenticated' || !display.identity)
                throw rejected('MEMBERSHIP_LOGIN_REQUIRED');
            if (display.identity.memberId !== memberId || display.revision !== revision)
                throw rejected('MEMBERSHIP_READ_SESSION_CHANGED');
        }
        async read(method, memberId, revision, call, matches) {
            let assertCurrent;
            try {
                this.checkRead(memberId, revision);
                const owner = this.ctx.get('membershipSession');
                if (!owner)
                    throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
                // Cordis returns a scoped proxy. Bind the original registration and value,
                // so replacing or withdrawing that owner invalidates both late outcomes.
                const registration = this.ctx.reflect._getImpl('membershipSession');
                if (!registration)
                    throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
                const ownerValue = registration.value;
                assertCurrent = () => {
                    if (this.ctx.reflect._getImpl('membershipSession') !== registration || registration.value !== ownerValue)
                        throw rejected('MEMBERSHIP_READ_SESSION_CHANGED');
                    try {
                        this.checkRead(memberId, revision);
                    }
                    catch {
                        throw rejected('MEMBERSHIP_READ_SESSION_CHANGED');
                    }
                };
                assertCurrent();
                // An explicit command must have a strict outgoing codec before it can cause effects.
                if ((method === 'recoverUsage' || method === 'readUsageReceipt' || method === 'replayFinalizedUsage')
                    && this.ctx.get('typert')?.local.get(`membership/${method}`)?.result?.mode !== 'strict')
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                const result = await call(owner);
                assertCurrent();
                if (!result || typeof result !== 'object' || !('memberId' in result) || !('revision' in result) || result.memberId !== memberId || result.revision !== revision)
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                // Gateway deliberately skips output decoding. Project through its official generated codec here, before JSON serialization.
                const codec = this.ctx.get('typert')?.local.get(`membership/${method}`)?.result;
                if (!codec || codec.mode !== 'strict')
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                try {
                    const value = codec.create().parse(result);
                    if (matches && !matches(value))
                        throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                    return value;
                }
                catch {
                    throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');
                }
            }
            catch (error) {
                // Never present an old owner's failure as the current account's error.
                assertCurrent?.();
                const failure = error;
                let code = failure?.code === 'membership/rejected' ? failure.details?.reason : failure?.code;
                // Keep receipt internals out of the existing client error/translation contract.
                if (method === 'readUsageReceipt' || method === 'replayFinalizedUsage') {
                    if (code === 'MEMBERSHIP_USAGE_RECEIPT_UNAVAILABLE')
                        code = 'MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE';
                    else if (code === 'MEMBERSHIP_USAGE_RECEIPT_QUERY_INVALID' || code === 'MEMBERSHIP_USAGE_RECEIPT_CONTRACT_INVALID')
                        code = 'MEMBERSHIP_READ_CONTRACT_INVALID';
                }
                const reason = readFailures.find(item => item === code);
                throw rejected(reason ?? (method === 'recoverUsage' || method === 'replayFinalizedUsage' ? 'MEMBERSHIP_USAGE_RECOVERY_FAILED' : 'MEMBERSHIP_READ_FAILED'));
            }
        }
        async invoke(call, operation) {
            const owner = this.ctx.get('membershipSession');
            if (!owner || (operation && typeof owner.getOperation !== 'function'))
                throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE');
            try {
                return await call(owner);
            }
            catch (error) {
                const code = error?.code;
                const detail = error?.details?.reason;
                const reason = failures.find(item => item === (code === 'membership/rejected' ? detail : code));
                throw rejected(reason);
            }
        }
    };
})();
export { MembershipController };
export default MembershipController;
//# sourceMappingURL=host.js.map