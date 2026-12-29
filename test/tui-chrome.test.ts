import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { headerSpans, sessionTitle, spansWidth, statusSpans, wrapSpans, type ChromeSpan } from "../src/tui/chrome.js";
import { COMPOSER_ROWS, sidePanelFits, sidePanelWidth, tuiPage } from "../src/tui/page.js";
import { sacredWrapText } from "../src/tui/sacred.js";

const words = (spans: readonly ChromeSpan[]) => spans.map((span) => span.text).join("");
const inked = (spans: readonly ChromeSpan[], ink: ChromeSpan["ink"]) => spans.filter((span) => span.ink === ink).map((span) => span.text.trim());

describe("page geometry", () => {
  test("shares one set of edges at 60, 80, 120 and very wide terminals", () => {
    expect(tuiPage(60, 24)).toMatchObject({ columns: 58, words: 52 });
    expect(tuiPage(80, 24)).toMatchObject({ columns: 76, words: 70, margin: 0, header: 2, rest: 1, rows: 17 });
    expect(tuiPage(120, 40)).toMatchObject({ columns: 100, words: 94, margin: 1, header: 2, rest: 1, rows: 31 });
    expect(tuiPage(240, 60).columns).toBe(100);
    // The side panel takes its columns before the page is measured.
    expect(tuiPage(120, 40, 30).columns).toBe(86);
  });

  test("stands in the middle of what the side panel leaves, on whole columns", () => {
    for (let width = 20; width <= 240; width += 1) {
      for (const panel of [0, 24, 30, 34].filter((columns) => width - columns >= 20)) {
        const { left, columns } = tuiPage(width, 40, panel);
        const right = width - panel - columns - left;
        expect(Number.isInteger(left)).toBe(true);
        expect(right - left).toBeGreaterThanOrEqual(0);
        expect(right - left).toBeLessThanOrEqual(1);
      }
    }
  });

  test("gives up air, then the header, before it gives up the lesson", () => {
    for (let height = 1; height <= 60; height += 1) {
      const page = tuiPage(80, height);
      expect(page.rows).toBeGreaterThanOrEqual(1);
      if (height >= 6) expect((2 * page.margin) + page.header + page.rows + page.rest + COMPOSER_ROWS + 1).toBe(height);
    }
    expect(tuiPage(80, 14)).toMatchObject({ header: 2, rest: 0 });
    expect(tuiPage(80, 8).header).toBe(0);
  });

  test("widths step with terminal width and the panel needs 88x22", () => {
    expect(sidePanelWidth(80)).toBe(24);
    expect(sidePanelWidth(112)).toBe(30);
    expect(sidePanelWidth(140)).toBe(34);
    expect(sidePanelFits(88, 22)).toBe(true);
    expect(sidePanelFits(87, 22)).toBe(false);
    expect(sidePanelFits(88, 21)).toBe(false);
  });
});

describe("spans over several lines", () => {
  test("break at spaces only, and every word keeps its ink", () => {
    const spans: ChromeSpan[] = [{ text: "They stay in ", ink: "text" }, { text: ".keating/outputs", ink: "info" }, { text: " until you\n\nmove them", ink: "text" }];
    expect(words(wrapSpans(spans, 18))).toBe("They stay in\n.keating/outputs\nuntil you\n\nmove them");
    expect(inked(wrapSpans(spans, 18), "info")).toEqual([".keating/outputs"]);
  });

  test("come out as the lines the rows were counted from", () => {
    const text = fc.string({ unit: fc.constantFrom("a", "b", "-", "/", " ", " ", "\n", "界"), maxLength: 24 });
    fc.assert(fc.property(fc.array(text, { maxLength: 5 }), fc.integer({ min: 2, max: 20 }), (texts, width) => {
      const spans = texts.map((part, index): ChromeSpan => ({ text: part, ink: index % 2 === 0 ? "text" : "accent" }));
      expect(words(wrapSpans(spans, width))).toBe(sacredWrapText(texts.join(""), width).join("\n"));
    }));
  });
});

