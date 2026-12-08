---
description: "Horizon member authorization, direct and platform-proxy requests, original usage and read-only recovery for Host clients."
kind: "package-library"
---

# @horizon/harness-membership

English | [中文](README.zh.md)

## Summary

Use the SDK to bind a Host’s Chat or Messages request to its member, authorization, price and original receipt. Select direct key or platform proxy using the trusted Host configuration. Recover an uncertain request under its original identity before taking further action. A video generated with a member’s own Ark account is billed by Ark; the membership ledger described here covers the associated model conversations separately.

See the [membership subsystem](../../docs/subsystems/membership.md) for the Host account and session contracts.

## Table of Contents

- [Membership SDK direct protocols](#direct-protocols)
- [Messages billing declaration](#messages-billing-declaration)
- [Model Experience](#model-experience)
- [Platform Chat original request recovery](#platform-chat-original-request-recovery)
- [Keyless checks](#keyless-checks)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [RC2 Messages attribution and bounded provider evidence](#rc2-messages-attribution-and-bounded-provider-evidence)
- [Model Experience for the RC2 Messages boundary](#model-experience-for-the-rc2-messages-boundary)
- [Remaining validation boundaries](#remaining-validation-boundaries)
- [Auxiliary search origin and authorization snapshots](#auxiliary-search-origin-and-authorization-snapshots)
- [Bounded rate diagnostics and cumulative compatibility](#bounded-rate-diagnostics-and-cumulative-compatibility)
- [Explicit no-hold policy and evidence recovery](#explicit-no-hold-policy-and-evidence-recovery)
- [Server-proxy Chat and native Messages](#server-proxy-chat-and-native-messages)
- [Model Experience for server proxy](#model-experience-for-server-proxy)
- [Dev Note](#dev-note)

-----

<a id="direct-protocols"></a>
## Membership SDK direct protocols
`MembershipClientOptions.directKeyProtocol` selects `chat-completions` (the existing default) or `messages` for one trusted Host client. Chat uses `https://api.deepseek.com/chat/completions`. Messages uses the fixed RC2 public endpoint `https://api.deepseek.com/anthropic/v1/messages`, derived from RC2 `config.ts`'s public root and `messagesApiRoot`. The client exposes its fixed `directKeyEndpoint`; no arbitrary endpoint is admitted.

Authorization, key issuance, sending, usage, request discovery and recovery keep their original member, request IDs, idempotency keys and digest bindings. Discovery separates known Chat and Messages records; an unknown recorded endpoint still fails validation. Recovery and resume reject another protocol's saved request. Outbox retries preserve the original event's endpoint even when the client selects a different protocol for new requests. Selecting Messages does not establish deployed membership-server support or settlement success.

<a id="messages-billing-declaration"></a>
## Messages billing declaration

New calls on the trusted `messages` direct-key route declare `clientContractVersion: messages-rc2`. This billing declaration is independent of the existing provider attribution mapping. Before the authorization POST, the SDK durably records one `attemptId`, the classified `inputKind`, the billing declaration, and the original request identifiers and digest. An explicit retry of that saved request reuses those values. A legacy Messages record without them cannot be upgraded or reauthorized as a new contract. Chat continues to omit these fields; recovery and queued usage keep their original payloads and identifiers.

Within one `MembershipClient`, overlapping `beginCall` operations with the same explicit `requestId` fail with `REQUEST_STATE_CONFLICT` before asynchronous work. Admission remains exclusive through the complete operation, including key retrieval and failure cleanup, and releases in `finally`; a later serial retry reads the original durable tuple. Different request IDs remain independent. This is an instance-local guard, not atomic storage: multiple clients sharing a request store still require caller coordination, and separate FileStore owners or processes are not covered. The ordinary Host creates one store and one client shared by its Messages producers.

Classification uses the sealed, attributed provider body rather than attachment names, call purpose or caller-supplied billing labels. Known textual content is `text`, known image content is `vision`, and document/file blocks are `file`; mixed image and file content, unsupported or malformed content are `unknown`. Tool-result content is classified recursively. Files already projected into path/name/size text by the normal LLM route count as the text actually sent. Main, title and auxiliary calls follow the same rule.

The server chooses `legacy_hold` or `actual_charge`. The SDK validates the returned contract, attempt, request identifiers, digest, provider, endpoint, authorization identity, pricing version and billing mode before requesting the key. A zero reservation is valid for `actual_charge`; without the explicit no-hold policy, that mode remains limited to `text`. The explicit policy described below preserves the supported input classifications and requires its own exact authorization echo. The server does not echo `inputKind`. The existing request digest still covers the complete provider body and budget; the server's final digest remains a separate key-bound receipt. Both digest algorithms are unchanged. Recovery of an rc2 record requires its saved attempt to match the response; an ambiguous server result cannot authorize a replacement request.

For new rc2 calls, `/sending` and the durable usage event carry the original `attemptId` and billing declaration. `inputKind` is sent only during authorization. Complete mapped events explicitly use `usageFormat: chat` because the existing verified SDK mapper emits `prompt_tokens`, `completion_tokens` and cache-hit/miss counters; Messages transport does not make those fields Messages-format usage. Provider-evidence capture and incomplete/cache-write rejection remain required. The explicit raw-evidence path uses `usageFormat: messages` with pending status; it does not fabricate complete counters or change existing outbox bodies. Already queued legacy events gain no fields during retry.

If the server disables this declaration, `RC2_CONTRACT_NOT_ENABLED` is returned without fetching a key, creating another request, or switching to the legacy contract. The existing Messages adapter disables automatic retries. Account verification, generation guards and key-member binding remain required. Source support does not enable the server flag or establish a successful real authorization or settlement.

`mapAlpha2ChatUsage` retains existing behavior. `mapMessagesUsage` accepts the RC2 translator's final `TokenUsage` fields without importing Harness type packages: input excludes cache reads/writes, output is separate, and total is their sum. With all four counters explicitly present and zero cache creation it maps to the existing input-miss/cache-hit/output billing counters. Nonzero cache creation throws `USAGE_EVIDENCE_UNSUPPORTED`; its rate and settlement field have not been established. The Direct caller must retain the original observed usage without fabricating supported counters or releasing a possible-send hold. The explicit raw-evidence path may archive the original Messages usage as pending; a failure before any raw evidence remains UNKNOWN. This SDK does not parse SSE or decide stream finality.

The original account checks, owner/generation checks, durable store requirement and R17 wallet `refreshAccountStateOnError` option remain. Wallet business calls refresh on error by default; an explicit diagnostic caller may opt out.

<a id="model-experience"></a>
## Model Experience

The SDK does not add model-visible content or edit the final Messages body. The digest covers that body, while the existing estimate excludes only the two established model-hidden metadata fields. It does not create a new model retry or change the upstream token/KV-cache policy. Unsupported cache creation retains uncertainty instead of inventing a charge.

<a id="platform-chat-original-request-recovery"></a>
## Platform Chat original request recovery

The v1.1 platform Chat lookup reads the original request. Within the Host's shared file store, a committed final receipt survives a matching late pending response even when the original record has no transport diagnostics. A response that conflicts with the saved final attempt, idempotency keys, receipt event or amount fails without replacing that receipt or notifying a pending result.

<a id="keyless-checks"></a>
## Keyless checks

`tests/messages.test.ts` uses Node's test/assert/crypto modules and injected in-memory fetch/store implementations. Global fetch is forbidden. Run it with T5's existing `tsx/esm` loader and Node 24; it requires no API key, native addon, browser, Host or live membership service. The SDK has no external runtime dependency. Type-checking separately requires TypeScript and Node declarations supplied by T5.

The cases cover exact endpoints and digest binding; default Chat behavior; cross-protocol discovery/recovery/resume refusal; account, owner, generation and cancellation guards; cumulative usage and unsupported cache creation; deferred usage/UNKNOWN and same-event outbox retry; and preservation of the wallet diagnostic option. These checks do not claim provider, live account or settlement acceptance.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

The SDK retains bounded provider counters, presence and parsed raw usage fragments on the existing request record. Direct/Host consumers must call the evidence API before mapping; unsupported or missing counters may use the explicit raw Messages pending path, never synthesized complete usage. Before any raw evidence, the possible send remains UNKNOWN. RC2 files/images retry and stream-finality handling require the real adapter composition checks. Membership-server field compatibility alone does not confirm deployment or financial acceptance.

`settleUsage` marks usage received in memory before writing. If outbox enqueue fails, no durable usage entry is guaranteed; if enqueue succeeds but the subsequent request-state save fails, the original event remains in the outbox. `markUnknown` then returns early because usage was observed, so callers must not claim a newly persisted UNKNOWN state. Preserve the original request and raw usage, surface the storage failure, and do not cancel or create a replacement authorization.


<a id="rc2-messages-attribution-and-bounded-provider-evidence"></a>
## RC2 Messages attribution and bounded provider evidence

Messages dispatch requires the trusted Host option messagesAttributionContractVersion to equal bot8-5341641a-member-prefix-v1. Omitted or unknown values reject dispatch before account-state, authorization or key calls; identity reads and existing usage recovery remain available. This candidate mapping is bound to observed bot8 commit 5341641a47145a58ffad0695e9b3521a6d68ec19, where authenticated /v1/me user.id is the stable held user id and /v1/harness/key returns member_ plus that id. It makes no cross-version stability claim and does not enable any deployed release.

The Messages resolver verifies /v1/me on the captured generation, overwrites body metadata.user_id with the verified mapping, and seals that complete body before input estimation and the original requestDigest. Key memberId and userId must match; neither key receipt nor sending rewrites the body. Consumers send the immutable call.requestPayload. The server finalRequestDigest remains its separate identity/key/endpoint binding, not a full body hash. Bare Messages beginCall and resumeCall cannot mint a dispatch without the process-local verified payload ticket. Existing usage outbox events keep their original recovery path and identifiers.

Before usage mapping, callers await `call.recordMessagesUsageEvidence` with the event source, usage presence and the actual parsed provider usage value. Each evidence entry retains the existing bounded counter projection and, when usage is present and contains no string values, an exact `rawUsage` copy of that JSON value. Usage containing provider text retains only the truthful type/counter projection; it never pairs a redacted fragment with the original projection or stores private prose. Missing usage has no `rawUsage`; older records without it remain readable and are not enriched. The raw fragment is limited to 8 KiB of UTF-8 JSON, depth 8 and 256 object keys/array items; non-JSON values, accessors, sparse arrays and non-plain objects are rejected. The existing counter projection retains its two-object-level/32-field restrictions. A request retains at most 32 distinct consecutive observations and at most 128 KiB for the complete evidence array. Invalid or oversized observations and persistence failures do not establish a saved raw record. Error details retain only the original source/presence/type/counter projection. This stores parsed usage fragments, not raw SSE bytes, message text, response headers or the whole response.

New usage events copy the request's evidence once before their first durable enqueue. The original request/member/authorization/attempt/idempotency/digest/pricing identifiers and normalized Chat counters remain unchanged. An outbox replay sends that original event without rebuilding it from the current request record, adding evidence to a legacy event, or changing its occurrence time. Raw usage does not enter model prompts and causes no provider/key/authorization retry. It is supporting accounting evidence, not a server settlement receipt.

<a id="model-experience-for-the-rc2-messages-boundary"></a>
## Model Experience for the RC2 Messages boundary

The model-visible request content and tool schemas remain unchanged; trusted provider metadata is inserted before sealing. Image and text estimates use the complete attributed body, while provider image transport bytes follow the documented bounded image estimate. Metadata may change a provider's cache treatment; this code makes no new KV-cache guarantee. Usage evidence remains accounting data carried by the existing usage event and is not added to prompts or sent as a new billable model request.

<a id="remaining-validation-boundaries"></a>
## Remaining validation boundaries

The optional rawUsage and usage-event evidence fields extend the existing version-1 membership recovery JSON; they do not change declared Session persistence types. The server must accept and preserve this optional field before integrated settlement can claim saved raw usage.

Source tests use fake platform/provider responses and an isolated FileMembershipStore; they do not establish live provider, server deployment, package installation, settlement or reconciliation. Current source support for the fixed mapping does not certify a later server version. Unsupported nonzero cache-creation usage is retained as evidence but remains unconverted and unsettled until the billing contract supports it.

<a id="auxiliary-search-origin-and-authorization-snapshots"></a>
## Auxiliary search origin and authorization snapshots

The trusted Host may supply `nativeContext: { sessionId, auxiliaryWebSearch }`. `MembershipAuxiliaryWebSearch` retains the original tool `callId`, `rootCallId`, `callSeq`, `rootCallSeq`, `step`, and `ownerTurn: { sessionId, turn, turnStartSeq, stepStartSeq }`. It uses the same sequence, session and tool identity validation as auxiliary auto-review, and cannot be combined with a main turn, compaction, review, parent one-shot tool or purpose. The exported `normalizeMembershipNativeContext` lets a Host validate and round-trip this association before authorization; absence of this capability or loss of the association must stop that search dispatch. The Host must obtain the facts from its original live native call, never renderer/model fields.

This association is persisted on the existing local request record. The current Direct authorization body does not send it or a service-side parent task identifier, so this is not server-side parent accounting. It does not add prompt content, search calls or billing events. `beginCall` also snapshots its authorization inputs before its first asynchronous boundary: later changes to the caller's budget, request identifiers or idempotency keys cannot separate the authorization from the validated Messages body and digest. The Messages ticket continues to guard body mutation independently.

Messages usage mapping now requires explicit valid input, output, cache-read and cache-write counters. Missing cache counters are incomplete evidence, never zero; explicit zero cache writes remain supported, and nonzero writes remain unsupported. Alpha2 Chat retains its existing omission behavior. Native token totals may still use the upstream presentation convention, but they cannot substitute for missing fields in membership settlement. The companion preserves original provider presence before this check and queues original incomplete Messages usage with `usageEvidenceStatus: pending` when such evidence exists. A failure before any raw evidence remains UNKNOWN; neither case proves a finalized or free charge.

<a id="bounded-rate-diagnostics-and-cumulative-compatibility"></a>
## Bounded rate diagnostics and cumulative compatibility

Provider connection failures preserve the fixed `MEMBERSHIP_PROVIDER_TRANSPORT_FAILED` code in the visible error message. A request already marked sending remains `UNKNOWN`; the diagnostic does not authorize cancellation, reauthorization, or an automatic provider retry.

Direct request errors retain the allowlisted `RATE_LIMITED`, `RATE_LIMIT_EXCEEDED` and `TOO_MANY_REQUESTS` codes alongside the existing admitted codes. Unapproved codes and codes containing the captured access token are sanitized. Identity and cancellation checks still precede error delivery; the existing account-state refresh on error remains. Diagnostics retain only the locally observed operation, kind, HTTP status, media category, before/after-provider stage, sanitized code, and a bounded numeric Retry-After delay (at most seven days). Raw headers, remote bodies and details are not exposed. A retained rate code does not trigger a retry, determine the request's billing state or recover an earlier discarded response.

Read-only `accountState` calls retry locally observed transport failures up to three times with 250 ms, 1 s and 2 s delays; HTTP responses are not retried, and caller cancellation wins over every pending delay. Transport diagnostics may include a `causeCode` selected from the known DNS, connection, TLS, proxy and timeout codes. The visible error includes that code as `cause=...`; arbitrary upstream codes, messages, stacks, headers and bodies are never retained. Authorization, key delivery, billing and provider dispatch keep their existing retry rules.

<a id="explicit-no-hold-policy-and-evidence-recovery"></a>
## Explicit no-hold policy and evidence recovery

A trusted Host opts in with billingPolicyVersion equal to ACTUAL_CHARGE_NO_HOLD_POLICY (actual-charge-no-hold-v1). The SDK requires that exact authorization echo, actual_charge mode and a decimal zero reservation before key delivery. It accepts the already-supported input classifications under this policy; it does not add file transport or new models. Sending and usage retain the frozen policy. Missing or mismatched new-policy responses stop dispatch or leave settlement pending. Omitting the option preserves legacy request bodies; a later new-policy client never adds it to an old outbox body or upgrades a saved request.

An HTTP error observed while dispatching to the membership proxy carries the local diagnostic stage `proxy_response`. Older archives may retain `after_provider` for that operation. A proxy HTTP response alone does not establish upstream acceptance, usage or settlement.

The SDK reports a legacy Horizon `PROXY_MEMBER_CONCURRENCY_LIMIT` response as `MEMBER_IN_FLIGHT_LIMIT_EXCEEDED`, the code used by the current authorization endpoint.

The existing Chat platform proxy applies the same explicit policy to its saved authorization and x-horizon-billing-policy-version dispatch header. Its expected final digest includes the policy only when explicitly bound; legacy digest inputs remain unchanged. A new-policy SSE acknowledgement and recovery response must echo that original policy. Recovery uses the saved request rather than the current client policy; settlement retains the server-owned empty request body. Proxy session generation checks reject late responses without repeating a provider dispatch. A confirmed PROXY_UPSTREAM_RATE_LIMITED response retains the sanitized provider-capacity code and after-provider stage; other unknown results remain unknown.

Complete native Messages usage still maps once to Chat counters: cache reads are counted once, and output already contains reasoning. settleUsage with rawMessagesUsage explicitly selects unconverted Messages evidence and usageEvidenceStatus pending. FileStore archives the exact body before delivery. A tuple-validated HTTP 200 or 202 pending acknowledgement is retained as usageReceipt.pendingAck; it is not firstAck, directResult or permission to remove the outbox. Missing, conflicting, unsupported-server and lost-ACK cases retain the same body and identity for recovery, without any provider resend.

Only an explicit finalized HTTP 200 acknowledgement admits the existing single byte-identical replay. Ordinary compatible success, including HTTP 201, remains distinct from that strong acknowledgement. FileStore policy, contract, attempt, request identity, archive and replay rules remain immutable across reopen.

onBillingStateChanged is an exception-isolated, non-awaited Host hint after queue/state persistence or finalized removal. It carries only memberId, requestId, generation and usage_pending/settled. The SDK checks its captured session and generation before notification; the Host still checks those values before refreshing its existing account/ledger reader. It does not authorize a model retry.

Request recovery projects the validated contract, attempt, billing mode and optional policy. Account-state key.delivery is additive: omitted and null remain compatible; a present object must contain a boolean eligible and a recognized reasonCode with READY exactly matching eligible.

The policy remains an explicit client declaration, not permission to enable a server flag or resend a provider call. Preserve the existing relative package links and one physical SDK/FileMembershipStore owner: the public `readUsageReceipt` and `replayFinalizedUsage` paths depend on that module-local binding, and the Host recovery bridge calls the existing `flushUsageOutbox`.

New Messages pending records are incompatible with the old N reader (`409 USAGE_RECEIPT_CONFLICT`). Disabling new admission does not make those records safe for a whole-package rollback to N/R/S. Keep policy-aware readers and settlement code, nullable policy fields and legacy absence behavior, and the original pending/outbox bytes. Do not rewrite, delete or replay records merely to permit rollback; this source preparation does not establish installed rollback or settlement acceptance.

<a id="server-proxy-chat-and-native-messages"></a>
## Server-proxy Chat and native Messages

`MembershipProxyClient.createFetch` binds one Chat stream attempt to the server-authoritative account, credential version, policy and final request digest. `createMessagesFetch` provides the equivalent native Messages stream transport; `createMessagesRequest` provides its non-stream form for server tools. Messages uses `messages-v1`, inserts the trusted capability `userId` into `metadata.user_id` before estimation and authorization, and never forwards a caller-supplied provider key. Chat and Messages preserve text, reasoning and supported tool fields while rejecting unsupported files or media before authorization.

Each transport closure permits one dispatch attempt. Before authorization and request-digest sealing, Chat and Messages always omit the optional `dsh_session_log` extension because the proxy server cannot independently verify the client's account, receiver and current consent state. Model, tool, stream and billing fields remain unchanged, and the same final bytes govern authorization, the original request ID and dispatch. Direct-key Messages instead retains only a complete current-login, receiver-bound, time-bounded consent; withdrawal, account mismatch and older events remove the field.

The existing request store retains original member, native-call, authorization, idempotency and request-digest bindings before dispatch; failures retain sending or UNKNOWN rather than acquiring another authorization. Recovery accepts both `chat-text-v1` and `messages-v1`, uses the original request ID and never repeats the model call. `listRequests` filters records to the captured member and proxy origin. Full usage, response settlement and recovery remain server-owned under `actual-charge-no-hold-v1`; missing or conflicting evidence does not become a zero charge.

`tests/messages-proxy-nonstream.test.ts` injects synthetic capability, authorization and provider responses. It checks Messages JSON response association, progress, trusted metadata, policy downgrades, account/credential-version binding and one-attempt enforcement without network access. These checks do not establish deployed server, member or paid settlement acceptance.

<a id="model-experience-for-server-proxy"></a>
## Model Experience for server proxy

The proxy preserves model-visible text, supported thinking and tool inputs and results. It replaces only the upstream identity metadata with the capability's opaque user ID before sealing the request. It adds no prompt content, automatic continuation or provider retry; every main or auxiliary request keeps its own original billing identity. Proxy transport does not add file or image support.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

Keep a single physical SDK and file store for an operation. Check the original request, its bounded usage evidence and its settlement receipt before classifying an unknown result. The [store](src/file-store.ts) and [read-only ledger](src/ledger.ts) own these respective contracts.

</details>
