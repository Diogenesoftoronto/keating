import { describe, expect, test } from "bun:test";
import { BoxRenderable, InputRenderableEvents, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import fc from "fast-check";
import type { Celebration } from "../src/tui/celebration.js";
import { createComposerFrame } from "../src/tui/host/composer-frame.js";
import { GrowingInput, type LineBreaks } from "../src/tui/host/growing-input.js";
import { createTuiTheme } from "../src/tui/host/theme.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { COMPOSER_ROWS, tuiPage } from "../src/tui/page.js";
import { scrollThumb } from "../src/tui/scroll-thumb.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import { createFlowHarness, type FlowHarness, type HarnessOptions } from "./tui-host-harness.js";

const LONG = "I keep reading that a proof by contradiction assumes the opposite of what it wants to show, but how does anyone know which assumption to give up?";
const theme = createTuiTheme(createTuiPresentationProfile({ NO_COLOR: "1", TERM: "xterm" }));

/** A field of `rows` rows in a frame `columns` cells wide, with something under it. */
async function mountField({ columns = 40, rows = 5, breaks = "keep" as LineBreaks, kittyKeyboard = true, ascii = false, maxLength = 100_000 } = {}) {
  const setup = await createTestRenderer({ width: columns, height: 16, kittyKeyboard, exitOnCtrlC: false });
  const look = ascii ? createTuiTheme(createTuiPresentationProfile({ NO_COLOR: "1", TERM: "linux", KEATING_ASCII: "1" })) : theme;
  const frame = new BoxRenderable(setup.renderer, { width: "100%", border: true, ...look.frame, paddingRight: 1, flexDirection: "row", flexShrink: 0 });
  const input = new GrowingInput(setup.renderer, { id: "field", theme: look, breaks, placeholder: "Write", maxLength });
  input.rows = rows;
  frame.add(input);
  setup.renderer.root.add(frame);
  setup.renderer.root.add(new TextRenderable(setup.renderer, { content: "under it", height: 1 }));
  input.focus();
  const heard: string[] = [];
  const sent: string[] = [];
  input.on(InputRenderableEvents.INPUT, (value: string) => heard.push(value));
  input.on(InputRenderableEvents.ENTER, (value: string) => sent.push(value));
  return {
    setup, input, heard, sent,
    async lines() {
      await setup.renderOnce();
      await setup.renderOnce();
      return setup.captureCharFrame().split("\n").map((line) => line.trimEnd()).filter(Boolean);
    },
  };
}
type Field = Awaited<ReturnType<typeof mountField>>;
async function using(options: Parameters<typeof mountField>[0], run: (field: Field) => Promise<void>) {
  const field = await mountField(options);
  try {
    await run(field);
  } finally {
    field.setup.renderer.destroy();
  }
}

describe("GrowingInput", () => {
  test("wraps at words, grows a row at a time, and never pushes the frame's edge away", () => using({}, async ({ setup, lines }) => {
    expect(await lines()).toEqual([`╭${"─".repeat(38)}╮`, `│Write${" ".repeat(33)}│`, `╰${"─".repeat(38)}╯`, "under it"]);
    await setup.mockInput.typeText("one two three four five six seven eight nine ten");
    expect(await lines()).toEqual([
      `╭${"─".repeat(38)}╮`,
      `│${"one two three four five six seven".padEnd(38)}│`,
      `│${"eight nine ten".padEnd(38)}│`,
      `╰${"─".repeat(38)}╯`,
      "under it",
    ]);
  }));

  test("follows the cursor once it is full, with a thumb beside it, and gives the rows back", () => using({ rows: 3 }, async ({ setup, input, lines }) => {
    input.value = Array.from({ length: 9 }, (_, index) => `line ${index + 1}`).join("\n");
    const inside = async () => (await lines()).slice(1, -2).map((line) => line.slice(1, -1).trimEnd());
    expect(await inside()).toEqual(["line 7", "line 8", `line 9${" ".repeat(31)}▐`]);
    setup.mockInput.pressKey("HOME", { ctrl: true });
    expect(await inside()).toEqual([`line 1${" ".repeat(31)}▐`, "line 2", "line 3"]);
    input.value = "short";
    expect(await inside()).toEqual(["short"]);
  }));

  test("has a thumb where there are no line glyphs", () => using({ rows: 1, ascii: true }, async ({ input, lines }) => {
    input.value = "a\nb";
    expect((await lines())[1]).toBe(`|b${" ".repeat(36)}||`);
  }));

  test.each([
    ["keep", "Show that\nit holds.\n\nHint: suppose"],
    ["join", "Show that it holds. Hint: suppose"],
    ["drop", "Show thatit holds.Hint: suppose"],
  ] as const)("a pasted passage: %s its line breaks", (breaks, expected) => using({ breaks }, async ({ setup, input, heard }) => {
    await setup.mockInput.pasteBracketedText("Show that\r\nit holds.\r\n\r\nHint: suppose\r\n");
    expect(input.value).toBe(expected);
    expect(heard).toEqual([expected]);
  }));

  test("Enter finishes; Ctrl+J, Shift+Enter and Alt+Enter start a line", () => using({}, async ({ setup, input, sent }) => {
    const { mockInput } = setup;
    await mockInput.typeText("a");
    mockInput.pressKey("j", { ctrl: true });
    await mockInput.typeText("b");
    mockInput.pressEnter({ shift: true });
    await mockInput.typeText("c");
    mockInput.pressEnter({ meta: true });
    await mockInput.typeText("d");
    expect(sent).toEqual([]);
    mockInput.pressEnter();
    await setup.flush();
    expect(sent).toEqual(["a\nb\nc\nd"]);
    expect(input.value).toBe("a\nb\nc\nd");
  }));

  test("Ctrl+J starts a line in a terminal that knows no other way to say it", () => using({ kittyKeyboard: false }, async ({ setup, input, sent }) => {
    await setup.mockInput.typeText("a");
    setup.mockInput.pressKey("LINEFEED");
    await setup.mockInput.typeText("b");
    expect(input.value).toBe("a\nb");
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(sent).toEqual(["a\nb"]);
  }));

  test("a sentence has no lines to start", () => using({ breaks: "join" }, async ({ setup, input }) => {
    await setup.mockInput.typeText("a");
    setup.mockInput.pressKey("j", { ctrl: true });
    await setup.mockInput.typeText("b");
    expect(input.value).toBe("ab");
  }));

  test("Home and End go to the ends of the line, not of the text", () => using({}, async ({ setup, input }) => {
    input.value = "first\nsecond\nthird";
    input.setCursor(1, 3);
    setup.mockInput.pressKey("HOME");
    await setup.mockInput.typeText("<");
    setup.mockInput.pressKey("END");
    await setup.mockInput.typeText(">");
    expect(input.value).toBe("first\n<second>\nthird");
  }));

  test("writes on at the end of what was put there, however wide its characters are", () => using({}, async ({ setup, input }) => {
    input.value = "数学は\n楽しい";
    await setup.mockInput.typeText("!");
    expect(input.value).toBe("数学は\n楽しい!");
  }));

  test("opens a line under the one the cursor is in, wherever in it", () => using({}, async ({ input }) => {
    input.value = "first\nsecond\nthird";
    input.setCursor(0, 5);
    input.openLine();
    input.insertText("new");
    expect(input.value).toBe("first\nnew\nsecond\nthird");
  }));

  test("takes no more than it may", () => using({ maxLength: 6 }, async ({ setup, input }) => {
    input.value = "123\n5678";
    expect(input.value).toBe("123\n56");
    await setup.mockInput.pasteBracketedText("more");
    expect(input.value).toBe("123\n56");
  }));

  test("knows its rows before it is laid out", async () => {
    const written = fc.string({ unit: fc.constantFrom("a", "bc", " ", " ", "\n", "界", "word", "-"), maxLength: 80 });
    await using({ columns: 21, rows: 1_000 }, async ({ setup, input }) => {
      await setup.renderOnce();
      await fc.assert(fc.asyncProperty(written, async (text) => {
        input.value = text;
        const known = input.rowsAt(input.width);
        await setup.renderOnce();
        expect(known).toBe(input.height);
        expect(input.value).toBe(text);
      }), { numRuns: 150 });
    });
  });
});

test("the thumb is as long as what shows, and reaches both ends", () => {
  expect(scrollThumb({ first: 0, visible: 8, total: 8 })).toBeNull();
  fc.assert(fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 400 }), fc.nat(), (visible, more, at) => {
    const total = visible + more;
    const thumb = (first: number) => scrollThumb({ first, visible, total })!;
    const { top, rows } = thumb(at % (more + 1));
    expect(rows).toBeGreaterThanOrEqual(1);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top + rows).toBeLessThanOrEqual(visible);
    expect(thumb(0).top).toBe(0);
    expect(thumb(more).top + rows).toBe(visible);
  }));
});

