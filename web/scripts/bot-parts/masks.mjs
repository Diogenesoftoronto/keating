#!/usr/bin/env node
// Finds the parts of Keating Bot in every sheet `sheets.mjs` lists: him apart from his props, his screen, boots and antenna.
//
//   node web/scripts/bot-parts/masks.mjs                         # every missing mask
//   node web/scripts/bot-parts/masks.mjs --again                 # a second look wherever a frame came back empty
//   node web/scripts/bot-parts/masks.mjs --only body-idle,head-idle --parts boots --force
//   node web/scripts/bot-parts/masks.mjs --dry-run               # count the calls and stop
//
// SAM 3.1 does the looking, two sheets to a call, because a tile that size keeps the small parts sharp and halves the
// bill. Masks land in .keating/bot-parts/ (git-ignored, about 3 MB). `build.ts` turns them into the shipped maps and rig.
// The calls are paid, about $3 for the whole set. The key is read from FAL_KEY or `skate get fal_api_key@secrets` at
// run time and is never written; every call is logged to ledger.json and a run that would pass FAL_BUDGET (default $4) stops.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { CELL, HEIGHT, WEB, WIDTH, openSheet, sheetNames } from "./sheets.mjs";

const OUT = join(WEB, "../.keating/bot-parts");
const MODEL = "fal-ai/sam-3-1/image";
const COST_USD = 0.01;
const BUDGET_USD = Number(process.env.FAL_BUDGET ?? 4);

/**
 * Part → what SAM is asked for, then the wordings for a second look. They matter: "boot" finds nothing and "robot's
 * boots" finds every pair, while "robot" now and then finds no robot at all.
 */
const PROMPTS = {
  robot: ["robot", "robot head", "toy robot"],
  screen: ["screen", "green screen", "robot face"],
  boots: ["robot's boots", "boots"],
  antenna: ["antenna", "black antenna with a ball tip"],
};
/** Things he holds that are drawn in his own cream or green, which "robot" takes in. Everything asked for here is left unpainted. */
const PROPS = {
  "body-art": ["paint palette"], "body-biology": ["magnifying glass"], "body-books": ["stack of books"], "body-carrying": ["white board"], "body-catching": ["paper airplane"],
  "body-chalkboard": ["stick of chalk"], "body-coding": ["laptop"], "body-connecting": ["puzzle piece"], "body-economics": ["gold coin"], "body-electronics": ["circuit board"],
  "body-flashcards": ["white cards"], "body-hint": ["card"], "body-history": ["paper scroll"], "body-importing": ["stack of papers"], "body-juggling": ["ball"], "body-letter": ["envelope", "sheet of paper"],
  "body-lifting": ["blank sign"], "body-magnifier": ["magnifying glass"], "body-maths": ["cube", "green ball"], "body-mycology": ["white tray", "mushroom", "magnifying glass"], "body-palaeontology": ["brush"],
  "body-paper-plane": ["paper airplane", "white paper"], "body-plug": ["wall outlet"], "body-quiz": ["clipboard"], "body-reading": ["open book"], "body-science": ["microscope"],
  "body-sign": ["blank sign"], "body-sorting": ["letter tile", "white square block with a letter"], "body-sweeping": ["broom"], "body-tapping": ["tablet", "handheld tablet with green screen"],
  "body-trophy": ["trophy"], "body-umbrella": ["umbrella"], "body-understanding": ["open book"], "body-writing": ["sheet of paper"], "head-astronomy": ["telescope", "telescope tube"],
  "head-biology": ["magnifying glass"], "head-connecting": ["puzzle piece"],
};

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1].split(",").filter(Boolean) : null;
};

let cachedKey;
function key() {
  if (cachedKey || process.env.FAL_KEY) return cachedKey ?? process.env.FAL_KEY;
  // skate locks its database, so another process reading it at the same moment makes this fail.
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try { return (cachedKey = execFileSync("skate", ["get", "fal_api_key@secrets"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()); }
    catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500 + 500 * attempt); }
  }
  throw new Error("skate did not return the fal key.");
}

