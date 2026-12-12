import { MODEL_CHOICES } from "@keating/runtime-config";
import {
	GEMINI_LIVE_SPEECH_MODEL,
	schedulePcmAudio,
	stopScheduledAudio,
	voiceTagLine,
	type LiveHistoryTurn,
	type LiveSpeechRequest,
	type LiveSpeechSession,
	type LiveSpeechTool,
	type SpeechProvider,
	type SpeechSynthesisRequest,
	type SpeechSynthesisResult,
} from "../speech";
import { withApiRetry } from "../api-retry";
import { negotiateProviderCapabilities } from "../providers";
import {
	createRealtimeTelemetry,
	type RealtimeTelemetryObserver,
} from "../observability";
import { startPcmCapture } from "../pcm-capture-worklet";
import type { CapturedFrame } from "../video-capture";
import {
	createRealtimeCanonicalBridge,
	LIVE_VOICE_DIRECTION,
	parseToolArguments,
	protocolError as sharedProtocolError,
	runLiveToolCall,
} from "./live-session-shared";
import {
	addAbortListener,
	createLiveSessionLifecycle,
	createLiveTurnTelemetry,
	createLiveVideoSubscription,
} from "./live-session-lifecycle";

const GEMINI_VOICES = ["Puck", "Kore", "Charon", "Fenrir", "Leda", "Orus", "Aoede"];

/** Gemini Live expects 16 kHz mono PCM on the input stream. */
const GEMINI_INPUT_SAMPLE_RATE = 16_000;

function protocolError(error: unknown, code: string) {
	return sharedProtocolError(error, code, "google");
}

export function negotiateGeminiLiveSession(model: string) {
	return negotiateProviderCapabilities(
		{ provider: "google", id: model, api: "google-live" },
		{
			realtimeAudio: true,
			realtimeVideo: true,
			toolCalls: true,
			preferredTransports: ["websocket"],
			allowAdapters: false,
		},
	);
}

/**
 * Non-blocking function calls let Keating keep talking while a tool renders,
 * instead of going silent mid-lesson. Only the 2.5 Live models support it —
 * 3.1 Live is synchronous-only, and sending the flag there is an error.
 */
export function supportsNonBlockingTools(model: string): boolean {
	return /gemini-2\.5-flash-live/i.test(model);
}

/** Map Keating's provider-neutral tool descriptors onto Gemini declarations. */
export function buildGeminiToolConfig(
	tools: LiveSpeechTool[],
	model: string,
): Record<string, unknown>[] | undefined {
	if (tools.length === 0) return undefined;
	const nonBlocking = supportsNonBlockingTools(model);
	return [{
		functionDeclarations: tools.map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
			...(nonBlocking ? { behavior: "NON_BLOCKING" } : {}),
		})),
	}];
}

/**
 * Gemini's tool result envelope. `id` must echo the call it answers.
 *
 * `scheduling` is a sibling of `response`, not a member of it, and the response
 * body uses the reserved `output` / `error` keys so failures are recognised as
 * failures rather than folded in as ordinary tool output.
 */
export function geminiFunctionResponse(
	id: string,
	name: string,
	response: unknown,
	model: string,
	options: { failed?: boolean } = {},
): Record<string, unknown> {
	return {
		id,
		name,
		response: options.failed ? { error: response } : { output: response },
		// WHEN_IDLE lets the model finish its current sentence before folding the
		// result in, which reads far better than cutting itself off. Ignored by
		// the server unless the declaration was NON_BLOCKING.
		...(supportsNonBlockingTools(model) ? { scheduling: "WHEN_IDLE" } : {}),
	};
}

/** Replay a prior chat turn so a voice session continues the same conversation. */
export function geminiHistoryTurn(turn: LiveHistoryTurn): Record<string, unknown> {
	return {
		role: turn.role === "assistant" ? "model" : "user",
		parts: [{ text: turn.text }],
	};
}

/** A typed learner turn, completed so the model answers it. */
export function geminiTextTurn(text: string): Record<string, unknown> {
	return { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true };
}

