/**
 * The page: how one terminal size becomes the edges every surface shares. The
 * header, the transcript, the composer and the status line hang from the same
 * columns, so a line of words starts `PAGE_WORDS` cells in wherever it is
 * printed. Pure arithmetic; the shell and the view only apply it.
 */

/** Cells from the page's left edge to a turn's glyph and to the composer's prompt. */
export const PAGE_GLYPH = 2;
/** Cells from the page's left edge to the first word of any line. */
export const PAGE_WORDS = 4;
/** Cells kept clear on the right, so prose ends where the composer's text does. */
export const PAGE_MARGIN = 2;
/** The composer around one line of text. It rises over the reading surface as the question gets longer. */
export const COMPOSER_ROWS = 3;
/** Lines of a question in view at once: about a paragraph. Longer ones scroll. */
const MAX_LINES = 8;

/** The eye loses its place on longer lines, so a wider terminal gets margins instead. */
const MAX_COLUMNS = 100;

export interface TuiPage {
  /** Blank columns before the page. A whole number: OpenTUI rounds boxes and text apart at half a cell. */
  readonly left: number;
  /** Width of the page, which every surface on it spans. */
  readonly columns: number;
  /** Width of a line of words, from `PAGE_WORDS` to the right margin. */
  readonly words: number;
  /** Rows of a reading surface: what the header, composer and status line leave over. */
  readonly rows: number;
  /** Most lines the composer shows, so that it never takes more than half of the reading surface. */
  readonly lines: number;
  /** Blank rows above the header and below the status line. */
  readonly margin: number;
  /** Rows the header takes with the blank row under it; 0 on terminals too short to spare one. */
  readonly header: number;
  /** Blank rows between the reading surface and the composer. */
  readonly rest: number;
}

/** Lay out a terminal of `width` x `height` cells, `panel` of whose columns belong to the side panel. */
export function tuiPage(width: number, height: number, panel = 0): TuiPage {
  const desk = Math.max(20, Math.floor(width) - Math.max(0, panel));
  const gutter = desk >= 72 ? 2 : desk >= 40 ? 1 : 0;
  const columns = Math.min(MAX_COLUMNS, desk - (2 * gutter));
  const tall = Math.max(6, Math.floor(height));
  const margin = tall >= 30 ? 1 : 0;
  const header = tall >= 12 ? 2 : tall >= 9 ? 1 : 0;
  const rest = tall >= 18 ? 1 : 0;
  const rows = Math.max(1, tall - (2 * margin) - header - rest - COMPOSER_ROWS - 1);
  return {
    left: Math.max(0, Math.floor((desk - columns) / 2)),
    columns,
    words: columns - PAGE_WORDS - PAGE_MARGIN,
    rows,
    lines: Math.max(1, Math.min(MAX_LINES, Math.floor(rows / 2))),
    margin,
    header,
    rest,
  };
}

/** Width of the side panel, with its rule, until the learner drags it elsewhere. */
export function sidePanelWidth(terminalWidth: number): number {
  if (terminalWidth >= 140) return 34;
  if (terminalWidth >= 112) return 30;
  return 24;
}

/** Below this the panel would leave no room to read beside it. */
export function sidePanelFits(terminalWidth: number, terminalHeight: number): boolean {
  return terminalWidth >= 88 && terminalHeight >= 22;
}
