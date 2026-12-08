# Golden resource-and-loading-identity fixtures (desktop batch, class resource-and-loading-identity)

English | [中文](README.zh.md)

Ten synthetic fixtures pinning the runtime resource tree's durable identity surfaces of the R71 desktop layout, per the stage1-r30 reconnaissance: `Resources/baishang-entry/desktop-runtime.json` (schemaVersion / release / platform / arch / sharedPackages / files, plus the R71 execution extension restored in stage1-r41 and the R71 link seal) cross-checked against `Resources/release-info.json` by the real `readDesktopRuntimeIdentity` in main.ts — the recorded / incomplete / mismatch / unavailable four-state boundary — together with the launch-identity projection of the byte-identical R71 runtime-identity.ts.

Sandboxes reproduce the R71 bundle-internal resource layout (`resourcesRoot/baishang-entry`, `resourcesRoot/release-info.json`), so R05 data-retention acceptance keeps its real referent. Every descriptor byte is produced by the real write path (`runtimeFixture` + `writeDesktopRuntime` with execution inputs, sealed against the real assembly target `{ platform: 'darwin', arch: 'arm64' }`); release-info bytes use the real assembly serializer expression with synthetic values. The documented post-seal edits (digest tamper, unknown-field injection, post-seal symlinks, truncated release-info) are labeled in each fixture's `byteOrigin`.

| fixture | pins |
| --- | --- |
| recorded-full-identity | descriptor execution ↔ release-info agree → `recorded` with the exact {buildNumber, buildId}; strict read keeps execution; verification passes; launch `recorded` with the full build block; reads never rewrite |
| legacy-descriptor-no-execution | official-shaped descriptor without execution → `incomplete`, buildId null even with complete release-info beside it; descriptor still reads/verifies; launch `legacy`, no build block |
| mismatched-release-info | disagreeing buildIds → `mismatch`, buildNumber null, descriptor-side buildId retained; launch still `recorded` (launch identity never consults release-info) |
| incomplete-release-info-missing-build-id | release-info without buildId → `incomplete`, descriptor buildId retained; no fallback to any other field |
| incomplete-release-info-missing-build-number | release-info without buildNumber → `incomplete`, descriptor buildId retained; no fallback |
| tampered-execution-strict-rejected | post-seal digest tamper: relaxed read tolerates (execution absent — attestation never a global startup gate), strict read throws the digest diagnostic, verification rejects, shell identity `unavailable` + null buildId, launch INVALID_DESCRIPTOR, nothing repaired |
| corrupt-release-info-unavailable | truncated release-info → `unavailable` with the descriptor-side buildId retained; the sealed tree still reads/verifies/launches `recorded` |
| unknown-fields-not-projected | the real full release-info field set (employee_version, membership, limitations, …) and an unknown descriptor field: projection is exactly {status, buildNumber, buildId} — employee_version never becomes the build number, nothing else leaks; unknown descriptor field absent from the read result |
| sealed-links-inventoried | valid relative symlink sealed into the descriptor link inventory (raw + resolved target), verification passes with the link intact, identity `recorded` |
| escaping-link-verification-refused | post-seal symlink escaping the runtime root: metadata reads never walk the tree and stay `recorded`; build-time verification is the gate and rejects with the escape diagnostic; the link is preserved as-found |

Regenerate: `node --experimental-transform-types tests/migration/golden/resource-and-loading-identity/generate.mjs` (a fixture is persisted only after the shared driver confirms its recorded expectations on a fresh sandbox). Recovery regression: `node --experimental-transform-types --test tests/migration/golden-resource-and-loading-identity-recovery.test.mjs`.

Runtime pin: both sides abort unless the candidate desktop package version is exactly `0.2.2-rc.1`.
