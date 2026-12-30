import { describe, expect, test } from "bun:test";
import { TextAttributes, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiDialogs, type SelectPresentationOptions } from "../src/tui/host/dialogs.js";
import { applyKeySuppression, applyTuiEffects, type TuiEffectHandlers } from "../src/tui/host/effects.js";
import type { TuiFocusArea, TuiInteractionEffect } from "../src/tui/host/interaction.js";
import { createTuiShell } from "../src/tui/host/shell.js";
import { createHostSurface } from "../src/tui/host/surface.js";
import { ASCII_BORDER_CHARS, createTuiTheme } from "../src/tui/host/theme.js";
import { applyVimEdit, type VimEditableInput } from "../src/tui/host/vim-edit.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { createTuiPresentationProfile, type TuiPresentationProfile } from "../src/tui/terminal-profile.js";
import { HandClock } from "./tui-hand-clock.js";
import { createFlowHarness } from "./tui-host-harness.js";

const profile = createTuiPresentationProfile({ NO_COLOR: "1", TERM: "xterm" });
const still = () => new MotionScheduler({ moving: false });

async function mountShell(size = { width: 100, height: 30 }, motion = still(), presentation = profile) {
  const setup = await createTestRenderer({ ...size, exitOnCtrlC: false });
  const theme = createTuiTheme(presentation);
  const parts = createTuiShell(setup.renderer, theme, motion);
  return { setup, theme, motion, parts };
}