function contentParts(message: any): any[] {
	return Array.isArray(message?.serverContent?.modelTurn?.parts)
		? message.serverContent.modelTurn.parts
		: [];
}

async function synthesize(request: SpeechSynthesisRequest): Promise<SpeechSynthesisResult> {
	const { utterance, settings, getApiKey, signal } = request;
	const apiKey = await getApiKey("google");
	if (!apiKey) {
		throw new Error("No Google API key configured. Sign in to Google in Settings → Providers & Models.");
	}

	const { GoogleGenAI, Modality, ThinkingLevel } = await import("@google/genai");
	const ai = new GoogleGenAI({ apiKey });

	let session: { sendRealtimeInput: (params: { text: string }) => void; close: () => void } | null = null;
	let done = false;
	let audioChunks = 0;
	let playedChunks = 0;
	let transcript = "";
	let detachAbort = () => {};

	const finish = (resolve: (value: SpeechSynthesisResult) => void) => {
		if (done) return;
		done = true;
		detachAbort();
		session?.close();
		resolve({ audioChunks, playedChunks, transcript: transcript.trim() });
	};

	return await new Promise<SpeechSynthesisResult>((resolve, reject) => {
		const timeout: ReturnType<typeof setTimeout> = setTimeout(() => {
			if (done) return;
			done = true;
			detachAbort();
			session?.close();
			reject(new Error("Gemini Live speech timed out."));
		}, 30_000);

		const abort = () => {
			if (done) return;
			done = true;
			clearTimeout(timeout);
			session?.close();
			reject(new Error("Gemini Live speech aborted."));
		};

		if (signal?.aborted) {
			abort();
			return;
		}
		detachAbort = addAbortListener(signal, abort);

		withApiRetry(() => ai.live
			.connect({
				model: settings.model || GEMINI_LIVE_SPEECH_MODEL,
				callbacks: {
					onmessage: (message: any) => {
						if (done || signal?.aborted) return;
						for (const part of contentParts(message)) {
							const data = part.inlineData?.data;
							if (typeof data === "string" && data.length > 0) {
								audioChunks += 1;
								if (schedulePcmAudio(data, undefined, { signal })) playedChunks += 1;
							}
							if (typeof part.text === "string") transcript += part.text;
						}

						const outputText = message?.serverContent?.outputTranscription?.text;
						if (typeof outputText === "string") transcript += outputText;

						if (message?.serverContent?.turnComplete || message?.serverContent?.generationComplete) {
							clearTimeout(timeout);
							finish(resolve);
						}
					},
					onerror: (event: ErrorEvent) => {
						if (done) return;
						done = true;
						clearTimeout(timeout);
						detachAbort();
						reject(new Error(event.message || "Gemini Live speech failed."));
					},
					onclose: () => {
						if (done) return;
						clearTimeout(timeout);
						finish(resolve);
					},
				},
				config: {
					responseModalities: [Modality.AUDIO],
					outputAudioTranscription: {},
					speechConfig: {
						voiceConfig: {
							prebuiltVoiceConfig: { voiceName: utterance.voice },
						},
					},
					systemInstruction:
						"You are Keating's voice layer. Speak the provided learner-facing line only. Keep it natural, concise, and conversational. Do not add extra teaching content.",
					thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
				},
			}), { signal })
			.then((liveSession) => {
				if (done) {
					liveSession.close();
					return;
				}
				session = liveSession;
				session.sendRealtimeInput({
					text: `${voiceTagLine(utterance)}\n\nSpeak this line exactly, preserving the teaching intent.`,
				});
			})
			.catch((error) => {
				if (done) return;
				done = true;
				clearTimeout(timeout);
				detachAbort();
				reject(error);
			});
	});
}

