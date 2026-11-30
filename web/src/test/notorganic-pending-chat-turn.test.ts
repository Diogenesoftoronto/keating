import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { authorizePendingChatTurn, claimInterruptedChatTurn, claimPendingChatTurn, clearPendingChatTurn, INTERRUPTED_TURN_RESUME_MS, noteSentChatTurn, pendingChatTurn, rememberChatTurn } from "../notorganic-provider/pending-chat-turn";

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
const user = (timestamp = 42) => ({ role: "user" as const, content: "Teach me derivatives", timestamp });
beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } });
});
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
  else Reflect.deleteProperty(globalThis, "sessionStorage");
});

describe("chat send across Not Organic sign-in", () => {
  it("waits for successful authorization and claims the preserved turn only once", () => {
    rememberChatTurn("original-chat", [user()]);
    expect(claimPendingChatTurn("original-chat", [user()])).toBeNull();
    expect(pendingChatTurn()?.ready).toBe(false);
    authorizePendingChatTurn();
    expect(claimPendingChatTurn("another-chat", [user()])).toBeNull();
    expect(claimPendingChatTurn("original-chat", [user()])).toEqual({ messages: [user()], undelivered: true });
    expect(claimPendingChatTurn("original-chat", [user()])).toBeNull();
  });
  it("does not resend a turn that was answered or superseded", () => {
    rememberChatTurn("chat", [user()]);
    authorizePendingChatTurn();
    expect(claimPendingChatTurn("chat", [user(), { role: "assistant", stopReason: "stop" } as any])).toBeNull();
    rememberChatTurn("chat", [user()]);
    authorizePendingChatTurn();
    expect(claimPendingChatTurn("chat", [user(), user(43)])).toBeNull();
  });
  it("resumes the same user message after an authentication error", () => {
    const messages = [user(), { role: "assistant", stopReason: "error", errorMessage: "Authentication required" } as any];
    rememberChatTurn("chat", messages);
    authorizePendingChatTurn();
    expect(claimPendingChatTurn("chat", messages)).toEqual({ messages: [user()], undelivered: false });
  });
  it("never auto-sends after cancellation", () => {
    rememberChatTurn("chat", [user()]);
    clearPendingChatTurn("chat");
    authorizePendingChatTurn();
    expect(claimPendingChatTurn("chat", [user()])).toBeNull();
  });
  it("resumes only in the chat the turn came from, after any later sign-in", () => {
    rememberChatTurn("old-chat", [user()]);
    // The learner declined the first sign-in, opened a new chat, and signed in there.
    authorizePendingChatTurn();
    expect(claimPendingChatTurn("new-chat", [])).toBeNull();
    expect(pendingChatTurn()?.sessionId).toBe("old-chat");
    expect(claimPendingChatTurn("old-chat", [user()])?.messages).toEqual([user()]);
    expect(pendingChatTurn()).toBeNull();
  });
});

describe("a turn cut off by a reload or redirect with no sign-in marker", () => {
  it("resumes the message this tab sent when the chat still ends with it, once", () => {
    noteSentChatTurn("chat", 42);
    expect(claimInterruptedChatTurn("chat", [user()], 1_000)).toEqual({ messages: [user()], undelivered: true });
    expect(claimInterruptedChatTurn("chat", [user()], 1_000)).toBeNull();
  });
  it("leaves alone a turn another tab sent, another chat, and a chat that has any reply row", () => {
    // Nothing was sent from this tab: a chat opened here may still be answering elsewhere.
    expect(claimInterruptedChatTurn("chat", [user()], 1_000)).toBeNull();
    noteSentChatTurn("chat", 42);
    expect(claimInterruptedChatTurn("other-chat", [user()], 1_000)).toBeNull();
    expect(claimInterruptedChatTurn("chat", [user(), { role: "assistant", stopReason: "aborted", content: [] } as any], 1_000)).toBeNull();
    expect(claimInterruptedChatTurn("chat", [user(), user(43)], 1_000)).toBeNull();
    // Still claimable: none of the misses above consumed it.
    expect(claimInterruptedChatTurn("chat", [user()], 1_000)?.undelivered).toBe(true);
  });
  it("does not resume a message from an earlier sitting", () => {
    noteSentChatTurn("chat", 42);
    expect(claimInterruptedChatTurn("chat", [user()], 42 + INTERRUPTED_TURN_RESUME_MS + 1)).toBeNull();
  });
});
