#!/usr/bin/env node
// Generate the per-subject emblems shown in the session library.
//
//   node web/scripts/generate-subject-emblems.mjs                 # every missing subject, then the sheet
//   node web/scripts/generate-subject-emblems.mjs --only math,cs  # a subset
//   node web/scripts/generate-subject-emblems.mjs --force         # regenerate masters
//   node web/scripts/generate-subject-emblems.mjs --sheet-only    # rebuild the sprite sheet from masters
//
// Masters are trimmed, transparent 512px WebP files in web/artwork/subject-emblems/. The shipped asset is one
// sprite sheet, web/src/components/session-emblems/sheet.webp, plus manifest.json naming each tile.
// GPT Image 2.6 Flare is the default: in a December 2026 comparison with Nano Banana 3, Recraft V4.1 Vector and
// Ideogram Vector it was the one that kept the subject colour and stayed readable at 32px. Try another with --model.
// The fal calls are paid. The key is read from FAL_KEY or `skate get fal_api_key@secrets` at runtime and is
// never written; every call is logged to ledger.json and a run that would pass FAL_BUDGET (default $5) stops.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const MODEL = option("model", "openai/gpt-image-2.6/flare/text-to-image");
const MASTERS = resolve(option("out", join(WEB, "artwork/subject-emblems")));
const SHIPPED = join(WEB, "src/components/session-emblems");
const BUDGET_USD = Number(process.env.FAL_BUDGET ?? 5);
const TILE = 96;
const COLUMNS = 7;
const MASTER_PX = 512;
const CONCURRENCY = 4;
/** Charged against the budget when fal reports no cost for a call. */
const ESTIMATE_USD = 0.06;
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** Subject key (CategoryKey in session-card-visuals.ts) → [accent, the one object that stands for it]. Languages follow below. */
const SUBJECTS = {
  science: ["#1e9b50", "a laboratory microscope"],
  math: ["#2563eb", "an abacus with three rows of round beads"],
  physics: ["#4f46e5", "a Newton's cradle with five hanging balls"],
  chemistry: ["#0891b2", "an Erlenmeyer flask half full of liquid with two bubbles"],
  astronomy: ["#1e40af", "a ringed planet with one tiny moon"],
  "earth-science": ["#0d9488", "a small volcano with a puff of smoke"],
  "materials-science": ["#9333ea", "a cluster of three faceted crystals"],
  history: ["#f59e0b", "a classical Greek column"],
  cs: ["#8b5cf6", "a retro CRT computer terminal with a blinking cursor on its screen"],
  language: ["#f43f5e", "two overlapping speech bubbles"],
  arts: ["#ec4899", "a painter's palette with a brush"],
  "molecular-biology": ["#059669", "a DNA double helix"],
  "ecology-environment": ["#65a30d", "a small tree with a round canopy growing from a mound"],
  "human-anatomy": ["#dc2626", "a stylized anatomical heart"],
  microbiology: ["#7c3aed", "a petri dish with round bacterial colonies"],
  law: ["#ea580c", "a balance scale"],
  politics: ["#dc2626", "a plain ballot box with a blank folded paper ballot slipping into the slot and one check mark embossed on its front"],
  economics: ["#ca8a04", "a stack of coins beside three rising bars"],
  philosophy: ["#7c3aed", "an owl perched on a closed book"],
  "visual-arts": ["#ec4899", "an easel holding a small canvas"],
  music: ["#d946ef", "a pair of beamed eighth notes"],
  "performing-arts": ["#f43f5e", "the comedy and tragedy theatre masks"],
  design: ["#fb7185", "a pencil crossing a set square"],
  linguistics: ["#f59e0b", "an engraved stone tablet with rows of abstract glyph marks"],
  literature: ["#f97316", "an open book with a ribbon bookmark"],
  "creative-writing": ["#fb923c", "a vintage typewriter with a sheet of paper"],
  "language-learning": ["#fbbf24", "a globe on a stand with a small speech bubble"],
  general: ["#64748b", "a plain lightbulb with a screw base, an object with no face and no limbs"],
};

/**
 * Language key → [accent, what stands on its speech bubble]. A language is drawn as a letter of its own writing:
 * a signature character where it has one, otherwise the first letters of its name. Each is described as well as
 * quoted, because the model draws a named letter more reliably than a bare glyph.
 */
