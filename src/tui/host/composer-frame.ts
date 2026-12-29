/**
 * The composer: one line of text inside a frame. The activity signal and a
 * celebration's edge play on that frame, so they lie over it in a box of the
 * same size.
 */
import { BoxRenderable, InputRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import { ActivitySignalRenderable } from "../activity-signal.js";
import type { MotionScheduler } from "../motion/scheduler.js";
import { COMPOSER_ROWS, PAGE_WORDS } from "../page.js";
import type { TuiTheme } from "./theme.js";

export interface ComposerFrame {
  composer: BoxRenderable;
  inputFrame: BoxRenderable;
  inputPrompt: TextRenderable;
  input: InputRenderable;
  signal: ActivitySignalRenderable;
}

export function createComposerFrame(renderer: CliRenderer, theme: TuiTheme, motion: MotionScheduler): ComposerFrame {
  const surface = theme.ground("surface");
  const id = "keating-open-tui";
  const composer = new BoxRenderable(renderer, { id: `${id}-composer`, width: "100%", height: COMPOSER_ROWS, flexShrink: 0 });
  const inputFrame = new BoxRenderable(renderer, {
    id: `${id}-input-frame`,
    width: "100%",
    height: COMPOSER_ROWS,
    border: true,
    ...theme.frame,
    borderColor: theme.ink("border"),
    flexDirection: "row",
    // The frame's own edge is one cell; the words line up with every other line's.
    paddingLeft: PAGE_WORDS - 3,
    paddingRight: 1,
    alignItems: "center",
    gap: 1,
  });
  const inputPrompt = new TextRenderable(renderer, {
    id: `${id}-input-prompt`, content: theme.ascii ? ">" : "›", ...theme.type("accent"), width: 1, height: 1, flexShrink: 0,
  });
  const input = new InputRenderable(renderer, {
    id: `${id}-input`,
    flexGrow: 1,
    // OpenTUI stops at a thousand characters, which a pasted passage easily exceeds.
    maxLength: 100_000,
    placeholder: theme.ascii ? "Message Keating..." : "Message Keating…",
    textColor: theme.ink("text"),
    placeholderColor: theme.ink("muted"),
    backgroundColor: surface,
    focusedBackgroundColor: surface,
    focusedTextColor: theme.ink("text"),
    cursorColor: theme.ink("accent"),
  });
  const signal = new ActivitySignalRenderable(renderer, {
    id: `${id}-signal`, theme, motion, position: "absolute", top: 0, left: 0, width: "100%", height: COMPOSER_ROWS,
  });
  inputFrame.add(inputPrompt);
  inputFrame.add(input);
  composer.add(inputFrame);
  composer.add(signal);
  return { composer, inputFrame, inputPrompt, input, signal };
}
