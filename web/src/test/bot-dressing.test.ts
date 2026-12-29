import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { FINISHES, PART, STOCK, paintSheet, parseColor, type Finish, type PaintColors, type Pixels } from "../components/companion/bot-paint";
import { cutCell, dressSheet, type Fitting, type SheetLook } from "../components/companion/bot-sheet";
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
/** A square of one colour that stands on its seat, `size` screens wide. */
const block = (color: readonly number[], size: number): Fitting => ({ art: { width: 8, height: 8, data: Uint8ClampedArray.from({ length: 256 }, (_, i) => [...color, 255][i % 4]!) }, seat: { x: 0.5, y: 1, size } });
const HAT = [255, 0, 255], FLAG = [0, 255, 255];
const shows = ({ data, width }: Pixels, x: number, y: number, color: readonly number[]) => [...color, 255].every((value, c) => data[(Math.floor(y) * width + Math.floor(x)) * 4 + c] === value);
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

test("a metal gathers the light that satin spreads", () => {
  // His housing in shade, in plain light, and where the light falls hardest.
  const lit = (finish: Finish) => [0.75, 0.86, 1.1].map(light => {
    const data = new Uint8ClampedArray([...STOCK.housing.map(value => value * light), 255]);
    paintSheet({ data, width: 1, height: 1 }, Uint8Array.of(PART.body), { ...plain, housing: { color: [150, 110, 60], finish } });
    return data[0]!;
  });
  const satin = lit(FINISHES.satin), metal = lit(FINISHES.metal);
  expect(metal[2]!).toBeGreaterThan(satin[2]! * 1.2);
  expect(metal[1]!).toBeLessThan(satin[1]! * 0.85);
  expect(metal.toSorted((a, b) => a - b)).toEqual(metal);
});

