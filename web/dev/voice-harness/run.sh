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
mkdir -p "$VOICE_OUT"
exec env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NODE_USE_ENV_PROXY \
	unshare --user --map-root-user --net --mount bash -c '
		set -eu
		ip link set lo up
		# The host resolver listens on a unix socket, which a network namespace does
		# not cut off: cover it, so no name lookup can leave either.
		if [ -d /run/systemd/resolve ]; then mount -t tmpfs tmpfs /run/systemd/resolve; fi
		node_modules/.bin/vite --config dev/voice-harness/vite.config.ts > "$VOICE_OUT/vite.log" 2>&1 &
		vite=$!
		trap "kill $vite 2>/dev/null || true" EXIT
		for _ in $(seq 1 90); do curl -sf -o /dev/null "$VOICE_BASE/dev/voice-harness/index.html" && break; sleep 1; done
		node "dev/voice-harness/${VOICE_CHECK:-check.mjs}" "$@"
	' bash "$@"
