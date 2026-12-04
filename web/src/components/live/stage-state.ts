import type { LivePhase } from "./use-live-session";
import type { VisualizerState } from "./LiveVisualizer";
import type { LiveSpeechState } from "../../keating/speech";

export interface LiveStageInput {
	phase: LivePhase;
	speechState: LiveSpeechState;
	/** The learner's microphone is muted (their own choice, or the hosted room's). */
	muted: boolean;
	/** A tool call is running. */
	toolRunning: boolean;
	/** The learner has finished and Keating has not started to answer. */
	awaitingReply: boolean;
	/** The browser is refusing to play Keating's voice. */
	audioBlocked: boolean;
}

export interface LiveStage {
	visual: VisualizerState;
	/** The words beside the picture. Always distinct per state, never just colour. */
	label: string;
}

/**
 * What the stage shows, from what the session knows.
 *
 * Kept apart from the component so the one rule that matters can be tested:
 * the stage never says Keating is speaking while nothing can be heard, and
 * listening, thinking and speaking are always three different things.
 */
export function liveStage(input: LiveStageInput): LiveStage {
	const { phase, speechState, muted, toolRunning, awaitingReply, audioBlocked } = input;
	if (phase === "failed") return { visual: "idle", label: "not connected" };
	if (phase === "ended") return { visual: "idle", label: "ended" };
	// The provider is gone and End has not been pressed: nothing is being captured.
	if (speechState === "closed") return { visual: "idle", label: "not connected" };
	if (phase !== "live") return { visual: "connecting", label: "connecting" };
	if (toolRunning) return { visual: "working", label: "working on it" };
	// Providers that notice the block never report "speaking", so this cannot
	// depend on the speech state: any other label would hide a silent reply.
	if (audioBlocked) return { visual: "idle", label: "sound is off" };
	// A provider can hand the session over before it is able to hear the learner.
	if (speechState === "connecting") return { visual: "connecting", label: "connecting" };
	if (speechState === "speaking") return { visual: "speaking", label: "speaking" };
	if (awaitingReply) return { visual: "thinking", label: "thinking" };
	if (muted) return { visual: "idle", label: "microphone muted" };
	return { visual: "listening", label: "listening" };
}
