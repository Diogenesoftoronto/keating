/**
 * What celebrations play on. It lies over the page from below the header to the
 * composer's upper edge, and is only there while something plays; the learner
 * can go on typing, scrolling and clicking underneath.
 */
import type { OptimizedBuffer, RenderContext, RenderableOptions } from "@opentui/core";
import { logoEncoding } from "./brand/logo.js";
import type { CellEncoding } from "./brand/cells.js";
import type { Celebration } from "./celebration.js";
import type { TuiTheme } from "./host/theme.js";
import { LayerRenderable } from "./motion/paint.js";
import type { MotionHandle, MotionScheduler } from "./motion/scheduler.js";
import { celebrationDuration, celebrationEdge, celebrationSky, finaleBox, finaleShade, within, type SparkField } from "./motion/sparks.js";

export interface CelebrationLayerOptions extends RenderableOptions<CelebrationLayer> {
  theme: TuiTheme;
  motion: MotionScheduler;
}

/** How much of the page is hidden while the mark stands before it. */
const STEP_BACK = 0.62;

export class CelebrationLayer extends LayerRenderable {
  private readonly theme: TuiTheme;
  private readonly motion: MotionScheduler;
  private readonly encoding: CellEncoding;
  /** `elapsed` is null while it stands still because motion is off. */
  private current: { readonly celebration: Celebration; elapsed: number | null } | null = null;
  private track: MotionHandle | null = null;

  constructor(ctx: RenderContext, { theme, motion, ...options }: CelebrationLayerOptions) {
    super(ctx, { position: "absolute", left: 0, width: "100%", zIndex: 10, visible: false, ...options });
    this.theme = theme;
    this.motion = motion;
    this.encoding = logoEncoding(theme.profile.design.glyphMode);
  }

  get playing(): boolean {
    return this.current !== null;
  }

  /** Play `celebration`, then call `done`; `done` is also called when it is cut short. */
  play(celebration: Celebration, done: () => void): void {
    this.track?.finish();
    const current = { celebration, elapsed: this.motion.moving ? 0 : null };
    const duration = celebrationDuration(celebration);
    this.current = current;
    this.visible = true;
    this.track = this.motion.play({
      duration,
      // With motion off its words still stand on the frame for as long, and go.
      ...(this.motion.moving ? {} : { every: duration, informs: true }),
      draw: (elapsed) => {
        if (current.elapsed !== null) current.elapsed = elapsed;
        this.requestRender();
      },
      done: () => {
        this.current = null;
        this.track = null;
        this.visible = false;
        done();
      },
    });
  }

  /** True while the mark stands before the words of the page. */
  get inTheWay(): boolean {
    return this.current !== null && this.current.elapsed !== null && this.current.celebration.finale === true;
  }

  cut(): void {
    this.track?.finish();
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    if (!this.current) return;
    const { celebration, elapsed } = this.current;
    const { painter, profile } = this.theme;
    const field: SparkField = { width: this.width, sky: this.height - 1, encoding: this.encoding, colorMode: profile.design.colorMode };
    const shade = finaleShade(field, celebration, elapsed);
    const box = shade > 0 ? finaleBox(field) : null;
    if (box) painter.veil?.(buffer, STEP_BACK * shade, { ...box, x: this.x + box.x, y: this.y + box.y, amount: shade });
    painter.paint(buffer, celebrationSky(field, celebration, elapsed), this.x, this.y, (column, row) => !box || !within(box, column, row));
    painter.paint(buffer, celebrationEdge(field, celebration, elapsed), this.x, this.y + this.height - 1);
  }

  protected override destroySelf(): void {
    this.track?.stop();
    super.destroySelf();
  }
}
