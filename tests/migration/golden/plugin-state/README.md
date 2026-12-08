# Golden plugin-state fixtures (desktop batch, class plugin-state)

English | [中文](README.zh.md)

Five synthetic fixtures pinning the durable plugin declaration set plus enablement state of the R71 desktop profile as one unit, per the stage1-r30 reconnaissance: `package.json` (`dependencies` + `dsh.profile.bundles`), `cordis.patch.yml` (entry enablement), and `compatibility.json` (exact-version exemptions). Runtime FiberState is not a durable surface and no fixture records it.

Sandboxes reproduce the R71 data-root layout (`appData/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness/profiles/desktop`), so R05 data-retention acceptance keeps its real referent. Every product byte is produced by the real write paths (`initProfile`, plugin-manager `saveManifest`/`writePluginEnabled`, app-boot `setProfileVersionExemption`); the only synthetic bytes are the third-party fixture bundle under `node_modules` (no real package exists) and the documented corruption in the last fixture. The bundles-array computations are selectBundle's documented transformations applied by hand: constructing the Cordis-hosted PluginManager service needs pnpm and a live loader (offline boundary, registered).

| fixture | pins |
| --- | --- |
| declared-set-plus-disable-roundtrip | declaration set (dependency record + selection) at 0600; disable row kept; offline composition warns without pruning; redundant-disable no-op; enable → re-disable round trip restores bytes |
| deselected-bundle-dependency-retained | deselected bundle never resolution-attempted (absent from layers AND skippedBundles); dependency record retained verbatim; management read of the uninstalled declaration throws the resolution diagnostic |
| missing-dependency-declaration-kept | intact declaration set + absent node_modules: skip with the `dsh plugin --profile desktop install` remedy; declaration and enablement bytes never dropped or pruned; composition warns exactly, never throws |
| exemption-gated-bundle-load | exact-version exemption alone gates the incompatible bundle's layer load; revoke leaves `{}` and denies with the incompatibility diagnostic; re-grant restores the recorded medium byte-for-byte |
| corrupt-manifest-refused-isolated | corrupt declaration set propagates the raw SyntaxError; enablement layer and compatibility file still read; nothing is repaired or rewritten |

Regenerate: `node --experimental-transform-types tests/migration/golden/plugin-state/generate.mjs` (a fixture is persisted only after the shared driver confirms its recorded expectations on a fresh sandbox). Recovery regression: `node --experimental-transform-types --test tests/migration/golden-plugin-state-recovery.test.mjs`.

Runtime pin: both sides abort unless `getDshRuntimeVersion()` is exactly `0.2.2-rc.1`.
