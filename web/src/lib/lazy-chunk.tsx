import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { hasOpenWork, isStaleBuildError, recoverFromStaleBuild } from "./stale-build-recovery";

export function chunkUnavailableText(): string {
	if (typeof navigator !== "undefined" && navigator.onLine === false) return "This part needs a connection. Go online and try again.";
	// Recovery declined to reload over unsent work; a manual refresh would lose it too.
	if (typeof document !== "undefined" && hasOpenWork()) return "This part of Keating could not load. Finish your work, then refresh the page to try again.";
	return "This part of Keating could not load. Refresh the page to try again.";
}

function ChunkUnavailable() {
	return <p role="status" className="app-status-chunk-unavailable">{chunkUnavailableText()}</p>;
}

export { ChunkUnavailable };

/**
 * React.lazy for chunks inside a page (dialogs, highlighters, overlays). A
 * missing chunk first gets the same stale-build recovery as a route. When that
 * declines (offline, same build, or unsent work), the component renders
 * `fallback` in place instead of throwing to the route's error screen, which
 * would replace the lesson and the learner's draft.
 */
export async function loadChunkOr<T extends ComponentType<any>>(
	load: () => Promise<{ default: T }>,
	fallback: ComponentType<any> = ChunkUnavailable,
): Promise<{ default: T }> {
	try {
		return await load();
	} catch (error) {
		if (!isStaleBuildError(error)) throw error;
		if (await recoverFromStaleBuild(error)) return new Promise<never>(() => {});
		return { default: fallback as T };
	}
}

export function lazyChunk<T extends ComponentType<any>>(
	load: () => Promise<{ default: T }>,
	fallback?: ComponentType<any>,
): LazyExoticComponent<T> {
	return lazy(() => loadChunkOr(load, fallback));
}

/** Decorative pieces simply stay away when their chunk is unavailable. */
export function Nothing() {
	return null;
}

/** Highlighted code falls back to the same plain block used while loading. */
export function PlainCode({ code }: { code: string }) {
	return <pre><code>{code}</code></pre>;
}
