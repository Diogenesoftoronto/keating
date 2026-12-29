import { describe, expect, test } from "bun:test";
import { dayKey, homeLayout, homeRows, openersFor, studyRun, weekSpans, NO_HOME_FACTS, type HomeFacts } from "../src/tui/home.js";
import { tuiPage } from "../src/tui/page.js";

const NOW = new Date(2026, 6, 15, 9, 30);
const day = (offset: number) => dayKey(new Date(2026, 6, 15 - offset, 20));
const facts = (overrides: Partial<HomeFacts> = {}): HomeFacts => ({ ...NO_HOME_FACTS, now: NOW, hasModel: true, ...overrides });
const session = (title: string, hoursAgo: number) => ({ path: `/s/${title}.jsonl`, title, modified: new Date(NOW.getTime() - (hoursAgo * 3_600_000)) });
const FULL = facts({
  sessions: [session("Limits", 2), session("Entropy", 26), session("Sonnets", 80), session("Old", 900)],
  dueCards: 3, dueTopics: ["limits", "entropy", "sonnets"], courses: ["Calculus"], studied: new Set([day(0), day(1), day(3)]),
});

describe("home rows", () => {
  test("a new learner is offered questions, and a model first when there is none", () => {
    const rows = homeRows(facts(), 8);
    expect(rows.map((row) => row.group)).toEqual(["Start", "Start", "Start"]);
    expect(rows[0]!.action).toEqual({ kind: "ask", question: rows[0]!.label });
    expect(homeRows(facts({ hasModel: false }), 8)[0]).toMatchObject({ group: "First", action: { kind: "connect" } });
    // Until the tutor has said so, a missing model is not announced.
    expect(homeRows(facts({ hasModel: null }), 8)[0]!.group).toBe("Start");
  });

  test("reads from what was left open to what could begin, and only offers what exists", () => {
    const rows = homeRows(FULL, 20);
    expect(rows.map((row) => row.group)).toEqual(["Continue", "Continue", "Continue", "Review", "Courses", "Start", "Start", "Start"]);
    expect(rows[0]).toMatchObject({ label: "Limits", hint: "2h", action: { kind: "resume", path: "/s/Limits.jsonl" } });
    expect(rows[3]).toMatchObject({ label: "3 cards due", detail: "limits, entropy and 1 more", action: { kind: "review" } });
    expect(homeRows(facts({ dueTopics: ["entropy"] }), 8)[0]).toMatchObject({ group: "Revisit", action: { kind: "ask" } });
  });

  test("keeps one of everything before a second of anything", () => {
    expect(homeRows(FULL, 1).map((row) => row.group)).toEqual(["Continue"]);
    expect(homeRows(FULL, 4).map((row) => row.group)).toEqual(["Continue", "Review", "Courses", "Start"]);
    expect(homeRows(FULL, 3).map((row) => row.group)).toEqual(["Continue", "Review", "Start"]);
  });

  test("asks the same questions all day and others tomorrow", () => {
    const morning = openersFor(new Date(2026, 6, 15, 0, 5), 3);
    expect(openersFor(new Date(2026, 6, 15, 23, 55), 3)).toEqual(morning);
    expect(openersFor(new Date(2026, 6, 16, 0, 5), 3)).not.toEqual(morning);
    expect(new Set(morning).size).toBe(3);
  });
});

describe("study days", () => {
  test("counts a run up to today, or up to yesterday while today is open", () => {
    expect(studyRun(new Set([day(0), day(1), day(2), day(4)]), NOW)).toBe(3);
    expect(studyRun(new Set([day(1), day(2)]), NOW)).toBe(2);
    expect(studyRun(new Set([day(2)]), NOW)).toBe(0);
    expect(studyRun(new Set(), NOW)).toBe(0);
  });

  test("lights the studied days of the last seven and says nothing about an empty week", () => {
    expect(weekSpans(new Set([day(9)]), NOW)).toBeNull();
    // The fifteenth of July 2026 is a Wednesday, and the row ends today.
    const spans = weekSpans(new Set([day(0), day(6)]), NOW, 12)!;
    expect(spans.map((span) => span.text).join("")).toBe("  Studied   T F S S M T W   2 of the last seven days");
    expect(spans.slice(1, 8).map((span) => span.bold === true)).toEqual([true, false, false, false, false, false, true]);
  });
});

describe("home layout", () => {
  test("always fits the reading area and always offers something", () => {
    for (const columns of [20, 38, 58, 76, 100]) {
      for (let rows = 1; rows <= 50; rows += 1) {
        for (const encoding of ["braille", "half", "ascii"] as const) {
          for (const known of [facts(), FULL]) {
            const layout = homeLayout({ columns, rows }, known, encoding);
            const used = layout.top + layout.stage.height + layout.list.height + (layout.week ? 2 : 0);
            expect(layout.rows.length).toBeGreaterThan(0);
            expect(used).toBeLessThanOrEqual(Math.max(rows, 1));
            expect(layout.stage.width).toBeLessThanOrEqual(columns);
            if (layout.logo) expect(layout.logo.height).toBeLessThan(layout.stage.height);
          }
        }
      }
    }
  });

  test("80x24 and 120x40 both show the full lockup", () => {
    const small = homeLayout(tuiPage(80, 24), FULL, "braille");
    expect(small.logo).toMatchObject({ kind: "lockup" });
    expect(small.rows).toHaveLength(5);
    const large = homeLayout(tuiPage(120, 40), FULL, "braille");
    expect(large.logo).toMatchObject({ kind: "lockup", wordmark: "raster" });
    expect(large.list.dense).toBe(false);
    expect(large.week?.map((span) => span.text).join("")).toStartWith("  Studied   ");
  });

  test("the logo grows with a tall page, but never wider than the list under it", () => {
    const sizes = [40, 44, 50, 60, 80].map((height) => homeLayout(tuiPage(180, height), FULL, "braille"));
    const widths = sizes.map(({ logo }) => logo!.width);
    expect(widths).toEqual([...widths].sort((left, right) => left - right));
    expect(widths[2]).toBeGreaterThan(widths[0]! + 10);
    for (const { logo, list } of sizes) expect(logo!.width).toBeLessThanOrEqual(list.width);
  });
});
