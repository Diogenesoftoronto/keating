/**
 * The composer's frame while Keating works. This lies over the frame and paints
 * the activity signal and its caption on the border underneath, so knowing what
 * is going on never costs a row or moves the text being typed.
 */
import type { OptimizedBuffer, RenderContext, RenderableOptions } from "@opentui/core";
import type { Activity } from "./activity.js";
import { activityCaption, spansWidth, type ChromeSpan } from "./chrome.js";
import type { TuiTheme } from "./host/theme.js";
import { LayerRenderable } from "./motion/paint.js";
import type { MotionHandle, MotionScheduler } from "./motion/scheduler.js";
import { signalDuration, signalFrame } from "./motion/signal.js";
import { PAGE_WORDS } from "./page.js";

export interface ActivitySignalOptions extends RenderableOptions<ActivitySignalRenderable> {
  theme: TuiTheme;
  motion: MotionScheduler;
}

/** With nothing moving the caption is redrawn only when its clock has something new to say. */
const CLOCK_MS = 1_000;

export class ActivitySignalRenderable extends LayerRenderable {
  private readonly theme: TuiTheme;
  private readonly motion: MotionScheduler;
  private current: Activity | null = null;
  /** When the turn began; a turn goes through several phases on one clock. */
  private startedAt = 0;
  private elapsed: number | null = null;
  private track: MotionHandle | null = null;

  constructor(ctx: RenderContext, { theme, motion, ...options }: ActivitySignalOptions) {
    super(ctx, options);
    this.theme = theme;
    this.motion = motion;
  }

  get activity(): Activity | null {
    return this.current;
  }

  /** What to show, or null for the bare frame. Setting null ends the turn and its clock. */
  set activity(next: Activity | null) {
    const previous = this.current;
    if (previous === next || (previous && next && previous.phase === next.phase && previous.label === next.label && previous.note === next.note)) return;
    this.current = next;
    if (next && !previous) this.startedAt = this.motion.now();
    if (next?.phase !== previous?.phase) this.run(next);
    this.requestRender();
  }

  private run(activity: Activity | null): void {
    this.track?.stop();
    this.track = null;
    this.elapsed = null;
    if (!activity) return;
    const duration = signalDuration(activity.phase);
    if (this.motion.moving) {
      this.track = this.motion.play({ draw: (elapsed) => { this.elapsed = elapsed; this.requestRender(); }, duration });
    } else if (duration === undefined) {
      this.track = this.motion.play({ draw: () => this.requestRender(), every: CLOCK_MS, informs: true });
    }
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    const activity = this.current;
    if (!activity) return;
    const { x, y, width, height } = this;
    const { glyphMode } = this.theme.profile.design;
    this.theme.painter.paint(buffer, signalFrame({ width, height, glyphMode }, activity.phase, this.elapsed), x, y);
    const { state, clock } = activityCaption(activity, this.motion.now() - this.startedAt, width, glyphMode);
    this.write(buffer, state, x + PAGE_WORDS - 1, y);
    this.write(buffer, clock, x + width - 2 - spansWidth(clock), y);
  }

  private write(buffer: OptimizedBuffer, spans: readonly ChromeSpan[], x: number, y: number): void {
    let column = x;
    for (const span of spans) {
      const { fg, attributes } = this.theme.type(span.ink, span.bold);
      buffer.drawText(span.text, column, y, fg, this.theme.ground("surface"), attributes);
      column += spansWidth([span]);
    }
  }

  protected override destroySelf(): void {
    this.track?.stop();
    super.destroySelf();
  }
}
