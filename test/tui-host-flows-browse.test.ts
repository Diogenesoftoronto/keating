import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { flashcardsDir, learnerStatePath, plansDir } from "../src/core/paths.js";
import { showCourses } from "../src/tui/host/flows/courses.js";
import { showLibrary } from "../src/tui/host/flows/library.js";
import { showReview } from "../src/tui/host/flows/review.js";
import { showSessions } from "../src/tui/host/flows/sessions.js";
import { showShareSession } from "../src/tui/host/flows/share.js";
import { dayKey, daysAgo } from "../src/tui/home.js";
import { shareOrigin } from "../src/tui/share.js";
import type { TuiSessionInfo } from "../src/tui/session-browser.js";
import { SESSION_ACTIONS } from "../src/tui/session-browser.js";
import { choose, createFlowHarness, type FlowHarness } from "./tui-host-harness.js";

let harness: FlowHarness | undefined;
afterEach(async () => { await harness?.destroy(); harness = undefined; });

const session = (name: string, minutesAgo: number, extra: Partial<TuiSessionInfo> = {}): TuiSessionInfo => ({
  path: `/sessions/${name}.jsonl`,
  id: name,
  name,
  created: new Date(Date.now() - (minutesAgo + 5) * 60_000),
  modified: new Date(Date.now() - minutesAgo * 60_000),
  messageCount: 4,
  firstMessage: `first message of ${name}`,
  ...extra,
});

describe("showSessions", () => {
  const sessions = [session("older", 30), session("newer", 5)];

  test("lists sessions newest first and offers the session actions", async () => {
    harness = await createFlowHarness({ listSessions: async () => sessions });
    harness.script(choose("newer"), undefined);
    await showSessions(harness.ctx);
    const [list, actions] = harness.dialogs;
    expect(list!.title).toBe("Sessions · newest first");
    expect(list!.kind === "select" && list.options[0]).toContain("newer");
    expect(list!.kind === "select" && [...list.presentation.rows!.values()]).toEqual([
      { label: "newer", detail: "4 messages", hint: "5m", current: false },
      { label: "older", detail: "4 messages", hint: "30m", current: false },
    ]);
    expect(actions!.title).toBe("Session\nnewer");
    expect(actions!.kind === "select" && actions.options).toEqual([...SESSION_ACTIONS]);
    expect(harness.calls.controller.filter(([name]) => name === "resumeSession")).toEqual([]);
  });

  test("Resume session resumes the chosen path and refreshes the sidebar", async () => {
    harness = await createFlowHarness({ listSessions: async () => sessions });
    harness.script(choose("older"), choose("Resume session"));
    await showSessions(harness.ctx);
    expect(harness.calls.controller).toContainEqual(["resumeSession", "/sessions/older.jsonl"]);
    expect(harness.calls.sidebar).toEqual(["refreshSessions"]);
  });

  test("Resume and rename prefills the current name and renames the resumed session", async () => {
    harness = await createFlowHarness({ listSessions: async () => sessions });
    harness.script(choose("older"), choose("Resume and rename"), "Renamed");
    await showSessions(harness.ctx);
    const rename = harness.dialogs[2]!;
    expect(rename.kind === "text" && rename.title).toBe("Rename active session");
    expect(rename.kind === "text" && rename.prefill).toBe("older");
    expect(harness.calls.controller).toContainEqual(["renameCurrentSession", "Renamed"]);
  });

  test("a refused resume skips the rename dialog", async () => {
    harness = await createFlowHarness({ listSessions: async () => sessions, controller: { resumeSession: async () => false } });
    harness.script(choose("older"), choose("Resume and rename"));
    await showSessions(harness.ctx);
    expect(harness.dialogs).toHaveLength(2);
    expect(harness.calls.sidebar).toEqual([]);
  });

  test("Fork whole current branch clones after resuming", async () => {
    harness = await createFlowHarness({ listSessions: async () => sessions });
    harness.script(choose("older"), choose("Fork whole current branch"));
    await showSessions(harness.ctx);
    expect(harness.calls.controller.map(([name]) => name)).toEqual(["getCurrentSessionPath", "resumeSession", "cloneCurrentSession"]);
  });

  test("Fork from an earlier turn lists turns and forks from the chosen entry", async () => {
    harness = await createFlowHarness({
      listSessions: async () => sessions,
      controller: { forkMessages: async () => [{ entryId: "e1", text: "first turn" }, { entryId: "e2", text: "second turn" }] },
    });
    harness.script(choose("older"), choose("Fork from an earlier turn"), choose("second turn"));
    await showSessions(harness.ctx);
    expect(harness.dialogs[2]!.title).toBe("Fork from an earlier turn · the original stays saved");
    expect(harness.calls.controller).toContainEqual(["forkFromMessage", "e2"]);
  });

  test("an empty project explains instead of opening a dialog", async () => {
    harness = await createFlowHarness();
    await showSessions(harness.ctx);
    expect(harness.dialogs).toEqual([]);
    expect(harness.entryTitles()).toEqual(["No saved sessions"]);
  });

  test("refuses while a response streams, and reports listing failures", async () => {
    harness = await createFlowHarness({ listSessions: async () => { throw new Error("disk"); } });
    await showSessions(harness.ctx);
    expect(harness.entryTitles()).toEqual(["Could not load sessions"]);
    harness.state.busy = true;
    await showSessions(harness.ctx);
    expect(harness.entryTitles().at(-1)).toBe("Sessions unavailable while responding");
  });
});

