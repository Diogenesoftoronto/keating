#!/bin/sh
# Makes out/keating-blood-<version>-linux-<processor>.tar.xz: the app in one folder that runs from wherever it is.
# package.sh <host> <node>
#   As for scripts/stage.sh. Take the Node program from nodejs.org, with its LICENSE one folder above: a Node that came
#   with a system needs the libraries of that system.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
host=$(realpath "$1") node=$(realpath "$2")
version=$(sed -n 's/^ *version: "\(.*\)"$/\1/p' "$here/package.blood")
name=keating-blood-$version-linux-$(uname -m)
"$here/scripts/build.sh"
work="$here/out/package"
rm -rf "$work"
"$here/scripts/stage.sh" "$work/$name" "$host" "$node"
strip "$work/$name/keating"
cp "$here/../../web/public/apple-touch-icon.png" "$work/$name/help.keating.desktop.png"
cp "$here/../flatpak/help.keating.desktop.desktop" "$here/../../LICENSE" "$work/$name/"
# What the app is made of beside its own code. The host's parts bring their licences in resources/host.
mkdir "$work/$name/licences"
cp "$(dirname "$node")/../LICENSE" "$work/$name/licences/node.txt"
cp "$(dirname "$(command -v blood)")/LICENSE" "$work/$name/licences/blood.txt"
cp "$here/../rust/crates/kit/assets/fonts/NotoSans-OFL.txt" "$work/$name/licences/noto-sans-math.txt"
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$work" -cf - "$name" | xz -T4 -6 >"$here/out/$name.tar.xz"
rm -rf "$work"
echo "$here/out/$name.tar.xz"
