#!/bin/sh
# Puts the app together in one folder, from which it runs wherever that folder is.
# stage.sh <folder> <host> <node>    needs Bun
#   <host>   made by desktop/scripts/stage-host.mjs
#   <node>   a Node 24 program
# Run scripts/build.sh first.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
folder=$1 host=$2 node=$3
rm -rf "$folder"
mkdir -p "$folder/resources/fonts"
cp "$here/out/keating" "$folder/keating"
# Keating's typefaces are those of the kit that its desktop apps share.
kit="$here/../rust/crates/kit/assets/fonts"
cp "$kit"/KeatingBroadside-Regular.ttf "$kit"/JetBrainsMono-* "$kit"/SpaceMono-Regular.ttf "$kit"/SpaceMono-OFL.txt "$folder/resources/fonts/"
# Sums need a typeface that says how to build them. It is too large for the repository.
math=${SUM_FONT:-$(fc-match -f '%{file}' 'Noto Sans Math')}
case $math in *NotoSansMath-Regular.ttf) cp "$math" "$folder/resources/fonts/" ;; *) echo "stage.sh: install the font Noto Sans Math, or name its file in SUM_FONT" >&2; exit 1 ;; esac
cp -r "$host" "$folder/resources/host"
# The store needs the library libatomic, and many desktops come without it.
"$node" --input-type=module -e '
import { pathToFileURL } from "node:url";
const [script, destination] = process.argv.slice(1);
const { stageLinuxLibraries } = await import(pathToFileURL(script));
await stageLinuxLibraries({ platform: "linux", arch: process.arch, destination });
' "$here/../scripts/stage-linux-libraries.mjs" "$folder/resources/system"
bun build "$here/reader/reader.ts" --target=node --format=esm --outfile="$folder/resources/reader/reader.js" >/dev/null
cp -L "$node" "$folder/resources/node"
cp "$here/../contract/models.json" "$folder/resources/models.json"
# What goes around a page that a tutor wrote, for the learner's browser.
cp "$here/../contract/page/made.html" "$folder/resources/page.html"
cp "$here/../contract/page/policies.json" "$folder/resources/page-policies.json"
# The tutor is the same person in every Keating app, so who it is comes from the web app's own source.
"$node" -e '
const { readFileSync, writeFileSync } = require("node:fs");
const [persona, protocol, to] = process.argv.slice(1);
const who = /export const DEFAULT_TEACHER_PERSONA = `([^`$]+)`;/.exec(readFileSync(persona, "utf8"));
if (!who) throw new Error("The persona of the web app was not found.");
writeFileSync(to, `${who[1].trim()}\n\n${readFileSync(protocol, "utf8")}`);
' "$here/../../web/src/keating/persona.ts" "$here/resources/protocol.md" "$folder/resources/tutor.md"
