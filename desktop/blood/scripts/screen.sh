#!/bin/sh
# Runs a command on a screen nobody sees, with a session bus of its own and empty home folders.
# screen.sh <command...>
# The window is drawn in software here, and the command's own exit status is what comes back.
set -eu
home=$(mktemp -d "${TMPDIR:-/tmp}/keating-screen.XXXXXX")
mkdir -m 700 "$home/run"
export HOME="$home" XDG_RUNTIME_DIR="$home/run" XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache"
export GSK_RENDERER=cairo GDK_BACKEND=x11 GTK_A11Y=atspi GSETTINGS_BACKEND=memory
show() {
	# Without -noreset the screen starts anew whenever its last program leaves, and turns away the one that comes just then.
	Xvfb -displayfd 3 -screen 0 1280x860x24 -nolisten tcp -noreset 3>"$home/display" 2>/dev/null &
	screen=$!
}
show
trap 'kill $screen 2>/dev/null; wait $screen 2>/dev/null; rm -rf "$home"' EXIT
left=20
while ! [ -s "$home/display" ]; do
	sleep 0.05
	# Screens that start side by side can want the same number. The one that does not get it ends at once.
	kill -0 $screen 2>/dev/null && continue
	left=$((left - 1))
	[ $left -gt 0 ] || { echo "screen.sh: Xvfb does not start" >&2; exit 1; }
	show
done
export DISPLAY=":$(cat "$home/display")"
dbus-run-session -- "$@"
