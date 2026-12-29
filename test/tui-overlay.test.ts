import { describe, expect, test } from "bun:test";

import {
  OVERLAY_FRAME,
  overlayAnswerInk,
  overlayBox,
  overlayHotkeys,
  overlayOptionRow,
  overlayTitle,
  overlayWidth,
} from "../src/tui/overlay.js";

describe("overlay titles", () => {
  test("a heading goes in the frame and its remark above the choices", () => {
    expect(overlayTitle("Library · newest first")).toEqual({ heading: "Library", lead: "Newest first", question: false });
    expect(overlayTitle("Sessions")).toEqual({ heading: "Sessions", lead: "", question: false });
  });

  test("a question is printed whole, under its label when it has one", () => {
    expect(overlayTitle("Recall: what is a limit?")).toEqual({ heading: "Recall", lead: "what is a limit?", question: true });
    expect(overlayTitle("Question\nWhat is ATP?\nIn one line.")).toEqual({ heading: "Question", lead: "What is ATP?\nIn one line.", question: true });
    const long = "Generate a deterministic local deck for an unusually long topic name?";
    expect(overlayTitle(long)).toEqual({ heading: "", lead: long, question: true });
  });
});

describe("overlay options", () => {
  test("read as rows: a key in front, a detail behind the dash, or just their words", () => {
    expect(overlayOptionRow("B · Paris")).toEqual({ lead: "B  ", label: "Paris" });
    expect(overlayOptionRow("12. Limits · saved")).toEqual({ lead: "12  ", label: "Limits · saved" });
    expect(overlayOptionRow("Settings  —  change them")).toEqual({ label: "Settings", detail: "change them" });
    expect(overlayOptionRow("Resume session", "pick up where it stopped")).toEqual({ label: "Resume session", detail: "pick up where it stopped" });
    expect(overlayOptionRow("Resume session")).toEqual({ label: "Resume session" });
  });

  test("familiar answers keep a colour of their own beside their words", () => {
    expect(["Yes", "No", "0 · Again", "1 · Hard", "2 · Good", "3 · Easy", "Cancel", "Move to trash", "Paris"].map(overlayAnswerInk))
      .toEqual(["success", "danger", "danger", "warning", "info", "success", "muted", "danger", undefined]);
  });

  test("a key chooses only where it can mean one row, and leaves j and k for moving", () => {
    const keys = (options: string[]) => [...overlayHotkeys(options.map((option) => overlayOptionRow(option)))];
    expect(keys(["0 · Again", "3 · Easy", "Cancel"])).toEqual([["0", 0], ["3", 1], ["c", 2]]);
    expect(keys(["alpha", "avocado", "Banana"])).toEqual([["b", 2]]);
    expect(keys(["Jump", "Keep", "Leave"])).toEqual([["l", 2]]);
  });
});

describe("overlay geometry", () => {
  const needs = { fixed: 4, body: 40, list: 6 };

  test("is as wide as its words need, within limits and never wider than the desk", () => {
    const desk = { width: 120, height: 40 };
    expect(overlayWidth(desk, 10)).toBe(44);
    expect(overlayWidth(desk, 60)).toBe(64);
    expect(overlayWidth(desk, 400)).toBe(84);
    for (let width = 20; width <= 200; width += 1) expect(overlayWidth({ width, height: 24 }, 400)).toBeLessThanOrEqual(width);
  });

  test("stays on the desk and shares its rows between text and list at every size", () => {
    for (let height = 8; height <= 60; height += 1) {
      const desk = { width: 80, height };
      const box = overlayBox(desk, 64, needs);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.top + box.height).toBeLessThanOrEqual(height);
      expect(box.height).toBe(OVERLAY_FRAME.rows + needs.fixed + box.body + box.list);
      expect(box.list).toBeGreaterThan(0);
      expect(box.list).toBeLessThanOrEqual(needs.list);
      if (height >= 24) expect(box.body).toBeGreaterThan(0);
    }
  });

  test("takes no more rows than there is to show, and stands a little above the middle", () => {
    const box = overlayBox({ width: 120, height: 40 }, 64, { fixed: 0, body: 0, list: 5 });
    expect(box).toMatchObject({ left: 28, height: 7, list: 5, body: 0 });
    expect(box.top).toBeLessThan((40 - box.height) / 2);
  });
});
