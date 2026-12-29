#!/bin/sh
# Runs the tests that need the finished app: test-app.sh <host> <node> [test file...]
# <host> and <node> are what scripts/stage.sh takes. Every file gets a screen nobody sees, an empty home and
# no network but an address of its own for this computer, so they can run at the same time.
# PHOTOS=<folder> keeps photographs.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
host=$(realpath "$1") node=$(realpath "$2")
shift 2
[ $# -gt 0 ] || set -- "$here"/test/*.test.mjs
"$here/scripts/stage.sh" "$here/out/test/app" "$host" "$here/test/nitro" "$node"
clang -O1 "$here/test/ask_to_close.c" -o "$here/out/test/ask_to_close" -lX11
export APP_FOLDER="$here/out/test/app"
running=
for file in "$@"; do
	log="$here/out/test/$(basename "$file").log"
	unshare -rn sh -c 'ip link set lo up && exec "$@"' sh "$here/scripts/screen.sh" "$node" --test --test-reporter=spec "$file" >"$log" 2>&1 &
	running="$running $!:$log"
done
failed=0
for one in $running; do
	wait "${one%%:*}" || failed=1
	grep -v '^dbus-daemon\|^SpiRegistry\|^X connection' "${one#*:}" || true
done
exit $failed
