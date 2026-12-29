import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadLearnerContext } from "../src/core/learner-context.js";
import { loadLearnerState, recordFeedback, recordQuizResult, updateLearnerState } from "../src/core/learner-state.js";
import { engagementPolicyPath, learnerStatePath } from "../src/core/paths.js";
import { dueTopicsArtifact, timelineArtifact } from "../src/core/project.js";
import { loadTuiReviewDashboard } from "../src/tui/review.js";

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
    expect(timeline.markdown).toContain("**Topics tracked:** 1");
    expect(timeline.markdown).toMatch(/\*\*Derivative\*\* \(math\) \| today \|[^\n]*\| 40% \| 1 \|/);
    expect((await dueTopicsArtifact(cwd)).count).toBe(0);
  });

  test("quizzes saved before topics were tracked count as well, once per topic", async () => {
    const cwd = await project({ quizResults: [quiz("derivative", 20, 0.2), quiz("derivative", 10, 0.7), quiz("Bayes Rule", 9, 0.1)] });
    const due = await dueTopicsArtifact(cwd);
    expect(due.count).toBe(2);
    expect(due.markdown).toContain("Mastery at last review: 40%");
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

describe("a reaction is not a grade", () => {
  test("a topic the learner only reacted to is one row without a mastery figure", async () => {
    const cwd = await project();
    await updateLearnerState(learnerStatePath(cwd), (state) => {
      recordFeedback(state, "Derivative", "confused");
      recordFeedback(state, "derivative", "thumbs-up");
    });
    const { markdown } = await timelineArtifact(cwd);
    expect(markdown).toContain("**Topics tracked:** 1");
    expect(markdown).toMatch(/\*\*Derivative\*\* \(math\) \| today \| unknown \| not assessed \| 2 \|/);
    expect(markdown).toContain("**Average retention:** unknown");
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
    expect(markdown).toContain("**Topics tracked:** 1");
    expect(markdown).toContain("| 90% |");
    expect(JSON.parse(await readFile(learnerStatePath(cwd), "utf8")).coveredTopics).toBeUndefined();
  });
});
