import { expect, test } from "bun:test";
import { learnerReportLines } from "../src/core/learner-report.js";
import { addressMisconception, recordFeedback, recordMisconception, recordQuizResult, recordSessionStart } from "../src/core/learner-state.js";
import type { LearnerState } from "../src/core/types.js";

const empty = (): LearnerState => ({ id: "learner", coveredTopics: [], identifiedMisconceptions: [], feedback: [], quizResults: [], sessions: [], profile: {
  id: "learner", priorKnowledge: 0.5, abstractionComfort: 0.5, analogyNeed: 0.5, dialoguePreference: 0.5, diagramAffinity: 0.5, persistence: 0.5, transferDesire: 0.5, anxiety: 0.3 } });

test("each figure says what it rests on and when, and the rest is named as unknown", () => {
  const state = empty();
  recordSessionStart(state);
  recordQuizResult(state, "derivative", 3, 4);
  recordQuizResult(state, "derivative", 1, 4);
  recordFeedback(state, "tides", "confused");
  recordMisconception(state, "derivative", "The slope is the height.", "It is steep because it is high up.");
  recordMisconception(state, "ratios", "Adding keeps a ratio.", "Two more eggs in each.");
  addressMisconception(state, "ratios", "Adding keeps a ratio.", "I have to multiply both.");
  const today = new Date().toLocaleDateString();
  const report = learnerReportLines(state).join("\n");
  expect(report).toContain(`Keating was opened 1 time, last on ${today}.`);
  expect(report).toContain(`derivative: 55% right on average, from 2 quizzes, 8 questions, last on ${today}`);
  expect(report).toContain("only reacted to: tides");
  expect(report).toContain("0 helped, 0 did not help, 1 confusing");
  expect(report).toContain("1 open, 1 put right");
  expect(report).toContain("You wrote: “It is steep because it is high up.”");
  expect(report).toContain("Not on record: whether you answered without help");
  expect(report).not.toMatch(/master|\bknows\b|understands/i);
});

test("an empty record claims nothing", () => {
  const report = learnerReportLines(empty()).join("\n");
  expect(report).toContain("none yet");
  expect(report).not.toContain("%");
});
