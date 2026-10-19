const fail = (code) => { throw new Error(code); };
const forbidden = /^(apiKeyEnv|apiKey|key|keyDraft|token|secret|password|authorization|headers|env|__proto__|prototype|constructor)$/i;
function safe(value, depth = 0) {
    if (depth > 24)
        fail('saveUnavailable');
    if (value === null || ['string', 'boolean'].includes(typeof value) || typeof value === 'number' && Number.isFinite(value))
        return;
    if (Array.isArray(value)) {
        value.forEach(v => safe(v, depth + 1));
        return;
    }
    if (!value || typeof value !== 'object')
        return fail('saveUnavailable');
    for (const [key, child] of Object.entries(value)) {
        if (forbidden.test(key))
            fail('saveUnavailable');
        safe(child, depth + 1);
    }
}
const tuple = (p) => JSON.stringify([p.operationId, p.ns, p.settingsPath, p.expectedRevision, p.credentialRef, p.requiresWrite]);
const sameRequest = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function createProviderSave(ctx) {
    const source = () => ctx.uiWorkspace?.directoryAccess;
    const access = () => source()?.getSnapshot();
    const subscribe = (listener) => source()?.subscribe?.(listener) ?? (() => { });
    const capture = () => {
        const now = access();
        if (!now?.allowed || !now.ownerKey || !now.generation)
            return fail('saveMemberChanged');
        return { ownerKey: now.ownerKey, generation: now.generation };
    };
    const check = (who) => {
        const now = capture();
        if (now.ownerKey !== who.ownerKey || now.generation !== who.generation)
            fail('saveMemberChanged');
    };
    const storageKey = (who) => 'baishang.model-provider-save.v1:' + encodeURIComponent(who.ownerKey);
    const validateView = (value, request) => {
        if (!value || value.operationId !== request.operationId || value.ns !== request.ns
            || JSON.stringify(value.settingsPath) !== JSON.stringify(request.settingsPath) || value.expectedRevision !== request.expectedRevision
            || value.requiresWrite !== request.rotateCredential || value.verification !== 'not-run'
            || !['prepared', 'activation-unknown', 'active'].includes(value.status)
            || value.parameters !== (value.status === 'active' ? 'saved' : value.status === 'prepared' ? 'pending' : 'unknown')
            || !['not-requested', 'unconfirmed', 'confirmed'].includes(value.credential)
            || (value.requiresWrite ? value.credential === 'not-requested' || value.status === 'active' && value.credential !== 'confirmed' : value.credential !== 'not-requested')
            || (value.requiresWrite ? !/^BAISHANG_MODEL_[0-9A-F]{32}_API_KEY$/.test(value.credentialRef ?? '')
                : value.credentialRef !== null && typeof value.credentialRef !== 'string'))
            fail('saveUnknown');
    };
    const read = (who) => {
        check(who);
        try {
            const raw = localStorage.getItem(storageKey(who));
            if (!raw)
                return null;
            if (raw.length > 131072)
                fail('saveUnavailable');
            const row = JSON.parse(raw);
            if (row.version !== 1 || typeof row.editor !== 'string' || row.editor.length > 256
                || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(row.request.operationId)
                || !['prepareRejected', 'rejectedClosed', 'prepareUnknown', 'prepared', 'writeUnknown', 'credentialSaved', 'activateUnknown', 'complete'].includes(row.phase)
                || !Number.isSafeInteger(row.request.expectedRevision) || !Array.isArray(row.request.settingsPath)
                || !Array.isArray(row.request.ops) || typeof row.request.rotateCredential !== 'boolean')
                fail('saveUnavailable');
            safe(row.draft);
            safe(row.request.ops);
            if (['prepareRejected', 'rejectedClosed'].includes(row.phase) && row.pending !== null)
                fail('saveUnavailable');
            if (row.pending)
                validateView(row.pending, row.request);
            else if (!['prepareUnknown', 'prepareRejected', 'rejectedClosed'].includes(row.phase))
                fail('saveUnavailable');
            return row;
        }
        catch {
            return fail('saveUnavailable');
        }
    };
    const write = (who, row) => {
        check(who);
        safe(row.draft);
        safe(row.request.ops);
        const copy = structuredClone(row), raw = JSON.stringify(copy);
        if (raw.length > 131072)
            fail('saveUnavailable');
        try {
            localStorage.setItem(storageKey(who), raw);
            if (localStorage.getItem(storageKey(who)) !== raw)
                fail('saveUnavailable');
        }
        catch {
            return fail('saveUnavailable');
        }
        check(who);
        return copy;
    };
    const locked = async (who, run) => {
        if (!navigator.locks?.request)
            return fail('saveUnavailable');
        const controller = new AbortController();
        const guard = () => { if (controller.signal.aborted)
            fail('saveMemberChanged'); check(who); };
        const stop = subscribe(() => { try {
            check(who);
        }
        catch {
            controller.abort();
        } });
        let rejectAborted = () => { };
        const aborted = new Promise((_resolve, reject) => {
            rejectAborted = () => reject(Error('saveMemberChanged'));
            controller.signal.addEventListener('abort', rejectAborted, { once: true });
        });
        // A queued lock can be aborted before its callback installs the race.
        void aborted.catch(() => { });
        try {
            guard();
            // Aborting a granted Web Lock does not release it. Settle its callback
            // while each late Remote continuation still checks this aborted guard.
            return await navigator.locks.request(storageKey(who), { signal: controller.signal }, () => {
                guard();
                return Promise.race([run(guard), aborted]);
            });
        }
        catch (error) {
            if (controller.signal.aborted)
                return fail('saveMemberChanged');
            throw error;
        }
        finally {
            stop();
            controller.signal.removeEventListener('abort', rejectAborted);
        }
    };
    const original = (who, expected) => {
        const row = read(who);
        if (!row || row.editor !== expected.editor || !sameRequest(row.request, expected.request)
            || expected.pending && (!row.pending || tuple(row.pending) !== tuple(expected.pending)))
            return fail('saveConflict');
        return row;
    };
    const receive = async (who, promise, guard, preparedRequest) => {
        let result;
        try {
            result = await promise;
        }
        catch {
            guard();
            return fail('saveUnknown');
        }
        guard();
        if (!result.ok) {
            const message = result.error.message;
            // Only this exact prepare refusal proves no Host op/ref was persisted and no Key dispatched.
            // Query absence, generic rejection and transport errors are deliberately not release evidence.
            if (preparedRequest && result.error.code === 'settings/conflict' && message === 'SETTINGS_CONFLICT') {
                const row = original(who, preparedRequest);
                if (row.phase !== 'prepareUnknown' || row.pending !== null)
                    return fail('saveConflict');
                write(who, { ...row, phase: 'prepareRejected' });
            }
            if (message === 'SECURE_STORAGE_UNAVAILABLE')
                return fail('saveSecureUnavailable');
            if (/CONFLICT|NOT_OWNED|PENDING_USE_ORIGINAL/.test(message) || result.error.code === 'settings/conflict')
                return fail('saveConflict');
            return fail('saveUnknown');
        }
        return result.value;
    };
    const confirm = async (row, guard) => {
        guard();
        const ref = row.pending?.credentialRef;
        if (!ref || typeof ctx.remote.credentials.queryWrite !== 'function')
            return fail('saveSecureUnavailable');
        let result;
        try {
            result = await ctx.remote.credentials.queryWrite(ref, row.request.operationId);
        }
        catch {
            guard();
            return fail('saveUnknown');
        }
        guard();
        if (!result.ok)
            return fail(result.error.message === 'SECURE_STORAGE_UNAVAILABLE' ? 'saveSecureUnavailable' : 'saveUnknown');
        if (result.value.ref !== ref || result.value.operationId !== row.request.operationId)
            return fail('saveUnknown');
        return result.value.status === 'confirmed';
    };
    const activate = async (who, row, guard) => {
        guard();
        row = write(who, { ...row, phase: 'activateUnknown' });
        const pending = await receive(who, ctx.remote.settings.activateProviderSave(row.request.operationId), guard);
        validateView(pending, row.request);
        if (!row.pending || tuple(pending) !== tuple(row.pending))
            return fail('saveConflict');
        return write(who, { ...row, pending, phase: pending.status === 'active' ? 'complete' : 'activateUnknown' });
    };
    return {
        capture, check, read, access, subscribe,
        refresh: (who, ns) => locked(who, async (guard) => {
            guard();
            let result;
            try {
                result = await ctx.remote.settings.describe();
            }
            catch {
                guard();
                return fail('saveUnavailable');
            }
            guard();
            if (!result.ok || !result.value.writable)
                return fail('saveUnavailable');
            const namespace = result.value.namespaces.find(view => view.ns === ns);
            if (!namespace || !Number.isSafeInteger(namespace.revision))
                return fail('saveUnavailable');
            return { namespace, record: read(who) };
        }),
        start: (who, editor, request, draft, key, onOperation, onConfirmed) => locked(who, async (guard) => {
            const previous = read(who);
            if (previous && !['complete', 'rejectedClosed'].includes(previous.phase))
                return fail('saveConflict');
            safe(draft);
            safe(request.ops);
            if (request.rotateCredential !== Boolean(key))
                return fail('saveConflict');
            if (typeof ctx.remote.settings.prepareProviderSave !== 'function' || typeof ctx.remote.settings.readProviderSave !== 'function'
                || typeof ctx.remote.settings.activateProviderSave !== 'function')
                return fail('saveUnavailable');
            let row = write(who, { version: 1, editor, request: { ...request, operationId: crypto.randomUUID() }, draft, phase: 'prepareUnknown', pending: null });
            onOperation(row);
            guard();
            const pending = await receive(who, ctx.remote.settings.prepareProviderSave(row.request), guard, row);
            validateView(pending, row.request);
            if (pending.status !== 'prepared')
                return fail('saveUnknown');
            row = write(who, { ...row, pending, phase: 'prepared' });
            if (pending.requiresWrite) {
                if (typeof ctx.remote.credentials.queryWrite !== 'function')
                    return fail('saveSecureUnavailable');
                row = write(who, { ...row, phase: 'writeUnknown' });
                let result;
                try {
                    result = await ctx.remote.credentials.set(pending.credentialRef, key, row.request.operationId);
                }
                catch {
                    guard();
                    return fail('saveUnknown');
                }
                guard();
                if (!result.ok)
                    return fail(result.error.message === 'SECURE_STORAGE_UNAVAILABLE' ? 'saveSecureUnavailable' : 'saveUnknown');
                if (!await confirm(row, guard))
                    return fail('saveUnknown');
                onConfirmed?.(row);
                guard();
            }
            row = write(who, { ...row, phase: 'credentialSaved' });
            return activate(who, row, guard);
        }),
        recoverRejected: (who, expected) => locked(who, async (guard) => {
            const row = original(who, expected);
            if (row.phase !== 'prepareRejected' || row.pending !== null)
                return fail('saveConflict');
            check(who);
            let result;
            try {
                result = await ctx.remote.settings.describe();
            }
            catch {
                guard();
                return fail('saveUnavailable');
            }
            guard();
            if (!result.ok || !result.value.writable)
                return fail('saveUnavailable');
            const namespace = result.value.namespaces.find(view => view.ns === row.request.ns);
            if (!namespace || !Number.isSafeInteger(namespace.revision))
                return fail('saveUnavailable');
            const current = original(who, row);
            if (current.phase !== 'prepareRejected' || current.pending !== null)
                return fail('saveConflict');
            return { record: write(who, { ...current, phase: 'rejectedClosed' }), namespace };
        }),
        query: (who, expected, onConfirmed) => locked(who, async (guard) => {
            let row = original(who, expected);
            const pending = await receive(who, ctx.remote.settings.readProviderSave(row.request.operationId), guard);
            validateView(pending, row.request);
            if (row.pending && tuple(pending) !== tuple(row.pending))
                return fail('saveConflict');
            row = { ...row, pending, phase: pending.status === 'active' ? 'complete' : pending.status === 'activation-unknown' ? 'activateUnknown' : row.phase };
            const confirmed = pending.requiresWrite && await confirm(row, guard);
            if (confirmed) {
                onConfirmed?.(row);
                guard();
            }
            if (row.phase !== 'complete' && row.phase !== 'activateUnknown' && (!pending.requiresWrite || confirmed)) {
                row = { ...row, phase: 'credentialSaved' };
            }
            return write(who, row);
        }),
        activate: (who, expected) => locked(who, async (guard) => {
            const row = original(who, expected);
            if (row.phase !== 'credentialSaved')
                return fail('saveUnknown');
            return activate(who, row, guard);
        }),
    };
}
//# sourceMappingURL=provider-save.js.map