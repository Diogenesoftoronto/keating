/**
 * The records of a tutor that tried to teach better four times, made by the real loop with a made-up tutor and judge,
 * and what the web app reads from them. The Rust app must read the same.
 */
import { readFileSync } from "node:fs";
import type { EvolutionState, EvolutionStore, TeachingExperiment } from "../../../shared/evolution/loop";
import { loadActiveTeachingRevision, runTeachingEvolution } from "../../../shared/evolution/loop";
import { composeTeachingPrompt } from "../../../shared/evolution/benchmark";
import type { TeachingCase } from "../../../shared/evolution/contracts";
import { loadTeachingRuns, type TeachingRun } from "../../../web/src/keating/teaching-runs";
import type { KeatingStorage, PromptEvolutionResult } from "../../../web/src/keating/storage";

export const RECORDS = new URL("../../contract/teaching-evolution.json", import.meta.url);
export const BASE = "You are a tutor.\n\nAsk before you explain.";

type Records = Record<string, unknown>;
interface Tampered { name: string; key: string; path: string[]; value?: unknown }
interface Read { runs: TeachingRun[]; active: string | null; prompt: string | null; error: string | null }
export interface Recorded {
	note: string; base: string; prompts: PromptEvolutionResult[]; records: Records;
	cases: Array<{ tampered: Tampered | null; base: string } & Read>;
}

class MemoryStore implements EvolutionStore {
	constructor(readonly records: Records = {}) {}
	async read<T>(key: string): Promise<T | null> { return structuredClone(this.records[key] ?? null) as T | null; }
	async put(key: string, value: unknown) { this.records[key] ??= structuredClone(value); }
	async writeState(state: EvolutionState) { this.records.state = structuredClone(state); }
	async exclusive<T>(operation: () => Promise<T>) { return operation(); }
	async experiments() {
		return Object.keys(this.records).filter((key) => key.startsWith("experiments/")).map((key) => structuredClone(this.records[key]) as TeachingExperiment);
	}
}

/** One conversation for the training, and six kinds for each check. Every pack is new, because a test counts once. */
function pack(name: string): TeachingCase[] {
	const make = (split: TeachingCase["split"], index: number): TeachingCase => ({
		id: `${name}-${split}-${index}`, family: `${name} ${split} ${index}`, domain: "mathematics", split,
		messages: [{ role: "user", content: `${name.toUpperCase()}: why is ${index} + ${index} even?` }],
		rubric: [{ id: "true", description: "It is true.", critical: true }, { id: "asks", description: "It asks something.", critical: false }],
	});
	return [make("train", 0), ...[0, 1, 2, 3, 4, 5].flatMap((index) => [make("validation", index), make("holdout", index)])];
}

const RULES = [
	{ title: "Ask for the reason", instructions: "After a right answer, ask why it is right.", hypothesis: "A reason shows more than a result." },
	{ title: "One step at a time", instructions: "Give one step, then wait.", hypothesis: "Long answers hide the step that matters." },
	{ title: "Praise more", instructions: "Praise each answer.", hypothesis: "Praise keeps people going." },
	{ title: "Draw it", instructions: "Draw what can be drawn.", hypothesis: "A picture is remembered." },
] as const;

/** Runs the loop four times: two rules help, one does not, and one run breaks off. */
async function made(): Promise<Records> {
	const store = new MemoryStore();
	const [Clock, uuid] = [Date, crypto.randomUUID.bind(crypto)];
	let [now, next] = [Date.UTC(2026, 7, 3, 9), 1];
	class Then extends Clock { constructor(...at: []) { super(...(at.length ? at : [now += 1000] as unknown as [])); } static now() { return now += 1000; } }
	globalThis.Date = Then as DateConstructor;
	crypto.randomUUID = () => `00000000-0000-4000-8000-${String(next++).padStart(12, "0")}`;
	try {
		for (const [index, rule] of RULES.entries()) {
			now += 5 * 86_400_000;
			await runTeachingEvolution({
				store, cases: pack(["a", "b", "c", "d"][index]), basePrompt: BASE, force: true,
				runner: async ({ systemPrompt, messages }) => {
					if (index === 3 && systemPrompt.includes("Draw") && messages[0].content.includes("5 + 5")) throw new Error("It broke off.");
					const known = RULES.slice(0, 2).filter((known) => systemPrompt.includes(known.instructions)).length;
					return { messages: [{ role: "assistant", content: known > index ? "Even. Why?" : "Even." }], toolCalls: [], model: "made-up", runtime: "test" };
				},
				judge: async ({ execution }) => ["true", "asks"].map((criterionId) => ({
					criterionId, passed: criterionId === "true" || execution.messages[0].content.endsWith("?"), rationale: "It says so.",
				})),
				proposer: async ({ training }) => ({
					skill: { id: `rule-${index}`, ...rule, evidenceIds: [training.results[0].id] },
					hypothesis: { id: "ignored", statement: rule.hypothesis, evidenceIds: [], status: "proposed" },
				}),
			});
		}
	} finally { globalThis.Date = Clock; crypto.randomUUID = uuid; }
	return store.records;
}

