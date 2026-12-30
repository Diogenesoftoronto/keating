/** What the ear takes for one moment, and the steps the search moves in. In seconds. */
const MOMENT = 0.002, STEP = 0.001;
/** A recording counts as begun once it is within 20 dB of its loudest moment. Softer than that, it is lost under anything else in the room. */
const HEARD = 0.1;
/** A recording joined in the middle fades in over this long, so the cut makes no click of its own. In seconds. */
export const FADE_IN = 0.003;

/**
 * Where to start a recording so that it answers a press at once, in seconds. A card that is flicked rustles for up to a
 * quarter of a second before it slaps, far too softly to hear, and a click after a pause like that feels late. Safari
 * also keeps the few silent milliseconds that an MP3 encoder puts in front.
 */
export function onsetOf(buffer: Pick<AudioBuffer, "getChannelData" | "sampleRate">): number {
	const samples = buffer.getChannelData(0), hop = Math.max(1, Math.round(buffer.sampleRate * STEP)), size = Math.max(1, Math.round(buffer.sampleRate * MOMENT));
	const energy: number[] = [];
	for (let from = 0; from === 0 || from + size <= samples.length; from += hop) {
		let sum = 0;
		for (let at = from; at < Math.min(from + size, samples.length); at++) sum += samples[at] ** 2;
		energy.push(sum);
	}
	const loudest = energy.reduce((most, sum) => Math.max(most, sum), 0);
	const begun = energy.findIndex((sum) => sum >= loudest * HEARD ** 2);
	return Math.max(0, (begun * hop) / buffer.sampleRate - FADE_IN);
}
