import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { PART, STOCK, paintSheet, parseColor, type PaintColors, type Pixels } from "../components/companion/bot-paint";
import { HEADROOM, cutCell, dressSheet, type SheetLook } from "../components/companion/bot-sheet";
import { rigFor } from "../components/companion/rig";
import { colorsOf, sheetJob } from "../components/companion/wardrobe";
import { KIT_FITS } from "../components/habits/kit-art";
import { STANDARD_BOT_LOOK, STANDARD_KIT, type CurrentBotLook } from "../keating/habits/bot-look";
import { COSMETICS } from "../keating/habits/look-catalog";
import { HABIT_KIT } from "../keating/habits/quest-catalog";

const brand = resolve(import.meta.dir, "../../public/brand/stop-motion-v1");
const sheets = readdirSync(brand).flatMap(name => /^keatingbot-(.+)\.avif$/.exec(name)?.[1] ?? []);

async function decode(path: string): Promise<Pixels> {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}
async function sheetOf(name: string): Promise<{ pixels: Pixels; parts: Uint8Array }> {
  const [pixels, map] = await Promise.all([decode(resolve(brand, `keatingbot-${name}.avif`)), decode(resolve(brand, `parts/${name}.webp`))]);
  const parts = new Uint8Array(pixels.width * pixels.height);
  for (let i = 0; i < parts.length; i++) parts[i] = Math.round(map.data[((Math.floor(i / pixels.width) >> 1) * map.width + ((i % pixels.width) >> 1)) * 4]! / 85);
  return { pixels, parts };
}
const copy = ({ data, width, height }: Pixels): Pixels => ({ data: data.slice(), width, height });
/** Marks everything outside him: the see-through pixels that can be reached from the edge of a frame. A hole within him is left out. */
function around({ data, width, height }: Pixels): Uint8Array {
  const outside = new Uint8Array(width * height), next: number[] = [], sheer = (i: number) => data[i * 4 + 3]! < 250;
  const reach = (i: number) => { if (!outside[i] && sheer(i)) { outside[i] = 1; next.push(i); } };
  for (let i = 0; i < outside.length; i++) if ([0, 255].includes(i % width % 256) || [0, 255].includes(Math.floor(i / width) % 256)) reach(i);
  while (next.length) {
    const i = next.pop()!, x = i % width;
    if (x > 0) reach(i - 1);
    if (x < width - 1) reach(i + 1);
    if (i >= width) reach(i - width);
    if (i + width < outside.length) reach(i + width);
  }
  return outside;
}
const plain: PaintColors = { housing: null, boots: null, trim: null, screen: null };
const dressed = (look: Partial<SheetLook>): SheetLook => ({ face: "face:classic", colors: plain, topper: null, antenna: null, ...look });
const wearing = (look: Partial<CurrentBotLook>): CurrentBotLook => ({ ...STANDARD_BOT_LOOK, ...look, kit: { ...STANDARD_KIT, ...look.kit } });
const navy = colorsOf(wearing({ paint: "paint:ink", trim: "trim:amber", screen: "screen:p11" }));

test("every stop-motion sheet has a part map and a rig, and every piece he wears at his desk has a fit", () => {
  const maps = new Set(readdirSync(resolve(brand, "parts")).map(name => name.replace(".webp", "")));
  expect(sheets.length).toBeGreaterThan(100);
  expect(sheets.filter(name => !maps.has(name) || rigFor(name)?.length !== 8)).toEqual([]);
  const worn = HABIT_KIT.filter(({ slot, art }) => art && (slot === "topper" || slot === "antenna")).map(({ id }) => id);
  expect(Object.keys(KIT_FITS).toSorted()).toEqual(worn.toSorted());
  // Boots are paint. A pair with no colour would look like nothing at all.
  expect(HABIT_KIT.filter(({ slot, color }) => (slot === "boots") !== Boolean(color))).toEqual([]);
  const cells = HABIT_KIT.flatMap(({ art }) => (art ? [`${art.sheet} ${art.cell}`] : []));
  expect(new Set(cells).size).toBe(cells.length);
});

test("a job carries only what the look changes", () => {
  expect(sheetJob("body-idle", STANDARD_BOT_LOOK)).toMatchObject({ colors: plain, face: "face:classic", topper: null, antenna: null });
  const job = sheetJob("head-waving", wearing({ paint: "paint:copper", kit: { topper: "crown", antenna: "moon", boots: "galoshes", pack: "flask" } }));
  expect(job).toMatchObject({
    url: "/brand/stop-motion-v1/keatingbot-head-waving.avif", parts: "/brand/stop-motion-v1/parts/head-waving.webp",
    colors: { housing: { color: parseColor("#c97c50") }, boots: { color: parseColor("#e0b02c") }, trim: null, screen: null },
    topper: { cell: 4, painted: false }, antenna: { cell: 4 },
  });
  // An id from a newer build, or a piece that is not worn on the head, draws as standard issue.
  expect(sheetJob("body-idle", wearing({ paint: "paint:plaid", kit: { topper: "flask" } }))).toMatchObject({ colors: plain, topper: null });
});

