import { afterEach, describe, expect, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recordTopicCoverage, loadLearnerState, saveLearnerState } from "../src/core/learner-state.js";
import { flashcardsTopicArtifact } from "../src/core/project.js";
import { learnerStatePath, plansDir, stateDir } from "../src/core/paths.js";
import { resolveTopic } from "../src/core/topics.js";
import {
  exportTuiArtifact,
  listTuiLibraryArtifacts,
  previewTuiArtifact,
  trashTuiArtifact,
} from "../src/tui/library.js";
import { rateLessonCards } from "../src/tui/review-schedule.js";
import { loadTuiReviewDashboard, rateTuiReviewCard, topicsWithoutCards } from "../src/tui/review.js";
import { tuiRuntimeSettings, tuiSettingsMarkdown } from "../src/tui/settings.js";
import { OPEN_TUI_TOOL_POLICY } from "../src/runtime/tool-policy.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function temporaryProject(label: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), `keating-${label}-`));
  temporaryDirectories.push(cwd);
  return cwd;
}

describe("OpenTUI Library", () => {
  test("previews text, exports a copy, and moves deletion to recoverable project trash", async () => {
    const cwd = await temporaryProject("tui-library");
    await mkdir(plansDir(cwd), { recursive: true });
    const source = join(plansDir(cwd), "limits.md");
    await writeFile(source, "# Limits\n\nA semantic artifact.\n", "utf8");

    const artifacts = await listTuiLibraryArtifacts(cwd);
    const artifact = artifacts.find((candidate) => candidate.path.endsWith("limits.md"));
    expect(artifact).toMatchObject({ kind: "text" });
    const preview = await previewTuiArtifact(cwd, artifact!.path);
    expect(preview).toMatchObject({ kind: "text", sourceOnly: false });
    if (preview.kind === "text") expect(preview.content).toContain("A semantic artifact");

    const exported = await exportTuiArtifact(cwd, artifact!.path);
    expect(await readFile(join(cwd, exported), "utf8")).toContain("A semantic artifact");
    const trashed = await trashTuiArtifact(cwd, artifact!.path);
    expect(await readFile(join(cwd, trashed), "utf8")).toContain("A semantic artifact");
    await expect(access(source)).rejects.toThrow();
    await expect(previewTuiArtifact(cwd, "../outside.md")).rejects.toThrow("outside Keating's output library");
  });
});

