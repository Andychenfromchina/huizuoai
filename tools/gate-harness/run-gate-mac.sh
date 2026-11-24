#!/bin/bash
# One command for macOS Terminal: run the gate harness on a candidate with the candidate's own Node.
#
#   bash run-gate-mac.sh <…/汇作AI.app/Contents/Resources> [harness options]
#
# Example (build 79 baseline, about 40 minutes, no network, no fees):
#   HARNESS_FIXTURES="/path/to/pinned-fixtures" bash tools/gate-harness/run-gate-mac.sh \
#     "/path/to/sealed/汇作AI.app/Contents/Resources" \
#     --label b79-baseline --gates A1,A2,A5,A6,A7,A8,A9,G3
# Media: explicit HARNESS_FIXTURES only; --media full for full-set release acceptance.
#
# Safe with the installed 汇作AI open: the harness Host runs on its own port, in its own data folder
# under gate-harness/runs/, with mocks for the model, the billing server and Ark. It reads the
# candidate tree only. The report is gate-harness/runs/<label>/GATE-REPORT.md.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TREE="${1:?usage: run-gate-mac.sh <…/汇作AI.app/Contents/Resources> [harness options]}"; shift
NODE="$TREE/runtime/node/bin/node"
[ -x "$NODE" ] || { echo "no bundled Node at $NODE (is this a Contents/Resources folder?)"; exit 2; }
"$NODE" --version >/dev/null || { echo "the bundled Node does not start"; exit 2; }
exec "$NODE" "$HERE/bin/run-gate.mjs" --tree "$TREE" "$@"
