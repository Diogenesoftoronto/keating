import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { demosPath, writeDemos } from "./support/arcade.js";

test("the lessons that the arcade shows by itself are those of the web app (else run desktop/scripts/record-arcade.ts)", () => {
  expect(writeDemos()).toBe(readFileSync(demosPath, "utf8"));
});
