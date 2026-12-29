/**
 * What a dialog shows and how much room it takes, decided without drawing
 * anything: the title split into a heading and what follows it, an option read
 * as a row, and the size and place of the box. `host/dialogs.ts` builds it.
 */
import { tuiPage } from "./page.js";
import type { TuiColorRole } from "./palette.js";
import type { SacredMenuRow } from "./sacred-menu.js";
import { sacredTextWidth } from "./sacred.js";

/** Longest heading that still reads as a label on the frame. */
const MAX_HEADING = 40;

export interface OverlayTitle {
  /** Set in the frame's top edge; empty when the title is a whole sentence. */
  readonly heading: string;
  /** Printed above the choices: the question itself, or what to know before answering. */
  readonly lead: string;
  /** Whether `lead` is something to read rather than a remark about the list. */
  readonly question: boolean;
}

/**
 * Callers pass one string. "Library · newest first" is a heading and a remark,
 * "Recall: what is a limit?" and "Question⏎what is a limit?" are a heading and
 * a question, and a title too long for the frame is a question by itself.
 */
export function overlayTitle(title: string): OverlayTitle {
  const text = title.replace(/\r\n?/g, "\n").trim();
  const labelled = /^(\p{Lu}[\p{L} ]{0,16}):\s+([\s\S]+)$/u.exec(text) ?? /^([^\n]+)\n+([\s\S]+)$/.exec(text);
  if (labelled && sacredTextWidth(labelled[1]!) <= MAX_HEADING) return { heading: labelled[1]!.trim(), lead: labelled[2]!.trim(), question: true };
  const [heading = "", ...remarks] = text.split(" · ");
  if (sacredTextWidth(heading) > MAX_HEADING || heading.includes("\n")) return { heading: "", lead: text, question: true };
  const remark = remarks.join(" · ");
  return { heading, lead: remark ? `${remark[0]!.toUpperCase()}${remark.slice(1)}` : "", question: false };
}

/** Ratings, and answers that destroy something, keep a colour of their own as a second cue; everything else is plain. */
export function overlayAnswerInk(label: string): TuiColorRole | undefined {
  const answer = label.replace(/\s+/g, " ").trim().toLowerCase().replace(/^\d\s*[·.)-]\s*/, "");
  if (/^easy\b/.test(answer)) return "success";
  if (/^again\b/.test(answer) || /\b(delete|trash|reject)\b/.test(answer)) return "danger";
  if (/^hard\b/.test(answer)) return "warning";
  if (/^good\b/.test(answer)) return "info";
  if (/^(cancel|close)\b/.test(answer)) return "muted";
  return undefined;
}

/** An option string as a row: "B · Paris" has a key, "Settings — change them" has a detail. */
export function overlayOptionRow(option: string, detail?: string): SacredMenuRow {
  const ink = overlayAnswerInk(option);
  const [, key, keyed] = /^(\d{1,2}|[A-Za-z]) · ([\s\S]+)$/.exec(option) ?? /^(\d{1,2})\. ([\s\S]+)$/.exec(option) ?? [];
  const [, label, described] = /^([\s\S]+?)\s+—\s+([\s\S]+)$/.exec(keyed ?? option) ?? [];
  return {
    ...(key ? { lead: `${key}  ` } : {}),
    label: label ?? keyed ?? option,
    ...(described ?? detail ? { detail: described ?? detail } : {}),
    ...(ink ? { ink } : {}),
  };
}

/**
 * Keys that choose a row outright in a short list: its number or letter, or the
 * first letter of its label where no other row shares it. `j` and `k` stay free
 * for moving.
 */
export function overlayHotkeys(rows: readonly SacredMenuRow[]): ReadonlyMap<string, number> {
  const keys = rows.map((row) => (row.lead?.trim() || row.label.trim()[0] || "").toLowerCase());
  return new Map(keys.flatMap((key, index) => (
    /^[a-z0-9]$/.test(key) && key !== "j" && key !== "k" && keys.indexOf(key) === keys.lastIndexOf(key) ? [[key, index] as const] : []
  )));
}

const MIN_WIDTH = 44;
const MAX_WIDTH = 84;
/** The frame's two edges with a cell of air inside each, and its two rows. */
export const OVERLAY_FRAME = { columns: 4, rows: 2 } as const;

export interface OverlayDesk {
  readonly width: number;
  readonly height: number;
}

/** Width of a dialog whose content would like `natural` cells. */
export function overlayWidth(desk: OverlayDesk, natural: number): number {
  return Math.max(12, Math.min(Math.max(natural + OVERLAY_FRAME.columns, MIN_WIDTH), MAX_WIDTH, desk.width - (desk.width >= 60 ? 4 : 0)));
}

export interface OverlayNeeds {
  /** Rows that are always there: headings, the filter, the blank lines between parts. */
  readonly fixed: number;
  /** Rows of text to read; it scrolls when it gets fewer. */
  readonly body: number;
  /** Rows of the list; it scrolls too. */
  readonly list: number;
}

export interface OverlayBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Blank rows inside the top edge, and as many inside the bottom one. */
  readonly air: number;
  readonly body: number;
  readonly list: number;
}

/** With this many rows to read in, a dialog always has room for air and leaves the composer alone. */
const ROOMY = 20;

/**
 * Place a dialog whose content would like `natural` cells across and, at a
 * given width inside the frame, as many rows as `needs` says.
 *
 * It stands over the reading surface, a little above the middle, so that the
 * composer's frame stays whole beneath it. Where the terminal is too short for
 * that it hides the composer altogether, taking the width of the page.
 */
export function overlayBox(desk: OverlayDesk, natural: number, needs: (inside: number) => OverlayNeeds): OverlayBox {
  const page = tuiPage(desk.width, desk.height);
  const total = (wanted: OverlayNeeds) => OVERLAY_FRAME.rows + wanted.fixed + wanted.body + wanted.list;
  let width = overlayWidth(desk, natural);
  let wanted = needs(width - OVERLAY_FRAME.columns);
  const air = page.rows >= ROOMY || total(wanted) + 2 <= page.rows ? 1 : 0;
  const around = OVERLAY_FRAME.rows + (2 * air);
  let first = page.margin + page.header;
  let rows = page.rows;
  const covers = page.rows < ROOMY && total(wanted) > page.rows;
  if (covers) {
    width = Math.max(width, page.columns);
    wanted = needs(width - OVERLAY_FRAME.columns);
    // The header's own line and the status line stay, as long as there are rows to spare.
    first = Math.max(0, page.header - 1);
    rows = desk.height - first - (page.header > 1 ? 1 : 0);
  }
  const room = Math.max(1, rows - around - wanted.fixed);
  const list = Math.min(wanted.list, Math.max(room - wanted.body, Math.ceil(room / 2)));
  const body = Math.min(wanted.body, Math.max(0, room - list));
  const height = around + wanted.fixed + body + list;
  const spare = Math.max(0, rows - height);
  return {
    left: Math.max(0, Math.floor((desk.width - width) / 2)),
    // Covering the composer, it has to reach down to the composer's lower edge.
    top: first + (covers ? spare : Math.floor(spare / 3)),
    width,
    height,
    air,
    body,
    list,
  };
}
