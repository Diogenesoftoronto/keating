import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { spansWidth } from "../src/tui/chrome.js";
import {
  KEATING_RESOURCES,
  TOUR_GUTTER,
  hasOnboardingState,
  loadTuiOnboardingState,
  markTuiOnboardingSeen,
  navigateTuiOnboarding,
  resetTuiOnboarding,
  shouldShowTuiOnboarding,
  tourKeys,
  tourLayout,
  tourProgress,
  tourProse,
  tourText,
  tuiOnboardingActionForKey,
  tuiOnboardingPages,
} from "../src/tui/onboarding.js";
import { sacredWrapText } from "../src/tui/sacred.js";
import { TUI_COMMANDS } from "../src/tui/view-model.js";

describe("TUI keyboard-first onboarding", () => {
  test("covers Keating capabilities, auth, keys, files/tools, panels, extensions, and verified resources", () => {
    const pages = tuiOnboardingPages({ hasProvider: false });
    const text = pages.flatMap((page) => [page.title, ...page.body, ...(page.keys ?? []).flat()]).join("\n");
    expect(pages).toHaveLength(8);
    expect(text).toContain("local-first hyperteacher");
    expect(text).toContain("keating login");
    expect(text).toContain("five minutes");
    expect(text).toContain("directly from the model picker");
    expect(text).toContain("OpenAI Codex");
    expect(text).toContain("Ctrl+P");
    expect(text).toContain("@path/to/file");
    expect(text).toContain("/settings");
    expect(text).toContain("prompts, skills, extensions, tools, and packages");
    expect(text).toContain("Choose the display name");
    expect(text).toContain("built-in learner portrait");
    expect(text).toContain("keating profile --name=");
    expect(text).toContain("--image=./portrait.png");
    expect(text).toContain(KEATING_RESOURCES.home);
    expect(text).toContain(KEATING_RESOURCES.tutorial);
    expect(text).toContain(KEATING_RESOURCES.repository);
    expect(text).toContain(KEATING_RESOURCES.issues);
    expect(tuiOnboardingPages({ hasProvider: true })[1]?.body.join(" ")).toContain("configured provider is ready");
  });

  test("maps complete keyboard controls and transitions from the final page into the prompt", () => {
    expect(tuiOnboardingActionForKey({ name: "space" })).toBe("next");
    expect(tuiOnboardingActionForKey({ name: "enter" })).toBe("next");
    expect(tuiOnboardingActionForKey({ name: "left" })).toBe("back");
    expect(tuiOnboardingActionForKey({ name: "backspace" })).toBe("back");
    expect(tuiOnboardingActionForKey({ name: "s" })).toBe("skip");
    expect(tuiOnboardingActionForKey({ name: "escape" })).toBe("skip");
    expect(tuiOnboardingActionForKey({ name: "p", ctrl: true })).toBeNull();

    expect(navigateTuiOnboarding(0, "back", 8)).toEqual({ pageIndex: 0, outcome: "active" });
    expect(navigateTuiOnboarding(0, "next", 8)).toEqual({ pageIndex: 1, outcome: "active" });
    expect(navigateTuiOnboarding(7, "next", 8)).toEqual({ pageIndex: 7, outcome: "completed" });
    expect(navigateTuiOnboarding(3, "skip", 8)).toEqual({ pageIndex: 3, outcome: "skipped" });
    expect(TUI_COMMANDS).toContainEqual(expect.objectContaining({ id: "onboarding", label: "Replay onboarding" }));
  });

  test("persists completion owner-only and reset makes the tour eligible again", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "keating-onboarding-"));
    try {
      expect(await loadTuiOnboardingState(cwd)).toEqual({ schemaVersion: 1 });
      expect(shouldShowTuiOnboarding(await loadTuiOnboardingState(cwd), { hasSavedSession: false })).toBe(true);
      await markTuiOnboardingSeen(cwd, "3.9.0");
      expect(await hasOnboardingState(cwd)).toBe(true);
      const completed = await loadTuiOnboardingState(cwd);
      expect(completed).toMatchObject({ schemaVersion: 1, lastSeenVersion: "3.9.0", completedAt: expect.any(String) });
      expect(shouldShowTuiOnboarding(completed, { version: "3.9.0" })).toBe(false);
      if (process.platform !== "win32") {
        expect((await stat(join(cwd, ".keating", "state", "tui-onboarding.json"))).mode & 0o777).toBe(0o600);
      }
      await resetTuiOnboarding(cwd);
      expect(await hasOnboardingState(cwd)).toBe(false);
      expect(shouldShowTuiOnboarding(await loadTuiOnboardingState(cwd))).toBe(true);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("skips first-run onboarding for a saved session", () => {
    expect(shouldShowTuiOnboarding({ schemaVersion: 1 }, { hasSavedSession: true })).toBe(false);
    expect(shouldShowTuiOnboarding({ schemaVersion: 1, completedAt: "now" })).toBe(false);
  });
});

