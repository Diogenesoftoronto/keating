/**
 * The composer: the question inside a frame that grows with it. The activity
 * signal and a celebration's edge play on that frame, so they lie over it in a
 * box of the same size.
 */
import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import { ActivitySignalRenderable } from "../activity-signal.js";
import type { MotionScheduler } from "../motion/scheduler.js";
import { PAGE_WORDS } from "../page.js";
import { GrowingInput } from "./growing-input.js";
import type { TuiTheme } from "./theme.js";

export interface ComposerFrame {
  composer: BoxRenderable;
  inputFrame: BoxRenderable;
  inputPrompt: TextRenderable;
  input: GrowingInput;
  signal: ActivitySignalRenderable;
}

export function createComposerFrame(renderer: CliRenderer, theme: TuiTheme, motion: MotionScheduler): ComposerFrame {
  const id = "keating-open-tui";
  const composer = new BoxRenderable(renderer, { id: `${id}-composer`, width: "100%", flexShrink: 0 });
  const inputFrame = new BoxRenderable(renderer, {
    id: `${id}-input-frame`,
    width: "100%",
    border: true,
    ...theme.frame,
    borderColor: theme.ink("border"),
    flexDirection: "row",
    // The frame's own edge is one cell; the words line up with every other line's.
    paddingLeft: PAGE_WORDS - 3,
    paddingRight: 1,
    gap: 1,
  });
  const inputPrompt = new TextRenderable(renderer, {
    id: `${id}-input-prompt`, content: theme.ascii ? ">" : "›", ...theme.type("accent"), width: 1, height: 1, flexShrink: 0,
  });
  const input = new GrowingInput(renderer, {
    id: `${id}-input`, theme, breaks: "keep", placeholder: theme.ascii ? "Message Keating..." : "Message Keating…",
  });
  const signal = new ActivitySignalRenderable(renderer, {
    id: `${id}-signal`, theme, motion, position: "absolute", top: 0, left: 0, width: "100%", height: "100%",
  });
  inputFrame.add(inputPrompt);
  inputFrame.add(input);
  composer.add(inputFrame);
  composer.add(signal);
  return { composer, inputFrame, inputPrompt, input, signal };
}
