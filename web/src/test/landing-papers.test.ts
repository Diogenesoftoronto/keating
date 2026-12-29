import { expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { paperQuestions } from "../components/landing-papers";
import type { OpenPaperIndex } from "../../../shared/papers/index.js";

const published = resolve(import.meta.dir, "../../public/papers/index.json");

// The page shows the questions only once the index is published, so there is nothing to compare before that.
it.skipIf(!existsSync(published))("asks what the published index of papers asks, in the same words", () => {
  const { groups }: OpenPaperIndex = JSON.parse(readFileSync(published, "utf8"));
  for (const { id, question } of paperQuestions) expect(groups.find(group => group.id === id)?.question).toBe(question);
});
