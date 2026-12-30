import { DEFAULT_MODELS } from "@keating/runtime-config";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { createLocalSetting } from "./local-setting";
import { isLiveProviderId, liveSpeechModelsFor } from "./live-models";
import type { ConversationEvent } from "./protocol";
import type { VideoCaptureHandle, VideoSource } from "./video-capture";
import { speechOutputNode } from "./live-output-level";
import {
	resolveRealtimeTier,
	type ProviderModelDescriptor,
	type RealtimeTierDescriptor,
} from "./providers";

export const KEATING_VOICE_TOOL_NAME = "keating_voice";
export const GEMINI_LIVE_SPEECH_MODEL = DEFAULT_MODELS.speech.liveGoogle;
export const TAVUS_KEATINGBOT_MODEL = "keatingbot";
export const DEFAULT_SPEECH_VOICE = "Kore";
const SPEECH_SETTINGS_KEY = "keating:web:speech";
export const RECEIVE_SAMPLE_RATE = 24_000;

const VOICE_TAGS = new Set([
	"explain",
	"question",
	"verify",
	"redirect",
	"encourage",
	"pause",
	"recap",
]);

export type SpeechProviderId =
	| "tavus"
	| "gemini-live"
	| "openai-tts"
	| "openai-realtime"
	| "gpt-live"
	| "supertonic-3"
	| string; // allows "custom:<id>"

export interface CustomSpeechModel {
	id: string;            // stable client id; storage key is `custom:${id}`
	label: string;         // shown in dropdown
	baseUrl: string;       // for OpenAI-compatible TTS endpoints
	model: string;         // model id passed in request body
	voice: string;         // default voice
	providerKey: string;   // which providerKeys entry to use ("openai", custom name)
	apiPath?: string;      // default "/v1/audio/speech"
}

export interface WebSpeechSettings {
	enabled: boolean;
	/** Ordinary chat replies use device speech or the selected provider. Live keeps its own provider. */
	replyMode?: "device" | "provider";
	/** Active provider. Defaults to "gemini-live" for back-compat. */
	providerId: SpeechProviderId;
	/** Active model for the chosen provider. */
	model: string;
	/** Active voice for the chosen provider. */
	voiceName: string;
	/** User-defined OpenAI-compatible TTS endpoints. */
	customModels: CustomSpeechModel[];
	/** When true, Realtime providers may capture mic input. */
	microphoneEnabled: boolean;
	/** When true, live sessions may capture camera or screen frames. */
	videoEnabled: boolean;
	/** Where live-session frames come from. */
	videoSource: VideoSource;
	/** Milliseconds between sampled frames; floored to 1 fps by the capture layer. */
	frameIntervalMs: number;
	/** Reasoning budget for Realtime reasoning models. */
	reasoningEffort: "minimal" | "low" | "medium" | "high" | "xhigh";
}

export interface VoiceUtterance {
	text: string;
	voice: string;
	tags: string[];
	pace: string;
	affect: string;
}

export const DEFAULT_WEB_SPEECH_SETTINGS: WebSpeechSettings = {
	enabled: false,
	providerId: "tavus",
	model: TAVUS_KEATINGBOT_MODEL,
	voiceName: DEFAULT_SPEECH_VOICE,
	customModels: [],
	microphoneEnabled: false,
	videoEnabled: false,
	videoSource: "camera",
	frameIntervalMs: 1000,
	reasoningEffort: "medium",
};

