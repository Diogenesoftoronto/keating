import packed from "./bot-rig.json";
import type { Point } from "./bot-paint";

/** Clockwise from the top left. */
export type Quad = readonly [Point, Point, Point, Point];
/** A drawn eye or mouth, as fractions of the glass. */
export interface Mark { x: number; y: number; width: number; height: number }

/** Where he is in one 256 px frame of a sheet. `scripts/bot-parts/build.ts` measures these. */
export interface RigFrame {
	/** The drawn expression, as a letter from the table in `build.ts`. "-" shows no face and "." the waiting dots. */
	expression: string;
	glass: Quad | null;
	/** The lid on top of his head that toppers plug into. */
	hatch: Point | null;
	/** How far his head leans, in degrees clockwise. */
	lean: number;
	/** The ball at the end of his antenna. */
	tip: Point | null;
	eyes: readonly [Mark, Mark] | null;
	mouth: Mark | null;
}

type Packed = number | number[];
const list = (value: Packed | undefined) => (Array.isArray(value) ? value : null);
const point = (value: Packed | undefined): Point | null => { const at = list(value); return at && [at[0]! / 10, at[1]! / 10]; };
const mark = (value: Packed | undefined): Mark | null => { const at = list(value); return at && { x: at[0]! / 100, y: at[1]! / 100, width: at[2]! / 100, height: at[3]! / 100 }; };

/** The rig for a sheet such as "body-idle", or undefined for art that is not in the stop-motion set. */
export function rigFor(sheet: string): readonly RigFrame[] | undefined {
	const entry = (packed as unknown as Record<string, [string, ...Packed[][]]>)[sheet];
	if (!entry) return undefined;
	const [expressions, ...frames] = entry;
	return frames.map((frame, index) => {
		const corners = list(frame[0]), left = mark(frame[4]), right = mark(frame[5]);
		return {
			expression: expressions[index]!,
			glass: corners && ([0, 2, 4, 6].map((at): Point => [corners[at]! / 10, corners[at + 1]! / 10]) as unknown as Quad),
			hatch: point(frame[1]), lean: frame[2] as number, tip: point(frame[3]),
			eyes: left && right && [left, right], mouth: mark(frame[6]),
		};
	});
}
