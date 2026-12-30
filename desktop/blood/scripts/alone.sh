#!/bin/sh
# Runs a command as an ordinary user without a network, but with an address of its own for this computer.
# alone.sh <command...>
# Without it the shared store would look for other devices, and commands that run side by side could meet.
# WITHOUT=<library...> hides libraries of the system, as on a computer that has none.
set -eu
# Taking these away needs a root of its own, and the app and the keyring want an ordinary user.
user=$(id -u)
[ "$user" -ne 0 ] || user=65534
exec unshare -rnm sh -euc '
ip link set lo up
for name in ${WITHOUT:-}; do
	for library in /usr/lib64/$name /usr/lib/$name /usr/lib/*-linux-gnu/$name; do [ ! -e "$library" ] || mount --bind /dev/null "$library"; done
done
user=$1
shift
exec unshare -U --map-user="$user" --map-group="$user" "$@"' sh "$user" "$@"