const speechSetting = createLocalSetting<WebSpeechSettings>({
	key: SPEECH_SETTINGS_KEY,
	event: "keating:web:speech-changed",
	normalize: (raw) => {
		try {
			const parsed = typeof raw === "string"
				? raw.length > 0 ? JSON.parse(raw) as Partial<WebSpeechSettings> : null
				: raw && typeof raw === "object" && !Array.isArray(raw)
					? raw as Partial<WebSpeechSettings>
					: null;
			if (!parsed) return DEFAULT_WEB_SPEECH_SETTINGS;
			const customModels = Array.isArray(parsed.customModels)
				? parsed.customModels.filter(
						(m): m is CustomSpeechModel =>
							!!m && typeof m.id === "string" && typeof m.baseUrl === "string" && typeof m.model === "string",
					)
				: [];
			return {
				enabled: parsed.enabled === true,
				...(parsed.replyMode === "device" || parsed.replyMode === "provider" ? { replyMode: parsed.replyMode } : {}),
				providerId: cleanString(parsed.providerId) || DEFAULT_WEB_SPEECH_SETTINGS.providerId,
				model: cleanString(parsed.model) || DEFAULT_WEB_SPEECH_SETTINGS.model,
				voiceName: cleanString(parsed.voiceName) || DEFAULT_WEB_SPEECH_SETTINGS.voiceName,
				customModels,
				microphoneEnabled: parsed.microphoneEnabled === true,
				videoEnabled: parsed.videoEnabled === true,
				videoSource: parsed.videoSource === "screen" ? "screen" : "camera",
				frameIntervalMs: Number.isFinite(parsed.frameIntervalMs) && (parsed.frameIntervalMs ?? 0) > 0
					? Math.floor(parsed.frameIntervalMs as number)
					: DEFAULT_WEB_SPEECH_SETTINGS.frameIntervalMs,
				reasoningEffort: ["minimal", "low", "medium", "high", "xhigh"].includes(parsed.reasoningEffort ?? "")
					? parsed.reasoningEffort as WebSpeechSettings["reasoningEffort"]
					: DEFAULT_WEB_SPEECH_SETTINGS.reasoningEffort,
			};
		} catch {
			return DEFAULT_WEB_SPEECH_SETTINGS;
		}
	},
});

