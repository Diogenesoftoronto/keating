import { afterEach, describe, expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { TourScreen } from "../src/tui/host/tour-screen.js";
import { createTuiTheme } from "../src/tui/host/theme.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { tuiOnboardingPages } from "../src/tui/onboarding.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import { HandClock } from "./tui-hand-clock.js";

const PAGES = tuiOnboardingPages({ hasProvider: true });
const destroy: Array<() => void> = [];
afterEach(() => { while (destroy.length > 0) destroy.pop()!(); });

async function mountTour({ width = 120, height = 40, env = {}, moving = true }: {
  width?: number; height?: number; env?: Record<string, string>; moving?: boolean;
} = {}) {
  const setup = await createTestRenderer({ width, height, exitOnCtrlC: false });
  destroy.push(() => setup.renderer.destroy());
  const clock = new HandClock();
  const theme = createTuiTheme(createTuiPresentationProfile({ TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_CA.UTF-8", ...env }));
  const tour = new TourScreen(setup.renderer, { theme, motion: new MotionScheduler({ moving, clock }) });
  setup.renderer.root.add(tour.root);
  return {
    tour, clock,
    show: (index: number) => tour.show(PAGES, index, { columns: width, height }),
    screen: async () => { await setup.renderOnce(); return setup.captureCharFrame().split("\n").map((line) => line.trimEnd()); },
  };
}

/** The rows the mark fills, without the words beside it. */
const markOf = (lines: readonly string[]) => lines.map((line) => line.replace(/[^\u2800-\u28ff ]/g, " ").trimEnd()).join("\n").trim();

describe("tour screen", () => {
  test("its first page is laid out whole in the first frame, and nothing but the words moves on the next", async () => {
    const { show, screen } = await mountTour({ moving: false });
    const foot = (lines: readonly string[]) => lines.findIndex((line) => line.includes("━"));
    show(0);
    const first = await screen();
    expect(first.join("\n")).toContain("1 of 8");
    expect(first[foot(first)]!.trim()).toBe(`━━━━━ ${"───── ".repeat(7)}`.trim());
    expect(first.join("\n")).toContain("Space next   Esc skip");
    show(2);
    const third = await screen();
    expect(third[foot(third)]!.trim()).toBe(`${"━━━━━ ".repeat(3)}${"───── ".repeat(5)}`.trim());
    expect(foot(third)).toBe(foot(first));
    expect(third.findIndex((line) => line.includes("3 of 8"))).toBe(first.findIndex((line) => line.includes("1 of 8")));
  });

  test.each([["Unicode", {}, "━━━"], ["ASCII", { KEATING_ASCII: "1" }, "==="]] as const)("every page of it can be read at 80 by 24 in %s, with a blank row above the bar", async (_, env, read) => {
    const { show, screen } = await mountTour({ width: 80, height: 24, moving: false, env });
    for (const [index, page] of PAGES.entries()) {
      show(index);
      const lines = await screen();
      expect(lines.join("\n")).toContain(page.title);
      const bar = lines.findIndex((line) => line.includes(read));
      expect(lines[bar - 1]).toBe("");
      for (const [key, does] of page.keys ?? []) expect(lines.some((line) => line.includes(key) && line.endsWith(does))).toBe(true);
      // Code, flags and addresses are never broken across lines.
      for (const [, code] of page.body.join(" ").matchAll(/`([^` ]+)`/g)) expect(lines.join("\n")).toContain(code!);
    }
  });

  test("a terminal panel of a dozen rows has every page whole, with the keys side by side", async () => {
    for (const [width, height] of [[100, 14], [80, 12]] as const) {
      const { show, screen } = await mountTour({ width, height, moving: false });
      for (const [index, page] of PAGES.entries()) {
        show(index);
        const lines = (await screen()).map((line) => line.trim());
        expect(lines).toContain(page.title);
        // From the first word to the last, and the keys of the tour in the last row that is used.
        expect(lines.join(" ").replace(/\s+/g, " ")).toContain(page.body.at(-1)!.replaceAll("`", ""));
        expect(lines.filter(Boolean).at(-1)).toMatch(/^Space /);
        for (const [key, does] of page.keys ?? []) expect(lines.some((line) => line.includes(`${key.padEnd(8)}${does}`))).toBe(true);
      }
      show(2);
      expect((await screen()).some((line) => line.includes("send what you wrote") && line.includes("show or hide the side panel"))).toBe(true);
    }
  });

  test("at 60 columns the last page still names every way on", async () => {
    const { show, screen } = await mountTour({ width: 60, height: 24, moving: false });
    show(PAGES.length - 1);
    expect((await screen()).join("\n")).toContain("Space name and portrait   ← back   Esc start asking");
  });

  test("the mark swings to a new angle with every page, stands square on the last, and then keeps no timer", async () => {
    const { tour, show, screen, clock } = await mountTour();
    show(0);
    const first = markOf(await screen());
    expect(clock.timers).toBe(0);
    show(1);
    expect(clock.timers).toBeGreaterThan(0);
    clock.advance(400);
    const between = markOf(await screen());
    clock.advance(2_000);
    const second = markOf(await screen());
    expect(new Set([first, between, second]).size).toBe(3);
    expect(clock.timers).toBe(0);
    show(PAGES.length - 1);
    clock.advance(2_000);
    const last = markOf(await screen());
    // Put away in the middle of a swing it stops there, and starts over the next time.
    show(0);
    clock.advance(200);
    tour.hide();
    expect(clock.timers).toBe(0);
    show(0);
    expect(markOf(await screen())).toBe(first);
    expect(last).not.toBe(first);
  });

  test("speaks ASCII, and says so when the window is too small to read in", async () => {
    const ascii = await mountTour({ env: { KEATING_ASCII: "1" }, moving: false });
    ascii.show(0);
    const lines = (await ascii.screen()).join("\n");
    expect(lines).toMatch(/^[\x20-\x7e\n]*$/);
    expect(lines).toContain("===== -----");
    const tiny = await mountTour({ width: 30, height: 8, moving: false });
    tiny.show(0);
    expect((await tiny.screen()).map((line) => line.trim()).filter(Boolean)).toEqual([
      "Make the window a little", "larger to read this page.", "━━ ── ── ── ── ── ── ──", "Space next   Esc skip",
    ]);
  });
});
