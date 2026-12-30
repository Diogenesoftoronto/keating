/**
 * A film as things to draw, for an app without a browser. The scenes are the web app's own (shared/code-explainer): its
 * markup is read here once, and every element comes out with its place, its colours, and how it moves. An app that
 * knows a rectangle, a line of words and a path can show any moment of it.
 *
 * Lengths are pixels of a stage of 1920 by 1080. A place is counted from the corner of what something lies in.
 */
import type { CodeExplainerSpec } from "@keating/learner-contracts";
import { explainerCaptions } from "../../../shared/code-explainer/captions.js";
import { explainerStage } from "../../../shared/code-explainer/compile.js";
import type { Motion } from "../../../shared/code-explainer/motion.js";
import { round } from "../../../shared/code-explainer/text.js";
import { PALETTE, STAGE, themeColours, TOKEN_COLOURS } from "../../../shared/code-explainer/theme.js";
import type { ExplainerTiming } from "../../../shared/code-explainer/timing.js";

/** One change: when it begins, how long it takes, both ends, and how its speed goes. A camera multiplies: `[times, pace]`. */
export type Move = [at: number, duration: number, from: number, to: number, ease: Motion["ease"]];
/** Moves in the order they happen. Before the first one a thing is where that starts, whatever else it says. */
export type Moves = Partial<Record<"opacity" | "x" | "y" | "scale" | "h" | "wide" | "undrawn", Move[]>>;

type Face = "code" | "label" | "display" | "margin";
type Run = [words: string, colour: string, weight?: number];

interface Placed { x?: number; y?: number; w?: number; h?: number; opacity?: number; moves?: Moves }
export type Drawn = Placed & (
	/** `on` is the colour that lies behind it: what is half gone is mixed with that. `stack` puts its parts below each other by their heights. */
	| { t: "group"; scale?: number; clip?: true; stack?: true; on?: string; kids: Drawn[] }
	/** Its edge lies inside it. */
	| { t: "box"; fill?: string; edge?: [colour: string, width: number] }
	/** A line of words in a line of height `h`. `align` is the share of its width that lies before `x`. */
	| { t: "words"; size: number; face: Face; runs: Run[]; align?: number; spacing?: number; struck?: true }
	/** `heads` puts the head of an arrow at its beginning and its end. */
	| { t: "path"; d: string; fill?: string; line?: [colour: string, width: number]; heads?: [boolean, boolean] }
	/** From one colour at the top to another at the bottom. */
	| { t: "fade"; from: string; to: string });

export interface Picture {
	width: number; height: number; seconds: number; paper: string; grid: string;
	scenes: Drawn[];
	captions: Array<{ start: number; end: number; lines: string[] }>;
	caption: { back: string; ink: string; shade: string };
}

/* The markup */

interface Tag { name: string; at: Record<string, string>; style: Record<string, string>; kids: Array<Tag | string> }