describe("header", () => {
  const facts = { title: "Limits", model: "google/gemini", thinking: "high", mark: true };

  test("puts the title over the words and the model at their right edge", () => {
    const spans = headerSpans(facts, 60, "unicode");
    expect(words(spans)).toBe(` ⡇⢎ Limits${" ".repeat(60 - 2 - 4 - 6 - 20)}google/gemini · high`);
    expect(spansWidth(spans)).toBe(58);
    expect(words(headerSpans({ ...facts, mark: false }, 60, "unicode"))).toStartWith("    Limits ");
    expect(words(headerSpans(facts, 60, "ascii"))).toStartWith("  K Limits ");
  });

  test("leaves defaults unsaid and drops facts, richest first, until the title has room", () => {
    expect(words(headerSpans({ ...facts, thinking: "off" }, 60, "unicode"))).toEndWith("google/gemini");
    const long = { ...facts, title: "Why the derivative of a sum is the sum of the derivatives" };
    expect(words(headerSpans(long, 60, "unicode"))).toMatch(/Why the .+…   google\/gemini · high$/);
    expect(words(headerSpans(long, 48, "unicode"))).toMatch(/…   gemini · high$/);
    expect(words(headerSpans(long, 40, "unicode"))).toMatch(/…   gemini$/);
    expect(words(headerSpans(long, 30, "unicode"))).toEndWith("…");
    for (let columns = 8; columns < 120; columns += 1) expect(spansWidth(headerSpans(long, columns, "unicode"))).toBeLessThanOrEqual(columns);
  });

  test("says that the tutor is starting until its model is known, and says plainly when there is none", () => {
    const starting = headerSpans({ ...facts, model: "" }, 60, "unicode");
    expect(words(starting)).toMatch(/^ ⡇⢎ Limits +starting…$/);
    expect(inked(starting, "muted")).toEqual(["starting…"]);
    expect(words(headerSpans({ ...facts, model: "" }, 14, "unicode"))).toBe(" ⡇⢎ Limits");
    expect(inked(headerSpans({ ...facts, model: "model unavailable" }, 80, "unicode"), "warning")).toEqual(["no model yet · :m connects one"]);
  });

  test("titles a session by its name, else by the question it began with", () => {
    const entries = [{ id: "u", kind: "user", title: "You", body: "Why does\n proof by contradiction work?" }] as const;
    expect(sessionTitle("limits", entries)).toBe("limits");
    // Pi's timestamp and UUID file names never reach the learner.
    expect(sessionTitle("2026-10-01T06-04-51-076Z_01a0f610-cc04-78ba-a254-999a55c1134f", entries)).toBe("Why does proof by contradiction work?");
    expect(sessionTitle("new session", [])).toBe("New session");
  });
});

describe("status line", () => {
  test("sets keys apart from what they do", () => {
    const spans = statusSpans(":p commands · ^B panel · ↵ open · /setup changes it", 80, "unicode");
    expect(words(spans)).toBe("  :p commands   ^B panel   ↵ open   /setup changes it");
    expect(inked(spans, "accent")).toEqual([":p", "^B", "↵", "/setup"]);
  });

  test("lets a message lead and the keys follow", () => {
    const spans = statusSpans("Message not sent. Exact draft restored · Ctrl+R retries it", 80, "unicode");
    expect(inked(spans, "text")).toEqual(["Message not sent. Exact draft restored"]);
    expect(inked(spans, "accent")).toEqual(["Ctrl+R"]);
  });

  test("drops hints that do not fit whole and shortens a lone message", () => {
    expect(words(statusSpans(":p commands · :m model · :s sessions", 30, "unicode"))).toBe("  :p commands   :m model");
    expect(words(statusSpans("A sentence that is far too long for this line", 20, "unicode"))).toBe("  A sentence that…");
    expect(words(statusSpans("↑/↓ scroll · done…", 40, "ascii"))).toBe("  Up/Down scroll   done...");
  });
});
