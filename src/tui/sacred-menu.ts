/**
 * The one list every surface uses: the command palette, the pickers, the home
 * screen and the side panel. `menuLines` lays rows out in aligned columns as
 * plain data; `SacredMenuRenderable` paints them, scrolls them and reports what
 * is chosen.
 *
 * Exactly one row on screen is ever a filled bar, and it is the row the
 * keyboard is on. A list without the keyboard keeps its place with a marker
 * and a faint band instead.
 */
import {
  MouseButton,
  SelectRenderable,
  TextAttributes,
  type MouseEvent,
  type OptimizedBuffer,
  type RenderContext,
  type SelectOption,
  type SelectRenderableOptions,
} from "@opentui/core";
import type { ChromeSpan } from "./chrome.js";
import type { TerminalGlyphMode } from "./design-contract.js";
import type { TuiTheme } from "./host/theme.js";
import type { TuiColorRole } from "./palette.js";
import { asciiText, sacredTextWidth, sacredTruncateText } from "./sacred.js";

export interface SacredMenuRow {
  readonly label: string;
  /** Supporting words, aligned in a column of their own. */
  readonly detail?: string;
  /** Flush right: a shortcut, an age, a setting's value. */
  readonly hint?: string;
  /** Colour of the hint where it is what the row is about. */
  readonly hintInk?: TuiColorRole;
  /** Printed once for each run of rows that share it: in the margin when it is short, above them when it is long. */
  readonly group?: string;
  /** Drawn before the label and never shortened: a tree's branches. */
  readonly lead?: string;
  /** Already in effect: the open session, the model in use. */
  readonly current?: boolean;
  /** Colour of the label when it means more than its words. */
  readonly ink?: TuiColorRole;
}

export interface SacredMenuOption extends SelectOption {
  readonly row: SacredMenuRow;
}

/** Pair a row with the opaque value choosing it returns. */
export function menuOption(row: SacredMenuRow, value: unknown): SacredMenuOption {
  return { name: row.label, description: row.detail ?? "", value, row };
}

export interface MenuCell extends ChromeSpan {
  readonly x: number;
}

export interface MenuLine {
  /** Index of the row this line belongs to; null for the space between groups and for a group's name above it. */
  readonly row: number | null;
  readonly cells: readonly MenuCell[];
}

export interface MenuLayout {
  readonly lines: readonly MenuLine[];
  /** Column the selection starts at: everything left of it is margin. */
  readonly bar: number;
  /** Column the labels start at. */
  readonly words: number;
  /** What was shortened or left out, in full, by row. */
  readonly cut: ReadonlyMap<number, string>;
}

export interface MenuLayoutOptions {
  readonly width: number;
  /** Lines on screen. Rows that need more of them leave the last column to the scroll bar. */
  readonly height?: number;
  readonly glyphMode: TerminalGlyphMode;
  /** What was typed to filter the rows; where it occurs is picked out. */
  readonly query?: string;
  /** Run the groups together, without a blank line between them. */
  readonly dense?: boolean;
}

/** The marker and the space after it. */
const MARKER = 2;
const GAP = 2;
/** The group names need a margin; where rows have to be cut and get less room than this beside it, they are left out. */
const MIN_ROOM_BESIDE_GROUPS = { plain: 26, detailed: 46 } as const;
/** Longer than this, a group's name would take the rows' room, and stands above them instead. */
const MAX_GROUP_BESIDE = 16;
const MIN_LABEL = 14;
/** How many shortened details one shortened label is worth: a row is found by its label. */
const CUT_LABEL = 3;
/** A detail column narrower than this is left out, and one that would cut most of its details needs more to say anything. */
const MIN_DETAIL = { whole: 12, cut: 24 } as const;

/** Split `text` around the first place `query` occurs in it. */
function marked(text: string, query: string, ink: TuiColorRole, x: number): MenuCell[] {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return [{ x, text, ink }];
  const [before, match, after] = [text.slice(0, at), text.slice(at, at + query.length), text.slice(at + query.length)];
  const start = x + sacredTextWidth(before);
  return [
    ...(before ? [{ x, text: before, ink }] : []),
    { x: start, text: match, ink: "accent", bold: true },
    ...(after ? [{ x: start + sacredTextWidth(match), text: after, ink }] : []),
  ];
}

const widest = (texts: readonly string[]) => Math.max(0, ...texts.map(sacredTextWidth));
const groupsStandAbove = (rows: readonly SacredMenuRow[]) => widest(rows.map((row) => row.group ?? "")) > MAX_GROUP_BESIDE;
/** Whether row `index` is the first of a group. */
const opensGroup = (rows: readonly SacredMenuRow[], index: number) => Boolean(rows[index]!.group) && rows[index]!.group !== rows[index - 1]?.group;