describe("OpenTUI Review", () => {
  test("discovers generated cards, labels estimated topic urgency, and persists canonical SRS ratings", async () => {
    const cwd = await temporaryProject("tui-review");
    await flashcardsTopicArtifact(cwd, "derivative");
    const learner = await loadLearnerState(learnerStatePath(cwd));
    recordTopicCoverage(learner, resolveTopic("derivative"), 0.45);
    learner.coveredTopics[0]!.lastSeen = "2026-07-01T00:00:00.000Z";
    await saveLearnerState(learnerStatePath(cwd), learner);

    const now = "2026-08-11T12:00:00.000Z";
    const dashboard = await loadTuiReviewDashboard(cwd, now);
    expect(dashboard.cards.length).toBeGreaterThan(3);
    expect(dashboard.dueCards).toHaveLength(dashboard.cards.length);
    expect(dashboard.dueTopics[0]).toMatchObject({ slug: "derivative", isDue: true });
    expect(dashboard.provenance).toContain("estimate derived from local learner history");

    const reviewed = dashboard.dueCards[0]!;
    const outcome = await rateTuiReviewCard(cwd, reviewed, 2, now);
    expect(outcome.next).toMatchObject({ repetitions: 1, intervalDays: 1, lastRating: 2 });
    expect(outcome.next.dueAt).toBe("2026-08-12T12:00:00.000Z");
    const reloaded = await loadTuiReviewDashboard(cwd, now);
    expect(reloaded.dueCards.some((card) => card.key === reviewed.key)).toBe(false);
  });

  test("a fading topic with cards of its own is left to their schedule", async () => {
    const cwd = await temporaryProject("tui-review-fading");
    await flashcardsTopicArtifact(cwd, "derivative");
    const learner = await loadLearnerState(learnerStatePath(cwd));
    for (const topic of ["derivative", "entropy"]) recordTopicCoverage(learner, resolveTopic(topic), 0.45);
    for (const topic of learner.coveredTopics) topic.lastSeen = "2026-07-01T00:00:00.000Z";
    await saveLearnerState(learnerStatePath(cwd), learner);
    const dashboard = await loadTuiReviewDashboard(cwd, "2026-08-11T12:00:00.000Z");
    expect(dashboard.dueTopics.map((topic) => topic.slug).sort()).toEqual(["derivative", "entropy"]);
    expect(topicsWithoutCards(dashboard).map((topic) => topic.slug)).toEqual(["entropy"]);
  });

  test("cards rated in a lesson come back in the review, and a card that is in a deck keeps its one schedule", async () => {
    const cwd = await temporaryProject("tui-review-lesson");
    await flashcardsTopicArtifact(cwd, "derivative");
    const now = "2026-08-11T12:00:00.000Z";
    const inDeck = (await loadTuiReviewDashboard(cwd, now)).cards[0]!;
    const lessonOnly = { id: "c1", front: "What pulls\nthe tide?", back: "The Moon" };
    const due = await rateLessonCards(cwd, "Tides", [{ card: lessonOnly, rating: 2 }, { card: { id: "c2", front: inDeck.front, back: inDeck.back }, rating: 0 }], "lesson:1", now);
    expect([...due]).toEqual([["c1", "2026-08-12T12:00:00.000Z"], ["c2", "2026-08-11T12:10:00.000Z"]]);
    // The same rating, handed in again after an interruption, counts once.
    expect(await rateLessonCards(cwd, "Tides", [{ card: lessonOnly, rating: 2 }], "lesson:1", now)).toEqual(new Map([["c1", "2026-08-12T12:00:00.000Z"]]));

    const later = "2026-08-12T13:00:00.000Z";
    const { cards, dueCards } = await loadTuiReviewDashboard(cwd, later);
    expect(cards.filter((card) => card.front === inDeck.front)).toHaveLength(1);
    const card = dueCards.find((candidate) => candidate.front === lessonOnly.front)!;
    expect(card).toMatchObject({ topic: "Tides", back: "The Moon", srs: { repetitions: 1 } });
    // In the second lesson, and in the review, it goes on from there.
    expect((await rateTuiReviewCard(cwd, card, 2, later)).appliedIntervalDays).toBe(6);
    await rateLessonCards(cwd, "Tides", [{ card: lessonOnly, rating: 0 }], "lesson:2", later);
    expect((await loadTuiReviewDashboard(cwd, later)).cards.find((candidate) => candidate.key === card.key)!.srs).toMatchObject({ lapses: 1, repetitions: 0 });
  });

  test("a card rated in a lesson and saved in a deck later stands in the review once, where the lesson left it", async () => {
    const cwd = await temporaryProject("tui-review-later-deck");
    const now = "2026-08-11T12:00:00.000Z";
    await flashcardsTopicArtifact(cwd, "derivative");
    const inDeck = (await loadTuiReviewDashboard(cwd, now)).cards[0]!;
    await rm(join(cwd, ".keating"), { recursive: true });

    await rateLessonCards(cwd, "Calculus", [{ card: { id: "c1", front: inDeck.front, back: inDeck.back }, rating: 2 }], "lesson:1", now);
    await flashcardsTopicArtifact(cwd, "derivative");
    const twins = async (at: string) => (await loadTuiReviewDashboard(cwd, at)).cards.filter((card) => card.front === inDeck.front);
    expect(await twins(now)).toMatchObject([{ key: inDeck.key, srs: { repetitions: 1, dueAt: "2026-08-12T12:00:00.000Z" } }]);
    const later = "2026-08-12T13:00:00.000Z";
    await rateLessonCards(cwd, "Calculus", [{ card: { id: "c1", front: inDeck.front, back: inDeck.back }, rating: 2 }], "lesson:2", later);
    expect(await twins(later)).toMatchObject([{ key: inDeck.key, srs: { repetitions: 2, intervalDays: 6 } }]);
  });

  test("two terminals that save a rating at once both keep it", async () => {
    const cwd = await temporaryProject("tui-review-two");
    const card = (id: number) => ({ id: `c${id}`, front: `Front ${id}`, back: `Back ${id}` });
    await Promise.all(Array.from({ length: 12 }, (_, id) => rateLessonCards(cwd, "Tides", [{ card: card(id), rating: 2 }], `lesson:${id}`)));
    expect((await loadTuiReviewDashboard(cwd)).cards).toHaveLength(12);
  });

  test("surfaces a corrupt schedule without overwriting it", async () => {
    const cwd = await temporaryProject("tui-review-corrupt");
    await mkdir(stateDir(cwd), { recursive: true });
    const path = join(stateDir(cwd), "tui-review.json");
    await writeFile(path, "{not-json", "utf8");

    await expect(loadTuiReviewDashboard(cwd, "2026-08-11T12:00:00.000Z")).rejects.toThrow("contains invalid JSON");
    expect(await readFile(path, "utf8")).toBe("{not-json");
  });
});

describe("OpenTUI Settings", () => {
  test("maps real RPC settings while keeping code augmentation capability truthful", () => {
    const settings = tuiRuntimeSettings({
      model: { provider: "anthropic", id: "claude-sonnet-4-6" },
      thinkingLevel: "medium",
      autoRetryEnabled: true,
      autoCompactionEnabled: false,
      steeringMode: "one-at-a-time",
      followUpMode: "all",
    }, 7, ["keating-ui-action-v1"]);

    expect(settings).toEqual({
      model: "anthropic/claude-sonnet-4-6",
      thinking: "medium",
      autoRetry: true,
      autoCompaction: false,
      steeringMode: "one-at-a-time",
      followUpMode: "all",
      availableModels: 7,
      openUiReceiver: true,
      toolPolicy: OPEN_TUI_TOOL_POLICY,
      codeAugmentation: "handoff-required",
    });
    // Pi names the model it was started with even when nothing is connected.
    expect(tuiRuntimeSettings({ model: { provider: "openai", id: "gpt-x" } }, 0, []).model).toBe("model unavailable");
    const markdown = tuiSettingsMarkdown(settings);
    expect(markdown).toContain("Agent tools: **read, grep, find, ls**");
    expect(markdown).toContain("note_misconception");
    expect(markdown).toContain("command execution: **unavailable**");
    expect(markdown).toContain("source mutation: **unavailable**");
    expect(markdown).toContain("runs no commands and changes no code here");
    expect(markdown).toContain("`.keating/`");
  });
});
