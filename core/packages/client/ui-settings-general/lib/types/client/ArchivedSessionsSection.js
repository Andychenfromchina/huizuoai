import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Archived conversations use the existing workspace list and restore operation. */
import { useRef, useState } from 'react';
import { Button, Input, Menu, IconSearchOutlineRegular, IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './ArchivedSessionsSection.module.css';
/** Render the native archive list without changing the selected conversation. */
export function ArchivedSessionsSection({ useWorkspaces, useSessions, unarchive, refreshMetadata, t }) {
    const workspaces = useWorkspaces(state => state);
    const sessions = useSessions(state => state);
    const archived = workspaces.archivedSessionIds;
    const [query, setQuery] = useState('');
    const [oldest, setOldest] = useState(false);
    const [sortOpen, setSortOpen] = useState(false);
    const [pending, setPending] = useState(null);
    const [failed, setFailed] = useState(null);
    const busy = useRef(false);
    const reading = (workspaces.phase === 'pending' && workspaces.state !== 'error') || workspaces.state === 'loading'
        || (sessions.phase === 'pending' && sessions.state !== 'error') || sessions.state === 'loading' || pending?.kind === 'refresh';
    const readFailed = workspaces.state === 'error' || sessions.state === 'error' || failed === 'refresh';
    const dates = new Intl.DateTimeFormat(t('archived.dateLocale'), { dateStyle: 'medium', timeStyle: 'short' });
    const rows = archived.map(id => {
        const session = sessions.byId[id];
        const title = session?.title?.trim();
        const workspace = workspaces.items.find(item => item.sessionIds.includes(id));
        const workspaceLabel = workspace?.title?.trim() || workspace?.path;
        let prefixLength = Math.min(8, id.length);
        while (prefixLength < id.length && archived.some(other => other !== id && other.startsWith(id.slice(0, prefixLength))))
            prefixLength += 1;
        const shortId = id.slice(0, prefixLength);
        const updatedAt = session && session.updatedAt > 0 && Number.isFinite(new Date(session.updatedAt).getTime()) ? session.updatedAt : 0;
        return { id, title, displayTitle: title || t('archived.fallbackTitle', { id: shortId }), workspaceLabel, shortId, updatedAt };
    });
    const titles = new Map();
    for (const row of rows)
        if (row.title)
            titles.set(row.title, (titles.get(row.title) ?? 0) + 1);
    const needle = query.trim().toLocaleLowerCase();
    const visible = rows.filter(row => [row.displayTitle, row.workspaceLabel, row.id].some(value => value?.toLocaleLowerCase().includes(needle)))
        .sort((a, b) => a.updatedAt && b.updatedAt
        ? (oldest ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id)
        : Number(Boolean(b.updatedAt)) - Number(Boolean(a.updatedAt)) || a.id.localeCompare(b.id));
    return _jsxs("section", { className: css.section, "aria-label": t('archived.nav'), children: [_jsx("h3", { className: css.title, children: t('archived.nav') }), _jsxs("div", { className: css.tools, children: [_jsx(Input, { type: "search", className: css.search ?? '', icon: _jsx(IconSearchOutlineRegular, {}), "aria-label": t('archived.search'), placeholder: t('archived.search'), value: query, onChange: event => setQuery(event.target.value) }), _jsx(Menu, { open: sortOpen, onClose: () => setSortOpen(false), selectedId: oldest ? 'oldest' : 'recent', items: [{ id: 'recent', label: t('archived.recent') }, { id: 'oldest', label: t('archived.oldest') }], onSelect: id => { setOldest(id === 'oldest'); setSortOpen(false); }, anchor: _jsxs(Button, { variant: "outline", size: "sm", "aria-haspopup": "menu", "aria-expanded": sortOpen, onClick: () => setSortOpen(value => !value), children: [t(oldest ? 'archived.oldest' : 'archived.recent'), _jsx(IconChevronDownOutlineRegular, {})] }) }), _jsx(Button, { size: "sm", disabled: pending !== null, "aria-busy": pending?.kind === 'refresh', onClick: () => {
                            if (busy.current)
                                return;
                            busy.current = true;
                            setPending({ kind: 'refresh' });
                            setFailed(null);
                            void refreshMetadata().catch(() => { setFailed('refresh'); }).finally(() => {
                                busy.current = false;
                                setPending(null);
                            });
                        }, children: t('archived.refresh') })] }), reading && _jsx("p", { role: "status", className: css.status, children: t(archived.length ? 'archived.refreshing' : 'archived.loading') }), workspaces.state === 'error' && _jsx("p", { role: "alert", className: css.status, children: t('archived.readFailed') }), (sessions.state === 'error' || failed === 'refresh') && _jsx("p", { role: "alert", className: css.status, children: t('archived.metadataFailed') }), !reading && !readFailed && archived.length === 0 && _jsx("p", { role: "status", children: t('archived.empty') }), !reading && !readFailed && archived.length > 0 && visible.length === 0 && _jsx("p", { role: "status", children: t('archived.noResults') }), _jsx("ul", { className: css.list, children: visible.map(row => _jsxs("li", { className: css.row, children: [_jsxs("div", { className: css.detail, children: [_jsxs("div", { className: css.rowTitle, children: [row.displayTitle, row.title && (titles.get(row.title) ?? 0) > 1 && _jsxs("span", { className: css.shortId, children: [" \u00B7 ", row.shortId] })] }), _jsxs("div", { className: css.metadata, children: [row.workspaceLabel && _jsx("span", { children: row.workspaceLabel }), row.updatedAt > 0 && _jsx("time", { dateTime: new Date(row.updatedAt).toISOString(), children: dates.format(row.updatedAt) }), (!row.title || !row.workspaceLabel || row.updatedAt <= 0) && _jsx("span", { children: t('archived.unconfirmed') })] })] }), _jsx(Button, { size: "sm", className: css.restore, disabled: pending !== null, "aria-busy": pending?.kind === 'restore' && pending.id === row.id, onClick: () => {
                                if (busy.current)
                                    return;
                                busy.current = true;
                                setPending({ kind: 'restore', id: row.id });
                                setFailed(null);
                                void unarchive(row.id).catch(() => { setFailed('restore'); }).finally(() => {
                                    busy.current = false;
                                    setPending(null);
                                });
                            }, children: t('archived.restore') })] }, row.id)) }), failed === 'restore' && _jsx("p", { role: "alert", className: css.status, children: t('archived.failed') })] });
}
//# sourceMappingURL=ArchivedSessionsSection.js.map