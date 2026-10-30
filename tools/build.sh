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
# Apple's system compiler launcher supplies SDK discovery that a directly
# selected toolchain clang can omit. Keep the selected build runtimes first.
if [[ "$(uname -s)" == "Darwin" ]]; then
  build_node="$(command -v node)"
  build_pnpm="$(command -v pnpm)"
  build_python="$(command -v python3)"
  export PATH="${build_node%/*}:${build_pnpm%/*}:${build_python%/*}:/usr/bin:$PATH"
  [[ "$(command -v cc)" == "/usr/bin/cc" &&
     "$(command -v node)" == "$build_node" &&
     "$(command -v pnpm)" == "$build_pnpm" &&
     "$(command -v python3)" == "$build_python" ]] || {
    echo 'build requires the macOS system cc launcher and unchanged Node/pnpm/Python selection' >&2
    exit 2
  }
fi
pnpm --dir core install --frozen-lockfile
pnpm --dir core run build
# These single-level packages emit dist through their own tsc scripts; the
# normal two-level tsdown workspace deliberately does not build them.
# The adapter needs both Host/LLM declarations and the membership SDK output.
pnpm --dir core --filter @horizon/harness-membership --fail-if-no-match run build
pnpm --dir core --filter @baishang-ai/dsh-horizon-membership-rc2 --fail-if-no-match run build
node tools/gen-member-reasons.mjs . app/agent-host/lib
node tools/build-bridge.mjs
pnpm --dir core run build:desktop
node tools/normalize-generated-paths.mjs --build-record
node tools/build-image-decoder.mjs --from-build-inputs
node tools/assemble-resources.mjs
