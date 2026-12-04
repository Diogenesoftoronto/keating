import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { CourseAccountBridge } from "../courses/account-session";
import { createCourseTools } from "../keating/browser-tools/courses";
import { AuthorizedToolExecutor } from "../keating/security/authorized-execution";
import { createOpenAIRealtimeProvider } from "../keating/speech-providers/openai-realtime";
import { createToolFollowUpBatch } from "../keating/speech-providers/live-session-shared";
import { DEFAULT_WEB_SPEECH_SETTINGS, resetSpeechAudio, type LiveSpeechRequest, type LiveSpeechTool, type LiveSpeechToolCall } from "../keating/speech";
import { installFakeRealtime, type RealtimeFixture } from "./fake-realtime-peer";

/**
 * Lesson delegation from a live voice session, with scripted text in place of
 * speech. The tool is Keating's real read-only `course_list`, run through the
 * same executor and the same voice-surface policy the live bridge uses; only
 * the provider's network edge is faked.
 */

// The account-session handshake is a network edge; the lesson tool itself is real.
// A spy, not mock.module, so nothing leaks into other test files.
const accountSession = spyOn(CourseAccountBridge.prototype, "ensure").mockImplementation(async () => {});
afterAll(() => accountSession.mockRestore());

let fixture: RealtimeFixture;
beforeEach(() => { fixture = installFakeRealtime(); resetSpeechAudio(); });
afterEach(() => { resetSpeechAudio(); fixture.restore(); });

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function lessonBridge() {
	const course = createCourseTools().find((tool) => tool.name === "course_list")!;
	const tools: LiveSpeechTool[] = [{ name: course.name, description: course.description ?? "", parameters: course.parameters as Record<string, unknown> }];
	const executed: LiveSpeechToolCall[] = [];
	const executor = new AuthorizedToolExecutor();
	const execute = (call: LiveSpeechToolCall) => {
		executed.push(call);
		return executor.execute({
			toolName: call.name,
			arguments: call.arguments,
			context: { sessionId: "voice-test", surface: "voice", provenance: { trust: "unknown", userAuthorized: false } },
			run: () => course.execute!(call.callId, call.arguments as never, undefined, () => {}),
		});
	};
	return { tools, executed, execute };
}

async function start(extra: Partial<LiveSpeechRequest>) {
	const provider = createOpenAIRealtimeProvider();
	const session = await provider.startLiveSession!({
		settings: { ...DEFAULT_WEB_SPEECH_SETTINGS, providerId: "openai-realtime", model: "gpt-realtime-2" },
		getApiKey: async () => "sk-test",
		...extra,
	});
	fixture.channel.open();
	return session;
}

const call = (id: string, responseId = "resp_1", name = "course_list") => ({
	type: "response.function_call_arguments.done", name, call_id: id, response_id: responseId, arguments: "{}",
});

