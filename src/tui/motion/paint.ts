/**
 * Where light becomes colour. `createFramePainter` resolves a theme into ramps
 * once; `FrameRenderable` puts a frame on screen, and whatever is drawn over
 * the page extends `LayerRenderable`. Nothing else in the TUI maps light to a
 * terminal colour.
 */
import { RGBA, Renderable, TextAttributes, type OptimizedBuffer, type RenderContext, type RenderableOptions } from "@opentui/core";
import type { DesignThemeName } from "../design-contract.js";
import { mixHex, type TuiColorRole, type TuiPalette } from "../palette.js";
import type { TuiPresentationProfile } from "../terminal-profile.js";
import { clamp01, easeInOut, lerp } from "./curve.js";
import { BLANK, FrameCanvas, INKS, LIGHT, sameFrame, type Frame, type Ink } from "./frame.js";

export interface PaintedInk {
  readonly color: RGBA;
  readonly attributes: number;
}

export interface FramePainter {
  /** The colour and attributes `ink` takes at `light`. */
  ink(ink: Ink, light: number): PaintedInk;
  /**
   * Draw a frame with its corner at (`x`, `y`). Cells for which `behind` holds
   * give way to what is already printed there or right beside it.
   */
  paint(buffer: OptimizedBuffer, frame: Frame, x: number, y: number, behind?: (column: number, row: number) => boolean): void;
  /**
   * Move everything drawn so far towards the surface: 0 leaves it, 1 hides it.
   * It loses its colour on the way, so that what is drawn in front has the only
   * one. Under `spot` it is moved as far as `spot.amount` says, and less and
   * less so around it; only truecolour can do that. A terminal of 256 colours
   * steps through its greys, and one with sixteen of its own, or none, goes
   * faint in one step.
   */
  veil(buffer: OptimizedBuffer, amount: number, spot?: VeilSpot): void;
}

