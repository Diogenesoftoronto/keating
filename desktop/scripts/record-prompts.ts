/**
 * Writes the texts for the tutor that the web app keeps in code into `desktop/contract/prompts`:
 *
 *   bun desktop/scripts/record-prompts.ts
 *
 * Run it after one of them changed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { promptPath, promptTexts } from "../test/support/prompts.ts";

mkdirSync(promptPath(""), { recursive: true });
for (const [name, text] of Object.entries(promptTexts)) {
  writeFileSync(promptPath(name), text);
  console.log(`${name}: ${text.length} letters`);
}
