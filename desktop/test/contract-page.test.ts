import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { madePath, makePage, policiesPath, sourceOf, writePolicies } from "./support/page.js";

test("the page for the learner's browser is made from today's source (else run desktop/scripts/record-page.ts)", async () => {
  const made = readFileSync(madePath, "utf8");
  expect(sourceOf(made)).toBe(sourceOf(await makePage()));
  expect(made.match(/\{\{\w+\}\}/g)).toEqual(["{{policy}}", "{{page}}"]);
  expect(readFileSync(policiesPath, "utf8")).toBe(writePolicies());
});
