/**
 * Writes the web app's icons into the source that the Rust kit draws them from:
 *
 *   bun desktop/scripts/record-glyphs.ts
 *
 * Each icon has two layers. The accent lights up when its button is pointed at
 * or chosen; everything else keeps the colour of the text.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { glyphsForRust } from "../test/support/glyphs.ts";

const file = fileURLToPath(new URL("../rust/crates/kit/src/glyph/drawings.rs", import.meta.url));
writeFileSync(file, glyphsForRust());
console.log(`wrote ${file}`);