test("a coat of paint takes each part to its colour and leaves the joints and his props alone", () => {
  const cream = STOCK.housing, trim = STOCK.trim, screen = STOCK.screen, joint = [22, 24, 23], prop = STOCK.housing;
  const samples = [cream, trim, screen, joint, prop], width = samples.length * 9;
  const pixels: Pixels = { width, height: 9, data: new Uint8ClampedArray(width * 9 * 4) }, parts = new Uint8Array(width * 9);
  for (let i = 0; i < parts.length; i++) {
    const which = Math.floor((i % width) / 9);
    pixels.data.set([...samples[which]!, 255], i * 4);
    parts[i] = which === 2 ? PART.glass : which === 4 ? PART.other : PART.body;
  }
  const at = (which: number) => [...pixels.data.slice((4 * width + which * 9 + 4) * 4, (4 * width + which * 9 + 4) * 4 + 3)];
  paintSheet(pixels, parts, { housing: { color: [40, 60, 120], finish: { contrast: 1, gloss: 0, polish: 0 } }, boots: null, trim: [220, 60, 50], screen: [90, 180, 255] });
  const near = (got: number[], want: readonly number[]) => Math.max(...got.map((value, c) => Math.abs(value - want[c]!)));
  expect(near(at(0), [40, 60, 120])).toBeLessThan(6);
  expect(near(at(1), [220, 60, 50])).toBeLessThan(12);
  expect(near(at(2), [90, 180, 255])).toBeLessThan(20);
  expect([at(3), at(4)]).toEqual([joint, [...prop]]);
});

test("paint and faces never change his shape", async () => {
  // One of each kind: standing, side on, holding something, upside down, asleep and a head crop.
  await Promise.all(["body-idle", "body-walking", "body-trophy", "body-flipping", "body-sleeping", "head-speaking"].map(async name => {
    const { pixels: stock, parts } = await sheetOf(name), outside = around(stock);
    for (const face of COSMETICS.filter(({ part }) => part === "face")) {
      const { pixels: result, headroom } = dressSheet(name, copy(stock), parts, dressed({ face: face.id, colors: navy }));
      expect([result.width, result.height, headroom]).toEqual([stock.width, stock.height, 0]);
      let moved = 0, propsTouched = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = i * 4 + 3;
        // Some mouths were cut right through the sheet. A new face closes the hole, which is on the glass and inside him.
        const closed = parts[i] === PART.glass && !outside[i] && result.data[p] === 255;
        if (result.data[p] !== stock.data[p] && !closed) moved++;
        if (parts[i] === PART.other && [1, 2, 3].some(c => result.data[p - c] !== stock.data[p - c])) propsTouched++;
      }
      expect({ name, face: face.id, moved, propsTouched }).toEqual({ name, face: face.id, moved: 0, propsTouched: 0 });
    }
  }));
});

test("a face set redraws his glass and nothing else", async () => {
  const { pixels: stock, parts } = await sheetOf("body-speaking");
  for (const { id } of COSMETICS.filter(({ part }) => part === "face")) {
    const { pixels: result } = dressSheet("body-speaking", copy(stock), parts, dressed({ face: id }));
    let inside = 0, outside = 0;
    for (let i = 0; i < parts.length; i++) {
      if ([0, 1, 2].every(c => result.data[i * 4 + c] === stock.data[i * 4 + c])) continue;
      if (parts[i] === PART.glass) inside++; else outside++;
    }
    expect({ id, outside }).toEqual({ id, outside: 0 });
    if (id === "face:classic") expect(inside).toBe(0); else expect(inside).toBeGreaterThan(400);
  }
});

test("a hat gets clear space above every frame, and he does not move beneath it", async () => {
  const { pixels: stock, parts } = await sheetOf("body-waving");
  const crown = KIT_FITS.crown!, kit = await decode(resolve(import.meta.dir, "../components/habits/art/kit-hats.webp"));
  const { pixels: result, headroom } = dressSheet("body-waving", copy(stock), parts, dressed({ topper: { art: cutCell(kit, 4, crown.depth), seat: crown.seat } }));
  expect([headroom, result.width, result.height]).toEqual([HEADROOM, stock.width, stock.height + 2 * HEADROOM]);
  const rig = rigFor("body-waving")!;
  for (let frame = 0; frame < 8; frame++) {
    const left = (frame % 4) * 256, row = frame >> 2, top = row * 256, shifted = top + (row + 1) * HEADROOM;
    let worn = 0, differs = 0;
    // From his chin down nothing has changed. Above it there is a crown.
    const chin = Math.max(...rig[frame]!.glass!.map(([, y]) => y)) + 12;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const before = ((top + y) * stock.width + left + x) * 4, after = ((shifted + y) * stock.width + left + x) * 4;
      if ([0, 1, 2, 3].every(c => result.data[after + c] === stock.data[before + c])) continue;
      if (y > chin) differs++; else worn++;
    }
    for (let y = 0; y < HEADROOM; y++) for (let x = 0; x < 256; x++) if (result.data[((shifted - HEADROOM + y) * stock.width + left + x) * 4 + 3]! > 8) worn++;
    expect({ frame, differs }).toEqual({ frame, differs: 0 });
    expect(worn).toBeGreaterThan(300);
  }
});
