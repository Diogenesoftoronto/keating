#!/bin/sh
# Puts the app together in one folder, from which it runs wherever that folder is.
# stage.sh <folder> <host> <nitro> <node>
#   <host>   made by desktop/scripts/stage-host.mjs
#   <nitro>  the web app and its server, with server/index.mjs in it
#   <node>   a Node 24 program
# Run scripts/build.sh first.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
folder=$1 host=$2 nitro=$3 node=$4
rm -rf "$folder"
mkdir -p "$folder/resources/page"
cp "$here/out/keating" "$folder/keating"
cp "$here/page/"* "$here/../contract/bridge.js" "$folder/resources/page/"
cp -r "$host" "$folder/resources/host"
cp -r "$nitro" "$folder/resources/nitro"
cp -L "$node" "$folder/resources/node"
