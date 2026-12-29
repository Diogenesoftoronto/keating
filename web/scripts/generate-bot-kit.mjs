#!/usr/bin/env node
// Generate the pictures of Keating Bot's newer kit: hats, antenna ornaments, helpers and shelf pieces.
//
//   node web/scripts/generate-bot-kit.mjs                      # every missing piece, then the sheets
//   node web/scripts/generate-bot-kit.mjs --only beret,crown   # a subset
//   node web/scripts/generate-bot-kit.mjs --force              # regenerate masters
//   node web/scripts/generate-bot-kit.mjs --sheet-only         # rebuild the sheets from the masters
//
// Masters are trimmed, transparent 512px WebP files in web/artwork/bot-kit/. The shipped sheets are kit-hats.webp,
// kit-antenna.webp and kit-extras.webp beside the first kit in web/src/components/habits/art/, four cells across and
// two down. `kit-art.ts` says where each piece meets him.
// Every call is shown two pictures made from the shipped art, the first kit and the bot himself, so that new pieces come
// out in the same vinyl. The model that did that best is the default below; try another with --model.
// The fal calls are paid. The key is read from FAL_KEY or `skate get fal_api_key@secrets` at runtime and is
// never written; every call is logged to ledger.json and a run that would pass FAL_BUDGET (default $5) stops.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const MODEL = option("model", "openai/gpt-image-2.6/flare/edit");
const MASTERS = resolve(option("out", join(WEB, "artwork/bot-kit")));
const ART = join(WEB, "src/components/habits/art");
const BUDGET_USD = Number(process.env.FAL_BUDGET ?? 5);
const CELL = 96, COLUMNS = 4, ROWS = 2, MASTER_PX = 512, CONCURRENCY = 6;
/** Charged against the budget when fal reports no cost for a call. */
const ESTIMATE_USD = 0.07;
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

const PEG = "It stands on a short round cream collar with a short charcoal peg below it, exactly like the pieces in the first image.";
const SOCKET = "It stands on a very short charcoal socket.";
/** Sheet → its pieces in cell order. New pieces go at the end so the others keep their place. */
const SHEETS = {
  hats: {
    mortarboard: "a graduation mortarboard: a flat cream square board with rounded corners on top of a charcoal skullcap, with a glossy green button in the middle and a green tassel hanging over the front left edge",
    nightcap: "a floppy nightcap in cream with two wide glossy green stripes and a thick rolled cream brim, its tip folded over to the right and ending in a round charcoal pompom",
    deerstalker: "a deerstalker hat in cream with a few broad charcoal check lines, a short peak at the front and at the back, and the ear flaps tied up on top with a small glossy green bow",
    beret: "a wide soft artist's beret in glossy green, tilted a little to one side, with a thin charcoal headband and a tiny stalk on top",
    crown: "a paper crown folded from one sheet of cream notebook paper, with five zigzag points, visible fold creases and a few faint green ruled lines, and no writing",
    propeller: "a round beanie of alternating cream and glossy green panels with a small charcoal peak, and a two-bladed charcoal propeller on a short stem on top",
    inkwell: `a squat round cream inkwell with one glossy green band and an open charcoal neck full of dark ink. ${PEG}`,
    lantern: `a small carrying lantern with a charcoal cage, a cream cap and base, warm amber light glowing behind the glass and a small green ring handle on top. ${PEG}`,
  },
  antenna: {
    pilot: "a small round amber light bulb, glowing softly, in a short charcoal screw socket",
    paperboat: `a simple folded paper boat of cream paper with one green line along its side. ${SOCKET}`,
    pennant: "a chunky triangular pennant flag in glossy green with one cream stripe, flying to the right from a short charcoal pole with a small cream ball on top",
    apple: `a glossy red apple with a charcoal stalk and one green leaf. ${SOCKET}`,
    moon: `a thick cream crescent moon with a small glossy green star resting in its curve. ${SOCKET}`,
    weathercock: "a brass weathervane: a chunky, much simplified cockerel facing right on a short thick brass arrow, on a very short charcoal pole",
    ampersand: `one thick rounded ampersand, the character “&”, with a cream face and glossy green sides. ${SOCKET}`,
    planet: `a small round glossy green planet with one thick cream ring tilted around it. ${SOCKET}`,
  },
  extras: {
    drone: "a small hovering helper drone: a round cream ball with a black rounded screen on its front showing two small bright green square eyes, a stubby charcoal antenna with a ball tip, and two tiny green side fins",
    scribe: "a small hovering helper shaped like a notebook page: a thick cream page with four charcoal ruled lines, a glossy green spiral binding along the top, and two short stubby green wings",
    sentinel: "a small hovering helper pod: a round cream ball taken up by one big round green glass lens in a thick charcoal ring, with two short charcoal fins",
    aegis: "a thick hexagonal shield of glossy green crystal in a chunky cream hexagonal frame, with a small cream diamond in its middle",
    bookplate: "a small printed bookplate: a cream paper label with a double green border and a simple picture of an open book in its middle, one corner curling up, and no writing",
    bookmark: "a bookmark of warm polished gold leaf with one broad cream stripe down it, a pointed lower end and a short glossy green tassel, gently curved at the top",
    paperweight: "a domed clear glass paperweight with a small green fern leaf inside it, on a thick cream base with a charcoal foot",
    shard: "a small torn corner of blueprint paper, matt blue with a few thin cream drawing lines of a gear, its torn edge pale and rough, and no writing",
  },
};

