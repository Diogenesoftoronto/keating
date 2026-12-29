// Every sheet of Keating Bot as eight frames of 256 px, four across and two down, whatever file it comes from.
//
// The stop-motion sheets are stored that way. His flight sheet for Recess is not: its frames are half that size and a row
// holds all eight. So each row is enlarged and read as a sheet of its own: "flight-hover", "flight-aim" and so on. That
// file is media: `bun scripts/media.ts pull web/src/components/recess/art` fetches it. Without it its rows are not listed.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

export const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const STOP_MOTION = join(WEB, "public/brand/stop-motion-v1");
export const WIDTH = 1024, HEIGHT = 512, CELL = 256;

const FLIGHT = join(WEB, "src/components/recess/art/sheet.webp");
const { rows } = JSON.parse(readFileSync(join(WEB, "src/components/recess/art-manifest.json"), "utf8"));
/** The rows of his flight sheet, top to bottom. */
export const FLIGHT_ROWS = Object.keys(rows).sort((a, b) => rows[a] - rows[b]).map((row) => `flight-${row}`);

export const sheetNames = () => [
  ...readdirSync(STOP_MOTION).flatMap((file) => file.match(/^keatingbot-((?:body|head)-.+)\.avif$/)?.[1] ?? []).sort(),
  ...(existsSync(FLIGHT) ? FLIGHT_ROWS : []),
];

/** A sheet as a picture 1024 px wide and 512 tall. */
export async function openSheet(name) {
  const row = FLIGHT_ROWS.indexOf(name);
  if (row < 0) return sharp(join(STOP_MOTION, `keatingbot-${name}.avif`));
  const strip = await sharp(FLIGHT).extract({ left: 0, top: row * CELL / 2, width: WIDTH, height: CELL / 2 }).png().toBuffer();
  const halves = await Promise.all([0, 1].map((half) => sharp(strip).extract({ left: half * WIDTH / 2, top: 0, width: WIDTH / 2, height: CELL / 2 }).resize(WIDTH, CELL, { kernel: "cubic" }).png().toBuffer()));
  const both = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(halves.map((input, half) => ({ input, left: 0, top: half * CELL }))).png().toBuffer();
  return sharp(both);
}
