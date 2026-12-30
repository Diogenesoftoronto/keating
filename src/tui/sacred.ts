/**
 * Text for a terminal: how many cells it takes, how it is cut and wrapped, and
 * how it reads in seven-bit ASCII. The interface around it follows the grammar
 * of the official Sacred/SRCL component catalog, https://www.sacred.computer/,
 * in an OpenTUI-native adaptation and not in copied React component code.
 */

export type SacredGlyphMode = "unicode" | "ascii";

const CSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const OSC_ESCAPE = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
const OTHER_ESCAPE = /\u001b[@-_]/g;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/g;
const UNSAFE_FORMAT_CHARACTER = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const ZERO_WIDTH_CODE_POINT = /[\p{Mark}\u200c\ufe00-\ufe0f]/u;

interface TerminalUnit {
  text: string;
  width: number;
  regional: boolean;
}

function boundedWidth(width: number | undefined, fallback: number): number {
  const candidate = width === undefined ? fallback : width;
  if (!Number.isFinite(candidate)) return Math.max(0, Math.floor(fallback));
  return Math.max(0, Math.floor(candidate));
}

function stripTerminalControl(value: string): string {
  return value
    .replace(OSC_ESCAPE, "")
    .replace(CSI_ESCAPE, "")
    .replace(OTHER_ESCAPE, "")
    .replace(UNSAFE_FORMAT_CHARACTER, "")
    .replace(CONTROL_CHARACTER, " ");
}

const ASCII_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/⌘/g, "Cmd"],
  [/⌃/g, "Ctrl"],
  [/⌥/g, "Alt"],
  [/⇧/g, "Shift"],
  [/↵/g, "Enter"],
  [/←/g, "Left"],
  [/↑/g, "Up"],
  [/↓/g, "Down"],
  [/→/g, "->"],
  [/…/g, "..."],
  [/[–—─━]/g, "-"],
  [/[│┃┊]/g, "|"],
  [/[╭╮╰╯┌┐└┘├┤┬┴┼╦]/g, "+"],
  [/[▶▸›]/g, ">"],
  [/[▼▾]/g, "v"],
  [/[▲▴]/g, "^"],
  [/◐/g, "~"],
  [/[◆●•▣]/g, "*"],
  [/·/g, "-"],
  [/[◇○]/g, "o"],
  [/✓/g, "+"],
  [/[✕✗×]/g, "x"],
  [/’/g, "'"],
  [/[“”]/g, '"'],
];

/** The interface's own words and marks in seven-bit ASCII. Spacing and line breaks are kept, so aligned columns stay aligned. */
export function asciiText(value: string): string {
  let result = value;
  for (const [source, replacement] of ASCII_REPLACEMENTS) result = result.replace(source, replacement);
  return result
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\n\x20-\x7e]/g, "?");
}

/** Strip terminal controls, collapse whitespace, and optionally provide strict ASCII text. */
export function sacredSanitizeText(
  value: string,
  glyphMode: SacredGlyphMode = "unicode",
  uppercase = false,
): string {
  const compact = stripTerminalControl(value).replace(/\s+/g, " ").trim();
  const safe = glyphMode === "ascii" ? asciiText(compact) : compact;
  return uppercase ? safe.toLocaleUpperCase("en-US") : safe;
}

const displayText = sacredSanitizeText;

function isRegionalIndicator(codePoint: number): boolean {
  return codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff;
}

function isZeroWidth(codePoint: number, character: string): boolean {
  return codePoint === 0x200d
    || (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff)
    || ZERO_WIDTH_CODE_POINT.test(character);
}

