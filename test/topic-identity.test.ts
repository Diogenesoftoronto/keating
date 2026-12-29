import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planTopicArtifact } from "../src/core/project.js";
import { computeCliRewardedTurns } from "../src/core/session-reward.js";
import { generateQuiz } from "../src/core/quiz.js";
import { resolveTopic } from "../src/core/topics.js";
import { isContractId } from "../packages/learner-contracts/src/index.js";
import { createQuizResultId } from "../web/src/components/quiz/quiz-result-id";
import { generateQuiz as generateWebQuiz, resolveTopic as resolveWebTopic } from "../web/src/keating/core";

const surfaces = [["CLI", resolveTopic, generateQuiz], ["web", resolveWebTopic, generateWebQuiz]] as const;

describe("topic identity", () => {
  for (const [surface, resolve, quiz] of surfaces) {
    test(`topics in any script stay apart on the ${surface}`, () => {
      const topics = ["微积分", "物理学", "微积分 101", "Алгебра", "الجبر", "C", "C++", "C#"];
      expect(new Set(topics.map((topic) => resolve(topic).slug)).size).toBe(topics.length);
    });

    test(`names already on record keep their key on the ${surface}`, () => {
      for (const [topic, slug] of [["Bayes' Rule", "bayes-rule"], ["Théorème de Pythagore", "th-or-me-de-pythagore"], ["  Linear   algebra!", "linear-algebra"], ["Python 3", "python-3"]]) {
        expect(resolve(topic).slug).toBe(slug);
      }
    });

    test(`a constructor is an ordinary topic on the ${surface}`, () => {
      for (const topic of ["constructor", "JavaScript constructor"]) {
        const resolved = resolve(topic);
        expect(resolved.slug).toBe(topic.toLowerCase().replace(" ", "-"));
        expect(resolved.exercises.length).toBeGreaterThan(0);
      }
    });

    test(`a title keeps the name as it was written on the ${surface}`, () => {
      for (const [topic, title] of [["newton's laws", "Newton's Laws"], ["DNA replication", "DNA Replication"], ["théorème de pythagore", "Théorème De Pythagore"], ["алгебра", "Алгебра"]]) {
        expect(resolve(topic).title).toBe(title);
      }
    });

    test(`quiz question ids are valid for any topic on the ${surface}`, () => {
      const long = "Why the inner derivative appears as a factor when we differentiate a composition of two functions, and where that breaks down";
      const ids = ["微积分", "物理学", "Derivative", long].map((topic) => quiz(topic).questions.map((question) => question.id));
      expect(ids.flat().filter((id) => !isContractId(id))).toEqual([]);
      expect(new Set(ids.flat()).size).toBe(ids.flat().length);
      expect(ids[2]).toContain("derivative-r1");
    });
  }

  test("a quiz run in another script gets a valid id", () => {
    expect(isContractId(createQuizResultId(resolveWebTopic("微积分").slug))).toBe(true);
  });

  test("two topics in another script keep their own lesson plans", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-topic-identity-"));
    try {
      const calculus = await planTopicArtifact(cwd, "微积分");
      const physics = await planTopicArtifact(cwd, "物理学");
      expect(await readFile(calculus.planPath, "utf8")).toContain("微积分");
      expect(await readFile(physics.planPath, "utf8")).toContain("物理学");
    } finally { await rm(cwd, { recursive: true, force: true }); }
  });

  test("a quiz is not credited to a lesson on another topic", () => {
    const [turn] = computeCliRewardedTurns({
      sessionId: "s1", topic: "微积分", feedback: [],
      messages: [{ role: "assistant", content: "导数是瞬时变化率。", timestamp: Date.parse("2026-12-01T10:00:00Z") }],
      quizResults: [{ topic: "物理学", timestamp: "2026-12-01T10:01:00Z", correct: 0, total: 4, score: 0 }],
    });
    expect(turn.scored).toBe(false);
  });
});
