import type { UiCodeValue, UiCodingChallengeNode } from "@keating/learner-contracts";
import { literalArguments, type MutationOperator, type TryActivity } from "../../../../shared/codebase/index.js";
import type { CodingRunResult } from "../../components/labs/coding-runner";

/** Something to say before the program says it. */
export interface Prediction {
	id: string;
	/** The call as it would be written. */
	call: string;
	expected: UiCodeValue;
}

/** What can be done with a function of the repository that runs on its own. */
export interface Exercise {
	/** A copy with one mistake in it, to put right. Absent when no mistake shows in what it gives back. */
	repair?: { node: UiCodingChallengeNode; operator: MutationOperator; /** The copy itself, without what it needs from its file. */ broken: string };
	predictions: Prediction[];
}

type Runner = (node: UiCodingChallengeNode, source: string, signal?: AbortSignal) => Promise<CodingRunResult>;

/** Results longer than this are for a program to check, not for a person to type. */
const TYPED = 48;
const PREDICTED = 2;
/** Samples a repaired copy has to pass. */
const FEWEST_SAMPLES = 2;

const written = (value: UiCodeValue): string => JSON.stringify(value);

/** Runs the function as it is written, so that every expected result is what the code of this commit does. Undefined when this browser cannot tell. */
export async function prepareExercise(activity: TryActivity, options: { signal?: AbortSignal; run?: Runner } = {}): Promise<Exercise | undefined> {
	const { signal } = options;
	const run = options.run ?? (await import("../../components/labs/coding-runner")).runCodingChallenge;
	const whole = (source: string) => activity.helpers ? `${activity.helpers}\n\n${source}` : source;
	const nodeFor = (source: string, tests: UiCodingChallengeNode["tests"]): UiCodingChallengeNode => ({
		type: "coding-challenge", id: activity.id, title: `Repair ${activity.symbol}`, language: activity.language, entrypoint: activity.entrypoint, starterCode: whole(source), tests,
		prompt: "This copy has one small mistake in it. The samples show what the real one gives back. Find the mistake and put it right.",
	});
	const calls = activity.cases.map(({ id, args }) => ({ id, label: `${activity.entrypoint}(${args.map(written).join(", ")})`, args, expected: null as UiCodeValue }));
	const first = await run(nodeFor(activity.source, calls), whole(activity.source), signal);
	const told = calls.flatMap((call, position) => {
		const result = first.cases[position];
		return result && result.error === undefined && result.actual !== undefined ? [{ ...call, expected: result.actual as UiCodeValue }] : [];
	});
	if (told.length < FEWEST_SAMPLES) return undefined;
	// Run twice: a result that depends on the time, or that does not survive being written down, is no use as an answer.
	const again = await run(nodeFor(activity.source, told), whole(activity.source), signal);
	const steady = told.filter((_, position) => again.cases[position]?.passed);
	if (steady.length < FEWEST_SAMPLES) return undefined;

	const isPredictable = ({ args, expected }: typeof steady[number]) => written(expected).length <= TYPED && !(args.length === 1 && written(args[0]!) === written(expected));
	/** Calls held back for the learner to predict. The one that shows a mistake has to stay with the samples. */
	const heldBack = (shows?: typeof steady[number]) => {
		const able = steady.filter((one) => one !== shows && isPredictable(one));
		return able.slice(Math.max(0, able.length - Math.min(PREDICTED, steady.length - FEWEST_SAMPLES)));
	};
	const asked = (calls: typeof steady): Prediction[] => calls.map(({ id, label, expected }) => ({ id, call: label, expected }));
	for (const { source, operator } of activity.broken) {
		// A mistake that no sample notices could not be found by running it.
		const outcome = await run(nodeFor(source, steady), whole(source), signal).catch(() => { signal?.throwIfAborted(); return undefined; });
		const shows = outcome && steady.find((_, position) => !outcome.cases[position]?.passed);
		if (!shows) continue;
		const held = heldBack(shows);
		return { repair: { node: nodeFor(source, steady.filter((one) => !held.includes(one))), operator, broken: source }, predictions: asked(held) };
	}
	const held = heldBack();
	return held.length ? { predictions: asked(held) } : undefined;
}

/** A value as one text, whatever order the keys of its objects were written in. */
const inOrder = (value: UiCodeValue): string => JSON.stringify(value, (_, part: unknown) => part !== null && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : 1)) : part);

/** Whether what a learner typed is the value: written as code, or as bare text. */
export function saysValue(typed: string, expected: UiCodeValue): boolean {
	const text = typed.trim();
	if (typeof expected === "string" && text === expected) return true;
	const [said, ...more] = literalArguments(text) ?? [];
	return said !== undefined && !more.length && inOrder(said) === inOrder(expected);
}
