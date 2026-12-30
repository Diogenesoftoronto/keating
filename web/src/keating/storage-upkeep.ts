import { getInitPromise } from "../hooks/keating-storage";
import { finishDeletedChats } from "./deleted-chats";
import { tidyLessonShelf } from "./lesson-shelf";
import { rewriteSharedUiActionEntry } from "./openui/shared-actions";

/** What saved data needs from time to time. One tab does it, once per page load, after the page is on screen. */
export function startStorageUpkeep(): () => void {
	let stopped = false;
	const run = async () => {
		if (stopped) return;
		try {
			await getInitPromise();
			await tidyLessonShelf(undefined, undefined, rewriteSharedUiActionEntry);
			await finishDeletedChats();
		} catch (error) { console.warn("Could not finish looking after saved data:", error); }
	};
	const start = () => { void (navigator.locks ? navigator.locks.request("keating-storage-upkeep", { ifAvailable: true }, (lock) => lock ? run() : undefined) : run()); };
	if (typeof window.requestIdleCallback === "function") {
		const id = window.requestIdleCallback(start, { timeout: 30_000 });
		return () => { stopped = true; window.cancelIdleCallback(id); };
	}
	const id = setTimeout(start, 5_000);
	return () => { stopped = true; clearTimeout(id); };
}