function cleanString(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function cleanTags(value: unknown): string[] {
	const rawTags = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	const tags = rawTags
		.map((tag) => cleanString(tag).toLowerCase())
		.filter((tag) => VOICE_TAGS.has(tag));
	return Array.from(new Set(tags));
}

export function normalizeVoiceUtterance(input: Record<string, unknown>, settings: WebSpeechSettings): VoiceUtterance {
	const text = cleanString(input.text);
	if (!text) throw new Error("keating_voice requires non-empty text.");

	return {
		text,
		voice: cleanString(input.voice) || settings.voiceName,
		tags: cleanTags(input.tags ?? input.tag),
		pace: cleanString(input.pace) || "conversational",
		affect: cleanString(input.affect) || "warm",
	};
}

export function voiceTagLine(utterance: VoiceUtterance): string {
	const tags = utterance.tags.length ? utterance.tags.join(",") : "none";
	return `[voice voice=${utterance.voice} tags=${tags} pace=${utterance.pace} affect=${utterance.affect}] ${utterance.text}`;
}

export function loadWebSpeechSettings(): WebSpeechSettings {
	return speechSetting.load();
}

export function saveWebSpeechSettings(settings: WebSpeechSettings): void {
	speechSetting.save(settings);
}

export function subscribeWebSpeechSettings(callback: (settings: WebSpeechSettings) => void): () => void {
	return speechSetting.subscribe(callback);
}

export type SpeechCredentialProvider = "openai" | "google";

export interface SpeechCredential {
	provider: SpeechCredentialProvider;
	apiKey: string;
}

/**
 * Pick the credential used for speech input (STT / realtime). Prefers a genuine
 * OpenAI key, then Google/Gemini. The OpenAI check uses the "openai" provider
 * only — that is the real api.openai.com. A custom-base OpenAI-compatible
 * provider is stored under its own name and is intentionally NOT treated as an
 * OpenAI speech credential, since the transcription/realtime endpoints are
 * OpenAI-specific.
 */
export async function resolveSpeechCredential(
	getApiKey: (provider: string) => Promise<string | undefined>,
): Promise<SpeechCredential | null> {
	const openai = await getApiKey("openai");
	if (openai) return { provider: "openai", apiKey: openai };
	const google = await getApiKey("google");
	if (google) return { provider: "google", apiKey: google };
	return null;
}

const DUPLEX_PROVIDER_IDS = new Set<SpeechProviderId>(["tavus", "gemini-live", "openai-realtime", "gpt-live"]);

export function isDuplexSpeechProvider(id: SpeechProviderId): boolean {
	return DUPLEX_PROVIDER_IDS.has(id);
}

/** True when the provider's embedded call owns camera, microphone, and visual controls. */
export function usesProviderHostedLiveSurface(settings: Pick<WebSpeechSettings, "providerId">): boolean {
	return settings.providerId === "tavus";
}

/**
 * Decide whether the prompt mic button should open a live bidirectional session
 * or do one-shot speech-to-text. Duplex only when speech is enabled and the
 * active provider is a duplex provider (OpenAI Realtime / Gemini Live).
 */
export function speechInputMode(settings: WebSpeechSettings): "duplex" | "stt" {
	return settings.enabled && settings.microphoneEnabled && isDuplexSpeechProvider(settings.providerId) ? "duplex" : "stt";
}

/** Which LLM provider backs a speech provider, for capability lookup. */
export function speechProviderModel(settings: WebSpeechSettings): ProviderModelDescriptor | null {
	if (settings.providerId === "gpt-live") return { provider: "notorganic", id: settings.model, api: "gpt-live" };
	if (settings.providerId === "tavus") return { provider: "tavus", id: settings.model, api: "tavus-cvi" };
	if (settings.providerId === "openai-realtime") return { provider: "openai", id: settings.model, api: "openai-realtime" };
	if (settings.providerId === "gemini-live") return { provider: "google", id: settings.model, api: "google-live" };
	return null;
}

/**
 * The realtime tier the current speech settings can actually be driven at.
 * Non-duplex providers (plain TTS, custom endpoints) are tier 0 by definition.
 */
export function resolveSpeechRealtimeTier(settings: WebSpeechSettings): RealtimeTierDescriptor {
	const model = speechProviderModel(settings);
	if (!model) {
		return {
			tier: 0,
			label: "Half duplex (push to talk)",
			video: false,
			image: false,
			videoRoute: "none",
			capReason: "This provider only synthesizes speech; it cannot hold a live session.",
		};
	}
	return resolveRealtimeTier(model);
}

let audioContext: AudioContext | null = null;
let scheduledUntil = 0;
let playbackGeneration = 0;
/** Sources queued but not yet finished, so barge-in can cut them off. */
const scheduledSources = new Set<AudioBufferSourceNode>();

export interface SpeechPlaybackOptions {
	signal?: AbortSignal;
}

/**
 * Why Keating's voice cannot currently be heard.
 *
 * Browsers refuse to start audio that was not unlocked by a click, and a
 * running tab can lose that permission again (a locked phone, a switched
 * output device). Nothing in the page can override that, but the page can say
 * so: while any output is blocked the live surface must offer "Tap to enable
 * sound" rather than claim that Keating is speaking.
 */
export interface SpeechOutputState {
	blocked: boolean;
	/** "suspended" is the Web Audio context; "autoplay" is a media element whose play() was refused. */
	reason: "suspended" | "autoplay" | null;
}

const AUDIO_CONTEXT_BLOCKER = "audio-context";
const outputBlockers = new Map<string, { reason: "suspended" | "autoplay"; retry: () => unknown }>();
const outputListeners = new Set<() => void>();
const OPEN_OUTPUT: SpeechOutputState = { blocked: false, reason: null };
let outputState: SpeechOutputState = OPEN_OUTPUT;

function publishOutputState(): void {
	const first = outputBlockers.values().next().value;
	if (!first) {
		if (!outputState.blocked) return;
		outputState = OPEN_OUTPUT;
	} else {
		if (outputState.blocked && outputState.reason === first.reason) return;
		outputState = { blocked: true, reason: first.reason };
	}
	for (const listener of outputListeners) listener();
}

/** A stable snapshot, safe to hand to `useSyncExternalStore`. */
export function getSpeechOutputState(): SpeechOutputState {
	return outputState;
}

export function subscribeSpeechOutput(listener: () => void): () => void {
	outputListeners.add(listener);
	return () => { outputListeners.delete(listener); };
}

/** Record that `key` cannot be heard until `retry` runs inside a user gesture. */
export function blockSpeechOutput(key: string, reason: "suspended" | "autoplay", retry: () => unknown): void {
	outputBlockers.set(key, { reason, retry });
	publishOutputState();
}

export function releaseSpeechOutput(key: string): void {
	// Also disowns a play() still pending for this key, so a session that has
	// ended cannot raise its block against the next one.
	playAttempts.delete(key);
	clearSpeechBlock(key);
}

const playAttempts = new Map<string, symbol>();

function clearSpeechBlock(key: string): void {
	if (outputBlockers.delete(key)) publishOutputState();
}

/**
 * Retry every blocked output. Call this synchronously from a click handler:
 * `resume()` and `play()` are only honoured while the gesture is still active.
 */
export async function enableSpeechOutput(): Promise<boolean> {
	const pending: unknown[] = [];
	for (const blocker of [...outputBlockers.values()]) {
		try { pending.push(blocker.retry()); } catch { /* still blocked; reported below */ }
	}
	await Promise.allSettled(pending);
	syncAudioContextBlocker();
	return !outputState.blocked;
}

function syncAudioContextBlocker(): void {
	if (audioContext?.state === "running") releaseSpeechOutput(AUDIO_CONTEXT_BLOCKER);
}

/**
 * Play a media element that carries a remote track, and say so if the browser
 * refuses. WebRTC audio arrives long after the click that started the call, so
 * Safari and Firefox treat its play() as unsolicited. A refused play() used to
 * be swallowed, leaving a live session that looked healthy and was mute.
 */
export async function playSpeechElement(key: string, element: HTMLMediaElement): Promise<boolean> {
	element.muted = false;
	if (element.volume === 0) element.volume = 1;
	const attempt = Symbol(key);
	playAttempts.set(key, attempt);
	try {
		await element.play();
		if (playAttempts.get(key) !== attempt) return false;
		clearSpeechBlock(key);
		return !element.paused;
	} catch (error) {
		if (playAttempts.get(key) !== attempt) return false;
		// A new srcObject interrupts the previous play(); that is not a refusal.
		if (error instanceof DOMException && error.name === "AbortError") return false;
		blockSpeechOutput(key, "autoplay", () => playSpeechElement(key, element));
		return false;
	}
}

let playbackChunks = 0;
let playbackPeak = 0;

/** What actually reached the Web Audio destination, for diagnostics and tests. */
export function getSpeechPlaybackStats(): { chunks: number; peak: number } {
	return { chunks: playbackChunks, peak: playbackPeak };
}

export function getAudioContext(): AudioContext | null {
	if (typeof window === "undefined") return null;
	const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
	if (!AudioContextCtor) return null;
	if (!audioContext) {
		audioContext = new AudioContextCtor();
		if (typeof audioContext.addEventListener === "function") {
			audioContext.addEventListener("statechange", syncAudioContextBlocker);
		}
	}
	return audioContext;
}

/**
 * Drop the shared audio context and every pending block, so the next playback
 * starts from a context created under whatever gesture is current. Tests rely
 * on this; so can anything that must recover from a context the browser closed.
 */
export function resetSpeechAudio(): void {
	for (const source of scheduledSources) { try { source.stop(); } catch { /* already stopped */ } }
	scheduledSources.clear();
	scheduledUntil = 0;
	playbackChunks = 0;
	playbackPeak = 0;
	if (audioContext) {
		if (typeof audioContext.removeEventListener === "function") audioContext.removeEventListener("statechange", syncAudioContextBlocker);
		void Promise.resolve(audioContext.close?.()).catch(() => {});
	}
	audioContext = null;
	outputBlockers.clear();
	playAttempts.clear();
	publishOutputState();
}

/**
 * Unlock Web Audio from a click. Never hangs: without a user gesture Chrome
 * leaves `resume()` pending forever, and an awaiting caller would then never
 * open its session. Resolves true only when the context is actually running.
 */
export async function primeSpeechAudio(): Promise<boolean> {
	const context = getAudioContext();
	if (!context) return false;
	if (context.state !== "running") {
		await Promise.race([
			context.resume().catch(() => {}),
			new Promise<void>((resolve) => setTimeout(resolve, 300)),
		]);
	}
	syncAudioContextBlocker();
	return context.state === "running";
}

/**
 * Queued audio on a context that is not running is silent. It will play once
 * the context resumes, so keep it, but make the block visible and stop
 * callers from claiming speech.
 */
function guardRunningContext(context: AudioContext): boolean {
	if (context.state === "running") return true;
	blockSpeechOutput(AUDIO_CONTEXT_BLOCKER, "suspended", () => context.resume());
	void Promise.resolve(context.resume()).catch(() => {});
	return false;
}

function decodeBase64Pcm(base64: string): Int16Array {
	const binary = window.atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return new Int16Array(bytes.buffer);
}

export function schedulePcmAudio(base64: string, sampleRate = RECEIVE_SAMPLE_RATE, options: SpeechPlaybackOptions = {}): boolean {
	if (options.signal?.aborted) return false;
	const context = getAudioContext();
	if (!context) return false;

	const pcm = decodeBase64Pcm(base64);
	if (pcm.length === 0) return false;

	const buffer = context.createBuffer(1, pcm.length, sampleRate);
	const channel = buffer.getChannelData(0);
	let peak = 0;
	for (let i = 0; i < pcm.length; i += 1) {
		const sample = pcm[i] / 32768;
		channel[i] = sample;
		const magnitude = Math.abs(sample);
		if (magnitude > peak) peak = magnitude;
	}
	playbackChunks += 1;
	if (peak > playbackPeak) playbackPeak = peak;

	const source = context.createBufferSource();
	source.buffer = buffer;
	// Through the output tap, so the live stage can move the bot's mouth with the voice.
	source.connect(speechOutputNode(context));
	const startAt = Math.max(context.currentTime + 0.03, scheduledUntil);
	source.start(startAt);
	scheduledUntil = startAt + buffer.duration;
	trackScheduledSource(source, options.signal);
	return guardRunningContext(context);
}

function trackScheduledSource(source: AudioBufferSourceNode, signal?: AbortSignal): void {
	scheduledSources.add(source);
	const stop = () => { try { source.stop(); } catch {} };
	source.addEventListener("ended", () => {
		scheduledSources.delete(source);
		signal?.removeEventListener("abort", stop);
		source.disconnect();
		if (!scheduledSources.size) scheduledUntil = audioContext?.currentTime ?? 0;
	}, { once: true });
	signal?.addEventListener("abort", stop, { once: true });
}

/** Call after synthesis has queued its last chunk; resolves on actual source endings. */
export function waitForSpeechPlayback(signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.reject(new DOMException("Audio playback canceled.", "AbortError"));
	const generation = playbackGeneration;
	const pending = new Set(scheduledSources);
	if (!pending.size) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const listeners = new Map<AudioBufferSourceNode, () => void>();
		const cleanup = () => {
			for (const [source, listener] of listeners) source.removeEventListener("ended", listener);
			signal?.removeEventListener("abort", abort);
		};
		const abort = () => { cleanup(); reject(new DOMException("Audio playback canceled.", "AbortError")); };
		for (const source of pending) {
			const ended = () => {
				if (signal?.aborted || generation !== playbackGeneration) { abort(); return; }
				pending.delete(source);
				if (!pending.size) { cleanup(); resolve(); }
			};
			listeners.set(source, ended);
			source.addEventListener("ended", ended, { once: true });
		}
		signal?.addEventListener("abort", abort, { once: true });
	});
}