describe("tour pages", () => {
  const pages = tuiOnboardingPages({ hasProvider: false });

  test("stand still from page to page and fit the terminals the tour can be read on", () => {
    for (const [columns, height] of [[116, 38], [100, 40], [76, 24], [60, 30], [56, 24], [100, 14], [80, 12]] as const) {
      const layout = tourLayout({ columns, height }, pages);
      expect(layout.readable).toBe(true);
      expect(layout.rows + layout.foot).toBeLessThanOrEqual(height);
      for (const page of pages) {
        const text = tourText(page, layout.tight ? layout.text : null).map((span) => span.text).join("");
        const words = sacredWrapText(page.title, layout.text).length + sacredWrapText(text, layout.text).length;
        // The counter above, a blank row under the title, and the mark on top of both where it is not beside them.
        const above = (layout.tight ? 0 : 1) + (layout.beside || layout.mark === 0 ? 0 : layout.mark + 1);
        expect(words + 1 + above).toBeLessThanOrEqual(layout.rows);
      }
    }
    // Beside the text where there is width for both, above it where there is height, gone before the words are.
    expect(tourLayout({ columns: 116, height: 38 }, pages)).toMatchObject({ beside: true, mark: 11 });
    expect(tourLayout({ columns: 60, height: 30 }, pages)).toMatchObject({ beside: false });
    expect(tourLayout({ columns: 60, height: 30 }, pages).mark).toBeGreaterThan(0);
    expect(tourLayout({ columns: 56, height: 22 }, pages).mark).toBe(0);
    // Where rows are scarce the lines run longer, and the space around the bar goes last.
    expect(tourLayout({ columns: 100, height: 14 }, pages)).toMatchObject({ tight: true, mark: 0, text: 92, foot: 4 });
    expect(tourLayout({ columns: 80, height: 12 }, pages)).toMatchObject({ tight: true, foot: 2 });
    expect(tourLayout({ columns: 40, height: 12 }, pages)).toMatchObject({ readable: false, mark: 0 });
  });

  test("print code without its backticks and pick out keys and addresses", () => {
    expect(tourProse("Press Ctrl+P, or `keating login` at https://keating.help now.")).toEqual([
      { text: "Press ", ink: "text" },
      { text: "Ctrl+P", ink: "accent" },
      { text: ", or ", ink: "text" },
      { text: "keating login", ink: "info" },
      { text: " at ", ink: "text" },
      { text: "https://keating.help", ink: "info" },
      { text: " now.", ink: "text" },
    ]);
  });

  test("count themselves off below the text and say what the keys do", () => {
    for (const width of [24, 44, 58, 84]) {
      const bar = tourProgress(2, pages.length, width, "unicode");
      expect(bar).toHaveLength(pages.length);
      expect(bar.map((span) => span.ink)).toEqual(["accent", "accent", "accent", "border", "border", "border", "border", "border"]);
      expect(spansWidth(bar)).toBeLessThanOrEqual(width + 1);
    }
    expect(tourProgress(0, 2, 20, "ascii").map((span) => span.text)).toEqual(["===== ", "----- "]);
    expect(tourKeys(0, 8)).toBe("Space next · Esc skip");
    expect(tourKeys(3, 8)).toBe("Space next · ← back · Esc skip");
    expect(tourKeys(7, 8)).toBe("Space name and portrait · ← back · Esc start asking");
    expect(TOUR_GUTTER).toBeGreaterThan(0);
  });
});
