/**
 * Puts the player behind the cue seam. The player, its catalogue and its recipes stay out of the entry chunk: they are
 * fetched once the page has settled, and only for a learner who has sound on.
 */
import { loadKeatingUiSettings, subscribeKeatingUiSettings } from "../ui-settings";
import { registerCuePlayer } from "./cue";
import type { SoundHost, SoundPlayer } from "./player";

/** Where a browser may accept the learner's touch as permission to make sound. Which one counts differs by browser. */
const GESTURES = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;

let player: SoundPlayer | null = null;
let holds = 0;
/** A preview asked for while the player was still loading, which is what happens when sound was off until now. */
let waiting: string | null = null;

const settleHold = (): void => player?.hold(document.hidden || holds > 0);

/** Keeps Keating's own sounds back while something else needs the room, such as a voice call. Returns how to end it. */
export function holdSound(): () => void {
	let ended = false;
	holds++;
	settleHold();
	return () => {
		if (ended) return;
		ended = true;
		holds--;
		settleHold();
	};
}

/** Plays a cue because the learner pressed something to hear it. */
export function previewCue(id: string): void {
	if (player) player.preview(id);
	else waiting = id;
}

const host: SoundHost = {
	createContext: () => new AudioContext(),
	load: async (file) => {
		const response = await fetch(`/sounds/${file}`);
		if (!response.ok) throw new Error(`No sound at /sounds/${file} (${response.status})`);
		return response.arrayBuffer();
	},
	now: () => performance.now(),
	random: Math.random,
	later: (run, ms) => {
		const timer = window.setTimeout(run, ms);
		return () => window.clearTimeout(timer);
	},
};

/** Call once, from the app's entry. Returns how to take it all down again. */
export function installSound(): () => void {
	if (typeof AudioContext === "undefined") return () => {};
	let removed = false, loading = false;

	const loadPlayer = (): void => {
		if (player || loading || removed || loadKeatingUiSettings().sound.muted) return;
		loading = true;
		void import("./player").then(({ createSoundPlayer }) => {
			loading = false;
			if (removed) return;
			player = createSoundPlayer(host, loadKeatingUiSettings().sound);
			settleHold();
			// The touch that fetched the player may be the last for a while, as when a message is sent right away.
			if (navigator.userActivation?.hasBeenActive) player.unlock();
			if (waiting) player.preview(waiting);
			waiting = null;
		}, () => {
			loading = false;
			waiting = null;
		});
	};
	const wake = (): void => {
		// A touch that only started, or a synthetic event, is not permission yet.
		if (navigator.userActivation?.hasBeenActive === false) return;
		if (player) player.unlock();
		else loadPlayer();
	};

	const unregister = registerCuePlayer((id, options) => player?.play(id, options));
	const unsubscribe = subscribeKeatingUiSettings(({ sound }) => {
		loadPlayer();
		player?.configure(sound);
	});
	for (const gesture of GESTURES) window.addEventListener(gesture, wake, { capture: true, passive: true });
	document.addEventListener("visibilitychange", settleHold);
	const settled = window.setTimeout(loadPlayer, 1500);

	return () => {
		removed = true;
		window.clearTimeout(settled);
		for (const gesture of GESTURES) window.removeEventListener(gesture, wake, { capture: true });
		document.removeEventListener("visibilitychange", settleHold);
		unsubscribe();
		unregister();
		player?.dispose();
		player = null;
	};
}