/**
 * Cut off audio that has been queued but not yet played.
 *
 * Providers that stream PCM (rather than delivering a WebRTC track) can have
 * seconds of assistant speech buffered ahead of the speaker. Without this, a
 * learner interrupting would keep hearing the sentence they just cut off.
 */
export function stopScheduledAudio(): void {
	playbackGeneration++;
	for (const source of scheduledSources) {
		try {
			source.stop();
		} catch {
			// Already stopped or never started; either way it is not audible.
		}
	}
	scheduledSources.clear();
	// Nothing is waiting to be heard any more, so nothing is blocked either; the
	// next chunk raises the notice again if the context is still suspended.
	releaseSpeechOutput(AUDIO_CONTEXT_BLOCKER);
	const context = getAudioContext();
	scheduledUntil = context ? context.currentTime : 0;
}

export async function scheduleAudioBlob(blob: Blob, options: SpeechPlaybackOptions = {}): Promise<boolean> {
	if (options.signal?.aborted) return false;
	const context = getAudioContext();
	if (!context) return false;
	const generation = playbackGeneration;
	const arrayBuffer = await blob.arrayBuffer();
	const audioBuffer = await context.decodeAudioData(arrayBuffer.slice(0));
	if (options.signal?.aborted || generation !== playbackGeneration) return false;
	const source = context.createBufferSource();
	source.buffer = audioBuffer;
	source.connect(context.destination);
	const startAt = Math.max(context.currentTime + 0.03, scheduledUntil);
	source.start(startAt);
	scheduledUntil = startAt + audioBuffer.duration;
	trackScheduledSource(source, options.signal);
	return guardRunningContext(context);
}

