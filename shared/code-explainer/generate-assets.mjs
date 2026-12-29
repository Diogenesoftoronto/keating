#!/usr/bin/env node
// Builds assets.ts: the animation library and the typefaces that every explainer
// carries inside its own document, so it plays offline and inside a sandbox that
// can fetch nothing. Letter widths come along too, because the compiler breaks
// lines itself and must do it the same way in Node and in every browser.
//
// Usage: node shared/code-explainer/generate-assets.mjs [--check]
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";

const REPO = new URL("../../", import.meta.url);
const OUTPUT = new URL("./assets.ts", import.meta.url);

const GSAP = {
  version: "3.15.0",
  url: "https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js",
  sha256: "92bb9a96476f983d212a2bc4f54c889039c1696dd4461d40a736860938570fbb",
};

const FONTS = [
  { key: "display", family: "Keating Broadside", weight: "400", path: "web/src/assets/fonts/keating-type/KeatingBroadside-Regular.woff2" },
  { key: "margin", family: "Keating Margin", weight: "400", path: "web/src/assets/fonts/keating-type/KeatingMargin-Regular.woff2" },
  { key: "code", family: "JetBrains Mono", weight: "400 800", path: "video/shared/fonts/tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPxDcwg.woff2" },
  { key: "label", family: "Space Mono", weight: "700", path: "video/shared/fonts/i7dMIFZifjKcF5UAWdDRaPpZUFWaHg.woff2" },
];

/** Characters whose widths the compiler knows: printable ASCII, Latin-1 and common typographic marks. */
const MEASURED = [
  ...Array.from({ length: 0x5f }, (_, index) => 0x20 + index),
  ...Array.from({ length: 0x60 }, (_, index) => 0xa0 + index),
  0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2026, 0x2192,
];

const WOFF2_TABLES = ["cmap", "head", "hhea", "hmtx", "maxp"];

/** Reads just enough of a WOFF2 file to know how far each character advances, in thousandths of an em. */
function advances(file) {
  if (file.readUInt32BE(0) !== 0x774f4632) throw new Error("Not a WOFF2 file.");
  const count = file.readUInt16BE(12);
  let at = 48;
  let offset = 0;
  const base128 = () => {
    let value = 0;
    for (let index = 0; index < 5; index++) {
      const byte = file[at++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error("Broken WOFF2 table directory.");
  };
  const tables = {};
  for (let index = 0; index < count; index++) {
    const flags = file[at++];
    const known = flags & 0x3f;
    const name = known === 0x3f ? file.toString("latin1", at, at += 4) : WOFF2_TABLES[known];
    const transform = flags >> 6;
    const length = base128();
    // glyf and loca (10 and 11) are transformed at version 0, every other table at any version above 0.
    const transformed = known === 10 || known === 11 ? transform !== 3 : transform !== 0;
    const stored = transformed ? base128() : length;
    if (name) tables[name] = { offset, stored, transformed };
    offset += stored;
  }
  const data = brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20)));
  const table = (name) => data.subarray(tables[name].offset, tables[name].offset + tables[name].stored);
  const unitsPerEm = table("head").readUInt16BE(18);
  const metrics = table("hhea").readUInt16BE(34);
  const hmtx = table("hmtx");
  const width = (glyph) => {
    const index = Math.min(glyph, metrics - 1);
    return tables.hmtx.transformed ? hmtx.readUInt16BE(1 + index * 2) : hmtx.readUInt16BE(index * 4);
  };
  const cmap = table("cmap");
  let glyphOf;
  for (let index = 0; index < cmap.readUInt16BE(2); index++) {
    const start = cmap.readUInt32BE(8 + index * 8);
    if (cmap.readUInt16BE(start) !== 4) continue;
    const segments = cmap.readUInt16BE(start + 6) / 2;
    const read = (block, segment) => cmap.readUInt16BE(start + 14 + block * segments * 2 + (block > 0 ? 2 : 0) + segment * 2);
    glyphOf = (character) => {
      for (let segment = 0; segment < segments; segment++) {
        if (character > read(0, segment)) continue;
        const first = read(1, segment);
        if (character < first) return 0;
        const delta = read(2, segment);
        const range = read(3, segment);
        if (!range) return (character + delta) & 0xffff;
        const place = start + 16 + 3 * segments * 2 + segment * 2 + range + (character - first) * 2;
        const glyph = cmap.readUInt16BE(place);
        return glyph ? (glyph + delta) & 0xffff : 0;
      }
      return 0;
    };
  }
  if (!glyphOf) throw new Error("The font has no Unicode character map.");
  return MEASURED.map((character) => {
    const glyph = glyphOf(character);
    return glyph ? Math.round(width(glyph) * 1000 / unitsPerEm) : 0;
  });
}

async function gsapSource() {
  const existing = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8").match(/^export const GSAP_SOURCE = (".*");$/m)?.[1] : undefined;
  const valid = (source) => createHash("sha256").update(source).digest("hex") === GSAP.sha256;
  if (existing && valid(JSON.parse(existing))) return JSON.parse(existing);
  const response = await fetch(GSAP.url);
  if (!response.ok) throw new Error(`Could not download GSAP: ${response.status}`);
  const source = await response.text();
  if (!valid(source)) throw new Error("The downloaded GSAP does not match its pinned checksum.");
  return source;
}

const gsap = await gsapSource();
const fonts = FONTS.map((font) => {
  const file = readFileSync(new URL(font.path, REPO));
  return `  ${font.key}: {\n    family: ${JSON.stringify(font.family)},\n    weight: ${JSON.stringify(font.weight)},\n    widths: [${advances(file).join(",")}],\n    woff2: ${JSON.stringify(file.toString("base64"))},\n  },`;
});
const output = `// Generated by shared/code-explainer/generate-assets.mjs. Do not edit.

/** GSAP ${GSAP.version}, with its licence notice intact. */
export const GSAP_SOURCE = ${JSON.stringify(gsap).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")};

/** The characters that \`widths\` lists, in the same order. */
export const MEASURED_CHARACTERS = ${JSON.stringify(String.fromCodePoint(...MEASURED))};

export interface ExplainerFont {
  readonly family: string;
  readonly weight: string;
  /** Advance of each measured character in thousandths of an em. Zero when the font lacks it. */
  readonly widths: readonly number[];
  /** The font file, in base64. */
  readonly woff2: string;
}

export const EXPLAINER_FONTS: Readonly<Record<${FONTS.map((font) => JSON.stringify(font.key)).join(" | ")}, ExplainerFont>> = {
${fonts.join("\n")}
};
`;

if (!process.argv.includes("--check")) {
  writeFileSync(OUTPUT, output);
  console.log(`Wrote ${OUTPUT.pathname} (${output.length} bytes).`);
} else if (!existsSync(OUTPUT) || readFileSync(OUTPUT, "utf8") !== output) {
  console.error("shared/code-explainer/assets.ts is out of date. Run node shared/code-explainer/generate-assets.mjs.");
  process.exitCode = 1;
}
