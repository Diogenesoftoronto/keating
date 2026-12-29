import type { PlacedBox, PlateSpace, Rect } from "../../../../../shared/codebase/index.js";
import type { CodebaseMap } from "../../../keating/codebase/map";

/** Where one level is drawn inside another: its top left corner, and how much smaller it is. */
export interface Picture {
	x: number;
	y: number;
	scale: number;
}

/** The largest size at which a level fits a frame, in the middle of it. */
export function fit(frame: Rect, level: { width: number; height: number }): Picture {
	const scale = Math.min(frame.width / level.width, frame.height / level.height);
	return { x: frame.x + (frame.width - level.width * scale) / 2, y: frame.y + (frame.height - level.height * scale) / 2, scale };
}

/**
 * Finds `inner` in the drawing of `outer`, however many boxes deep it sits;
 * undefined when it has no picture there. `small` is the space the pictures are
 * drawn for.
 */
export function pictureIn(map: CodebaseMap, outer: string, inner: string, space: PlateSpace, small = space): Picture | undefined {
	const path: string[] = [];
	for (let id: string | null = inner; id !== outer; id = map.atlas.nodes.get(id)!.parent) {
		if (id === null || !map.atlas.nodes.has(id)) return undefined;
		path.unshift(id);
	}
	let picture: Picture = { x: 0, y: 0, scale: 1 };
	let around = outer;
	for (const id of path) {
		const box = map.layout(around, around === outer ? space : small).boxes.find((candidate) => candidate.id === id);
		if (!box) return undefined;
		const own = fit(box.inner, map.layout(id, small));
		picture = { x: picture.x + own.x * picture.scale, y: picture.y + own.y * picture.scale, scale: picture.scale * own.scale };
		around = id;
	}
	return picture;
}

const STEPS = 24;
const ease = (at: number) => (at < 0.5 ? 4 * at ** 3 : 1 - (2 - 2 * at) ** 3 / 2);
const fade = (at: number, from: number, to: number) => Math.min(1, Math.max(0, (at - from) / (to - from)));

/**
 * The two halves of one camera move. The outer level grows until the picture of
 * the inner one fills the page, while the inner one grows out of that picture;
 * at every moment they lie exactly on top of each other. Each step multiplies
 * the scale by the same amount, which is what the eye reads as a steady zoom.
 * `scrolled` is how far the page's own scrolling jumped when the move began.
 * `alone` is for when the picture is not the inner level drawn small, as for a
 * file or on a phone: the outer level moves by itself and the inner one appears.
 */
export function zoomFrames(picture: Picture, direction: "in" | "out", scrolled = 0, alone = false): { outer: Keyframe[]; inner: Keyframe[] } {
	const { x, y, scale } = picture;
	const most = 1 / scale;
	const outer: Keyframe[] = [];
	const inner: Keyframe[] = [];
	for (let step = 0; step <= STEPS; step += 1) {
		const done = ease(step / STEPS);
		const near = direction === "in" ? done : 1 - done;
		/** 0 while the outer level is at rest, 1 when the inner one is. */
		const open = most > 1.001 ? (most ** near - 1) / (most - 1) : near;
		const left = scrolled * (1 - done);
		outer.push({ transform: `translate(${-x * most * open}px, ${left - y * most * open}px) scale(${1 + (most - 1) * open})`, opacity: alone && direction === "out" ? fade(done, 0, 0.25) : 1 - fade(near, 0.4, 0.92) });
		inner.push(alone ? { transform: `translateY(${left}px)`, opacity: fade(near, 0.35, 0.85) } : { transform: `translate(${x * (1 - open)}px, ${left + y * (1 - open)}px) scale(${scale + (1 - scale) * open})`, opacity: fade(near, 0.08, 0.6) });
	}
	return { outer, inner };
}

const ACROSS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The box an arrow key leads to: the closest one in that direction, preferring the ones straight ahead. Home and End lead to the first and the last. */
export function boxTowards(boxes: readonly PlacedBox[], from: string, key: string): string | undefined {
	if (key === "Home" || key === "End") return [...boxes].sort((a, b) => a.y - b.y || a.x - b.x).at(key === "Home" ? 0 : -1)?.id;
	const direction = ACROSS[key];
	const start = boxes.find((box) => box.id === from);
	if (!direction || !start) return undefined;
	const middle = (box: PlacedBox) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
	const here = middle(start);
	let best: { id: string; cost: number } | undefined;
	for (const box of boxes) {
		const there = middle(box);
		const ahead = (there.x - here.x) * direction[0] + (there.y - here.y) * direction[1];
		const aside = Math.abs((there.x - here.x) * direction[1]) + Math.abs((there.y - here.y) * direction[0]);
		if (box.id === from || ahead < 4 || (direction[1] === 0 && aside > start.height / 2)) continue;
		const cost = ahead + aside * 2;
		if (!best || cost < best.cost) best = { id: box.id, cost };
	}
	return best?.id;
}