async function startLiveSession(
	request: LiveSpeechRequest,
	observer?: RealtimeTelemetryObserver,
): Promise<LiveSpeechSession> {
	const {
		settings, getApiKey, signal, instructions, tools, history, video,
		onToolCall, onState, onUserTranscript, onAssistantTranscript, onError,
	} = request;

	const model = settings.model || GEMINI_LIVE_SPEECH_MODEL;
	const telemetry = createRealtimeTelemetry(observer);
	const canonical = createRealtimeCanonicalBridge(request.onConversationEvent, request.conversationIds);
	const setupStartedAt = telemetry.start();
	telemetry.emit("connection.setup.started", { provider: "google", model, transport: "websocket" });

	const capability = negotiateGeminiLiveSession(model);
	if (capability.realtimeAudio !== "native" || capability.transport !== "websocket" || capability.toolCalls !== "native") {
		telemetry.emit("session.error", { provider: "google", errorCode: "capability_mismatch" });
		telemetry.emit("session.completed", { provider: "google", outcome: "error" });
		throw new Error(`Gemini Live model ${model} cannot satisfy duplex audio and native tool-call requirements.`);
	}

	// Gemini has a real video lane, so frames go straight in at full tier.
	// Capability is decided once; whether frames are actually flowing follows the
	// learner's camera button and can change at any point in the conversation.
	const visionCapable = capability.realtimeVideo === "native";
	const initialVideo = visionCapable ? video ?? null : null;
	canonical.emit("run.started", { mode: initialVideo ? "multimodal" : "voice" });

	const apiKey = await getApiKey("google");
	if (!apiKey) {
		const error = new Error("No Google API key configured. Sign in to Google in Settings → Providers & Models.");
		telemetry.emit("session.error", { provider: "google", errorCode: "missing_api_key" });
		telemetry.emit("session.completed", { provider: "google", outcome: "error" });
		canonical.emit("error", { error: protocolError(error, "missing_api_key"), fatal: true });
		canonical.emit("run.completed", { reason: "error" });
		throw error;
	}

	const { GoogleGenAI, Modality, MediaResolution } = await import("@google/genai");
	const ai = new GoogleGenAI({ apiKey });

	const turnTelemetry = createLiveTurnTelemetry({
		provider: "google",
		transport: "websocket",
		telemetry,
		setupStartedAt,
	});
	let framesSent = 0;

	let session: {
		sendRealtimeInput: (params: any) => void;
		sendClientContent: (params: any) => void;
		sendToolResponse: (params: any) => void;
		close: () => void;
	} | null = null;
	let capture: Awaited<ReturnType<typeof startPcmCapture>> | null = null;
	let videoSubscription: ReturnType<typeof createLiveVideoSubscription> | null = null;
	let muted = false;

	const lifecycle = createLiveSessionLifecycle({
		signal,
		onState,
		onAbort: (beforeStart) => {
			canonical.emit("conversation.interrupted", {
				by: "host",
				reason: beforeStart ? "abort signal before start" : "abort signal",
			});
			telemetry.emit("speech.interrupted", { provider: "google", reason: "abort", turn: turnTelemetry.turn });
		},
		onComplete: (reason) => {
			canonical.emit("run.completed", { reason });
			telemetry.emit("session.completed", { provider: "google", outcome: reason });
		},
	});
	lifecycle.addCleanup(() => {
		videoSubscription?.stop();
		capture?.stop();
		capture = null;
		try { session?.close(); } catch {}
	});

	// "listening" only once the microphone is capturing.
	const markListening = () => lifecycle.setState(capture ? "listening" : "connecting");

	if (!lifecycle.start()) {
		throw new Error("Gemini Live aborted before start.");
	}
	// Leaving while a step is pending runs cleanup before the step has anything to
	// release, so what it hands back has to be released here.
	const leftWhilePending = () => {
		if (lifecycle.state !== "closed") return;
		capture?.stop();
		capture = null;
		try { session?.close(); } catch {}
		throw new DOMException("Gemini Live was cancelled.", "AbortError");
	};

	const handleToolCall = (functionCalls: any[]) => {
		for (const functionCall of functionCalls) {
			if (typeof functionCall?.name !== "string") continue;
			const callId = typeof functionCall.id === "string" ? functionCall.id : functionCall.name;
			void runLiveToolCall({
				call: { callId, name: functionCall.name, arguments: parseToolArguments(functionCall.args) },
				provider: "google",
				canonical,
				telemetry,
				execute: async (pending) => {
					if (!onToolCall) throw new Error(`No handler is available for tool ${pending.name}.`);
					return await onToolCall(pending);
				},
				respond: (id, output) => {
					session?.sendToolResponse({
						functionResponses: [geminiFunctionResponse(id, functionCall.name, output, model)],
					});
				},
				respondError: (id, message) => {
					session?.sendToolResponse({
						functionResponses: [geminiFunctionResponse(id, functionCall.name, message, model, { failed: true })],
					});
				},
			});
		}
	};

	try {
		session = await withApiRetry(() => ai.live.connect({
			model,
			callbacks: {
				onmessage: (message: any) => {
					// Barge-in: the server cancels generation when the learner
					// speaks over the model. Queued PCM must be dropped too, or
					// the learner keeps hearing the sentence they interrupted.
					if (message?.serverContent?.interrupted) {
						stopScheduledAudio();
						canonical.emit("conversation.interrupted", { by: "user", reason: "barge-in" });
						telemetry.emit("speech.interrupted", { provider: "google", reason: "barge-in", turn: turnTelemetry.turn });
						markListening();
					}

					if (Array.isArray(message?.toolCall?.functionCalls)) {
						handleToolCall(message.toolCall.functionCalls);
					}

					for (const part of contentParts(message)) {
						const data = part.inlineData?.data;
						if (typeof data === "string" && data.length > 0) {
							turnTelemetry.observeFirstAudio();
							// Speaking is claimed only when the audio can actually be heard; a
							// suspended context queues it and raises "tap to enable sound".
							if (schedulePcmAudio(data)) lifecycle.setState("speaking");
							canonical.emit("audio.delta", {
								streamId: "assistant-audio",
								role: "assistant",
								encoding: "pcm16",
								sampleRate: 24_000,
								data,
							});
						}
						if (typeof part.text === "string") {
							onAssistantTranscript?.(part.text, false);
							canonical.emit("transcript.delta", {
								transcriptId: "assistant-transcript",
								role: "assistant",
								delta: part.text,
								final: false,
							});
						}
					}

					const outputText = message?.serverContent?.outputTranscription?.text;
					if (typeof outputText === "string") {
						onAssistantTranscript?.(outputText, false);
						canonical.emit("transcript.delta", {
							transcriptId: "assistant-transcript",
							role: "assistant",
							delta: outputText,
							final: false,
						});
					}

					const inputText = message?.serverContent?.inputTranscription?.text;
					if (typeof inputText === "string") {
						turnTelemetry.startTurn();
						onUserTranscript?.(inputText, false);
						canonical.emit("transcript.delta", {
							transcriptId: "user-transcript",
							role: "user",
							delta: inputText,
							final: false,
						});
					}

					if (message?.serverContent?.turnComplete) {
						onAssistantTranscript?.("", true);
						canonical.emit("transcript.delta", {
							transcriptId: "assistant-transcript",
							role: "assistant",
							delta: "",
							final: true,
						});
						turnTelemetry.completeTurn();
						markListening();
					}
				},
				onerror: (event: ErrorEvent) => {
					const error = new Error(event.message || "Gemini Live failed.");
					onError?.(error);
					canonical.emit("error", { error: protocolError(error, "provider_error"), fatal: false });
					telemetry.emit("session.error", { provider: "google", errorCode: "provider_error" });
				},
				onclose: () => lifecycle.close(),
			},
			config: {
				responseModalities: [Modality.AUDIO],
				outputAudioTranscription: {},
				inputAudioTranscription: {},
				speechConfig: {
					voiceConfig: { prebuiltVoiceConfig: { voiceName: settings.voiceName || GEMINI_VOICES[0] } },
				},
				// Frames are already downscaled client-side; low resolution keeps
				// the token cost of continuous vision manageable.
				...(visionCapable ? { mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW } : {}),
				...(buildGeminiToolConfig(tools ?? [], model) ? { tools: buildGeminiToolConfig(tools ?? [], model) } : {}),
				systemInstruction: [
					instructions || "You are Keating, a warm Socratic tutor on a live voice call with a learner. Keep replies concise.",
					LIVE_VOICE_DIRECTION,
				].join("\n\n"),
			},
		}), { signal });
	} catch (error) {
		telemetry.emit("connection.setup.completed", {
			provider: "google", model, transport: "websocket", outcome: "failed",
		}, telemetry.durationSince(setupStartedAt));
		telemetry.emit("session.error", { provider: "google", errorCode: "session_setup_failed" });
		canonical.emit("error", { error: protocolError(error, "session_setup_failed"), fatal: true });
		lifecycle.close("error");
		throw error;
	}

	leftWhilePending();

	// Replay prior chat turns so the voice session continues the conversation
	// rather than reintroducing itself.
	const seedTurns = (history ?? []).filter((entry) => entry.text.trim());
	if (seedTurns.length > 0) {
		try {
			session.sendClientContent({ turns: seedTurns.map(geminiHistoryTurn), turnComplete: false });
		} catch (error) {
			console.warn("[keating:gemini-live] history seed failed", error);
		}
	}

	try {
		capture = await startPcmCapture({
			sampleRate: GEMINI_INPUT_SAMPLE_RATE,
			onChunk: (base64) => {
				if (!session || lifecycle.state === "closed" || muted) return;
				try {
					session.sendRealtimeInput({
						audio: { data: base64, mimeType: `audio/pcm;rate=${GEMINI_INPUT_SAMPLE_RATE}` },
					});
				} catch {
					// A closed socket surfaces on the next message callback.
				}
			},
		});
	} catch (error) {
		telemetry.emit("session.error", { provider: "google", errorCode: "microphone_unavailable" });
		canonical.emit("error", { error: protocolError(error, "microphone_unavailable"), fatal: true });
		lifecycle.close("error");
		throw error;
	}
	leftWhilePending();

	const sendFrame = (frame: CapturedFrame) => {
		if (!session || lifecycle.state === "closed") return;
		try {
			session.sendRealtimeInput({ video: { data: frame.data, mimeType: frame.mimeType } });
			framesSent += 1;
		} catch {
			// Same as audio: a dead socket reports through the callbacks.
		}
	};

	videoSubscription = createLiveVideoSubscription({
		capable: visionCapable,
		initial: initialVideo,
		onFrame: sendFrame,
	});
	videoSubscription.setReady();

	lifecycle.setState("listening");
	telemetry.emit("connection.setup.completed", {
		provider: "google", model, transport: "websocket", outcome: "success",
	}, telemetry.durationSince(setupStartedAt));

	return {
		get state() {
			return lifecycle.state;
		},
		get framesSent() {
			return framesSent;
		},
		get videoRoute() {
			return videoSubscription?.active ? "native" as const : "none" as const;
		},
		videoCapable: visionCapable,
		imageCapable: false,
		get inputStream() {
			return capture?.stream ?? null;
		},
		setMicrophoneMuted(next: boolean) {
			muted = next;
			// Belt and braces: the flag stops chunks reaching the socket, and
			// disabling the track means the worklet only ever sees silence.
			capture?.stream.getAudioTracks().forEach((track) => { track.enabled = !next; });
		},
		setVideo(next) {
			videoSubscription?.attach(next);
		},
		async sendText(text: string) {
			const said = text.trim();
			if (!said) return;
			if (!session || lifecycle.state === "closed") throw new Error("The Gemini Live session is closed.");
			session.sendClientContent(geminiTextTurn(said));
		},
		async stop() {
			lifecycle.close("cancelled");
		},
	};
}

const geminiLiveProviderDefinition: Omit<SpeechProvider, "startLiveSession"> = {
	id: "gemini-live",
	label: "Gemini Live",
	kind: "duplex",
	status: "stable",
	description: "Google Gemini Live bidirectional voice and video. Native live video, tool calls, and expressive prebuilt voices.",
	models: MODEL_CHOICES.googleSpeech,
	voices: GEMINI_VOICES,
	needsApiKey: "google",
	synthesize,
};

export function createGeminiLiveProvider(observer?: RealtimeTelemetryObserver): SpeechProvider {
	return {
		...geminiLiveProviderDefinition,
		startLiveSession: (request) => startLiveSession(request, observer),
	};
}

export const geminiLiveProvider: SpeechProvider = createGeminiLiveProvider();
