/**
 * The tour: one idea per page beside the mark. The K is a solid and stands at a
 * different angle on every page; it swings round between pages and comes square
 * on the last. It turns, it never bends.
 */
import { BoxRenderable, TextRenderable, type CliRenderer } from "@opentui/core";
import { planMark } from "../brand/logo.js";
import { heldFrame } from "../brand/logo-motion.js";
import { spansFor, statusSpans, wrapSpans, type ChromeSpan } from "../chrome.js";
import { easeInOut, lerp } from "../motion/curve.js";
import { FrameRenderable } from "../motion/paint.js";
import type { MotionHandle, MotionScheduler } from "../motion/scheduler.js";
import { TOUR_GUTTER, TOUR_TOO_SMALL, tourKeys, tourLayout, tourProgress, tourText, type TuiOnboardingPage } from "../onboarding.js";
import { PAGE_GLYPH } from "../page.js";
import { chromeText, type TuiTheme } from "./theme.js";

export interface TourScreenDeps {
  theme: TuiTheme;
  motion: MotionScheduler;
}

/** Yaw of the mark per page, in radians. */
const ANGLES = [0.78, -0.58, 0.42, -0.74, 0.6, -0.42, 0.3] as const;
const SWING_MS = 820;

export class TourScreen {
  readonly root: BoxRenderable;
  private readonly theme: TuiTheme;
  private readonly motion: MotionScheduler;
  private readonly spread: BoxRenderable;
  private readonly mark: FrameRenderable;
  private readonly column: BoxRenderable;
  private readonly counter: TextRenderable;
  private readonly title: TextRenderable;
  private readonly body: TextRenderable;
  private readonly progress: TextRenderable;
  private readonly keys: TextRenderable;
  private markRows = 0;
  private yaw = 0;
  private shown = -1;
  private swing: MotionHandle | null = null;

  constructor(renderer: CliRenderer, { theme, motion }: TourScreenDeps) {
    this.theme = theme;
    this.motion = motion;
    const id = "keating-open-tui-onboarding";
    this.root = new BoxRenderable(renderer, {
      id, width: "100%", flexGrow: 1, flexDirection: "column", visible: false,
    });
    this.spread = new BoxRenderable(renderer, { id: `${id}-spread`, flexShrink: 0 });
    this.mark = new FrameRenderable(renderer, { id: `${id}-mark`, painter: theme.painter });
    this.column = new BoxRenderable(renderer, { id: `${id}-column`, flexDirection: "column", flexShrink: 0 });
    const line = (name: string) => new TextRenderable(renderer, { id: `${id}-${name}`, content: "", height: 1, flexShrink: 0 });
    this.counter = line("counter");
    this.title = new TextRenderable(renderer, { id: `${id}-title`, content: "", wrapMode: "none", marginBottom: 1, flexShrink: 0 });
    this.body = new TextRenderable(renderer, { id: `${id}-body`, content: "", wrapMode: "none", width: "100%", flexShrink: 0 });
    this.progress = line("progress");
    this.keys = line("keys");
    for (const part of [this.counter, this.title, this.body]) this.column.add(part);
    this.spread.add(this.mark);
    this.spread.add(this.column);
    this.root.add(this.spread);
    this.root.add(this.progress);
    this.root.add(this.keys);
  }

  /** Put the tour away; the next one starts from the mark's first angle. */
  hide(): void {
    this.root.visible = false;
    this.swing?.stop();
    this.shown = -1;
  }

  show(pages: readonly TuiOnboardingPage[], index: number, size: { columns: number; height: number }): void {
    const { theme } = this;
    const { glyphMode } = theme.profile.design;
    const page = pages[Math.min(index, pages.length - 1)]!;
    const layout = tourLayout(size, pages);
    // Broken where `tourLayout` counted on it.
    const words = (spans: readonly ChromeSpan[]) => chromeText(theme, wrapSpans(spansFor(glyphMode, spans), layout.text));
    const mark = planMark(layout.mark, this.theme.profile.encoding);
    const width = layout.text + (layout.beside ? mark.width + TOUR_GUTTER : 0);
    this.root.visible = true;
    // Whole cells from the edges, so that the mark, the text and the bar stay in line.
    this.root.paddingLeft = Math.max(0, Math.floor((size.columns - width) / 2));
    this.root.paddingTop = Math.max(0, Math.floor((size.height - layout.rows - layout.foot) * 0.4));
    this.spread.flexDirection = layout.beside ? "row" : "column";
    this.spread.gap = layout.beside ? TOUR_GUTTER : 1;
    this.spread.width = width;
    this.spread.height = layout.rows;
    this.column.width = layout.text;
    this.counter.content = words([{ text: `${index + 1} of ${pages.length}`, ink: "muted" }]);
    this.title.content = words([{ text: page.title, ink: "text", bold: true }]);
    this.body.content = words(layout.readable ? tourText(page, layout.tight ? layout.text : null) : [{ text: TOUR_TOO_SMALL, ink: "text" }]);
    this.counter.visible = layout.readable && !layout.tight;
    this.title.visible = layout.readable;
    this.markRows = layout.mark;
    this.mark.visible = layout.mark > 0;
    this.turnTo(index, pages.length);
    this.progress.marginTop = layout.foot > 2 ? 1 : 0;
    this.keys.marginTop = layout.foot > 3 ? 1 : 0;
    this.progress.width = width;
    this.keys.width = width;
    this.progress.content = chromeText(theme, tourProgress(index, pages.length, width, glyphMode));
    this.keys.content = chromeText(theme, statusSpans(tourKeys(index, pages.length), width + PAGE_GLYPH, glyphMode).slice(1));
  }

  private turnTo(index: number, count: number): void {
    const target = index >= count - 1 ? 0 : ANGLES[index % ANGLES.length]!;
    const previous = this.shown;
    this.shown = index;
    if (previous === index) return this.hold(this.yaw);
    this.swing?.stop();
    if (previous < 0) return this.hold(target);
    // Going back unwinds the way it came.
    const from = this.yaw + (index > previous ? -Math.PI * 2 : Math.PI * 2);
    this.swing = this.motion.play({ duration: SWING_MS, draw: (elapsed) => this.hold(lerp(from, target, easeInOut(elapsed / SWING_MS))) });
  }

  private hold(yaw: number): void {
    this.yaw = yaw;
    if (this.markRows === 0) return;
    const plan = planMark(this.markRows, this.theme.profile.encoding);
    this.mark.frame = heldFrame({ plan, width: plan.width, height: plan.height, colorMode: this.theme.profile.design.colorMode }, yaw);
  }
}
