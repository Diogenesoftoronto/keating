import { subscribe } from "node:diagnostics_channel";
import type { Server } from "node:net";
import type { Duplex } from "node:stream";

/**
 * Node removes its own `error` listener from a socket when it emits `upgrade`. A
 * client that leaves before crossws or ws has attached one then raises an
 * uncaughtException: while a refusal is written, or while a static file or
 * proxied request is read ahead of the handshake. So listen first, on the server
 * itself, which also covers requests that fail before reaching the app.
 *
 * Nitro does not hand its server to plugins. Node publishes it on this channel
 * once it is listening, before any connection is read.
 */
export function guardUpgradeSockets(log: (message: string) => void = console.info): void {
  // The guard listener per server. Checked against the server's listeners, so a server whose
  // listeners were all removed (removeAllListeners) is guarded again when it next listens.
  // Not covered (Nitro does neither): removing upgrade listeners without listening again leaves
  // the server unguarded until it does; removing only the app's handler leaves the guard as the
  // sole upgrade listener, so Node no longer refuses upgrades on its own and they hang open
  // until the client gives up.
  const guards = new WeakMap<Server, (request: unknown, socket: Duplex) => void>();
  const guarded = (server: Server) => {
    const listener = guards.get(server);
    return listener !== undefined && server.listeners("upgrade").includes(listener);
  };
  // The pending newListener hook per server, so a server that listens again before gaining an
  // upgrade handler does not collect one hook per listen(), and one whose hook was removed
  // (removeAllListeners) gets a new one.
  const waiting = new WeakMap<Server, (event: string | symbol) => void>();
  const guard = (server: Server) => {
    if (guarded(server)) return;
    const listener = (_request: unknown, socket: Duplex) => {
      // Node has already destroyed a socket by the time it emits "error" (checked on 24.23);
      // destroy() is a no-op kept in case a stream emits one without destroying.
      socket.on("error", () => socket.destroy());
    };
    guards.set(server, listener);
    server.prependListener("upgrade", listener);
    log("[keating] upgrade socket error guard attached");
  };
  subscribe("tracing:net.server.listen:asyncEnd", (message) => {
    const { server } = message as { server: Server };
    // guard() ignores a server that is already guarded, as on a restart.
    if (server.listenerCount("upgrade") > 0) return guard(server);
    // With no host configured, Node can finish listen() before the app adds its upgrade handler.
    // Guard at that moment instead, ahead of the app's handler. A server that never handles
    // upgrades never gains a listener: its first one would change how Node treats upgrade requests.
    const pending = waiting.get(server);
    if (pending && server.listeners("newListener").includes(pending)) return;
    const wait = (event: string | symbol) => {
      if (event !== "upgrade") return;
      // Off first: guard() adds an upgrade listener, which would call this hook again.
      server.off("newListener", wait);
      guard(server);
    };
    waiting.set(server, wait);
    server.on("newListener", wait);
  });
}