/** Cells a menu would like so that no row is cut. */
export function menuWidth(rows: readonly SacredMenuRow[]): number {
  const label = (row: SacredMenuRow) => `${row.lead ?? ""}${row.label}`;
  const detailed = rows.filter((row) => row.detail);
  const [groups, labels, beside, details, hints] = [
    widest(rows.map((row) => row.group ?? "")),
    widest(rows.map(label)),
    widest(detailed.map(label)),
    widest(detailed.map((row) => row.detail!)),
    widest(rows.map((row) => row.hint ?? "")),
  ];
  const words = Math.max(labels, details > 0 ? beside + GAP + details : 0);
  return (groups > 0 && !groupsStandAbove(rows) ? MARKER + groups + GAP : 0) + MARKER + words + (hints > 0 ? GAP + hints : 0) + 1;
}

export function menuLines(rows: readonly SacredMenuRow[], options: MenuLayoutOptions): MenuLayout {
  const { glyphMode } = options;
  const scrolls = menuHeight(rows, options.dense) > (options.height ?? Infinity);
  const width = Math.max(8, Math.floor(options.width)) - (scrolls ? 1 : 0);
  const query = options.query?.trim() ?? "";
  const plain = (text: string | undefined) => (glyphMode === "ascii" ? asciiText(text ?? "") : text ?? "");

  const wantsDetail = rows.some((row) => row.detail);
  // A group's name starts where the words of a list without groups would.
  const margin = MARKER + widest(rows.map((row) => plain(row.group))) + GAP;
  const above = groupsStandAbove(rows);
  const grouped = !above && rows.some((row) => row.group)
    && (width >= menuWidth(rows) || width - margin >= MIN_ROOM_BESIDE_GROUPS[wantsDetail ? "detailed" : "plain"]);
  const bar = grouped ? margin : 0;
  const hints = widest(rows.map((row) => plain(row.hint)));
  // Only a label with a detail beside it has to end where the details begin.
  const detailed = rows.filter((row) => row.detail);
  const labelWidths = detailed.map((row) => sacredTextWidth(plain(`${row.lead ?? ""}${row.label}`)));
  const labels = Math.max(0, ...labelWidths);
  const detailWidths = detailed.map((row) => sacredTextWidth(plain(row.detail)));
  const details = Math.max(0, ...detailWidths);
  // One cell of air inside the bar's right end.
  const room = width - bar - MARKER - 1 - (hints > 0 ? hints + GAP : 0);
  /** The room split after `cells` of label: what the details get, and how much of either would be shortened. */
  const split = (cells: number) => {
    const detailWidth = room - cells - GAP;
    const short = detailWidths.filter((detail) => detail > detailWidth).length;
    const showDetail = wantsDetail && detailWidth >= Math.min(MIN_DETAIL[short * 2 > detailWidths.length ? "cut" : "whole"], details);
    // Without its details a row has the room to itself.
    const [labelRoom, lost] = showDetail ? [cells, short] : [room, detailWidths.length];
    return { labelWidth: cells, detailWidth, showDetail, cost: lost + (labelWidths.filter((label) => label > labelRoom).length * CUT_LABEL) };
  };
  // Labels get what the details leave over, and half the room where both are long. But one long label should
  // not cost every other row its details, nor a long detail a label its end: the column may end with any label.
  const even = Math.min(labels, Math.max(MIN_LABEL, Math.floor(room * 0.5), room - GAP - details));
  const { labelWidth, detailWidth, showDetail } = [...new Set(labelWidths.map((cells) => Math.max(MIN_LABEL, cells)))]
    .sort((left, right) => right - left).map(split)
    .reduce((best, next) => (next.cost < best.cost ? next : best), split(even));

  const start = bar + MARKER;
  const lines: MenuLine[] = [];
  const cut = new Map<number, string>();
  rows.forEach((row, index) => {
    const missed = (text: string) => { cut.set(index, [cut.get(index), text].filter(Boolean).join(" · ")); };
    /** `text` in at most `limit` cells. */
    const fit = (text: string, limit: number) => {
      if (sacredTextWidth(text) > limit) missed(text);
      return sacredTruncateText(text, limit, glyphMode);
    };
    const opens = opensGroup(rows, index);
    if (opens && index > 0 && !options.dense) lines.push({ row: null, cells: [] });
    if (opens && above) lines.push({ row: null, cells: [{ x: MARKER, text: sacredTruncateText(plain(row.group), width - MARKER - 1, glyphMode), ink: "muted" }] });
    const cells: MenuCell[] = [];
    if (opens && grouped) cells.push({ x: MARKER, text: plain(row.group), ink: "muted" });
    const lead = plain(row.lead);
    if (lead) cells.push({ x: start, text: lead, ink: "border" });
    const labelX = start + sacredTextWidth(lead);
    const label = fit(plain(row.label), Math.max(1, (showDetail && row.detail ? labelWidth : room) - sacredTextWidth(lead)));
    cells.push(...marked(label, query, row.ink ?? "text", labelX));
    if (showDetail && row.detail) cells.push(...marked(fit(plain(row.detail), detailWidth), query, "muted", start + labelWidth + GAP));
    else if (row.detail) missed(plain(row.detail));
    const hint = plain(row.hint);
    if (hint) cells.push({ x: width - 1 - sacredTextWidth(hint), text: hint, ink: row.hintInk ?? "muted" });
    lines.push({ row: index, cells });
  });
  return { lines, bar, words: start, cut };
}

