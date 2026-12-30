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
  expect(report).toContain(`Chats started or reopened here: 1, the last on ${today}`);
  expect(report).toContain(`derivative: 55% right on average, from 2 quizzes, 8 questions, last on ${today}`);
  expect(report).toContain("only reacted to: tides");
  expect(report).toContain("0 helped, 0 did not help, 1 confusing");
  expect(report).toContain("1 open, 1 put right");
  expect(report).toContain("From you: “It is steep because it is high up.”");
  expect(report).toContain("Not on record: whether you answered without help");
  expect(report).not.toMatch(/master|\bknows\b|understands/i);
});

test("an empty record claims nothing", () => {
  const report = learnerReportLines(empty()).join("\n");
  expect(report).toContain("none yet");
  expect(report).not.toContain("%");
});

test("rows written by hand or by an earlier version are read as far as they go, and nothing listed is cut in silence", () => {
  const state = empty();
  state.coveredTopics = [{ slug: "tides", domain: "science", lastSeen: "someday" }, { slug: "optics", domain: "science", lastSeen: "2026-12-20T10:00:00.000Z" }, { slug: "heat", domain: "science", lastSeen: "2026-12-02T10:00:00.000Z" }, { domain: "math" }, null] as unknown as LearnerState["coveredTopics"];
  state.identifiedMisconceptions = [null, { topic: "ratios" }, ...Array.from({ length: 11 }, (_, index) => ({ topic: "levers", misconception: `Idea ${index}`, addressed: index > 0 }))] as unknown as LearnerState["identifiedMisconceptions"];
  state.feedback = [null, { signal: "confused" }] as unknown as LearnerState["feedback"];
  const report = learnerReportLines(state).join("\n");
  expect(report).toContain("- tides: no usable average, from answers that were not kept, last at an unknown time");
  expect(report).toMatch(/Topics you answered questions on: 3\n - optics.*\n - heat.*\n - tides/);
  expect(report).toContain("1 open, 10 put right\n - levers: Idea 0 (open)");
  expect(report).toContain("and 1 more");
  expect(report).not.toMatch(/NaN|undefined|null/);
});
