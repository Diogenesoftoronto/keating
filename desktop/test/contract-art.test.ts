import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { artPath, writeArt } from "./support/art.js";

test("the recorded drawings are those of the web app (else run desktop/scripts/record-art.ts)", () => {
  expect(writeArt()).toBe(readFileSync(artPath, "utf8"));
});
