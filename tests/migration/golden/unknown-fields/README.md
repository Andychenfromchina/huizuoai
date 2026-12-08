# Golden unknown-fields fixtures (desktop batch, class unknown-fields)

English | [中文](README.zh.md)

Synthetic fixtures for the two readers the stage1-r30 reconnaissance grouped as class unknown-fields, materialized under the R71 desktop data-root layout (`userData = <appData>/BaishangAI/official-electron/profile-v1`, `dshHome = userData/baishang-electron-v1/harness`):

- `desktop/settings.json` (layout `desktop-settings`, root is userData) — read by apps/desktop `readDesktopSettings`: known fields picked, defaults on any failure with exactly one `console.warn`, unknown fields no error, and the medium never rewritten or re-moded; the reader's only write is the exclusive creation of the default document when the file is missing.
- `compatibility.json` (layout `profile-compatibility`, root is `dshHome/profiles/desktop`) — read by app-boot `readProfileCompatibility`, written by `setProfileVersionExemption`: records the reader cannot accept are warned about and skipped while valid records still apply; a file with rejected records is not rewritable and grants/refusals never discard user content.

The settings reader has no write-back path, so non-default or corrupt settings bytes are always user-authored: those fixtures start from the real default document (produced through the real creation branch) plus one documented byte edit each, labeled in `byteOrigin`. The compatibility fixture's valid grant bytes come from the real locked atomic writer. No real member data; no network.

| fixture | byte origin | pinned semantics |
| --- | --- | --- |
| settings-missing-created-exclusively | real write path (creation branch) | default document created exclusively (0600 under 0700 directory, exact 2-space JSON + newline); zero warnings; second read is a pure read |
| settings-known-value-honored | real default bytes + documented user edit (`true`) | non-default known value honored; zero warnings; bytes and mode identical after two reads |
| settings-unknown-fields-preserved | real default bytes + documented unknown-field additions | known field picked, exact result shape (unknown fields never leak); unknown fields are no error; unknown bytes survive verbatim |
| settings-corrupt-falls-back-never-rewrites | real default bytes + documented truncation | defaults returned; exactly one warning naming the path with the stable fallback phrase; corrupt bytes never rewritten |
| settings-wrong-type-falls-back-never-rewrites | real default bytes + documented type edit (`"yes"`) | defaults returned; exactly one warning; rejected document never rewritten |
| compatibility-mixed-records-preserved | real grant bytes + documented two-record addition | valid record still applies (contrast: an unparsable file authorizes nothing); one warning per rejected record in document order; not rewritable; grant and revocation both refuse; medium and 0600 mode survive verbatim |

Regenerate (self-checks every fixture through the real recovery path before writing):

```sh
node --experimental-transform-types tests/migration/golden/unknown-fields/generate.mjs
```

Recovery regression (independent of the generator):

```sh
node --experimental-transform-types --test tests/migration/golden-unknown-fields-recovery.test.mjs
```

Offline boundaries: `semver@7.8.5` (exact lockfile match) performs the real exact-version validation and is part of the durable boundary under test. `js-yaml` resolves to the read-only R71 store's real 4.3.1 bytes (lockfile pins 4.3.2) only because app-boot's package entry imports it at module scope — every durable byte in this batch is JSON, so js-yaml never parses or serializes any fixture byte. `undici` resolves to real 8.10.0 bytes (lockfile pins 8.11.2; dynamic-import-only in the loaded graph, never exercised). All deltas are registered in `tests/migration/helpers/offline-resolve-hooks-unknown-fields.mjs`.
