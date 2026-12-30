import { describe, expect, test } from "bun:test";

import { goalCardBodyLines, goalCardLines, toolResultCard } from "../src/core/cards.js";
import { carriesUiDocument } from "../src/tui/ui/assistant-documents.js";

const goal = {
  title: "Learn limits",
  description: "Build intuition before formal proofs.",
  status: "active",
  steps: [
    { order: 0, title: "Explore graphs", kind: "lesson", status: "done" },
    { order: 1, title: "Prove a limit", kind: "exercise", status: "in_progress" },
  ],
};

describe("goal card rendering", () => {
  test("builds shared goal content with progress, next step, and glyphs", () => {
    expect(goalCardBodyLines(goal)).toEqual([
      "Build intuition before formal proofs.",
      "",
      "Progress: 50% (1/2)",
      "Status: active",
      "Next: Prove a limit",
      "",
      "[x] 1. Explore graphs (lesson)",
      "[~] 2. Prove a limit (exercise)",
    ]);
  });

  test("lets themed callers customize only the progress display", () => {
    expect(goalCardBodyLines(goal, (percent) => `[${percent}]`)).toContain("Progress: [50] (1/2)");
    expect(goalCardLines(goal)[1]).toContain("Goal: Learn limits");
  });
});

describe("what a finished tool shows in the terminal", () => {
  const text = (words: string) => [{ type: "text", text: words }];

  test("a report is shown as written, and a note about the learner with their own words", () => {
    expect(toolResultCard("due", { content: text("# Due Topics"), details: { reportPath: "/home/ada/due.md", count: 0, markdown: "# Due Topics\n\nNo topic is due for another look.\n" } }))
      .toEqual({ heading: "Due Topics", body: ["", "No topic is due for another look."] });
    const note = toolResultCard("remember_learner_profile", { content: text("{}"), details: { fact: { id: "f1", value: "Likes sailing.", evidence: "I like sailing", provenance: { quoteSha256: "ab" } } } })!;
    expect(note).toEqual({ heading: "Kept about you", body: ["Likes sailing.", "", "*From you: “I like sailing”*"] });
  });

  test("a goal list and a lesson file are read, not opened as something to answer", () => {
    expect(carriesUiDocument("list_learner_goals", { details: { goals: [goal] } })).toBe(false);
    expect(toolResultCard("list_learner_goals", { details: { goals: [goal] } })?.heading).toBe("Goals");
    for (const [tool, key] of [["plan", "planPath"], ["map", "mmdPath"], ["verify", "checklistPath"], ["animate", "storyboardPath"]]) {
      expect(carriesUiDocument(tool!, { details: { [key!]: "/home/ada/tides.md" } })).toBe(false);
    }
  });

  test("data meant for the tutor is not printed as a card", () => {
    expect(toolResultCard("feedback", { content: text("Noted."), details: { signal: "up", topic: "tides" } })).toBeUndefined();
  });
});
