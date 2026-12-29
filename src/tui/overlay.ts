/**
 * What a dialog shows and how much room it takes, decided without drawing
 * anything: the title split into a heading and what follows it, an option read
 * as a row, and the size and place of the box. `host/dialogs.ts` builds it.
 */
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

/** Familiar answers keep a colour of their own as a second cue; everything else is plain. */
export function overlayAnswerInk(label: string): TuiColorRole | undefined {
  const answer = label.replace(/\s+/g, " ").trim().toLowerCase().replace(/^\d\s*[·.)-]\s*/, "");
  if (/^(yes|easy)\b/.test(answer)) return "success";
  if (/^(no|again)\b/.test(answer) || /\b(delete|trash|reject)\b/.test(answer)) return "danger";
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
  readonly body: number;
  readonly list: number;
}

/** Share the desk's rows between text and list, and set the box a little above the middle. */
export function overlayBox(desk: OverlayDesk, width: number, needs: OverlayNeeds): OverlayBox {
  const margin = desk.height >= 28 ? 3 : desk.height >= 16 ? 1 : 0;
  const room = Math.max(1, desk.height - (2 * margin) - OVERLAY_FRAME.rows - needs.fixed);
  const list = Math.min(needs.list, Math.max(room - needs.body, Math.ceil(room / 2)));
  const body = Math.min(needs.body, Math.max(0, room - list));
  const height = OVERLAY_FRAME.rows + needs.fixed + body + list;
  return {
    left: Math.max(0, Math.floor((desk.width - width) / 2)),
    top: Math.max(0, Math.floor((desk.height - height) / 3)),
    width,
    height,
    body,
    list,
  };
}
