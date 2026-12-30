/**
 * The commits a conversation about some code has stood at. It goes on when the
 * code moves on, but the lines its earlier replies cite are lines of the commit
 * they were written at.
 */
export interface Stay {
	sha: string;
	from: number;
}

const KEY = "keating:codebase-stays:";
/** Updates remembered for one conversation. */
const MOST = 40;

const isStay = (value: unknown): value is Stay => typeof (value as Stay | null)?.sha === "string" && typeof (value as Stay).from === "number";

/** Notes that the conversation is at this commit from now on, and gives every commit it has stood at, oldest first. */
export function arriveAt(about: string, sha: string, now: number, storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage): Stay[] {
	let before: Stay[] = [];
	try {
		const kept: unknown = JSON.parse(storage?.getItem(KEY + about) ?? "[]");
		if (Array.isArray(kept)) before = kept.filter(isStay);
	} catch { /* Nothing readable was kept. */ }
	if (before.at(-1)?.sha === sha) return before;
	const stays = [...before, { sha, from: now }].slice(-MOST);
	try { storage?.setItem(KEY + about, JSON.stringify(stays)); } catch { /* It is known for this visit. */ }
	return stays;
}

/** The commit something was written at, when that is not the one the conversation stands at now. */
export function earlierCommit(stays: readonly Stay[], writtenAt: number | undefined): string | undefined {
	if (writtenAt === undefined) return undefined;
	const then = stays.findLast(({ from }) => from <= writtenAt)?.sha;
	return then === stays.at(-1)?.sha ? undefined : then;
}
