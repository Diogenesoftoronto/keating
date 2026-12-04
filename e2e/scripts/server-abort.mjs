#!/usr/bin/env node
// Client-disconnect harness for a LOCAL Keating production server (matrix SV1).
// Sends ordinary requests over raw sockets and drops the connection at a controlled point,
// as a closed tab or a lost mobile network does. Loopback targets only.
//
// CLI: node server-abort.mjs --url http://127.0.0.1:45991/ --point mid-body [--iterations 200]
//        [--timing all|sync|immediate|jitter] [--kind both|destroy|reset] [--seed 1]
//        [--method GET] [--header "name: value"]... [--body text]
// Points: before-headers | after-headers | mid-body | none (read to the end).
import net from "node:net";
import { pathToFileURL } from "node:url";

export const POINTS = ["before-headers", "after-headers", "mid-body"];
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function prng(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

export function buildRequest({ port, method = "GET", path, headers = {}, body }) {
  const all = { Host: `127.0.0.1:${port}`, Connection: "close", ...headers };
  if (body !== undefined) all["Content-Length"] = String(Buffer.byteLength(body));
  const head = [`${method} ${path} HTTP/1.1`, ...Object.entries(all).map(([key, value]) => `${key}: ${value}`)];
  return Buffer.concat([Buffer.from(`${head.join("\r\n")}\r\n\r\n`), Buffer.from(body ?? "")]);
}

/** One masked client text frame (RFC 6455). */
export function wsTextFrame(text) {
  const payload = Buffer.from(text);
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const length = payload.length < 126
    ? Buffer.from([0x81, 0x80 | payload.length])
    : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff]);
  const masked = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
  return Buffer.concat([length, mask, masked]);
}

function parseHead(buffer) {
  const end = buffer.indexOf("\r\n\r\n");
  if (end < 0) return null;
  const lines = buffer.subarray(0, end).toString("latin1").split("\r\n");
  const headers = {};
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { status: Number(lines[0].split(" ")[1]), headers, bodyStart: end + 4 };
}

/**
 * One request, dropped at `point`.
 * delay: "sync" (destroy in the same turn), "immediate" (setImmediate) or a number of ms; a delayed
 * drop after the response began also stops reading, so the server meets backpressure first.
 * onUpgrade: bytes to send once a 101 arrives. beforeDrop: async hook run while paused.
 */
export function exchange({ port, request, point, kind = "destroy", delay = "sync", onUpgrade, timeoutMs = 10_000 }) {
  return new Promise((resolve) => {
    const result = { outcome: "", status: 0, headers: {}, bodyBytes: 0, error: "" };
    let received = Buffer.alloc(0);
    let tail = Buffer.alloc(0);
    let head = null;
    let triggered = false;
    let dropped = false;
    let settled = false;

    const complete = () => {
      if (!head || head.status === 101) return false;
      if (head.headers["content-length"] !== undefined) return result.bodyBytes >= Number(head.headers["content-length"]);
      if (head.headers["transfer-encoding"] === "chunked") return tail.toString("latin1").endsWith("0\r\n\r\n");
      return false;
    };
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      result.outcome = outcome;
      socket.destroy();
      resolve(result);
    };
    const drop = () => {
      if (settled || dropped) return;
      dropped = true;
      const already = complete();
      if (kind === "reset" && !socket.connecting) socket.resetAndDestroy();
      else socket.destroy();
      finish(already ? "dropped-after-complete" : "dropped");
    };
    const trigger = () => {
      if (triggered) return;
      triggered = true;
      if (delay === "sync") drop();
      else if (delay === "immediate") { socket.pause(); setImmediate(drop); }
      else { socket.pause(); setTimeout(drop, delay); }
    };

    const socket = net.connect({ host: "127.0.0.1", port });
    const watchdog = setTimeout(() => finish("stalled"), timeoutMs);
    socket.once("connect", () => {
      socket.write(request, () => { if (point === "before-headers") trigger(); });
    });
    socket.on("data", (chunk) => {
      if (settled) return;
      if (!head) {
        received = Buffer.concat([received, chunk]);
        head = parseHead(received);
        if (!head) return;
        result.status = head.status;
        result.headers = head.headers;
        const rest = received.subarray(head.bodyStart);
        result.bodyBytes = rest.length;
        tail = rest.subarray(-5);
        if (head.status === 101 && onUpgrade) socket.write(onUpgrade);
        if (point === "after-headers") return trigger();
      } else {
        result.bodyBytes += chunk.length;
        tail = Buffer.concat([tail, chunk.subarray(-5)]).subarray(-5);
      }
      if (point === "mid-body" && result.bodyBytes > 0) return trigger();
      if (point === "none" && complete()) finish("complete");
    });
    socket.on("error", (error) => { result.error = error.code ?? error.message; });
    socket.on("close", () => {
      if (dropped) return;
      // The server closed (or reset) first. That is expected for a short or truncated response.
      finish(complete() ? "complete" : "server-closed-early");
    });
  });
}