describe("showShareSession", () => {
  test("declining the confirmation publishes nothing", async () => {
    harness = await createFlowHarness();
    harness.script(choose("Keep it here"));
    await showShareSession(harness.ctx);
    expect(harness.dialogs[0]!.title).toBe("Publish a read-only session?");
    // It says where the words would go before anyone agrees, and Enter pressed twice agrees to nothing.
    const [asked] = harness.dialogs;
    if (asked!.kind !== "select") throw new Error("expected a list");
    expect(asked!.presentation.message).toContain(`goes to ${new URL(shareOrigin()).host}`);
    expect(asked!.options).toEqual(["Keep it here", "Publish it"]);
    expect(harness.calls.client.map(([name]) => name)).not.toContain("getMessages");
  });

  test("a failed publish is reported and leaves the composer untouched", async () => {
    harness = await createFlowHarness({ client: { getMessages: async () => { throw new Error("offline"); } } });
    harness.script(choose("Publish it"));
    await showShareSession(harness.ctx);
    expect(harness.entryTitles()).toContain("Session was not shared");
    expect(harness.composer.value).toBe("");
  });
});

describe("showReview", () => {
  const deck = async (cwd: string, ...cards: [front: string, back: string][]) => {
    await mkdir(flashcardsDir(cwd), { recursive: true });
    await writeFile(join(flashcardsDir(cwd), "bio.md"), [
      "# Flash Cards: Biology", "",
      ...cards.flatMap(([front, back], index) => [`## c${index + 1} [easy]`, `**Front:** ${front}`, "", `**Back:** ${back}`, ""]),
    ].join("\n"));
  };

  test("with nothing saved it says so, and leaves the home screen to say it", async () => {
    harness = await createFlowHarness();
    await showReview(harness.ctx);
    expect(harness.dialogs).toEqual([]);
    expect(harness.entryTitles()).toEqual(["Nothing due"]);
    expect(harness.ctx.view.atHome()).toBe(true);
    // The line that was printed for the learner to read is still there once the flow is over.
    expect(harness.status()).toContain("Nothing due · No card is saved");
    harness.ctx.view.moveHomeSelection(1);
    expect(harness.status()).toBe(harness.ctx.view.idleStatus());
  });

  test("due cards follow one another: question, then answer with what each rating means, then the next", async () => {
    harness = await createFlowHarness();
    await deck(harness.cwd, ["What is ATP?", "The cell's energy currency."], ["Where is it made?", "Mostly in the mitochondria."]);
    harness.script(choose("What is ATP?"), "Reveal answer", choose("Good"), "Reveal answer", choose("Again"));
    await showReview(harness.ctx);
    const [queue, question, answer, second, secondAnswer] = harness.dialogs;
    expect(queue!.title).toBe("Review · 2 cards due, longest overdue first");
    expect(question!.title).toBe("Card 1 of 2\nWhat is ATP?");
    expect(question!.kind === "select" && question.options).toEqual(["Reveal answer", "Stop here"]);
    expect(answer!.title).toBe("Card 1 of 2\nWhat is ATP?");
    if (answer!.kind !== "select" || secondAnswer!.kind !== "select") throw new Error("expected lists");
    expect(answer!.presentation.message).toBe("The cell's energy currency.");
    expect(answer!.presentation.selected).toBe("2 · Good");
    expect(answer!.options).toEqual(["0 · Again", "1 · Hard", "2 · Good", "3 · Easy", "Stop here"]);
    // Every rating says when it would bring the card back, and the lapse comes back first.
    const hints = [...answer!.presentation.rows!.values()].map((row) => row.hint!);
    expect(hints).toHaveLength(4);
    expect(hints.every((hint) => /^in /.test(hint))).toBe(true);
    expect(second!.title).toBe("Card 2 of 2\nWhere is it made?");
    expect(harness.entryTitles()).toEqual(["Review recorded"]);
    expect(harness.entries()[0]!.body).toMatch(/^2 cards · 1 again, 1 good · next one in /);
    expect(harness.ctx.view.atHome()).toBe(true);
    // Half of them had gone; that is recorded, and nothing is made of it.
    expect(harness.parts.celebration.playing).toBe(false);
  });

  test("a card's formulas are set, in the queue as on its two sides", async () => {
    harness = await createFlowHarness();
    await deck(harness.cwd, ["What is $\\frac{d}{dx} x^2$?", "It is $2x$, **not** $x$."]);
    harness.script(choose("What is (d/dx) x²?"), "Reveal answer", "Stop here");
    await showReview(harness.ctx);
    const [, question, answer] = harness.dialogs;
    expect(question!.title).toBe("Card 1 of 1\nWhat is (d/dx) x²?");
    if (answer!.kind !== "select") throw new Error("expected a list");
    expect(answer!.presentation.message).toBe("It is 2x, not x.");
  });

  test("starting further down comes back to the cards above, and stopping keeps what was rated", async () => {
    harness = await createFlowHarness();
    await deck(harness.cwd, ["One?", "1"], ["Two?", "2"], ["Three?", "3"]);
    harness.script(choose("Two?"), "Reveal answer", choose("Easy"), "Reveal answer", "Stop here");
    await showReview(harness.ctx);
    expect(harness.dialogs.map((call) => call.title.split("\n")[1]).filter(Boolean)).toEqual(["Two?", "Two?", "Three?", "Three?"]);
    expect(harness.entries()[0]!.body).toMatch(/^1 of 3 cards · 1 easy · next one in /);

    // The rated card is out of the queue; stopping before any rating records nothing.
    harness.script(choose("One?"), "Stop here");
    await showReview(harness.ctx);
    expect(harness.dialogs.at(-2)!.title).toBe("Review · 2 cards due, longest overdue first");
    expect(harness.entryTitles()).toEqual(["Review recorded"]);
    // Part of the queue is not a round, however well it went.
    expect(harness.parts.celebration.playing).toBe(false);
  });

  test("once a topic's cards are done it is not offered again as fading", async () => {
    harness = await createFlowHarness();
    await deck(harness.cwd, ["What is ATP?", "The cell's energy currency."]);
    await mkdir(join(learnerStatePath(harness.cwd), ".."), { recursive: true });
    await writeFile(learnerStatePath(harness.cwd), JSON.stringify({ coveredTopics: [
      { slug: "bio", domain: "science", lastSeen: "2026-01-01T00:00:00.000Z", masteryEstimate: 0.4, sessionCount: 1 },
    ] }));
    harness.script(choose("What is ATP?"), "Reveal answer", choose("Good"));
    await showReview(harness.ctx);
    await showReview(harness.ctx);
    expect(harness.entryTitles()).toEqual(["Review recorded", "Nothing due"]);
    expect(harness.entries()[1]!.body).toMatch(/^The next of 1 card comes back in /);
  });

  test("a round that came back is worth a moment on the composer's frame", async () => {
    harness = await createFlowHarness();
    await deck(harness.cwd, ["One?", "1"], ["Two?", "2"]);
    harness.script(choose("One?"), "Reveal answer", choose("Easy"), "Reveal answer", choose("Hard"));
    await showReview(harness.ctx);
    await harness.setup.renderOnce();
    expect(harness.setup.captureCharFrame()).toContain("Review done · 2 of 2 came back");
  });

  test("the first cards of a day make it a day of study, however many they are", async () => {
    const today = dayKey(new Date());
    const review = async (...steps: Parameters<FlowHarness["script"]>) => {
      await harness?.destroy();
      harness = await createFlowHarness();
      await deck(harness.cwd, ["One?", "1"], ["Two?", "2"]);
      harness.state.studied = new Set([dayKey(daysAgo(new Date(), 1))]);
      harness.script(choose("One?"), "Reveal answer", choose("Easy"), "Reveal answer", ...steps);
      await showReview(harness.ctx);
      expect(harness.state.studied).toContain(today);
      await harness.setup.renderOnce();
      return harness.setup.captureCharFrame();
    };
    expect(await review("Stop here")).toMatch(/─ 2 days running ─/);
    expect(await review(choose("Good"))).toContain("Review done · 2 of 2 came back · 2 days running");
  });

  test("refuses while busy", async () => {
    harness = await createFlowHarness();
    harness.state.busy = true;
    await showReview(harness.ctx);
    expect(harness.entryTitles()).toEqual(["Review unavailable while responding"]);
  });
});

