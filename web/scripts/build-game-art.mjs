#!/usr/bin/env node
// node web/scripts/build-game-art.mjs [arcade trace misprint bookmoth]
//
// Keep the original transparent PNGs in .keating/art. The versioned WebPs and the recipe for
// each crop live together in git. To add a sheet, put its prompt in <sheet>.txt and its crops
// in <sheet>.json as [[name, x, y, width, height, outputWidth], ...] alongside <sheet>.png.
// Without those sidecars the checked-in recipe is used. Requires ImageMagick 7 with WebP.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const originals = fileURLToPath(new URL("../../.keating/art/", import.meta.url));
const games = fileURLToPath(new URL("../public/games/", import.meta.url));
const sheets = { arcade: "covers", trace: "bench", misprint: "press", bookmoth: "moth moth2" };
const targets = process.argv.slice(2);
for (const game of targets.length ? targets : Object.keys(sheets)) {
  if (!Object.hasOwn(sheets, game)) throw new Error("Unknown game " + game);
  const dir = join(games, game);
  const path = join(dir, "manifest.json");
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const files = {}, sources = {};
  for (const sheet of sheets[game].split(" ")) {
    const source = join(originals, sheet);
    const sidecar = existsSync(source + ".json");
    const crops = sidecar ? JSON.parse(readFileSync(source + ".json", "utf8")) : previous.sources[sheet].crops;
    const prompt = sidecar ? readFileSync(source + ".txt", "utf8").trim() : previous.sources[sheet].prompt;
    const quality = game === "arcade" ? 82 : 88;
    sources[sheet] = { prompt, crops, quality };
    mkdirSync(dir, { recursive: true });
    for (const [name, x, y, w, h, width] of crops) {
      if (!/^[a-z-]+-\d+$/.test(name)) throw new Error("Unversioned crop " + name);
      const file = name + ".webp";
      const output = join(dir, file);
      execFileSync("magick", [source + ".png", "-crop", w + "x" + h + "+" + x + "+" + y, "+repage",
        "-resize", String(width), "-strip", "-quality", String(quality), output]);
      const data = readFileSync(output);
      files[file] = { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
    }
  }
  const manifest = {
    model: "OpenAI ImageGen (built-in)", date: previous.date ?? new Date().toISOString().slice(0, 10),
    licence: "Original generated artwork for this project, subject to OpenAI terms. No third-party source art.",
    processing: "ImageMagick crop, resize to width, strip metadata, WebP at listed quality", sources, files,
  };
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
  console.log(game, Object.values(files).reduce((n, file) => n + file.bytes, 0), "bytes");
}
