import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createOpenAIRealtimeProvider } from "../keating/speech-providers/openai-realtime";
import { DEFAULT_WEB_SPEECH_SETTINGS, resetSpeechAudio } from "../keating/speech";
import { installFakeRealtime, type RealtimeFixture } from "./fake-realtime-peer";

/**
 * Tool follow-ups against random event orders, over the real Realtime provider.
 *
 * The rule, which the model below states and the provider must match after every
 * single step:
 *
 *   | what happened to a batch of tool calls        | follow-up requests |
 *   | response completed, every call has returned   | exactly one        |
 *   | response completed, a call still running      | none yet           |
 *   | the learner spoke before the request was made | never              |
 *   | response ended "cancelled"                    | never              |
 *   | a call arriving for an interrupted response   | never              |
 *   | a call returns after the session closed       | never              |
 *   | a call from an earlier batch returns          | never counts toward a later batch |
 *
 * Calls without a response id form a batch that has nothing to wait for but its
 * own calls. Whatever happens to the follow-up, every distinct call returns
 * exactly one output, and a repeated call event runs nothing.
 *
 * A missing response.done (the 3 s failsafe) is covered by directed tests.
 */

type Step =
	| { kind: "turn" } | { kind: "call"; scoped: boolean } | { kind: "repeat" } | { kind: "lateCall" }
	| { kind: "done"; status: "completed" | "cancelled" } | { kind: "speech" } | { kind: "settle"; pick: number }
	| { kind: "audioStart" } | { kind: "audioStop" };

