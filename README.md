# 汇作AI · Huizuo

Private repository: **Andychenfromchina/huizuo**. The existing repository and
initial commit are retained; the owner chose this name instead of `huizuo-app`.

## Migration status (20 Oct 2026)

This branch contains a **b84 code seed**, not a completed release or a validated
source rebuild. It does not include unaccepted build 85/86 work.

The later R63 installation is now confirmed separately. Its frozen package
selection still does not contain a complete source rebuild: the v4 source-map /
v5 host-session conflict remains. See the [current gap summary](MIGRATION.md)
before treating an installed b85 App as the missing compiler inputs.

- `app/`: shipped b84 application/agent/plugin code, including authored JavaScript.
- `core/`: shipped b84 Harness packages, available canonical source, notices and
  lockfile. Some packages still contain runtime JS without complete source.
- `profile-templates/`: frozen b84 templates; generated pin extraction is pending.
- `tools/`: repository checks and the existing B mock-gate harness.
- `tests/B/`: B harness self-tests; `tests/migration/`: export safety checks.
- `artifacts.lock.json`: five private runtime archives with archive/tree SHA256,
  byte sizes and GitHub asset IDs; the full assembler mapping is still incomplete.
- `provenance/`: per-file baseline hashes, without local absolute source paths.

The fixed b84 Resources tree was independently read and hashed:
`22f2b86b039010dd1e277b247d4a254746537b4542427dee61e1d82a4b342077`.
This is not the Git tree ID and does not mean the exported source can rebuild it.

```sh
# No dependency installation or credentials needed for these checks (Node 24).
npm test
npm run scan:secrets
npm run scan
# Read-only verification of an existing fixed b84 Resources directory:
bash tools/build.sh --verify-b84 /path/to/Resources
```

The developer-home scan is now clean, with behavior tests for migrated runtime
paths. 3,346 additional source/build inputs have recorded provenance; source-map
content is not assumed to match every later cumulative runtime patch.
The five pinned archives have been restored into a fresh directory and every
archive and extracted tree digest verified. This is **input restoration**, not an
application build or release acceptance.
The restoration tool also rejects composed symbolic-link escapes and cycles;
the five pinned archives' 602 existing links pass that read-only check.

The release build now reports exact missing inputs in `build/preflight.json` and
exits nonzero before compilation until canonical source, generators and resource
assembly are closed. It does not replace missing inputs with the signed b84 App,
silently rebuild stale TS over runtime fixes, or waive checks to make CI green.

```sh
# Restore already-downloaded private inputs; destination must not exist.
# Set these to your explicit cache and a NEW destination, not a production App.
python3 -B tools/restore_artifacts.py --cache "$HUIZUO_ARTIFACT_CACHE" \
  --output "$HUIZUO_NEW_RESOURCES"
# Actual full-build entry; currently blocked by the reported missing inputs.
npm run build
```

See [MIGRATION.md](MIGRATION.md) for the remaining PRD work and acceptance bounds.

Runtime inputs are hosted in the private
[runtime-b84-20261019 prerelease](https://github.com/Andychenfromchina/huizuo/releases/tag/runtime-b84-20261019).
GitHub authentication is required to download them. This tag is **not** an
application RC or installer and does not authorize installation. Verify the
archive SHA against the lockfile; the tree hash alone excludes file modes and
does not prove a complete, executable application.