describe("the composer on the page", () => {
  const at = async (options: HarnessOptions, run: (harness: FlowHarness, settle: () => Promise<string[]>) => Promise<void>) => {
    const harness = await createFlowHarness(options);
    const settle = async () => {
      for (let frame = 0; frame < 3; frame += 1) await harness.setup.renderOnce();
      return harness.setup.captureCharFrame().split("\n");
    };
    try {
      await run(harness, settle);
    } finally {
      await harness.destroy();
    }
  };

  test.each([[60, 24], [80, 24], [120, 40], [100, 14], [60, 12]])("keeps its frame and the status line at %i by %i, however much is written", (width, height) => at({ width, height }, async ({ composer, parts }, settle) => {
    const { left, columns, lines } = tuiPage(width, height);
    for (const text of ["", LONG, `${LONG}\n\n${LONG}\n${LONG}\n${LONG}`, "x".repeat(4 * width)]) {
      composer.value = text;
      const screen = await settle();
      const { y, height: tall } = parts.composer;
      expect(tall).toBe(COMPOSER_ROWS - 1 + Math.min(lines, parts.input.rowsAt(parts.input.width)));
      expect(screen[y]!.slice(left, left + columns)).toBe(`╭${"─".repeat(columns - 2)}╮`);
      expect(screen[y + tall - 1]!.slice(left, left + columns)).toBe(`╰${"─".repeat(columns - 2)}╯`);
      for (let row = y + 1; row < y + tall - 1; row += 1) {
        expect([screen[row]![left], screen[row]![left + columns - 1]]).toEqual(["│", "│"]);
      }
      expect(parts.status.y).toBe(y + tall);
      expect(parts.status.y + 1 + tuiPage(width, height).margin).toBe(height);
    }
  }));

  test("rises over the home screen without moving what stands on it", () => at({ width: 80, height: 24 }, async ({ composer, parts }, settle) => {
    const before = await settle();
    composer.value = LONG;
    const after = await settle();
    expect(parts.composer.height).toBe(5);
    // Only the marker goes: Enter now sends what is written.
    const above = (screen: string[]) => screen.slice(0, parts.composer.y - 1).map((line) => line.replace("›", " "));
    expect(above(after)).toEqual(above(before));
    composer.value = "";
    expect(await settle()).toEqual(before);
  }));

  test("leaves the end of the conversation in view as it grows", () => at({ width: 80, height: 24 }, async ({ ctx, composer }, settle) => {
    for (let turn = 1; turn <= 12; turn += 1) ctx.view.appendEntry({ id: `t${turn}`, kind: "assistant", title: "", body: `Answer number ${turn}.` });
    expect((await settle()).join("\n")).toContain("Answer number 12.");
    composer.value = `${LONG} ${LONG}`;
    const screen = (await settle()).join("\n");
    expect(screen).toContain("Answer number 12.");
    expect(screen.indexOf("Answer number 12.")).toBeLessThan(screen.indexOf("I keep reading"));
  }));

  test("says how to start a line only while there is something to go on from", () => at({}, async ({ ctx, composer }) => {
    expect(ctx.view.idleStatus()).not.toContain("^J");
    composer.value = "Why";
    expect(ctx.view.idleStatus()).toContain("↵ ask · ^J new line");
  }));

  test("celebrations play down to its upper edge, wherever that is", () => at({ width: 80, height: 24 }, async ({ ctx, composer, parts }, settle) => {
    const earned: Celebration = { label: "Quiz passed", marks: [{ lit: true }] };
    for (const text of ["", LONG]) {
      composer.value = text;
      await settle();
      ctx.view.celebrate(earned);
      await settle();
      expect(parts.celebration.visible).toBe(true);
      expect(parts.celebration.y + parts.celebration.height - 1).toBe(parts.composer.y);
    }
  }));

  test("the frame's light runs round all of it", async () => {
    const setup = await createTestRenderer({ width: 60, height: 12, exitOnCtrlC: false });
    try {
      const { composer, input, signal } = createComposerFrame(setup.renderer, theme, new MotionScheduler({ moving: false }));
      setup.renderer.root.add(composer);
      input.rows = 8;
      input.value = LONG;
      await setup.renderOnce();
      await setup.renderOnce();
      expect([signal.width, signal.height]).toEqual([composer.width, composer.height]);
      expect(composer.height).toBeGreaterThan(COMPOSER_ROWS);
    } finally {
      setup.renderer.destroy();
    }
  });
});
