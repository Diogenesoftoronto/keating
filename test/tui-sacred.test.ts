import { describe, expect, test } from "bun:test";
import fc from "fast-check";

import {
  sacredSanitizeText,
  sacredTextWidth,
  sacredTruncateText,
  sacredWrapText,
} from "../src/tui/sacred.js";

const ASCII_ONLY = /^[\x20-\x7e]*$/;

describe("Sacred terminal presentation", () => {
  test("sanitizes and truncates accents, CJK, and emoji by terminal cells", () => {
    expect(sacredTextWidth("e\u0301")).toBe(1);
    expect(sacredTextWidth("界")).toBe(2);
    expect(sacredTextWidth("👩‍💻")).toBe(2);
    expect(sacredTextWidth("©️")).toBe(2);
    expect(sacredSanitizeText("\u001b[31m  Élo\u202edie\n界👩‍💻  \u001b[0m")).toBe("Élodie 界👩‍💻");
    expect(sacredTruncateText("Élodie界👩‍💻", 9)).toBe("Élodie界…");
    expect(ASCII_ONLY.test(sacredTruncateText("Élodie 界 👩‍💻", 10, "ascii"))).toBe(true);
  });

  test("measures plain ASCII the short way and the long way alike", () => {
    fc.assert(fc.property(fc.string({ unit: "grapheme-ascii" }), (text) => {
      expect(sacredTextWidth(text)).toBe(sacredTextWidth(`é${text}`) - 1);
    }));
  });

  test("wraps at words, keeps line breaks, and cuts only what is longer than a line", () => {
    expect(sacredWrapText("one two three", 7)).toEqual(["one two", "three"]);
    expect(sacredWrapText("one\n\ntwo", 7)).toEqual(["one", "", "two"]);
    expect(sacredWrapText("", 7)).toEqual([""]);
    expect(sacredWrapText("see https://example.test/a", 9)).toEqual(["see", "https://e", "xample.te", "st/a"]);
    // An address or a path is cut between its parts where it can be.
    expect(sacredWrapText("https://example.test/a/guide.md", 25)).toEqual(["https://example.test/a/", "guide.md"]);
    expect(sacredWrapText("at .keating/outputs/plans/limits.md", 20)).toEqual(["at", ".keating/outputs/", "plans/limits.md"]);
    // Two cells each, so three of them do not fit in five.
    expect(sacredWrapText("界界界", 5)).toEqual(["界界", "界"]);
    expect(sacredWrapText("界", 1)).toEqual(["界", ""]);
    fc.assert(fc.property(fc.string({ maxLength: 80 }), fc.integer({ min: 2, max: 30 }), (text, width) => {
      const lines = sacredWrapText(text, width);
      expect(lines.every((line) => sacredTextWidth(line) <= width)).toBe(true);
      expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll("\n", "").replaceAll(" ", ""));
    }));
  });
});
