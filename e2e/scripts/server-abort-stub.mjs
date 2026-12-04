#!/usr/bin/env node
// Loopback upstream for the SV1 disconnect test. It stands in for the providers the server proxies.
// Modes (x-sv1-mode header, ?sv1= query, a "sv1-<mode>" model or idempotency key):
//   stream  headers, then chunks, then a clean end
//   hold    headers, then a chunk every few ms until the server cancels
//   die     headers, two chunks, then the connection is dropped (upstream dies mid-stream)
// Hosted-route requests carry the mode in their DPoP proof and are counted per /v1/<name>.
// /__sv1/drop closes whatever is still open.
// Never logs request bodies or credentials; it only counts them.
import { createServer } from "node:http";
import { createRequire } from "node:module";

const port = Number(process.env.SV1_STUB_PORT ?? 45993);
const wsModule = process.env.SV1_WS_MODULE;
const { WebSocketServer } = wsModule ? createRequire(import.meta.url)(wsModule) : {};

const counters = new Map();
const record = (key) => {
  if (!counters.has(key)) counters.set(key, { requests: 0, open: 0, serverCancelled: 0, completed: 0, died: 0, markerSeen: 0 });
  return counters.get(key);
};
const open = new Set();
const CHUNK = "x".repeat(16 * 1024);
const OPENING_MS = 3;

const proofMode = (request) => /sv1-(stream|hold|die)\b/.exec(request.headers.dpop ?? "")?.[1];

function modeOf(request, url, body) {
  const explicit = request.headers["x-sv1-mode"] ?? url.searchParams.get("sv1") ?? proofMode(request);
  if (explicit) return explicit;
  return /sv1-(stream|hold|die)\b/.exec(`${body}`)?.[1] ?? "stream";
}

function kindOf(path) {
  const [, first, second, third] = path.split("/");
  if (first === "notorganic" && second === "pds") return "no:pds";
  if (first === "notorganic" && second === "v1") return `no:${third}`;
  return first || "root";
}

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://stub.invalid");
  if (url.pathname === "/__sv1/stats") {
    response.setHeader("content-type", "application/json");
    return response.end(JSON.stringify(Object.fromEntries(counters)));
  }
  if (url.pathname === "/__sv1/reset") {
    for (const value of counters.values()) Object.assign(value, { requests: 0, serverCancelled: 0, completed: 0, died: 0, markerSeen: 0 });
    return response.end("ok");
  }
  if (url.pathname === "/__sv1/drop") {
    for (const held of open) held.destroy();
    return response.end("ok");
  }
  const counter = record(kindOf(url.pathname));
  open.add(response);
  counter.requests += 1;
  counter.open += 1;
  let finished = false;
  let outcome = "serverCancelled";
  const timers = new Set();
  const later = (fn, ms) => {
    const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms);
    timers.add(timer);
  };
  response.on("close", () => {
    open.delete(response);
    for (const timer of timers) clearTimeout(timer);
    if (finished) return;
    finished = true;
    counter.open -= 1;
    counter[outcome] += 1;
  });
  response.on("error", () => {});
  request.on("error", () => {});

  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    if (body.includes("sv1-prompt-marker")) counter.markerSeen += 1;
    const mode = modeOf(request, url, body);
    if (url.pathname.includes("/xrpc/")) {
      outcome = "completed";
      response.writeHead(200, { "content-type": "application/json" });
      return response.end("{}");
    }
    // Course account verification; the hosted /api/notorganic/provider/account route sends a mode.
    if (url.pathname === "/notorganic/v1/account" && !proofMode(request)) {
      outcome = "completed";
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ account: { did: "did:plc:sv1fixture" } }));
    }
    const json = url.pathname.startsWith("/typesafe") || /^\/notorganic\/v1\/(judgement|sandbox)\b/.test(url.pathname);
    const payload = JSON.stringify({ id: "sandbox_sv1", status: "succeeded", exit_code: 0, answers: { q: true }, usage: { tokens: 1 }, model: "sv1", pad: "x".repeat(32 * 1024) });
    const chunks = json
      ? [payload.slice(0, 16_384), payload.slice(16_384)]
      : Array.from({ length: 12 }, (_, index) => `data: {"i":${index},"d":"${CHUNK}"}\n\n`);
    const die = () => { outcome = "died"; request.socket.destroy(); };
    let sent = 0;
    const next = () => {
      if (mode === "die" && sent === Math.min(2, chunks.length - 1)) return later(die, 4);
      if (sent >= chunks.length) {
        if (mode !== "hold") { outcome = "completed"; return response.end(); }
        return later(() => { response.write(": keep-alive\n\n"); next(); }, 5);
      }
      response.write(chunks[sent]);
      sent += 1;
      later(next, 2);
    };
    later(() => {
      response.writeHead(200, { "content-type": json ? "application/json" : "text/event-stream", "cache-control": "no-store" });
      response.flushHeaders();
      later(next, OPENING_MS);
    }, OPENING_MS);
  });
});

if (WebSocketServer) {
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => {});
    const counter = record("live");
    counter.requests += 1;
    const mode = /sv1-(stream|hold|die)\b/.exec(request.headers["idempotency-key"] ?? "")?.[1] ?? "stream";
    // Delay the upstream handshake so a client can leave while the relay is still connecting.
    setTimeout(() => {
      if (socket.destroyed) return;
      sockets.handleUpgrade(request, socket, head, (peer) => {
        counter.open += 1;
        let sent = 0;
        let died = false;
        const timer = setInterval(() => {
          if (peer.readyState !== 1) return;
          if (mode === "die" && sent === 3) { died = true; counter.died += 1; clearInterval(timer); return socket.destroy(); }
          if (mode === "stream" && sent === 8) { counter.completed += 1; clearInterval(timer); return peer.close(1000); }
          peer.send(JSON.stringify({ type: "session.output_audio.delta", i: sent, delta: "x".repeat(4096) }));
          sent += 1;
        }, 2);
        peer.on("error", () => {});
        peer.on("message", () => {});
        peer.on("close", () => {
          clearInterval(timer);
          counter.open -= 1;
          if (!died && !(mode === "stream" && sent === 8)) counter.serverCancelled += 1;
        });
      });
    }, OPENING_MS);
  });
}

server.listen(port, "127.0.0.1", () => console.log(`sv1-stub listening on 127.0.0.1:${port}`));
