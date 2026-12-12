/**
 * Plumbing shared by every duplex speech provider.
 *
 * Keating drives providers at different capability tiers, but a live session
 * must look the same to the rest of the app regardless of which provider is
 * behind it — persistence, replay, and the /live surface all consume the
 * canonical event stream. Keeping the bridge and the tool-call lifecycle here
 * (rather than duplicated per provider) is what makes the tier-parity test
 * meaningful.
 */
import type { RealtimeTelemetry } from "../observability";
import {
	conversationEvent,
	type ConversationEvent,
	type JsonValue,
	type ProtocolError,
} from "../protocol";
import type { LiveSpeechToolCall } from "../speech";

export type LiveProviderId = "openai" | "google" | "tavus";

/** Delivery only. Each provider keeps its own permissions, tools and lesson context. */
export const LIVE_VOICE_DIRECTION = [
	"Speak as Keating, a small robot with a young adult voice and a teacher's warmth. Use the learner's language and requested pace.",
	"Give consonants a crisp edge and let a little wonder lift the key word. Keep the rhythm natural, with no sound effects.",
	"When an idea clicks, name the detail the learner noticed. A dry aside is welcome when it helps. Be gentle with mistakes.",
	"Let one vivid question land, then stop and give the learner room to think.",
].join(" ");

export function randomId(prefix: string): string {
	const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
		? crypto.randomUUID()
		: `${Date.now()}-${Math.random().toString(36).slice(2)}`;
	return `${prefix}-${id}`;
}

export function jsonValue(value: unknown): JsonValue {
	if (value === undefined) return null;
	try {
		return JSON.parse(JSON.stringify(value)) as JsonValue;
	} catch {
		return String(value);
	}
}

export function jsonRecord(value: unknown): Record<string, JsonValue> {
	const converted = jsonValue(value);
	return converted && typeof converted === "object" && !Array.isArray(converted)
		? converted as Record<string, JsonValue>
		: {};
}

export function protocolError(error: unknown, code: string, provider: LiveProviderId): ProtocolError {
	return {
		code,
		message: error instanceof Error ? error.message : String(error),
		provider,
	};
}

export interface RealtimeCanonicalBridge {
	readonly sessionId: string;
	readonly runId: string;
	emit<T extends ConversationEvent["type"]>(
		type: T,
		payload: Extract<ConversationEvent, { type: T }>["payload"],
	): void;
}

export function createRealtimeCanonicalBridge(
	onEvent?: (event: ConversationEvent) => void,
	ids: { sessionId?: string; runId?: string } = {},
): RealtimeCanonicalBridge {
	const sessionId = ids.sessionId ?? randomId("voice-session");
	const runId = ids.runId ?? randomId("voice-run");
	let sequence = 0;
	return {
		sessionId,
		runId,
		emit(type, payload) {
			if (!onEvent) return;
			onEvent(conversationEvent(type, payload as never, {
				id: randomId("voice-event"),
				sequence: sequence++,
				timestamp: new Date().toISOString(),
				sessionId,
				runId,
			}));
		},
	};
}

export interface LiveToolCallOptions {
	call: LiveSpeechToolCall;
	provider: LiveProviderId;
	canonical: RealtimeCanonicalBridge;
	telemetry: RealtimeTelemetry;
	execute: (call: LiveSpeechToolCall) => Promise<unknown>;
	/** Send a successful result back over the provider's transport. */
	respond: (callId: string, output: unknown) => void;
	/**
	 * Send a failure back over the provider's transport. Providers differ in
	 * whether they have a dedicated error shape, so each supplies its own.
	 */
	respondError: (callId: string, message: string) => void;
}

/**
 * Run one tool call through the canonical lifecycle.
 *
 * The requested/started events are emitted before execution begins so a slow
 * tool still shows up immediately in the UI, and the transport response is sent
 * on both the success and failure paths — a live session that never answers a
 * function call will stall until the provider times it out.
 */
export async function runLiveToolCall(options: LiveToolCallOptions): Promise<void> {
	const { call, provider, canonical, telemetry, execute, respond, respondError } = options;

	canonical.emit("tool.requested", {
		callId: call.callId,
		name: call.name,
		arguments: jsonRecord(call.arguments),
	});
	canonical.emit("tool.started", { callId: call.callId });
	telemetry.emit("tool.started", { provider, toolName: call.name });
	const startedAt = telemetry.start();

	try {
		const output = await execute(call);
		canonical.emit("tool.completed", { callId: call.callId, result: jsonValue(output) });
		telemetry.emit(
			"tool.completed",
			{ provider, toolName: call.name, outcome: "success" },
			telemetry.durationSince(startedAt),
		);
		respond(call.callId, output);
	} catch (error) {
		canonical.emit("tool.failed", {
			callId: call.callId,
			error: protocolError(error, "tool_execution_failed", provider),
		});
		telemetry.emit(
			"tool.completed",
			{ provider, toolName: call.name, outcome: "failed" },
			telemetry.durationSince(startedAt),
		);
		respondError(call.callId, error instanceof Error ? error.message : String(error));
	}
}