function dechunk(body) {
  const parts = [];
  let offset = 0;
  while (offset < body.length) {
    const eol = body.indexOf("\r\n", offset);
    if (eol < 0) return { body: Buffer.concat(parts), complete: false };
    const size = parseInt(body.subarray(offset, eol).toString("latin1"), 16);
    if (size === 0) return { body: Buffer.concat(parts), complete: true };
    parts.push(body.subarray(eol + 2, eol + 2 + size));
    offset = eol + 2 + size + 2;
  }
  return { body: Buffer.concat(parts), complete: false };
}

/** Read one whole response; used for warm-up and for the health check after every batch. */
export function fetchRaw({ port, request, timeoutMs = 20_000 }) {
  return new Promise((resolve) => {
    const chunks = [];
    let error = "";
    let settled = false;
    let head = null;
    let size = 0;
    const socket = net.connect({ host: "127.0.0.1", port }, () => socket.write(request));
    const finish = (stalled = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      socket.destroy();
      const all = Buffer.concat(chunks);
      const parsed = parseHead(all);
      if (!parsed) return resolve({ status: 0, headers: {}, bodyLength: 0, body: Buffer.alloc(0), stalled, error: error || "no response" });
      let body = all.subarray(parsed.bodyStart);
      let complete = true;
      if (parsed.headers["transfer-encoding"] === "chunked") ({ body, complete } = dechunk(body));
      else if (parsed.headers["content-length"] !== undefined) complete = body.length === Number(parsed.headers["content-length"]);
      resolve({ status: parsed.status, headers: parsed.headers, bodyLength: body.length, body, complete, stalled, error });
    };
    const watchdog = setTimeout(() => finish(true), timeoutMs);
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (!head) head = parseHead(Buffer.concat(chunks));
      if (head && head.status === 101) return finish();
      // A server that ignores Connection: close must not leave a framed response waiting.
      if (head?.headers["content-length"] !== undefined && size - head.bodyStart >= Number(head.headers["content-length"])) finish();
    });
    socket.on("error", (problem) => { error = problem.code ?? problem.message; });
    socket.on("close", () => finish());
  });
}

export function timingPlan({ iterations, timing = "all", kind = "both", seed = 1 }) {
  const random = prng(seed);
  const timings = timing === "all" ? ["sync", "immediate", "jitter"] : [timing];
  const kinds = kind === "both" ? ["destroy", "reset"] : [kind];
  return Array.from({ length: iterations }, (_, index) => {
    const chosen = timings[index % timings.length];
    return {
      delay: chosen === "jitter" ? Math.floor(random() * 6) : chosen,
      kind: kinds[Math.floor(index / timings.length) % kinds.length],
    };
  });
}

/**
 * Run one batch. `request(i)` builds each request. `afterEach(i)` paces the batch and returns false
 * when the server stopped answering, which ends the batch with the failing iteration recorded.
 */
export async function runBatch({ port, request, point, iterations = 200, timing, kind, seed, onUpgrade, timeoutMs, afterEach, shouldStop }) {
  const summary = { point, iterations: 0, drops: 0, droppedIncomplete: 0, outcomes: {}, statuses: {}, socketErrors: {}, stoppedAt: null };
  const plan = timingPlan({ iterations, timing, kind, seed });
  for (const [index, { delay, kind: how }] of plan.entries()) {
    const result = await exchange({ port, request: request(index), point, kind: how, delay, onUpgrade, timeoutMs });
    summary.iterations += 1;
    summary.outcomes[result.outcome] = (summary.outcomes[result.outcome] ?? 0) + 1;
    if (result.outcome.startsWith("dropped")) summary.drops += 1;
    if (result.outcome === "dropped") summary.droppedIncomplete += 1;
    const status = result.status || "none";
    summary.statuses[status] = (summary.statuses[status] ?? 0) + 1;
    if (result.error) summary.socketErrors[result.error] = (summary.socketErrors[result.error] ?? 0) + 1;
    const alive = afterEach ? await afterEach(index) : true;
    if (!alive || shouldStop?.() || result.error === "ECONNREFUSED") {
      summary.stoppedAt = { iteration: index, delay, kind: how };
      break;
    }
  }
  return summary;
}

async function main(argv) {
  const options = { headers: {}, point: "mid-body", iterations: 200, timing: "all", kind: "both", seed: 1, method: "GET" };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index].replace(/^--/, "");
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`Missing value for --${key}`);
    if (key === "header") {
      const colon = value.indexOf(":");
      options.headers[value.slice(0, colon).trim()] = value.slice(colon + 1).trim();
    } else options[key] = ["iterations", "seed"].includes(key) ? Number(value) : value;
  }
  const url = new URL(options.url ?? "");
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) throw new Error("Only a loopback http target is allowed.");
  const port = Number(url.port);
  const request = buildRequest({ port, method: options.method, path: url.pathname + url.search, headers: options.headers, body: options.body });
  const before = await fetchRaw({ port, request });
  const summary = await runBatch({ ...options, port, request: () => request });
  const after = await fetchRaw({ port, request });
  const report = {
    url: url.href, ...summary,
    warmup: { status: before.status, bodyLength: before.bodyLength },
    after: { status: after.status, bodyLength: after.bodyLength, error: after.error },
  };
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = after.status === before.status && after.bodyLength === before.bodyLength && !summary.stoppedAt ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
