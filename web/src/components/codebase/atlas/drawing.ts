import { PLATE_SPACE, trackBetween, type AtlasNode, type IndexedFile, type IndexedSymbol, type PlacedBox, type PlateLayout, type PlateSpace } from "../../../../../shared/codebase/index.js";
import type { busiestOn } from "../../../keating/codebase/heat";
import type { Station } from "../../../keating/codebase/map";
import type { ModuleState } from "../../../keating/codebase/progress";
import { plural } from "../labels";

/** What the map draws and where, without a page to draw it on, so that the desktop apps draw the same. */

export const STATE_NAMES: Record<ModuleState, { name: string; means: string }> = {
	untouched: { name: "Not opened", means: "Nothing read or answered yet" },
	started: { name: "Started", means: "Some of it read or answered" },
	checked: { name: "Checked", means: "Every stop read, and your latest answers were right" },
};

/** Below this height a level would be too flat to read; the page scrolls instead. */
const LEAST_HEIGHT = 400;
/** The shape in which a phone shows what a box holds. */
const WIDE_PICTURE = { ...PLATE_SPACE, width: 760, height: 470 };

/** The room of a level, for a learner whose text is `unit` times the usual size. */
export function spaceFor(width: number, height: number, unit: number): PlateSpace {
	const narrow = width < 560 * unit;
	const scaled = (value: number) => Math.round(value * unit);
	return {
		width, height: Math.max(LEAST_HEIGHT, height),
		boxMin: scaled(narrow ? 146 : PLATE_SPACE.boxMin), boxMax: scaled(PLATE_SPACE.boxMax), head: scaled(PLATE_SPACE.head),
		innerMin: narrow ? 60 : PLATE_SPACE.innerMin, innerMax: PLATE_SPACE.innerMax, pad: PLATE_SPACE.pad, gapX: narrow ? 12 : PLATE_SPACE.gapX, gapY: narrow ? 38 : PLATE_SPACE.gapY,
	};
}

/** The space the pictures inside boxes are drawn for: the level's own, except where levels are too tall to be shown small. */
export const pictureSpace = (space: PlateSpace, unit: number): PlateSpace => (space.width < 560 * unit ? WIDE_PICTURE : space);

/** A part's name where nothing around it says which folder it is in. */
export function fullName(node: AtlasNode): string {
	if (node.kind !== "group" || !node.path) return node.kind === "group" ? node.name : node.path || node.name;
	return node.id.includes("~") ? `${node.name} in ${node.path}` : `${node.path}/${node.name}`;
}

export const sizeOf = (node: AtlasNode) => (node.kind === "file" ? plural(node.lines, "line") : plural(node.files.length, "file"));

/** Pixels of one line of a box's purpose and of its name, and of one letter of its name and of its size. */
const TEXT = { line: 15.4, name: 18.2, letter: 7.9, small: 6.1 };
/** Words at least this tall leave room for the size at the bottom of a box. */
const TALL = 100;

/** How the words of a box fit: whether its name needs several lines, how many lines its purpose gets, and where its size goes: beside its name, at the bottom, or before its purpose when it fits in neither place. */
export function wordsIn(box: PlacedBox, node: AtlasNode, { unit, isDoor, isBlank, longest }: { unit: number; isDoor: boolean; isBlank: boolean; /** Letters of its size, at most. */ longest: number }): { wraps: boolean; size: "name" | "bottom" | "text"; lines: number } {
	const name = (node.name.length * TEXT.letter + 40 * Number(isDoor)) * unit;
	const wraps = !isBlank && name > box.words.width;
	const size = box.beside ? (box.words.height >= TALL * unit ? "bottom" : "text") : name + (longest * TEXT.small + 8) * unit <= box.words.width ? "name" : "text";
	const lines = Math.floor((box.words.height - (22 + (wraps ? TEXT.name : 0) + (size === "bottom" ? 24 : 0)) * unit) / (TEXT.line * unit));
	return { wraps, size, lines: Math.max(1, lines) };
}