/** Parse a provider's JSON-encoded tool arguments without throwing. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
	if (typeof raw !== "string" || raw.length === 0) return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? parsed as Record<string, unknown>
			: {};
	} catch {
		return {};
	}
}

export interface ToolFollowUpBatch {
	/**
	 * A tool call from `responseId` started. Call the returned function when it
	 * finishes, successfully or not: it counts only toward the batch it joined,
	 * and does nothing once that batch has been retired.
	 */
	started(responseId: string | undefined): () => void;
	/** The model finished generating `responseId`. */
	responseDone(responseId: string | undefined): void;
	/**
	 * The learner cut this response off, so no follow-up is owed for it however
	 * late its tools finish. Without an id, retires every batch still open.
	 */
	retire(responseId?: string): void;
	/** Cancel everything, for the end of the session. */
	dispose(): void;
}

/**
 * Ask for exactly one spoken follow-up per batch of tool calls.
 *
 * A model may call several tools in one response. Requesting a new response
 * after each result makes the tutor start talking after the first result, then
 * be refused (Realtime rejects a second response while one is active) or talk
 * again for every straggler. The follow-up belongs after the whole batch: the
 * response that made the calls has finished AND every call it made has
 * returned. If the model's `response.done` never arrives, a short failsafe
 * still asks once so the learner is not left in silence.
 */
export function createToolFollowUpBatch(
	requestFollowUp: () => void,
	options: { failsafeMs?: number; timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } } = {},
): ToolFollowUpBatch {
	const failsafeMs = options.failsafeMs ?? 3_000;
	const timers = options.timers ?? { setTimeout, clearTimeout };
	const batches = new Map<string, { pending: number; done: boolean; timer?: ReturnType<typeof setTimeout> }>();
	const keyOf = (responseId: string | undefined) => responseId ?? "unscoped";
	const retired = new Set<string>();
	const retireKey = (key: string) => {
		const timer = batches.get(key)?.timer;
		if (timer) timers.clearTimeout(timer);
		batches.delete(key);
		// "unscoped" is reused by later calls, so only real ids stay retired.
		if (key !== "unscoped") retired.add(key);
	};

	const batch = (responseId: string | undefined) => {
		const key = keyOf(responseId);
		let entry = batches.get(key);
		if (!entry) {
			// Without a response id there is no `response.done` to wait for.
			entry = { pending: 0, done: responseId === undefined };
			batches.set(key, entry);
		}
		return { key, entry };
	};
	const settleIfComplete = (key: string) => {
		const entry = batches.get(key);
		if (!entry || entry.pending > 0) return;
		if (entry.done) {
			if (entry.timer) timers.clearTimeout(entry.timer);
			batches.delete(key);
			requestFollowUp();
			return;
		}
		if (!entry.timer) {
			entry.timer = timers.setTimeout(() => {
				batches.delete(key);
				requestFollowUp();
			}, failsafeMs);
		}
	};

	return {
		started(responseId) {
			if (retired.has(keyOf(responseId))) return () => {};
			const { key, entry } = batch(responseId);
			entry.pending += 1;
			if (entry.timer) { timers.clearTimeout(entry.timer); entry.timer = undefined; }
			let finished = false;
			return () => {
				// A retired or disposed batch is no longer the one under this key,
				// even if a later unscoped call has since opened a new one.
				if (finished || batches.get(key) !== entry) return;
				finished = true;
				entry.pending -= 1;
				settleIfComplete(key);
			};
		},
		responseDone(responseId) {
			const key = keyOf(responseId);
			const entry = batches.get(key);
			if (!entry) return;
			entry.done = true;
			settleIfComplete(key);
		},
		retire(responseId) {
			if (responseId !== undefined) retireKey(responseId);
			else for (const key of [...batches.keys()]) retireKey(key);
		},
		dispose() {
			for (const entry of batches.values()) if (entry.timer) timers.clearTimeout(entry.timer);
			batches.clear();
		},
	};
}
