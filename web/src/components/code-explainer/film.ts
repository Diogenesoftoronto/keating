/**
 * Keeps three things in step: the picture in its sandboxed frame, whatever
 * speaks over it, and what the learner asked for. The film holds the truth. The
 * picture reports where it is about twelve times a second, and each report is
 * answered with whatever still has to be put right, so a frame that reloads or a
 * recording that stalls finds its way back on its own.
 */

export interface Picture {
	/** Shows a moment of the film, moving on from it or standing still. The report that answers carries the same `id`. */
	show(id: number, seconds: number, moving: boolean): void;
}

/** A recording of the narration, or the browser's own voice reading it. */
export interface Voice {
	/** Speaks from this moment of the film. */
	start(at: number): void;
	stop(): void;
	/** Where the picture belongs, given where it is and whether it moves: the same moment, another one to go to, or nothing while it has to wait. */
	follow(at: number, moving: boolean): number | undefined;
}

export interface FilmState { at: number; playing: boolean }

/** Seconds within which two moments are the same. */
const SAME = 0.05;
/** How long to wait for the answer to a command before asking again. A frame that is still loading never answers. */
const PATIENCE = 1_000;
/** Pause after a jump, so that dragging along the film does not play a scrap of sound at every step. */
const SETTLE = 160;

/** The film that played last. Two of them talking at once would help nobody. */
let current: Film | undefined;

export class Film {
	private state: FilmState = { at: 0, playing: false };
	private readonly listeners = new Set<() => void>();
	private voice?: Voice;
	private speaking = false;
	private command = 0;
	private awaited = 0;
	private deadline = 0;
	private settled = 0;

	constructor(readonly total: number, private readonly picture: Picture, private readonly now: () => number = () => performance.now()) {}

	readonly snapshot = (): FilmState => this.state;
	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};

	/** Gives the film another voice, or none. It carries on from where it is. */
	speakWith(voice: Voice | undefined): void {
		this.hush();
		this.voice = voice;
		if (this.state.playing) this.speak();
	}

	/** Starts from where the film is, or from the beginning once it is over. Browsers only allow sound here, inside the learner's own click. */
	play(): void {
		if (this.state.playing) return;
		if (current !== this) current?.pause();
		current = this;
		this.set(this.state.at >= this.total - SAME ? 0 : this.state.at, true);
		this.settled = 0;
		this.speak();
	}

	pause(): void {
		if (!this.state.playing) return;
		this.set(this.state.at, false);
		this.hush();
		this.show(this.state.at, false);
	}

	seek(seconds: number): void {
		this.set(Math.max(0, Math.min(this.total, seconds)), this.state.playing);
		this.settled = this.now() + SETTLE;
		this.hush();
		this.show(this.state.at, false);
	}

	/** Takes a report from the picture and puts right whatever differs from what the film should be doing. */
	report({ at, moving, answers }: { at: number; moving: boolean; answers?: number }): void {
		if (this.awaited) {
			// Sent before the last command arrived, so it tells of a moment that has passed.
			if (answers !== this.awaited && this.now() < this.deadline) return;
			this.awaited = 0;
		}
		if (!this.state.playing) {
			if (moving || Math.abs(at - this.state.at) > SAME) this.show(this.state.at, false);
			return;
		}
		if (this.now() < this.settled) return;
		if (!this.speaking) this.speak();
		// A picture that stands still has just loaded, or was waiting: the film knows better where it should be.
		const from = moving ? at : this.state.at;
		const target = this.voice ? this.voice.follow(from, moving) : from;
		if (target === undefined) {
			if (moving) this.show(from, false);
			this.set(from, true);
		} else if (target >= this.total - SAME) {
			this.set(this.total, false);
			this.hush();
			this.show(this.total, false);
		} else {
			if (!moving || target !== from) this.show(target, true);
			this.set(target, true);
		}
	}

	/** Silences the film when its page goes away. */
	close(): void {
		this.hush();
		if (current === this) current = undefined;
	}

	private speak(): void {
		this.speaking = true;
		this.voice?.start(this.state.at);
	}

	private hush(): void {
		if (this.speaking) this.voice?.stop();
		this.speaking = false;
	}

	private show(at: number, moving: boolean): void {
		this.awaited = ++this.command;
		this.deadline = this.now() + PATIENCE;
		this.picture.show(this.awaited, at, moving);
	}

	private set(at: number, playing: boolean): void {
		if (at === this.state.at && playing === this.state.playing) return;
		this.state = { at, playing };
		for (const listener of this.listeners) listener();
	}
}

/** How far a moving picture may drift from the sound, in seconds, before it is put right. Less than this goes unnoticed. */
const DRIFT = 0.25;

export interface RecordingEvents {
	/** Something other than the film stopped the sound, such as a media key or a phone call. */
	stopped(): void;
	/** Something other than the film started it again. */
	started(): void;
	/** It cannot be played at all. */
	failed(): void;
}

/**
 * A recorded narration as the film's voice. The sound leads, because moving the
 * picture is silent and moving the sound is not. When the recording fails, the
 * picture and its captions carry on alone.
 */
export class Recording implements Voice {
	private speaking = false;
	private lost = false;

	constructor(private readonly audio: HTMLAudioElement, private readonly events: RecordingEvents) {
		// These events arrive late, so each one is checked against what the element is doing by then.
		audio.onpause = () => { if (this.speaking && audio.paused && !audio.ended) events.stopped(); };
		audio.onplay = () => { if (!this.speaking && !audio.paused) events.started(); };
		audio.onerror = () => this.fail();
		if (audio.error) this.fail();
	}

	start(at: number): void {
		this.speaking = true;
		// Playing a recording that is over would start it again from the beginning.
		if (this.lost || this.over(at)) return;
		if (Math.abs(this.audio.currentTime - at) > SAME) this.audio.currentTime = at;
		this.audio.play().catch((error: unknown) => {
			// Pausing before the sound has begun also ends up here, and is no failure.
			if (!(error instanceof DOMException && error.name === "AbortError")) this.fail();
		});
	}

	stop(): void {
		this.speaking = false;
		this.audio.pause();
	}

	follow(at: number, moving: boolean): number | undefined {
		const { audio } = this;
		if (this.lost || this.over(at)) return at;
		if (!audio.ended && (audio.paused || audio.seeking || audio.readyState < audio.HAVE_FUTURE_DATA)) return undefined;
		return moving && Math.abs(audio.currentTime - at) <= DRIFT ? at : audio.currentTime;
	}

	/** Whether this moment lies past the end of the recording, where the picture finishes on its own. */
	private over(at: number): boolean {
		return at >= this.audio.duration - SAME;
	}

	private fail(): void {
		if (this.lost) return;
		this.lost = true;
		this.events.failed();
	}
}
