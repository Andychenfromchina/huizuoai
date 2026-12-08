---
description: "Host composition for member-bound native Messages and platform-proxy Chat, with bounded usage, stream finality and original-request recovery."
kind: "package-library"
---

# @baishang-ai/dsh-horizon-membership-rc2

English | [中文](README.zh.md)

## Summary

Use this library in the Host to wrap the native DeepSeek adapter with member authorization and usage settlement. The current account selects direct or platform-proxy transport. Recover with the original member, request and receipt. A member’s own Ark account pays separately for video generation; a conversation charge alone cannot confirm the video’s supplier charge.

See the [membership subsystem](../../docs/subsystems/membership.md) for the Host account and session contracts.

## Table of Contents

- [RC2 Messages membership composition](#host-composition)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Billing policy and refresh hints](#billing-policy-and-refresh-hints)
- [Server-proxy Messages](#server-proxy-messages)
- [Model Experience for server proxy](#model-experience-for-server-proxy)
- [Dev Note](#dev-note)

-----

<a id="host-composition"></a>
## RC2 Messages membership composition
This Host-only package composes the native DeepSeek Messages adapter with the membership SDK. Native serialization, tools, request extensions, SSE framing, translation and watchdog behavior stay in `llm-deepseek`; this wrapper binds member authorization to the final payload, performs the one provider POST, and settles authoritative usage.

The trusted Host must explicitly set messagesAttributionContractVersion to bot8-5341641a-member-prefix-v1; omission or an unknown value disables Messages dispatch while leaving identity and usage recovery available. Before authorization the SDK verifies the captured session, inserts metadata.user_id, and seals the complete body. The key response is checked against that identity, and this wrapper sends only immutable call.requestPayload. This mapping is bounded to bot8 commit 5341641a47145a58ffad0695e9b3521a6d68ec19 and makes no cross-version promise.

The route is fixed to `https://api.deepseek.com/anthropic/v1/messages`, disables model-call retries, uses only the `userId` and key returned by the membership server, and sends request images inline. Before sealing a direct-key payload it retains optional Session-log fields only when their receiver and time-bounded consent match the captured current login; both proxy protocols always omit that optional field because the server cannot independently verify client consent. Extension acceptance covers only fields retained in the final body, so a removed log never advances its delivery watermark. Normal model and billing fields remain unchanged. Normal non-membership adapters retain their Files-first behavior.

`createMembershipHost` stores recovery state under the protected `baishang-ai/horizon-membership` directory inside the supplied DSH home. A new DSH home is the boundary for a clean runtime; this package does not copy state from an older home.

<a id="model-experience"></a>
## Model Experience

### What the model sees

The model receives the native Messages text, tools, tool results and request extensions. Retained user and `read_image` tool-result images keep the native request-preview handle and are serialized as inline Base64 only after attachment normalization; normal durable files are projected by `LlmRuntime` to read-only text handles before this adapter, while a caller that bypasses the runtime with a raw file block is rejected.

### Token effect

Text is estimated from the final model-visible payload by replacing only Base64 data at native user-message and tool-result image positions; every other block/source field, tool schema, tool input and metadata field remains byte-counted. The wrapper prices every retained image occurrence through the captured native V4.1 request-dimension calculator and adds those visual tokens plus the SDK's existing 1024-token text-estimation margin; the full unmodified payload still binds the authorization digest, and final provider usage remains authoritative for settlement.

### KV Cache effect

Inline image bytes are part of the provider request prefix even though they are compacted only for the preauthorization estimate. Reusing identical normalized bytes can preserve the corresponding prefix, while changed image bytes, handles, dimensions, model, prompt, tools or history can prevent cache reuse from the first changed token.

Native raw usage observations are durably recorded in the original request before translation or mapping; missing fields, nonzero cache-creation counters and source tags are preserved in bounded low-sensitivity evidence. This evidence is separate from supported settlement conversion.

Final usage requires an explicit input counter and the last Messages delta’s output counter before the terminal stop. A missing final counter retains the original authorization and queues bounded original Messages evidence as pending when evidence exists; an initial zero does not settle the request. Before any usage evidence, the possible send remains UNKNOWN.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Membership Messages does not call the provider Files API, reuse remote file ids, or perform stale-file recovery. Complete Files support needs a membership-authenticated server proxy and an owner-scoped provider file namespace that never exposes or separately acquires a provider key; a provider 4xx/5xx after `markSending` is not replayed.
- Inline images remain subject to the native inline byte and image-count limits. Images selected for durable offload remain text placeholders, and unsupported image roles or a route without image capability fail before authorization.
- Raw file blocks passed directly to this adapter are unsupported. The ordinary product path remains supported because `LlmRuntime` projects durable files to deterministic text before adapter dispatch.
- The default catalog advertises V4.1 Flash image capability without proving current server allowlist, pricing deployment, live provider acceptance or settlement; those require separate source, install, server, paid-generation and reconciliation receipts.

This package defines no independent runtime invariant because it is a composition-only decorator with no separate event log or mutable domain relation: native Messages owns payload and stream validity, while the membership SDK owns authorization, request lifecycle, recovery and settlement invariants.

This source does not establish live provider, membership-server, settlement or desktop acceptance. Those require their own receipts.

<a id="billing-policy-and-refresh-hints"></a>
## Billing policy and refresh hints

createMembershipHost passes the optional billingPolicyVersion and onBillingStateChanged to the existing SDK owner. A Host selects actual-charge-no-hold-v1 explicitly; omission retains legacy authorization semantics. The SDK validates the policy echo before this wrapper can send to the provider.

The wrapper preserves the native complete-usage requirement. Complete supported counters map once to Chat billing counters; reasoning is already part of output and cache reads are added once. When native finality rejects incomplete usage or mapping rejects conflicting usage, the wrapper submits only the bounded original Messages evidence with pending status. When conversion reports `USAGE_EVIDENCE_INCOMPLETE`, already-durable original evidence remains attached to the request without a queued settlement event and the request becomes UNKNOWN. The wrapper propagates the original stream failure, never substitutes zero tokens, retries the model or claims finalized settlement. Failed persistence retains the original failure and request evidence.

<a id="server-proxy-messages"></a>
## Server-proxy Messages

`createMembershipHost` creates the direct and platform-proxy SDK clients over one `FileMembershipStore`. Before authorization the adapter reads `accountState.key.origin`: `platform_proxy` uses `MembershipProxyClient.createMessagesFetch`, while supported direct origins retain the existing resolver, sealed payload, owner-change and request-extension protections. `requirePlatformProxy` rejects any other origin before direct-key admission, key retrieval or provider dispatch.

The proxy branch preserves native text, supported thinking and tool content but rejects unsupported media before authorization. It never obtains a member key or submits a direct usage event. Completion requires the complete native stream and the same proxy request's finalized settlement; pending or uncertain recovery fails without a `finish` chunk, replacement authorization or automatic retry. Periodic reads and final recovery use the original request ID and captured member.

<a id="model-experience-for-server-proxy"></a>
## Model Experience for server proxy

The proxy uses the same model-visible Messages body and tool declarations as the direct route. Trusted upstream identity metadata is inserted before authorization and request-digest sealing; no model prompt, attachment or tool result is removed to make the proxy accept the request. Each main, compaction, review, search and one-shot call retains its own original native association and billing request.

Platform Chat records each HTTP POST to the membership proxy in the original attempt’s transport trace after local admission and request persistence. The trace includes the route model and the HTTP status observed from the proxy. A dispatch HTTP error is labeled `proxy_response`. Each wire system message has an explicit redaction marker. Tool names come from the final Chat payload. The trace omits prompt text, tool arguments, HTTP headers and response bodies. The associated membership phase carries the local request ID. Upstream admission, usage and settlement require their own receipts.

The optional Host-owned `apiFetch` is shared by both membership clients and the proxy transport. It applies only to platform API requests; native direct-provider traffic keeps its existing transport, and the transport owner disposes its connections after the membership runtime closes.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

Keep the native adapter responsible for serialization and stream finality, and the SDK responsible for authorization and recovery. See the [Host composition](src/index.ts) and the [platform Chat adapter](src/platform-proxy-chat.ts) for those boundaries.

</details>
