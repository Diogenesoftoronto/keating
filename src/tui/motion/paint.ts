/**
 * Where light becomes colour. `createFramePainter` resolves a theme into ramps
 * once; `FrameRenderable` puts a frame on screen. Nothing else in the TUI maps
 * light to a terminal colour.
 */
import { RGBA, Renderable, TextAttributes, type OptimizedBuffer, type RenderContext, type RenderableOptions } from "@opentui/core";
import { mixHex, type TuiColorRole } from "../palette.js";
import type { TuiPresentationProfile } from "../terminal-profile.js";
import { clamp01 } from "./curve.js";
import { BLANK, FrameCanvas, INKS, LIGHT, sameFrame, type Frame, type Ink } from "./frame.js";

export interface PaintedInk {
  readonly color: RGBA;
  readonly attributes: number;
}

export interface FramePainter {
  /** The colour and attributes `ink` takes at `light`. */
  ink(ink: Ink, light: number): PaintedInk;
  paint(buffer: OptimizedBuffer, frame: Frame, x: number, y: number): void;
}

/** Light levels a ramp keeps apart; more would only split runs of equal colour. */
const RAMP_STEPS = 24;
const GLOW_STEPS = 24;
/** Strongest background tint a full spill can reach. */
const GLOW_REACH = 0.2;

/** xterm-256 greens from ember to white heat, and their counterparts for ink on paper. */
const ACCENT_256 = { dark: [22, 29, 35, 41, 84, 158], light: [151, 108, 71, 29, 22, 22] } as const;
const SPACE = 32;

/** Ramps for one theme: a list of paints per ink, from unlit to over-driven. */
function createRamps({ theme, palette, design: { colorMode } }: TuiPresentationProfile): Record<Ink, readonly PaintedInk[]> {
  const paintFor = (ink: Ink): (light: number) => PaintedInk => {
    const color = palette[ink satisfies TuiColorRole];
    if (typeof color === "string") {
      const surface = palette.surface as string;
      const peak = theme === "dark" ? mixHex(palette.text as string, "#ffffff", 0.5) : palette.text as string;
      return (light) => ({
        color: RGBA.fromHex(light <= LIGHT.rest
          ? mixHex(surface, color, light / LIGHT.rest)
          : mixHex(color, peak, ((light - LIGHT.rest) / (LIGHT.hot - LIGHT.rest)) * 0.9)),
        attributes: TextAttributes.NONE,
      });
    }
    if (ink === "accent" && colorMode === "ansi256") {
      const greens = ACCENT_256[theme];
      return (light) => ({ color: RGBA.fromIndex(greens[Math.round(light * (greens.length - 1))]!), attributes: TextAttributes.NONE });
    }
    // One colour, or none: weight is all that is left to carry light.
    return (light) => ({
      color: color === undefined ? RGBA.defaultForeground() : RGBA.fromIndex(color),
      attributes: light < 0.6 ? TextAttributes.DIM : light > 0.92 ? TextAttributes.BOLD : TextAttributes.NONE,
    });
  };
  const ramps = {} as Record<Ink, readonly PaintedInk[]>;
  for (const ink of INKS) {
    const paint = paintFor(ink);
    ramps[ink] = Array.from({ length: RAMP_STEPS }, (_, step) => paint(step / (RAMP_STEPS - 1)));
  }
  return ramps;
}

export function createFramePainter(profile: TuiPresentationProfile): FramePainter {
  const ramps = createRamps(profile);
  const { surface, fill } = profile.palette;
  const clear = RGBA.fromValues(0, 0, 0, 0);
  const ground = typeof surface === "string" ? RGBA.fromHex(surface) : RGBA.defaultBackground();
  const glow = typeof surface === "string" && typeof fill === "string"
    ? Array.from({ length: GLOW_STEPS }, (_, step) => RGBA.fromHex(mixHex(surface, fill, (step / (GLOW_STEPS - 1)) * GLOW_REACH)))
    : null;
  const at = (ramp: readonly PaintedInk[], light: number) => ramp[Math.round(clamp01(light) * (ramp.length - 1))]!;
  return {
    ink: (ink, light) => at(ramps[ink], light),
    paint(buffer, frame, x, y) {
      for (let row = 0; row < frame.height; row += 1) {
        for (let column = 0; column < frame.width; column += 1) {
          const index = (row * frame.width) + column;
          const glyph = frame.glyphs[index]!;
          const spill = glow === null ? 0 : Math.round((frame.glow[index]! / 255) * (GLOW_STEPS - 1));
          // An empty, unlit cell belongs to whatever lies underneath.
          if (glyph === SPACE && spill === 0) continue;
          const { color, attributes } = at(ramps[INKS[frame.ink[index]!]!], frame.light[index]! / 255);
          if (glyph === BLANK) {
            buffer.setCell(x + column, y + row, " ", color, spill === 0 ? ground : glow![spill]!);
            continue;
          }
          buffer.setCellWithAlphaBlending(
            x + column,
            y + row,
            String.fromCodePoint(glyph),
            color,
            spill === 0 ? clear : glow![spill]!,
            frame.bold[index] === 1 ? attributes | TextAttributes.BOLD : attributes,
          );
        }
      }
    },
  };
}

export interface FrameRenderableOptions extends RenderableOptions<FrameRenderable> {
  painter: FramePainter;
  frame?: Frame;
}

/** Shows one frame at a time. Assigning an identical frame costs no repaint. */
export class FrameRenderable extends Renderable {
  private readonly painter: FramePainter;
  private current: Frame;

  constructor(ctx: RenderContext, options: FrameRenderableOptions) {
    const frame = options.frame ?? new FrameCanvas(0, 0);
    super(ctx, { flexShrink: 0, ...options, width: options.width ?? frame.width, height: options.height ?? frame.height });
    this.painter = options.painter;
    this.current = frame;
  }

  get frame(): Frame {
    return this.current;
  }

  set frame(next: Frame) {
    if (sameFrame(this.current, next)) return;
    const resized = next.width !== this.current.width || next.height !== this.current.height;
    this.current = next;
    if (resized) {
      this.width = next.width;
      this.height = next.height;
    }
    this.requestRender();
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    this.painter.paint(buffer, this.current, this.x, this.y);
  }
}
