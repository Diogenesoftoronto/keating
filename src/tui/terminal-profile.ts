import type { CellEncoding } from "./brand/cells.js";
import { logoEncoding } from "./brand/logo.js";
import {
  terminalDesignProfile,
  type DesignThemeName,
  type TerminalColorMode,
  type TerminalDesignProfile,
  type TerminalGlyphMode,
} from "./design-contract.js";
import { createTuiPalette, type TuiPalette } from "./palette.js";

export type TerminalEnvironment = Readonly<Record<string, string | undefined>>;

export interface TuiTerminalMarks {
  user: string;
  assistant: string;
  tool: string;
  artifact: string;
  notice: string;
  error: string;
}

export interface TuiPresentationProfile {
  theme: DesignThemeName;
  design: TerminalDesignProfile;
  /** Colour roles for this theme at this colour depth. */
  palette: TuiPalette;
  marks: TuiTerminalMarks;
  /** What the logo and its animations are drawn with. */
  encoding: CellEncoding;
}

function envFlag(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

export function detectTerminalColorMode(env: TerminalEnvironment = process.env): TerminalColorMode {
  if (Object.prototype.hasOwnProperty.call(env, "NO_COLOR") || env.FORCE_COLOR === "0") return "none";
  if (env.FORCE_COLOR === "3") return "truecolor";
  if (env.FORCE_COLOR === "2") return "ansi256";
  if (env.FORCE_COLOR === "1") return "ansi16";
  const colorTerm = env.COLORTERM?.toLowerCase() ?? "";
  const term = env.TERM?.toLowerCase() ?? "";
  if (colorTerm.includes("truecolor") || colorTerm.includes("24bit") || term.includes("direct")) return "truecolor";
  if (term.includes("256color")) return "ansi256";
  if (term === "dumb" || term === "") return "none";
  return "ansi16";
}

export function detectTerminalGlyphMode(env: TerminalEnvironment = process.env): TerminalGlyphMode {
  if (envFlag(env.KEATING_ASCII) || env.TERM?.toLowerCase() === "dumb") return "ascii";
  const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "").toUpperCase();
  return locale === "C" || locale === "POSIX" ? "ascii" : "unicode";
}

export function detectTerminalTheme(env: TerminalEnvironment = process.env): DesignThemeName {
  if (env.KEATING_THEME === "light" || env.KEATING_THEME === "dark") return env.KEATING_THEME;
  const background = Number.parseInt(env.COLORFGBG?.split(";").at(-1) ?? "", 10);
  return Number.isFinite(background) && (background === 7 || background >= 9) ? "light" : "dark";
}

export function createTuiPresentationProfile(
  env: TerminalEnvironment = process.env,
): TuiPresentationProfile {
  const theme = detectTerminalTheme(env);
  const glyphMode = detectTerminalGlyphMode(env);
  const colorMode = detectTerminalColorMode(env);
  const design = terminalDesignProfile(theme, colorMode, glyphMode);
  return {
    theme,
    design,
    palette: createTuiPalette(theme, colorMode),
    marks: glyphMode === "ascii"
      ? { user: ">", assistant: "K", tool: "->", artifact: "#", notice: ".", error: "X" }
      : { user: ">", assistant: "◆", tool: "→", artifact: "▣", notice: "·", error: design.states.error.glyph },
    encoding: logoEncoding(glyphMode, env),
  };
}