test("a metal keeps its own hue however hard the light falls", () => {
  // Gold, brass and copper all run from red to yellow.
  const hue = ([r, g, b]: Iterable<number>) => 60 * (g! - b!) / (r! - b!);
  for (const { id, color } of COSMETICS.filter(({ finish }) => finish === "metal")) for (const light of [0.8, 1, 1.06, 1.12]) {
    const data = new Uint8ClampedArray([...STOCK.housing.map(value => value * light), 255]), metal = parseColor(color!);
    paintSheet({ data, width: 1, height: 1 }, Uint8Array.of(PART.body), { ...plain, housing: { color: metal, finish: FINISHES.metal } });
    expect({ id, light, kept: Math.abs(hue(data) - hue(metal)) < 2 }).toEqual({ id, light, kept: true });
  }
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
  const HEADROOM = 48;
  const { pixels: stock, parts } = await sheetOf("body-waving");
  const crown = KIT_FITS.crown!, kit = await decode(resolve(import.meta.dir, "../components/habits/art/kit-hats.webp"));
  const { pixels: result, headroom } = dressSheet("body-waving", copy(stock), parts, dressed({ topper: { art: cutCell(kit, 4, crown.depth), seat: crown.seat } }));
  expect([headroom, result.width, result.height]).toEqual([HEADROOM / 256, stock.width, stock.height + 2 * HEADROOM]);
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

test("what he wears covers him, and what he holds up covers that", async () => {
  // A ball, a trophy and an umbrella pass before his hat. The band of his headphones and the top of a bowed head do not.
  const before = { "body-juggling": 4, "body-trophy": 3, "body-umbrella": 6 }, behind = { "body-headphones": 4, "body-nodding": 2 };
  for (const [name, frame] of [...Object.entries(before), ...Object.entries(behind)]) {
    const { pixels: stock, parts } = await sheetOf(name), { pixels: result } = dressSheet(name, copy(stock), parts, dressed({ topper: block(HAT, 1.1) }));
    const [hx, hy] = rigFor(name)![frame]!.hatch!, left = (frame % 4) * 256, line = frame >> 2;
    let covered = 0, held = 0, wrong = 0;
    // The middle of the square, clear of its edges however his head leans.
    for (let y = Math.max(0, Math.floor(hy) - 50); y < hy - 8; y++) for (let x = Math.floor(hx) - 20; x < hx + 20; x++) {
      const i = (line * 256 + y) * stock.width + left + x, inkless = stock.data[i * 4 + 3]! < 250;
      if (inkless) continue;
      const hat = shows(result, left + x, line * 256 + (line + 1) * 48 + y, HAT);
      if (hat) covered++; else held++;
      if (hat === (parts[i] === PART.other)) wrong++;
    }
    expect({ name, wrong }).toEqual({ name, wrong: 0 });
    if (name in before) expect(held).toBeGreaterThan(80); else expect([held, covered > 80]).toEqual([0, true]);
  }
});

test("his antenna passes behind his hat only when he turns that way", async () => {
  const top = async (name: string, frame: number) => {
    const { pixels, parts } = await sheetOf(name), { pixels: result } = dressSheet(name, pixels, parts, dressed({ topper: block(HAT, 1.8), antenna: block(FLAG, 0.5) }));
    const [x, y] = rigFor(name)![frame]!.tip!, line = frame >> 2, at = [(frame % 4) * 256 + x, line * 256 + (line + 1) * 48 + y - 6] as const;
    return shows(result, ...at, HAT) ? "hat" : shows(result, ...at, FLAG) ? "flag" : "neither";
  };
  expect(await Promise.all([top("body-pointing-left", 3), top("body-physics", 5), top("body-dancing", 5), top("body-dancing", 4), top("body-carrying", 4)])).toEqual(["hat", "hat", "flag", "flag", "flag"]);
});

test("in flight every frame gets a margin for his hat, and the hat stays in its frame", async () => {
  const media = await Bun.file(resolve(import.meta.dir, "../../../media.manifest.json")).json();
  // The rig was measured on this very picture. When the art changes, run `bun web/scripts/bot-parts/build.ts --only flight` again.
  expect(media.files["web/src/components/recess/art/sheet.webp"].oid).toBe("5c408b9b06bfc1fbc4744c83a811d8ec69bf0bf0");
  const map = await decode(resolve(brand, "parts/flight.webp")), rig = rigFor("flight", 128)!, cell = 128, margin = 16, wide = cell + 2 * margin;
  expect([map.width, map.height, rig.length]).toEqual([8 * cell, 12 * cell, 96]);
  expect(rig.flatMap(({ hatch, tip }, frame) => (hatch && tip ? [] : [frame]))).toEqual([]);
  // The art is media and may not be here, so a plain square stands in for him in every frame.
  const stock: Pixels = { width: map.width, height: map.height, data: new Uint8ClampedArray(map.data.length) }, parts = new Uint8Array(map.width * map.height).fill(PART.body);
  const him = (x: number, y: number) => x % cell >= 40 && x % cell < 88 && y % cell >= 60 && y % cell < 120;
  for (let i = 0; i < parts.length; i++) if (him(i % stock.width, Math.floor(i / stock.width))) stock.data.set([10, 20, 30, 255], i * 4);
  const { pixels: result, headroom } = dressSheet("flight", copy(stock), parts, dressed({ topper: block(HAT, 1.2) }));
  expect([result.width, result.height, headroom]).toEqual([8 * wide, 12 * wide, margin / cell]);
  const screen = 44, reach = Math.hypot(0.6 * screen, 1.2 * screen) + 2;
  let astray = 0, moved = 0;
  const worn = Array<number>(96).fill(0);
  for (let y = 0; y < result.height; y++) for (let x = 0; x < result.width; x++) {
    const p = (y * result.width + x) * 4, frame = Math.floor(y / wide) * 8 + Math.floor(x / wide), [hx, hy] = rig[frame]!.hatch!, across = x % wide - margin, down = y % wide - margin;
    if (result.data[p + 3] && result.data[p] === 255) { worn[frame]!++; if (Math.hypot(across - hx, down - hy) > reach) astray++; }
    else if (Boolean(result.data[p + 3]) !== (across >= 0 && across < cell && down >= 0 && down < cell && him(across, down))) moved++;
  }
  expect({ astray, moved, bare: worn.filter(count => count < 400).length }).toEqual({ astray: 0, moved: 0, bare: 0 });
});