describe("live voice lesson delegation", () => {
	it("declares the real read-only lesson schema to the model", async () => {
		const bridge = lessonBridge();
		await start({ tools: bridge.tools, onToolCall: bridge.execute });
		const declared = fixture.sessionConfig()?.tools?.find((tool: { name: string }) => tool.name === "course_list");
		expect(declared).toBeTruthy();
		expect(declared.type).toBe("function");
		expect(fixture.sessionConfig()?.tool_choice).toBe("auto");
	});

	it("a normal question makes no tool call and asks for no extra response", async () => {
		const bridge = lessonBridge();
		await start({ tools: bridge.tools, onToolCall: bridge.execute });
		fixture.channel.receive({ type: "response.created" });
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1", output: [{ type: "message" }] } });
		await tick();
		expect(bridge.executed).toEqual([]);
		expect(fixture.channel.ofType("conversation.item.create").filter((item) => (item.item as any).type === "function_call_output")).toEqual([]);
		expect(fixture.channel.ofType("response.create")).toEqual([]);
	});

	it("an exercise request runs one grounded call, returns its result and asks for one follow-up", async () => {
		const bridge = lessonBridge();
		await start({ tools: bridge.tools, onToolCall: bridge.execute });
		fixture.channel.receive(call("call_1"));
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1" } });
		await tick(10);
		expect(bridge.executed.map((entry) => entry.callId)).toEqual(["call_1"]);
		expect(fixture.courseRequests.length).toBe(1);
		const outputs = fixture.channel.ofType("conversation.item.create").map((item) => item.item as any).filter((item) => item.type === "function_call_output");
		expect(outputs.length).toBe(1);
		expect(outputs[0].call_id).toBe("call_1");
		expect(String(outputs[0].output)).toContain("Limits and continuity");
		expect(fixture.channel.ofType("response.create").length).toBe(1);
	});

	it("a repeated event for the same call does not run the tool twice", async () => {
		const bridge = lessonBridge();
		await start({ tools: bridge.tools, onToolCall: bridge.execute });
		fixture.channel.receive(call("call_1"));
		fixture.channel.receive(call("call_1"));
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1" } });
		await tick(10);
		expect(bridge.executed.length).toBe(1);
		expect(fixture.channel.ofType("response.create").length).toBe(1);
	});

	it("a delayed result still produces exactly one follow-up, after it arrives", async () => {
		let release!: () => void;
		const held = new Promise<void>((resolve) => { release = resolve; });
		const bridge = lessonBridge();
		await start({ tools: bridge.tools, onToolCall: async (pending) => { await held; return bridge.execute(pending); } });
		fixture.channel.receive(call("call_slow"));
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1" } });
		await tick(10);
		expect(fixture.channel.ofType("response.create")).toEqual([]);
		release();
		await tick(10);
		expect(fixture.channel.ofType("response.create").length).toBe(1);
	});

	it("an unavailable result is explained to the model, the session stays usable, and nothing is retried", async () => {
		let attempts = 0;
		const states: string[] = [];
		await start({
			tools: lessonBridge().tools,
			onState: (state) => states.push(state),
			onToolCall: async () => { attempts += 1; throw new Error("Allow Ampersand Tutor access in Not Organic before consulting the tutor."); },
		});
		fixture.channel.receive(call("call_down", "resp_1", "consult_tutor"));
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1" } });
		await tick(10);
		expect(attempts).toBe(1);
		const output = fixture.channel.ofType("conversation.item.create").map((item) => item.item as any).find((item) => item.type === "function_call_output");
		expect(JSON.parse(output.output).error).toContain("Ampersand Tutor access");
		expect(fixture.channel.ofType("response.create").length).toBe(1);
		// The learner can keep talking: barge-in and a later turn are still handled.
		fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
		expect(states.at(-1)).toBe("listening");
		expect(attempts).toBe(1);
	});

	it("two staggered results in one response yield one follow-up after the batch", async () => {
		const releases: Array<() => void> = [];
		const bridge = lessonBridge();
		await start({
			tools: bridge.tools,
			onToolCall: (pending) => new Promise((resolve) => { releases.push(() => resolve(bridge.execute(pending))); }),
		});
		fixture.channel.receive(call("call_a", "resp_1"));
		fixture.channel.receive(call("call_b", "resp_1"));
		fixture.channel.receive({ type: "response.done", response: { id: "resp_1" } });
		releases[0]();
		await tick(10);
		expect(fixture.channel.ofType("response.create")).toEqual([]);
		releases[1]();
		await tick(10);
		expect(fixture.channel.ofType("response.create").length).toBe(1);
		expect(fixture.channel.ofType("conversation.item.create").filter((item) => (item.item as any).type === "function_call_output").length).toBe(2);
	});

	const heldBridge = () => {
		const releases: Array<() => void> = [];
		const bridge = lessonBridge();
		return {
			releases,
			tools: bridge.tools,
			onToolCall: (pending: LiveSpeechToolCall) => new Promise((resolve) => { releases.push(() => resolve(bridge.execute(pending))); }),
		};
	};
	const outputs = () => fixture.channel.ofType("conversation.item.create").filter((item) => (item.item as any).type === "function_call_output");
	const created = (id: string) => ({ type: "response.created", response: { id } });
	const done = (id: string, status = "completed") => ({ type: "response.done", response: { id, status } });

	it("a result for a response the learner cut off is recorded but starts no reply", async () => {
		const held = heldBridge();
		await start(held);
		fixture.channel.receive(created("resp_1"));
		fixture.channel.receive(call("call_1"));
		fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
		fixture.channel.receive(done("resp_1", "cancelled"));
		held.releases[0]!();
		await tick(10);
		expect(outputs().length).toBe(1);
		expect(fixture.channel.ofType("response.create")).toEqual([]);
	});

	it("a call that arrives after its response was cancelled starts no reply either", async () => {
		let asked = 0;
		const batch = createToolFollowUpBatch(() => { asked += 1; }, { failsafeMs: 5 });
		batch.retire("resp_1");
		batch.started("resp_1")();
		batch.responseDone("resp_1");
		await tick(20); // past the failsafe that would otherwise ask
		expect(asked).toBe(0);
	});

	it("retiring clears a failsafe already running", async () => {
		let asked = 0;
		const batch = createToolFollowUpBatch(() => { asked += 1; }, { failsafeMs: 5 });
		batch.started("resp_1")(); // waiting on response.done, failsafe armed
		batch.retire();
		await tick(20);
		expect(asked).toBe(0);
	});

	it("speaking again while a tool-only response's tool runs starts no stale reply", async () => {
		const held = heldBridge();
		await start(held);
		fixture.channel.receive(created("resp_1"));
		fixture.channel.receive(call("call_1"));
		fixture.channel.receive(done("resp_1"));
		fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
		held.releases[0]!();
		await tick(10);
		expect(outputs().length).toBe(1);
		expect(fixture.channel.ofType("response.create")).toEqual([]);
	});

	it("a late result without a response id cannot rejoin or complete a newer batch", async () => {
		let asked = 0;
		const batch = createToolFollowUpBatch(() => { asked += 1; }, { failsafeMs: 5 });
		const old = batch.started(undefined);
		batch.retire();
		old();
		await tick(20);
		expect(asked).toBe(0);

		const stale = batch.started(undefined);
		batch.retire();
		const newer = batch.started(undefined);
		stale();
		stale();
		expect(asked).toBe(0);
		newer();
		expect(asked).toBe(1);
	});

	it("barging in on buffered audio after response.done also retires that turn's tools", async () => {
		const held = heldBridge();
		await start(held);
		fixture.channel.receive(created("resp_1"));
		fixture.channel.receive({ type: "output_audio_buffer.started" });
		fixture.channel.receive(call("call_1"));
		fixture.channel.receive(done("resp_1"));
		fixture.channel.receive({ type: "input_audio_buffer.speech_started" });
		held.releases[0]!();
		await tick(10);
		expect(fixture.channel.ofType("output_audio_buffer.clear").length).toBe(1);
		expect(fixture.channel.ofType("response.create")).toEqual([]);

		// The next turn is unaffected.
		fixture.channel.receive(created("resp_2"));
		fixture.channel.receive(call("call_2", "resp_2"));
		fixture.channel.receive(done("resp_2"));
		held.releases[1]!();
		await tick(10);
		expect(fixture.channel.ofType("response.create").length).toBe(1);
	});

	it("the voice policy refuses a non-read-only tool without running it", async () => {
		const bridge = lessonBridge();
		const executor = new AuthorizedToolExecutor();
		await expect(executor.execute({
			toolName: "bash", arguments: { command: "ls" },
			context: { sessionId: "voice-test", surface: "voice", provenance: { trust: "unknown", userAuthorized: false } },
			run: async () => { throw new Error("must not run"); },
		})).rejects.toThrow(/not available from voice/);
		expect(bridge.executed).toEqual([]);
	});
});