describe("showLibrary", () => {
  test("an empty library says so", async () => {
    harness = await createFlowHarness();
    await showLibrary(harness.ctx);
    expect(harness.entryTitles()).toEqual(["Library is empty"]);
  });

  test("Copy path puts the artifact path in the composer; Open preview renders it", async () => {
    harness = await createFlowHarness();
    await mkdir(plansDir(harness.cwd), { recursive: true });
    await writeFile(join(plansDir(harness.cwd), "lesson.md"), "# Lesson plan\n\nBody");
    harness.script(choose("lesson"), choose("Copy path"));
    await showLibrary(harness.ctx);
    const actions = harness.dialogs[1]!;
    expect(actions.kind === "select" && actions.options).toEqual([
      "Open preview", "Copy path to composer", "Export copy", "Move to recoverable trash",
    ]);
    expect(harness.composer.value).toContain("lesson.md");
    expect(harness.entryTitles()).toContain("Artifact path prepared");

    harness.script(choose("lesson"), choose("Open preview"));
    await showLibrary(harness.ctx);
    expect(harness.entries().at(-1)!.body).toContain("Lesson plan");
  });

  test("artifacts stand on shelves, the one with the newest first, and the newest first on each", async () => {
    harness = await createFlowHarness();
    const put = async (directory: string, name: string, minutesAgo: number) => {
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, name), "x");
      const when = new Date(Date.now() - minutesAgo * 60_000);
      await utimes(join(directory, name), when, when);
    };
    await put(plansDir(harness.cwd), "old.md", 90);
    await put(flashcardsDir(harness.cwd), "bio.md", 60);
    await put(plansDir(harness.cwd), "new.md", 5);
    harness.script(undefined);
    await showLibrary(harness.ctx);
    const list = harness.dialogs[0]!;
    expect(list.kind === "select" && [...list.presentation.rows!.values()].map(({ group, label, detail, hint }) => [group, label, detail, hint])).toEqual([
      ["Plans", "new.md", "1KB", "5m"], ["Plans", "old.md", "1KB", "1h"], ["Flashcards", "bio.md", "1KB", "1h"],
    ]);
  });

  test("declining the trash confirmation, which opens on keeping it, keeps the artifact", async () => {
    harness = await createFlowHarness();
    await mkdir(plansDir(harness.cwd), { recursive: true });
    await writeFile(join(plansDir(harness.cwd), "keep.md"), "keep");
    harness.script(choose("keep"), choose("Move to recoverable trash"), choose("Keep it"));
    await showLibrary(harness.ctx);
    const confirm = harness.dialogs[2]!;
    expect(confirm.title).toBe("Move artifact to trash?");
    expect(confirm.kind === "select" && confirm.options).toEqual(["Keep it", "Move it to the trash"]);
    expect(harness.entryTitles()).not.toContain("Artifact moved to trash");
  });
});

