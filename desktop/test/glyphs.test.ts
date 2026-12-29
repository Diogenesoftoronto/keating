import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { glyphsForRust } from "./support/glyphs.js";

test("the Rust kit draws the icons of the web app", () => {
  const written = readFileSync(new URL("../rust/crates/kit/src/glyph/drawings.rs", import.meta.url), "utf8");
  // Run `bun desktop/scripts/record-glyphs.ts` after the icons changed.
  expect(written === glyphsForRust()).toBe(true);
});
