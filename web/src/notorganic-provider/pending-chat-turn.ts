import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { INTERRUPTED_RESPONSE_MESSAGE, learnerTurnFailedBeforeSubmission, prepareMessagesForRetry } from "../hooks/session-recovery";

const KEY = "keating:notorganic-pending-chat-turn";
/** `undelivered`: the turn never reached Flue (credentials were missing before admission). */
type PendingTurn = { sessionId: string; timestamp: number; ready: boolean; undelivered?: boolean };

export function pendingChatTurn(): PendingTurn | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    return value && typeof value.sessionId === "string" && typeof value.timestamp === "number"
      && typeof value.ready === "boolean" ? value : null;
  } catch { return null; }
}

/** The message itself is saved in the session store before this marker is written. */
export function rememberChatTurn(sessionId: string, messages: AgentMessage[]): void {
  const message = [...messages].reverse().find(message => message.role === "user");
  if (!message || !("timestamp" in message) || typeof message.timestamp !== "number") return;
  // Do not navigate away if this write fails: the caller surfaces the error.
  const tail = messages.at(-1);
  const undelivered = tail === message || learnerTurnFailedBeforeSubmission(tail);
  sessionStorage.setItem(KEY, JSON.stringify({ sessionId, timestamp: message.timestamp, ready: false, undelivered }));
}

export function clearPendingChatTurn(sessionId?: string): void {
  if (!sessionId || pendingChatTurn()?.sessionId === sessionId) sessionStorage.removeItem(KEY);
}

/** Called only after the OAuth code has been successfully exchanged. */
export function authorizePendingChatTurn(): void {
  const pending = pendingChatTurn();
  if (pending) sessionStorage.setItem(KEY, JSON.stringify({ ...pending, ready: true }));
}

/** Claim once, and only for the same unanswered learner turn. */
export function claimPendingChatTurn(sessionId: string, messages: AgentMessage[]): { messages: AgentMessage[]; undelivered: boolean } | null {
  const pending = pendingChatTurn();
  if (!pending?.ready || pending.sessionId !== sessionId) return null;
  const retry = prepareMessagesForRetry(messages) ?? messages;
  const last = retry.at(-1);
  if (!last || last.role !== "user" || !("timestamp" in last) || last.timestamp !== pending.timestamp) {
    // Say why: a silent miss here is a learner message that never gets its reply.
    console.warn("Keating did not resume the signed-in message: the saved chat no longer ends with it.");
    clearPendingChatTurn(sessionId);
    return null;
  }
  clearPendingChatTurn(sessionId);
  return { messages: retry, undelivered: pending.undelivered === true };
}

const SENT_KEY = "keating:sent-chat-turn";
/** A reload this long after the send is no longer the same sitting; the learner can resend. */
export const INTERRUPTED_TURN_RESUME_MS = 30 * 60_000;

/**
 * Recorded when this tab hands a learner message to the tutor. It survives a
 * reload and a same-tab sign-in redirect, and no other tab can read it, so a
 * chat opened elsewhere never resumes a turn that this tab is still answering.
 */
export function noteSentChatTurn(sessionId: string, timestamp: number): void {
  try { sessionStorage.setItem(SENT_KEY, JSON.stringify({ sessionId, timestamp, resumed: false })); }
  catch { /* Without the note, an interrupted turn is simply not resumed. */ }
}

/**
 * The partial reply a session save recorded while the page went away mid-stream
 * (see messagesForSessionSnapshot). Not an answer and not a learner's Stop: the
 * learner pressed nothing, and a Stop or a provider failure carries its own message.
 */
function isPageInterruptedReply(message: AgentMessage | undefined): boolean {
  const entry = message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown } | undefined;
  return entry?.role === "assistant" && entry.stopReason === "aborted" && entry.errorMessage === INTERRUPTED_RESPONSE_MESSAGE;
}

/**
 * The turn this tab sent, when the page was reloaded or redirected before the
 * reply finished: the chat ends with that learner message, either alone or
 * followed by the partial reply saved as the page went away. Covers every way
 * a page can go away mid-turn (sign-in from a menu or a tool, a refresh, a
 * crash), not only the credential prompt that leaves a pending marker. The
 * partial is dropped so the resumed turn delivers one complete reply.
 * Claimed once per turn.
 */
export function claimInterruptedChatTurn(sessionId: string, messages: AgentMessage[], now = Date.now()): { messages: AgentMessage[]; undelivered: true } | null {
  let sent: { sessionId?: unknown; timestamp?: unknown; resumed?: unknown } | null = null;
  try { sent = JSON.parse(sessionStorage.getItem(SENT_KEY) ?? "null"); } catch { return null; }
  if (!sent || sent.sessionId !== sessionId || typeof sent.timestamp !== "number" || sent.resumed !== false) return null;
  // Flue's checkpoint predates the turn, so the learner message is redelivered either way.
  if (isPageInterruptedReply(messages.at(-1))) messages = messages.slice(0, -1);
  const last = messages.at(-1);
  // Any other reply row, even a stopped or failed one, means the turn was answered or deliberately ended.
  if (!last || last.role !== "user" || !("timestamp" in last) || last.timestamp !== sent.timestamp) return null;
  if (now - sent.timestamp > INTERRUPTED_TURN_RESUME_MS) return null;
  try { sessionStorage.setItem(SENT_KEY, JSON.stringify({ ...sent, resumed: true })); } catch { return null; }
  return { messages, undelivered: true };
}
