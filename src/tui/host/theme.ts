/**
 * Terminal theme for the OpenTUI host: resolves the presentation profile's
 * palette into OpenTUI colours, text attributes and border glyphs, and builds
 * the markdown syntax style. Pure value construction; nothing here touches the
 * renderer.
 */
import { RGBA, StyledText, SyntaxStyle, TextAttributes, type BorderStyle, type TextChunk } from "@opentui/core";
import type { ChromeSpan } from "../chrome.js";
import { createFramePainter, type FramePainter } from "../motion/paint.js";
import type { TuiColorRole } from "../palette.js";
import type { TuiPresentationProfile } from "../terminal-profile.js";

export const ASCII_BORDER_CHARS = {
  topLeft: "+", topRight: "+", bottomLeft: "+", bottomRight: "+",
  horizontal: "-", vertical: "|", topT: "+", bottomT: "+",
  leftT: "+", rightT: "+", cross: "+",
} as const;

export interface TuiTheme {
  readonly profile: TuiPresentationProfile;
  readonly ascii: boolean;
  /** A role as ink; the terminal's own foreground where the palette leaves it open. */
  ink(role: TuiColorRole): RGBA;
  /** A role as ground; the terminal's own background where the palette leaves it open. */
  ground(role: TuiColorRole): RGBA;
  /** How words in a role are set: by colour where there is one, by weight where there is not. */
  type(role: TuiColorRole, bold?: boolean): { fg: RGBA; attributes: number };
  /** Border of anything that encloses: rounded corners, or `+-|` in ASCII. */
  readonly frame: { borderStyle: BorderStyle; customBorderChars?: typeof ASCII_BORDER_CHARS };
  /** Turns drawn and animated frames into this theme's colours. */
  readonly painter: FramePainter;
}

function resolve(value: string | number | undefined, open: RGBA): RGBA {
  if (value === undefined) return open;
  return typeof value === "string" ? RGBA.fromHex(value) : RGBA.fromIndex(value);
}

/** Roles that sit back when weight is all that separates them from the text. */
const QUIET_ROLES: ReadonlySet<TuiColorRole> = new Set(["muted", "rule", "border"]);

export function createTuiTheme(profile: TuiPresentationProfile): TuiTheme {
  const { palette, design } = profile;
  const ascii = design.glyphMode === "ascii";
  const weight = (role: TuiColorRole) => (
    design.colorMode !== "none" ? TextAttributes.NONE
      : QUIET_ROLES.has(role) ? TextAttributes.DIM
        : role === "accent" ? TextAttributes.BOLD : TextAttributes.NONE
  );
  const ink = (role: TuiColorRole) => resolve(palette[role], RGBA.defaultForeground());
  return {
    profile,
    ascii,
    ink,
    ground: (role) => resolve(palette[role], RGBA.defaultBackground()),
    type: (role, bold = false) => ({ fg: ink(role), attributes: weight(role) | (bold ? TextAttributes.BOLD : TextAttributes.NONE) }),
    frame: ascii ? { borderStyle: "single", customBorderChars: ASCII_BORDER_CHARS } : { borderStyle: "rounded" },
    painter: createFramePainter(profile),
  };
}

/** Coloured spans as text a `TextRenderable` can show. */
export function chromeText(theme: TuiTheme, spans: readonly ChromeSpan[]): StyledText {
  return new StyledText(spans.map((span): TextChunk => ({
    __isChunk: true,
    text: span.text,
    ...theme.type(span.ink, span.bold),
  })));
}

export function markdownSyntaxStyle(theme: TuiTheme): SyntaxStyle {
  const style = (role: TuiColorRole, attributes: Record<string, boolean> = {}) => ({ fg: theme.ink(role), ...attributes });
  // Hierarchy comes from weight, not hue: only the top heading is accented,
  // so warning and danger colours keep their meaning.
  const heading = style("text", { bold: true });
  return SyntaxStyle.fromStyles({
    default: style("text"),
    "markup.heading": heading,
    "markup.heading.1": style("accent", { bold: true }),
    "markup.heading.2": heading,
    "markup.heading.3": heading,
    "markup.heading.4": style("muted", { bold: true }),
    "markup.heading.5": style("muted", { bold: true }),
    "markup.heading.6": style("muted", { bold: true }),
    "markup.strong": style("text", { bold: true }),
    "markup.italic": style("text", { italic: true }),
    "markup.strikethrough": style("muted", { dim: true }),
    "markup.raw": style("info"),
    "markup.raw.block": style("info"),
    "markup.link": style("info", { underline: true }),
    "markup.link.label": style("info", { underline: true }),
    "markup.link.url": style("muted", { underline: true }),
    "markup.list": style("accent"),
    "markup.list.checked": style("success", { bold: true }),
    "markup.list.unchecked": style("muted"),
    "markup.quote": style("muted", { italic: true }),
    label: style("muted"),
    "punctuation.special": style("muted"),
    // Rules, table lines and the bar beside a quotation.
    conceal: style("border"),
    // Code keeps to three inks as well: what the language says, what is quoted, and what is remarked.
    keyword: style("info"),
    string: style("accent"),
    number: style("accent"),
    comment: style("muted", { italic: true }),
    function: style("text", { bold: true }),
    "function.method": style("text"),
    "function.call": style("text"),
    "function.builtin": style("text"),
  });
}
