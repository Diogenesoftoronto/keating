import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { emptyProgress, withAnswer, withStopRead, type CodebaseProgress } from "../keating/codebase/progress";
import { ProgressKeeper, type KeptProgress } from "../keating/codebase/progress-keeper";
import { deleteCodebase, loadProgress, resetCodebaseStore, saveProgress } from "../keating/codebase/store";
import { BANK, SHA } from "./fixtures/codebase";

const KEY = "acme/serve";
const answer = (id: string, credit = 1) => (progress: CodebaseProgress) => withAnswer(progress, BANK.questions.find((question) => question.id === id)!, credit, 10);
/** A page that was opened at some time, with what it shows. */
function page(progress = emptyProgress(KEY, SHA, 1)) {
	const shown: KeptProgress[] = [];
	const keeper = new ProgressKeeper(progress, (now) => shown.push(now));
	return { keeper, now: () => shown.at(-1)! };
}
const answered = (progress: CodebaseProgress | undefined) => Object.keys(progress?.questions ?? {}).sort();

let refused: { mockRestore(): void } | undefined;
beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
	resetCodebaseStore();
});
afterEach(() => { refused?.mockRestore(); refused = undefined; });
const refuse = () => { refused = spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("No room", "QuotaExceededError"); }); };

test("two pages on one repository keep what was answered in both", async () => {
	const [first, second] = [page(), page()];
	for (const id of ["q1", "q2", "q3"]) await first.keeper.change(answer(id));
	await second.keeper.change(answer("q4"));
	expect(answered(await loadProgress(KEY))).toEqual(["q1", "q2", "q3", "q4"]);
	// From then on the second page knows of the others too.
	expect(answered(second.now().progress)).toEqual(["q1", "q2", "q3", "q4"]);
	expect((await loadProgress(KEY))!.questions.q1!.attempts).toBe(1);
});

test("a change is on the page at once, and many at the same moment are each kept once", async () => {
	const { keeper, now } = page();
	const all = BANK.questions.map(({ id }) => keeper.change(answer(id)));
	expect(answered(now().progress)).toHaveLength(BANK.questions.length);
	await Promise.all(all);
	const kept = (await loadProgress(KEY))!;
	expect(Object.values(kept.questions).map(({ attempts }) => attempts)).toEqual(BANK.questions.map(() => 1));
	expect(now()).toEqual({ progress: kept, isKept: true });
});

test("what cannot be kept is said, stays on the page, and goes along once there is room", async () => {
	const { keeper, now } = page();
	await keeper.change(answer("q1"));
	refuse();
	await keeper.change(answer("q2"));
	await keeper.change(answer("q3", 0));
	expect(now().isKept).toBe(false);
	expect(answered(now().progress)).toEqual(["q1", "q2", "q3"]);
	expect(answered(await loadProgress(KEY))).toEqual(["q1"]);
	refused!.mockRestore();
	await keeper.change((progress) => withStopRead(progress, "entry", 20));
	expect(now().isKept).toBe(true);
	const kept = (await loadProgress(KEY))!;
	expect(answered(kept)).toEqual(["q1", "q2", "q3"]);
	expect(kept.questions.q2!.attempts).toBe(1);
	expect(kept.stops).toEqual({ entry: 20 });
});

test("a change that changes nothing writes nothing, and progress that was deleted elsewhere does not come back", async () => {
	const { keeper, now } = page();
	await keeper.change((progress) => progress);
	expect(await loadProgress(KEY)).toBeUndefined();
	await saveProgress(answer("q1")(emptyProgress(KEY, SHA, 1)));
	await deleteCodebase(KEY, { progress: true });
	await keeper.change(answer("q2"));
	expect(answered(now().progress)).toEqual(["q2"]);
});
