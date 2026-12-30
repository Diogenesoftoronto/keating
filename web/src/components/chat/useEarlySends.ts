import { useCallback, useEffect, useRef } from "react";

/**
 * The composer is on screen before the chat behind it has opened. What the learner sends meanwhile
 * waits, in order, until the chat can take it. `isRunning` tells when a chat that is busy has finished.
 */
export function useEarlySends<T>(chat: { context: { isStreaming: boolean } } | null, isRunning: boolean, send: (message: T) => Promise<void>): (message: T) => Promise<void> {
  const early = useRef<T[]>([]);
  useEffect(() => {
    if (!chat || isRunning || chat.context.isStreaming || !early.current.length) return;
    void send(early.current.shift()!).catch((error) => console.error("Keating send failed:", error));
  }, [chat, isRunning, send]);
  return useCallback(async (message: T) => {
    if (chat) await send(message);
    else early.current.push(message);
  }, [chat, send]);
}
