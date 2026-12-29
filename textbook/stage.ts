/**
 * What every story stands on: a terminal to pretend to be, and a root that
 * takes its clock, listeners and native styles down with it. Textbook destroys
 * a story's tree when another is chosen and when the preview closes.
 */
import { BoxRenderable, type CliRenderer, type KeyEvent } from "@opentui/core";
import { createTuiTheme, type TuiTheme } from "../src/tui/host/theme.js";
import { motionAllowed } from "../src/tui/motion/policy.js";
import { MotionScheduler } from "../src/tui/motion/scheduler.js";
import { createTuiPresentationProfile, type TerminalEnvironment } from "../src/tui/terminal-profile.js";

const TERMINAL: TerminalEnvironment = { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_CA.UTF-8" };
export const LIGHT: TerminalEnvironment = { KEATING_THEME: "light" };
export const ASCII: TerminalEnvironment = { TERM: "dumb", COLORTERM: undefined, LANG: "C", NO_COLOR: "" };
export const INDEXED: TerminalEnvironment = { COLORTERM: undefined };

export class StoryStage extends BoxRenderable {
  readonly theme: TuiTheme;
  /** Runs as it would for the learner: still on a dumb terminal, in CI, and for a reader who asked for less motion. */
  readonly motion: MotionScheduler;
  private readonly cleanups: Array<() => void> = [];

  constructor(renderer: CliRenderer, id: string, env: TerminalEnvironment = {}) {
    const terminal = { ...TERMINAL, ...env };
    const theme = createTuiTheme(createTuiPresentationProfile(terminal));
    super(renderer, { id: `textbook-${id}`, width: "100%", height: "100%", flexDirection: "column", backgroundColor: theme.ground("surface") });
    this.theme = theme;
    this.motion = new MotionScheduler({ moving: motionAllowed({ ...process.env, ...terminal }, true) });
  }

  /** Call `draw` with the size of the pane the story is shown in, and again whenever that changes. */
  whenSized(draw: (columns: number, rows: number) => void): void {
    this.on("resize", () => draw(this.width, this.height));
  }

  /** Take the keyboard for a component that leaves its keys to the host. */
  whenPressed(press: (key: KeyEvent) => void): void {
    this.focusable = true;
    this.onKeyDown = press;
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
