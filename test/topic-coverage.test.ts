import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadLearnerContext } from "../src/core/learner-context.js";
import { withLearnerProfile } from "../src/core/learner-profile-selection.js";
import { loadLearnerState, recordFeedback, recordQuizResult, updateLearnerState } from "../src/core/learner-state.js";
import { engagementPolicyPath, learnerStatePath } from "../src/core/paths.js";
import { dueTopicsArtifact, timelineArtifact } from "../src/core/project.js";
import hyperteacher from "../src/pi/hyper-teacher/index.js";
import type { UiAction, UiDocument } from "../src/tui/learner-contracts.js";
import { loadTuiReviewDashboard } from "../src/tui/review.js";
import { decodeUiActionResultNotification, encodeUiActionEnvelope, PI_UI_ACTION_COMMAND } from "../src/tui/ui/rpc-action-transport.js";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const quiz = (topic: string, days: number, score: number) => ({ topic, timestamp: daysAgo(days), correct: score * 10, total: 10, score });

async function project(saved: Record<string, unknown> = {}): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "keating-coverage-"));
  directories.push(cwd);
  await mkdir(dirname(learnerStatePath(cwd)), { recursive: true });
  await writeFile(learnerStatePath(cwd), JSON.stringify(saved));
  return cwd;
}

describe("a quiz covers its topic", () => {
  test("a quizzed topic is tracked and comes up for review", async () => {
    const cwd = await project();
    await updateLearnerState(learnerStatePath(cwd), (state) => recordQuizResult(state, "derivative", 4, 10));
    const timeline = await timelineArtifact(cwd);
    expect(timeline.markdown).toContain("**Topics with a record:** 1");
    expect(timeline.markdown).toMatch(/\*\*Derivative\*\* \(math\) \| today, [^|]+\| 40% \| 1 quiz, 10 questions \| perhaps 40% \|/);
    expect(timeline.markdown).toContain("a guess, not a measurement");
    expect((await dueTopicsArtifact(cwd)).count).toBe(0);
  });

  test("quizzes saved before topics were tracked count as well, once per topic", async () => {
    const cwd = await project({ quizResults: [quiz("derivative", 20, 0.2), quiz("derivative", 10, 0.7), quiz("Bayes Rule", 9, 0.1)] });
    const due = await dueTopicsArtifact(cwd);
    expect(due.count).toBe(2);
    expect(due.markdown).toContain("Answers right then: 40%, from 2 quizzes, ");
    const { coveredTopics } = await loadLearnerState(learnerStatePath(cwd));
    expect(coveredTopics).toMatchObject([{ slug: "derivative", sessionCount: 2 }, { slug: "bayes-rule", sessionCount: 1 }]);
    expect(await loadLearnerContext(cwd)).toContain('"coveredTopics":[{"topic":"derivative"');
  });

  test("a quiz today ends an overdue review", async () => {
    const cwd = await project({ coveredTopics: [{ slug: "derivative", domain: "math", lastSeen: daysAgo(35), masteryEstimate: 0.4, sessionCount: 2 }] });
    expect((await dueTopicsArtifact(cwd)).count).toBe(1);
    await updateLearnerState(learnerStatePath(cwd), (state) => recordQuizResult(state, "derivative", 10, 10));
    expect((await dueTopicsArtifact(cwd)).count).toBe(0);
    expect((await loadLearnerState(learnerStatePath(cwd))).coveredTopics).toMatchObject([{ slug: "derivative", sessionCount: 3 }]);
  });

  test("the review screen and /due agree", async () => {
    const cwd = await project({ quizResults: [quiz("derivative", 10, 0.2)], feedback: [{ topic: "Tides", signal: "confused", timestamp: daysAgo(4) }] });
    const titles = async () => (await loadTuiReviewDashboard(cwd)).dueTopics.map((topic) => topic.title);
    expect(await titles()).toEqual(["Derivative", "Tides"]);
    expect((await dueTopicsArtifact(cwd)).count).toBe(2);
    await writeFile(engagementPolicyPath(cwd), JSON.stringify({ minReviewIntervalDays: 7 }));
    expect(await titles()).toEqual(["Derivative"]);
    expect((await dueTopicsArtifact(cwd)).count).toBe(1);
  });
});