/** A box of cells on the screen, and how much of what is under it to hide. */
export interface VeilSpot {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly amount: number;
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

/** Cells over which a spot in the veil thins out to the rest of it. */
const SPOT_EDGE = { columns: 9, rows: 4 } as const;

/** True while nothing is printed at (`x`, `y`) or right beside it, so that a picture keeps clear of words. */
function isOpen(buffer: OptimizedBuffer, x: number, y: number): boolean {
  if (y < 0 || y >= buffer.height) return false;
  const { char } = buffer.buffers;
  for (let column = Math.max(0, x - 1); column <= Math.min(buffer.width - 1, x + 1); column += 1) {
    const glyph = char[(y * buffer.width) + column]!;
    if (glyph !== SPACE && glyph !== 0) return false;
  }
  return true;
}

/** What red, green and blue each add to how bright a colour looks. */
const LUMINANCE = [0.21, 0.72, 0.07] as const;

/** The colour matrix that leaves `surface` as it is and takes strength and hue from whatever stands out against it. */
function fading(surface: readonly number[], amount: number): Float32Array {
  const kept = 1 - amount;
  const matrix = new Float32Array(16);
  surface.forEach((level, channel) => {
    let offset = level;
    LUMINANCE.forEach((share, source) => {
      const weight = kept * ((source === channel ? kept : 0) + (amount * share));
      matrix[(channel * 4) + source] = weight;
      offset -= weight * surface[source]!;
    });
    matrix[(channel * 4) + 3] = offset;
  });
  matrix[15] = 1;
  return matrix;
}

/** Truecolour: one matrix moves every colour, and a second takes the cells under a spot the rest of the way. */
function mixingVeil(surface: string): FramePainter["veil"] {
  const { r, g, b } = RGBA.fromHex(surface);
  const towardsSurface = fading([r, g, b], 1);
  return (buffer, amount, spot) => {
    if (amount > 0) buffer.colorMatrixUniform(fading([r, g, b], amount), 1);
    if (!spot || spot.amount <= amount || amount >= 1) return;
    const cells: number[] = [];
    for (let y = Math.max(0, spot.y - SPOT_EDGE.rows); y < Math.min(buffer.height, spot.y + spot.height + SPOT_EDGE.rows); y += 1) {
      for (let x = Math.max(0, spot.x - SPOT_EDGE.columns); x < Math.min(buffer.width, spot.x + spot.width + SPOT_EDGE.columns); x += 1) {
        const away = Math.hypot(
          Math.max(0, spot.x - x, x - (spot.x + spot.width - 1)) / SPOT_EDGE.columns,
          Math.max(0, spot.y - y, y - (spot.y + spot.height - 1)) / SPOT_EDGE.rows,
        );
        const wanted = lerp(spot.amount, amount, easeInOut(away));
        // The veil is already there: only the rest of the way is still to go.
        if (wanted > amount) cells.push(x, y, 1 - ((1 - wanted) / (1 - amount)));
      }
    }
    buffer.colorMatrix(towardsSurface, Float32Array.from(cells));
  };
}

/** The greys among the 256 colours, by index and by level from 0 to 255. */
const GREYS = { first: 232, count: 24, darkest: 8, step: 10 } as const;
/** About how light the page is in 256 colours; the terminal does not tell. */
const GROUND_256 = { dark: 18, light: 248 } as const;

/** True where nothing covers the terminal's own background: the cell asks for it, or was never filled. */
function isBare(bg: Uint16Array, at: number): boolean {
  return bg[at + 1]! >> 8 === 2 || (bg[at + 3]! & 0xff) === 0;
}

/** Every colour goes to a grey as far from the page as it still stands out. */
function greyVeil(theme: DesignThemeName): FramePainter["veil"] {
  const ground = GROUND_256[theme];
  const greys = Array.from({ length: GREYS.count }, (_, step) => RGBA.fromIndex(GREYS.first + step).buffer);
  return (buffer, amount) => {
    if (amount <= 0) return;
    const fade = (colors: Uint16Array, at: number) => {
      const level = LUMINANCE.reduce((sum, share, channel) => sum + (share * (colors[at + channel]! & 0xff)), 0);
      const step = Math.round((lerp(level, ground, amount) - GREYS.darkest) / GREYS.step);
      colors.set(greys[Math.max(0, Math.min(GREYS.count - 1, step))]!, at);
    };
    const { fg, bg } = buffer.buffers;
    for (let at = 0; at < fg.length; at += 4) {
      fade(fg, at);
      if (!isBare(bg, at)) fade(bg, at);
    }
  };
}

/** How far a veil has come when a page without colours to mix goes faint. */
const FAINT_AT = 0.3;

/** One quiet ink, no weight and no bars; lines keep theirs, which is quieter still. */
function faintVeil({ muted, rule }: TuiPalette): FramePainter["veil"] {
  const quiet = typeof muted === "number" ? RGBA.fromIndex(muted) : RGBA.defaultForeground();
  const line = typeof rule === "number" ? RGBA.fromIndex(rule) : quiet;
  const open = RGBA.defaultBackground();
  return (buffer, amount) => {
    if (amount < FAINT_AT) return;
    const { fg, bg, attributes } = buffer.buffers;
    for (let cell = 0, at = 0; cell < attributes.length; cell += 1, at += 4) {
      const isLine = line.buffer.every((part, index) => fg[at + index] === part);
      if (!isLine) fg.set(quiet.buffer, at);
      bg.set(open.buffer, at);
      attributes[cell] = (attributes[cell]! & ~(TextAttributes.BOLD | TextAttributes.INVERSE)) | TextAttributes.DIM;
    }
  };
}

function createVeil({ theme, palette, design: { colorMode } }: TuiPresentationProfile): FramePainter["veil"] {
  if (typeof palette.surface === "string") return mixingVeil(palette.surface);
  return colorMode === "ansi256" ? greyVeil(theme) : faintVeil(palette);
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
    veil: createVeil(profile),
    paint(buffer, frame, x, y, behind) {
      // Asked of the page as it was, or a picture would keep clear of itself.
      const open = behind ? Uint8Array.from(frame.glyphs, (glyph, index) => {
        if (glyph === SPACE) return 0;
        const [column, row] = [index % frame.width, Math.floor(index / frame.width)];
        return Number(!behind(column, row) || isOpen(buffer, x + column, y + row));
      }) : null;
      for (let row = 0; row < frame.height; row += 1) {
        for (let column = 0; column < frame.width; column += 1) {
          const index = (row * frame.width) + column;
          const glyph = frame.glyphs[index]!;
          const spill = glow === null ? 0 : Math.round((frame.glow[index]! / 255) * (GLOW_STEPS - 1));
          // An empty, unlit cell belongs to whatever lies underneath.
          if ((glyph === SPACE && spill === 0) || open?.[index] === 0) continue;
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

/**
 * Something drawn over the page that is not in the way of anything on it: the
 * mouse reaches what lies underneath, and the keyboard never stops here.
 */
export abstract class LayerRenderable extends Renderable {
  /** Draws without claiming its cells for the mouse, which is what `Renderable.render` would do next. */
  override render(buffer: OptimizedBuffer, deltaTime: number): void {
    this.renderSelf(buffer, deltaTime);
    this.markClean();
  }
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
