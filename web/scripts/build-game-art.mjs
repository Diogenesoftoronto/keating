#!/usr/bin/env node
// node web/scripts/build-game-art.mjs [arcade trace misprint bookmoth recess]
//
// Keep the original transparent PNGs in .keating/art. The versioned WebPs and the recipe for
// each crop live together in git. To add a sheet, put its prompt in <sheet>.txt and its crops
// in <sheet>.json as [[name, x, y, width, height, outputWidth], ...] alongside <sheet>.png.
// Without those sidecars the checked-in recipe is used. Requires ImageMagick 7 with WebP.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const originals = fileURLToPath(new URL("../../.keating/art/", import.meta.url));
const games = fileURLToPath(new URL("../public/games/", import.meta.url));
const sheets = { arcade: "covers", trace: "bench", misprint: "press", bookmoth: "moth moth2" };
const targets = process.argv.slice(2);
for (const game of targets.length ? targets : Object.keys(sheets)) {
  if (game === "recess") {
    buildRecess(fileURLToPath(new URL("../../.keating/masters/", import.meta.url)));
    continue;
  }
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

// The Recess masters need an alpha cutoff and a seamless paper tile as well as crops.
// Keep desk.png, parts.png and their corresponding .txt prompts in .keating/masters.
function buildRecess(masters) {
  const out = fileURLToPath(new URL("../public/games/recess/", import.meta.url));
  mkdirSync(out, { recursive: true });
  const files = {};
  function pack(master, name, steps, processing) {
    const file = resolve(out, name);
    execFileSync("magick", [resolve(masters, master + ".png"), ...steps, "-strip", "-quality", "88", file]);
    files[name] = {
      prompt: readFileSync(resolve(masters, master + ".txt"), "utf8").trim(),
      model: "OpenAI image_gen (built-in)", date: "2026-12-29",
      processing: processing + ". Stripped metadata, WebP quality 88.",
      bytes: statSync(file).size,
      licence: "Original generated game artwork for this project. No third-party assets supplied.",
    };
  }
  pack("parts", "parts-1.webp", ["-channel", "A", "-level", "4%,99%", "+channel", "-resize", "512x512"],
    "Remove faint alpha specks and resample the 4×4 grid to 128 px cells");
  pack("desk", "desk-1.webp", ["(", "+clone", "-crop", "192x1024+1344+0", "+repage", ")", "(", "-clone", "0", "-crop", "192x1024+0+0", "+repage", ")", "-delete", "0", "-reverse", "+append"],
    "Join the left and right 192 px paper edges into a 384×1024 strip");
  pack("desk", "paper-1.webp", ["-crop", "256x256+640+384", "+repage", "(", "+clone", "-flop", ")", "+append", "(", "+clone", "-flip", ")", "-append"],
    "Mirror a central 256 px swatch into a seamless 512 px paper tile");
  writeFileSync(resolve(out, "manifest.json"), JSON.stringify({ files }, null, 2) + "\n");
}
