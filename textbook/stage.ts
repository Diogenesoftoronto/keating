/**
 * What every story stands on: a terminal to pretend to be, and a root that
 * takes its clock, listeners and native styles down with it. Textbook destroys
 * a story's tree when another is chosen and when the preview closes.
 */
import { BoxRenderable, type CliRenderer } from "@opentui/core";
import { createTuiTheme, type TuiTheme } from "../src/tui/host/theme.js";
import { motionAllowed } from "../src/tui/motion/policy.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { createTuiPresentationProfile, type TerminalEnvironment } from "../src/tui/terminal-profile.js";

const TERMINAL: TerminalEnvironment = { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_CA.UTF-8" };
export const LIGHT: TerminalEnvironment = { KEATING_THEME: "light" };
export const ASCII: TerminalEnvironment = { TERM: "dumb", COLORTERM: undefined, LANG: "C", NO_COLOR: "" };

export class StoryStage extends BoxRenderable {
  readonly theme: TuiTheme;
  /** Runs as it would for the learner: still for a reader who asked for less motion, and in CI. */
  readonly motion = new MotionScheduler({ moving: motionAllowed(process.env, true) });
  private readonly cleanups: Array<() => void> = [];

  constructor(renderer: CliRenderer, id: string, env: TerminalEnvironment = {}) {
    const theme = createTuiTheme(createTuiPresentationProfile({ ...TERMINAL, ...env }));
    super(renderer, { id: `textbook-${id}`, width: "100%", height: "100%", flexDirection: "column", backgroundColor: theme.ground("surface") });
    this.theme = theme;
  }

  /** Run `cleanup` before the stage's children are torn down. */
  whenClosed(cleanup: () => void): void {
    this.cleanups.push(cleanup);
  }

  override destroyRecursively(): void {
    this.close();
    super.destroyRecursively();
  }

  override destroy(): void {
    this.close();
    super.destroy();
  }

  private close(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    this.motion.destroy();
  }
}
