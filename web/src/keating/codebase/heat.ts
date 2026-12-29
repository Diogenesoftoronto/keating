import { stepStart, type Atlas, type AtlasPlate, type CodebaseStory, type StoryPulse } from "../../../../shared/codebase/index.js";
import { stepName } from "./story";

/** A quarter of a year, in the steps a record is kept in. */
const SPAN = { week: 13, month: 3 } as const;

/** Where the work went: for every part of the map, at any time the record covers. An edit is one file changed by one commit. */
export interface Heat {
	/** The first step whose changed files are known, and how many steps the record has. */
	first: number;
	steps: number;
	/** Steps in one stretch, a quarter of a year. */
	span: number;
	/** Edits to a part in each step. */
	counts(id: string): readonly number[];
	/** Edits to a part in the stretch that ends with a step. */
	edits(id: string, step: number): number;
	/** The most edits a part had in any stretch, so that a scale made of it holds still while time moves. */
	peak(id: string): number;
	/** Whether a part was there by the end of a step. Only a record that goes back to the beginning can say that it was not. */
	isThere(id: string, step: number): boolean;
}

const heats = new WeakMap<StoryPulse, { atlas: Atlas; heat: Heat }>();

/** Undefined when the record does not say which files its commits changed. */
export function heatOf(atlas: Atlas, { pulse }: CodebaseStory): Heat | undefined {
	const kept = heats.get(pulse);
	if (kept?.atlas === atlas) return kept.heat;
	if (!pulse.files.some((file) => file?.changes.length)) return undefined;
	const steps = pulse.all.length;
	const span = SPAN[pulse.step];
	const parts = new Map<string, { counts: number[]; edits: number[]; peak: number; since: number }>();
	const part = (id: string) => {
		let found = parts.get(id);
		if (!found) {
			const counts = new Array<number>(steps).fill(0);
			for (const position of atlas.nodes.get(id)!.files) {
				const changes = pulse.files[position]?.changes ?? [];
				for (let pair = 0; pair < changes.length; pair += 2) counts[changes[pair]!]! += changes[pair + 1]!;
			}
			let sum = 0;
			const edits = counts.map((count, step) => sum += count - (counts[step - span] ?? 0));
			parts.set(id, found = { counts, edits, peak: Math.max(...edits), since: counts.findIndex(Boolean) });
		}
		return found;
	};
	const heat: Heat = {
		first: pulse.filesFrom ?? 0, steps, span,
		counts: (id) => part(id).counts,
		edits: (id, step) => part(id).edits[step] ?? 0,
		peak: (id) => part(id).peak,
		isThere: (id, step) => pulse.filesFrom !== undefined || part(id).since <= step,
	};
	heats.set(pulse, { atlas, heat });
	return heat;
}

/** Everything on a level that can be changed: its boxes, and what stands beside them. */
const partsOn = ({ rows, rest, around }: AtlasPlate) => [...rows.flat(), ...(rest ? [rest] : []), ...around];

/** Where the scale of a level ends: the most edits any part on it ever had in one stretch. */
export const scaleOf = (heat: Heat, plate: AtlasPlate): number => Math.max(1, ...partsOn(plate).map(({ id }) => heat.peak(id)));

/** Little was changed, but something was, and that has to show. */
const FAINT = 0.1;

/** How dark a part is shown, from 0 to 1. The square root keeps a part with four edits in sight beside one with four hundred. */
export const warmth = (edits: number, most: number): number => edits ? Math.max(FAINT, Math.min(1, Math.sqrt(edits / most))) : 0;

/** The busiest parts of a level in the stretch that ends with a step, and the edits of all of them together. */
export function busiestOn(heat: Heat, plate: AtlasPlate, step: number): { all: number; busiest: Array<{ id: string; name: string; edits: number }> } {
	const busiest = partsOn(plate).map(({ id, name }) => ({ id, name, edits: heat.edits(id, step) })).filter(({ edits }) => edits).sort((a, b) => b.edits - a.edits || (a.name < b.name ? -1 : 1));
	return { all: heat.edits(plate.node.id, step), busiest };
}

const DAY = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The stretch that ends with a step, as in "the 13 weeks to 28 December 2026". */
export function stretchName(heat: Heat, { pulse, coverage }: CodebaseStory, step: number): string {
	const end = Math.min(stepStart(pulse, step + 1) - 1, Date.parse(coverage.to ?? "") || Infinity);
	// Files that are known only from some day on have no whole quarter to look back on at first.
	if (heat.first && step - heat.span + 1 < heat.first) return `the time from ${DAY.formatRange(stepStart(pulse, heat.first), end)}`;
	return pulse.step === "month" ? `the three months to ${stepName(pulse, step)}` : `the ${heat.span} weeks to ${DAY.format(end)}`;
}