const LANGUAGES = {
  spanish: ["#e8590c", "the single lowercase letter “ñ” (n with a tilde)"],
  french: ["#3b5bdb", "the single lowercase letter “ç” (c with a cedilla)"],
  german: ["#b08900", "the single letter “ß” (the German sharp s)"],
  italian: ["#2f9e44", "the two letters “It”, a capital I with serifs followed by a lowercase t"],
  portuguese: ["#0c9488", "the single lowercase letter “ã” (a with a tilde)"],
  english: ["#6741d9", "the two letters “En”, a capital E followed by a lowercase n"],
  dutch: ["#f08c00", "the two lowercase letters “ij”, each with its dot"],
  russian: ["#a61e4d", "the single Cyrillic capital letter “Я” (a mirrored R)"],
  greek: ["#0b7285", "the single Greek capital letter omega “Ω”"],
  latin: ["#8d6e4a", "the single capital ligature “Æ” (A and E joined)"],
  turkish: ["#15aabf", "the single lowercase letter “ğ” (g with a breve)"],
  arabic: ["#1b7f5c", "the single Arabic letter ḍād “ض” in its isolated form, with one dot above"],
  hindi: ["#ae3ec9", "the single Devanagari letter “अ”, with its headline bar"],
  chinese: ["#e03131", "the single Chinese character “中”"],
  japanese: ["#e64980", "the single Japanese hiragana “あ”"],
  korean: ["#1c7ed6", "the single Korean Hangul syllable “한”"],
};

const languagePrompt = (accent, character) => [
  "A single collectible toy figurine of a chunky rounded speech bubble with a short tail at its lower left.",
  `The bubble is glossy ${accent} vinyl. On its face stands ${character}: large, raised, made of warm cream plastic, drawn exactly and correctly in a bold rounded typeface, and filling most of the bubble.`,
  "Soft matte vinyl and clay toy render with chunky rounded proportions and a bold silhouette that stays readable at 32 pixels.",
  "Seen almost straight on, centred, filling most of the square frame, soft even studio lighting.",
  "No other text, letters or marks anywhere, no ground shadow, no backdrop. Fully transparent background.",
].join(" ");

const prompt = (accent, object) => [
  `A single collectible toy figurine of ${object}.`,
  `Soft matte vinyl and clay toy render: warm cream plastic body with ${accent} glossy accent parts and a few small charcoal details.`,
  "Chunky rounded proportions, thick forms, simplified to the fewest shapes, with a bold silhouette that stays readable at 32 pixels.",
  "Three-quarter front view, centred, filling most of the square frame, soft even studio lighting.",
  "No text, no letters, no numbers, no ground shadow, no backdrop. Fully transparent background.",
].join(" ");

const MODEL_INPUT = {
  "google/nano-banana-3": (text) => ({ prompt: text, aspect_ratio: "1:1", resolution: "1K", output_format: "png", background: "transparent", num_images: 1 }),
  "openai/gpt-image-2.6/flare/text-to-image": (text) => ({ prompt: text, image_size: "square_hd", output_format: "png", background: "transparent", quality: "medium", num_images: 1 }),
  "openai/gpt-image-2.6/sunburst/text-to-image": (text) => ({ prompt: text, image_size: "square_hd", output_format: "png", background: "transparent", quality: "medium", num_images: 1 }),
  "fal-ai/recraft/v4.1/text-to-vector": (text) => ({ prompt: text, image_size: "square_hd" }),
  "ideogram/vector/text-to-vector": (text) => ({ prompt: text, aspect_ratio: "1:1", quality: "medium", num_images: 1 }),
};

/** Every emblem in sheet order: key → the prompt that draws it. New keys go at the end so tiles keep their place. */
const EMBLEMS = {
  ...Object.fromEntries(Object.entries(SUBJECTS).map(([subject, [accent, object]]) => [subject, prompt(accent, object)])),
  ...Object.fromEntries(Object.entries(LANGUAGES).map(([language, [accent, character]]) => [language, languagePrompt(accent, character)])),
};

let cachedKey;
const key = () => (cachedKey ??= process.env.FAL_KEY || execFileSync("skate", ["get", "fal_api_key@secrets"], { encoding: "utf8" }).trim());

