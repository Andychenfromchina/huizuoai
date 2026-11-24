/**
 * dsh 0.1.7-rc.2 Host adapter.
 *
 * Unary calls go directly through TypertGateway. Long-lived Session and
 * forwarded-event streams use the Gateway wire seam, while `$events/result`
 * goes through Connection because it is a Gateway-owned RPC endpoint rather
 * than a Typert Remote method.
 *
 * @module @yuxianglin/dsh-bridge-browser/src/remote-host-api
 */
import type { BrowserHostApi } from './host-api.ts';
/** Use the actual RC2 contract so transport argument drift fails typechecking. */
export type TypertGatewayLike = Pick<import('@deepseek-ai/dsh-api-gateway').TypertGateway, 'wireStream' | 'invoke'>;
/** This authenticated in-process carrier does not send stream uplink items. */
export declare function emptyBridgeUplink(): AsyncIterable<never>;
/** Structural subset of dsh 0.1.2's Host Connection service. */
export interface HostConnectionLike {
    readonly browserPeer: import('@deepseek-ai/dsh-client-connection').PeerScope;
    createSharedFetchHandler(channel: '/api'): {
        fetch(request: Request, peer: import('@deepseek-ai/dsh-client-connection').PeerScope): Promise<Response>;
    };
}
/** Build the dsh 0.1.2 Host implementation. */
export declare function createRemoteHostApi(gateway: TypertGatewayLike, connection: HostConnectionLike): BrowserHostApi;
//# sourceMappingURL=remote-host-api.d.ts.map