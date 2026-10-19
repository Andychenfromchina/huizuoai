#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" == "--verify-b84" ]]; then
  [[ -n "${2:-}" ]] || { echo 'usage: tools/build.sh --verify-b84 <fixed Resources directory>' >&2; exit 2; }
  exec node tools/verify-b84.mjs "$2"
fi
echo 'BUILD_NOT_READY: this is the b84 migration seed, not a release build.' >&2
echo 'Canonical source/generator closure and downloadable artifacts are pending. See MIGRATION.md.' >&2
echo 'No files were assembled, installed, or marked as a passing gate.' >&2
exit 2
