/**
 * The TUI's colour roles for one theme and colour depth. Truecolour values
 * come straight from the shared design contract; the indexed tables below are
 * their nearest xterm-256 and ANSI-16 neighbours, chosen per theme so light
 * terminals get dark ink. Surfaces choose a role, never a colour.
 */
import { keatingDesignContract, type DesignThemeName, type TerminalColorMode } from "./design-contract.js";

/**
 * surface:  the page itself; only painted in truecolour, otherwise the terminal's own.
 * raised:   the learner's turn, and a selection that does not have the keyboard.
 * text:     reading matter.
 * muted:    supporting words: labels, hints, times.
 * rule:     lines that separate; quieter than any word.
 * border:   lines that enclose something you can act on.
 * accent:   Keating's green as ink.
 * fill:     Keating's green as a filled bar: the one row that has the keyboard.
 * onFill:   words on `fill`.
 */
export const TUI_COLOR_ROLES = [
  "surface", "raised", "text", "muted", "rule", "border", "accent", "fill", "onFill",
  "focus", "success", "warning", "danger", "info",
] as const;
export type TuiColorRole = (typeof TUI_COLOR_ROLES)[number];

/** A hex string in truecolour, a palette index in 256 and 16 colours, undefined where the terminal decides. */
export type TuiPalette = Readonly<Record<TuiColorRole, string | number | undefined>>;

type IndexedPalette = Readonly<Record<Exclude<TuiColorRole, "surface">, number | undefined>>;

const ANSI_256: Readonly<Record<DesignThemeName, IndexedPalette>> = {
  dark: {
    raised: 235, text: 254, muted: 108, rule: 239, border: 65, accent: 78, fill: 78, onFill: 16,
    focus: 117, success: 78, warning: 215, danger: 210, info: 111,
  },
  light: {
    raised: 254, text: 234, muted: 240, rule: 250, border: 243, accent: 22, fill: 29, onFill: 231,
    focus: 22, success: 22, warning: 94, danger: 124, info: 25,
  },
};

const ANSI_16: Readonly<Record<DesignThemeName, IndexedPalette>> = {
  dark: {
    raised: undefined, text: 15, muted: 7, rule: 8, border: 7, accent: 10, fill: 2, onFill: 0,
    focus: 14, success: 10, warning: 11, danger: 9, info: 12,
  },
  light: {
    raised: undefined, text: 0, muted: 8, rule: 7, border: 8, accent: 2, fill: 2, onFill: 15,
    focus: 2, success: 2, warning: 3, danger: 1, info: 4,
  },
};

const NO_COLOR = Object.fromEntries(TUI_COLOR_ROLES.map((role) => [role, undefined])) as TuiPalette;

/** Blend two `#rrggbb` colours; `amount` 0 is `from`. */
export function mixHex(from: string, to: string, amount: number): string {
  const channel = (hex: string, index: number) => Number.parseInt(hex.slice(1 + (index * 2), 3 + (index * 2)), 16);
  return `#${[0, 1, 2].map((index) => (
    Math.round(channel(from, index) + ((channel(to, index) - channel(from, index)) * amount)).toString(16).padStart(2, "0")
  )).join("")}`;
}

export function createTuiPalette(theme: DesignThemeName, colorMode: TerminalColorMode): TuiPalette {
  if (colorMode === "none") return NO_COLOR;
  if (colorMode === "ansi16") return { surface: undefined, ...ANSI_16[theme] };
  if (colorMode === "ansi256") return { surface: undefined, ...ANSI_256[theme] };
  const colors = keatingDesignContract.themes[theme].colors;
  return {
    surface: colors.surface,
    raised: colors.surfaceRaised,
    text: colors.text,
    muted: colors.mutedText,
    // The contract's border has to outline controls; a mere divider can sit back.
    rule: mixHex(colors.surface, colors.border, theme === "dark" ? 0.45 : 0.28),
    border: theme === "dark" ? colors.border : mixHex(colors.surface, colors.border, 0.55),
    accent: colors.accentText,
    fill: colors.accent,
    onFill: colors.onAccent,
    focus: colors.focus,
    success: colors.success,
    warning: colors.warning,
    danger: colors.danger,
    info: colors.info,
  };
}