/* What is said above a level that asks something else than what uses what */

export const PLAYING_CAPTION = "The darker a part, the more it was edited. An edit is one file changed by one commit.";
export const BLANK_CAPTION = "Each part keeps its clue, its size and its arrows. The names are yours to put back.";
export const routeCaption = (stops: number) => (stops ? `The course reads ${plural(stops, "place")} here. The ones you have read are filled in.` : "The course does not come through here.");
export const heatCaption = ({ all, busiest }: ReturnType<typeof busiestOn>, when: string) => !busiest.length ? `Nothing here was edited in ${when}.`
	: `Of ${plural(all, "edit")} in ${when}, ${new Intl.ListFormat(undefined, { type: "conjunction" }).format(busiest.slice(0, 3).map(({ name, edits }) => `${edits.toLocaleString()} were in \`${name}\``))}.`;

/* The tour as a line on it */

/** How far apart the numbers of several stops on one box stand, and how large each is. */
const STATION = { size: 21, gap: 24 };

export interface PlacedStation { station: Station; x: number; y: number }

/** Where the stops of a level stand, in the order in which they are read. */
export function placeStations(layout: PlateLayout, stations: readonly Station[], unit: number): PlacedStation[] {
	const size = STATION.size * unit;
	return layout.boxes.flatMap((box) => {
		const own = stations.filter((station) => station.box === box.id);
		const gap = Math.min(STATION.gap * unit, (box.width - size * 1.5) / Math.max(1, own.length - 1));
		return own.map((station, at) => ({ station, x: box.x + box.width - size * 0.8 - (own.length - 1 - at) * gap, y: box.y }));
	}).sort((a, b) => a.station.number - b.station.number);
}

/** The way from stop to stop. It is `away` where the course leaves this level between two that do not follow each other. */
export const tracksOf = (layout: PlateLayout, placed: readonly PlacedStation[]): Array<{ number: number; d: string; away: boolean }> =>
	placed.slice(1).map((to, at) => ({ number: to.station.number, d: trackBetween(layout, placed[at]!, to, at), away: to.station.number - placed[at]!.station.number > 1 }));

/* What a box holds, drawn small */

/** Size of the small names in pixels, and the width of one letter at that size. */
export const LETTERS = { size: 10, width: 6.1, pad: 5 };
/** Below this height a level drawn small is a smudge. */
export const LEAST_PICTURE = 34;
/** A name needs room for this many letters to say anything. */
const FEWEST_LETTERS = 6;

const short = (name: string, width: number) => {
	const room = Math.floor((width - LETTERS.pad * 2) / LETTERS.width);
	return room < Math.min(FEWEST_LETTERS, name.length) ? "" : name.length <= room ? name : `${name.slice(0, room - 1)}…`;
};

/** The name on a small box of this size, or nothing when there is no room for one. */
export const smallName = (name: string, { width, height }: { width: number; height: number }, unit: number) => (height >= 15 * unit ? short(name.slice(name.lastIndexOf("/") + 1), width / unit) : "");

/** A file as its outline: each thing it defines, where it stands and how long it is. */
export function outlineIn(file: IndexedFile, frame: { width: number; height: number }, unit: number): Array<{ symbol: IndexedSymbol; x: number; y: number; width: number; height: number; name: string }> {
	const at = (line: number) => ((line - 1) / Math.max(1, file.lines)) * frame.height;
	const text = LETTERS.size * unit;
	/** Bottom of the last name written, so that two never share a line. */
	let written = 0;
	return file.symbols.map((symbol) => {
		const x = (symbol.parent ? 1 : 0) * 9 * unit;
		const y = at(symbol.line);
		const height = Math.max(1.5, at(symbol.endLine + 1) - y - 1);
		const fits = height >= text * 1.15 && y >= written;
		if (fits) written = y + text * 1.2;
		return { symbol, x, y, width: Math.max(4, frame.width - x), height, name: fits ? short(symbol.name, (frame.width - x) / unit) : "" };
	});
}