describe("createTuiShell", () => {
  test("mounts the shell with nothing but the page on the desk", async () => {
    const { setup, parts } = await mountShell();
    try {
      expect(setup.renderer.root.getChildren().map((child) => child.id)).toEqual(["keating-open-tui"]);
      expect(parts.shell.getChildren()).toEqual([parts.desk]);
      expect(parts.desk.getChildren()).toEqual([parts.page]);
      expect(parts.tour.root.visible).toBe(false);
      expect(parts.workspace.visible).toBe(false);
      expect(parts.signal.activity).toBeNull();
      expect(parts.scroll.content.getChildren()).toEqual([parts.transcript]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("lays out header, tour, home, codebase, workspace, composer and status in order, and celebrations over them", async () => {
    const { setup, parts } = await mountShell();
    try {
      expect(parts.page.getChildren().map((child) => child.id)).toEqual([
        "keating-open-tui-header",
        "keating-open-tui-onboarding",
        "keating-open-tui-home",
        "keating-open-tui-codebase",
        "keating-open-tui-workspace",
        "keating-open-tui-composer",
        "keating-open-tui-status",
        "keating-open-tui-celebration",
      ]);
      // Until something is earned there is nothing over the page, and it takes no room.
      expect(parts.celebration.visible).toBe(false);
      await setup.renderOnce();
      expect(parts.status.y).toBe(29);
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("theme", () => {
  test("without colour, weight tells the roles apart", () => {
    const theme = createTuiTheme(profile);
    expect(profile.design.colorMode).toBe("none");
    expect(theme.type("accent").attributes).not.toBe(theme.type("text").attributes);
    expect(theme.type("muted").attributes).not.toBe(theme.type("text").attributes);
    expect(String(theme.ink("accent"))).toBe(String(theme.ink("text")));
  });

  test("frames are rounded, and plain characters where the terminal has no others", () => {
    const ascii = createTuiPresentationProfile({ NO_COLOR: "1", TERM: "linux", LANG: "C", LC_ALL: "C" });
    expect(createTuiTheme(profile).frame).toEqual({ borderStyle: "rounded" });
    expect(ascii.design.glyphMode).toBe("ascii");
    expect(createTuiTheme(ascii).frame.customBorderChars).toEqual(ASCII_BORDER_CHARS);
  });
});

describe("createTuiDialogs", () => {
  async function mountDialogs({ focus = "composer", panel = 0, size, motion, presentation }: {
    focus?: TuiFocusArea; panel?: number; size?: { width: number; height: number }; motion?: MotionScheduler; presentation?: TuiPresentationProfile;
  } = {}) {
    const { setup, theme, motion: scheduler, parts } = await mountShell(size, motion, presentation);
    const focusLog: TuiFocusArea[] = [];
    let panelWidth = panel;
    let opens = 0;
    let closes = 0;
    const status = { content: "" };
    const dialogs = createTuiDialogs({
      renderer: setup.renderer,
      theme,
      motion: scheduler,
      shell: parts.shell,
      desk: () => ({ left: panelWidth, width: setup.renderer.terminalWidth - panelWidth, height: setup.renderer.terminalHeight }),
      input: parts.input,
      status,
      getFocusArea: () => focus,
      setFocusArea: (area) => { focusLog.push(area); },
      onOpen: () => { opens += 1; },
      onClose: () => { closes += 1; },
    });
    return {
      setup, parts, dialogs, focusLog, status,
      counts: () => ({ opens, closes }),
      setPanelWidth: (width: number) => { panelWidth = width; },
      open: () => parts.shell.getChildren().length - 1,
      screen: async () => { await setup.renderOnce(); return setup.captureCharFrame(); },
      press: async (key: Parameters<typeof setup.mockInput.pressKey>[0]) => { setup.mockInput.pressKey(key); await setup.flush(); },
    };
  }
  type Mounted = Awaited<ReturnType<typeof mountDialogs>>;
  const using = async (options: Parameters<typeof mountDialogs>[0], run: (mounted: Mounted) => Promise<void>) => {
    const mounted = await mountDialogs(options);
    try {
      await run(mounted);
    } finally {
      mounted.setup.renderer.destroy();
    }
  };
  const NINE = Array.from({ length: 9 }, (_, index) => `option ${index + 1}`);

  test("a select dialog opens, cancels to undefined, tears down, and returns focus", () => using({ focus: "transcript" }, async ({ dialogs, open, counts, focusLog }) => {
    const pending = dialogs.presentSelect("Pick", ["alpha", "beta"]);
    expect(dialogs.isOpen()).toBe(true);
    expect(open()).toBe(1);
    expect(counts()).toEqual({ opens: 1, closes: 0 });
    dialogs.cancel();
    expect(await pending).toBeUndefined();
    expect(dialogs.isOpen()).toBe(false);
    expect(open()).toBe(0);
    expect(focusLog).toEqual(["transcript"]);
    expect(counts()).toEqual({ opens: 1, closes: 1 });
  }));

  test("the side panel gets the keyboard back only while it is still there", () => using({ focus: "sidebar", panel: 24 }, async ({ dialogs, focusLog, setPanelWidth }) => {
    const stays = dialogs.presentSelect("Pick", ["alpha"]);
    dialogs.cancel();
    await stays;
    const closed = dialogs.presentSelect("Pick", ["alpha"]);
    setPanelWidth(0);
    dialogs.cancel();
    await closed;
    expect(focusLog).toEqual(["sidebar", "composer"]);
  }));

  test("beside an open side panel a dialog keeps to the page, dims the panel with it, and closes when the panel is clicked", () => using({
    panel: 24, presentation: createTuiPresentationProfile({ TERM: "xterm-256color", COLORTERM: "truecolor", KEATING_THEME: "dark" }),
  }, async ({ setup, parts, dialogs, screen }) => {
    parts.shell.add(new TextRenderable(setup.renderer, { content: "Sessions", fg: "#ffffff", width: 24, height: "100%", flexShrink: 0, zIndex: 1 }), 0);
    const brightness = () => setup.renderer.currentRenderBuffer.buffers.fg[1]!;
    expect(await screen()).toStartWith("Sessions");
    expect(brightness()).toBe(255);
    const pending = dialogs.presentSelect("Pick", ["alpha", "beta"]);
    const lines = (await screen()).split("\n");
    const edges = lines.find((line) => line.includes("Pick"))!;
    // 76 columns are left beside the panel; the frame stands in the middle of them.
    expect([edges.indexOf("╭") - 24, 100 - edges.indexOf("╮") - 1]).toEqual([16, 16]);
    expect(brightness()).toBeLessThan(128);
    await setup.mockMouse.click(3, 10);
    expect(await pending).toBeUndefined();
  }));

  test("an already-aborted signal resolves at once and never shows a dialog", () => using({}, async ({ dialogs, open, counts }) => {
    expect(await dialogs.presentSelect("Pick", ["alpha"], { signal: AbortSignal.abort() })).toBeUndefined();
    expect(open()).toBe(0);
    expect(counts()).toEqual({ opens: 0, closes: 0 });
  }));

  test("aborting while open closes the dialog", () => using({}, async ({ dialogs }) => {
    const controller = new AbortController();
    const pending = dialogs.presentSelect("Pick", ["alpha"], { signal: controller.signal });
    expect(dialogs.isOpen()).toBe(true);
    controller.abort();
    expect(await pending).toBeUndefined();
    expect(dialogs.isOpen()).toBe(false);
  }));

  test("Enter chooses the marked row, which can be another than the first", () => using({}, async ({ dialogs, press }) => {
    const first = dialogs.presentSelect("Pick", ["alpha", "beta"]);
    await press("RETURN");
    expect(await first).toBe("alpha");
    const second = dialogs.presentSelect("Pick", ["alpha", "beta"], { selected: "beta" });
    await press("RETURN");
    expect(await second).toBe("beta");
  }));

  test("shows an option as its row and resolves with the option itself", () => using({}, async ({ dialogs, screen, press }) => {
    const rows = new Map([["/sessions/1.jsonl", { label: "Limits, revisited", detail: "12 messages", hint: "2h", current: true }]]);
    const pending = dialogs.presentSelect("Sessions · this project", ["/sessions/1.jsonl"], { rows });
    const frame = await screen();
    expect(frame).toContain(" Sessions ");
    expect(frame).toContain("This project");
    expect(frame).toMatch(/Limits, revisited {2}12 messages +2h/);
    expect(frame).not.toContain("jsonl");
    await press("RETURN");
    expect(await pending).toBe("/sessions/1.jsonl");
  }));

  test("a short list answers to its numbers and to initials nobody else has", () => using({}, async ({ dialogs, press }) => {
    const rated = dialogs.presentSelect("Rate", ["0 · Again", "1 · Hard", "2 · Good", "Cancel"]);
    await press("2");
    expect(await rated).toBe("2 · Good");
    const confirmed = dialogs.presentSelect("Sure?", ["Yes", "No"]);
    await press("n");
    expect(await confirmed).toBe("No");
    const ambiguous = dialogs.presentSelect("Pick", ["alpha", "avocado", "kiwi"]);
    await press("a");
    await press("k");
    expect(dialogs.isOpen()).toBe(true);
    dialogs.cancel();
    expect(await ambiguous).toBeUndefined();
  }));

  test("a long list opens on its filter, a short one on its rows, and either can be asked for", () => using({}, async ({ dialogs }) => {
    const cases: Array<[string[], SelectPresentationOptions, boolean]> = [
      [NINE, {}, true],
      [["alpha", "beta"], {}, false],
      [NINE, { initialFocus: "list" }, false],
      [["alpha", "beta"], { initialFocus: "filter" }, true],
    ];
    for (const [options, presentation, expected] of cases) {
      const pending = dialogs.presentSelect("Pick", options, presentation);
      expect(dialogs.searchFocused()).toBe(expected);
      dialogs.focusNext();
      expect(dialogs.searchFocused()).toBe(false);
      dialogs.focusPrevious();
      expect(dialogs.searchFocused()).toBe(expected);
      dialogs.cancel();
      await pending;
    }
  }));

  test("typing narrows the list, the arrows move through what is left, and Enter chooses", () => using({}, async ({ setup, dialogs, screen, press }) => {
    const pending = dialogs.presentSelect("Pick", NINE.map((option, index) => (index % 2 ? `${option} even` : option)));
    await setup.mockInput.typeText("even");
    await setup.flush();
    const frame = await screen();
    expect(frame).toContain("4 of 9");
    expect(frame).toContain("option 2 even");
    expect(frame).not.toContain("option 3");
    dialogs.move(1);
    await press("RETURN");
    expect(await pending).toBe("option 4 even");
  }));

  test("a narrowed list closes ranks but still says where each row came from", () => using({}, async ({ setup, dialogs, screen }) => {
    const options = NINE.map((option) => option.replace("option", "model"));
    const rows = new Map(options.map((option, index) => [option, { group: index < 5 ? "Near" : "Far", label: option }]));
    const pending = dialogs.presentSelect("Pick", options, { rows });
    const gap = async () => {
      const lines = (await screen()).split("\n");
      return lines.findIndex((line) => line.includes("model 6")) - lines.findIndex((line) => line.includes("model 5"));
    };
    expect(await gap()).toBe(2);
    await setup.mockInput.typeText("model");
    await setup.flush();
    expect(await gap()).toBe(1);
    expect(await screen()).toMatch(/Near +model 1/);
    expect(await screen()).toMatch(/Far +model 6/);
    dialogs.cancel();
    await pending;
  }));

  test("a list can look further than its own rows for what was typed", () => using({}, async ({ setup, dialogs, screen, press }) => {
    const pending = dialogs.presentSelect("Search", ["one", "two"], {
      initialFocus: "filter",
      find: (query) => (query === "deep" ? [{ option: "two", row: { label: "two", detail: "…what lies deep in it" } }] : []),
    });
    await setup.mockInput.typeText("deep");
    await setup.flush();
    expect(await screen()).toContain("two  …what lies deep in it");
    await press("RETURN");
    expect(await pending).toBe("two");
  }));

  test("the space bar chooses in a list, and types in a filter", () => using({}, async ({ setup, dialogs, press }) => {
    const card = dialogs.presentSelect("Card", ["Reveal answer", "Stop here"]);
    await press(" ");
    expect(await card).toBe("Reveal answer");
    const pending = dialogs.presentSelect("Pick", NINE);
    await setup.mockInput.typeText("option 4");
    await setup.flush();
    expect(dialogs.isOpen()).toBe(true);
    await press("RETURN");
    expect(await pending).toBe("option 4");
  }));

  test("a filter that matches nothing says so and chooses nothing", () => using({}, async ({ setup, dialogs, screen, press }) => {
    const pending = dialogs.presentSelect("Pick", NINE);
    await setup.mockInput.typeText("zebra");
    await setup.flush();
    expect(await screen()).toContain('Nothing matches "zebra"');
    await press("RETURN");
    expect(dialogs.isOpen()).toBe(true);
    dialogs.cancel();
    expect(await pending).toBeUndefined();
  }));

  test("long text scrolls above the choices; a plain list has nothing to scroll", () => using({}, async ({ dialogs, screen }) => {
    const plain = dialogs.presentSelect("Pick", ["alpha"]);
    expect(dialogs.scroll(1)).toBe(false);
    dialogs.cancel();
    await plain;
    const message = Array.from({ length: 60 }, (_, line) => `line ${line + 1}`).join("\n");
    const pending = dialogs.presentSelect("Confirm", ["Yes", "No"], { message });
    const top = await screen();
    expect(top).toContain("line 1 ");
    expect(top).toContain("Yes");
    expect(dialogs.scroll(1)).toBe(true);
    const next = await screen();
    expect(next).not.toContain("line 1 ");
    expect(next).toContain("Yes");
    dialogs.cancel();
    await pending;
  }));

  test("text to read keeps its line breaks and its paths in one piece, in either set of characters", async () => {
    const message = "notes/braking/worked-example.md\n\nThe file leaves the Library but remains recoverable under .keating/state/trash/.";
    for (const env of [{ TERM: "xterm-256color" }, { TERM: "xterm-256color", KEATING_ASCII: "1" }]) {
      await using({ size: { width: 60, height: 24 }, presentation: createTuiPresentationProfile(env) }, async ({ dialogs, screen }) => {
        const pending = dialogs.presentSelect("Move artifact to trash?", ["Keep it", "Move to trash"], { message });
        const lines = (await screen()).split("\n").map((line) => line.replace(/[│|]/g, " ").trim());
        const first = lines.indexOf("notes/braking/worked-example.md");
        expect(lines.slice(first, first + 5)).toEqual([
          "notes/braking/worked-example.md", "", "The file leaves the Library but remains", "recoverable under .keating/state/trash/.", "",
        ]);
        dialogs.cancel();
        await pending;
      });
    }
  });

  test("a panel stays open while it deals with its choices, and shows how they read now", () => using({}, async ({ dialogs, screen, press }) => {
    let on = false;
    const rows = () => new Map([["retry", { label: "Automatic retry", hint: on ? "on" : "off" }], ["close", { label: "Close" }]]);
    const pending = dialogs.presentSelect("Settings", ["retry", "close"], {
      rows: rows(),
      keepOpen: async (option) => {
        if (option !== "retry") return undefined;
        on = !on;
        return rows();
      },
    });
    expect(await screen()).toMatch(/Automatic retry +off/);
    await press("RETURN");
    expect(await screen()).toMatch(/Automatic retry +on/);
    expect(dialogs.isOpen()).toBe(true);
    await press("c");
    expect(await pending).toBe("close");
  }));

  test("several choices are marked and taken back in place, and it closes only once something is chosen", () => using({}, async ({ dialogs, screen, press }) => {
    const { ctx, state, destroy } = await createFlowHarness();
    try {
      const pending = createHostSurface({ state, view: ctx.view, dialogs }).presentChoices("Question 1 of 2\nWhich have horns?", ["a · A sheep", "b · A hen", "c · A goat"]);
      const rows = async () => (await screen()).split("\n").flatMap((line) => /│\s+((?:● )?(?:[abc]  \S.*?|Done.*?))\s*│/.exec(line)?.[1] ?? []);
      expect(await rows()).toEqual(["a  A sheep", "b  A hen", "c  A goat", expect.stringMatching(/^Done +choose at least one$/)]);
      await press("d");
      expect(dialogs.isOpen()).toBe(true);
      for (const key of ["c", "b", "a", "b"]) await press(key);
      expect(await rows()).toEqual(["● a  A sheep", "b  A hen", "● c  A goat", expect.stringMatching(/^Done +2 chosen$/)]);
      await press("d");
      // In the order they were given, not in the one they were marked in.
      expect(await pending).toEqual(["a · A sheep", "c · A goat"]);
    } finally {
      await destroy();
    }
  }));

  test("a panel that cannot deal with a choice closes and says why", () => using({}, async ({ dialogs, press, open }) => {
    const pending = dialogs.presentSelect("Settings", ["retry", "close"], { keepOpen: async () => { throw new Error("Pi went away"); } });
    pending.catch(() => {});
    await press("RETURN");
    await expect(pending).rejects.toThrow("Pi went away");
    expect(open()).toBe(0);
  }));

  test("a dialog over another takes the keys and gives them back", () => using({ focus: "transcript" }, async ({ dialogs, counts, focusLog, open, press }) => {
    const beneath = dialogs.presentSelect("Settings", ["model", "close"]);
    const above = dialogs.presentSelect("Models", ["alpha", "beta"]);
    expect(open()).toBe(2);
    await press("b");
    expect(await above).toBe("beta");
    expect(open()).toBe(1);
    expect(focusLog).toEqual([]);
    expect(counts().closes).toBe(0);
    await press("c");
    expect(await beneath).toBe("close");
    expect(focusLog).toEqual(["transcript"]);
    expect(counts().closes).toBe(1);
  }));

  test("a click outside closes the topmost dialog, a click inside does not", () => using({}, async ({ setup, dialogs, screen }) => {
    const pending = dialogs.presentSelect("Pick", ["alpha", "beta"]);
    const edge = (await screen()).split("\n").findIndex((line) => line.includes(" Pick "));
    await setup.mockMouse.click(50, edge);
    expect(dialogs.isOpen()).toBe(true);
    await setup.mockMouse.click(0, 0);
    expect(dialogs.isOpen()).toBe(false);
    expect(await pending).toBeUndefined();
  }));

  test("stays on the desk at every size the terminal can take", () => using({ size: { width: 120, height: 40 } }, async ({ setup, dialogs, screen }) => {
    const pending = dialogs.presentSelect("Library · newest first", NINE);
    for (const [width, height] of [[120, 40], [80, 24], [60, 24], [100, 14], [44, 12]] as const) {
      setup.resize(width, height);
      const frame = await screen();
      const lines = frame.split("\n");
      expect(frame).toContain(" Library ");
      expect(frame).toContain("option 1");
      expect(lines.some((line) => line.includes("↵ choose"))).toBe(true);
      expect(lines.filter((line) => /[╭╰]/.test(line)).length).toBeGreaterThanOrEqual(2);
    }
    dialogs.cancel();
    await pending;
  }));

  test("prints what was cut from the selected row in full, from the first frame and only for that row", () => using({ size: { width: 80, height: 24 } }, async ({ dialogs, screen, press }) => {
    const about = "Six short lessons on reasons, objections and what follows from what.";
    void dialogs.presentSelect("Courses", ["argument", "limits"], { rows: new Map([
      ["argument", { label: "The shape of an argument", detail: about, hint: "3 lessons" }],
      ["limits", { label: "Limits", detail: "Near a point", hint: "1 lesson" }],
    ]) });
    expect(await screen()).toContain(about);
    await press("ARROW_DOWN");
    expect(await screen()).not.toContain(about);
    dialogs.cancel();
  }));

  test("on a short terminal a list that has to scroll gives the cut words one line, and says that there is more", () => using({ size: { width: 80, height: 24 } }, async ({ dialogs, screen }) => {
    const about = "word ".repeat(40).trim();
    const under = async (options: string[]) => {
      const pending = dialogs.presentSelect("Commands", options, { rows: new Map([[options[0]!, { label: "/improve", detail: about }]]) });
      const [, ...lines] = (await screen()).split("\n").filter((line) => line.includes("word"));
      dialogs.cancel();
      await pending;
      return lines;
    };
    expect(await under(["improve"])).toHaveLength(3);
    const long = await under(["improve", ...Array.from({ length: 30 }, (_, index) => `option ${index + 1}`)]);
    expect(long).toHaveLength(1);
    expect(long[0]).toContain("…");
  }));

  test("takes keys from its first frame and is at rest when it has unfolded", async () => {
    const clock = new HandClock();
    await using({ motion: new MotionScheduler({ moving: true, clock }) }, async ({ dialogs, press }) => {
      const pending = dialogs.presentSelect("Pick", ["alpha", "beta"]);
      expect(clock.timers).toBe(1);
      await press("b");
      expect(await pending).toBe("beta");
      expect(clock.timers).toBe(0);
      const again = dialogs.presentSelect("Pick", ["alpha", "beta"]);
      clock.advance(1_000);
      expect(clock.timers).toBe(0);
      dialogs.cancel();
      await again;
    });
  });

  test("an answer left halfway moves to the composer, under what is there", () => using({}, async ({ setup, parts, dialogs, status }) => {
    const leave = async (typed: string, prefill?: string, keepDraft = true) => {
      const pending = dialogs.presentTextInput("Your answer", prefill, undefined, { keepDraft, breaks: "keep" });
      await setup.mockInput.typeText(typed);
      dialogs.cancel();
      expect(await pending).toBeUndefined();
      return parts.input.value;
    };
    expect(await leave("my draft")).toBe("my draft");
    expect(status.content).toBe("What you wrote is in the composer");
    expect(await leave(" and more", "notes")).toBe("my draft\nnotes and more");
    status.content = "";
    // Nothing was written, or it was never meant for the tutor.
    expect(await leave("", "notes")).toBe("my draft\nnotes and more");
    expect(await leave("  ")).toBe("my draft\nnotes and more");
    expect(await leave("Ada", undefined, false)).toBe("my draft\nnotes and more");
    expect(status.content).toBe("");
  }));

  test("a passage has room from the start, grows with its text and keeps its lines", () => using({ size: { width: 80, height: 24 } }, async ({ setup, dialogs, screen }) => {
    const pending = dialogs.presentTextInput("Your answer\nWhy does the proof work?", undefined, undefined, { breaks: "keep" });
    const box = async () => {
      const lines = (await screen()).split("\n");
      const [top, bottom] = [lines.findIndex((line) => line.includes("Your answer")), lines.findIndex((line) => line.includes("↵ done"))];
      return { rows: bottom - top - 1, words: lines.slice(top + 1, bottom).map((line) => line.replace(/^.*?│|│.*$/g, "").trim()) };
    };
    const empty = await box();
    expect(empty.words).toEqual(["", "Why does the proof work?", "", "› Write here…", "", "", ""]);
    expect(await screen()).toContain("↵ done   ^J new line   esc close");
    for (const word of ["one", "two", "three", "four"]) {
      await setup.mockInput.typeText(word);
      if (word !== "four") setup.mockInput.pressKey("LINEFEED");
    }
    const full = await box();
    expect(full.words).toEqual(["", "Why does the proof work?", "", "› one", "two", "three", "four", ""]);
    expect(full.rows).toBe(empty.rows + 1);
    setup.mockInput.pressEnter();
    await setup.flush();
    expect(await pending).toBe("one\ntwo\nthree\nfour");
  }));

  test("what to keep to while writing stands under the question, and is quieter than it", () => using({ size: { width: 80, height: 24 } }, async ({ setup, dialogs, screen }) => {
    const pending = dialogs.presentTextInput("Question 2 of 3\nBayes turns a ___ into a ___", undefined, undefined, { breaks: "keep", message: "Write one line for each of the 2 blanks." });
    const lines = (await screen()).split("\n");
    const at = (words: string) => lines.findIndex((line) => line.includes(words));
    expect(at("Write one line")).toBe(at("Bayes turns") + 2);
    expect(at("Write here…")).toBe(at("Write one line") + 2);
    const styles = new Map(setup.captureSpans().lines.flatMap(({ spans }) => spans.map(({ text, attributes }) => [text.trim(), attributes] as const)));
    expect(styles.get("Bayes turns a ___ into a ___")! & TextAttributes.BOLD).toBe(TextAttributes.BOLD);
    expect(styles.get("Write one line for each of the 2 blanks.")! & TextAttributes.BOLD).toBe(0);
    dialogs.cancel();
    await pending;
  }));

  test.each([[60, 24], [80, 24], [120, 40], [60, 12]])("whatever is written into it, a text dialog keeps its frame at %i by %i", (width, height) => using({ size: { width, height } }, async ({ setup, dialogs, screen }) => {
    for (const presentation of [{}, { breaks: "keep" }, { secret: true }] as const) {
      const pending = dialogs.presentTextInput("Rename the session", undefined, undefined, presentation);
      await setup.mockInput.pasteBracketedText("a rather long name that says what it was about ".repeat(30));
      const lines = (await screen()).split("\n");
      const top = lines.findIndex((line) => line.includes("Rename the session"));
      const [left, right] = [lines[top]!.indexOf("╭"), lines[top]!.lastIndexOf("╮")];
      const bottom = lines.findIndex((line, row) => row > top && line[left] === "╰");
      expect(bottom).toBeGreaterThan(top + 1);
      expect(lines[bottom]).toContain("↵ done");
      for (const line of lines.slice(top + 1, bottom)) expect([line[left], line[right]]).toEqual(["│", "│"]);
      dialogs.cancel();
      await pending;
    }
  }));

  test("a long filter stays inside the frame too", () => using({ size: { width: 60, height: 24 } }, async ({ setup, dialogs, screen }) => {
    const pending = dialogs.presentSelect("Pick", NINE);
    await setup.mockInput.typeText("nothing that anybody has ever called a thing by any name at all");
    const lines = (await screen()).split("\n");
    const top = lines.findIndex((line) => line.includes("Pick"));
    const right = lines[top]!.lastIndexOf("╮");
    expect(lines.slice(top + 1, top + 4).map((line) => line[right])).toEqual(["│", "│", "│"]);
    expect(lines[top + 2]).toContain("0 of 9");
    dialogs.cancel();
    await pending;
  }));

  test("a secret is never drawn, only counted, and never lands in the composer", () => using({}, async ({ setup, parts, dialogs, status, screen }) => {
    const pending = dialogs.presentTextInput("API key", undefined, "Paste the key", { secret: true, breaks: "drop" });
    expect(await screen()).toContain("Paste the key");
    await setup.mockInput.typeText("hunter2");
    await setup.flush();
    const frame = await screen();
    expect(frame).not.toContain("hunter2");
    expect(frame).toContain("7 characters");
    dialogs.cancel();
    expect(await pending).toBeUndefined();
    expect(parts.input.value).toBe("");
    expect(status.content).toBe("");
  }));

  test("a text dialog submits its value on Enter", () => using({}, async ({ dialogs, press }) => {
    const pending = dialogs.presentTextInput("Name", "ada");
    await press("RETURN");
    expect(await pending).toBe("ada");
    expect(dialogs.isOpen()).toBe(false);
  }));

  test("repeated dialogs leave nothing on the desk", () => using({}, async ({ dialogs, open }) => {
    for (let round = 0; round < 5; round += 1) {
      const pending = dialogs.presentSelect("Pick", NINE);
      dialogs.cancel();
      await pending;
    }
    expect(open()).toBe(0);
  }));
});

describe("applyTuiEffects", () => {
  function recorder() {
    const calls: string[] = [];
    const handlers: TuiEffectHandlers = {
      cancelDialog: () => calls.push("cancelDialog"),
      scrollDialog: (d) => calls.push(`scrollDialog:${d}`),
      moveDialogSelection: (d) => calls.push(`moveDialogSelection:${d}`),
      focusDialog: (d) => calls.push(`focusDialog:${d}`),
      abortProviderLogin: () => calls.push("abortProviderLogin"),
      setStatus: (t) => calls.push(`setStatus:${t}`),
      applyFocus: (a) => calls.push(`applyFocus:${a}`),
      scrollTranscript: (d) => calls.push(`scrollTranscript:${d}`),
      toggleSidebar: () => calls.push("toggleSidebar"),
      showFilePicker: () => calls.push("showFilePicker"),
      completeCommand: () => calls.push("completeCommand"),
      beginLeader: () => calls.push("beginLeader"),
      endLeader: (o) => calls.push(`endLeader:${o.kind}`),
      paintVimMode: (m) => calls.push(`paintVimMode:${m}`),
      vimEdit: (a) => calls.push(`vimEdit:${a}`),
      renderOnboarding: () => calls.push("renderOnboarding"),
      finishOnboarding: (o) => calls.push(`finishOnboarding:${o}`),
      moveHomeSelection: (d) => calls.push(`moveHomeSelection:${d}`),
      chooseHomeSelection: () => calls.push("chooseHomeSelection"),
      invoke: (c) => calls.push(`invoke:${c}`),
    };
    return { calls, handlers };
  }

  test("routes every effect type to its handler, in order", () => {
    const { calls, handlers } = recorder();
    const effects: TuiInteractionEffect[] = [
      { type: "abort-provider-login" },
      { type: "dialog-cancel" },
      { type: "dialog-scroll", direction: -1 },
      { type: "dialog-move", direction: 1 },
      { type: "dialog-focus", direction: "previous" },
      { type: "status", text: "hi" },
      { type: "focus-apply", area: "sidebar" },
      { type: "transcript-scroll", direction: 1 },
      { type: "toggle-sidebar" },
      { type: "show-file-picker" },
      { type: "complete-command" },
      { type: "leader-begin" },
      { type: "leader-end", outcome: { kind: "cancel" } },
      { type: "vim-mode", mode: "normal" },
      { type: "vim-edit", action: "undo" },
      { type: "onboarding-render" },
      { type: "onboarding-finish", outcome: "skipped" },
      { type: "home-move", direction: 1 },
      { type: "home-choose" },
      { type: "invoke", command: "palette" },
    ];
    applyTuiEffects(effects, handlers);
    expect(calls).toEqual([
      "abortProviderLogin", "cancelDialog", "scrollDialog:-1", "moveDialogSelection:1", "focusDialog:previous", "setStatus:hi",
      "applyFocus:sidebar", "scrollTranscript:1", "toggleSidebar", "showFilePicker", "completeCommand", "beginLeader", "endLeader:cancel",
      "paintVimMode:normal", "vimEdit:undo", "renderOnboarding", "finishOnboarding:skipped",
      "moveHomeSelection:1", "chooseHomeSelection", "invoke:palette",
    ]);
  });

  test("key suppression maps none/default/all onto preventDefault and stopPropagation", () => {
    const run = (suppress: "none" | "default" | "all") => {
      const log: string[] = [];
      applyKeySuppression({ preventDefault: () => log.push("prevent"), stopPropagation: () => log.push("stop") }, suppress);
      return log;
    };
    expect(run("none")).toEqual([]);
    expect(run("default")).toEqual(["prevent"]);
    expect(run("all")).toEqual(["prevent", "stop"]);
  });
});

describe("applyVimEdit", () => {
  test("each edit action drives exactly the matching input method; mode actions do nothing", () => {
    const calls: string[] = [];
    const input: VimEditableInput = {
      moveCursorLeft: () => calls.push("left"),
      moveCursorRight: () => calls.push("right"),
      moveCursorUp: () => calls.push("up"),
      moveCursorDown: () => calls.push("down"),
      gotoLineStart: () => calls.push("home"),
      gotoLineTextEnd: () => calls.push("end"),
      moveWordForward: () => calls.push("wordf"),
      moveWordBackward: () => calls.push("wordb"),
      deleteChar: () => calls.push("delete"),
      openLine: () => calls.push("open"),
      undo: () => calls.push("undo"),
    };
    const expected: Array<[Parameters<typeof applyVimEdit>[1], string[]]> = [
      ["move-left", ["left"]], ["move-right", ["right"]], ["append", ["right"]],
      ["move-up", ["up"]], ["move-down", ["down"]], ["line-home", ["home"]], ["line-end", ["end"]],
      ["word-forward", ["wordf"]], ["word-backward", ["wordb"]], ["delete", ["delete"]], ["undo", ["undo"]],
      ["open-line", ["open"]], ["insert", []], ["escape", []],
    ];
    for (const [action, effect] of expected) {
      calls.length = 0;
      applyVimEdit(input, action);
      expect(calls).toEqual(effect);
    }
  });
});