function isWide(codePoint: number): boolean {
  return codePoint >= 0x1100 && (
    codePoint <= 0x115f
    || codePoint === 0x2329
    || codePoint === 0x232a
    || (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f)
    || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
    || (codePoint >= 0xf900 && codePoint <= 0xfaff)
    || (codePoint >= 0xfe10 && codePoint <= 0xfe19)
    || (codePoint >= 0xfe30 && codePoint <= 0xfe6f)
    || (codePoint >= 0xff00 && codePoint <= 0xff60)
    || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
    || (codePoint >= 0x1f300 && codePoint <= 0x1faff)
    || (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

function terminalUnits(value: string): TerminalUnit[] {
  const units: TerminalUnit[] = [];
  let joinNext = false;
  let pendingRegional = false;

  for (const character of [...stripTerminalControl(value)]) {
    const codePoint = character.codePointAt(0) ?? 0;
    const previous = units.at(-1);
    if (isZeroWidth(codePoint, character)) {
      if (previous) {
        previous.text += character;
        // Emoji presentation selectors promote otherwise narrow symbols such
        // as copyright/keycap bases to a two-cell terminal grapheme.
        if (codePoint === 0xfe0f) previous.width = Math.max(previous.width, 2);
      }
      joinNext = codePoint === 0x200d && previous !== undefined;
      continue;
    }

    const regional = isRegionalIndicator(codePoint);
    const width = isWide(codePoint) ? 2 : 1;
    if (previous && joinNext) {
      previous.text += character;
      previous.width = Math.max(previous.width, width);
      joinNext = false;
      pendingRegional = false;
      continue;
    }
    if (previous && regional && pendingRegional && previous.regional) {
      previous.text += character;
      previous.width = 2;
      pendingRegional = false;
      continue;
    }

    units.push({ text: character, width, regional });
    pendingRegional = regional;
  }
  return units;
}

/** Terminal-cell width for the dependency-free presentation strings in this module. */
export function sacredTextWidth(value: string): number {
  // Nearly all that is ever measured takes a cell a letter.
  if (/^[ -~]*$/.test(value)) return value.length;
  return terminalUnits(value).reduce((total, unit) => total + unit.width, 0);
}

function takeColumns(value: string, width: number): string {
  const limit = Math.max(0, width);
  let used = 0;
  let result = "";
  for (const unit of terminalUnits(value)) {
    if (used + unit.width > limit) break;
    result += unit.text;
    used += unit.width;
  }
  return result;
}

function truncateDisplay(value: string, width: number, glyphMode: SacredGlyphMode): string {
  const limit = Math.max(0, width);
  if (limit === 0) return "";
  if (sacredTextWidth(value) <= limit) return value;
  const marker = glyphMode === "unicode" ? "…" : "~";
  const markerWidth = sacredTextWidth(marker);
  if (limit <= markerWidth) return takeColumns(marker, limit);
  return `${takeColumns(value, limit - markerWidth)}${marker}`;
}

/** Sanitize and truncate text to a terminal-cell budget, including its marker. */
export function sacredTruncateText(
  value: string,
  width: number,
  glyphMode: SacredGlyphMode = "unicode",
): string {
  const safeWidth = boundedWidth(width, 0);
  return truncateDisplay(sacredSanitizeText(value, glyphMode), safeWidth, glyphMode);
}

/** An address or a path up to its last slash, not counting the two after a scheme. */
const WHOLE_PARTS = /^.*[^:/]\//;

/**
 * Break text at word boundaries into lines of at most `width` cells; line breaks
 * are kept. A longer word is cut, an address or a path between two of its parts.
 */
export function sacredWrapText(text: string, width: number): string[] {
  const limit = Math.max(1, Math.floor(width));
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && sacredTextWidth(line) + 1 + sacredTextWidth(word) > limit) {
        lines.push(line);
        line = "";
      }
      line = line ? `${line} ${word}` : word;
      while (sacredTextWidth(line) > limit) {
        const head = takeColumns(line, limit);
        // A character wider than the line still has to go somewhere.
        const cut = WHOLE_PARTS.exec(head)?.[0] || head || [...line][0]!;
        lines.push(cut);
        line = line.slice(cut.length);
      }
    }
    return [...lines, line];
  });
}