export function speechErrorMessage(error: unknown, fallback: string): string {
	if (error instanceof Error && error.message.trim()) return error.message.trim();
	if (typeof error === "string" && error.trim()) return error.trim();
	return fallback;
}

export interface SpeechSynthesisResult {
	audioChunks: number;
	playedChunks: number;
	transcript: string;
	warning?: string;
}

export interface SpeechSynthesisRequest {
	utterance: VoiceUtterance;
	settings: WebSpeechSettings;
	customModel?: CustomSpeechModel;
	getApiKey: (provider: string) => Promise<string | undefined>;
	signal?: AbortSignal;
}

export interface SpeechProviderDescriptor {
	id: SpeechProviderId;
	label: string;
	kind: "tts" | "duplex";
	status: "stable" | "preview" | "experimental";
	description: string;
	models: { value: string; label: string }[];
	voices: string[];
	needsApiKey?: string;
}

export type LiveSpeechState = "connecting" | "listening" | "speaking" | "closed";

export interface LiveSpeechTool {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
}

export interface LiveSpeechToolCall {
	callId: string;
	name: string;
	arguments: Record<string, unknown>;
}

export type LiveImageMimeType = "image/jpeg" | "image/png";

/** A bounded still image ready to send through an active live transport. */
export interface LiveImageInput {
	/** Raw base64 without a data-URL prefix. */
	data: string;
	mimeType: LiveImageMimeType;
	filename?: string;
}

