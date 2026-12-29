import { describe, expect, test } from "bun:test";

import { TuiPromptRecovery } from "../src/tui/prompt-recovery.js";
import {
  createTuiPresentationProfile,
  detectTerminalColorMode,
  detectTerminalGlyphMode,
  detectTerminalTheme,
} from "../src/tui/terminal-profile.js";
import { TUI_COMMANDS } from "../src/tui/view-model.js";

describe("OpenTUI terminal capability profiles", () => {
  test("detects truecolor, indexed, basic, no-color, Unicode, and ASCII deterministically", () => {
    expect(detectTerminalColorMode({ COLORTERM: "truecolor", TERM: "xterm-256color" })).toBe("truecolor");
    expect(detectTerminalColorMode({ TERM: "xterm-256color" })).toBe("ansi256");
    expect(detectTerminalColorMode({ TERM: "xterm" })).toBe("ansi16");
    expect(detectTerminalColorMode({ TERM: "xterm", NO_COLOR: "" })).toBe("none");
    expect(detectTerminalColorMode({ TERM: "dumb" })).toBe("none");
    expect(detectTerminalGlyphMode({ TERM: "xterm", LANG: "en_CA.UTF-8" })).toBe("unicode");
    expect(detectTerminalGlyphMode({ TERM: "xterm", LANG: "C" })).toBe("ascii");
    expect(detectTerminalTheme({ KEATING_THEME: "light" })).toBe("light");
    expect(detectTerminalTheme({ COLORFGBG: "0;15" })).toBe("light");
  });

  test("gives every state a glyph and a word besides its colour", () => {
    const profile = createTuiPresentationProfile({ TERM: "xterm", NO_COLOR: "", KEATING_ASCII: "1" });
    expect(profile.design.colorMode).toBe("none");
    expect(profile.design.glyphMode).toBe("ascii");
    expect(profile.design.states.error).toMatchObject({ glyph: "X", label: "Error", color: undefined });
    expect(profile.marks).toMatchObject({ assistant: "K", tool: "->", error: "X" });
  });
});

describe("OpenTUI failed-prompt recovery", () => {
  test("restores and retries the exact learner draft without mutating it", async () => {
    const prompts: string[] = [];
    let attempts = 0;
    const recovery = new TuiPromptRecovery({
      async prompt(message) {
        prompts.push(message);
        attempts += 1;
        if (attempts === 1) throw new Error("provider unavailable");
      },
      async followUp(message) { prompts.push(`follow:${message}`); },
    });
    const draft = "  preserve spacing?  \nsecond line";
    expect(await recovery.send(draft, false, draft.trim())).toMatchObject({ ok: false, message: draft });
    expect(recovery.draft).toBe(draft);
    expect(await recovery.retry(false)).toEqual({ ok: true, message: draft });
    expect(recovery.draft).toBeNull();
    expect(prompts).toEqual([draft.trim(), draft.trim()]);
    expect(TUI_COMMANDS).toContainEqual(expect.objectContaining({ id: "retry", shortcut: "Ctrl+R" }));
  });

  test("uses the follow-up transport while busy and reports an empty retry truthfully", async () => {
    const calls: string[] = [];
    const recovery = new TuiPromptRecovery({
      async prompt(message) { calls.push(`prompt:${message}`); },
      async followUp(message) { calls.push(`follow:${message}`); },
    });
    expect(await recovery.retry(false)).toEqual({ ok: false, message: null, error: null });
    expect(await recovery.send("queued", true)).toEqual({ ok: true, message: "queued" });
    expect(recovery.pendingDraft).toBe("queued");
    expect(recovery.completePending()).toBe("queued");
    expect(recovery.pendingDraft).toBeNull();
    expect(calls).toEqual(["follow:queued"]);
  });

  test("restores an RPC-accepted draft when the provider fails asynchronously", async () => {
    const recovery = new TuiPromptRecovery({
      async prompt() {},
      async followUp() {},
    });

    expect(await recovery.send("exact accepted draft", false)).toEqual({ ok: true, message: "exact accepted draft" });
    expect(recovery.draft).toBeNull();
    expect(recovery.pendingDraft).toBe("exact accepted draft");
    expect(recovery.failPending()).toBe("exact accepted draft");
    expect(recovery.draft).toBe("exact accepted draft");
    expect(recovery.pendingDraft).toBeNull();
    expect(await recovery.retry(false)).toEqual({ ok: true, message: "exact accepted draft" });
    expect(recovery.pendingDraft).toBe("exact accepted draft");
  });
});
