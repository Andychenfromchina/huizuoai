import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/** Local editor state follows access events; only the original non-secret journal is recovered. */
import { useEffect, useRef, useState } from 'react';
const released = (row) => !row || row.phase === 'complete' || row.phase === 'rejectedClosed';
const failureKey = (reason) => {
    const key = reason instanceof Error ? reason.message : '';
    return ['saveUnavailable', 'saveConflict', 'saveUnknown', 'saveSecureUnavailable', 'saveMemberChanged'].includes(key) ? key : 'saveUnknown';
};
export function useProviderSave(operations, editor, t, onRecovered, lifecycle) {
    const save = operations.providerSave;
    const callbacks = useRef({ onRecovered, lifecycle, t });
    callbacks.current = { onRecovered, lifecycle, t };
    const [initial] = useState(() => {
        const access = save?.access();
        try {
            if (!save)
                throw Error('saveUnavailable');
            const owner = save.capture(), row = save.read(owner);
            if (row && !['complete', 'prepareRejected', 'rejectedClosed'].includes(row.phase) && row.editor !== editor)
                throw Error('saveConflict');
            return { access, owner, row: row?.phase === 'complete' || row?.phase === 'rejectedClosed' && row.editor !== editor ? null : row, error: undefined };
        }
        catch (reason) {
            return { access, owner: null, row: null, error: failureKey(reason) };
        }
    });
    const [record, setRecord] = useState(initial.row);
    const [error, setError] = useState(initial.error && t(initial.error));
    const [busy, setBusy] = useState(false);
    const [accessReady, setAccessReady] = useState(Boolean(initial.owner));
    const [ownerGeneration, setOwnerGeneration] = useState(initial.owner?.generation);
    const owner = useRef(initial.owner);
    const knownOwner = useRef(initial.access?.ownerKey ?? null);
    const seenAccess = useRef(initial.access);
    const alive = useRef(true), closed = useRef(false), token = useRef(0), inFlight = useRef(false);
    const confirmation = useRef(null);
    const current = (who, id) => {
        if (!alive.current || closed.current || !save || token.current !== id)
            return false;
        try {
            save.check(who);
            return true;
        }
        catch {
            return false;
        }
    };
    const confirmed = (who, id, row) => {
        const submitted = confirmation.current;
        if (!current(who, id) || !submitted || submitted.ownerKey !== who.ownerKey || submitted.operationId !== row.request.operationId)
            return;
        confirmation.current = null;
        submitted.confirm();
    };
    const refresh = async () => {
        if (!save || closed.current)
            return;
        const id = ++token.current;
        inFlight.current = true;
        owner.current = null;
        setAccessReady(false);
        setBusy(true);
        setError(undefined);
        let who;
        try {
            who = save.capture();
            if (knownOwner.current !== null && knownOwner.current !== who.ownerKey)
                throw Error('saveMemberChanged');
            knownOwner.current = who.ownerKey;
            const fresh = await save.refresh(who, callbacks.current.lifecycle?.namespace ?? record?.request.ns ?? '');
            if (!current(who, id))
                return;
            let row = fresh.record;
            if (row && row.editor !== editor && !released(row))
                throw Error('saveConflict');
            if (row?.editor !== editor)
                row = null;
            // A reconnect can read the original operation; it never replays the Key or activates it.
            if (row && !['prepareRejected', 'rejectedClosed'].includes(row.phase)) {
                try {
                    row = await save.query(who, row, value => confirmed(who, id, value));
                }
                catch (reason) {
                    if (!current(who, id))
                        return;
                    setError(callbacks.current.t(failureKey(reason)));
                }
            }
            if (!current(who, id))
                return;
            setRecord(row);
            if (released(row))
                callbacks.current.lifecycle?.onFresh(fresh.namespace);
            owner.current = who;
            setOwnerGeneration(who.generation);
            setAccessReady(true);
        }
        catch (reason) {
            if (alive.current && token.current === id && !closed.current)
                setError(callbacks.current.t(failureKey(reason)));
        }
        finally {
            if (alive.current && token.current === id) {
                inFlight.current = false;
                setBusy(false);
            }
        }
    };
    const refreshRef = useRef(refresh);
    refreshRef.current = refresh;
    useEffect(() => {
        alive.current = true;
        if (!save)
            return () => { alive.current = false; };
        const synchronize = () => {
            const next = save.access(), previous = seenAccess.current;
            if (next?.allowed === previous?.allowed && next?.ownerKey === previous?.ownerKey && next?.generation === previous?.generation)
                return;
            seenAccess.current = next;
            token.current++;
            inFlight.current = false;
            owner.current = null;
            setAccessReady(false);
            setBusy(false);
            setError(callbacks.current.t('saveMemberChanged'));
            if (next?.ownerKey && knownOwner.current && next.ownerKey !== knownOwner.current) {
                closed.current = true;
                confirmation.current = null;
                setRecord(null);
                callbacks.current.lifecycle?.onOwnerChanged();
            }
            if (closed.current)
                return;
            if (next?.ownerKey)
                knownOwner.current = next.ownerKey;
            if (next?.allowed && next.ownerKey && next.generation)
                void refreshRef.current();
        };
        const stop = save.subscribe(synchronize);
        synchronize();
        return () => { stop(); alive.current = false; token.current++; confirmation.current = null; };
    }, [save]);
    const run = async (action) => {
        const who = owner.current;
        if (inFlight.current || closed.current || !save || !who)
            return;
        const id = ++token.current;
        inFlight.current = true;
        setBusy(true);
        setError(undefined);
        let submitted = record;
        try {
            save.check(who);
            const result = await action(who, id, row => { submitted = row; });
            if (current(who, id)) {
                setRecord(result);
                return result;
            }
        }
        catch (reason) {
            if (current(who, id)) {
                try {
                    const latest = save.read(who);
                    if (submitted && latest?.request.operationId === submitted.request.operationId)
                        setRecord(latest);
                }
                catch { /* An unreadable journal cannot replace this editor's original record. */ }
                setError(callbacks.current.t(failureKey(reason)));
            }
        }
        finally {
            if (alive.current && token.current === id) {
                inFlight.current = false;
                setBusy(false);
            }
        }
        return undefined;
    };
    return {
        record, error, busy, accessReady, ownerGeneration,
        disabled: busy || Boolean(record && record.phase !== 'rejectedClosed') || !accessReady,
        restoredDraft: initial.row?.editor === editor ? initial.row.draft : undefined,
        cancel: () => { closed.current = true; token.current++; confirmation.current = null; owner.current = null; setAccessReady(false); },
        start: (request, draft, key, onConfirmed) => run((who, id, publish) => save.start(who, editor, request, draft, key, row => {
            publish(row);
            confirmation.current = onConfirmed ? { ownerKey: who.ownerKey, operationId: row.request.operationId, confirm: onConfirmed } : null;
        }, row => confirmed(who, id, row))),
        controls: _jsxs(_Fragment, { children: [error ? _jsx("p", { role: "alert", children: error }) : null, record ? _jsx("p", { role: "status", children: t(record.phase === 'prepareRejected' ? 'savePrepareRejected' : record.phase === 'rejectedClosed' ? 'saveRejectedClosed' : record.phase === 'complete' ? record.pending?.requiresWrite ? 'saveReceiptComplete' : 'saveParametersComplete'
                        : record.phase === 'credentialSaved' ? record.pending?.requiresWrite ? 'saveCredentialConfirmed' : 'saveParametersPrepared' : 'saveUnknown') }) : null, !accessReady && !closed.current && save?.access()?.allowed ? _jsx("button", { type: "button", disabled: busy, onClick: () => { void refresh(); }, children: t('saveQuery') }) : null, record && accessReady && !['prepareRejected', 'rejectedClosed'].includes(record.phase) ? _jsx("button", { type: "button", disabled: busy, onClick: () => { void run((who, id) => save.query(who, record, row => confirmed(who, id, row))); }, children: t('saveQuery') }) : null, record?.phase === 'prepareRejected' ? _jsx("button", { type: "button", disabled: busy || !accessReady, onClick: () => {
                        void run(async (who, id) => {
                            const result = await save.recoverRejected(who, record);
                            if (current(who, id) && record.editor === editor)
                                callbacks.current.onRecovered?.(result.namespace, result.record);
                            return result.record;
                        });
                    }, children: t('saveRecoverRejected') }) : null, record?.phase === 'credentialSaved' ? _jsx("button", { type: "button", disabled: busy || !accessReady, onClick: () => { void run(who => save.activate(who, record)); }, children: t('saveActivate') }) : null] }),
    };
}
//# sourceMappingURL=useProviderSave.js.map