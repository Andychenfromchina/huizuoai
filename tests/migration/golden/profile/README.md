# Golden profile fixtures (desktop batch, class profile)

English | [中文](README.zh.md)

Synthetic profile-directory fixtures for the R71 desktop data-root layout (`<appData>/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/profiles/desktop`, stage1-r30 reconnaissance). One fixture is one whole profile directory — the four-file surface plugin-manager's `diskState()` fingerprints (`package.json`, `cordis.patch.yml`, `pnpm-workspace.yaml`, `compatibility.json`) plus the boot-written `cordis.yml` root config.

Every fixture's durable bytes come from this repository's real write paths (apps/cli `profile-boot` `initializeProfileFromDefault` staging swap + `prepareProfile` root-config rewrite; app-boot `initProfile`, `loadProfile`/`dropRetiredBundles`/`writeProfileManifest`, `setProfileVersionExemption` locked atomic grant). Documented byte edits are labeled per fixture in `byteOrigin`. No real member data; no network; the bundle tuple is the R71 product's (`@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app`), unresolved in this offline sandbox and therefore recorded as skipped with the resolution diagnostic.

| fixture | byte origin | pinned semantics |
| --- | --- | --- |
| fresh-init-from-template | real write path | staging swap leaves no leftover; first boot writes the canonical empty root config; template patch parses to `[]`; initProfile re-run is a byte-preserving no-op; a clean load writes nothing |
| version-exemption-pinned | real write path | grant bytes exact (2-space JSON + newline) at mode 0600; re-grant and unlisted-version revocation are byte-preserving no-ops; revoking the granted version empties the file to exactly `{}\n` |
| legacy-unknown-manifest-fields | real bytes + documented field addition | unknown manifest fields are preserved by the real reader; the medium is never rewritten without a normalization |
| retired-bundle-normalized | real bytes + documented retired-bundle insertion | real load drops the retired bundle mid-list and the rewritten manifest equals the healthy bytes exactly |
| corrupt-compatibility-refused | real bytes + documented truncation | an unreadable compatibility file authorizes nothing, is marked not rewritable, and a grant refuses to discard it; the profile still loads and the corrupt bytes are never rewritten |

Regenerate (self-checks every fixture through the real recovery path before writing):

```sh
node --experimental-transform-types tests/migration/golden/profile/generate.mjs
```

Recovery regression (independent of the generator):

```sh
node --experimental-transform-types --test tests/migration/golden-profile-recovery.test.mjs
```

Offline boundaries: `js-yaml` resolves to the read-only R71 store's real 4.3.1 bytes (lockfile pins 4.3.2; parse-only here, never a serializer of fixture bytes) and `undici` to real 8.10.0 bytes (lockfile pins 8.11.2; dynamic-import-only in the loaded graph, never exercised); both deltas are registered in `tests/migration/helpers/offline-resolve-hooks-profile.mjs`.