const prompt = (piece) => [
  "The first image shows accessories made for the small robot in the second image.",
  `Make one new accessory in the same set: ${piece}${piece.endsWith(".") ? "" : "."}`,
  "Match the first image exactly: the same soft matte vinyl toy render, warm cream plastic, glossy mid green and charcoal, the same soft studio light, the same chunky rounded proportions and thick simple forms.",
  "Seen from the front, level, as the robot would face the viewer. One object only, centred, filling most of the square frame, with a bold silhouette that stays readable at 32 pixels.",
  "No robot, no head, no hands, no text, no ground shadow, no backdrop. Fully transparent background.",
].join(" ");

const MODEL_INPUT = {
  "openai/gpt-image-2.6/flare/edit": (text, images) => ({ prompt: text, image_urls: images, image_size: "square_hd", quality: "medium", background: "transparent", output_format: "png", num_images: 1 }),
  "openai/gpt-image-2.6/sunburst/edit": (text, images) => ({ prompt: text, image_urls: images, image_size: "square_hd", quality: "medium", background: "transparent", output_format: "png", num_images: 1 }),
  "google/nano-banana-3/edit": (text, images) => ({ prompt: text, image_urls: images, aspect_ratio: "1:1", resolution: "1K", background: "transparent", output_format: "png", num_images: 1 }),
  "bytedance/seedream/v5.5/edit": (text, images) => ({ prompt: text, image_urls: images, image_size: "square_hd", background: "transparent", output_format: "png", num_images: 1 }),
  "blackforestlabs/flux-3.1/edit-image": (text, images) => ({ prompt: text, image_urls: images, aspect_ratio: "1:1", resolution: "1k", output_format: "png" }),
  "meta/muse-image-2/edit": (text, images) => ({ prompt: text, image_urls: images, image_size: "square_hd", output_format: "png", num_images: 1 }),
};

/** The first kit and the bot himself, enlarged from the shipped art onto one pale ground each. */
async function references() {
  const cell = async (file, column, row, size, width) => sharp(await sharp(file).extract({ left: column * size, top: row * size, width: size, height: size }).png().toBuffer()).resize(width, width, { kernel: "lanczos3" }).png().toBuffer();
  const plate = async (tiles) => `data:image/png;base64,${(await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#e9edf1" } }).composite(tiles).png().toBuffer()).toString("base64")}`;
  const kit = [["toppers", 1, 0], ["toppers", 3, 0], ["toppers", 2, 0], ["toppers", 0, 0], ["packs", 2, 1], ["blasters", 1, 0], ["toppers", 3, 1], ["packs", 1, 0], ["blasters", 3, 0]];
  return Promise.all([
    plate(await Promise.all(kit.map(async ([sheet, column, row], index) => ({ input: await cell(join(ART, `kit-${sheet}.webp`), column, row, 96, 312), left: 22 + index % 3 * 334, top: 22 + Math.floor(index / 3) * 334 })))),
    plate([{ input: await cell(join(WEB, "public/brand/stop-motion-v1/keatingbot-body-idle.avif"), 0, 0, 256, 1000), left: 12, top: 12 }]),
  ]);
}