function random(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function sequence(seed: number): Step[] {
	const next = random(seed);
	const kinds = ["turn", "turn", "call", "call", "call", "done", "done", "speech", "settle", "settle", "settle", "repeat", "lateCall", "audioStart", "audioStop"] as const;
	return Array.from({ length: 6 + Math.floor(next() * 20) }, (): Step => {
		const kind = kinds[Math.floor(next() * kinds.length)]!;
		if (kind === "call") return { kind, scoped: next() > 0.15 };
		if (kind === "done") return { kind, status: next() > 0.25 ? "completed" : "cancelled" };
		if (kind === "settle") return { kind, pick: Math.floor(next() * 100) };
		return { kind };
	});
}

let fixture: RealtimeFixture;
beforeEach(() => { fixture = installFakeRealtime(); resetSpeechAudio(); });
afterEach(() => { resetSpeechAudio(); fixture.restore(); });

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Run episodes in one session; returns what first disagreed with the rule. */
async function run(episodes: Step[][]): Promise<string | undefined> {
	fixture.restore();
	fixture = installFakeRealtime();
	const running = new Map<string, () => void>();
	let executions = 0;
	const session = await createOpenAIRealtimeProvider().startLiveSession!({
		settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId: "openai-realtime", model: "gpt-realtime-2" },
		getApiKey: async () => "sk-test",
		tools: [{ name: "course_list", description: "", parameters: { type: "object", properties: {} } }],
		onToolCall: (call) => { executions += 1; return new Promise((resolve) => { running.set(call.callId, () => resolve("ok")); }); },
	});
	fixture.channel.open();

	type Batch = { pending: number; done: boolean };
	const batches = new Map<string, Batch>();
	const retired = new Set<string>();
	const calls = new Map<string, Batch | null>();
	const interrupted: string[] = [];
	let server: string | null = null;
	let active = false;
	let buffering = false;
	let lastResponse: string | undefined;
	let responses = 0;
	let expected = 0;
	let returned = 0;

	const finish = (key: string) => {
		const batch = batches.get(key)!;
		if (batch.done && batch.pending === 0) { batches.delete(key); expected += 1; }
	};
	const retire = (key: string) => {
		batches.delete(key);
		if (key !== "unscoped") retired.add(key);
	};
	const call = (responseId: string | undefined) => {
		const id = `call_${calls.size}`;
		const key = responseId ?? "unscoped";
		let batch: Batch | null = null;
		if (!retired.has(key)) {
			batch = batches.get(key) ?? { pending: 0, done: responseId === undefined };
			batches.set(key, batch);
			batch.pending += 1;
		}
		calls.set(id, batch);
		fixture.channel.receive({ type: "response.function_call_arguments.done", name: "course_list", call_id: id, ...(responseId ? { response_id: responseId } : {}), arguments: "{}" });
	};
	const apply = async (step: Step) => {
		if (step.kind === "turn") {
			if (server) return;
			server = `resp_${responses += 1}`;
			lastResponse = server;
			active = true;
			fixture.channel.receive({ type: "response.created", response: { id: server } });
		} else if (step.kind === "call") {
			if (server) call(step.scoped ? server : undefined);
		} else if (step.kind === "repeat") {
			const id = [...calls.keys()].at(-1);
			if (id) fixture.channel.receive({ type: "response.function_call_arguments.done", name: "course_list", call_id: id, response_id: lastResponse, arguments: "{}" });
		} else if (step.kind === "lateCall") {
			const id = interrupted.at(-1);
			if (id) call(id);
		} else if (step.kind === "done") {
			if (!server) return;
			const id = server;
			server = null;
			active = false;
			fixture.channel.receive({ type: "response.done", response: { id, status: step.status } });
			if (step.status === "cancelled") retire(id);
			else if (batches.has(id)) { batches.get(id)!.done = true; finish(id); }
		} else if (step.kind === "speech") {
			fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
			for (const key of [...batches.keys()]) retire(key);
			if (active && server) { retired.add(server); interrupted.push(server); }
			if (active || buffering) { active = false; buffering = false; }
		} else if (step.kind === "settle") {
			const ids = [...running.keys()];
			const id = ids[step.pick % (ids.length || 1)];
			if (!id) return;
			running.get(id)!();
			running.delete(id);
			returned += 1;
			const batch = calls.get(id);
			const key = [...batches.entries()].find(([, entry]) => entry === batch)?.[0];
			if (key !== undefined) { batch!.pending -= 1; finish(key); }
		} else {
			buffering = step.kind === "audioStart";
			fixture.channel.receive({ type: buffering ? "output_audio_buffer.started" : "output_audio_buffer.stopped" });
		}
	};

	try {
		for (const [episode, steps] of episodes.entries()) {
			// Close the episode: finish the response, return every call.
			const closing: Step[] = [{ kind: "done", status: "completed" }, ...Array.from({ length: steps.length }, (): Step => ({ kind: "settle", pick: 0 }))];
			// Then clear the table, so the next episode starts from nothing.
			for (const [index, step] of [...steps, ...closing, { kind: "speech" } as Step, { kind: "audioStop" } as Step].entries()) {
				await apply(step);
				await tick();
				const asked = fixture.channel.ofType("response.create").length;
				const outputs = fixture.channel.ofType("conversation.item.create").filter((item) => (item.item as { type?: string }).type === "function_call_output").length;
				if (asked !== expected || outputs !== returned || executions !== calls.size) {
					return `episode ${episode} step ${index} ${JSON.stringify(step)}: follow-ups ${asked}/${expected}, outputs ${outputs}/${returned}, runs ${executions}/${calls.size}`;
				}
			}
		}
		// Leave calls running, close the session, then let them return.
		await apply({ kind: "turn" });
		await apply({ kind: "call", scoped: true });
		await apply({ kind: "done", status: "completed" });
		await session.stop();
		const sent = fixture.channel.sent.length;
		for (const resolve of running.values()) resolve();
		await tick();
		if (fixture.channel.sent.length !== sent) return `episode ${episodes.length - 1} step 0: something was sent after the session closed`;
	} finally {
		await session.stop();
	}
}

/** Drop steps while the sequence still fails. */
async function shortest(steps: Step[]): Promise<Step[]> {
	let current = steps;
	for (let index = current.length - 1; index >= 0; index -= 1) {
		const candidate = current.filter((_, i) => i !== index);
		if (await run([candidate])) current = candidate;
	}
	return current;
}

describe("tool follow-ups in random event orders", () => {
	const BATCHES = 8;
	const EPISODES = 60;
	it(`holds the rule over ${BATCHES * EPISODES} seeded sequences`, async () => {
		for (let batch = 0; batch < BATCHES; batch += 1) {
			const seeds = Array.from({ length: EPISODES }, (_, i) => batch * EPISODES + i + 1);
			const episodes = seeds.map(sequence);
			const failure = await run(episodes);
			if (!failure) continue;
			const index = Number(/episode (\d+)/.exec(failure)![1]);
			const minimal = await shortest(episodes[index]!);
			expect(`seed ${seeds[index]}: ${failure}\nshortest: ${JSON.stringify(minimal)}\n${await run([minimal])}`).toBe("");
		}
	}, 60_000);
});
