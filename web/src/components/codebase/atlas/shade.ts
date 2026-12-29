import { warmth, type Heat } from "../../../keating/codebase/heat";

/** Where the work went, in the stretch of time that ends with a step. */
export interface HeatNow {
	heat: Heat;
	step: number;
	/** That stretch in words. */
	when: string;
}

/** The colour of a part that was changed this much, where `most` is the darkest. */
export function heatColour(edits: number, most: number): string | undefined {
	const share = Math.round(warmth(edits, most) * 100);
	return share ? `color-mix(in oklab, var(--ca-hot) ${share}%, var(--card))` : undefined;
}
