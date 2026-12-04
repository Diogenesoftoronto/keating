#!/usr/bin/env bash
# Run a command in a private network namespace with only loopback reachable, so any non-loopback
# address fails closed (coordinator rule: no live hosts, outside network blocked in the drivers).
# A dummy interface with no route keeps navigator.onLine true in Chromium (TypeScript Run checks it)
# while every non-loopback destination remains unreachable.
exec unshare -rn bash -c 'ip link set lo up && ip link add qa0 type dummy && ip addr add 10.254.0.1/32 dev qa0 && ip link set qa0 up && exec "$@"' netns "$@"