describe("showCourses", () => {
  test("no courses points at the local snapshot folder", async () => {
    harness = await createFlowHarness();
    await showCourses(harness.ctx);
    expect(harness.entryTitles()).toEqual(["No courses available"]);
  });

  test("Start lesson in composer writes the lesson prompt and shows the course", async () => {
    harness = await createFlowHarness();
    await mkdir(join(harness.cwd, ".keating", "courses"), { recursive: true });
    await writeFile(join(harness.cwd, ".keating", "courses", "algebra.json"), JSON.stringify({
      id: "alg", title: "Algebra",
      modules: [{ id: "m1", title: "Basics", lessons: [{ id: "l1", title: "Variables", summary: "x is unknown" }] }],
    }));
    harness.script(choose("Algebra"), choose("Variables"), choose("Start lesson in composer"));
    await showCourses(harness.ctx);
    expect(harness.dialogs.map((call) => call.title)).toEqual(["Courses", "Algebra · choose a lesson", "Lesson\nVariables"]);
    const [, lessons, lesson] = harness.dialogs;
    expect(lessons!.kind === "select" && [...lessons.presentation.rows!.values()].map(({ group, label }) => [group, label])).toEqual([
      ["Basics", "Variables"], ["Course", "Show the outline"],
    ]);
    expect(lesson!.kind === "select" && lesson.presentation.message).toBe("x is unknown");
    expect(harness.composer.value).toContain("Variables");
    // Looking at a course leaves nothing behind; its outline is there for the asking.
    expect(harness.entryTitles()).toEqual(["Lesson prepared"]);
    harness.script(choose("Algebra"), choose("outline"));
    await showCourses(harness.ctx);
    expect(harness.entries().at(-1)).toMatchObject({ kind: "artifact", title: "Algebra" });
  });
});
