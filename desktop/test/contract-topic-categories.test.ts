import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { topicCategoriesPath, writeTopicCategories } from "./support/topic-categories.js";

test("the recorded subjects are those of the web app (else run desktop/scripts/record-topic-categories.ts)", () => {
  expect(writeTopicCategories()).toBe(readFileSync(topicCategoriesPath, "utf8"));
});
