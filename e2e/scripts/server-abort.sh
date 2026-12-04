#!/usr/bin/env bash
# SV1: does the production server survive clients that drop mid-response?
# Usage: server-abort.sh <staged-dir> <results-dir> [--iterations=200] [--only=<regex>] [--trap=off] [--suite=credit [--adapter=off]]
#   --trap=off runs the servers without Nitro's process-wide uncaughtException trap.
#   --suite=credit runs the credit-spending and provider routes with a synthetic session adapter
#   (--adapter=off: as the repository ships, with none registered).
#   <staged-dir> holds .output-site, .output-app and start-hosted.mjs, as Dockerfile.web lays them out.
# Run inside a loopback-only namespace:
#   hrun --wait 1800 -- <qa>/e2e/scripts/netns.sh <this script> <staged-dir> <results-dir>
# Uses ports 45981 (site), 45991 (app) and 45993 (upstream stub). Exit 0 only if every row passes.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ $# -ge 2 ] || { echo "usage: $0 <staged-dir> <results-dir> [--iterations=N] [--only=regex] [--trap=off]" >&2; exit 64; }
STAGED=$(cd "$1" && pwd); mkdir -p "$2"; RESULTS=$(cd "$2" && pwd); shift 2
if command -v ip >/dev/null && [ -n "$(ip route show default)" ]; then
  echo "refusing to run with an outside route: wrap this script in e2e/scripts/netns.sh" >&2; exit 78
fi
for part in .output-site/server/index.mjs .output-app/server/index.mjs start-hosted.mjs; do
  [ -f "$STAGED/$part" ] || { echo "missing $STAGED/$part" >&2; exit 66; }
done
# The file-read cases edit assets and the server writes .data, so everything runs from a copy.
WORK=$(mktemp -d "$RESULTS/work.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
cp -a --reflink=auto "$STAGED/.output-site" "$STAGED/.output-app" "$STAGED/start-hosted.mjs" "$WORK/"
: >"$RESULTS/server.log"
printf '%s %s %s %s\n' "$HERE/server-abort.sh" "$STAGED" "$RESULTS" "$*" >"$RESULTS/command.txt"
cat "$STAGED"/.output-*/e2e-build.txt >"$RESULTS/build-stamp.txt"
node "$HERE/server-abort-suite.mjs" "$WORK" "$RESULTS" "$@"
