/**
 * The frame every dialog shares. Its title is set in the top edge and its keys
 * in the bottom one, the way the composer's frame carries what Keating is doing,
 * and the page behind it steps back. It unfolds in a few frames, but it is laid
 * out in full and takes keys from the first of them.
 */
import { BoxRenderable, MouseButton, RGBA, TextRenderable, type CliRenderer, type OptimizedBuffer } from "@opentui/core";
import { spansWidth, statusSpans, type ChromeSpan } from "../chrome.js";
import { easeOut, lerp } from "../motion/curve.js";
import type { MotionHandle, MotionScheduler } from "../motion/scheduler.js";
import type { OverlayBox } from "../overlay.js";
import { PAGE_GLYPH, PAGE_MARGIN, PAGE_WORDS } from "../page.js";
import { sacredTruncateText } from "../sacred.js";
import { chromeText, type TuiTheme } from "./theme.js";

const UNFOLD_MS = 130;
/** How far the page's colours move towards its own surface while a dialog is up. */
const SHADE = 0.62;

/** Covers the desk: it dims whatever was drawn before it, and catches clicks meant for the page. */
class VeilRenderable extends BoxRenderable {
  private readonly towardsSurface: Float32Array | null;
  private shadeValue = 0;

  constructor(renderer: CliRenderer, id: string, theme: TuiTheme) {
    super(renderer, { id, position: "absolute", left: 0, top: 0, width: "100%", height: "100%", zIndex: 30 });
    // Mixing colours needs colours the terminal will take literally.
    const { surface } = theme.profile.palette;
    if (typeof surface !== "string") {
      this.towardsSurface = null;
      return;
    }
    const { r, g, b } = RGBA.fromHex(surface);
    this.towardsSurface = new Float32Array([0, 0, 0, r, 0, 0, 0, g, 0, 0, 0, b, 0, 0, 0, 1]);
  }

  set shade(value: number) {
    this.shadeValue = value;
    this.requestRender();
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    if (this.towardsSurface) buffer.colorMatrixUniform(this.towardsSurface, this.shadeValue);
  }
}

export interface DialogFrameOptions {
  id: string;
  theme: TuiTheme;
  motion: MotionScheduler;
  /** What the dialog is, in a few words; empty leaves the edge plain. */
  heading: string;
  /** What the keys do, in the notation of the status line. */
  hints: string;
  /** The learner clicked outside the frame. */
  onOutside(): void;
}

export class DialogFrame {
  /** Mount this; everything else hangs from it. */
  readonly root: BoxRenderable;
  /** Put the dialog's parts in here, from top to bottom. */
  readonly content: BoxRenderable;
  private readonly veil: VeilRenderable;
  private readonly box: BoxRenderable;
  private readonly theme: TuiTheme;
  private readonly motion: MotionScheduler;
  private readonly heading: TextRenderable;
  private readonly hints: TextRenderable;
  private readonly options: DialogFrameOptions;
  private height = 0;
  private unfolding: MotionHandle | null = null;

  constructor(renderer: CliRenderer, options: DialogFrameOptions) {
    const { id, theme, motion } = options;
    this.theme = theme;
    this.motion = motion;
    this.options = options;
    this.veil = new VeilRenderable(renderer, id, theme);
    this.root = this.veil;
    this.root.onMouseDown = (event) => {
      if (event.target === this.root && event.button === MouseButton.LEFT) options.onOutside();
    };
    this.box = new BoxRenderable(renderer, { id: `${id}-box`, position: "absolute", overflow: "hidden" });
    this.content = new BoxRenderable(renderer, {
      id: `${id}-content`,
      width: "100%",
      height: "100%",
      flexDirection: "column",
      border: true,
      ...theme.frame,
      borderColor: theme.ink("border"),
      backgroundColor: theme.ground("surface"),
      paddingLeft: PAGE_GLYPH - 1,
      paddingRight: 1,
      overflow: "hidden",
    });
    const edge = (name: string, place: { top?: number; left?: number; bottom?: number; right?: number }) => new TextRenderable(renderer, {
      id: `${id}-${name}`, position: "absolute", height: 1, wrapMode: "none", content: "", selectable: false, bg: theme.ground("surface"), ...place,
    });
    this.heading = edge("heading", { top: 0, left: PAGE_WORDS - 1 });
    this.hints = edge("hints", { bottom: 0, right: PAGE_GLYPH });
    this.box.add(this.content);
    this.box.add(this.heading);
    this.box.add(this.hints);
    this.root.add(this.box);
  }

  /** Take the size and place worked out by `overlayBox`. */
  place({ left, top, width, height }: OverlayBox): void {
    this.box.left = left;
    this.box.top = top;
    this.box.width = width;
    this.height = height;
    if (!this.unfolding?.active) this.box.height = height;
    const { glyphMode } = this.theme.profile.design;
    const room = width - PAGE_WORDS - PAGE_GLYPH - 1;
    this.printEdge(this.heading, [{ text: sacredTruncateText(this.options.heading, room, glyphMode), ink: "accent", bold: true }]);
    this.printEdge(this.hints, statusSpans(this.options.hints, room + PAGE_GLYPH + PAGE_MARGIN, glyphMode).slice(1));
  }

  /** Open the frame downwards from its title while the page behind steps back. */
  unfold(): void {
    const from = Math.min(3, this.height);
    this.unfolding = this.motion.play({
      duration: UNFOLD_MS,
      draw: (elapsed) => {
        const progress = easeOut(elapsed / UNFOLD_MS);
        this.box.height = Math.round(lerp(from, this.height, progress));
        this.veil.shade = SHADE * progress;
      },
    });
    // Without motion the one frame drawn above is the last.
    if (!this.unfolding.active) this.unfolding = null;
  }

  destroy(): void {
    this.unfolding?.stop();
    // OpenTUI's remove() only detaches; destroying the whole tree keeps repeated
    // dialogs from retaining inputs, listeners, buffers or layout nodes.
    this.root.destroyRecursively();
  }

  /** Words laid into the frame's edge, with a blank cell either side to part them from the line. */
  private printEdge(text: TextRenderable, spans: readonly ChromeSpan[]): void {
    const words = spansWidth(spans);
    text.visible = words > 0;
    text.width = words + 2;
    text.content = chromeText(this.theme, [{ text: " ", ink: "muted" }, ...spans, { text: " ", ink: "muted" }]);
  }
}
