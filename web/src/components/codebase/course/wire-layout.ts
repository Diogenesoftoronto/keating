/** Where the boxes of a wiring diagram stand and how an arrow runs between two of them. */

export interface WireBox {
	/** The middle of the box. */
	x: number;
	y: number;
	width: number;
	height: number;
}

interface Point {
	x: number;
	y: number;
}

const ROUND: Readonly<Record<number, readonly Point[]>> = {
	3: [{ x: 50, y: 16 }, { x: 22, y: 82 }, { x: 78, y: 82 }],
	4: [{ x: 24, y: 17 }, { x: 76, y: 17 }, { x: 24, y: 83 }, { x: 76, y: 83 }],
	5: [{ x: 50, y: 12 }, { x: 17, y: 46 }, { x: 83, y: 46 }, { x: 30, y: 87 }, { x: 70, y: 87 }],
	6: [{ x: 32, y: 12 }, { x: 68, y: 12 }, { x: 16, y: 50 }, { x: 84, y: 50 }, { x: 32, y: 88 }, { x: 68, y: 88 }],
};

/** Places in percent of the stage, standing in a ring: between any two boxes there is room for an arrow. */
export function wirePlaces(count: number): readonly Point[] {
	return ROUND[count] ?? Array.from({ length: count }, (_, at) => {
		const turn = (at / count) * 2 * Math.PI - Math.PI / 2;
		return { x: 50 + 34 * Math.cos(turn), y: 50 + 38 * Math.sin(turn) };
	});
}

const inside = ({ x, y }: Point, box: WireBox, room = 0) => Math.abs(x - box.x) <= box.width / 2 + room && Math.abs(y - box.y) <= box.height / 2 + room;
const STEPS = 48;
/** How far apart two arrows between the same boxes run. */
const APART = 7;

/** The path of one arrow from the edge of its box to the edge of the other, bending round a box that is in the way. */
export function wirePath(boxes: ReadonlyMap<string, WireBox>, { from, to }: { from: string; to: string }, both: boolean): string | undefined {
	const start = boxes.get(from);
	const end = boxes.get(to);
	if (!start || !end) return undefined;
	const others = [...boxes].filter(([id]) => id !== from && id !== to).map(([, box]) => box);
	const centre = { x: [...boxes.values()].reduce((sum, box) => sum + box.x, 0) / boxes.size, y: [...boxes.values()].reduce((sum, box) => sum + box.y, 0) / boxes.size };
	const length = Math.hypot(end.x - start.x, end.y - start.y) || 1;
	const aside = both ? { x: -(end.y - start.y) / length * APART, y: (end.x - start.x) / length * APART } : { x: 0, y: 0 };
	const a = { x: start.x + aside.x, y: start.y + aside.y };
	const b = { x: end.x + aside.x, y: end.y + aside.y };
	const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
	// Bends towards the centre of the ring, a little more each time, until nothing stands in the way.
	let best: Point[] | undefined;
	for (const pull of [0, 0.35, 0.7, 1.05, 1.4]) {
		const control = { x: middle.x + (centre.x - middle.x) * pull, y: middle.y + (centre.y - middle.y) * pull };
		const points = Array.from({ length: STEPS + 1 }, (_, step): Point => {
			const t = step / STEPS;
			const s = 1 - t;
			return { x: s * s * a.x + 2 * s * t * control.x + t * t * b.x, y: s * s * a.y + 2 * s * t * control.y + t * t * b.y };
		}).filter((point) => !inside(point, start) && !inside(point, end, 3));
		best ??= points;
		if (points.length > 1 && !points.some((point) => others.some((box) => inside(point, box, 4)))) { best = points; break; }
	}
	if (!best || best.length < 2) return undefined;
	return best.map(({ x, y }, at) => `${at ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
}
