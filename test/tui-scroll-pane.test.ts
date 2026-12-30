import { describe, expect, test } from "bun:test";
import { BoxRenderable, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { showTranscriptSearch } from "../src/tui/host/flows/pickers.js";
import { ScrollPane, rowWithin } from "../src/tui/host/scroll-pane.js";
import { createTuiTheme } from "../src/tui/host/theme.js";
import { PAGE_MARGIN, tuiPage } from "../src/tui/page.js";
import { scrollThumb } from "../src/tui/scroll-thumb.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";
import type { TranscriptEntry } from "../src/tui/view-model.js";
import { teachingConversation, workedDerivation } from "../textbook/fixtures.js";
import { choose, createFlowHarness, type FlowHarness, type HarnessOptions } from "./tui-host-harness.js";

const WIDTH = 30;
const ROWS = 10;

/** A pane of ten rows with `count` numbered lines in it. */
async function mountPane(count: number, env: Record<string, string> = { NO_COLOR: "1", TERM: "xterm" }) {
  const setup = await createTestRenderer({ width: WIDTH, height: ROWS + 2, exitOnCtrlC: false });
  const pane = new ScrollPane(setup.renderer, { theme: createTuiTheme(createTuiPresentationProfile(env)), width: "100%", height: ROWS });
  const text = new TextRenderable(setup.renderer, { content: Array.from({ length: count }, (_, line) => `line ${line}`).join("\n") });
  pane.add(text);
  setup.renderer.root.add(new BoxRenderable(setup.renderer, { height: 1 }));
  setup.renderer.root.add(pane);
  const frame = async () => {
    await setup.renderOnce();
    return setup.captureCharFrame().split("\n").slice(1, 1 + ROWS);
  };
  return {
    setup, pane, frame,
    /** What stands in the last column. */
    edge: async () => (await frame()).map((line) => line[WIDTH - 1]).join(""),
    firstLine: async () => (await frame())[0]!.trim().replace(/\s*[▐|]$/, ""),
  };
}

const thumbed = (count: number, first: number, glyph = "▐") => {
  const thumb = scrollThumb({ first, visible: ROWS, total: count });
  return Array.from({ length: ROWS }, (_, row) => (thumb && row >= thumb.top && row < thumb.top + thumb.rows ? glyph : " ")).join("");
};

describe("ScrollPane", () => {
  test.each([1, 9, 10])("has nothing to show beside %i lines, not even in its first frame", async (count) => {
    const { setup, edge } = await mountPane(count);
    expect(await edge()).toBe(" ".repeat(ROWS));
    setup.renderer.destroy();
  });

  test.each([11, 15, 20, 40, 400])("shows how much of %i lines is in view, and where", async (count) => {
    const { setup, pane, edge, firstLine } = await mountPane(count);
    expect(await edge()).toBe(thumbed(count, 0));
    for (const first of [1, Math.floor((count - ROWS) / 2), count - ROWS]) {
      pane.scrollTop = first;
      expect(await edge()).toBe(thumbed(count, first));
      expect(await firstLine()).toBe(`line ${first}`);
    }
    // It lies over the pane instead of taking a column from what is read.
    expect(pane.viewport.width).toBe(WIDTH);
    setup.renderer.destroy();
  });

  test("the thumb is drawn in plain characters too", async () => {
    const { setup, edge } = await mountPane(20, { NO_COLOR: "1", TERM: "linux", KEATING_ASCII: "1" });
    expect(await edge()).toBe(thumbed(20, 0, "|"));
    setup.renderer.destroy();
  });

  test("the thumb can be dragged from one end to the other", async () => {
    const { setup, pane, edge, frame } = await mountPane(40);
    await frame();
    const x = WIDTH - 1;
    await setup.mockMouse.drag(x, 1, x, ROWS);
    expect(pane.scrollTop).toBe(30);
    expect(await edge()).toBe(thumbed(40, 30));
    // Three rows long, it has seven to travel for thirty lines.
    await setup.mockMouse.drag(x, ROWS, x, ROWS - 4);
    expect(pane.scrollTop).toBe(Math.round(30 - (4 * 30) / 7));
    // OpenTUI finds what was dragged again with the next frame.
    await frame();
    await setup.mockMouse.drag(x, ROWS - 4, x, 0);
    expect(pane.scrollTop).toBe(0);
    setup.renderer.destroy();
  });

  test("a press beside the thumb brings it there, and a press on the text does not", async () => {
    const { setup, pane, frame } = await mountPane(41);
    await frame();
    await setup.mockMouse.click(WIDTH - 1, ROWS);
    expect(pane.scrollTop).toBe(31);
    await setup.mockMouse.click(WIDTH - 1, 1);
    expect(pane.scrollTop).toBe(0);
    await setup.mockMouse.click(4, ROWS);
    expect(pane.scrollTop).toBe(0);
    setup.renderer.destroy();
  });

  test("the wheel turns over the text and over the thumb", async () => {
    const { setup, pane, frame } = await mountPane(40);
    await frame();
    await setup.mockMouse.scroll(4, 4, "down");
    const once = pane.scrollTop;
    expect(once).toBeGreaterThan(0);
    await setup.mockMouse.scroll(WIDTH - 1, 1, "down");
    expect(pane.scrollTop).toBeGreaterThan(once);
    setup.renderer.destroy();
  });
});

const said = (id: string, kind: TranscriptEntry["kind"], body: string): TranscriptEntry => ({ id, kind, title: "", body });
const turns = (count: number) => Array.from({ length: count }, (_, turn) => (
  said(`turn-${turn}`, turn % 2 ? "assistant" : "user", `Turn ${turn} begins here.\n\nIt says a little more after that.`)
));

describe("reading back in a conversation", () => {
  const at = async (options: HarnessOptions, run: (harness: FlowHarness, settle: () => Promise<string[]>) => Promise<void>) => {
    const harness = await createFlowHarness({ width: 80, height: 24, ...options });
    const settle = async () => {
      // Markdown is styled a moment after it has been laid out.
      for (let frame = 0; frame < 3; frame += 1) {
        await harness.setup.renderOnce();
        await Bun.sleep(5);
      }
      return harness.setup.captureCharFrame().split("\n");
    };
    try {
      await run(harness, settle);
    } finally {
      await harness.destroy();
    }
  };
  const answer = (words: number) => said("assistant-streaming", "assistant", "word ".repeat(words));
  const mark = (screen: string[]) => /[↓v] (?:more|new) below/.exec(screen.join("\n"))?.[0];

  test("what arrives leaves the learner where they are, and says that it is there", () => at({}, async ({ ctx: { view, surface }, state, parts: { scroll } }, settle) => {
    for (const turn of turns(12)) view.appendEntry(turn);
    expect(mark(await settle())).toBeUndefined();
    expect(scroll.atEnd).toBe(true);

    view.scrollTranscript(-1);
    view.scrollTranscript(-1);
    const { scrollTop } = scroll;
    const before = await settle();
    expect(mark(before)).toBe("↓ more below");
    surface.setHeaderState({ busy: true });
    for (const words of [40, 90, 140]) {
      surface.setStreaming(answer(words));
      await Bun.sleep(45);
      const during = await settle();
      expect(scroll.scrollTop).toBe(scrollTop);
      expect(during.slice(2, 10)).toEqual(before.slice(2, 10).map((line, row) => line.slice(0, 77) + during[2 + row]!.slice(77)));
      expect(mark(during)).toBe("↓ new below");
    }
    surface.setStreaming(null);
    surface.appendEntry({ ...answer(140), id: "answer" });
    surface.appendEntry(said("tool", "tool", "notes.md"));
    surface.setHeaderState({ busy: false });
    expect(mark(await settle())).toBe("↓ new below");
    expect(scroll.scrollTop).toBe(scrollTop);
    expect(state.entries).toHaveLength(14);
  }));

  test("with the end in view, the page goes along with the answer", () => at({}, async ({ ctx: { view, surface }, parts: { scroll } }, settle) => {
    for (const turn of turns(12)) view.appendEntry(turn);
    await settle();
    surface.setHeaderState({ busy: true });
    // Back at the end after a look at what was said before.
    view.scrollTranscript(-1);
    view.scrollTranscript(1);
    for (const words of [40, 90, 140]) {
      surface.setStreaming(answer(words));
      await Bun.sleep(45);
      expect(mark(await settle())).toBeUndefined();
      expect(scroll.atEnd).toBe(true);
    }
  }));

  test("what the learner does brings them to it", () => at({}, async ({ ctx: { view, surface }, parts: { scroll } }, settle) => {
    for (const turn of turns(12)) view.appendEntry(turn);
    await settle();
    const away = async () => {
      view.scrollTranscript(-1);
      await settle();
      expect(scroll.atEnd).toBe(false);
    };
    await away();
    surface.setHeaderState({ busy: true });
    view.appendEntry(said("question", "user", "And then?"));
    expect((await settle()).join("\n")).toContain("And then?");
    expect(scroll.atEnd).toBe(true);
    surface.setHeaderState({ busy: false });

    await away();
    surface.appendEntry(said("quiz", "artifact", "Quiz submitted"));
    await settle();
    expect(scroll.atEnd).toBe(true);

    // Another session is read from its end, however far back the last one was.
    await away();
    surface.hydrateEntries(turns(30).map((turn) => ({ ...turn, id: `other-${turn.id}` })));
    expect((await settle()).join("\n")).toContain("Turn 29 begins here.");
    expect(scroll.atEnd).toBe(true);
  }));

  test("the band of a question ends in one line beside the thumb", () => at({ env: { TERM: "xterm-256color", COLORTERM: "truecolor" } }, async ({ ctx: { view }, setup }, settle) => {
    for (const turn of turns(12)) view.appendEntry(turn);
    await settle();
    view.scrollTranscript(-1);
    await settle();
    const rows = setup.captureSpans().lines.map(({ spans }) => spans.map(({ text, bg }) => ({ text, bg: bg.toString() })));
    const beside = rows.flatMap((spans) => spans.flatMap(({ text }, at) => (text.startsWith("▐") ? [{ thumb: spans[at]!.bg, before: spans[at - 1]!.bg }] : [])));
    expect(new Set(beside.map(({ before }) => before)).size).toBe(2);
    expect(new Set(beside.map(({ thumb }) => thumb)).size).toBe(1);
  }));

  test("a click on the mark goes to the end, and the mark stands where it covers nothing", () => at({}, async ({ ctx: { view }, setup, parts: { scroll } }, settle) => {
    for (const turn of turns(12)) view.appendEntry(turn);
    await settle();
    view.scrollTranscript(-1);
    const screen = await settle();
    const { left, columns, header, rows } = tuiPage(80, 24);
    const row = screen.findIndex((line) => line.includes("↓ more below"));
    expect(row).toBe(header + rows);
    expect(screen[row]!.trimEnd()).toHaveLength(left + columns - PAGE_MARGIN);
    expect(screen[row]!.trim()).toBe("↓ more below");
    await setup.mockMouse.click(screen[row]!.indexOf("more"), row);
    expect(mark(await settle())).toBeUndefined();
    expect(scroll.atEnd).toBe(true);
  }));

  test("a terminal with no row to spare does without the mark", () => at({ height: 16 }, async ({ ctx: { view }, parts: { scroll } }, settle) => {
    for (const turn of turns(12)) view.appendEntry(turn);
    await settle();
    view.scrollTranscript(-1);
    expect(mark(await settle())).toBeUndefined();
    expect(scroll.atEnd).toBe(false);
  }));

  test("the line at the top stays there when the page gets another width", () => at({ width: 120, height: 40 }, async ({ ctx: { view }, setup, parts: { scroll, transcript } }, settle) => {
    const conversation = [...teachingConversation, ...workedDerivation, ...teachingConversation, ...workedDerivation];
    conversation.forEach((entry, index) => view.appendEntry({ ...entry, id: `entry-${index}` }));
    await settle();
    const blocks = [...transcript.blocks()].filter((block) => rowWithin(scroll.content, block) < scroll.scrollHeight - scroll.viewport.height - 4);
    expect(blocks.length).toBeGreaterThan(12);
    for (const block of blocks.filter((_, index) => index % 4 === 1)) {
      scroll.reveal(block);
      await settle();
      for (const [width, height] of [[66, 40], [92, 24], [120, 40]] as const) {
        setup.resize(width, height);
        // Already in the first frame, so that nothing jumps.
        await setup.renderOnce();
        expect(Math.abs(rowWithin(scroll.content, block) - scroll.scrollTop)).toBeLessThanOrEqual(1);
        await settle();
        expect(rowWithin(scroll.content, block)).toBe(scroll.scrollTop);
      }
    }
  }), 20_000);

  test("a search ends on the passage it found", () => at({}, async ({ ctx, script, parts: { scroll, transcript } }, settle) => {
    const { view } = ctx;
    const long = Array.from({ length: 40 }, (_, line) => `Paragraph ${line} of a long answer that goes on for a while.`).join("\n\n");
    for (const turn of turns(14)) view.appendEntry(turn);
    view.appendEntry(said("long", "assistant", long));
    for (const turn of turns(14)) view.appendEntry({ ...turn, id: `later-${turn.id}` });
    await settle();
    const search = async (query: string, option: string) => {
      script((call) => {
        if (call.kind !== "select") throw new Error("The search is a list.");
        call.presentation.find?.(query);
        return choose(option)(call);
      });
      await showTranscriptSearch(ctx);
      return settle();
    };
    // Shorter than the page: from its beginning, although the words come later.
    const short = await search("a little more", "Turn 5 begins");
    expect(short[scroll.viewport.y]).toContain("Turn 5 begins here.");
    // Longer: the words themselves, with some of what leads up to them.
    const found = await search("PARAGRAPH 27 of", "Paragraph 0");
    const row = found.findIndex((line) => line.includes("Paragraph 27 of"));
    expect(row).toBe(scroll.viewport.y + Math.floor(scroll.viewport.height / 3));
    expect(found.join("\n")).toContain("Paragraph 25 of");
    // Without words to look for, the entry's first line.
    expect((await search("", "Paragraph 0"))[scroll.viewport.y]).toContain("Paragraph 0 of");
    expect(ctx.view.status.content).toStartWith("Entry 15 of 29 · ");
    expect(transcript.lineOf("long", ["no such words"])).toBe(0);
  }));

  test("knows the line a phrase is printed on, past line breaks and wide letters", () => at({ width: 40 }, async ({ ctx: { view }, parts: { scroll, transcript } }, settle) => {
    view.appendEntry(said("wide", "user", "日本語で 考える ことは、日本語で 学ぶ ことです。それは 新しい 考え方です。\n\nThen some English words, the last of which is *remarkable* indeed."));
    const page = (await settle()).slice(scroll.viewport.y);
    for (const phrase of ["日本語で", "新しい", "remarkable", "indeed"]) {
      const line = page.findIndex((words) => words.includes(phrase));
      expect(line).toBeGreaterThan(0);
      expect(rowWithin(scroll.content, transcript.getEntryRenderable("wide")!) + transcript.lineOf("wide", [phrase])).toBe(line);
    }
  }));
});
