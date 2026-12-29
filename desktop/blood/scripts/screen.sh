#!/bin/sh
# Runs a command on a screen nobody sees, with a session bus of its own and empty home folders.
# screen.sh <command...>
# WebKit draws in software here, and the command's own exit status is what comes back.
set -eu
home=$(mktemp -d "${TMPDIR:-/tmp}/keating-screen.XXXXXX")
mkdir -m 700 "$home/run"
export HOME="$home" XDG_RUNTIME_DIR="$home/run" XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache"
export LIBGL_ALWAYS_SOFTWARE=1 GDK_BACKEND=x11 NO_AT_BRIDGE=1 GSETTINGS_BACKEND=memory
Xvfb -displayfd 3 -screen 0 1280x860x24 -nolisten tcp 3>"$home/display" 2>/dev/null &
screen=$!
trap 'kill $screen 2>/dev/null; wait $screen 2>/dev/null; rm -rf "$home"' EXIT
while ! [ -s "$home/display" ]; do sleep 0.05; done
export DISPLAY=":$(cat "$home/display")"
dbus-run-session -- "$@"
