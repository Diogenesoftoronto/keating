import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { soundsPath, writeSounds } from "./support/sounds.js";

test("the recorded sounds are those of the web app (else run desktop/scripts/record-sounds.ts)", () => {
  expect(writeSounds()).toBe(readFileSync(soundsPath, "utf8"));
});