/** A prior chat turn, replayed into a live session so voice continues the conversation. */
export interface LiveHistoryTurn {
	role: "user" | "assistant";
	text: string;
}

export interface LiveContextResource {
	title: string;
	kind: string;
	source: "session" | "course";
}

/** A deliberately bounded learner dossier supplied to a provider-hosted session. */
export interface LiveSessionContext {
	sessionId?: string;
	learner: {
		displayName?: string;
		role?: string;
		providedProfile?: string;
		/** Topics with good answers so far, each with what that rests on. */
		answeredWell: string[];
		needsReview: string[];
		recentTopics: string[];
		studyPriorities: string[];
	};
	course?: {
		id: string;
		title: string;
		description?: string;
		outcomes: string[];
		currentLesson?: {
			id: string;
			title: string;
			summary?: string;
			objectives: string[];
			readingExcerpt?: string;
		};
		completedLessons: number;
		totalLessons: number;
	};
	documents: Array<LiveContextResource & { excerpt?: string }>;
	artifacts: Array<LiveContextResource & { excerpt: string }>;
}

export interface LiveSpeechBridge {
	tools: LiveSpeechTool[];
	execute(call: LiveSpeechToolCall, signal?: AbortSignal): Promise<unknown>;
	/**
	 * The real Keating system prompt, so the voice session is the same teacher
	 * as the text session rather than a generic assistant.
	 */
	instructions?: string;
	/** Recent conversation turns, oldest first. */
	history?: LiveHistoryTurn[];
	/** Load the latest learner/course/artifact context immediately before joining. */
	loadContext?: () => Promise<LiveSessionContext>;
}

export function getLiveSpeechBridge(): LiveSpeechBridge | undefined {
	if (typeof window === "undefined") return undefined;
	const detail: { bridge?: LiveSpeechBridge } = {};
	window.dispatchEvent(new CustomEvent("keating:live-speech-bridge", { detail }));
	return detail.bridge;
}

export interface LiveSpeechRequest {
	settings: WebSpeechSettings;
	customModel?: CustomSpeechModel;
	getApiKey: (provider: string) => Promise<string | undefined>;
	signal?: AbortSignal;
	/** Optional persona / system instructions for the live voice agent. */
	instructions?: string;
	/** Prior conversation turns to seed the session with, oldest first. */
	history?: LiveHistoryTurn[];
	/** Bounded Keating context for this learner and lesson. */
	context?: LiveSessionContext;
	/**
	 * An already-running frame source. The caller owns capture so the same
	 * MediaStream can be previewed in the UI; the provider only consumes frames
	 * and routes them however its tier allows.
	 */
	video?: VideoCaptureHandle | null;
	onState?: (state: LiveSpeechState) => void;
	onUserTranscript?: (text: string, final: boolean) => void;
	onAssistantTranscript?: (text: string, final: boolean) => void;
	tools?: LiveSpeechTool[];
	onToolCall?: (call: LiveSpeechToolCall) => Promise<unknown>;
	onError?: (error: Error) => void;
	/** Optional provider-neutral event stream for persistence, replay, and alternate UIs. */
	onConversationEvent?: (event: ConversationEvent) => void;
	/** Stable identifiers supplied by a host that is continuing an existing conversation. */
	conversationIds?: { sessionId?: string; runId?: string };
}

