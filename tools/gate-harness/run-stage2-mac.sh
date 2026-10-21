#!/bin/bash
# Manual fixed-SHA entry; also used by the opt-in self-hosted workflow.
# Receives an APFS clone of Resources and its adjacent .receipt.json.
set -euo pipefail
[ "$#" -eq 6 ] || { echo 'usage: run-stage2-mac.sh <full source SHA> <Resources clone> <Resources SHA256> <pinned fixtures> <local Ark cache directory> <new output directory>' >&2; exit 2; }
HERE="$(cd "$(dirname "$0")" && pwd)"
REPOSITORY="$(cd "$HERE/../.." && pwd)"
SOURCE_SHA="$1"
TREE="$2"
TREE_SHA="$3"
FIXTURES="$4"
CACHE="$5"
OUT="$6"
NODE="$TREE/runtime/node/bin/node"
[ -x "$NODE" ] || { echo "missing bundled Node: $NODE" >&2; exit 2; }
"$NODE" "$HERE/lib/stage2-inputs.mjs" "$SOURCE_SHA" "$TREE" "$TREE_SHA" "$FIXTURES" "$CACHE" "$OUT"
# Source suites need development Node headers; candidate Node stays explicit above and in run-gate-mac.sh.
export PATH="$REPOSITORY/core/node_modules/.bin:$PATH"
cd "$REPOSITORY"
# Do not pass the interactive shell's provider tokens or production profile selectors.
# Tests retain their own existing mocks and temporary fixtures; no new profile is created here.
run_suite() {
  env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" CI=true \
    HARNESS_TEST_TREE="$TREE" "$@"
}
# Existing full repository/B suites, including all three candidate-dependent tests.
# Dependencies must have been prepared by the ordinary source build for this checkout.
run_suite npm test 2>&1 | tee "$OUT/repository-tests.log"
run_suite pnpm --dir core test --maxWorkers 2 2>&1 | tee "$OUT/source-suites.log"
run_suite node tools/repository-check.mjs --syntax 2>&1 | tee "$OUT/repository-check.log"
# Full Tier 1 set, default five-minute billing outage, all modes, hashes enabled.
exec env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" CI=true HARNESS_FIXTURES="$FIXTURES" \
  bash "$HERE/run-gate-mac.sh" "$TREE" --gates p1p2 --media quick \
  --postprocess-retry videoSettings/works --cache "$CACHE" --out "$OUT" --label "stage2-$SOURCE_SHA"
