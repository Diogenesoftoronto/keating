/**
 * Keating Bot on the live stage, minus the pixels.
 *
 * The call screen shows a character, not a meter, so everything the learner
 * needs to read (whose turn it is, that they are being heard, that something
 * went up on the board) is carried by what the bot is doing. This file decides
 * what the bot is doing. Two renderers consume it: the stop-motion sprites that
 * ship today, and a rigged 3D model described by a manifest. Both draw from the
 * same states, so swapping the artwork never changes behaviour.
 */
import type { LiveBoardKind } from "./live-board";

/** Everything the bot can be doing during a call. Order is the order a call usually passes through them. */
export const LIVE_CHARACTER_STATES = [
	"arriving", "connecting", "idle", "listening", "thinking", "speaking",
	"presenting", "watching", "celebrating", "troubled", "leaving",
] as const;
export type LiveCharacterState = typeof LIVE_CHARACTER_STATES[number];

/** Where the bot is looking. The board sits to the viewer's right on a wide screen and below on a narrow one. */
export type LiveAttention = "learner" | "board" | "shared";

export interface LiveCharacterInputs {
	phase: "connecting" | "live" | "failed" | "ended";
	/** Keating has the floor. */
	speaking: boolean;
	/** The learner's microphone is off. */
	muted: boolean;
	/** A tool is running, so an answer is on its way. */
	working: boolean;
	/** The first moments of a call, while the bot comes in. */
	arriving: boolean;
	/** A card has just gone up on the board. */
	presenting: boolean;
	/** The learner has just got a quick check right. */
	celebrating: boolean;
	/** The learner has just turned on a camera, shared a screen or sent an image. */
	watching: boolean;
	/** A camera or shared screen is on. */
	sharing: boolean;
	/** Something is on the board. */
	boardUp: boolean;
}

export interface LiveCharacterMoment {
	state: LiveCharacterState;
	attention: LiveAttention;
	/** Read after "Keating · " in the stage's status line. */
	label: string;
}

/**
 * One state at a time, most informative first. A card going up outranks
 * speech because the tutor is nearly always talking while it presents, and the
 * gesture is the news; a failure outranks everything because nothing else is true.
 */
export function resolveLiveCharacter(inputs: LiveCharacterInputs): LiveCharacterMoment {
	if (inputs.phase === "ended") return { state: "leaving", attention: "learner", label: "ended" };
	if (inputs.phase === "failed") return { state: "troubled", attention: "learner", label: "not connected" };
	if (inputs.phase === "connecting") return { state: inputs.arriving ? "arriving" : "connecting", attention: "learner", label: "connecting" };
	if (inputs.celebrating) return { state: "celebrating", attention: "learner", label: "well done" };
	if (inputs.presenting) return { state: "presenting", attention: "board", label: "showing you something" };
	if (inputs.speaking) return { state: "speaking", attention: inputs.boardUp ? "board" : "learner", label: "speaking" };
	if (inputs.working) return { state: "thinking", attention: "learner", label: "thinking" };
	if (inputs.watching) return { state: "watching", attention: "shared", label: "looking" };
	if (inputs.arriving) return { state: "arriving", attention: "learner", label: inputs.muted ? "microphone muted" : "listening" };
	if (inputs.muted) return { state: "idle", attention: "learner", label: "microphone muted" };
	return { state: "listening", attention: inputs.sharing ? "shared" : "learner", label: "listening" };
}

/** How long each passing moment holds before the bot goes back to the conversation, in milliseconds. */
export const LIVE_MOMENT_MS = { arriving: 2400, presenting: 2600, celebrating: 2200, watching: 2400, leaving: 900 } as const;

/** The stop-motion poses the stage uses. Each names a sheet in `public/brand/stop-motion-v1`. */
export type LiveSprite = "greeting" | "connecting" | "idle" | "listening-voice" | "thinking" | "speaking" | "quiz"
	| "flashcards" | "chalkboard" | "pointing-right" | "magnifier" | "clapping" | "oops" | "goodbye";

/**
 * The stop-motion pose that stands in for each state until the rigged model
 * exists. A card going up uses the pose made for that kind of card, so a quick
 * check arrives on a clipboard and a diagram on a chalkboard.
 */