async function json(url, init = {}) {
  const response = await fetch(url, { ...init, headers: { Authorization: `Key ${key()}`, "Content-Type": "application/json", ...init.headers }, signal: AbortSignal.timeout(120_000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`${response.status} from fal: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

async function generate(text) {
  const input = MODEL_INPUT[MODEL];
  if (!input) throw new Error(`No input mapping for ${MODEL}. Known: ${Object.keys(MODEL_INPUT).join(", ")}`);
  const queued = await json(`https://queue.fal.run/${MODEL}`, { method: "POST", body: JSON.stringify(input(text)) });
  let done = false;
  for (let attempt = 0; attempt < 150 && !done; attempt += 1) {
    const status = await json(queued.status_url);
    if (status.status === "COMPLETED") done = true;
    else if (status.status !== "IN_QUEUE" && status.status !== "IN_PROGRESS") throw new Error(`fal request ended as ${status.status}`);
    else await new Promise((resume) => setTimeout(resume, 2000));
  }
  if (!done) throw new Error("fal did not finish the request within five minutes.");
  const result = await json(queued.response_url);
  const image = result.images?.[0];
  if (!image?.url) throw new Error(`fal returned no image: ${JSON.stringify(result).slice(0, 300)}`);
  const download = await fetch(image.url, { signal: AbortSignal.timeout(120_000) });
  if (!download.ok) throw new Error(`Could not download the image (${download.status}).`);
  return { bytes: Buffer.from(await download.arrayBuffer()), contentType: image.content_type ?? download.headers.get("content-type") ?? "", cost: result.usage?.cost };
}

const ledgerPath = join(MASTERS, "ledger.json");
const readLedger = () => (existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : []);
const masterPath = (subject) => join(MASTERS, `${subject}.webp`);

async function writeMaster(sharp, subject, bytes, vector) {
  const source = vector ? sharp(bytes, { density: 300 }) : sharp(bytes);
  await source.trim({ threshold: 8 }).resize(MASTER_PX, MASTER_PX, { fit: "contain", background: CLEAR }).webp({ quality: 92, alphaQuality: 100, effort: 6 }).toFile(masterPath(subject));
}

async function generateMasters(sharp) {
  mkdirSync(MASTERS, { recursive: true });
  const only = option("only", "").split(",").filter(Boolean);
  const unknown = only.filter((name) => !(name in EMBLEMS));
  if (unknown.length) throw new Error(`Unknown subject: ${unknown.join(", ")}`);
  const ledger = readLedger();
  let spent = ledger.reduce((sum, entry) => sum + (entry.costUsd ?? ESTIMATE_USD), 0);
  const pending = Object.entries(EMBLEMS).filter(([subject]) => (!only.length || only.includes(subject)) && (flag("force") || !existsSync(masterPath(subject))));
  const failures = [];
  const worker = async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      const [subject, text] = next;
      if (spent >= BUDGET_USD) throw new Error(`FAL_BUDGET of $${BUDGET_USD} reached after $${spent.toFixed(2)}. Raise it to continue.`);
      spent += ESTIMATE_USD;
      try {
        const { bytes, contentType, cost } = await generate(text);
        spent += (cost ?? ESTIMATE_USD) - ESTIMATE_USD;
        await writeMaster(sharp, subject, bytes, contentType.includes("svg"));
        ledger.push({ subject, model: MODEL, prompt: createHash("sha256").update(text).digest("hex").slice(0, 16), costUsd: cost ?? null, at: new Date().toISOString() });
        writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
        console.log(`${subject}: ${(bytes.length / 1024).toFixed(0)} KB${cost == null ? "" : `, $${cost.toFixed(4)}`}`);
      } catch (error) {
        failures.push(`${subject}: ${error instanceof Error ? error.message : error}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`Ledger total (calls with no reported cost counted at $${ESTIMATE_USD}): $${spent.toFixed(2)}`);
  if (failures.length) throw new Error(`Failed:\n${failures.join("\n")}`);
}

async function buildSheet(sharp) {
  const subjects = Object.keys(EMBLEMS);
  const missing = subjects.filter((subject) => !existsSync(masterPath(subject)));
  if (missing.length) throw new Error(`No master for: ${missing.join(", ")}`);
  const rows = Math.ceil(subjects.length / COLUMNS);
  // Masters are already trimmed, so every emblem fills its tile the same way; leave a 4px breathing edge.
  const tiles = await Promise.all(subjects.map(async (subject, index) => ({
    input: await sharp(masterPath(subject)).resize(TILE - 8, TILE - 8, { fit: "contain", background: CLEAR }).extend({ top: 4, bottom: 4, left: 4, right: 4, background: CLEAR }).png().toBuffer(),
    left: (index % COLUMNS) * TILE,
    top: Math.floor(index / COLUMNS) * TILE,
  })));
  mkdirSync(SHIPPED, { recursive: true });
  await sharp({ create: { width: COLUMNS * TILE, height: rows * TILE, channels: 4, background: CLEAR } })
    .composite(tiles)
    .webp({ quality: 82, alphaQuality: 90, effort: 6 })
    .toFile(join(SHIPPED, "sheet.webp"));
  writeFileSync(join(SHIPPED, "manifest.json"), `${JSON.stringify({ tile: TILE, columns: COLUMNS, rows, subjects }, null, 2)}\n`);
  console.log(`Sheet: ${subjects.length} emblems, ${COLUMNS}x${rows} tiles of ${TILE}px`);
}

const { default: sharp } = await import("sharp");
if (!flag("sheet-only")) await generateMasters(sharp);
if (!flag("no-sheet")) await buildSheet(sharp);
