import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { factsPath, writeFacts } from "./support/not-organic.js";

test("the recorded facts about Not Organic are current (else run desktop/scripts/record-not-organic.ts)", () => {
  expect(writeFacts()).toBe(readFileSync(factsPath, "utf8"));
});
