/**
 * Writes the drawings that the web app's sort boards can name into `desktop/contract/art.json`:
 *
 *   bun desktop/scripts/record-art.ts
 */
import { writeFileSync } from "node:fs";
import { artPath, writeArt } from "../test/support/art.ts";

writeFileSync(artPath, writeArt());
console.log(`wrote ${artPath}`);
