import { afterEach, describe, expect, test } from "bun:test";
import { SelectRenderableEvents, TextAttributes } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import fc from "fast-check";
import { createTuiTheme } from "../src/tui/host/theme.js";
import {
  SacredMenuRenderable,
  menuHeight,
  menuLines,
  menuOption,
  menuScroll,
  menuWidth,
  type MenuLine,
  type SacredMenuRow,
} from "../src/tui/sacred-menu.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";

const COLOR = { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_CA.UTF-8" };

const ROWS: SacredMenuRow[] = [
  { group: "Study", label: "Review", detail: "Due cards, one at a time", hint: "3 due" },
  { group: "Study", label: "Sessions", detail: "Resume, rename or fork", hint: "^S" },
  { group: "Keating", label: "Settings", detail: "Runtime behaviour and capabilities" },
];

/** The line as the terminal would show it. */
function text(line: MenuLine | undefined): string {
  let out = "";
  for (const cell of line?.cells ?? []) out += " ".repeat(Math.max(0, cell.x - Bun.stringWidth(out))) + cell.text;
  return out;
}

const renderers: Array<{ destroy(): void }> = [];
afterEach(() => { while (renderers.length > 0) renderers.pop()?.destroy(); });

async function mount(rows: SacredMenuRow[], options: { width?: number; height?: number; env?: Record<string, string> } = {}) {
  const setup = await createTestRenderer({ width: options.width ?? 64, height: options.height ?? 12, kittyKeyboard: true, exitOnCtrlC: false });
  renderers.push(setup.renderer);
  const menu = new SacredMenuRenderable(setup.renderer, {
    theme: createTuiTheme(createTuiPresentationProfile(options.env ?? COLOR)),
    width: "100%",
    height: "100%",
    options: rows.map((row, index) => menuOption(row, index)),
  });
  setup.renderer.root.add(menu);
  const lines = async () => { await setup.renderOnce(); return setup.captureCharFrame().split("\n").map((line) => line.trimEnd()); };
  return { setup, menu, lines };
}

describe("menuLines", () => {
  test("aligns labels, details and hints, and names each group once in the margin", () => {
    const { lines, bar } = menuLines(ROWS, { width: 65, glyphMode: "unicode" });
    expect(lines.map((line) => line.row)).toEqual([0, 1, null, 2]);
    expect(lines.map(text)).toEqual([
      "  Study      Review    Due cards, one at a time            3 due",
      "             Sessions  Resume, rename or fork                 ^S",
      "",
      "  Keating    Settings  Runtime behaviour and capabilities",
    ]);
    expect(bar).toBe(11);
    expect(menuHeight(ROWS)).toBe(lines.length);
  });

  test("gives up the margin, then the details, before it shortens a label", () => {
    const narrow = menuLines(ROWS, { width: 50, glyphMode: "unicode" });
    expect(narrow.bar).toBe(0);
    expect(text(narrow.lines[0])).toBe("  Review    Due cards, one at a time        3 due");
    const tight = menuLines(ROWS, { width: 26, glyphMode: "unicode" });
    expect(text(tight.lines[0])).toBe("  Review            3 due");
    const long = menuLines([{ label: "A label far too long for the panel", hint: ":p" }], { width: 26, glyphMode: "unicode" });
    expect(text(long.lines[0])).toBe("  A label far too lo…  :p");
  });

  test("leaves out a column of details it could only show the beginnings of, and keeps the words", () => {
    const rows = [
      { label: "Automatic retry", detail: "when a provider fails", hint: "on" },
      { label: "Steering messages", detail: "sent while it works", hint: "together" },
      { label: "Capabilities, privacy", detail: "what it may touch" },
    ];
    const { lines, cut } = menuLines(rows, { width: 50, glyphMode: "unicode" });
    expect(lines.map(text)).toEqual([
      "  Automatic retry                              on",
      "  Steering messages                      together",
      "  Capabilities, privacy",
    ]);
    expect([...cut.values()]).toEqual(rows.map((row) => row.detail));
    // One long detail among short ones is cut by itself.
    const mixed = menuLines([{ ...rows[0]!, detail: "off" }, { ...rows[1]!, detail: "on" }, rows[2]!], { width: 50, glyphMode: "unicode" });
    expect(mixed.lines.slice(0, 2).map(text)).toEqual(["  Automatic retry        off                   on", "  Steering messages      on              together"]);
    expect([...mixed.cut.values()]).toEqual([rows[2]!.detail!]);
  });

  test("does not let one long label cost every other row its words", () => {
    const rows: SacredMenuRow[] = [...ROWS, ...ROWS, { group: "Pi", label: "/skill:adaptive-teaching", detail: "Teach" }];
    const { lines, cut } = menuLines(rows, { width: 70, glyphMode: "unicode" });
    expect(lines.map(text)).toContain("  Study      Review          Due cards, one at a time           3 due");
    expect(lines.map(text)).toContain("  Pi         /skill:adapti…  Teach");
    // The one that gave way is still told whole when it is chosen.
    expect(cut.get(6)).toBe("/skill:adaptive-teaching");
    // With room for all of it nothing gives way.
    expect(menuLines(rows, { width: 84, glyphMode: "unicode" }).cut.size).toBe(0);
    // Where labels are long as a rule they keep their half of the room.
    const long = ["The shape of an argument", "Limits and continuity", "Entropy, counted twice"].map((label) => ({ label, detail: "a course of six short lessons on reasons" }));
    expect(menuLines(long, { width: 52, glyphMode: "unicode" }).cut.get(0)).toBe("a course of six short lessons on reasons");
  });

  test("gives a label its last letters rather than a detail its own", () => {
    const rows = [{ label: "Keating capture tutor", detail: "33k ctx" }, { label: "Connect or repair a provider", detail: "sign in, or paste a key" }];
    const { lines, cut } = menuLines(rows, { width: 54, glyphMode: "unicode" });
    expect(lines.map(text)).toEqual(["  Keating capture tutor         33k ctx", "  Connect or repair a provider  sign in, or paste a …"]);
    expect(cut).toEqual(new Map([[1, "sign in, or paste a key"]]));
  });

  test("lets a label without a detail run on where the details would stand", () => {
    const rows = [{ label: "4 cards due", detail: "Limits" }, { label: "How can two readings of one poem both be right?" }];
    const { lines, cut } = menuLines(rows, { width: menuWidth(rows), glyphMode: "unicode" });
    expect(lines.map(text)).toEqual(["  4 cards due  Limits", "  How can two readings of one poem both be right?"]);
    expect(cut.size).toBe(0);
    expect(menuLines(rows, { width: 30, glyphMode: "unicode" }).cut).toEqual(new Map([[1, rows[1]!.label]]));
  });

  test("at the width it asks for nothing is cut, and labels grow into room the details leave", () => {
    const rows = [{ label: "Limits, revisited", detail: "12 messages", hint: "2h" }, ...ROWS];
    expect(menuLines(rows, { width: menuWidth(rows), glyphMode: "unicode" }).cut.size).toBe(0);
    const { lines, cut } = menuLines(rows.slice(0, 1), { width: 40, glyphMode: "unicode" });
    expect(lines.map(text)).toEqual(["  Limits, revisited  12 messages     2h"]);
    expect(cut.size).toBe(0);
  });

  test("where everything fits it leaves out neither a group's name nor a short detail", () => {
    const rows = [
      { group: "Timelines", label: "due.md", detail: "1KB", hint: "now" },
      { group: "Flashcards", label: "entropy.md", detail: "1KB", hint: "2d" },
    ];
    const { lines, cut } = menuLines(rows, { width: menuWidth(rows), glyphMode: "unicode" });
    expect(lines.filter((line) => line.row !== null).map(text)).toEqual([
      "  Timelines     due.md      1KB  now",
      "  Flashcards    entropy.md  1KB   2d",
    ]);
    expect(cut.size).toBe(0);
  });

  test("keeps in full what it had to cut", () => {
    const rows = [{ label: "The shape of an argument", detail: "Six short lessons on reasons and objections" }, { label: "Limits", detail: "One" }];
    expect(menuLines(rows, { width: 60, glyphMode: "unicode" }).cut).toEqual(new Map([[0, rows[0]!.detail]]));
    expect(menuLines(rows, { width: 20, glyphMode: "unicode" }).cut).toEqual(new Map([
      [0, "The shape of an argument · Six short lessons on reasons and objections"], [1, "One"],
    ]));
  });

  test("moves the hints over for the scroll bar when the rows do not all fit", () => {
    const hintEnds = (height?: number) => {
      const { lines } = menuLines(ROWS, { width: 65, height, glyphMode: "unicode" });
      return Bun.stringWidth(text(lines[0]));
    };
    expect(menuHeight(ROWS)).toBe(4);
    expect([hintEnds(), hintEnds(4), hintEnds(3)]).toEqual([64, 64, 63]);
    // Run together, the same rows need a line less.
    expect(menuHeight(ROWS, true)).toBe(3);
    expect(Bun.stringWidth(text(menuLines(ROWS, { width: 65, height: 3, dense: true, glyphMode: "unicode" }).lines[0]))).toBe(64);
  });

  test("keeps a tree's branches whole and never leaves the width", () => {
    const rows = [{ lead: "├ ", label: "界面".repeat(20), hint: "3 h" }];
    for (const width of [12, 20, 40]) {
      const [line] = menuLines(rows, { width, glyphMode: "unicode" }).lines;
      expect(text(line)).toStartWith("  ├ ");
      expect(Bun.stringWidth(text(line))).toBeLessThan(width);
    }
  });

  test("picks out what was typed, wherever it occurs", () => {
    const [line] = menuLines([{ label: "New session", detail: "Start a fresh learning session" }], { width: 60, glyphMode: "unicode", query: "SESSION" }).lines;
    expect(line!.cells.filter((cell) => cell.bold).map((cell) => cell.text)).toEqual(["session", "session"]);
    expect(text(line)).toBe("  New session  Start a fresh learning session");
  });

  test("sets a long group's name above its rows instead of taking their room", () => {
    const rows = [
      { group: "Linear transformations", label: "Matrices", hint: "15 min" },
      { group: "Linear transformations", label: "Composition" },
      { group: "Bases", label: "Changing the basis" },
    ];
    const { lines, bar } = menuLines(rows, { width: 34, glyphMode: "unicode" });
    expect(lines.map(text)).toEqual([
      "  Linear transformations",
      "  Matrices                 15 min",
      "  Composition",
      "",
      "  Bases",
      "  Changing the basis",
    ]);
    expect(lines.map((line) => line.row)).toEqual([null, 0, 1, null, null, 2]);
    expect(bar).toBe(0);
  });

  test("says beforehand how many lines it will take and how wide it wants to be", () => {
    const words = fc.stringMatching(/^[a-z]{1,24}$/);
    const row = fc.record({
      group: fc.option(fc.constantFrom("Near", "Far", "A group with a long name"), { nil: undefined }),
      label: words,
      detail: fc.option(words, { nil: undefined }),
      hint: fc.option(fc.constantFrom("^S", "in 3d"), { nil: undefined }),
    });
    fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 8 }), fc.integer({ min: 20, max: 120 }), (rows, width) => {
      expect(menuLines(rows, { width, glyphMode: "unicode" }).lines).toHaveLength(menuHeight(rows));
      const roomy = menuLines(rows, { width: Math.max(menuWidth(rows), 80), glyphMode: "unicode" });
      expect(roomy.cut.size).toBe(0);
    }), { numRuns: 200 });
  });

  test("speaks ASCII when the terminal does", () => {
    const { lines } = menuLines([{ lead: "└ ", label: "Résumé → next", detail: "wait… 界", hint: "↵" }], { width: 60, glyphMode: "ascii" });
    expect(text(lines[0])).toBe("  + Resume -> next  wait... ?                         Enter");
  });
});

