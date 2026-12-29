import { sentenceAt, speakable, type ExplainerTiming, type SpokenSentence } from "../../../../shared/code-explainer/index.js";
import type { Voice } from "./film";

/** A sentence is handed over this many seconds before its moment, because a voice takes a while to begin. */
const EARLY = 0.15;
/** A sentence that begins within this many seconds of the click is handed over at once: some browsers only allow the first words there and then. */
const NEAR = 1;
/** Most voices talk faster than the film is planned for. This brings them closer to it. */
const RATE = 0.9;
/** Milliseconds after which silence means something, even if the browser says nothing about it. */
const SILENCE = 700;
/** Milliseconds a voice may take to begin, and how many times the planned length it may then need. After that it is stuck. */
const PATIENCE = 5_000;
const SLOWEST = 1.5;

/** Voices that sing, whisper or gurgle. macOS lists them first. */
const TOYS = /^(?:Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Eddy|Flo|Fred|Good News|Grandma|Grandpa|Jester|Junior|Kathy|Organ|Ralph|Reed|Rocko|Sandy|Shelley|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/;

/**
 * The device's own voice for a language, or none. Voices that work over the
 * network are passed over: they would send someone else what the code is about.
 */
export function chooseVoice(voices: readonly SpeechSynthesisVoice[], language: string, preferred = navigator.language): SpeechSynthesisVoice | undefined {
	// Android writes en_US where everyone else writes en-US.
	const tag = (text: string) => text.replace("_", "-").toLowerCase();
	const [wanted, home] = [tag(language), tag(preferred)];
	const base = (text: string) => text.split("-", 1)[0];
	// Firefox has no voices but the system's own, and on Linux it says that they are not local.
	const own = (voice: SpeechSynthesisVoice) => voice.localService || voice.voiceURI.startsWith("urn:moz-tts:");
	const rank = (voice: SpeechSynthesisVoice) => (TOYS.test(voice.name) ? 0 : 8) + (wanted.includes("-") && tag(voice.lang) === wanted ? 4 : 0) + (voice.default ? 2 : 0) + (tag(voice.lang) === home ? 1 : 0);
	return voices.filter((voice) => own(voice) && base(tag(voice.lang)) === base(wanted)).sort((left, right) => rank(right) - rank(left))[0];
}

export interface ReaderEvents {
	/** Something else on the page silenced the voice. */
	stopped(): void;
	/** The browser cannot read this film. */
	failed(): void;
}

/**
 * The browser's voice as the film's narrator. Nobody knows beforehand how long it
 * will take, so it reads one sentence at a time: each begins when the film gets
 * there, and the film waits for a voice that is still busy with the last one.
 * When the voice fails, the picture and its captions carry on alone.
 */
export class Reader implements Voice {
	/** Being said, or next. */
	private sentence?: SpokenSentence;
	/** Browsers drop an utterance nobody holds on to, and then never say that it ended. */
	private utterance?: SpeechSynthesisUtterance;
	private asked = 0;
	private heard = false;
	private over = false;
	private lost = false;

	constructor(
		private readonly timing: ExplainerTiming, private readonly voice: SpeechSynthesisVoice, private readonly events: ReaderEvents,
		private readonly speech: SpeechSynthesis = speechSynthesis, private readonly now: () => number = () => performance.now(),
	) {}

	start(at: number): void {
		if (this.lost) return;
		// The learner has just asked for the film, so whatever else was being read gives way.
		if (this.busy()) this.speech.cancel();
		this.sentence = sentenceAt(this.timing, at);
		if (this.sentence && this.sentence.start - at < NEAR) this.say(this.sentence);
	}

	stop(): void {
		if (this.utterance && !this.over) this.speech.cancel();
		this.utterance = this.sentence = undefined;
	}

	follow(at: number): number | undefined {
		if (this.lost || !this.sentence) return at;
		if (this.utterance) {
			if (this.speaking(this.sentence)) return at < this.sentence.until ? at : undefined;
			if (this.lost) return at;
			this.utterance = undefined;
			this.sentence = sentenceAt(this.timing, this.sentence.end);
		}
		if (!this.sentence || at < this.sentence.start - EARLY) return at;
		// Something else may be reading by now, such as a reply in the chat. The film waits for its turn.
		if (this.busy()) return undefined;
		this.say(this.sentence);
		return at;
	}

	private busy(): boolean {
		return this.speech.speaking || this.speech.pending;
	}

	private say({ text }: SpokenSentence): void {
		const utterance = new SpeechSynthesisUtterance(speakable(text, this.voice.lang));
		utterance.voice = this.voice;
		utterance.lang = this.voice.lang;
		utterance.rate = RATE;
		// What happens to it is told a moment later, and by then the film may be somewhere else.
		const current = () => this.utterance === utterance;
		utterance.onstart = () => { if (current()) this.heard = true; };
		utterance.onend = () => { if (current()) this.over = true; };
		utterance.onerror = ({ error }) => {
			if (!current()) return;
			if (error !== "interrupted" && error !== "canceled") return this.fail();
			this.over = true;
			this.events.stopped();
		};
		this.utterance = utterance;
		this.asked = this.now();
		this.heard = this.over = false;
		this.speech.speak(utterance);
	}

	/** Whether a sentence is still being said. Some browsers never report the end of one, and some never begin. */
	private speaking({ start, end }: SpokenSentence): boolean {
		if (this.over) return false;
		if (this.speech.speaking) this.heard = true;
		const waited = this.now() - this.asked;
		if (!this.busy() && waited > SILENCE) {
			if (!this.heard) this.fail();
			return false;
		}
		if (waited <= PATIENCE + (end - start) * 1_000 * SLOWEST) return true;
		this.fail();
		return false;
	}

	private fail(): void {
		if (this.lost) return;
		this.lost = true;
		this.stop();
		this.events.failed();
	}
}
