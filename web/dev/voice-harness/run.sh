#!/usr/bin/env bash
# Run the browser checks where nothing but this machine exists, so a mistake in the
# harness cannot reach a real service. usage: dev/voice-harness/run.sh [scenario ...]
# or, to listen by hand in a fresh browser profile: dev/voice-harness/run.sh --manual
# Needs `bun run panda` once, and VOICE_PLAYWRIGHT / VOICE_CHROME if not the defaults.
#
# Network: loopback and a dummy interface with no route (without it the browser
# reports itself offline). Unix sockets: all of /run is covered, because the
# resolver, message buses, avahi and others there can reach outside on a caller's
# behalf. --manual gets back only the sound and display sockets.
set -eu
cd "$(dirname "$0")/../.."
if [ "${1:-}" = "--manual" ]; then shift; export VOICE_CHECK=manual.mjs; fi
export VOICE_OUT="${VOICE_OUT:-/tmp/voice-evidence}" VOICE_PORT="${VOICE_PORT:-5199}"
export VOICE_BASE="http://127.0.0.1:$VOICE_PORT"
# Resolved here: inside the user namespace the caller maps to uid 0.
export VOICE_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export VOICE_KEEP=""
if [ "${VOICE_CHECK:-}" = "manual.mjs" ]; then VOICE_KEEP="pipewire-0 pulse/native ${WAYLAND_DISPLAY:-}"; fi
mkdir -p "$VOICE_OUT"
# What was run, so that a kept log stands on its own.
echo "date $(date -Is)"
echo "commit $(git rev-parse HEAD 2>/dev/null || echo unknown)"
git status --short 2>/dev/null | sed "s/^/uncommitted /"
status=0
env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NODE_USE_ENV_PROXY \
	-u DBUS_SESSION_BUS_ADDRESS -u DBUS_SYSTEM_BUS_ADDRESS \
	unshare --user --map-root-user --net --mount --propagation private bash -c '
		set -eu
		ip link set lo up
		ip link add qa0 type dummy && ip addr add 10.254.0.1/32 dev qa0 && ip link set qa0 up
		# Hold the sockets to be kept, cover /run, then put only those back.
		hold=$(mktemp -d)
		index=0
		for name in $VOICE_KEEP; do
			index=$((index + 1))
			if [ -S "$VOICE_RUNTIME_DIR/$name" ]; then touch "$hold/$index"; mount --bind "$VOICE_RUNTIME_DIR/$name" "$hold/$index"; fi
		done
		mount -t tmpfs -o mode=0755 tmpfs /run
		mkdir -p "$VOICE_RUNTIME_DIR" && chmod 0700 "$VOICE_RUNTIME_DIR"
		index=0
		for name in $VOICE_KEEP; do
			index=$((index + 1))
			if [ -e "$hold/$index" ]; then
				mkdir -p "$(dirname "$VOICE_RUNTIME_DIR/$name")" && touch "$VOICE_RUNTIME_DIR/$name"
				mount --bind "$hold/$index" "$VOICE_RUNTIME_DIR/$name"
				umount "$hold/$index" && rm "$hold/$index"
				echo "kept: $VOICE_RUNTIME_DIR/$name"
			fi
		done
		rmdir "$hold"
		echo "namespace interfaces: $(ip -o link show | cut -d: -f2 | tr -d " " | tr "\n" " ")/ routes: $(ip route show | wc -l)"
		# Anything left under /run that was not put back on purpose stops the run.
		others=0
		for socket in $(find /run /var/run/ -type s 2>/dev/null); do
			case " $VOICE_KEEP " in *" ${socket#"$VOICE_RUNTIME_DIR"/} "*) ;; *) echo "reachable: $socket"; others=1 ;; esac
		done
		if [ "$others" -ne 0 ]; then exit 3; fi
		echo "/run covered"
		# The dev server gets an empty home: its plugins must find no settings or sign-ins.
		empty=$(mktemp -d)
		HOME="$empty" CODEX_HOME="$empty" COPILOT_HOME="$empty" \
			node_modules/.bin/vite --config dev/voice-harness/vite.config.ts > "$VOICE_OUT/vite.log" 2>&1 &
		vite=$!
		trap "kill $vite 2>/dev/null || true; rm -rf \"$empty\"" EXIT
		for _ in $(seq 1 90); do curl -sf -o /dev/null "$VOICE_BASE/dev/voice-harness/index.html" && break; sleep 1; done
		node "dev/voice-harness/${VOICE_CHECK:-check.mjs}" "$@"
	' bash "$@" || status=$?
echo "run.sh exit $status"
exit "$status"
