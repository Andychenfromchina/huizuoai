# Publish evidence contract

`video-ip-publish-evidence.v2` is the schema for new publication verification. The verifier accepts exactly three independent platform records and one shared, immutable creator-read v4 receipt. It never reads a platform account identity itself.

```json
{
  "schema_version": "video-ip-publish-evidence.v2",
  "package_id": "package-id",
  "approved_manifest": {"path": "publish-manifest.json", "sha256": "<64 lowercase hex>"},
  "approval_record": {"path": "publish-approval.json", "sha256": "<64 lowercase hex>"},
  "creator_read_receipt": {"path": "creator-read-receipt.json", "sha256": "<64 lowercase hex>"},
  "platforms": {
    "douyin": {
      "account": {
        "creator_read_mode": "SKIPPED_BY_DEFAULT",
        "target_account_mode": "CURRENT_AUTHENTICATED_SESSION",
        "identity_match_state": "SKIPPED_BY_POLICY",
        "account_claim_key": "CURRENT_AUTHENTICATED_SESSION",
        "expected": null,
        "observed": "CURRENT_AUTHENTICATED_SESSION",
        "stable_ref_match": null,
        "post_publish_identity_read_performed": false
      },
      "content": {
        "expected_video_sha256": "<64 lowercase hex>",
        "observed_video_sha256": "<64 lowercase hex>",
        "cover_variant": "portrait_3_4",
        "expected_cover_sha256": "<64 lowercase hex>",
        "observed_cover_sha256": "<64 lowercase hex>",
        "expected_copy_sha256": "<64 lowercase hex>",
        "observed_copy_sha256": "<64 lowercase hex>"
      },
      "publish_intent": "NEW",
      "replace_target": "",
      "candidate_match": {
        "mode": "title_contains",
        "expected_text": "approved title fragment",
        "observed_text": "approved title fragment - creator management row",
        "submitted_at": "2026-08-17T20:25:00+08:00",
        "observed_created_at": "2026-08-17T20:27:00+08:00"
      },
      "duplicate_check": {"performed": true, "duplicate_found": false},
      "management_page_accessible": true,
      "observed_at": "2026-08-17T20:30:00+08:00",
      "platform_state": "VERIFIED_PUBLIC",
      "work_id": "opaque-work-reference",
      "public_url": "https://example.invalid/work",
      "evidence": [{"path": "evidence/douyin.json", "sha256": "<64 lowercase hex>"}]
    },
    "wechat_channels": {},
    "kuaishou": {}
  }
}
```

Each platform object uses the same exact keys. Repeat the complete object for `wechat_channels` and `kuaishou`; `{}` is not a valid placeholder. The approved manifest and approval record use the tri-platform approval contract version recorded with them (historical; kept outside the skills folder). The verifier derives video, cover, copy, `NEW` / `REPLACE`, candidate-match and account-policy bindings from those files and from creator-read v4; caller-supplied `expected_*` values cannot override them.

## Account policy binding

The root `creator_read_receipt` must be an intact `baishang-platform-creator-read-receipt.v4` bound to the same canonical manifest digest. Its three rows must already prove session, operator permission and same-day duplicate checks. Publication verification consumes this receipt as historical read-only evidence; it does not refresh or retry account identity.

For ordinary publication, every platform must use this exact account object:

```json
{
  "creator_read_mode": "SKIPPED_BY_DEFAULT",
  "target_account_mode": "CURRENT_AUTHENTICATED_SESSION",
  "identity_match_state": "SKIPPED_BY_POLICY",
  "account_claim_key": "CURRENT_AUTHENTICATED_SESSION",
  "expected": null,
  "observed": "CURRENT_AUTHENTICATED_SESSION",
  "stable_ref_match": null,
  "post_publish_identity_read_performed": false
}
```

`observed=CURRENT_AUTHENTICATED_SESSION` is a display-compatible execution scope, not an observed account identifier. The verifier output therefore returns `manifest_account_match=null`. Manifest account metadata must not appear in `expected`, `observed`, a match flag, a note or a final report as if it had been verified. The bound creator-read evidence must also prove `identity_check_performed=false` and `identity_surface_visited=false`.

Only when the same creator-read v4 receipt contains a valid, already consumed `EXPLICIT_SINGLE_USE / CLAIMED_ONCE` identity intent may every platform use:

```json
{
  "creator_read_mode": "EXPLICIT_SINGLE_USE",
  "target_account_mode": "EXACT_EXPECTED_ACCOUNT",
  "identity_match_state": "MATCHED",
  "account_claim_key": "<manifest account metadata for this platform>",
  "expected": "<same manifest account metadata>",
  "observed": "<same manifest account metadata>",
  "stable_ref_match": true,
  "post_publish_identity_read_performed": false
}
```

Here `expected`, `observed` and `stable_ref_match` are compatibility projections of the earlier creator-read match, not a second post-publication observation. The receipt intent must bind the approved direct-human authorization text by normalized SHA-256. Any new identity read, identity-surface visit, retry or account discovery during publication verification is forbidden in both modes.

The asymmetric manifest metadata remains: Douyin stores only its stable Douyin ID, Channels only its stable Channels ID, and Kuaishou only the visible public display name. That shape does not turn metadata into default identity evidence.

## Work and final-state evidence

`cover_variant` must be one of the approved manifest cover variants. Use `title_contains` for title-based matching or `description_contains` for description-based matching, and keep the observed creation time inside the verifier's submission window. Match the target work row, video/cover/copy digests, submitted time and final management state in the current authenticated management session. A list-count change or public URL alone is insufficient.

Manifest, approval, creator-read and page-evidence paths are hash checked. Relative paths in the top-level evidence object resolve from that object. Workspace-relative paths nested in a Host creator-read receipt require an explicit `--trusted-read-root <workspace>` and must resolve uniquely inside trusted roots. Never widen the root to a home directory or archive root. Store the smallest useful structured observation; do not store cookies, QR codes, full private API responses or audience PII.

Allowed normalized states:

- `DRAFT`
- `SUBMISSION_ATTEMPTED`
- `SUBMITTED`
- `UNDER_REVIEW`
- `ORIGINALITY_REVIEW`
- `PROCESSING`
- `VERIFIED_PUBLIC`
- `VERIFIED_PLATFORM_FINAL`
- `REJECTED`
- `REMOVED`

Only the two `VERIFIED_*` states can become `PUBLISHED_VERIFIED`, and only when approval and creator-read bindings, `NEW` / `REPLACE` intent, account-policy mode, video/cover/copy hash parity, candidate text/time match, duplicate check, management-page access, work identity and evidence hashes all pass.

## Historical v1 compatibility

Existing `video-ip-publish-evidence.v1` records remain read-only compatible. Their platform account object stays exactly `{"expected": "...", "observed": "...", "stable_ref_match": true}` and is reported as `LEGACY_REQUIRED`. Do not rewrite a v1 file as v2, infer a v2 default skip from it, or use it as authority for a new publish attempt. New evidence must use v2.