export function liveSpriteFor(state: LiveCharacterState, card?: LiveBoardKind): LiveSprite {
	switch (state) {
		case "arriving": return "greeting";
		case "connecting": return "connecting";
		case "idle": return "idle";
		case "listening": return "listening-voice";
		case "thinking": return "thinking";
		case "speaking": return "speaking";
		case "presenting":
			return card === "question" ? "quiz" : card === "flashcards" ? "flashcards"
				: card === "diagram" || card === "steps" ? "chalkboard" : "pointing-right";
		case "watching": return "magnifier";
		case "celebrating": return "clapping";
		case "troubled": return "oops";
		case "leaving": return "goodbye";
	}
}

/** When a state has no clip of its own, the next best thing to play, ending at idle. */
const CLIP_FALLBACK: Record<LiveCharacterState, LiveCharacterState | null> = {
	arriving: "idle", connecting: "thinking", idle: null, listening: "idle", thinking: "idle", speaking: "idle",
	presenting: "speaking", watching: "listening", celebrating: "idle", troubled: "idle", leaving: "idle",
};

/** States whose clip plays once and holds its last pose; the rest loop. */
export const LIVE_ONE_SHOT_STATES: ReadonlySet<LiveCharacterState> = new Set(["arriving", "presenting", "celebrating", "troubled", "leaving"]);

/**
 * What a rigged Keating Bot tells the stage about itself. It lives next to the
 * model as `manifest.json`; the stage reads it, loads the model, and falls back
 * to the sprites if either is missing or wrong.
 */
export interface KeatingBotRigManifest {
	version: 1;
	name: string;
	/** The GLB, relative to the manifest. */
	model: string;
	/** Animation clip names by state. `idle` is required; the others fall back towards it. */
	clips: Partial<Record<LiveCharacterState, string>> & { idle: string };
	nodes: {
		/** Turned to look at the board or the learner's shared view, on top of whatever clip is playing. */
		head: string;
		/** A flat or gently curved mesh the stage paints the face onto. Its UVs must cover the whole screen, upright. */
		faceScreen: string;
		antenna?: string;
		earLeft?: string;
		earRight?: string;
	};
}

export type RigManifestResult = { manifest: KeatingBotRigManifest } | { error: string };

/**
 * The file that holds the model's place until there is one: `{ "installed": false }`.
 * It is there so the stage has something to read, instead of asking for a file that
 * does not exist at the start of every call.
 */
export function rigManifestIsPlaceholder(value: unknown): boolean {
	return Boolean(value) && typeof value === "object" && (value as { installed?: unknown }).installed === false;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Check a manifest before anything is loaded on its say-so. Errors are written for whoever made the model. */
export function parseRigManifest(value: unknown): RigManifestResult {
	if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "The manifest must be a JSON object." };
	const raw = value as Record<string, unknown>;
	if (raw.version !== 1) return { error: "The manifest needs `version: 1`." };
	const model = text(raw.model);
	if (!/\.(glb|gltf)$/iu.test(model) || model.includes("..") || /^[a-z]+:|^\/\//iu.test(model)) {
		return { error: "`model` must be a .glb or .gltf file beside the manifest." };
	}
	const clipsRaw = raw.clips && typeof raw.clips === "object" ? raw.clips as Record<string, unknown> : {};
	const clips: Partial<Record<LiveCharacterState, string>> = {};
	for (const state of LIVE_CHARACTER_STATES) {
		const clip = text(clipsRaw[state]);
		if (clip) clips[state] = clip;
	}
	if (!clips.idle) return { error: "`clips.idle` is required: every other state falls back to it." };
	const unknown = Object.keys(clipsRaw).filter((key) => !(LIVE_CHARACTER_STATES as readonly string[]).includes(key));
	if (unknown.length) return { error: `Unknown state in \`clips\`: ${unknown.join(", ")}. States are ${LIVE_CHARACTER_STATES.join(", ")}.` };
	const nodesRaw = raw.nodes && typeof raw.nodes === "object" ? raw.nodes as Record<string, unknown> : {};
	const head = text(nodesRaw.head);
	const faceScreen = text(nodesRaw.faceScreen);
	if (!head || !faceScreen) return { error: "`nodes.head` and `nodes.faceScreen` are required." };
	const optional = (key: string) => text(nodesRaw[key]) || undefined;
	return {
		manifest: {
			version: 1,
			name: text(raw.name) || "Keating Bot",
			model,
			clips: clips as KeatingBotRigManifest["clips"],
			nodes: { head, faceScreen, antenna: optional("antenna"), earLeft: optional("earLeft"), earRight: optional("earRight") },
		},
	};
}

