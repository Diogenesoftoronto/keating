#!/usr/bin/env bash
# Run a command in a private network namespace with only loopback reachable, so any non-loopback
# address fails closed (coordinator rule: no live hosts, outside network blocked in the drivers).
# A dummy interface with no route keeps navigator.onLine true in Chromium (TypeScript Run checks it)
# while every non-loopback destination remains unreachable.
#
# A network namespace does not cut off unix sockets: the host resolver (systemd-resolved's varlink
# socket, D-Bus, avahi) would still answer name lookups, which then leave the machine (V2/KV, 08:05).
# So a private mount namespace covers /run, and the run refuses to start if a socket is still there. Runs are hardened from the commit that adds this; see reports/qa/keating-qa.md.
#
# Network namespaces do not separate processes, so the run also gets its own PID namespace with its own /proc
# (coordinator rule, 13:39: never stop processes by name). Inside, `ps` and any name pattern see only this run's
# processes, and no server or browser outlives the run:
# - this script's process (after the exec below) stays in the host PID namespace, so hrun's TERM still reaches it;
#   it passes TERM, INT and HUP on to the command;
# - the command runs under a first process (PID 1 of the namespace) that is SIGKILLed if this script dies by any
#   means (setpriv --pdeathsig); when PID 1 ends, the kernel ends everything left in the namespace.
set -eu
# Resolved here: inside the user namespace the caller maps to uid 0.
export NETNS_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -ru)}"
# PID 1 has no default signal handling, so it runs the command as a child and passes signals on, then exits with
# the command's status. `<&0` keeps stdin: a non-interactive shell would give a background job /dev/null.
export NETNS_PID1='
	mount -t proc proc /proc
	"$@" <&0 &
	child=$!
	trap "kill -TERM $child 2>/dev/null || :" TERM INT HUP
	while :; do wait "$child" && status=0 || status=$?; kill -0 "$child" 2>/dev/null || exit "$status"; done
'
exec env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NODE_USE_ENV_PROXY \
	-u DBUS_SESSION_BUS_ADDRESS -u DBUS_SYSTEM_BUS_ADDRESS \
	unshare --user --map-root-user --net --mount --propagation private bash -c '
		set -eu
		ip link set lo up
		ip link add qa0 type dummy && ip addr add 10.254.0.1/32 dev qa0 && ip link set qa0 up
		# Every host service socket lives under /run (resolved, D-Bus, avahi .local multicast, cups,
		# podman, sssd, gssproxy, and the session sockets in /run/user): cover all of /run, keep an empty
		# runtime directory, and refuse to start if any unix socket is left there.
		mount -t tmpfs -o mode=0755 tmpfs /run
		mkdir -p "$NETNS_RUNTIME_DIR" && chmod 0700 "$NETNS_RUNTIME_DIR"
		left=$(find /run /var/run/ -type s 2>/dev/null | head -5)
		if [ -n "$left" ]; then echo "netns.sh: host sockets still reachable: $left" >&2; exit 70; fi
		# The PID namespace comes last, without --fork (unshare --fork ignores TERM): this shell stays in the host
		# PID namespace, and its first child, the setpriv below, becomes PID 1 of the new one. Nothing else may fork
		# first, so this shell reads no BASH_ENV/ENV startup file (which can fork); the command gets BASH_ENV back.
		export NETNS_BASH_ENV="${BASH_ENV-}"
		exec env -u BASH_ENV -u ENV unshare --pid bash -c '"'"'
			setpriv --pdeathsig KILL env ${NETNS_BASH_ENV:+"BASH_ENV=$NETNS_BASH_ENV"} bash -c "$NETNS_PID1" pid1 "$@" <&0 &
			pid1=$!
			trap "kill -TERM $pid1 2>/dev/null || :" TERM INT HUP
			while :; do wait "$pid1" && status=0 || status=$?; kill -0 "$pid1" 2>/dev/null || exit "$status"; done
		'"'"' netns "$@"
	' netns "$@"
