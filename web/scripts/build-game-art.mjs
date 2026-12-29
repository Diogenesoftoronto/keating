// node web/scripts/build-game-art.mjs recess [.keating/masters]
// The imagegen masters stay local. ImageMagick packs a 4×4 transparent atlas and the two edges of the page.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
if (process.argv[2] === "recess") buildRecess(resolve(process.argv[3] ?? ".keating/masters"));