export interface LiveSpeechSession {
	readonly state: LiveSpeechState;
	/** Frames delivered to the model so far, for the live HUD. */
	readonly framesSent?: number;
	/** How live video reached the model in this session, if at all. */
	readonly videoRoute?: "native" | "provider-hosted" | "none";
	/** A provider-owned room rendered by Keating's native Daily media surface. */
	readonly embeddedSurface?: {
		kind: "tavus";
		url: string;
		title: string;
	};
	/**
	 * Deliver provider data-channel events to the live session. Returning a
	 * value sends it back over that same channel (for example a Tavus tool
	 * result after Keating executes the requested capability).
	 */
	handleEmbeddedEvent?(event: unknown): unknown | Promise<unknown>;
	/** True only when the session has a genuine live camera/screen lane. */
	readonly videoCapable?: boolean;
	/** True when the session accepts an explicitly shared still image. */
	readonly imageCapable?: boolean;
	/**
	 * The learner's microphone, for metering.
	 *
	 * Exposed so the UI can show the actual sound of the room rather than a
	 * decorative animation: a learner who cannot tell whether they are being
	 * heard will talk into a dead session indefinitely. Read-only by contract —
	 * the session owns the tracks and stops them itself.
	 */
	readonly inputStream?: MediaStream | null;
	/**
	 * Stop sending the learner's microphone without tearing the session down.
	 * Muting by dropping the connection would lose the conversation, so every
	 * duplex provider gates its own input instead.
	 */
	setMicrophoneMuted?(muted: boolean): void;
	/**
	 * Attach, replace, or drop the frame source mid-session.
	 *
	 * Camera and screen sharing are things a learner turns on halfway through a
	 * sentence ("look at this"), so the session has to accept a new capture
	 * handle without reconnecting. Passing null detaches without stopping the
	 * handle — the caller owns capture and may still be previewing it.
	 */
	setVideo?(video: VideoCaptureHandle | null): void;
	/**
	 * Send one deliberate still image as context for a future model response.
	 * Resolves only after the active transport accepts the image payload.
	 */
	sendImage?(image: LiveImageInput): Promise<void>;
	/**
	 * Say something to the model on the learner's behalf, as text, and let it answer.
	 * Used when the learner acts on the board (taps an answer) instead of speaking.
	 */
	sendText?(text: string): Promise<void>;
	stop(): Promise<void>;
}

export interface SpeechProvider extends SpeechProviderDescriptor {
	synthesize(request: SpeechSynthesisRequest): Promise<SpeechSynthesisResult>;
	/** Opens a long-lived bidirectional voice session (duplex providers only). */
	startLiveSession?(request: LiveSpeechRequest): Promise<LiveSpeechSession>;
}

const providerRegistry = new Map<SpeechProviderId, SpeechProvider>();
let registrationPromise: Promise<void> | null = null;

/**
 * Duplex providers share the curated /live catalog rather than carrying a
 * second, eventually divergent list of Realtime ids. TTS providers retain
 * their own model selection contract.
 */
function withCanonicalDuplexModels<T extends SpeechProviderDescriptor>(provider: T): T {
	if (provider.kind !== "duplex" || !isLiveProviderId(provider.id)) return provider;
	return { ...provider, models: liveSpeechModelsFor(provider.id) } as T;
}

async function ensureProvidersRegistered(): Promise<void> {
	if (registrationPromise) return registrationPromise;
	registrationPromise = (async () => {
		const [tavus, gemini, oaiTts, oaiRealtime, supertonic, gptLive] = await Promise.all([
			import("./speech-providers/tavus-live"),
			import("./speech-providers/gemini-live"),
			import("./speech-providers/openai-tts"),
			import("./speech-providers/openai-realtime"),
			import("./speech-providers/supertonic"),
			import("./speech-providers/gpt-live"),
		]);
		providerRegistry.set("tavus", withCanonicalDuplexModels(tavus.tavusLiveProvider));
		providerRegistry.set("gpt-live", withCanonicalDuplexModels(gptLive.gptLiveProvider));
		providerRegistry.set("gemini-live", withCanonicalDuplexModels(gemini.geminiLiveProvider));
		providerRegistry.set("openai-tts", oaiTts.openAITtsProvider);
		providerRegistry.set("openai-realtime", withCanonicalDuplexModels(oaiRealtime.openAIRealtimeProvider));
		providerRegistry.set("supertonic-3", supertonic.supertonicProvider);
	})();
	return registrationPromise;
}

export async function listSpeechProviders(): Promise<SpeechProviderDescriptor[]> {
	await ensureProvidersRegistered();
	return Array.from(providerRegistry.values()).map(({ synthesize: _ignored, ...info }) => withCanonicalDuplexModels(info));
}