/** Lines a menu needs to show everything at once, with the space between groups unless they run together. */
export function menuHeight(rows: readonly SacredMenuRow[], dense = false): number {
  const groups = rows.filter((_, index) => opensGroup(rows, index)).length;
  const spaces = dense ? 0 : groups > 0 && rows[0]!.group ? groups - 1 : groups;
  return rows.length + spaces + (groupsStandAbove(rows) ? groups : 0);
}

/**
 * The first line to show so that `selected` stays in view. The list only moves
 * when the selection reaches an edge, and shows one line past it so there is
 * always a hint of what comes next.
 */
export function menuScroll(top: number, selected: number, visible: number, total: number): number {
  const last = Math.max(0, total - visible);
  const margin = visible > 4 ? 1 : 0;
  if (selected - margin < top) return Math.max(0, Math.min(last, selected - margin));
  if (selected + margin >= top + visible) return Math.max(0, Math.min(last, selected + margin - visible + 1));
  return Math.min(top, last);
}

/**
 * How the selected row looks. `focus` fills it while the list has the keyboard;
 * `always` fills it for a list that answers to somebody else's keys, such as
 * the filter above it; `soft` marks it and `none` hides it.
 */
export type MenuEmphasis = "focus" | "always" | "soft" | "none";

export interface SacredMenuRenderableOptions extends Omit<SelectRenderableOptions, "options"> {
  theme: TuiTheme;
  options?: SacredMenuOption[];
  /** Role behind the rows; the page's surface unless the list sits on something else. */
  ground?: TuiColorRole;
  emphasis?: MenuEmphasis;
  dense?: boolean;
}

const MARKS = { unicode: { selected: "›", current: "●", thumb: "▐" }, ascii: { selected: ">", current: "*", thumb: "|" } } as const;

/** Keyboard movement and selection events come from `SelectRenderable`; the drawing is ours. */
export class SacredMenuRenderable extends SelectRenderable {
  private readonly theme: TuiTheme;
  private readonly groundRole: TuiColorRole;
  private emphasisValue: MenuEmphasis;
  private denseValue: boolean;
  private queryValue = "";
  private fillRole: TuiColorRole = "fill";
  private firstLine = 0;
  private pressed: number | null = null;
  private layoutOf: { options: SelectOption[]; width: number; height: number; query: string; dense: boolean; layout: MenuLayout } | null = null;

  constructor(ctx: RenderContext, { theme, ground = "surface", emphasis = "focus", dense = false, ...options }: SacredMenuRenderableOptions) {
    super(ctx, { wrapSelection: true, showDescription: false, ...options });
    this.theme = theme;
    this.groundRole = ground;
    this.emphasisValue = emphasis;
    this.denseValue = dense;
  }

  get emphasis(): MenuEmphasis {
    return this.emphasisValue;
  }

  set emphasis(value: MenuEmphasis) {
    if (this.emphasisValue === value) return;
    this.emphasisValue = value;
    this.requestRender();
  }

  /** Text to pick out in the rows. */
  set query(value: string) {
    if (this.queryValue === value) return;
    this.queryValue = value;
    this.requestRender();
  }

  /** Whether groups run together; see `MenuLayoutOptions`. */
  set dense(value: boolean) {
    if (this.denseValue === value) return;
    this.denseValue = value;
    this.requestRender();
  }

