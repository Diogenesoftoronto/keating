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
  const guarded = new WeakSet<Server>();
  // Servers with a pending newListener hook, so a server that listens again before
  // gaining an upgrade handler does not collect one hook per listen().
  const waiting = new WeakSet<Server>();
  const guard = (server: Server) => {
    if (guarded.has(server)) return;
    guarded.add(server);
    server.prependListener("upgrade", (_request: unknown, socket: Duplex) => {
      socket.on("error", () => socket.destroy());
    });
    log("[keating] upgrade socket error guard attached");
  };
  subscribe("tracing:net.server.listen:asyncEnd", (message) => {
    const { server } = message as { server: Server };
    if (guarded.has(server)) return;
    if (server.listenerCount("upgrade") > 0) return guard(server);
    // With no host configured, Node can finish listen() before the app adds its upgrade handler.
    // Guard at that moment instead, ahead of the app's handler. A server that never handles
    // upgrades never gains a listener: its first one would change how Node treats upgrade requests.
    if (waiting.has(server)) return;
    waiting.add(server);
    const wait = (event: string | symbol) => {
      if (event !== "upgrade") return;
      server.off("newListener", wait);
      waiting.delete(server);
      guard(server);
    };
    server.on("newListener", wait);
  });
}
