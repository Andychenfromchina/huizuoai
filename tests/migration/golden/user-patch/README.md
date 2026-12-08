# Golden user-patch fixtures (desktop batch, class user-patch)

English | [中文](README.zh.md)

Synthetic fixtures for the two user patch layers under the R71 desktop data-root layout (stage1-r30 reconnaissance): the profile layer `<dshHome>/profiles/desktop/cordis.patch.yml` and the Harness-home layer `<dshHome>/cordis.patch.yml`, with `dshHome` at `<appData>/BaishangAI/official-electron/profile-v1/baishang-electron-v1/harness`. One fixture is one profile directory plus its optional home-layer file.

The profile layer's durable bytes come from this repository's real write paths wherever a product writer exists: app-boot `initProfile` (shipped empty template) and plugin-manager's `writePluginEnabled` (comment-preserving enablement edits through `writeFileAtomic` at mode 0600). The Harness-home layer is a user-authored file with no product writer; its bytes are synthetic user-authored. Corruption fixtures start from real or authored bytes and apply one documented byte replacement each; every fixture labels its origin in `byteOrigin`. No real member data; no network.

The layered patch stack these fixtures pin (app-boot `readProfilePatches`): bundle layers in `dsh.profile.bundles` order → the profile's own `cordis.patch.yml` → the Harness-home `cordis.patch.yml` → `--patch` overlays → the telemetry switch. Two invalidity levels are pinned separately: an invalid FILE (unparsable, non-array) fails loud and is never silently skipped; a valid file referencing an absent ROW is a loud per-entry Loader warning whose valid siblings still apply.

| fixture | byte origin | pinned semantics |
| --- | --- | --- |
| profile-layer-enablement-roundtrip | real write path | template → real disable/enable cycle: exact bytes, 0600 after atomic rewrite, header comment preserved, redundant edit is a no-op no-write, full round trip restores the medium |
| legacy-r71-era-bytes-editable | synthetic legacy-style bytes + one real edit | earlier-generation block-style bytes with a redundant `disabled: false` and a `!!js` row parse with the expression node intact; the current writer edits the override in place, comment and `!!js` row untouched |
| home-layer-overrides-profile-layer | real write path + synthetic home bytes | profile layer precedes home layer; the home patch, applied last, wins; a missing home file is no layer and never an error |
| corrupt-home-layer-fail-loud | real write path + documented corruption | an unparsable home layer throws from both the patch loader and the launcher's `readProfilePatches`; the profile layer still parses; neither layer's bytes are rewritten |
| corrupt-profile-layer-refused | real write path + documented replacement | a non-array profile layer fails loud on a full load; a bundles-only load (`userLayer: false`) skips it; the patch loader never silently skips it; the medium is never rewritten |
| unknown-target-warnings | synthetic user-authored bytes | absent-id override, id-less patch, name mismatch, insert into absent group, and insert into non-group each produce their exact Loader warning in order; nothing throws; the valid sibling override still applies; the medium is never rewritten |

Regenerate (self-checks every fixture through the real recovery path before writing):

```sh
node --experimental-transform-types tests/migration/golden/user-patch/generate.mjs
```

Recovery regression (independent of the generator):

```sh
node --experimental-transform-types --test tests/migration/golden-user-patch-recovery.test.mjs
```