function changed(records: Records, tampered: Tampered | null): Records {
	const copy = structuredClone(records);
	if (!tampered) return copy;
	if (!tampered.path.length) { delete copy[tampered.key]; return copy; }
	let place = copy[tampered.key] as Record<string, unknown>;
	for (const step of tampered.path.slice(0, -1)) place = place[step] as Record<string, unknown>;
	place[tampered.path.at(-1)!] = tampered.value;
	return copy;
}

async function read(records: Records, prompts: PromptEvolutionResult[], base: string): Promise<Read> {
	const store = new MemoryStore(records);
	const storage = { getPromptEvolutions: async () => prompts } as Pick<KeatingStorage, "getPromptEvolutions">;
	const runs = await loadTeachingRuns(storage, store, base);
	try {
		const active = await loadActiveTeachingRevision(store);
		return { runs, active: active?.id ?? null, prompt: active ? composeTeachingPrompt(active) : null, error: null };
	} catch (error) {
		// Only the codes are a promise. JavaScript's own words are not.
		const code = (error as Error).message;
		return { runs, active: null, prompt: null, error: /^[a-z_]+$/.test(code) ? code : "" };
	}
}

export async function record(): Promise<Recorded> {
	const records = await made();
	const state = records.state as EvolutionState;
	const experiment = `experiments/${state.active!.experimentId}`;
	const revision = `revisions/${state.active!.revisionId.slice(7)}`;
	const raw = `raw/${state.active!.experimentId}-holdout-candidate`;
	const suite = `suites/${(records[experiment] as TeachingExperiment).suiteDigest.slice(7)}`;
	const tampered: Tampered[] = [
		{ name: "another rule", key: revision, path: ["skills", "0", "instructions"], value: "Say nothing." },
		{ name: "no revision", key: revision, path: [] },
		{ name: "no raw record", key: raw, path: [] },
		{ name: "another raw record", key: raw, path: ["results", "0", "execution", "model"], value: "another" },
		{ name: "a better score than the judge gave", key: experiment, path: ["holdout", "candidate", "results", "0", "judgments", "0", "passed"], value: false },
		{ name: "an average that nobody measured", key: experiment, path: ["holdout", "candidate", "meanScore"], value: 0.9 },
		{ name: "not accepted", key: experiment, path: ["status"], value: "rejected" },
		{ name: "a claim about people", key: experiment, path: ["humanLearning"], value: "measured" },
		{ name: "other conversations", key: suite, path: ["cases", "0", "messages", "0", "content"], value: "Why?" },
		{ name: "a test that was not used up", key: "state", path: ["consumedHoldouts"], value: [] },
		{ name: "a broken state", key: "state", path: ["active", "generation"], value: 0 },
		{ name: "nothing in use", key: "state", path: ["active"], value: null },
		{ name: "the rule before", key: "state", path: ["active", "experimentId"], value: "00000000-0000-4000-8000-000000000001" },
	];
	const prompts = [{ id: "p1", promptName: "learn", createdAt: Date.UTC(2026, 6, 1), bestScore: 62, bestPrompt: "Teach.", report: "# Prompt\n\nShorter." }];
	const cases = [];
	for (const [item, base] of [[null, BASE], [null, "Another tutor."], ...tampered.map((item) => [item, BASE])] as Array<[Tampered | null, string]>) {
		cases.push({ tampered: item, base, ...await read(changed(records, item), prompts, base) });
	}
	return { note: "Made by desktop/scripts/record-teaching-evolution.ts. The tutor, the judge and the learners in it are made up.", base: BASE, prompts, records, cases };
}

export const recorded = (): Recorded => JSON.parse(readFileSync(RECORDS, "utf8")) as Recorded;

/** What the web app reads from the saved records today. */
export async function readAgain({ records, prompts, cases }: Recorded) {
	return Promise.all(cases.map(async ({ tampered, base }) => ({ tampered, base, ...await read(changed(records, tampered), prompts, base) })));
}
