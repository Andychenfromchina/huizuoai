# Evidence and dashboard policy

- Keep raw platform evidence outside the public dashboard. The renderer only includes public display names, normalized metrics, freshness, completeness, hypotheses and experiment text.
- Account identifiers, personal audience profiles, creator backend URLs, cookies, QR codes, tokens and full API responses are not public-dashboard fields.
- If collection fails, never overwrite the last known-good snapshot with a fresh timestamp and null values. Write a new failed observation and mark the prior value stale.
- `generated_at` is the render time, not the metric cutoff. Use the platform window and `collected_at`.
- A source path without a matching SHA-256 is not evidence.
- HTML generation and public deployment are separate states. Local output ends at `PENDING_REVIEW`; Git/GitHub/Pages writes require a separate approval.
- Diagnostic text must distinguish observation, calculation, hypothesis and recommendation. Avoid hard-coded account strategy such as “某平台一定是主场”.
