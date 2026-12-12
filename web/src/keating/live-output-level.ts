/**
 * Metering Keating's own voice, so the bot's mouth moves with what is heard.
 *
 * The microphone meter in live-audio-level.ts answers "am I getting through?".
 * This answers the other half: a mouth that opens on a timer looks like chewing,
 * and one that follows the real signal looks like talking. Live audio reaches
 * the speakers two ways, so there are two taps:
 *
 *  - streamed PCM (Gemini Live, GPT Live) is scheduled on the shared audio
 *    context; those sources connect to `speechOutputNode` instead of straight
 *    to the destination, and an analyser listens on the way through
 *  - a WebRTC track (OpenAI Realtime) plays through an <audio> element; the
 *    same stream is given to `meterOutputStream`, which only listens
 *
 * Nothing here changes what the learner hears.
 */
import { normalizeLevel, rmsFromTimeDomain, smoothLevel } from "./live-audio-level";

const FFT_SIZE = 512;

interface Tap {
	context: BaseAudioContext;
	input: AudioNode;
	analyser: AnalyserNode;
	buffer: Uint8Array<ArrayBuffer>;
}

let tap: Tap | null = null;
const streams = new Set<{ analyser: AnalyserNode; buffer: Uint8Array<ArrayBuffer> }>();
let smoothed = 0;

/**
 * Where scheduled speech should connect. Returns the context's destination
 * unchanged when an analyser cannot be made, so playback never depends on the meter.
 */
export function speechOutputNode(context: AudioContext): AudioNode {
	if (tap?.context === context) return tap.input;
	try {
		const input = context.createGain();
		const analyser = context.createAnalyser();
		analyser.fftSize = FFT_SIZE;
		input.connect(analyser);
		input.connect(context.destination);
		tap = { context, input, analyser, buffer: new Uint8Array(analyser.fftSize) };
		return input;
	} catch {
		return context.destination;
	}
}

/** Listen to a stream that something else is already playing. Returns a function that stops listening. */
export function meterOutputStream(context: AudioContext | null, stream: MediaStream | null | undefined): () => void {
	if (!context || !stream || stream.getAudioTracks().length === 0) return () => {};
	try {
		const source = context.createMediaStreamSource(stream);
		const analyser = context.createAnalyser();
		analyser.fftSize = FFT_SIZE;
		// Not connected onwards: the <audio> element is the one that plays it.
		source.connect(analyser);
		const entry = { analyser, buffer: new Uint8Array(analyser.fftSize) };
		streams.add(entry);
		return () => {
			streams.delete(entry);
			try { source.disconnect(); analyser.disconnect(); } catch { /* torn down with the stream */ }
		};
	} catch {
		return () => {};
	}
}

/** Keating's voice right now, 0..1, eased. Safe to call every animation frame. */
export function readSpeechOutputLevel(): number {
	let loudest = 0;
	if (tap) {
		tap.analyser.getByteTimeDomainData(tap.buffer);
		loudest = rmsFromTimeDomain(tap.buffer);
	}
	for (const entry of streams) {
		entry.analyser.getByteTimeDomainData(entry.buffer);
		loudest = Math.max(loudest, rmsFromTimeDomain(entry.buffer));
	}
	// Synthesised speech is mastered hotter than a microphone, so the ceiling is higher.
	smoothed = smoothLevel(smoothed, normalizeLevel(loudest, 0.008, 0.4), 0.6, 0.25);
	return smoothed;
}
