/**
 * The tutor needs several seconds to start. This stands in for its client until
 * then, so the screen can be up at once: calls wait for the tutor, listeners
 * are attached the moment there is something to listen to, and stopping before
 * that calls the start off.
 */
import type { KeatingRpcClient } from "../../runtime/pi.js";

/** The client as the host uses it, without the class's private parts. */
export type HostClient = { [Member in keyof KeatingRpcClient]: KeatingRpcClient[Member] };

export interface PendingClient {
  /** Usable from the start. What is asked of it early is answered late. */
  readonly client: HostClient;
  /**
   * Wait for the tutor, run `first` with the client already answering, then let
   * through everything that was asked in the meantime. Rejects when the tutor
   * could not start, as does every call that was waiting for it.
   */
  open(first: () => Promise<void>): Promise<void>;
}

export function pendingClient(launching: Promise<HostClient>, callOff: () => void): PendingClient {
  let client: HostClient | null = null;
  let letThrough!: (ready: HostClient) => void;
  let turnAway!: (error: unknown) => void;
  const opened = new Promise<HostClient>((resolve, reject) => { letThrough = resolve; turnAway = reject; });
  // Every waiting call reports the failure itself; this one only keeps it from being unhandled.
  opened.catch(() => {});
  launching.then((ready) => { client = ready; }, turnAway);

  const own: Partial<HostClient> = {
    async stop() {
      if (!client) callOff();
      await launching.then((ready) => ready.stop(), () => {});
    },
    onEvent(listener) {
      if (client) return client.onEvent(listener);
      let detach: (() => void) | null = null;
      let wanted = true;
      launching.then((ready) => { if (wanted) detach = ready.onEvent(listener); }, () => {});
      return () => { wanted = false; detach?.(); };
    },
    getStderr: () => client?.getStderr() ?? "",
  };
  return {
    client: new Proxy(own as HostClient, {
      get(target, member) {
        if (member in target) return Reflect.get(target, member);
        // Not a promise, so awaiting the client itself must not look for one.
        if (typeof member !== "string" || member === "then") return undefined;
        return async (...args: unknown[]) => {
          const ready = (client ?? await opened) as unknown as Record<string, (...args: unknown[]) => unknown>;
          return ready[member]!(...args);
        };
      },
    }),
    async open(first) {
      const ready = await launching;
      try {
        await first();
      } catch (error) {
        turnAway(error);
        throw error;
      }
      letThrough(ready);
    },
  };
}