/** The clip to play for a state, following the fallbacks. Always resolves, because `idle` is required. */
export function rigClipFor(manifest: KeatingBotRigManifest, state: LiveCharacterState): { clip: string; from: LiveCharacterState } {
	let current: LiveCharacterState | null = state;
	while (current) {
		const clip = manifest.clips[current];
		if (clip) return { clip, from: current };
		current = CLIP_FALLBACK[current];
	}
	return { clip: manifest.clips.idle, from: "idle" };
}

/** The face the stage paints on the bot's screen. Every number is 0..1 unless noted. */
export interface LiveFace {
	/** How the eyes are drawn: open ovals, happy arcs, or wide with surprise. */
	eyes: "open" | "happy" | "wide";
	/** 1 is fully open; a blink passes through 0. */
	eyeOpen: number;
	/** Where the eyes look, -1 (viewer's left, or up) to 1 (viewer's right, or down). */
	gazeX: number;
	gazeY: number;
	/** How far the mouth is open. Follows the voice while Keating speaks. */
	mouthOpen: number;
	/** How much the mouth curls: 1 a full smile, 0 flat, negative a worried turn. */
	smile: number;
}

export interface LiveLevels {
	/** The learner's microphone, 0..1. */
	input: number;
	/** Keating's voice, 0..1. */
	output: number;
}

/** A blink every few seconds, never on a fixed beat: 1 open, dipping to 0 for about a tenth of a second. */
function blink(seconds: number): number {
	const period = 3.7;
	const slot = Math.floor(seconds / period);
	// A different offset in every period, from a cheap hash of the period number.
	const offset = ((Math.sin(slot * 12.9898) * 43758.5453) % 1 + 1) % 1 * (period - 0.4);
	const into = seconds - slot * period - offset;
	if (into < 0 || into > 0.16) return 1;
	return Math.abs(into - 0.08) / 0.08;
}

/**
 * The face for a moment of the call. Pure, so the mouth can be checked against
 * the voice without a canvas: it opens with Keating's own level while speaking
 * and stays shut the rest of the time, which is what makes it read as talking
 * rather than chewing.
 */
export function liveFace(state: LiveCharacterState, attention: LiveAttention, seconds: number, levels: LiveLevels, still = false): LiveFace {
	const gazeX = attention === "board" ? 0.7 : attention === "shared" ? -0.6 : 0;
	const gazeY = attention === "shared" ? 0.45 : 0;
	const eyeOpen = still ? 1 : blink(seconds);
	const voice = Math.max(0, Math.min(1, levels.output));
	switch (state) {
		case "speaking":
		case "presenting":
			return { eyes: voice > 0.75 ? "happy" : "open", eyeOpen, gazeX, gazeY, mouthOpen: 0.12 + voice * 0.88, smile: 0.7 };
		case "listening":
		case "watching": {
			// The eyes widen a touch with the learner's voice: being heard should be visible on the face.
			const heard = Math.max(0, Math.min(1, levels.input));
			return { eyes: heard > 0.5 ? "wide" : "open", eyeOpen, gazeX, gazeY, mouthOpen: 0, smile: 0.55 + heard * 0.2 };
		}
		case "thinking":
		case "connecting":
			return { eyes: "open", eyeOpen, gazeX: still ? 0.5 : Math.sin(seconds * 0.9) * 0.6, gazeY: -0.55, mouthOpen: 0.08, smile: 0.1 };
		case "celebrating":
			return { eyes: "happy", eyeOpen: 1, gazeX: 0, gazeY: 0, mouthOpen: 0.85, smile: 1 };
		case "arriving":
		case "leaving":
			return { eyes: "happy", eyeOpen: 1, gazeX: 0, gazeY: 0, mouthOpen: 0.45, smile: 1 };
		case "troubled":
			return { eyes: "wide", eyeOpen, gazeX: 0, gazeY: 0.2, mouthOpen: 0.2, smile: -0.5 };
		case "idle":
			return { eyes: "open", eyeOpen, gazeX, gazeY, mouthOpen: 0, smile: 0.5 };
	}
}
