#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" == "--verify-b84" ]]; then
  [[ -n "${2:-}" ]] || { echo 'usage: tools/build.sh --verify-b84 <fixed Resources directory>' >&2; exit 2; }
  exec node tools/verify-b84.mjs "$2"
fi
[[ $# -eq 0 ]] || { echo 'usage: tools/build.sh [--verify-b84 <fixed Resources directory>]' >&2; exit 2; }
# Keep missing source/assembler/artifact mappings blocking, with exact paths in
# the report. Do not recompile stale TS over cumulative runtime fixes.
node tools/build-preflight.mjs --report build/preflight.json
expected_pnpm="$(node -p "require('./core/package.json').packageManager.replace(/^pnpm@/, '')")"
[[ "$(pnpm --version)" == "$expected_pnpm" ]] || { echo "build requires pnpm $expected_pnpm" >&2; exit 2; }
pnpm --dir core install --frozen-lockfile
pnpm --dir core run build
# These single-level packages emit dist through their own tsc scripts; the
# normal two-level tsdown workspace deliberately does not build them.
# The adapter needs both Host/LLM declarations and the membership SDK output.
pnpm --dir core --filter @horizon/harness-membership --fail-if-no-match run build
pnpm --dir core --filter @baishang-ai/dsh-horizon-membership-rc2 --fail-if-no-match run build
pnpm --dir core run build:desktop
node tools/normalize-generated-paths.mjs --build-record
node tools/assemble-resources.mjs
