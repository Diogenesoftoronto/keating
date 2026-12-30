import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { promptPath, promptTexts } from "./support/prompts.js";

test("the recorded texts for the tutor are those of the web app (else run desktop/scripts/record-prompts.ts)", () => {
  for (const [name, text] of Object.entries(promptTexts)) {
    expect(readFileSync(promptPath(name), "utf8") === text, name).toBe(true);
  }
});