const unescaped = (text: string) => text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code))).replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function parse(markup: string): Tag[] {
	const root: Tag = { name: "", at: {}, style: {}, kids: [] };
	const open = [root];
	for (const [, closing, name, attributes, isClosed, words] of markup.matchAll(/<(\/)?([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(\/)?>|([^<]+)/g)) {
		if (words !== undefined) { open.at(-1)!.kids.push(unescaped(words)); continue; }
		if (closing) { open.pop(); continue; }
		const at = Object.fromEntries([...attributes!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key!, unescaped(value ?? "")]));
		const style = Object.fromEntries((at.style ?? "").split(";").filter(Boolean).map((one) => { const cut = one.indexOf(":"); return [one.slice(0, cut), one.slice(cut + 1)]; }));
		const tag: Tag = { name: name!, at, style, kids: [] };
		open.at(-1)!.kids.push(tag);
		if (!isClosed && name !== "br") open.push(tag);
	}
	return root.kids.filter((kid): kid is Tag => typeof kid !== "string");
}

const tags = ({ kids }: Tag) => kids.filter((kid): kid is Tag => typeof kid !== "string");
const is = ({ at }: Tag, name: string) => (at.class ?? "").split(" ").includes(name);
const wordsOf = (tag: Tag): string => tag.kids.map((kid) => typeof kid === "string" ? kid : wordsOf(kid)).join("");
const length = (value: string | undefined): number => Number.parseFloat(value ?? "") || 0;
const numbers = (tag: Tag, ...names: string[]) => names.map((name) => Number(tag.at[name] ?? 0));

/* Its colours */

/** `#rrggbb`, or `#rrggbbaa` for one that something shows through. */
function hex(colour: string): string {
	const parts = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(colour);
	return parts ? `#${[Number(parts[1]), Number(parts[2]), Number(parts[3]), Math.round(Number(parts[4]) * 255)].map((part) => part.toString(16).padStart(2, "0")).join("")}` : colour;
}

/* Where things are. The numbers are those of `theme.ts`. */

const BORDER = 3;
const BAR = 58;
const SHADOW = 10;
/** Width of a letter of the two fixed faces, for a size of 1. */
const CODE = 0.6;
const LABEL = 0.612;
/** Between the letters of a label. */
const APART = 0.12;

class Drawer {
	private readonly moves = new Map<string, Moves>();
	private readonly of: Record<string, string>;

	constructor(theme: "paper" | "terminal", motions: ReadonlyArray<[ids: string, from: Motion["from"], to: Motion["to"], at: number, duration: number, ease: Motion["ease"]]>) {
		this.of = Object.fromEntries(Object.entries(themeColours(theme)).map(([name, colour]) => [name, hex(colour)]));
		const NAMES: Record<string, keyof Moves> = { autoAlpha: "opacity", opacity: "opacity", x: "x", y: "y", scale: "scale", height: "h", scaleX: "wide", strokeDashoffset: "undrawn" };
		for (const [ids, from, to, at, duration, ease] of motions) {
			for (const id of ids.split(",")) {
				const known = this.moves.get(id.slice(1)) ?? {};
				this.moves.set(id.slice(1), known);
				for (const [name, value] of Object.entries(to)) (known[NAMES[name]!] ??= []).push([at, duration, from[name]!, value, ease]);
			}
		}
	}

	/** What an element says of itself, besides its place. `opacity` is what the style sheet gives it. */
	private own(tag: Tag, opacity = 1): Placed {
		const moves = this.moves.get(tag.at.id ?? "");
		const shown = tag.style.opacity === undefined ? opacity : Number(tag.style.opacity);
		return { ...(shown === 1 ? {} : { opacity: shown }), ...(moves ? { moves } : {}) };
	}

	private words(runs: Run[], place: Placed, size: number, face: Face = "code", more: { align?: number; spacing?: number; struck?: true } = {}): Drawn {
		return { t: "words", ...place, size, face, runs: runs.filter(([words]) => words), ...more };
	}

	/** Capitals set wide. `right` is where they end, or absent when they begin at `x`. */
	private label(words: string, size: number, colour: string, place: { x?: number; right?: number; y: number; h: number }, apart = APART): Drawn {
		const spacing = round(size * apart, 3);
		const { right, ...rest } = place;
		return this.words([[words.toUpperCase(), colour, 700]], { ...rest, x: right === undefined ? rest.x : round(right - labelWidth(words, size), 1) }, size, "label", { spacing });
	}

	/** The number of a chapter or a point, in a box of its own. */
	private number(words: string, x: number, y: number): Drawn[] {
		return [{ t: "box", x, y, w: numberWidth(words), h: 44, fill: this.of["accent-dim"] }, this.words([[words, this.of["on-accent"]!, 700]], { x: x + 14, y, h: 44 }, 25, "label")];
	}

	private kicker(words: string, y: number, x = 0): Drawn[] {
		return [{ t: "box", x, y, w: round(labelWidth(words, 24) + 36, 1), h: 46, fill: this.of["accent-dim"] }, this.label(words, 24, this.of["on-accent"]!, { x: x + 18, y, h: 46 })];
	}

	/** A box with a border and a hard shadow, and what lies inside its border. */
	private framed(tag: Tag, look: { fill: string; edge: string; shade: string }, kids: (w: number, h: number) => Drawn[]): Drawn {
		const { style } = tag;
		const [w, h] = [length(style.width), length(style.height)];
		return {
			t: "group", x: length(style.left), y: length(style.top), ...this.own(tag), on: this.of.paper, kids: [
				{ t: "box", x: SHADOW, y: SHADOW, w, h, fill: look.shade }, { t: "box", w, h, fill: look.fill, edge: [look.edge, BORDER] },
				{ t: "group", x: BORDER, y: BORDER, w: w - BORDER * 2, h: h - BORDER * 2, kids: kids(w - BORDER * 2, h - BORDER * 2) },
			],
		};
	}

	/** Path on the left with its name in bold, and a note on the right. */
	private bar(tag: Tag, w: number, look: { words: string; name: string; rule: string }, { height = BAR, padding = 28, size = 23 } = {}): Drawn[] {
		const line = height - 2;
		return [
			{ t: "box", y: line, w, h: 2, fill: look.rule },
			...tags(tag).flatMap((part): Drawn[] => part.name === "span" ? [this.words([[wordsOf(part), look.words]], { x: w - padding, h: line }, 20, "code", { align: 1 })]
				: [{ t: "group", ...this.own(part, part.style.visibility === "hidden" ? 0 : 1), kids: [this.words(part.kids.map((kid): Run => typeof kid === "string" ? [kid, look.words] : [wordsOf(kid), look.name, 700]), { x: padding, h: line }, size)] }]),
		];
	}

	private faces(isBoard: boolean) {
		const { of } = this;
		return isBoard ? { fill: of.card!, edge: of.rule!, shade: of.shade!, bar: { words: of.soft!, name: of.ink!, rule: of.faint! }, band: { edge: of.accent!, fill: of.wash! }, thumb: of.soft! }
			: { fill: of.pane!, edge: of.rule!, shade: of.shade!, bar: { words: "#9dbfa8", name: "#ffffff", rule: "#24382b" }, band: { edge: PALETTE.phosphor, fill: hex("rgb(75 227 136 / .1)") }, thumb: "#2c5a41" };
	}

	/** The part of a pane that scrolls, with the marks at its edges. */
	private view(tag: Tag, w: number, isBoard: boolean): Drawn {
		const look = this.faces(isBoard);
		const h = length(tag.style.height);
		const clear = `${look.fill}00`;
		return {
			t: "group", y: BAR + length(tag.style.margin), w, h, clip: true, kids: tags(tag).map((part): Drawn => {
				if (is(part, "above")) return { t: "fade", w, h: 34, ...this.own(part, 0), from: look.fill, to: clear };
				if (is(part, "below")) return { t: "fade", y: h - 34, w, h: 34, ...this.own(part, 0), from: clear, to: look.fill };
				if (is(part, "thumb")) return { t: "box", x: w - 13, w: 5, h: length(part.style.height), fill: look.thumb, ...this.own(part) };
				return { t: "group", ...this.own(part), kids: tags(part).flatMap((inner): Drawn[] => {
					if (is(inner, "band")) return [{ t: "group", w, ...this.own(inner, 0), clip: true, kids: [{ t: "box", w, h: 4000, fill: look.band.fill }, { t: "box", w: 7, h: 4000, fill: look.band.edge }] }];
					return [inner.name === "ol" ? { t: "group", stack: true, kids: tags(inner).map((line) => this.line(line, w, inner.style, look.fill)) } : { t: "group", kids: this.tree(inner, w, look.fill) }];
				}) };
			}),
		};
	}

	/** One row of code: its wash, its number, and its letters where they stand. */
	private line(tag: Tag, w: number, { "font-size": fontSize, "line-height": lineHeight }: Record<string, string>, on: string): Drawn {
		const [size, h] = [length(fontSize), length(lineHeight)];
		const [removed, added] = [is(tag, "removed"), is(tag, "added")];
		const kids = tags(tag).flatMap((part): Drawn[] => {
			if (is(part, "wash")) return [{ t: "box", w, h: h * 5, fill: hex(removed ? "rgb(213 96 75 / .24)" : "rgb(75 227 136 / .15)"), ...this.own(part) }];
			if (is(part, "no")) return [this.words([[wordsOf(part), removed ? "#f59a83" : added ? PALETTE.phosphor : "#7f9f8b"]], { x: length(part.style.width) - 24, h }, round(size * 0.85, 2), "code", { align: 1 })];
			const left = length(tags(tag).find((one) => is(one, "no"))?.style.width);
			return this.code(part, left, size, h);
		});
		return { t: "group", w, h: length(tag.style.height), clip: true, ...this.own(tag), on, kids };
	}

	private code(tag: Tag, left: number, size: number, h: number): Drawn[] {
		const letter = size * CODE;
		const drawn: Drawn[] = [];
		let [row, column] = [0, 0];
		let [runs, from]: [Run[], number] = [[], 0];
		const flush = () => {
			if (runs.some(([words]) => words.trim())) drawn.push(this.words(runs, { x: round(left + from * letter, 2), ...(row ? { y: row * h } : {}), h }, size));
			[runs, from] = [[], column];
		};
		const walk = ({ kids }: Tag, colour: string, weight?: number) => {
			for (const kid of kids) {
				if (typeof kid === "string") {
					runs.push(weight ? [kid, colour, weight] : [kid, colour]);
					column += [...kid].length;
				} else if (is(kid, "wrap")) {
					flush();
					[row, column] = [row + 1, length(kid.style["padding-left"])];
					from = column;
					walk(kid, colour);
				} else if (kid.name === "i") {
					// A letter that the typeface may not have stands in the middle of as many columns as it takes.
					flush();
					const columns = length(kid.style.width);
					drawn.push(this.words([[wordsOf(kid), colour]], { x: round(left + (column + columns / 2) * letter, 2), ...(row ? { y: row * h } : {}), h }, size, "code", { align: 0.5 }));
					column += columns;
					from = column;
				} else {
					const kind = /^t-(\w+)$/.exec(kid.at.class ?? "")?.[1] ?? "";
					walk(kid, TOKEN_COLOURS[kind] ?? colour, kind === "function" ? 600 : undefined);
				}
			}
		};
		walk(tag, "#dcefe0");
		flush();
		return drawn;
	}

	private tree(tag: Tag, w: number, on: string): Drawn[] {
		const { of } = this;
		const size = length(tag.style["font-size"]);
		const drawn: Drawn[] = [];
		let y = 0;
		const tint: Record<string, string> = { added: of["accent-dim"]!, changed: of.changed!, removed: of.removed! };
		const list = (ul: Tag, top: number) => {
			for (const part of tags(ul)) {
				if (is(part, "guide")) { drawn.push({ t: "box", x: length(part.style.left), y: top + length(part.style.top), w: 2, h: length(part.style.height), fill: of.faint }); continue; }
				const [row, nested] = tags(part);
				const h = length(row!.style.height);
				const at = y;
				y += h;
				const kids = tags(row!).map((one): Drawn => {
					if (is(one, "tag")) return this.label(wordsOf(one), 18, tint[one.at.class!.split(" ")[1]!]!, { right: w - 32, y: 0, h });
					const isMore = is(one, "more");
					const runs = one.kids.map((kid): Run => typeof kid === "string" ? [kid, isMore || is(one, "dir") ? of.soft! : of.ink!] : [wordsOf(kid), of.soft!]);
					return this.words(runs, { x: length(row!.style["padding-left"]), h }, isMore ? round(size * 0.82, 1) : size, "code", is(row!, "gone") ? { struck: true } : {});
				});
				drawn.push({ t: "group", y: at, w, h, ...this.own(row!), on, kids });
				if (nested) list(nested, at);
			}
		};
		list(tags(tag)[0]!, 0);
		return drawn;
	}

	private lines(tag: Tag, runs: { colour: string; face: Face; size: number; h: number; x?: number; y?: number }): Drawn[] {
		return tags(tag).map((span, index) => this.words([[wordsOf(span), runs.colour]], { x: runs.x ?? 0, y: (runs.y ?? 0) + index * runs.h, h: runs.h }, runs.size, runs.face));
	}

	/* Pictures with lines */

	private rect(tag: Tag, look: { fill?: string; edge?: string; width?: number }): Drawn {
		const [x, y, w, h] = numbers(tag, "x", "y", "width", "height") as [number, number, number, number];
		const { width = 0 } = look;
		return { t: "box", x: x - width / 2, y: y - width / 2, w: w + width, h: h + width, ...(look.fill ? { fill: look.fill } : {}), ...(look.edge ? { edge: [look.edge, width] } : {}) };
	}

	private svg(tag: Tag, inSmall?: number): Drawn[] {
		const { of } = this;
		const name = tag.at.class ?? "";
		if (tag.name === "defs") return [];
		if (tag.name === "rect") {
			if (inSmall) return [this.rect(tag, { fill: of.paper, edge: of.soft, width: 1.5 / inSmall })];
			const looks: Record<string, { fill?: string; edge?: string; width?: number }> = {
				ground: { fill: of.paper }, plate: { fill: of.paper }, shade: { fill: of.shade }, "shade-on": { fill: of["shade-on"] },
				box: { fill: of.card, edge: of.rule, width: 3 }, "box-on": { fill: of.wash, edge: of["accent-dim"], width: 5 },
			};
			return [this.rect(tag, looks[name]!)];
		}
		if (tag.name === "text") {
			const [x, y, size] = numbers(tag, "x", "y", "font-size") as [number, number, number];
			const weight = name === "name" ? 700 : Number(tag.at["font-weight"] ?? 400);
			// The letters stand on `y`: the middle of their line is the middle of the face around it.
			return [this.words([[wordsOf(tag), name === "detail" ? of.soft! : of.ink!, ...(weight === 400 ? [] : [weight]) as [number?]]], { x, y: round(y - BASELINE * size, 2), h: 0 }, size, "code", tag.at["text-anchor"] === "middle" ? { align: 0.5 } : {})];
		}
		if (tag.name === "path") {
			const { d = "" } = tag.at;
			if (inSmall) return [{ t: "path", d, line: [of.soft!, round(1.5 / inSmall, 3)] }];
			if (tag.at.fill) return [{ t: "path", d, fill: tag.at.fill, opacity: Number(tag.at.opacity ?? 1) }];
			if (name === "link") {
				const heads: [boolean, boolean] = ["marker-start" in tag.at, "marker-end" in tag.at];
				return [{ t: "group", ...this.own(tag), on: of.paper, kids: [{ t: "path", d, line: [of.soft!, 2.5], heads }] }];
			}
			if (name === "wire") return [{ t: "path", d, line: [of.soft!, 3] }];
			if (is(tag, "wire-on")) return [{ t: "path", d, line: [of["accent-dim"]!, 7], ...this.own(tag, 0) }];
			return [{ t: "path", d: turned(d, tag.at.transform), fill: name === "head-on" ? of["accent-dim"] : of.soft }];
		}
		const { x, y, scale } = moved(tag.at.transform);
		const isSmall = name === "small";
		const inner = inSmall === undefined ? isSmall ? scale : undefined : inSmall * scale;
		return [{
			t: "group", ...(x ? { x } : {}), ...(y ? { y } : {}), ...(scale === 1 ? {} : { scale }), ...this.own(tag, name === "on" ? 0 : 1),
			...("id" in tag.at && name !== "on" ? { on: of.paper } : {}), kids: tags(tag).flatMap((kid) => this.svg(kid, inner)),
		}];
	}

	private flow(tag: Tag): Drawn {
		const [, , w = 1] = (tag.at.viewBox ?? "").split(" ").map(Number);
		return { t: "group", x: length(tag.style.left), y: length(tag.style.top), scale: round(length(tag.style.width) / w, 5), kids: tags(tag).flatMap((kid) => this.svg(kid)) };
	}

	/* What lies on the stage */

	private cover(tag: Tag): Drawn {
		const { of } = this;
		const kids: Drawn[] = [];
		let y = 0;
		for (const part of tags(tag)) {
			const top = y;
			if (part.name === "p") {
				kids.push({ t: "group", ...this.own(part), y: top, on: of.paper, kids: this.kicker(wordsOf(part), 0) });
				y += 46;
			} else if (part.name === "h1") {
				const [size, h] = [length(part.style["font-size"]), length(part.style["line-height"])];
				const lines = part.kids.filter((kid): kid is string => typeof kid === "string");
				kids.push({ t: "group", ...this.own(part), y: top + 34, on: of.paper, kids: lines.map((line, index) => this.words([[line, of.ink!]], { y: index * h, h }, size, "display")) });
				y += 34 + lines.length * h + 30;
			} else {
				let inner = 0;
				const rows = tags(part).flatMap((row): Drawn[] => {
					if (is(row, "lines")) {
						const lines = this.lines(row, { colour: of.soft!, face: "code", size: 33, h: 48, y: inner });
						inner += lines.length * 48;
						return lines;
					}
					const [name, versions] = tags(row);
					inner += 46;
					const place = { y: inner, h: 30 };
					inner += 30;
					return [this.label(wordsOf(name!), 20, of.ink!, { x: 0, ...place }), ...(versions ? [this.words([[wordsOf(versions), of.soft!, 700]], { x: round(labelWidth(wordsOf(name!), 20) + 22, 1), ...place }, 20, "label", { spacing: 1.2 })] : [])];
				});
				kids.push({ t: "group", ...this.own(part), y: top, on: of.paper, kids: rows });
				y += inner;
			}
		}
		// All of it stands in the middle of the upper thousand pixels.
		return { t: "group", x: 96, y: round((1000 - y) / 2, 1), kids };
	}

	private sheet(tag: Tag): Drawn {
		const { of } = this;
		const [bar, svg] = tags(tag);
		return this.framed({ ...tag, style: { ...tag.style, width: "470px" } }, { fill: of.pane!, edge: of.rule!, shade: of.shade! }, (w, h) => [
			...this.bar(bar!, w, this.faces(false).bar, { height: 46, padding: 18, size: 19 }),
			{ t: "group", y: 46, w, h: h - 46, clip: true, kids: [{ t: "group", x: 20, y: 18, on: of.pane, kids: tags(svg!).flatMap((path) => this.svg(path)) }] },
		]);
	}

	private piece(tag: Tag): Drawn[] {
		const { of } = this;
		const { style } = tag;
		const [x, y] = [length(style.left), length(style.top)];
		if (tag.name === "header") {
			const [number, heading, repo] = tags(tag);
			return [...this.number(wordsOf(number!), 96, 54), this.words([[wordsOf(heading!), of.ink!]], { x: 96 + numberWidth(wordsOf(number!)) + 24, y: 46, h: 60 }, length(heading!.style["font-size"]), "display"),
				...(repo ? [this.label(wordsOf(repo), 19, of.soft!, { right: 1824, y: 46, h: 60 })] : [])];
		}
		if (tag.name === "ol") return tags(tag).flatMap((point) => this.piece(point));
		if (is(tag, "pane") || is(tag, "board")) {
			const isBoard = is(tag, "board");
			const look = this.faces(isBoard);
			return [this.framed(tag, look, (w) => tags(tag).flatMap((part): Drawn[] => is(part, "bar") ? this.bar(part, w, look.bar)
				: is(tag, "map") ? [{ t: "group", y: BAR, w, h: length(part.style.height), clip: true, kids: tags(part).map((level) => this.level(level)) }] : [this.view(part, w, isBoard)]))];
		}
		if (is(tag, "flow")) return [this.flow(tag)];
		if (is(tag, "tick")) return [{ t: "box", x, y, w: length(style.width), h: 5, fill: of.accent, ...this.own(tag, 0) }];
		if (is(tag, "note")) {
			const count = tags(tag).length;
			return [{ t: "group", x, y, ...this.own(tag, 0), on: of.paper, kids: [{ t: "box", w: 5, h: count * 52 + 8, fill: of.accent }, ...this.lines(tag, { colour: of.ink!, face: "margin", size: 42, h: 52, x: 29, y: 2 })] }];
		}
		if (is(tag, "cover")) return [this.cover(tag)];
		if (is(tag, "sheet")) return [this.sheet(tag)];
		if (is(tag, "point")) {
			const [number, words] = tags(tag);
			const [size, h] = [length(words!.style["font-size"]), length(words!.style["line-height"])];
			return [{ t: "group", x, y, ...this.own(tag), on: of.paper, kids: [...this.number(wordsOf(number!), 0, length(number!.style["margin-top"])), ...this.lines(words!, { colour: of.ink!, face: "code", size, h, x: numberWidth(wordsOf(number!)) + 26 })] }];
		}
		if (is(tag, "ask")) {
			const [kicker, words] = tags(tag);
			const [size, h] = [length(words!.style["font-size"]), length(words!.style["line-height"])];
			return [this.framed(tag, { fill: of.wash!, edge: of["accent-dim"]!, shade: of["shade-on"]! }, () => [...this.kicker(wordsOf(kicker!), 34, 38), ...this.lines(words!, { colour: of.ink!, face: "margin", size, h, x: 38, y: 34 + 46 + 22 })])];
		}
		throw new Error(`A film cannot be drawn: nobody knows <${tag.name} class="${tag.at.class ?? ""}">.`);
	}

	private level(tag: Tag): Drawn {
		const [w, h] = numbers(tag, "width", "height") as [number, number];
		return { t: "group", w, h, clip: true, ...this.own(tag, 0), kids: tags(tag).flatMap((part) => this.svg(part)) };
	}

	scene(tag: Tag, index: number): Drawn {
		const [inside] = tags(tag);
		return { t: "group", ...this.own(inside!, index ? 0 : 1), on: this.of.paper, kids: tags(inside!).flatMap((part) => this.piece(part)) };
	}

	/** The frame around it all. */
	look(): Pick<Picture, "paper" | "grid" | "caption"> {
		const { of } = this;
		return { paper: of.paper!, grid: of.grid!, caption: { back: of["cap-back"]!, ink: of["cap-ink"]!, shade: of["cap-shade"]! } };
	}
}

/** How far below the middle of its line a letter of the code face stands, for a size of 1. */
const BASELINE = 0.36;

const numberWidth = (words: string) => round(words.length * LABEL * 25 + 28, 1);
const labelWidth = (words: string, size: number) => [...words].length * size * (LABEL + APART);

const moved = (transform = "") => {
	const [, x = 0, y = 0] = /translate\((-?[\d.]+) (-?[\d.]+)\)/.exec(transform) ?? [];
	return { x: Number(x), y: Number(y), scale: Number(/scale\((-?[\d.]+)\)/.exec(transform)?.[1] ?? 1) };
};

/** The head of an arrow, `M x y l -reach -half v 2half z`, turned around its tip. */
function turned(d: string, transform = ""): string {
	const [, x, y, reach, half] = /^M(-?[\d.]+) (-?[\d.]+)l-([\d.]+) -([\d.]+)v/.exec(d)!.map(Number) as [number, number, number, number, number];
	const angle = Number(/rotate\((-?[\d.]+)/.exec(transform)?.[1] ?? 0) * Math.PI / 180;
	const at = (across: number, down: number) => `${round(x + across * Math.cos(angle) - down * Math.sin(angle), 1)} ${round(y + across * Math.sin(angle) + down * Math.cos(angle), 1)}`;
	return `M${x} ${y}L${at(-reach, -half)}L${at(-reach, half)}Z`;
}

/** The spec must have passed its check, and the timing must have been planned for it. */
export function pictureOf(spec: CodeExplainerSpec, timing: ExplainerTiming): Picture {
	const { stage, scripts } = explainerStage(spec, timing);
	const motions = JSON.parse(/<script type="application\/json" id="motion">(.*?)<\/script>/s.exec(scripts)![1]!) as ConstructorParameters<typeof Drawer>[1];
	const drawer = new Drawer(spec.theme === "terminal" ? "terminal" : "paper", motions);
	// The captions and the bar under the film are the app's own.
	const scenes = parse(stage).filter((tag) => tag.name === "section").map((tag, index) => drawer.scene(tag, index));
	return {
		width: STAGE.width, height: STAGE.height, seconds: timing.total, ...drawer.look(), scenes,
		captions: explainerCaptions(spec, timing).map(({ start, end, lines }) => ({ start, end, lines })),
	};
}