describe("a quiz finished in the terminal interface", () => {
  const choice = (id: string, prompt: string, correctAnswer: string) => ({
    id, kind: "multiple_choice" as const, prompt, correctAnswer,
    choices: [{ id: "2x", label: "2x" }, { id: "x", label: "x" }],
  });
  const document: UiDocument = {
    schemaVersion: 1, id: "derivative-check", revision: 0, lifecycle: "ready", supportedSurfaces: ["terminal"],
    createdAt: "2026-09-07T00:00:00.000Z", updatedAt: "2026-09-07T00:00:00.000Z",
    nodes: [{ type: "quiz", id: "check", title: "Derivative", questions: [
      choice("square", "Differentiate x²", "2x"), choice("half", "Differentiate x²/2", "x"),
      { id: "why", kind: "short_answer", prompt: "Why does the constant vanish?", correctAnswer: "It does not change" },
    ] }],
  };
  const completed = (answers: Record<string, string>): UiAction => ({
    schemaVersion: 1, documentId: document.id, documentRevision: 0, nodeId: "check", type: "complete-quiz", idempotencyKey: "tui-1", resultId: "tui-quiz-1",
    answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })),
    score: 2, partialCreditPoints: 2, partialCredits: { square: 1, half: 1, why: 0 }, timing: { totalMs: 9, perQuestionMs: {} },
    flaggedQuestionIds: [], pendingGradeQuestionIds: ["why"], skippedQuestionIds: [],
  });

  async function submit(cwd: string, action: UiAction): Promise<{ notices: string[]; sentToTutor: number }> {
    const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
    const outcome = { notices: [] as string[], sentToTutor: 0 };
    hyperteacher({ on() {}, registerTool() {}, sendMessage() { outcome.sentToTutor += 1; },
      registerCommand(name: string, command: any) { commands.set(name, command); } });
    await commands.get(PI_UI_ACTION_COMMAND)!.handler(encodeUiActionEnvelope(action, document), {
      cwd, ui: { notify(message: string) { outcome.notices.push(message); } },
    });
    return outcome;
  }

  test("counts for its topic, over the answers that can be checked", async () => {
    const cwd = await project();
    await submit(cwd, completed({ square: "2x", half: "2x", why: "Its slope is zero." }));
    const state = await loadLearnerState(learnerStatePath(cwd));
    expect(state.quizResults).toMatchObject([{ topic: "derivative", correct: 1, total: 2, score: 0.5 }]);
    expect((await timelineArtifact(cwd)).markdown).toContain("| 50% | 1 quiz, 2 questions |");
  });

  test("counts once when the same submission is sent again", async () => {
    const cwd = await project();
    const answers = { square: "2x", half: "x", why: "Its slope is zero." };
    await submit(cwd, completed(answers));
    await submit(cwd, completed(answers));
    expect((await loadLearnerState(learnerStatePath(cwd))).quizResults).toHaveLength(1);
  });

  test("records nothing while every answer waits for the tutor", async () => {
    const cwd = await project();
    await submit(cwd, completed({ why: "Its slope is zero." }));
    expect((await loadLearnerState(learnerStatePath(cwd))).quizResults).toEqual([]);
  });

  test("reaches the tutor when the learner record cannot be written", async () => {
    const cwd = await project();
    await withLearnerProfile(cwd, "sam", async () => {
      await mkdir(dirname(learnerStatePath(cwd)), { recursive: true });
      await writeFile(learnerStatePath(cwd), "{ damaged by hand");
      const { notices, sentToTutor } = await submit(cwd, completed({ square: "2x" }));
      expect(notices[0]).toContain("could not be added to your learner record");
      expect(decodeUiActionResultNotification(notices[1]!)?.status).toBe("completed");
      expect(sentToTutor).toBe(1);
      expect(await readFile(learnerStatePath(cwd), "utf8")).toBe("{ damaged by hand");
    });
  });
});

describe("a reaction is not a grade", () => {
  test("a topic the learner only reacted to is one row without a mastery figure", async () => {
    const cwd = await project();
    await updateLearnerState(learnerStatePath(cwd), (state) => {
      recordFeedback(state, "Derivative", "confused");
      recordFeedback(state, "derivative", "thumbs-up");
    });
    const { markdown } = await timelineArtifact(cwd);
    expect(markdown).toContain("**Topics with a record:** 1");
    expect(markdown).toMatch(/\*\*Derivative\*\* \(math\) \| today, [^|]+\| nothing answered \| a reaction to a reply \| unknown \|/);
  });

  test("confusion comes up again until the learner says otherwise; a liked reply does not", async () => {
    const reactions = (signals: string[]) => signals.map((signal, index) => ({ topic: "Tides", signal, timestamp: daysAgo(9 - index) }));
    const due = async (signals: string[]) => (await dueTopicsArtifact(await project({ feedback: reactions(signals) }))).count;
    expect(await due(["thumbs-up", "confused"])).toBe(1);
    expect(await due(["confused", "thumbs-up"])).toBe(0);
    expect(await due(["thumbs-up"])).toBe(0);
  });

  test("feedback on a quizzed topic leaves its score alone", async () => {
    const cwd = await project({ quizResults: [quiz("derivative", 0, 0.9)], feedback: [{ topic: "Derivative", signal: "thumbs-down", timestamp: daysAgo(0) }] });
    const { markdown } = await timelineArtifact(cwd);
    expect(markdown).toContain("**Topics with a record:** 1");
    expect(markdown).toContain("| 90% |");
    expect(JSON.parse(await readFile(learnerStatePath(cwd), "utf8")).coveredTopics).toBeUndefined();
  });
});
