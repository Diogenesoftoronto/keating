/**
 * Decisions for the first conversation a chat panel shows: which saved
 * session to restore, when a delayed bootstrap step is still allowed to act,
 * and how long storage may take before a fresh session starts instead.
 */
import type { SessionMetadata } from "../../types/session";

export const SESSION_RESTORE_TIMEOUT_MS = 5_000;

export async function withSessionRestoreTimeout<T>(
  operation: Promise<T>,
  label: string,
): Promise<T> {
  let timeoutId: number | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(
      () =>
        reject(
          new Error(`${label} timed out after ${SESSION_RESTORE_TIMEOUT_MS}ms`),
        ),
      SESSION_RESTORE_TIMEOUT_MS,
    );
  });

  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
}

/** The session wanted, if it is one the learner can see (not a hidden alternative) about the same document; otherwise the one modified last. */
export function latestRestorableSessionId(items: readonly SessionMetadata[], documentId?: string, wanted?: string): string | null {
  const visible = items.filter((item) => !item.hiddenAlternative && item.documentId === documentId);
  if (wanted !== undefined && visible.some((item) => item.id === wanted)) return wanted;
  return visible.sort((left, right) => right.lastModified.localeCompare(left.lastModified))[0]?.id ?? null;
}

const TAB_SESSION_KEY = "keating:tab-chat-session";

/** Records the chat this tab shows, so a same-tab redirect (such as sign-in) returns to it. */
export function rememberTabSession(sessionId: string, documentId?: string): void {
  if (documentId !== undefined) return;
  try { sessionStorage.setItem(TAB_SESSION_KEY, sessionId); } catch { /* restore falls back to the latest session */ }
}

export function tabSessionId(): string | null {
  try { return sessionStorage.getItem(TAB_SESSION_KEY); } catch { return null; }
}

/**
 * An explicit `?session=` wins; otherwise the tab reopens the chat it last
 * showed. A new chat that was never saved does not load, so a fresh one starts
 * rather than an older chat (and its pending turns) taking its place.
 */
export function requestedSessionId(
  search: string,
  tabSession: () => string | null,
): string | null {
  return new URLSearchParams(search)
    .get("session")
    ?.trim() || tabSession();
}

/** The location without its `session` parameter, for history.replaceState. */
export function locationWithoutSessionParam(location: Pick<Location, "pathname" | "search" | "hash">): string {
  const params = new URLSearchParams(location.search);
  params.delete("session");
  const next = params.toString();
  return `${location.pathname}${next ? `?${next}` : ""}${location.hash}`;
}

/**
 * A delayed bootstrap step may act only while its panel attachment is the
 * latest, no navigation began since, the same panel is mounted, and no
 * conversation exists yet.
 */
export function bootstrapMayProceed(state: {
  generationCurrent: boolean;
  requestCurrent: boolean;
  panelUnchanged: boolean;
  hasAgent: boolean;
}): boolean {
  return state.generationCurrent && state.requestCurrent && state.panelUnchanged && !state.hasAgent;
}
