import { expect, test } from "bun:test";
import { learnerDisplayText } from "../src/lib/quoted-turn-text";

test("a web quoted turn shows its readable part without the anchors", () => {
  const saved = `From Keating's reply:\n> Heat flows from hot to cold.\nComment: Always?\n\nAnd in a fridge?\n\n<!-- keating-quotes v2 {"quotes":[{"source":{"kind":"message","id":"a-1"},"exact":"Heat flows from hot to cold.","comment":"Always?"}]} -->`;
  expect(learnerDisplayText(saved)).toBe("From Keating's reply:\n> Heat flows from hot to cold.\nComment: Always?\n\nAnd in a fridge?");
  expect(learnerDisplayText("Plain <!-- other --> text")).toBe("Plain <!-- other --> text");
});
