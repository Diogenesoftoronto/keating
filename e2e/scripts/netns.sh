#!/usr/bin/env bash
# Run a command in a private network namespace with only loopback reachable, so any non-loopback
# address fails closed (coordinator rule: no live hosts, outside network blocked in the drivers).
# A dummy interface with no route keeps navigator.onLine true in Chromium (TypeScript Run checks it)
# while every non-loopback destination remains unreachable.
#
# A network namespace does not cut off unix sockets: the host resolver (systemd-resolved's varlink
# socket, or D-Bus) would still answer name lookups, which then leave the machine (V2/KV, 08:05).
# So a private mount namespace covers those sockets too, and the run refuses to start if one is
# still there. Runs are hardened from the commit that adds this; see reports/qa/keating-qa.md.
set -eu
# Resolved here: inside the user namespace the caller maps to uid 0.
export NETNS_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -ru)}"
exec env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy -u NODE_USE_ENV_PROXY \
	-u DBUS_SESSION_BUS_ADDRESS -u DBUS_SYSTEM_BUS_ADDRESS \
	unshare --user --map-root-user --net --mount --propagation private bash -c '
		set -eu
		ip link set lo up
		ip link add qa0 type dummy && ip addr add 10.254.0.1/32 dev qa0 && ip link set qa0 up
		for dir in /run/systemd/resolve /run/dbus /run/nscd /run/systemd/machines; do
			if [ -d "$dir" ]; then mount -t tmpfs -o mode=0755 tmpfs "$dir"; fi
		done
		# The session bus is a socket file in a directory the run still needs: cover just the file.
		runtime="$NETNS_RUNTIME_DIR"
		if [ -S "$runtime/bus" ]; then mount --bind /dev/null "$runtime/bus"; fi
		for socket in /run/systemd/resolve/io.systemd.Resolve /run/systemd/resolve/io.systemd.Resolve.Monitor \
			/run/dbus/system_bus_socket /var/run/dbus/system_bus_socket /run/nscd/socket /var/run/nscd/socket "$runtime/bus"; do
			if [ -S "$socket" ]; then echo "netns.sh: resolver or bus socket still reachable: $socket" >&2; exit 70; fi
		done
		exec "$@"
	' netns "$@"
