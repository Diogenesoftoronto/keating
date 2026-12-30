#!/bin/sh
# Runs the tests that need the finished app: test-app.sh <host> <node> [test file...]
# <host> and <node> are what scripts/stage.sh takes. Every file gets a screen nobody sees, an empty home and
# no network but an address of its own for this computer, so they can run at the same time.
# Needs unshare, ip, Xvfb, xdotool, import, dbus-run-session, gdbus, gnome-keyring-daemon, secret-tool, and Python with
# the introspection data of AT-SPI.
# PHOTOS=<folder> keeps photographs. APP=<folder> tests the app in that folder, for example an unpacked package.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
host=$(realpath "$1") node=$(realpath "$2")
shift 2
[ $# -gt 0 ] || set -- "$here"/test/*.test.mjs
mkdir -p "$here/out/test"
[ -n "${APP:-}" ] || "$here/scripts/stage.sh" "$here/out/test/app" "$host" "$node"
clang -O1 "$here/test/ask_to_close.c" -o "$here/out/test/ask_to_close" -lX11
export APP_FOLDER="$(realpath "${APP:-$here/out/test/app}")" ASK_TO_CLOSE="$here/out/test/ask_to_close"
# Taking the network away needs a root of its own, and the app and the keyring want an ordinary user.
user=$(id -u)
[ "$user" -ne 0 ] || user=65534
running=
for file in "$@"; do
	log="$here/out/test/$(basename "$file").log"
	unshare -rn sh -c 'ip link set lo up && user=$1 && shift && exec unshare -U --map-user="$user" --map-group="$user" "$@"' sh "$user" "$here/scripts/screen.sh" "$node" --test --test-reporter=spec "$file" >"$log" 2>&1 &
	running="$running $!:$log"
done
failed=0
for one in $running; do
	wait "${one%%:*}" || failed=1
	grep -v '^dbus-daemon\|^SpiRegistry\|^X connection' "${one#*:}" || true
done
exit $failed