let cachedKey = process.env.FAL_KEY;
/** skate locks its database while another process reads it, so a refusal is worth asking again. */
function key() {
  for (let attempt = 0; !cachedKey; attempt += 1) {
    try { cachedKey = execFileSync("skate", ["get", "fal_api_key@secrets"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
    catch { if (attempt > 9) throw new Error("skate did not give the fal key."); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); }
  }
  return cachedKey;
}

async function json(url, init = {}) {
  const response = await fetch(url, { ...init, headers: { Authorization: `Key ${key()}`, "Content-Type": "application/json", ...init.headers }, signal: AbortSignal.timeout(120_000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`${response.status} from fal: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

async function generate(text, images) {
  const input = MODEL_INPUT[MODEL];
  if (!input) throw new Error(`No input mapping for ${MODEL}. Known: ${Object.keys(MODEL_INPUT).join(", ")}`);
  const queued = await json(`https://queue.fal.run/${MODEL}`, { method: "POST", body: JSON.stringify(input(text, images)) });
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
  return { bytes: Buffer.from(await download.arrayBuffer()), cost: result.usage?.cost };
}

const PIECES = Object.assign({}, ...Object.values(SHEETS));
const ledgerPath = join(MASTERS, "ledger.json");
const readLedger = () => (existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : []);
const masterPath = (piece) => join(MASTERS, `${piece}.webp`);

async function generateMasters() {
  mkdirSync(MASTERS, { recursive: true });
  const only = option("only", "").split(",").filter(Boolean);
  const unknown = only.filter((name) => !(name in PIECES));
  if (unknown.length) throw new Error(`Unknown piece: ${unknown.join(", ")}`);
  const ledger = readLedger();
  let spent = ledger.reduce((sum, entry) => sum + (entry.costUsd ?? ESTIMATE_USD), 0);
  const pending = Object.entries(PIECES).filter(([piece]) => (!only.length || only.includes(piece)) && (flag("force") || !existsSync(masterPath(piece))));
  if (!pending.length) return;
  const images = await references(), failures = [];
  const worker = async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      const [piece, description] = next, text = prompt(description);
      if (spent >= BUDGET_USD) throw new Error(`FAL_BUDGET of $${BUDGET_USD} reached after $${spent.toFixed(2)}. Raise it to continue.`);
      spent += ESTIMATE_USD;
      try {
        const { bytes, cost } = await generate(text, images);
        spent += (cost ?? ESTIMATE_USD) - ESTIMATE_USD;
        await sharp(bytes).trim({ threshold: 8 }).resize(MASTER_PX, MASTER_PX, { fit: "contain", background: CLEAR }).webp({ quality: 92, alphaQuality: 100, effort: 6 }).toFile(masterPath(piece));
        ledger.push({ piece, model: MODEL, prompt: createHash("sha256").update(text).digest("hex").slice(0, 16), costUsd: cost ?? null, at: new Date().toISOString() });
        writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
        console.log(`${piece}: ${(bytes.length / 1024).toFixed(0)} KB${cost == null ? "" : `, $${cost.toFixed(4)}`}`);
      } catch (error) {
        failures.push(`${piece}: ${error instanceof Error ? error.message : error}`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(`Ledger total (calls with no reported cost counted at $${ESTIMATE_USD}): $${spent.toFixed(2)}`);
  if (failures.length) throw new Error(`Failed:\n${failures.join("\n")}`);
}

async function buildSheets() {
  for (const [sheet, pieces] of Object.entries(SHEETS)) {
    const missing = Object.keys(pieces).filter((piece) => !existsSync(masterPath(piece)));
    if (missing.length) throw new Error(`No master for: ${missing.join(", ")}`);
    const tiles = await Promise.all(Object.keys(pieces).map(async (piece, index) => ({
      input: await sharp(masterPath(piece)).resize(CELL - 8, CELL - 8, { fit: "contain", background: CLEAR }).extend({ top: 4, bottom: 4, left: 4, right: 4, background: CLEAR }).png().toBuffer(),
      left: (index % COLUMNS) * CELL,
      top: Math.floor(index / COLUMNS) * CELL,
    })));
    await sharp({ create: { width: COLUMNS * CELL, height: ROWS * CELL, channels: 4, background: CLEAR } })
      .composite(tiles)
      .webp({ quality: 88, alphaQuality: 95, effort: 6 })
      .toFile(join(ART, `kit-${sheet}.webp`));
    console.log(`kit-${sheet}.webp: ${tiles.length} pieces`);
  }
}

if (!flag("sheet-only")) await generateMasters();
if (!flag("no-sheet")) await buildSheets();
