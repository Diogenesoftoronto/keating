#!/usr/bin/env bash
# Run a command in a private network namespace with only loopback reachable, so any non-loopback
# address fails closed (coordinator rule: no live hosts, outside network blocked in the drivers).
# A dummy interface with no route keeps navigator.onLine true in Chromium (TypeScript Run checks it)
# while every non-loopback destination remains unreachable.
#
# A network namespace does not cut off unix sockets: the host resolver (systemd-resolved's varlink
# socket, D-Bus, avahi) would still answer name lookups, which then leave the machine (V2/KV, 08:05).
# So a private mount namespace covers /run, and the run refuses to start if a socket is still there. Runs are hardened from the commit that adds this; see reports/qa/keating-qa.md.
set -eu
# Resolved here: inside the user namespace the caller maps to uid 0.
export NETNS_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -ru)}"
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
		exec "$@"
	' netns "$@"
