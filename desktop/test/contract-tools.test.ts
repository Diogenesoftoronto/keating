import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { offeredTools, toolsPath, writeTools } from "./support/tools.js";

test("the recorded tools are those of the web app (else run desktop/scripts/record-tools.ts)", async () => {
  expect(writeTools(await offeredTools())).toBe(readFileSync(toolsPath, "utf8"));
});
