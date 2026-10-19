# 汇作AI · Huizuo

Private repository: **Andychenfromchina/huizuo**. The existing repository and
initial commit are retained; the owner chose this name instead of `huizuo-app`.

## Migration status (19 Oct 2026)

This branch contains a **b84 code seed**, not a completed release or a validated
source rebuild. It does not include unaccepted build 85/86 work.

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

`npm run scan` is expected to expose existing developer-home dependencies.
The release build deliberately returns `BUILD_NOT_READY` until the missing
canonical source, generator and artifact inputs are integrated. Do not replace
these failures with blanket exclusions or use this branch as an installation.

See [MIGRATION.md](MIGRATION.md) for the remaining PRD work and acceptance bounds.

Runtime inputs are hosted in the private
[runtime-b84-20261019 prerelease](https://github.com/Andychenfromchina/huizuo/releases/tag/runtime-b84-20261019).
GitHub authentication is required to download them. This tag is **not** an
application RC or installer and does not authorize installation. Verify the
archive SHA against the lockfile; the tree hash alone excludes file modes and
does not prove a complete, executable application.
