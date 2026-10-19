/** Sanitized, process-local observations owned by one MCP connection plugin. */
export interface McpConnectionStatus {
    /** Changes on plugin reload; generation numbers are local to this owner. */
    readonly ownerId: string;
    readonly state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed' | 'disposed';
    readonly generation: number;
    /** Null until the current generation has committed a complete tool discovery. */
    readonly toolCount: number | null;
    /** Null without a live handshake; false means resources are not advertised. */
    readonly resourcesSupported: boolean | null;
    readonly connectedAt: number | null;
    readonly disconnectedAt: number | null;
    readonly lastErrorCode: 'CONNECT_FAILED' | 'DISCOVERY_FAILED' | 'REGISTRATION_FAILED' | 'CONNECTION_CLOSED' | 'RETRY_EXHAUSTED' | 'CLEANUP_UNCONFIRMED' | null;
    /** Most recently started tools/call; discovery and rejected dispatches do not count. */
    readonly lastCall: {
        readonly generation: number;
        readonly outcome: 'running' | 'succeeded' | 'error' | 'timeout' | 'cancelled';
        readonly startedAt: number;
        readonly completedAt: number | null;
        readonly errorCode: 'TOOL_ERROR' | 'INVALID_RESULT' | 'CALL_FAILED' | 'CONNECTION_CLOSED' | 'TIMEOUT' | 'CANCELLED' | null;
    } | null;
}
//# sourceMappingURL=status.d.ts.map