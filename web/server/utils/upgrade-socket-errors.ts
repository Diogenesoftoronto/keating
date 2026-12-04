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
export function guardUpgradeSockets(): void {
  subscribe("tracing:net.server.listen:asyncEnd", (message) => {
    const { server } = message as { server: Server };
    // A server's first upgrade listener would change how Node treats upgrade requests.
    if (server.listenerCount("upgrade") === 0) return;
    server.prependListener("upgrade", (_request: unknown, socket: Duplex) => {
      socket.on("error", () => socket.destroy());
    });
  });
}
