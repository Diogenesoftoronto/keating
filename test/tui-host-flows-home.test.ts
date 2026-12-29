import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { flashcardsDir, learnerStatePath } from "../src/core/paths.js";
import { runCommandAndRefocus } from "../src/tui/host/flows/commands.js";
import { refreshHome, runHomeAction, studiedDays } from "../src/tui/host/flows/home.js";
import { dayKey } from "../src/tui/home.js";
import { initialSrsState } from "../src/tui/learner-contracts.js";
import type { TuiSessionInfo } from "../src/tui/session-browser.js";
import { TUI_COMMANDS } from "../src/tui/view-model.js";
import { choose, createFlowHarness, type FlowHarness } from "./tui-host-harness.js";

const NOW = new Date(2026, 6, 15, 9, 30);
const at = (daysAgo: number) => new Date(2026, 6, 15 - daysAgo, 20);
const saved = (id: string, daysAgo: number, overrides: Partial<TuiSessionInfo> = {}): TuiSessionInfo => ({
  id, path: `/sessions/${id}.jsonl`, name: id, created: at(daysAgo + 1), modified: at(daysAgo), messageCount: 4, firstMessage: "Why?", ...overrides,
}) as TuiSessionInfo;

let harness: FlowHarness | undefined;
afterEach(async () => { await harness?.destroy(); harness = undefined; });

/** What the home screen offers, as it is printed. */
async function offered(): Promise<string> {
  await harness!.setup.renderOnce();
  return harness!.setup.captureCharFrame();
}

async function deck(cwd: string): Promise<void> {
  await mkdir(flashcardsDir(cwd), { recursive: true });
  await writeFile(join(flashcardsDir(cwd), "bio.md"), "# Flash Cards: Biology\n\n## c1 [easy]\n**Front:** What is ATP?\n\n**Back:** The cell's energy currency.\n");
}

describe("days of study", () => {
  test("are the days something was said, answered or recalled; an empty session is not one, nor is a card that was never turned", () => {
    const card = (lastReviewedAt: string | null) => ({ srs: { ...initialSrsState(at(6).toISOString()), lastReviewedAt } });
    const days = studiedDays(
      [saved("talk", 1), saved("opened", 5, { messageCount: 0 })],
      [{ timestamp: at(3).toISOString() }, { timestamp: "nonsense" }],
      [card(at(4).toISOString()), card(null)],
    );
    expect([...days].sort()).toEqual([at(4), at(3), at(2), at(1)].map(dayKey));
  });
});

describe("refreshHome", () => {
  test("offers what is on disk, newest first, without the session that is already open", async () => {
    harness = await createFlowHarness({ listSessions: async () => [saved("Sonnets", 3), saved("Limits", 1), saved("current", 0), saved("Blank", 0, { messageCount: 0 })] });
    await deck(harness.cwd);
    await refreshHome(harness.ctx, NOW);
    const screen = await offered();
    expect(screen.indexOf("Limits")).toBeGreaterThan(0);
    expect(screen.indexOf("Sonnets")).toBeGreaterThan(screen.indexOf("Limits"));
    expect(screen).toMatch(/1 card due\s+Biology/);
    expect(screen).not.toContain("current");
    expect(screen).not.toContain("Blank");
    expect(harness.state.studied).toEqual(new Set([0, 1, 2, 3, 4].map((daysAgo) => dayKey(at(daysAgo)))));
  });

  test("a source that cannot be read costs the learner only what was in it", async () => {
    harness = await createFlowHarness({ listSessions: async () => { throw new Error("no such directory"); } });
    await deck(harness.cwd);
    await mkdir(join(learnerStatePath(harness.cwd), ".."), { recursive: true });
    await writeFile(learnerStatePath(harness.cwd), "{ not json");
    await refreshHome(harness.ctx, NOW);
    expect(await offered()).toContain("Start");
    expect(harness.state.studied).not.toBeNull();
  });
});

describe("the hint line", () => {
  test("drops the home screen's keys when something takes its place, and gets them back with it", async () => {
    harness = await createFlowHarness();
    const { view } = harness.ctx;
    const summary = { id: "summary", kind: "notice", title: "Session diagnostics", body: "- one thing\n- another" } as const;
    expect(harness.status()).toContain("↑/↓ choose");
    view.appendEntry(summary);
    expect(view.atHome()).toBe(false);
    expect(harness.status()).not.toContain("↑/↓ choose");
    expect(harness.status()).toContain(":n new");
    harness.state.entries.length = 0;
    view.renderTranscript();
    expect(harness.status()).toContain("↑/↓ choose");
    // Whatever else is being said is left to be read.
    view.status.content = "Opening that session…";
    view.appendEntry(summary);
    expect(harness.status()).toBe("Opening that session…");
  });
});

describe("the home screen's rows", () => {
  test("a question goes into the composer for the learner to send or change", async () => {
    harness = await createFlowHarness();
    await runHomeAction(harness.ctx, { kind: "ask", question: "Why does ice float?" });
    expect(harness.composer.value).toBe("Why does ice float?");
    expect(harness.calls.client).toEqual([]);
    expect(harness.status()).toContain("↵ asks it");
  });

  test("a session is opened and the side panel told; one that will not open leaves the panel alone", async () => {
    harness = await createFlowHarness();
    await runHomeAction(harness.ctx, { kind: "resume", path: "/sessions/Limits.jsonl" });
    expect(harness.calls.controller).toContainEqual(["resumeSession", "/sessions/Limits.jsonl"]);
    expect(harness.calls.sidebar).toEqual(["refreshSessions"]);
    await harness.destroy();
    harness = await createFlowHarness({ controller: { resumeSession: async () => false } });
    await runHomeAction(harness.ctx, { kind: "resume", path: "/sessions/Limits.jsonl" });
    expect(harness.calls.sidebar).toEqual([]);
  });

  test("the rest open where their commands do", async () => {
    harness = await createFlowHarness();
    await runHomeAction(harness.ctx, { kind: "review" });
    expect(harness.entryTitles()).toEqual(["Nothing due"]);
    await runHomeAction(harness.ctx, { kind: "courses" });
    expect(harness.entryTitles()).toHaveLength(2);
  });

  test("are looked at again once a command has run, so nothing done is still offered", async () => {
    harness = await createFlowHarness();
    await deck(harness.cwd);
    let refreshes: Promise<void> = Promise.resolve();
    harness.parts.home.onStale = () => { refreshes = refreshHome(harness!.ctx); };
    await refreshHome(harness.ctx);
    expect(await offered()).toContain("1 card due");
    harness.script(choose("What is ATP?"), "Reveal answer", choose("Easy"));
    await runCommandAndRefocus(harness.ctx, TUI_COMMANDS.find((command) => command.id === "review")!);
    await refreshes;
    expect(await offered()).not.toContain("card due");
    // The card is enough to make today a day of study.
    expect(harness.state.studied).toContain(dayKey(new Date()));
    // The whole round came back.
    expect(harness.parts.celebration.playing).toBe(true);
  });
});
