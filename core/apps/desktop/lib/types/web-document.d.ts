/**
 * Read an application-owned static asset; the index waits for asynchronous Host injections.
 * @param request - Local application request.
 * @param root - Packaged Web dist directory.
 * @returns Static response, or a missing/invalid path response.
 */
export declare function serveWebDocument(request: Request, root: string): Promise<Response>;
/**
 * Exchange the Host launch URL for an authority-bound browser cookie.
 * @param url - Authenticated URL reported by the owned Host process.
 * @returns Cookie header for requests forwarded to that Host.
 */
export declare function authenticateWebHost(url: string): Promise<string>;
/**
 * Forward local application requests to its authenticated Host, preserving streaming and cancellation.
 * Plugin bundle responses lose their `cache-control` for `no-store`: the Host marks them immutable
 * under a revision that changes every launch, so Chromium's disk cache would only accumulate bundles
 * no later launch can reuse.
 * Application Origins and missing Origins with an application referrer map to the owned Host origin.
 * Other explicit Origins are refused; missing Origins without that referrer stay absent.
 * @param request - Request from the application origin.
 * @param host - Owned Host URL.
 * @param cookie - Host-issued authentication cookie.
 * @returns Host response without connection-level headers; unencoded HEAD responses retain resource length.
 */
export declare function forwardWebRequest(request: Request, host: string, cookie: string): Promise<Response>;
//# sourceMappingURL=web-document.d.ts.map