async function json(url, init = {}) {
  const response = await fetch(url, { ...init, headers: { Authorization: `Key ${key()}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(180_000) });
  const body = await response.text();
  if (!response.ok) throw new Error(`${response.status} from fal: ${body.slice(0, 400)}`);
  return JSON.parse(body);
}

async function segment(image, prompt) {
  const input = { image_url: `data:image/png;base64,${image.toString("base64")}`, prompt, apply_mask: false, return_multiple_masks: true, max_masks: 32, output_format: "png" };
  const queued = await json(`https://queue.fal.run/${MODEL}`, { method: "POST", body: JSON.stringify(input) });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const { status } = await json(queued.status_url);
    if (status === "COMPLETED") {
      const { masks = [] } = await json(queued.response_url);
      return Promise.all(masks.map(async ({ url }) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
        if (!response.ok) throw new Error(`Could not download a mask (${response.status}).`);
        return Buffer.from(await response.arrayBuffer());
      }));
    }
    if (status !== "IN_QUEUE" && status !== "IN_PROGRESS") throw new Error(`fal request ended as ${status}`);
    await new Promise((resume) => setTimeout(resume, 1500));
  }
  throw new Error("fal did not finish the request within five minutes.");
}

const maskPath = (part, sheet) => join(OUT, part, `${sheet}.png`);
const ledgerPath = join(OUT, "ledger.json");
const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : [];
let spent = ledger.length * COST_USD;

async function savedMask(part, sheet) {
  if (!existsSync(maskPath(part, sheet))) return Buffer.alloc(WIDTH * HEIGHT);
  const { data, info } = await sharp(maskPath(part, sheet)).greyscale().raw().toBuffer({ resolveWithObject: true });
  return Buffer.from(Array.from({ length: WIDTH * HEIGHT }, (_, i) => (data[i * info.channels] > 127 ? 255 : 0)));
}
const cellOf = (i) => Math.floor(i / WIDTH / CELL) * 4 + Math.floor((i % WIDTH) / CELL);
/** Pixels found in each of a sheet's eight frames. */
function areas(plane) {
  const found = Array(8).fill(0);
  for (let i = 0; i < plane.length; i += 1) if (plane[i]) found[cellOf(i)] += 1;
  return found;
}
/** Frames where the part is missing, or much smaller than it usually is in this sheet: one boot of a pair, say. */
function thin(plane) {
  const found = areas(plane), usual = [...found].sort((a, b) => a - b)[4];
  return found.flatMap((area, frame) => (area < usual * 0.65 || area === 0 ? [frame] : []));
}

async function findPart(part, sheets, prompt) {
  const tiles = await Promise.all(sheets.map(async (sheet, index) => ({
    input: await (await openSheet(sheet)).flatten({ background: "#8c9db5" }).png().toBuffer(), left: 0, top: index * HEIGHT,
  })));
  const height = sheets.length * HEIGHT;
  const image = await sharp({ create: { width: WIDTH, height, channels: 3, background: "#8c9db5" } }).composite(tiles).png().toBuffer();
  const masks = await segment(image, prompt);
  // One white-on-black mask per sheet. A mask belongs to the frame most of it falls in, and keeps nothing outside it.
  const planes = sheets.map(() => Buffer.alloc(WIDTH * HEIGHT));
  const found = sheets.map(() => new Set());
  for (const mask of masks) {
    const { data, info } = await sharp(mask).resize(WIDTH, height, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const share = new Map();
    for (let i = 0; i < WIDTH * height; i += 1) if (data[i * info.channels] > 127) {
      const cell = Math.floor(i / WIDTH / CELL) * 4 + Math.floor((i % WIDTH) / CELL);
      share.set(cell, (share.get(cell) ?? 0) + 1);
    }
    const cell = [...share].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (cell === undefined) continue;
    const sheet = Math.floor(cell / 8);
    found[sheet].add(cell % 8);
    for (let y = Math.floor(cell / 4) * CELL, end = y + CELL; y < end; y += 1) for (let x = (cell % 4) * CELL, edge = x + CELL; x < edge; x += 1) {
      if (data[(y * WIDTH + x) * info.channels] > 127) planes[sheet][(y - sheet * HEIGHT) * WIDTH + x] = 255;
    }
  }
  for (const [index, sheet] of sheets.entries()) {
    const saved = await savedMask(part, sheet), before = areas(saved), now = areas(planes[index]), weak = thin(saved);
    if (part === "props") for (let i = 0; i < saved.length; i += 1) planes[index][i] |= saved[i];
    else if (flag("again")) for (let i = 0; i < saved.length; i += 1) if (!weak.includes(cellOf(i)) || now[cellOf(i)] <= before[cellOf(i)]) planes[index][i] = saved[i];
    await sharp(planes[index], { raw: { width: WIDTH, height: HEIGHT, channels: 1 } }).png({ palette: true, colours: 2 }).toFile(maskPath(part, sheet));
  }
  ledger.push({ model: MODEL, part, prompt, sheets, masks: masks.length, estimateUsd: COST_USD, at: new Date().toISOString() });
  writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  console.log(`${part} as "${prompt}": ${sheets.map((sheet, index) => `${sheet} ${found[index].size}/8`).join(", ")}`);
}

const only = option("only"), parts = option("parts") ?? [...Object.keys(PROMPTS), "props"];
const sheets = sheetNames().filter((sheet) => !only || only.includes(sheet));
/** A head sheet stops at his chin. In flight his pack and his blaster are part of him, so there he is everything that is drawn. */
const shows = (sheet, part) => (part === "props" ? PROPS[sheet] : part === "boots" ? !sheet.startsWith("head-") : part !== "robot" || !sheet.startsWith("flight-"));
const pending = [];
for (const part of parts) {
  if (!PROMPTS[part] && part !== "props") throw new Error(`Unknown part: ${part}`);
  mkdirSync(join(OUT, part), { recursive: true });
  const mine = sheets.filter((sheet) => shows(sheet, part));
  if (flag("again") && part !== "props") {
    for (const sheet of mine) if (thin(await savedMask(part, sheet)).length) pending.push([part, [sheet], PROMPTS[part]]);
    continue;
  }
  const missing = mine.filter((sheet) => flag("force") || !existsSync(maskPath(part, sheet)));
  if (part === "props") for (const sheet of missing) pending.push([part, [sheet], PROPS[sheet]]);
  else for (let index = 0; index < missing.length; index += 2) pending.push([part, missing.slice(index, index + 2), PROMPTS[part].slice(0, 1)]);
}
const calls = pending.reduce((total, [, , prompts]) => total + prompts.length, 0);
console.log(`Up to ${calls} calls, about $${(calls * COST_USD).toFixed(2)}. Spent so far: about $${spent.toFixed(2)}.`);
if (flag("dry-run")) process.exit(0);
const failures = [];
await Promise.all(Array.from({ length: 5 }, async () => {
  for (let next = pending.shift(); next; next = pending.shift()) {
    const [part, sheets, prompts] = next;
    for (const prompt of prompts) {
      if (spent + COST_USD > BUDGET_USD) throw new Error(`FAL_BUDGET of $${BUDGET_USD} reached.`);
      spent += COST_USD;
      try {
        await findPart(part, sheets, prompt);
        if (flag("again") && part !== "props" && thin(await savedMask(part, sheets[0])).length === 0) break;
      } catch (error) { failures.push(`${part} ${sheets.join("+")} as "${prompt}": ${error instanceof Error ? error.message : error}`); }
    }
  }
}));
if (failures.length) throw new Error(`Failed:\n${failures.join("\n")}`);
