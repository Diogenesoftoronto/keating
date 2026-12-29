import { describe, expect, test } from "bun:test";
import { TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

import { createTuiTheme } from "../src/tui/host/theme.js";
import {
  SacredSidebar,
  createSacredSidebar,
  type SacredSidebarOptions,
} from "../src/tui/sacred-sidebar.js";
import { createTuiPresentationProfile } from "../src/tui/terminal-profile.js";

const COLOR = { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_CA.UTF-8" };
const theme = createTuiTheme(createTuiPresentationProfile(COLOR));

interface SessionValue {
  id: string;
  lineage: readonly string[];
}

const SESSION_VALUES: readonly SessionValue[] = [
  { id: "root-session-opaque", lineage: [] },
  { id: "fork-session-opaque", lineage: ["root-session-opaque"] },
];

function sidebarOptions(overrides: Partial<SacredSidebarOptions<SessionValue>> = {}): SacredSidebarOptions<SessionValue> {
  return {
    id: "test-sacred-sidebar",
    theme,
    width: 34,
    minWidth: 18,
    maxWidth: 38,
    identity: "Ada Lovelace",
    navigation: [
      { id: "new", label: "New lesson", hint: ":n" },
      { id: "settings", label: "Settings" },
    ],
    sessions: [
      { row: { label: "Root session", hint: "2h", current: true }, value: SESSION_VALUES[0]! },
      { row: { lead: "└ ", label: "Forked session", hint: "1h" }, value: SESSION_VALUES[1]! },
    ],
    activity: [{ mark: "→", label: "read finished" }, { mark: "▣", label: "quiz ready" }],
    ...overrides,
  };
}

type Setup = Awaited<ReturnType<typeof createTestRenderer>>;

async function mounted(
  size: { width: number; height: number },
  overrides: Partial<SacredSidebarOptions<SessionValue>>,
  run: (setup: Setup, sidebar: SacredSidebar<SessionValue>, lines: () => Promise<string[]>) => Promise<void>,
): Promise<void> {
  const setup = await createTestRenderer({ ...size, kittyKeyboard: true, exitOnCtrlC: false });
  const sidebar = createSacredSidebar(setup.renderer, sidebarOptions(overrides));
  setup.renderer.root.add(sidebar.root);
  try {
    await run(setup, sidebar, async () => {
      await setup.flush();
      return setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
    });
  } finally {
    sidebar.destroy();
    setup.renderer.destroy();
  }
}

/** Colours of the cells a word is printed in. */
function cellOf(setup: Setup, word: string) {
  const span = setup.captureSpans().lines.flatMap((line) => line.spans).find((candidate) => candidate.text.includes(word));
  expect(span, `expected a span containing ${word}`).toBeDefined();
  return span!;
}

describe("SacredSidebar", () => {
  test("hangs its name, headings, lists and events from the page's own columns, without a box", () => mounted({ width: 60, height: 22 }, {}, async (setup, sidebar, lines) => {
    const frame = await lines();
    const row = (text: string) => frame.find((line) => line.includes(text)) ?? "";
    for (const words of ["Ada Lovelace", "Actions", "New lesson", "Sessions", "Root session", "Recent", "read finished"]) {
      expect(row(words).indexOf(words)).toBe(4);
    }
    // Labels read as words; the shortcut and the age sit flush right.
    expect(row("New lesson")).toMatch(/New lesson +:n/);
    expect(row("Root session")).toMatch(/^ {2}● Root session +2h/);
    expect(row("Forked session")).toMatch(/^ {4}└ Forked session +1h/);
    expect(row("read finished")).toStartWith("  → read finished");
    // The resize handle's rule is the only line, and it runs down the panel's right edge.
    expect(frame.join("\n")).not.toMatch(/[╭╮┌┐]|─{3}/);
    expect(frame.slice(0, 22).every((line) => line[32] === "│")).toBe(true);
    expect(frame.join("\n")).toContain("┊");

    sidebar.setVisible(false);
    expect((await lines()).join("")).toBe("");
    sidebar.setVisible(true);
    expect(sidebar.setWidth(36)).toBe(36);
    sidebar.setMargin(1);
    const moved = await lines();
    expect(sidebar.root.width).toBe(36);
    expect(moved[0]).not.toContain("Ada");
    expect(moved[1]).toStartWith("    Ada Lovelace");
  }));

  test("only the list with the keyboard has a filled row", () => mounted({ width: 60, height: 22 }, {}, async (setup, sidebar, lines) => {
    const fill = theme.ground("fill").toInts();
    await lines();
    expect(cellOf(setup, "New lesson").bg.toInts()).not.toEqual(fill);
    sidebar.focusNavigation();
    await lines();
    expect(cellOf(setup, "New lesson").bg.toInts()).toEqual(fill);
    expect(cellOf(setup, "Root session").bg.toInts()).not.toEqual(fill);
    expect(cellOf(setup, "Actions").fg.toInts()).toEqual(theme.ink("accent").toInts());
    expect(cellOf(setup, "Sessions").fg.toInts()).toEqual(theme.ink("muted").toInts());
    sidebar.focusSessions();
    await lines();
    expect(cellOf(setup, "New lesson").bg.toInts()).not.toEqual(fill);
    expect(cellOf(setup, "Root session").bg.toInts()).toEqual(fill);
  }));

  test("moves keyboard focus between lists and activates exact selected values with Enter", async () => {
    const navigationSelections: string[] = [];
    const navigationActivations: string[] = [];
    const sessionSelections: SessionValue[] = [];
    const sessionActivations: SessionValue[] = [];
    const focusEscapes: string[] = [];
    await mounted({ width: 58, height: 20 }, {
      onNavigationSelection: (item) => navigationSelections.push(item.id),
      onNavigate: (item) => navigationActivations.push(item.id),
      onSessionSelection: (value) => sessionSelections.push(value),
      onSessionActivate: (value) => sessionActivations.push(value),
      onFocusEscape: (direction) => focusEscapes.push(direction),
    }, async (setup, sidebar) => {
      sidebar.focusNavigation();
      setup.mockInput.pressArrow("down");
      await setup.flush();
      expect(sidebar.focusedArea).toBe("navigation");
      expect(sidebar.selectedNavigationItem?.id).toBe("settings");
      expect(navigationSelections).toEqual(["settings"]);
      setup.mockInput.pressEnter();
      await setup.flush();
      expect(navigationActivations).toEqual(["settings"]);

      setup.mockInput.pressTab();
      await setup.flush();
      expect(sidebar.focusedArea).toBe("sessions");
      setup.mockInput.pressArrow("down");
      setup.mockInput.pressEnter();
      await setup.flush();
      expect(sessionSelections).toEqual([SESSION_VALUES[1]!]);
      expect(sessionActivations).toEqual([SESSION_VALUES[1]!]);
      expect(sidebar.selectedSession?.value).toBe(SESSION_VALUES[1]);

      setup.mockInput.pressTab({ shift: true });
      await setup.flush();
      expect(sidebar.focusedArea).toBe("navigation");

      setup.mockInput.pressTab({ shift: true });
      await setup.flush();
      expect(focusEscapes).toEqual(["backward"]);
      setup.mockInput.pressTab();
      setup.mockInput.pressTab();
      await setup.flush();
      expect(focusEscapes).toEqual(["backward", "forward"]);
    });
  });

  test("preserves the exact selected session value when refreshed rows reorder", () => mounted({ width: 58, height: 20 }, {}, async (setup, sidebar, lines) => {
    sidebar.sessionSelect.setSelectedIndex(1);
    expect(sidebar.selectedSession?.value).toBe(SESSION_VALUES[1]);
    sidebar.setSessions([
      { row: { label: "Forked session moved first" }, value: SESSION_VALUES[1]! },
      { row: { label: "Root session moved second" }, value: SESSION_VALUES[0]! },
    ]);
    expect(sidebar.sessionSelect.getSelectedIndex()).toBe(0);
    expect(sidebar.selectedSession?.value).toBe(SESSION_VALUES[1]);
    expect((await lines()).join("\n")).toContain("    Forked session moved");
  }));

  test("says so when nothing is saved and nothing has happened, and keeps Tab moving", async () => {
    const focusEscapes: string[] = [];
    await mounted({ width: 58, height: 20 }, { sessions: [], activity: [], onFocusEscape: (direction) => focusEscapes.push(direction) }, async (setup, sidebar, lines) => {
      const frame = (await lines()).join("\n");
      expect(frame).toContain("    None saved yet");
      expect(frame).toContain("    Nothing yet");
      sidebar.focusNavigation();
      setup.mockInput.pressTab();
      await setup.flush();
      expect(focusEscapes).toEqual(["forward"]);
    });
  });

  test("supports click activation and reports clamped drag requests without applying host layout", async () => {
    const activated: SessionValue[] = [];
    const requestedWidths: number[] = [];
    const longTitle = "A fork label that is intentionally much longer than the sidebar";
    await mounted({ width: 60, height: 20 }, {
      width: 28,
      minWidth: 18,
      maxWidth: 36,
      sessions: [
        { row: { lead: "└ ", label: longTitle }, value: SESSION_VALUES[0]! },
        { row: { lead: "└ ", label: "Click target" }, value: SESSION_VALUES[1]! },
      ],
      onSessionActivate: (value) => activated.push(value),
      onResizeRequest: (width) => requestedWidths.push(width),
    }, async (setup, sidebar, lines) => {
      const frame = (await lines()).join("\n");
      expect(frame).not.toContain(longTitle);
      expect(frame).toMatch(/└ A fork label [a-z ]*…/);

      await setup.mockMouse.click(sidebar.sessionSelect.screenX + 3, sidebar.sessionSelect.screenY + 1);
      await setup.flush();
      expect(activated).toEqual([SESSION_VALUES[1]!]);
      expect(sidebar.selectedSession?.value).toBe(SESSION_VALUES[1]);

      const handleX = sidebar.resizeHandle.screenX;
      const handleY = sidebar.resizeHandle.screenY + 2;
      await setup.mockMouse.drag(handleX, handleY, handleX + 30, handleY);
      await setup.flush();
      expect(requestedWidths.at(-1)).toBe(36);
      expect(sidebar.width).toBe(28);

      expect(sidebar.requestWidth(-100)).toBe(18);
      expect(requestedWidths.at(-1)).toBe(18);
      expect(sidebar.setWidth(100)).toBe(36);
      expect(sidebar.width).toBe(36);

      const handleGlyph = sidebar.root.findDescendantById("test-sacred-sidebar-resize-glyph") as TextRenderable;
      sidebar.resizeHandle.focus();
      expect(handleGlyph.fg.toInts()).toEqual(theme.ink("focus").toInts());
    });
  });

  test("stays ASCII-only and removes renderables plus global keyboard listeners on teardown", async () => {
    const setup = await createTestRenderer({ width: 48, height: 18, kittyKeyboard: true, exitOnCtrlC: false });
    const listenerCount = setup.renderer.keyInput.listenerCount("keypress");
    const sidebar = createSacredSidebar(setup.renderer, sidebarOptions({
      id: "ascii-sacred-sidebar",
      theme: createTuiTheme(createTuiPresentationProfile({ TERM: "dumb", LANG: "C" })),
      width: 30,
      identity: "Kéating 界面",
      sessions: [{ row: { lead: "└ ", label: "fork… 界面 🚀", current: true }, value: SESSION_VALUES[0]! }],
      activity: [{ mark: "→", label: "vérifying 界面" }],
    }));
    setup.renderer.root.add(sidebar.root);

    try {
      await setup.flush();
      const frame = setup.captureCharFrame();
      expect(frame).toContain("fork...");
      expect(frame).toContain("|");
      expect(frame).not.toMatch(/[^\x00-\x7f]/);
      expect(setup.renderer.keyInput.listenerCount("keypress")).toBe(listenerCount + 1);

      sidebar.destroy();
      sidebar.destroy();
      await setup.flush();
      expect(sidebar.isDestroyed).toBe(true);
      expect(setup.renderer.keyInput.listenerCount("keypress")).toBe(listenerCount);
      expect(setup.renderer.root.findDescendantById("ascii-sacred-sidebar")).toBeUndefined();
      expect(setup.captureCharFrame().trim()).toBe("");
    } finally {
      sidebar.destroy();
      setup.renderer.destroy();
    }
  });
});
