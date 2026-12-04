#!/usr/bin/env bash
# Run the browser checks where nothing but loopback exists, so a mistake in the
# harness cannot reach a real service. usage: dev/voice-harness/run.sh [scenario ...]
# or, to listen by hand in a fresh browser profile: dev/voice-harness/run.sh --manual
# Needs `bun run panda` once, and VOICE_PLAYWRIGHT / VOICE_CHROME if not the defaults.
set -eu
cd "$(dirname "$0")/../.."
if [ "${1:-}" = "--manual" ]; then shift; export VOICE_CHECK=manual.mjs; fi
export VOICE_OUT="${VOICE_OUT:-/tmp/voice-evidence}" VOICE_PORT="${VOICE_PORT:-5199}"
export VOICE_BASE="http://127.0.0.1:$VOICE_PORT"
export SESSION_BUS="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/bus"
mkdir -p "$VOICE_OUT"
# What was run, so that a kept log stands on its own.
echo "commit $(git rev-parse HEAD 2>/dev/null || echo unknown)"
git status --short 2>/dev/null | sed "s/^/uncommitted /"
status=0
env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NODE_USE_ENV_PROXY \
	unshare --user --map-root-user --net --mount bash -c '
		set -eu
		ip link set lo up
		# A network namespace does not cut off unix sockets. Hide the ones through
		# which a host service could look a name up: the resolver and both message
		# buses. (Sound sockets stay, for --manual.)
		for dir in /run/systemd/resolve /run/dbus; do
			if [ -d "$dir" ]; then mount -t tmpfs tmpfs "$dir"; fi
		done
		if [ -S "$SESSION_BUS" ]; then mount --bind /dev/null "$SESSION_BUS"; fi
		echo "namespace interfaces: $(ip -o link show | cut -d: -f2 | tr -d " " | tr "\n" " ")/ routes: $(ip route show | wc -l)"
		for socket in /run/systemd/resolve/io.systemd.Resolve /run/dbus/system_bus_socket "$SESSION_BUS"; do
			if [ -S "$socket" ]; then echo "reachable: $socket"; exit 3; fi
			echo "hidden: $socket"
		done
		node_modules/.bin/vite --config dev/voice-harness/vite.config.ts > "$VOICE_OUT/vite.log" 2>&1 &
		vite=$!
		trap "kill $vite 2>/dev/null || true" EXIT
		for _ in $(seq 1 90); do curl -sf -o /dev/null "$VOICE_BASE/dev/voice-harness/index.html" && break; sleep 1; done
		node "dev/voice-harness/${VOICE_CHECK:-check.mjs}" "$@"
	' bash "$@" || status=$?
echo "run.sh exit $status"
exit "$status"
