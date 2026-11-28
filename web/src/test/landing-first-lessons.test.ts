import { expect, it } from "bun:test";
import { firstLessonDraft, isLessonExample, maxAnswerLength, maxEntryLength } from "../components/landing-first-lessons";
import { MAX_LANDING_DRAFT_LENGTH } from "../lib/landing-draft";

it("recognizes a sample across spacing and punctuation without matching a different idea", () => {
  expect(isLessonExample("topic", "  MOON   PHASES? ")).toBe(true);
  expect(isLessonExample("topic", "How do Moon phases affect tides?")).toBe(false);
  expect(isLessonExample("hunch", "I work better without music on.")).toBe(false);
});

it("carries an unanswered question and the learner’s own line into chat", () => {
  const draft = firstLessonDraft("sentence", "Fold the map in half.", [{ question: "Which edge would you line up?", answer: "" }]);
  expect(draft).toContain("My sentence\nFold the map in half.");
  expect(draft).toEndWith("Keating asked\nWhich edge would you line up?");
  expect(draft).not.toContain("My reply");
});

it("retains every learner word, including emoji, when the tutor’s questions use the full allowance", () => {
  const input = "🌙".repeat(maxEntryLength / 2);
  const answers = ["💭".repeat(maxAnswerLength / 2), "☕".repeat(maxAnswerLength)];
  const question = "🌕".repeat(800);
  const draft = firstLessonDraft("topic", input, [
    { question, answer: answers[0] }, { question, answer: answers[1] }, { question, answer: "" },
  ]);
  expect(draft.length).toBeLessThanOrEqual(MAX_LANDING_DRAFT_LENGTH);
  expect(draft).toContain(input);
  for (const answer of answers) expect(draft).toContain(answer);
  expect(draft).not.toMatch(/\p{Surrogate}/u);
  expect(draft.match(/Keating asked/g)).toHaveLength(3);
});
