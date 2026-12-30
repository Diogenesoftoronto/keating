/**
 * Writes what the Rust app has to know about Not Organic into
 * `desktop/contract/not-organic.json`:
 *
 *   bun desktop/scripts/record-not-organic.ts
 *
 * Run it after an address, a permission or a model there changed.
 */
import { writeFileSync } from "node:fs";
import { factsPath, writeFacts } from "../test/support/not-organic.ts";

writeFileSync(factsPath, writeFacts());