describe("menuScroll", () => {
  test("moves only when the selection reaches an edge, with one line to spare", () => {
    expect(menuScroll(0, 3, 6, 20)).toBe(0);
    expect(menuScroll(0, 5, 6, 20)).toBe(1);
    expect(menuScroll(8, 8, 6, 20)).toBe(7);
    expect(menuScroll(8, 10, 6, 20)).toBe(8);
    expect(menuScroll(0, 19, 6, 20)).toBe(14);
    // A list that shrank while scrolled comes back into view.
    expect(menuScroll(14, 1, 6, 3)).toBe(0);
  });
});

describe("SacredMenuRenderable", () => {
  test("fills the row the keyboard is on and only marks it when the keyboard is elsewhere", async () => {
    const { setup, menu, lines } = await mount(ROWS);
    const spanAt = (line: number, value: string) => setup.captureSpans().lines[line]!.spans.find((span) => span.text.includes(value))!;
    expect((await lines())[0]).toContain("› Review");
    const idle = spanAt(0, "Review").bg.toString();
    menu.focus();
    expect((await lines())[0]).not.toContain("›");
    expect(spanAt(0, "Review").bg.toString()).not.toBe(idle);
    menu.emphasis = "none";
    expect((await lines())[0]).not.toContain("›");
    expect(spanAt(0, "Review").bg.toString()).toBe(spanAt(1, "Sessions").bg.toString());
  });

  test("uses inverse video for the bar when there is no colour", async () => {
    const { setup, menu, lines } = await mount(ROWS, { env: { TERM: "xterm", NO_COLOR: "" } });
    menu.focus();
    await lines();
    const row = setup.captureSpans().lines[0]!.spans.filter((span) => span.attributes & TextAttributes.INVERSE);
    expect(row.map((span) => span.text).join("")).toContain("Review");
  });

  test("moves with the arrows, wraps, scrolls and reports the exact value chosen", async () => {
    const rows = Array.from({ length: 30 }, (_, index): SacredMenuRow => ({ label: `Row ${index}` }));
    const { setup, menu, lines } = await mount(rows, { height: 8 });
    const chosen: unknown[] = [];
    menu.on(SelectRenderableEvents.ITEM_SELECTED, () => chosen.push(menu.getSelectedOption()?.value));
    menu.focus();
    setup.mockInput.pressArrow("up");
    const frame = await lines();
    expect(frame[7]).toStartWith("  Row 29");
    // The thumb sits at the end of its track.
    expect(frame[7]).toEndWith("▐");
    expect(frame[0]).not.toEndWith("▐");
    setup.mockInput.pressEnter();
    expect(chosen).toEqual([29]);
  });

  test("chooses with a click, ignores one that slides off its row, and scrolls with the wheel", async () => {
    const { setup, menu, lines } = await mount(ROWS);
    const chosen: unknown[] = [];
    menu.on(SelectRenderableEvents.ITEM_SELECTED, () => chosen.push(menu.getSelectedOption()?.value));
    await lines();
    await setup.mockMouse.click(20, 1);
    expect(chosen).toEqual([1]);
    // The blank line between groups is nobody's row.
    await setup.mockMouse.click(20, 2);
    await setup.mockMouse.pressDown(20, 0);
    await setup.mockMouse.release(20, 3);
    expect(chosen).toEqual([1]);
    expect(menu.getSelectedIndex()).toBe(0);
    await setup.mockMouse.scroll(20, 1, "up");
    expect(menu.getSelectedIndex()).toBe(0);
    await setup.mockMouse.scroll(20, 1, "down");
    expect(menu.getSelectedIndex()).toBe(1);
  });
});
