#!/bin/sh
# Runs a command as an ordinary user without a network, but with an address of its own for this computer.
# alone.sh <command...>
# Without it the shared store would look for other devices, and commands that run side by side could meet.
set -eu
# Taking the network away needs a root of its own, and the app and the keyring want an ordinary user.
user=$(id -u)
[ "$user" -ne 0 ] || user=65534
exec unshare -rn sh -c 'ip link set lo up && user=$1 && shift && exec unshare -U --map-user="$user" --map-group="$user" "$@"' sh "$user" "$@"
