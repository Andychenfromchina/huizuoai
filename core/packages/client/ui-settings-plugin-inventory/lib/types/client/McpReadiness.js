import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useState } from 'react';
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './PluginInventorySettingsTab.module.css';
const CONNECTION_KEYS = {
    connecting: 'mcpConnecting', connected: 'mcpConnected', reconnecting: 'mcpReconnecting',
    disconnected: 'mcpDisconnected', failed: 'mcpFailed', disposed: 'mcpDisposed',
};
const CALL_KEYS = {
    running: 'mcpCallRunning', succeeded: 'mcpCallSucceeded', error: 'mcpCallError',
    timeout: 'mcpCallTimeout', cancelled: 'mcpCallCancelled',
};
const ERROR_KEYS = {
    CONNECT_FAILED: 'mcpConnectFailed', DISCOVERY_FAILED: 'mcpDiscoveryFailed',
    REGISTRATION_FAILED: 'mcpRegistrationFailed', CONNECTION_CLOSED: 'mcpConnectionClosed',
    RETRY_EXHAUSTED: 'mcpRetryExhausted', CLEANUP_UNCONFIRMED: 'mcpCleanupUnconfirmed',
    TOOL_ERROR: 'mcpToolError', INVALID_RESULT: 'mcpInvalidResult', CALL_FAILED: 'mcpCallFailed',
    TIMEOUT: 'mcpCallTimeout', CANCELLED: 'mcpCallCancelled',
};
function time(value, t) {
    const date = new Date(value ?? NaN);
    return Number.isNaN(date.getTime()) ? t('mcpUnknown') : date.toISOString();
}
/** Read-only observations from one inventory response, never a connection probe. */
export function McpReadiness({ mcp, t, loading, failed, onRefresh }) {
    const [expanded, setExpanded] = useState(false);
    const detailsId = useId();
    const summary = loading ? t('mcpReading') : failed ? t('mcpReadFailed')
        : mcp === undefined ? t('mcpUnknown') : t('mcpCount', { count: mcp.servers.length });
    return (_jsxs("section", { className: css.mcp, "aria-label": t('mcpTitle'), children: [_jsxs("div", { className: css.groupTitleRow, children: [_jsxs("button", { type: "button", className: css.groupToggle, "aria-label": t('mcpTitle'), "aria-expanded": expanded, "aria-controls": detailsId, onClick: () => { setExpanded(!expanded); }, children: [_jsx(IconChevronDownOutlineRegular, { className: css.chevron, size: 12, "aria-hidden": "true" }), _jsx("span", { className: css.groupTitle, children: t('mcpTitle') })] }), _jsx("span", { className: css.mcpSummary, role: "status", children: summary })] }), _jsx("div", { id: detailsId, hidden: !expanded, className: css.mcpBody, children: expanded ? _jsxs(_Fragment, { children: [_jsx("button", { type: "button", className: css.jumpLink, disabled: loading, onClick: onRefresh, children: t('mcpRefresh') }), loading ? null : failed || mcp === undefined ? _jsx("p", { role: "status", children: t('mcpUnavailable') }) : (_jsxs(_Fragment, { children: [_jsxs("dl", { className: css.details, children: [_jsxs("div", { children: [_jsx("dt", { children: t('mcpSupport') }), _jsx("dd", { children: t('mcpSupported') })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpConfigured') }), _jsx("dd", { children: mcp.servers.length })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpObservedAt') }), _jsx("dd", { children: time(mcp.observedAt, t) })] })] }), _jsx("p", { className: css.hint, children: t('mcpScope') }), _jsx("p", { className: css.hint, children: t('mcpSnapshotHint') }), mcp.servers.length === 0 ? _jsx("p", { role: "status", children: t('mcpEmpty') }) : (_jsx("ul", { className: css.mcpServers, children: mcp.servers.map(server => {
                                        const status = server.status;
                                        const call = status?.lastCall;
                                        // A call belongs to this status owner. Never merge records across reads or owners.
                                        const currentCall = status?.state === 'connected' && call?.generation === status.generation;
                                        const error = status?.lastErrorCode;
                                        return (_jsxs("li", { className: css.mcpServer, children: [_jsx("strong", { children: server.serverName ?? t('mcpUnknownServer') }), _jsx("code", { className: css.entryValue, children: server.entryId }), _jsxs("dl", { className: css.details, children: [_jsxs("div", { children: [_jsx("dt", { children: t('configuration') }), _jsx("dd", { children: t(server.enabled ? 'enabledTag' : 'disabledTag') })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpTransport') }), _jsx("dd", { children: server.transport ?? t('mcpUnknown') })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpConnection') }), _jsx("dd", { children: status === null ? t('mcpUnknown') : t(CONNECTION_KEYS[status.state]) })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpTools') }), _jsx("dd", { children: status?.state === 'connected' ? status.toolCount ?? t('mcpUnknown') : t('mcpUnknown') })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpResources') }), _jsx("dd", { children: status?.state !== 'connected' || status.resourcesSupported === null ? t('mcpUnknown') : t(status.resourcesSupported ? 'mcpYes' : 'mcpNo') })] }), error == null ? null : _jsxs("div", { children: [_jsx("dt", { children: t('mcpError') }), _jsx("dd", { children: t(ERROR_KEYS[error]) })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpCall') }), _jsx("dd", { children: call == null ? t('mcpNotVerified') : t(currentCall ? 'mcpCurrentCall' : 'mcpHistoricalCall') })] }), call == null ? null : (_jsxs(_Fragment, { children: [_jsxs("div", { children: [_jsx("dt", { children: t('mcpCallOutcome') }), _jsx("dd", { children: t(CALL_KEYS[call.outcome]) })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpCallStarted') }), _jsx("dd", { children: time(call.startedAt, t) })] }), _jsxs("div", { children: [_jsx("dt", { children: t('mcpCallCompleted') }), _jsx("dd", { children: call.completedAt === null ? t('mcpNoCompletion') : time(call.completedAt, t) })] }), call.errorCode === null ? null : _jsxs("div", { children: [_jsx("dt", { children: t('mcpCallErrorLabel') }), _jsx("dd", { children: t(ERROR_KEYS[call.errorCode]) })] })] }))] })] }, server.entryId));
                                    }) }))] }))] }) : null })] }));
}
//# sourceMappingURL=McpReadiness.js.map