export async function getSpeechProvider(id: SpeechProviderId): Promise<SpeechProvider | null> {
	await ensureProvidersRegistered();
	const provider = providerRegistry.get(id);
	return provider ? withCanonicalDuplexModels(provider) : null;
}

function resolveCustomModel(settings: WebSpeechSettings): CustomSpeechModel | undefined {
	if (!settings.providerId.startsWith("custom:")) return undefined;
	const id = settings.providerId.slice("custom:".length);
	return settings.customModels.find((m) => m.id === id);
}

/** Tavus and GPT Live speak in calls; ordinary chat defaults to the visible device-voice option. */
export function speechReplyMode(settings: WebSpeechSettings): "device" | "provider" {
	if (settings.providerId === "tavus" || settings.providerId === "gpt-live") return "device";
	return settings.replyMode ?? "provider";
}

export function createSpeechTool(
	settings: WebSpeechSettings,
	getApiKey: (provider: string) => Promise<string | undefined>,
): AgentTool {
	const outputSettings: WebSpeechSettings = speechReplyMode(settings) === "device"
		? { ...settings, providerId: "device-speech", model: "device-default", voiceName: "", microphoneEnabled: false, videoEnabled: false }
		: settings;
	return {
		name: KEATING_VOICE_TOOL_NAME,
		label: "Keating Voice",
		description:
			"Speak one short learner-facing utterance through the configured spoken-reply voice (device speech or the selected speech provider). Use for brief questions, recaps, redirects, and encouragement only.",
		parameters: {
			type: "object",
			properties: {
				text: { type: "string", description: "The exact learner-facing sentence or short paragraph to speak." },
				tags: {
					type: "array",
					items: { type: "string", enum: Array.from(VOICE_TAGS) },
					description: "Voice tags such as question, explain, verify, redirect, encourage, pause, or recap.",
				},
				voice: { type: "string", description: "Optional voice name. Defaults to the configured voice." },
				pace: { type: "string", description: "Optional pacing hint." },
				affect: { type: "string", description: "Optional affect hint." },
			},
			required: ["text"],
			additionalProperties: false,
		},
		execute: async (_toolCallId: string, params: Record<string, unknown>, signal?: AbortSignal) => {
			const utterance = normalizeVoiceUtterance(params, outputSettings);
			const line = voiceTagLine(utterance);
			const customModel = resolveCustomModel(outputSettings);

			let provider: SpeechProvider | null;
			if (speechReplyMode(settings) === "device") {
				provider = (await import("./speech-providers/device-speech")).deviceSpeechProvider;
			} else if (customModel) {
				const mod = await import("./speech-providers/custom-tts");
				provider = mod.customTtsProvider;
			} else {
				provider = await getSpeechProvider(outputSettings.providerId);
			}

			if (!provider) {
				return {
					content: [{
						type: "text",
						text: `${line}\n\nSpeech is enabled but no provider matched "${settings.providerId}". Open Settings → Speech to pick one.`,
					}],
					details: {
						provider: settings.providerId,
						status: "missing-provider",
						utterance,
					},
				};
			}

			try {
				const result = await provider.synthesize({
					utterance,
					settings: outputSettings,
					customModel,
					getApiKey,
					signal,
				});
				return {
					content: [{
						type: "text",
						text: `${line}\n\nSpeech played with ${provider.label}${result.warning ? ` (${result.warning})` : ""}. Audio chunks: ${result.audioChunks}.`,
					}],
					details: {
						provider: provider.id,
						label: provider.label,
						kind: provider.kind,
						model: outputSettings.model,
						voiceName: utterance.voice,
						utterance,
						transcript: result.transcript,
						audioChunks: result.audioChunks,
						playedChunks: result.playedChunks,
						warning: result.warning,
					},
				};
			} catch (error) {
				const message = speechErrorMessage(error, `${provider.label} speech failed.`);
				console.warn(`[keating:speech] ${provider.id}/${outputSettings.model} failed: ${message}`);
				return {
					content: [{
						type: "text",
						text: `${line}\n\n${provider.label} voice layer failed: ${message}\nThe main chat response can continue without speech audio.`,
					}],
					details: {
						provider: provider.id,
						label: provider.label,
						model: outputSettings.model,
						voiceName: utterance.voice,
						utterance,
						status: "speech-error",
						error: message,
					},
				};
			}
		},
	} as unknown as AgentTool;
}

declare global {
	interface Window {
		webkitAudioContext?: typeof AudioContext;
	}
}
