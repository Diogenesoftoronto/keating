/**
 * The parts of a repository drawn in cells. Every part is a frame with its name
 * in the edge and a bar for how much code it holds; what uses others stands
 * above what it uses. With one part picked out, marks say which others it is
 * tied to and which way, so that nothing rests on color or on lines that cross.
 */
import type { AtlasNode, AtlasPlate } from "../../../shared/codebase/atlas.js";
import type { ChromeSpan } from "../chrome.js";
import type { TerminalGlyphMode } from "../design-contract.js";
import type { TuiColorRole } from "../palette.js";
import { sacredTextWidth, sacredTruncateText } from "../sacred.js";
import { wordSpans, wrapToLines } from "./blocks.js";

const GLYPHS = {
  unicode: { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│", bar: "▇", down: "▼", uses: "▼", usedBy: "▲", both: "◆" },
  ascii: { tl: "+", tr: "+", bl: "+", br: "+", h: "-", v: "|", bar: "=", down: "v", uses: "v", usedBy: "^", both: "*" },
} as const;

const GAP = 2;
/** A row of several shares the page between them; a single one leaves room to say what it is for. */
const WIDEST = { several: 46, single: 30 } as const;
const NARROWEST = 16;

export type PartTie = "picked" | "uses" | "usedBy" | "both" | null;

/** How every box is tied to the one picked out. */
export function tiesTo({ links }: Pick<AtlasPlate, "links">, picked: string | null): (id: string) => PartTie {
  if (picked === null) return () => null;
  const used = new Set(links.flatMap(({ from, to }) => (from === picked ? [to] : [])));
  const users = new Set(links.flatMap(({ from, to }) => (to === picked ? [from] : [])));
  return (id) => (id === picked ? "picked" : used.has(id) && users.has(id) ? "both" : used.has(id) ? "uses" : users.has(id) ? "usedBy" : null);
}

export function compact(count: number): string {
  if (count < 1_000) return String(count);
  const thousands = count / 1_000;
  return thousands < 10 ? `${thousands.toFixed(1).replace(/\.0$/, "")}k` : thousands < 1_000 ? `${Math.round(thousands)}k` : `${(thousands / 1_000).toFixed(1)}M`;
}

/** The end of a long path says more than its beginning. */
function nameIn(name: string, room: number, glyphMode: TerminalGlyphMode): string {
  if (sacredTextWidth(name) <= room) return name;
  const last = name.slice(name.lastIndexOf("/") + 1);
  return last !== name && sacredTextWidth(last) + 2 <= room ? `…/${last}` : sacredTruncateText(name, room, glyphMode);
}

export const partName = ({ name }: Pick<AtlasNode, "name">) => name || "the top folder";

/** The marks of `tiesTo`, for a list of the parts. */
export const TIE_MARKS: Readonly<Record<Exclude<PartTie, null>, string>> = { picked: " ", uses: "▼", usedBy: "▲", both: "◆" };

/** The same as `drawParts` with a row for each part, for a page that is too low for frames. */
export function listParts(plate: AtlasPlate) {
  return (width: number, glyphMode: TerminalGlyphMode): ChromeSpan[][] => {
    const glyph = GLYPHS[glyphMode];
    const boxes = plate.rows.flat();
    const most = Math.max(1, ...boxes.map(({ lines }) => lines));
    const names = Math.min(24, Math.max(0, ...boxes.map((node) => sacredTextWidth(partName(node)))));
    const [bars, counts] = [10, 5];
    const room = width - 2 - names - 2 - bars - 1 - counts - 2;
    return plate.rows.flatMap((row, layer) => row.map((node, at): ChromeSpan[] => {
      const name = nameIn(partName(node), names, glyphMode);
      const bar = glyph.bar.repeat(Math.max(1, Math.round((node.lines / most) * bars)));
      const said = node.purpose && room >= 12 ? sacredTruncateText(node.purpose.replaceAll("`", ""), room, glyphMode) : "";
      return [
        { text: `${layer > 0 && at === 0 ? glyph.down : " "} `, ink: "border" }, { text: name.padEnd(names + 2 + name.length - sacredTextWidth(name)), ink: "text", bold: true },
        { text: bar.padEnd(bars + 1), ink: "accent" }, { text: compact(node.lines).padStart(counts), ink: "muted" }, { text: said ? `  ${said}` : "", ink: "muted" },
      ];
    }));
  };
}

/** Draws one level of the map. `isDense` leaves out the rows between the layers. */
export function drawParts(plate: AtlasPlate, picked: string | null = null, isDense = false) {
  return (width: number, glyphMode: TerminalGlyphMode): ChromeSpan[][] => {
    const glyph = GLYPHS[glyphMode];
    const boxes = plate.rows.flat();
    if (!boxes.length) return [];
    const tie = tiesTo(plate, picked);
    const most = Math.max(1, ...boxes.map(({ lines }) => lines));
    const perRow = Math.max(1, Math.min(Math.max(...plate.rows.map((row) => row.length)), Math.floor((width + GAP) / (NARROWEST + GAP))));
    const cell = Math.max(8, Math.min(WIDEST[perRow > 1 ? "several" : "single"], Math.floor((width - (perRow - 1) * GAP) / perRow)));
    /** What a part is for, in the three rows beside its frame. */
    const aside = perRow === 1 && width - cell - GAP >= 24 ? width - cell - GAP : 0;
    const inkOf = (state: PartTie): TuiColorRole => (state === "picked" ? "accent" : state ? "info" : picked === null ? "border" : "rule");

    const box = (node: AtlasNode): [ChromeSpan[], ChromeSpan[], ChromeSpan[]] => {
      const state = tie(node.id);
      const ink = inkOf(state);
      const mark = state && state !== "picked" ? `${glyph[state]} ` : "";
      const name = nameIn(partName(node), cell - 5 - mark.length, glyphMode);
      const rest = cell - 4 - sacredTextWidth(mark + name) - 1;
      const count = `${compact(node.lines)} ${node.lines === 1 ? "line" : "lines"}`;
      const room = cell - 5 - count.length;
      const bar = room >= 4 ? glyph.bar.repeat(Math.max(1, Math.round((node.lines / most) * room))) : "";
      return [
        [{ text: `${glyph.tl}${glyph.h} `, ink }, { text: mark, ink }, { text: name, ink: state === "picked" ? "accent" : picked !== null && !state ? "muted" : "text", bold: state === "picked" || picked === null }, { text: ` ${glyph.h.repeat(Math.max(0, rest))}${glyph.tr}`, ink }],
        [{ text: `${glyph.v} `, ink }, { text: bar, ink: picked !== null && !state ? "rule" : "accent" }, { text: " ".repeat(Math.max(0, cell - 4 - bar.length - count.length)), ink: "text" }, { text: count, ink: "muted" }, { text: ` ${glyph.v}`, ink }],
        [{ text: `${glyph.bl}${glyph.h.repeat(cell - 2)}${glyph.br}`, ink }],
      ];
    };

    const across = perRow * cell + (perRow - 1) * GAP;
    return plate.rows.flatMap((row, at): ChromeSpan[][] => {
      const between: ChromeSpan[][] = at > 0 && !isDense ? [[{ text: " ".repeat(Math.floor(across / 2)) + glyph.down, ink: "border" }]] : [];
      const lines: ChromeSpan[][] = [];
      for (let from = 0; from < row.length; from += perRow) {
        const some = row.slice(from, from + perRow).map(box);
        const indent = " ".repeat(Math.floor((across - (some.length * cell + (some.length - 1) * GAP)) / 2));
        const said = aside ? wrapToLines(wordSpans(row[from]!.purpose, "muted"), aside) : [];
        const beside = said.length > 3 ? [...said.slice(0, 2), wrapToLines([{ text: sacredTruncateText(said.slice(2).map((line) => line.map(({ text }) => text).join("")).join(" "), aside, glyphMode), ink: "muted" }], aside)[0]!] : said;
        for (const part of [0, 1, 2] as const) {
          const words = beside.length === 1 ? (part === 1 ? beside[0] : undefined) : beside[part];
          lines.push([...(indent ? [{ text: indent, ink: "text" } as const] : []), ...some.flatMap((one, position) => [...(position ? [{ text: " ".repeat(GAP), ink: "text" } as const] : []), ...one[part]]), ...(words ? [{ text: " ".repeat(GAP), ink: "text" } as const, ...words] : [])]);
        }
      }
      return [...between, ...lines];
    });
  };
}