  /** Colour of the filled bar: green, unless choosing the row deserves a warning. */
  set fill(role: TuiColorRole) {
    if (this.fillRole === role) return;
    this.fillRole = role;
    this.requestRender();
  }

  /** The option under the pointer, or null between and below rows. */
  optionAt(screenY: number): number | null {
    const line = this.firstLine + (screenY - this.screenY);
    return screenY < this.screenY || screenY >= this.screenY + this.height ? null : this.layout().lines[line]?.row ?? null;
  }

  private layout(): MenuLayout {
    const { options, width, height, queryValue: query, denseValue: dense } = this;
    let last = this.layoutOf;
    if (last?.options !== options || last.width !== width || last.height !== height || last.query !== query || last.dense !== dense) {
      const rows = (options as SacredMenuOption[]).map((option) => option.row);
      last = { options, width, height, query, dense, layout: menuLines(rows, { width, height, query, dense, glyphMode: this.theme.profile.design.glyphMode }) };
      this.layoutOf = last;
    }
    return last.layout;
  }

  protected override renderSelf(): void {
    if (this.visible && this.frameBuffer && this.isDirty) this.paint(this.frameBuffer);
  }

  private paint(buffer: OptimizedBuffer): void {
    const { theme, width, height } = this;
    const marks = MARKS[theme.profile.design.glyphMode];
    const ground = theme.ground(this.groundRole);
    buffer.clear(ground);
    if (this.options.length === 0) return;
    const { lines, bar } = this.layout();
    const selected = this.getSelectedIndex();
    this.firstLine = menuScroll(this.firstLine, lines.findIndex((line) => line.row === selected), height, lines.length);
    const overflows = lines.length > height;
    const barWidth = width - bar - (overflows ? 1 : 0);
    const filled = this.emphasisValue === "always" || (this.emphasisValue === "focus" && this.focused);
    // Without a colour to fill with, the bar is the terminal's own inverse video.
    const inverse = theme.profile.palette.fill === undefined ? TextAttributes.INVERSE : TextAttributes.NONE;

    for (let y = 0; y < height; y += 1) {
      const line = lines[this.firstLine + y];
      if (!line) break;
      const isSelected = line.row === selected && this.emphasisValue !== "none";
      const isBar = isSelected && filled;
      const band = isBar ? theme.ground(this.fillRole) : isSelected && theme.profile.palette.raised !== undefined ? theme.ground("raised") : ground;
      if (isSelected) {
        if (isBar && inverse) buffer.drawText(" ".repeat(barWidth), bar, y, theme.ink("text"), ground, inverse);
        else buffer.fillRect(bar, y, barWidth, 1, band);
      }
      const option = line.row === null ? undefined : this.options[line.row] as SacredMenuOption | undefined;
      const mark = isSelected && !isBar ? marks.selected : option?.row.current ? marks.current : "";
      const cells = mark ? [{ x: bar, text: mark, ink: "accent" } as MenuCell, ...line.cells] : line.cells;
      for (const cell of cells) {
        const onBar = isBar && cell.x >= bar;
        const { fg, attributes } = theme.type(onBar ? "onFill" : cell.ink, cell.bold);
        buffer.drawText(cell.text, cell.x, y, fg, cell.x >= bar ? band : ground, onBar ? attributes | inverse : attributes);
      }
    }
    if (!overflows) return;
    const thumb = Math.max(1, Math.round((height / lines.length) * height));
    const at = Math.round((this.firstLine / (lines.length - height)) * (height - thumb));
    const { fg, attributes } = theme.type("border");
    for (let y = at; y < at + thumb; y += 1) buffer.drawText(marks.thumb, width - 1, y, fg, ground, attributes);
  }

  protected override onMouseEvent(event: MouseEvent): void {
    if (event.type === "scroll") {
      if (event.scroll?.direction === "up") this.moveWithoutWrapping(-1);
      else if (event.scroll?.direction === "down") this.moveWithoutWrapping(1);
      event.stopPropagation();
      return;
    }
    if (event.button !== MouseButton.LEFT || (event.type !== "down" && event.type !== "up")) return;
    const index = this.optionAt(event.y);
    if (event.type === "down") {
      this.pressed = index;
      if (index !== null) this.setSelectedIndex(index);
      return;
    }
    // A press that slides off its row is a change of mind.
    if (index !== null && index === this.pressed) this.selectCurrent();
    this.pressed = null;
  }

  private moveWithoutWrapping(step: -1 | 1): void {
    const next = this.getSelectedIndex() + step;
    if (next >= 0 && next < this.options.length) this.setSelectedIndex(next);
  }
}
