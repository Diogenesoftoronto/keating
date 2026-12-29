import { describe, expect, test } from "bun:test";
import { filterSearchOptions, searchTranscript } from "../src/tui/search.js";

describe("TUI search primitives", () => {
  test("filters selector options by label and description", () => {
    const results = filterSearchOptions([
      { label: "Sessions", description: "Resume a saved branch" },
      { label: "Courses", description: "Continue a lesson" },
    ], "lesson");
    expect(results.map((result) => result.label)).toEqual(["Courses"]);
  });

  test("returns transcript matches with a useful excerpt", () => {
    const results = searchTranscript([
      { id: "a", kind: "assistant", title: "Keating", body: "Limits describe approach.", },
      { id: "b", kind: "notice", title: "Settings", body: "Provider is ready.", },
    ], "limits");
    expect(results).toHaveLength(1);
    expect(results[0]?.entry.id).toBe("a");
    expect(results[0]?.excerpt).toContain("Limits");
  });

  test("asks for every word, puts the exact phrase first, and otherwise keeps the conversation's order", () => {
    const entry = (id: string, body: string) => ({ id, kind: "assistant" as const, title: "Keating", body });
    const entries = [
      entry("apart", "Energy is conserved; motion only moves it around."),
      entry("neither", "e n e r g y spelled out does not count, nor does motion."),
      entry("phrase", `${"A long way in, after many other words. ".repeat(4)}The energy of\n motion is what the brakes take away.`),
      entry("again", "Motion first, then energy."),
    ];
    const results = searchTranscript(entries, "  Energy of motion ");
    expect(results.map((result) => result.entry.id)).toEqual(["phrase"]);
    expect(results[0]!.excerpt).toMatch(/^….*The energy of motion is what the brakes take away\.$/);
    expect(searchTranscript(entries, "motion energy").map((result) => [result.entry.id, result.index])).toEqual([["apart", 0], ["phrase", 2], ["again", 3]]);
    expect(searchTranscript(entries, "   ")).toEqual([]);
  });

  test("an excerpt always holds the match and always fills the line it is shown on", () => {
    const words = Array.from({ length: 60 }, (_, index) => `word${index}`);
    for (const at of [0, 3, 20, 40, 55, 58, 59]) {
      const body = words.map((word, index) => (index === at ? "needle" : word)).join(" ");
      const [result] = searchTranscript([{ id: "a", kind: "assistant", title: "Keating", body }], "needle");
      expect(result!.excerpt).toContain("needle");
      expect(result!.excerpt.length).toBeGreaterThanOrEqual(45);
      expect(result!.excerpt.length).toBeLessThanOrEqual(160);
      // Cut at a word, never inside one.
      expect(` ${body} `).toContain(` ${result!.excerpt.replace(/^…/, "").split(" ").slice(0, 3).join(" ")} `);
    }
    expect(searchTranscript([{ id: "a", kind: "assistant", title: "Keating", body: "A short needle." }], "needle")[0]!.excerpt).toBe("A short needle.");
  });
});
