#!/usr/bin/env node
// SV1 suite: starts the loopback upstream stub and the staged production servers the way Railway
// does, runs every disconnect case, and writes results.json / results.md / server.log.
// Run through server-abort.sh, inside a loopback-only network namespace.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { POINTS, buildRequest, exchange, fetchRaw, runBatch, sleep, wsTextFrame } from "./server-abort.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [work, results, ...rest] = process.argv.slice(2);
const options = Object.fromEntries(rest.map((value) => value.replace(/^--/, "").split("=")));
const ITERATIONS = Number(options.iterations ?? 200);
const ONLY = options.only ? new RegExp(options.only) : null;
const TRAP = options.trap !== "off";
const SUITE = options.suite ?? "default";
// --adapter=off runs the credit suite as the repository ships it: no session adapter registered.
const ADAPTER = SUITE === "credit" && options.adapter !== "off";
const PORTS = { site: 45981, app: 45991 };
const STUB_PORT = 45993;
const SERVERS = ["app", "site"];
const logPath = path.join(results, "server.log");
const logFd = fs.openSync(logPath, "a");

const SIGNATURES = {
  uncaughtException: /\[uncaughtException\]/g,
  unhandledRejection: /\[unhandledRejection\]/g,
  errStream: /ERR_STREAM_[A-Z_]+/g,
  epipe: /\bEPIPE\b/g,
  econnreset: /\bECONNRESET\b/g,
  srvx: /\[srvx\]/g,
  requestError: /\[request error\]/g,
  serverExit: /server exited|stopping both servers/g,
  shimRefused: /sv1-shim refused/g,
};

const logSize = () => fs.statSync(logPath).size;
function logSince(offset) {
  const length = logSize() - offset;
  if (length <= 0) return "";
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(logPath, "r");
  fs.readSync(fd, buffer, 0, length, offset);
  fs.closeSync(fd);
  return buffer.toString("utf8");
}
function analyse(text) {
  const counts = {};
  for (const [name, pattern] of Object.entries(SIGNATURES)) {
    const found = text.match(pattern)?.length ?? 0;
    if (found) counts[name] = found;
  }
  const first = /\[(uncaughtException|unhandledRejection|srvx|request error)\]|server exited|ERR_STREAM_|\bEPIPE\b/.exec(text);
  const excerpt = first ? text.slice(first.index).split("\n").slice(0, 14).join("\n") : "";
  const errorLines = text.split("\n").filter((line) => /error/i.test(line)).length;
  return { counts, errorLines, excerpt };
}

// ---- processes -------------------------------------------------------------------------------
let stub;
let launcher;
let pids = {};

const portOpen = (port) => new Promise((resolve) => {
  const socket = net.connect({ host: "127.0.0.1", port }, () => { socket.destroy(); resolve(true); });
  socket.on("error", () => resolve(false));
});
async function waitFor(check, what, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(50);
  }
}
const procFile = (pid, name) => { try { return fs.readFileSync(`/proc/${pid}/${name}`, "utf8"); } catch { return ""; } };
const isAlive = (pid) => { const stat = procFile(pid, "stat"); return stat !== "" && !/\) [ZX] /.test(stat); };
const rssKb = (pid) => Number(/VmRSS:\s+(\d+)/.exec(procFile(pid, "status"))?.[1] ?? 0);

async function startStub() {
  const wsModule = path.join(work, ".output-app/server/node_modules/ws");
  stub = spawn(process.execPath, [path.join(here, "server-abort-stub.mjs")], {
    env: { PATH: process.env.PATH, SV1_STUB_PORT: String(STUB_PORT), ...(fs.existsSync(wsModule) ? { SV1_WS_MODULE: wsModule } : {}) },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await waitFor(() => portOpen(STUB_PORT), "stub");
}
const stubStats = async () => JSON.parse((await fetchRaw({ port: STUB_PORT, request: buildRequest({ port: STUB_PORT, path: "/__sv1/stats" }) })).body.toString() || "{}");
const stubReset = () => fetchRaw({ port: STUB_PORT, request: buildRequest({ port: STUB_PORT, path: "/__sv1/reset" }) });

// Only what the server needs: nothing is inherited, so no deployment variable can point it outward.
const serverEnv = () => ({
  PATH: process.env.PATH,
  HOME: work,
  PORT: String(PORTS.site),
  KEATING_CHAT_PORT: String(PORTS.app),
  HOST: "127.0.0.1",
  NODE_ENV: "production",
  NODE_OPTIONS: ["server-abort-shim.mjs", ...(TRAP ? [] : ["server-abort-no-trap.mjs"]), ...(ADAPTER ? ["server-abort-adapter.mjs"] : [])]
    .map((name) => `--import=${pathToFileURL(path.join(here, name)).href}`).join(" "),
  SV1_STUB_PORT: String(STUB_PORT),
  NOTORGANIC_ENABLED: "true",
  NOTORGANIC_ISSUER: "https://sv1-issuer.invalid",
  NOTORGANIC_MAX_COST_MICROUSD: "100000",
  // Test-only: lets the generic streaming proxy route reach the stub (off in the default deployment).
  KEATING_WEB_AGENT_MODE: "remote",
  KEATING_WEB_REMOTE_ENDPOINT: `http://127.0.0.1:${STUB_PORT}`,
  // Lets the harness spread requests over client identities so rate limits do not hide a case.
  KEATING_ABUSE_TRUST_PROXY_IP: "true",
  NOTORGANIC_CHECKOUT_RETURN_ORIGINS: "https://sv1-return.invalid",
});

async function startServers() {
  for (const port of Object.values(PORTS)) if (await portOpen(port)) throw new Error(`Port ${port} is already in use`);
  launcher = spawn(process.execPath, ["start-hosted.mjs"], { cwd: work, env: serverEnv(), stdio: ["ignore", logFd, logFd] });
  for (const port of Object.values(PORTS)) await waitFor(() => portOpen(port), `server on ${port}`);
  pids = { launcher: launcher.pid };
  for (const child of procFile(launcher.pid, `task/${launcher.pid}/children`).trim().split(/\s+/)) {
    const command = procFile(child, "cmdline");
    for (const name of SERVERS) if (command.includes(`.output-${name}/`)) pids[name] = Number(child);
  }
  if (!pids.app || !pids.site) throw new Error("Could not identify both server child processes");
  // A restarted server may have lost the fixture courses.
  for (const server of Object.keys(courses)) delete courses[server];
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 12_000);
  await exited;
  clearTimeout(timer);
}
const allAlive = () => isAlive(pids.app) && isAlive(pids.site) && launcher.exitCode === null;

// ---- positive control ------------------------------------------------------------------------
// Two deliberately defective throwaway servers. The harness must be able to kill both, or a PASS
// from it would mean nothing.
const CONTROLS = {
  "response-close-throws": {
    point: "mid-body",
    source: `require("node:http").createServer((q,r)=>{if(q.url==="/ready")return r.end();r.writeHead(200,{"content-length":2000000});r.write("a".repeat(1000));const t=setTimeout(()=>r.end("a".repeat(1999000)),30);r.on("close",()=>{clearTimeout(t);if(!r.writableFinished)throw new Error("control")})}).listen(45981,"127.0.0.1")`,
  },
  "upgrade-socket-without-error-listener": {
    point: "before-headers",
    source: `const s=require("node:http").createServer((q,r)=>r.end());s.on("upgrade",(q,k)=>setTimeout(()=>{k.write("HTTP/1.1 401 No\\r\\n\\r\\n");k.end()},8));s.listen(45981,"127.0.0.1")`,
    upgrade: true,
  },
};
async function runControls() {
  const out = [];
  for (const [name, control] of Object.entries(CONTROLS)) {
    const child = spawn(process.execPath, ["-e", control.source], { stdio: "ignore" });
    await waitFor(() => portOpen(45981), `control ${name}`);
    const request = buildRequest({ port: 45981, path: "/x", headers: control.upgrade ? { Connection: "Upgrade", Upgrade: "websocket" } : {} });
    const summary = await runBatch({ port: 45981, request: () => request, point: control.point, iterations: 60, afterEach: async () => { await sleep(12); return child.exitCode === null; } });
    await sleep(100);
    out.push({ control: name, detected: child.exitCode !== null && child.exitCode !== 0, afterIterations: summary.iterations });
    await stop(child);
    await waitFor(async () => !await portOpen(45981), "control port release");
  }
  return out;
}

// ---- cases ------------------------------------------------------------------------------------
let ipCounter = 0;
const clientIp = () => { ipCounter += 1; return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`; };

function listFiles(root, relative = "") {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const next = path.posix.join(relative, entry.name);
    return entry.isDirectory() ? listFiles(root, next) : [{ path: `/${next}`, size: fs.statSync(path.join(root, next)).size }];
  });
}
const publicRoot = (server) => path.join(work, `.output-${server}/public`);
const files = () => Object.fromEntries(SERVERS.map((server) => [server, listFiles(publicRoot(server))]));
const largest = (list, pattern) => list.filter((file) => pattern.test(file.path)).sort((a, b) => b.size - a.size)[0];

function assetCases(all) {
  const cases = [];
  const add = (id, server, target, extra = {}) => cases.push({ group: "a", id: `${id}@${server}`, server, path: target.path, note: `${target.size} B`, expect: 200, ...extra });
  const appAssets = all.app.filter((file) => file.path.startsWith("/assets/"));
  const wanted = [["a-largest-wasm", largest(appAssets, /\.wasm$/)], ["a-largest-js", largest(appAssets, /\.(c?js)$/)]];
  for (const [id, target] of wanted) {
    for (const server of SERVERS) if (all[server].some((file) => file.path === target.path)) add(id, server, target);
  }
  add("a-site-largest", "site", largest(all.site, /^(?!.*\.gz$)/));
  for (const server of SERVERS) {
    cases.push({ group: "a", id: `a-assets-route-handler-404@${server}`, server, path: "/brand/sv1-missing.png", note: "server/routes/assets/[...path].ts", expect: 404 });
  }

  // (b): the same names on a tree without precompression, to record what it serves there.
  const gzipped = SERVERS.some((server) => all[server].some((file) => file.path.endsWith(".gz")));
  for (const server of SERVERS) {
    const names = new Set(all[server].map((file) => file.path));
    for (const [label, pattern] of [["wasm", /\.wasm$/], ["js", /\.js$/]]) {
      const candidates = all[server].filter((file) => file.path.startsWith("/assets/") && (!gzipped || names.has(`${file.path}.gz`)));
      const target = largest(candidates, pattern);
      if (target) cases.push({ group: "b", id: `b-precompressed-${label}@${server}`, server, path: target.path, headers: { "Accept-Encoding": "gzip" }, note: `${target.size} B original`, expect: 200, encoding: gzipped ? "gzip" : undefined });
    }
  }
  return cases;
}

function proxyCases() {
  const cases = [];
  const marker = "sv1-prompt-marker";
  const routes = [
    { name: "chat-proxy", servers: SERVERS, upstream: "openai", path: () => "/api/chat-proxy/v1/chat/completions",
      headers: (mode) => ({ "Content-Type": "application/json", Authorization: "Bearer sv1-fixture-token", "x-target-url": "https://api.openai.com", "x-sv1-mode": mode }),
      body: (mode) => JSON.stringify({ model: `sv1-${mode}`, stream: true, messages: [{ role: "user", content: marker }] }), limited: true },
    { name: "ingest", servers: SERVERS, upstream: "posthog", path: (mode) => `/ingest/e/?sv1=${mode}`,
      headers: () => ({ "Content-Type": "application/json" }), body: () => JSON.stringify({ event: marker }) },
    { name: "agent-remote", servers: ["app"], upstream: "api", path: (mode) => `/api/agent-runtime/remote/stream?sv1=${mode}`,
      headers: () => ({ "Content-Type": "application/json", Authorization: "DPoP sv1-fixture-token" }), body: () => JSON.stringify({ prompt: marker }) },
    { name: "judgement-typesafe", servers: SERVERS, upstream: "typesafe", path: () => "/api/judgement/typesafe",
      headers: () => ({ "Content-Type": "application/json", Authorization: "Bearer sv1-fixture-token" }),
      body: (mode) => JSON.stringify({ model: `sv1-${mode}`, state: marker, questions: { q: { type: "noul", instructions: "sv1" } } }), buffered: true },
  ];
  for (const route of routes) {
    for (const mode of ["stream", "hold", "die"]) {
      for (const server of route.servers) {
        // A buffered relay answers nothing while its upstream holds, so only the early drop exists.
        const points = route.buffered && mode === "hold" ? ["before-headers"] : mode === "die" ? [...POINTS, "none"] : POINTS;
        const dieStatus = route.buffered ? 502 : 200;
        const request = (as) => () => buildRequest({
          port: PORTS[server], method: "POST", path: route.path(as),
          headers: { ...route.headers(as), "x-real-ip": clientIp() }, body: route.body(as),
        });
        cases.push({
          group: "c", id: `c-${route.name}-upstream-${mode}@${server}`, server, points, upstream: route.upstream,
          limited: route.limited, request: request(mode), healthRequest: request("stream"), expect: 200,
          note: mode === "die" ? `upstream dies mid-stream (client sees ${dieStatus})` : `upstream ${mode}`,
        });
      }
    }
  }
  return cases;
}

// ---- routes that spend credit or reach the hosted provider ------------------------------------
// Only /api/notorganic/openai/** reaches a handler that calls upstream in the built server. The
// others answer 404 before any session or upstream work, even with an adapter, for the reasons
// below; they are still dropped at every point against what they do answer.
const UNREGISTERED = "no handler registered in nitro.config.ts";
const NO_RESOURCE = "registered as provider/**, so the handler's `resource` router param is never set";
function creditCases() {
  const marker = "sv1-prompt-marker";
  const json = (value) => JSON.stringify(value);
  const code = `# ${marker}\nprint(1)`;
  const judgement = json({ state: marker, questions: { q: { type: "noul", instructions: "sv1" } } });
  const chat = json({ model: "sv1", stream: true, messages: [{ role: "user", content: marker }] });
  const reachable = [
    { name: "openai-chat", upstream: "no:chat", method: "POST", path: "/api/notorganic/openai/v1/chat/completions", body: chat },
    { name: "openai-responses", upstream: "no:responses", method: "POST", path: "/api/notorganic/openai/v1/responses", body: json({ model: "sv1", stream: true, input: marker }) },
    { name: "openai-models", upstream: "no:models", method: "GET", path: "/api/notorganic/openai/v1/models" },
  ];
  const unreachable = [
    ["judgement", "POST", "/api/judgement", judgement, UNREGISTERED],
    ["notorganic-judgement", "POST", "/api/notorganic/judgement", judgement, UNREGISTERED],
    ["provider-account", "GET", "/api/notorganic/provider/account", undefined, NO_RESOURCE],
    ["provider-wallet", "GET", "/api/notorganic/provider/wallet", undefined, NO_RESOURCE],
    ["provider-usage", "GET", "/api/notorganic/provider/usage?limit=1", undefined, NO_RESOURCE],
    ["provider-checkout", "POST", "/api/notorganic/provider/checkout", json({ pack_id: "keating_pack_10", return_url: "https://sv1-return.invalid/done" }), NO_RESOURCE],
    ["notebook-run", "POST", "/api/notorganic/notebook/runs", json({ code, language: "python", execution: { device_class: "desktop", network_class: "normal", code_bytes: Buffer.byteLength(code) } }), UNREGISTERED],
    ["notebook-read", "GET", "/api/notorganic/notebook/runs/sandbox_sv1?snapshot_id=00000000-0000-4000-8000-000000000000", undefined, UNREGISTERED],
    ["sync-account-key", "POST", "/api/notorganic/sync/account-key", json({ client_public_jwk: { kty: "EC", crv: "P-256", x: "sv1x", y: "sv1y" } }), UNREGISTERED],
  ];
  const cases = [];
  for (const server of SERVERS) {
    const headers = (mode, body) => ({ "x-sv1-session": "sv1-fixture-session", "x-sv1-mode": mode, "x-real-ip": clientIp(), ...(body ? { "Content-Type": "application/json" } : {}) });
    const request = (method, path, body, mode = "stream") => () => buildRequest({ port: PORTS[server], method, path, headers: headers(mode, body), body });
    // The client leaves while it is still sending: the declared body never arrives.
    const partial = (method, path, body) => () => Buffer.concat([
      buildRequest({ port: PORTS[server], method, path, headers: { ...headers("stream", body), "Content-Length": "100000" } }),
      Buffer.from(body.slice(0, 40)),
    ]);
    for (const route of reachable) {
      const healthRequest = request(route.method, route.path, route.body);
      const modes = ADAPTER ? ["stream", "hold", "die"] : ["stream"];
      for (const mode of modes) {
        cases.push({
          group: "e", id: `e-${route.name}-${ADAPTER ? `upstream-${mode}` : "no-adapter"}@${server}`, server,
          points: ADAPTER && mode === "die" ? [...POINTS, "none"] : POINTS, upstream: ADAPTER ? route.upstream : undefined,
          request: request(route.method, route.path, route.body, mode), healthRequest, expect: ADAPTER ? 200 : 503,
          note: !ADAPTER ? "no session adapter registered: refused before any upstream" : mode === "die" ? "upstream dies mid-stream" : `upstream ${mode}`,
        });
      }
      if (route.body) {
        cases.push({ group: "e", id: `e-${route.name}-upload-cut${ADAPTER ? "" : "-no-adapter"}@${server}`, server, points: ["before-headers"], request: partial(route.method, route.path, route.body), healthRequest, expect: ADAPTER ? 200 : 503, note: "client leaves mid-request-body" });
      }
    }
    for (const [name, method, path, body, reason] of unreachable) {
      cases.push({ group: "e", id: `e-${name}-unreachable@${server}`, server, request: request(method, path, body), expect: 404, note: `404: ${reason}` });
    }
  }
  return cases;
}

// A real course account session, issued by the server against the stub account endpoint. It lasts
// 60 s, so it is renewed before every warm-up, batch and health check.
const courses = {};
const issuedTokens = new Set();
async function courseSession(server) {
  const port = PORTS[server];
  const course = courses[server] ??= {};
  const post = async (target, headers, body) => {
    const response = await fetchRaw({ port, request: buildRequest({ port, method: "POST", path: target, headers: { "x-keating-client": "native", "Content-Type": "application/json", ...headers }, body }) });
    try { return JSON.parse(response.body.toString()); } catch { return {}; }
  };
  course.token = (await post("/api/courses/account-session", { Authorization: "DPoP sv1-fixture-token", DPoP: "sv1-fixture-proof" }, "")).sessionToken;
  if (course.token) issuedTokens.add(course.token);
  if (!course.id && course.token) {
    const created = await post("/api/courses", { "x-keating-course-session": course.token }, JSON.stringify({ title: "sv1 course" }));
    course.id = created.course?.id ?? created.snapshot?.course?.id;
  }
}

function webSocketCases() {
  const cases = [];
  const upgrade = (server, target, headers = {}) => buildRequest({
    port: PORTS[server], path: target,
    headers: Object.fromEntries(Object.entries({ Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "c3YxLWZpeHR1cmUta2V5IQ==", Origin: `http://127.0.0.1:${PORTS[server]}`, ...headers }).filter(([, value]) => value !== undefined)),
  });
  const largestScript = largest(listFiles(publicRoot("app")).filter((file) => file.path.startsWith("/assets/")), /\.js$/).path;
  const staleSession = { "x-keating-course-session": "a".repeat(64) };
  for (const server of SERVERS) {
    for (const [id, target, headers] of [
      ["ws-rooms-refused-anonymous", "/api/rooms/realtime?roomId=sv1", {}],
      ["ws-rooms-refused-stale-session", "/api/rooms/realtime?roomId=sv1", staleSession],
      ["ws-courses-refused-stale-session", "/api/courses/realtime?courseId=sv1", staleSession],
    ]) {
      cases.push({ group: "c-ws", id: `${id}@${server}`, server, ws: true, request: () => upgrade(server, target, headers), note: "upgrade the server refuses" });
    }
    // Refused by crossws before the app sees it: the request URL cannot be parsed.
    cases.push({ group: "c-ws", id: `ws-unparseable-host-refused@${server}`, server, ws: true, expect: 500, request: () => upgrade(server, "/api/rooms/realtime?roomId=sv1", { Host: "999.999.999.999" }), note: "refused before reaching the app" });
    // Accepted: a member of a real course, authorised by a fixture session.
    cases.push({
      group: "c-ws", id: `ws-courses-member-accepted@${server}`, server, ws: true, expect: 101, framed: true,
      prepare: () => courseSession(server),
      request: () => upgrade(server, `/api/courses/realtime?courseId=${courses[server]?.id}`, { Origin: undefined, "x-keating-client": "native", "x-keating-course-session": courses[server]?.token ?? "" }),
      note: "accepted course socket with a fixture session",
    });
    // These are accepted with 101 and then send nothing, so there is no body to drop in. The static
    // and proxied paths read a file or call upstream before the handshake is answered.
    for (const [id, target, headers] of [
      ["ws-live-bad-origin", "/api/live", { Origin: "https://sv1-other.invalid" }],
      ["ws-unrouted-path", "/api/sv1-no-socket", {}],
      ["ws-static-path-accepted", largestScript, {}],
      ["ws-ingest-proxy-accepted", "/ingest/sv1-upgrade", {}],
      ["ws-malformed-path", "/%zz", {}],
    ]) {
      cases.push({ group: "c-ws", id: `${id}@${server}`, server, ws: true, expect: 101, points: ["before-headers", "after-headers"], request: () => upgrade(server, target, headers), note: "answered 101, no data follows" });
    }
    const url = "https://sv1-issuer.invalid/v1/live/sessions";
    const proof = `eyJ9.${Buffer.from(JSON.stringify({ htm: "GET", htu: url })).toString("base64url")}.sv1`;
    const auth = (mode) => wsTextFrame(JSON.stringify({ type: "keating.live.connect", authorization: "DPoP sv1-fixture-token", dpop: proof, idempotencyKey: `sv1-${mode}`, maxCostMicrousd: 1000 }));
    for (const mode of ["stream", "hold", "die"]) {
      cases.push({
        group: "c-ws", id: `ws-live-relay-upstream-${mode}@${server}`, server, ws: true, upstream: "live",
        request: () => upgrade(server, "/api/live"), onUpgrade: auth(mode), healthUpgrade: auth("stream"),
        expect: 101, note: `accepted relay, upstream ${mode}`,
      });
    }
  }
  return cases;
}

// ---- execution --------------------------------------------------------------------------------
const rows = [];
let baseline = {};
const rootRequest = (server) => buildRequest({ port: PORTS[server], path: "/" });
let pingPath = "/";
const ping = async (server) => (await fetchRaw({ port: PORTS[server], request: buildRequest({ port: PORTS[server], path: pingPath }), timeoutMs: 5000 })).status > 0;

// chat-proxy admits 600 requests per minute for all clients together; wait for a fresh window.
const windows = {};
async function admit(server, count) {
  const window = windows[server] ??= { start: 0, used: 0 };
  if (Date.now() - window.start > 61_000) Object.assign(window, { start: Date.now(), used: 0 });
  if (window.used + count > 590) {
    await sleep(Math.max(0, 61_000 - (Date.now() - window.start)));
    Object.assign(window, { start: Date.now(), used: 0 });
  }
  window.used += count;
}

const kept = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !["date", "set-cookie"].includes(name)).sort());
const shape = (response, ws) => ws
  ? { status: response.status, headers: kept(response.headers), ...(response.status === 101 ? {} : { bodyLength: response.bodyLength }) }
  : { status: response.status, bodyLength: response.bodyLength, encoding: response.headers["content-encoding"] ?? "identity" };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function probe(testCase) {
  const port = PORTS[testCase.server];
  await testCase.prepare?.();
  if (testCase.limited) await admit(testCase.server, 1);
  if (testCase.healthUpgrade || testCase.framed) {
    const result = await exchange({ port, request: testCase.request(), point: "mid-body", onUpgrade: testCase.healthUpgrade });
    return { status: result.status, headers: kept(result.headers), gotFrame: result.bodyBytes > 0 };
  }
  const request = (testCase.healthRequest ?? testCase.request ?? (() => buildRequest({ port, path: testCase.path, headers: testCase.headers })))();
  return shape(await fetchRaw({ port, request }), testCase.ws);
}

async function runPoint(testCase, point, warm, gap) {
  const port = PORTS[testCase.server];
  const request = testCase.request ?? (() => buildRequest({ port, path: testCase.path, headers: testCase.headers }));
  if (testCase.limited) await admit(testCase.server, ITERATIONS);
  if (testCase.upstream) await stubReset();
  await testCase.prepare?.();
  const offset = logSize();
  const rssBefore = rssKb(pids[testCase.server]);
  const summary = await runBatch({
    port, request, point, iterations: ITERATIONS, seed: rows.length + 1, onUpgrade: testCase.onUpgrade,
    // Pace each drop with a small request, so server work does not pile up and every drop is also a liveness check.
    afterEach: async () => { const alive = await ping(testCase.server); if (gap) await sleep(gap); return alive; },
    shouldStop: () => !allAlive(),
  });
  let upstream;
  let drainMs;
  if (testCase.upstream) {
    const left = Date.now();
    const deadline = left + 5000;
    do { await sleep(100); upstream = (await stubStats())[testCase.upstream] ?? { requests: 0, open: 0 }; }
    while (upstream.open > 0 && Date.now() < deadline);
    drainMs = Date.now() - left;
    // Record what the server left running, then close it so it cannot colour the next row.
    if (upstream.open > 0) await fetchRaw({ port: STUB_PORT, request: buildRequest({ port: STUB_PORT, path: "/__sv1/drop" }) });
  } else await sleep(300);

  const alive = allAlive();
  const roots = {};
  for (const server of SERVERS) roots[server] = shape(await fetchRaw({ port: PORTS[server], request: rootRequest(server) }));
  const after = await probe(testCase);
  await sleep(100);
  const log = analyse(logSince(offset));
  const healthy = same(roots.app, baseline.app) && same(roots.site, baseline.site) && same(after, warm);
  const crashed = !alive || Boolean(log.counts.serverExit);
  const logFail = ["uncaughtException", "unhandledRejection", "errStream", "epipe"].some((key) => log.counts[key]);
  const stalled = summary.outcomes.stalled ?? 0;
  // The Live relay dials upstream only after the client's auth frame, which follows the 101.
  const unreached = testCase.upstream && upstream.requests === 0 && !(testCase.onUpgrade && point === "before-headers");
  // A fixture session that stopped being accepted would turn an accepted upgrade into a refused one.
  const refused = testCase.framed && Object.keys(summary.statuses).some((status) => status !== "none" && Number(status) !== testCase.expect);
  const doubtful = refused || unreached || upstream?.open > 0 || summary.statuses[429] || summary.iterations < ITERATIONS || stalled;
  const verdict = crashed || !healthy ? "FAIL" : logFail ? "LOG-FAIL" : doubtful ? "CHECK" : "PASS";
  const row = {
    group: testCase.group, case: testCase.id, point, verdict,
    note: upstream?.open > 0 ? `${testCase.note}; ${upstream.open} upstream requests still open ${Math.round(drainMs / 1000)} s after the clients left` : testCase.note,
    iterations: summary.iterations, drops: summary.drops, droppedIncomplete: summary.droppedIncomplete,
    outcomes: summary.outcomes, statuses: summary.statuses, socketErrors: summary.socketErrors, stoppedAt: summary.stoppedAt,
    crashed, healthy, warm, after, upstream, drainMs,
    log: log.counts, errorLines: log.errorLines, excerpt: log.excerpt,
    rssKb: [rssBefore, rssKb(pids[testCase.server])],
  };
  rows.push(row);
  console.log(`${verdict.padEnd(8)} ${testCase.id} ${point} n=${row.iterations} drops=${row.drops} ${JSON.stringify(log.counts)}`);
  if (crashed) {
    await stop(launcher);
    await startServers();
  }
  return row;
}

async function runCase(testCase) {
  const started = process.hrtime.bigint();
  const warm = await probe(testCase);
  // Only used to pace large downloads; not reported.
  const gap = testCase.path ? Math.min(40, Number((process.hrtime.bigint() - started) / 1_000_000n)) : testCase.ws ? 10 : 0;
  const expected = testCase.expect ? warm.status === testCase.expect : warm.status > 0;
  const encoded = !testCase.encoding || warm.encoding === testCase.encoding;
  const framed = !(testCase.healthUpgrade || testCase.framed) || warm.gotFrame;
  if (!expected || !encoded || !framed) {
    rows.push({ group: testCase.group, case: testCase.id, note: testCase.note, point: "warm-up", verdict: "INVALID", warm, iterations: 0 });
    console.log(`INVALID  ${testCase.id} warm-up ${JSON.stringify(warm)}`);
    return;
  }
  for (const point of testCase.points ?? POINTS) await runPoint(testCase, point, warm, gap);
}

// ---- (d) a file that cannot be read as the build recorded it --------------------------------------
function truncateAfterHeaders(port, request, file) {
  return new Promise((resolve) => {
    const chunks = [];
    let done = false;
    const socket = net.connect({ host: "127.0.0.1", port }, () => socket.write(request));
    socket.once("data", () => { socket.pause(); fs.truncateSync(file, 1024); setImmediate(() => socket.resume()); });
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("error", () => {});
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      const all = Buffer.concat(chunks);
      const end = all.indexOf("\r\n\r\n");
      resolve({ declared: Number(/content-length: (\d+)/i.exec(all.subarray(0, end).toString())?.[1] ?? -1), received: all.length - end - 4 });
    };
    const timer = setTimeout(finish, 10_000);
    socket.on("close", finish);
  });
}

async function fileCases() {
  const target = largest(files().app.filter((file) => file.size < 4_000_000), /^\/assets\/.*\.js$/);
  const file = path.join(publicRoot("app"), target.path);
  const backup = path.join(work, "sv1-asset-backup");
  fs.copyFileSync(file, backup);
  // The staged copy may share extents with the build; writing here never changes the original.
  const restore = () => { fs.rmSync(file, { recursive: true, force: true }); fs.copyFileSync(backup, file); };
  const port = PORTS.app;
  const request = () => buildRequest({ port, path: target.path });
  const base = { group: "d", server: "app", path: target.path, request, note: `${target.size} B` };
  const warm = shape(await fetchRaw({ port, request: request() }));

  // d1: shrink the file on disk while its response is in flight.
  {
    const offset = logSize();
    const rss = rssKb(pids.app);
    let intact = 0;
    let count = 0;
    for (; count < ITERATIONS && allAlive(); count += 1) {
      const result = await truncateAfterHeaders(port, request(), file);
      if (result.declared === target.size && result.received === target.size) intact += 1;
      restore();
    }
    const log = analyse(logSince(offset));
    const after = await probe(base);
    const healthy = same(after, warm) && same(shape(await fetchRaw({ port, request: rootRequest("app") })), baseline.app);
    rows.push({ group: "d", case: "d-truncate-while-streaming@app", note: `${intact}/${count} responses arrived whole`, point: "after-headers",
      verdict: !allAlive() || !healthy ? "FAIL" : log.counts.uncaughtException ? "LOG-FAIL" : intact === count ? "PASS" : "CHECK",
      iterations: count, drops: 0, crashed: !allAlive(), healthy, warm, after, log: log.counts, errorLines: log.errorLines, excerpt: log.excerpt, rssKb: [rss, rssKb(pids.app)] });
    console.log(`d-truncate-while-streaming: ${intact}/${count} whole`);
  }

  // d2-d4: the file no longer matches what the build recorded, so the read itself misbehaves.
  const faults = {
    "d-file-shortened": () => fs.truncateSync(file, 1024),
    "d-file-removed": () => fs.rmSync(file),
    "d-file-is-directory": () => { fs.rmSync(file); fs.mkdirSync(file); },
  };
  for (const [id, inject] of Object.entries(faults)) {
    inject();
    const observed = await fetchRaw({ port, request: request(), timeoutMs: 8000 });
    const seen = { status: observed.status, declared: observed.headers["content-length"] ?? "none", received: observed.bodyLength, stalled: Boolean(observed.stalled) };
    // While the fault is active the case URL answers with the fault response; health compares to it.
    const faulted = { ...base, id: `${id}@app`, note: `${base.note}; faulted response ${JSON.stringify(seen)}` };
    const faultWarm = await probe(faulted);
    for (const point of POINTS) await runPoint(faulted, point, faultWarm, 5);
    restore();
    const recovered = await probe(base);
    if (!same(recovered, warm)) rows.push({ group: "d", case: `${id}@app`, point: "after-restore", verdict: "FAIL", warm, after: recovered, iterations: 0 });
  }
}

function report(meta) {
  fs.writeFileSync(path.join(results, "results.json"), JSON.stringify({ ...meta, rows }, null, 2));
  // What a client that stays is told, per upgrade case, for comparing trees.
  const staying = Object.fromEntries(rows.filter((row) => row.group === "c-ws" && row.warm).map((row) => [row.case, row.warm]));
  fs.writeFileSync(path.join(results, "staying-upgrades.json"), `${JSON.stringify(staying, null, 2)}\n`);
  const counted = (value) => Object.entries(value ?? {}).map(([key, count]) => `${key}:${count}`).join(" ") || "-";
  const lines = [
    `# SV1 results${SUITE === "credit" ? `: credit routes, session adapter ${ADAPTER ? "synthetic" : "not registered"}` : ""}`, "", `- ${meta.stamp.join("\n- ")}`, `- node ${process.version}; iterations per case and point: ${ITERATIONS}; Nitro uncaughtException trap: ${TRAP ? "on" : "OFF (server-abort-no-trap.mjs)"}`,
    `- positive control (harness kills a deliberately defective server): ${meta.controls.map((item) => `${item.control} ${item.detected ? "detected" : "NOT DETECTED"}`).join("; ")}`,
    `- verdicts: ${counted(meta.totals)}`, `- sensitive-string grep of server.log: ${counted(meta.grep)}`, `- whole-log signatures: ${counted(meta.logTotals)}`, "",
    "| case | point | iterations | drops (response incomplete) | verdict | alive | health after | log signatures | error lines | upstream req/open/cancelled | RSS MB | note |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => `| ${row.case} | ${row.point} | ${row.iterations} | ${row.drops ?? 0} (${row.droppedIncomplete ?? 0}) | ${row.verdict} | ${row.crashed ? "NO" : "yes"} | ${row.after ? `${row.after.status}${row.after.bodyLength !== undefined ? `/${row.after.bodyLength}` : ""}${row.after.encoding === "gzip" ? " gzip" : ""} ${row.healthy === false ? "CHANGED" : "same"}` : JSON.stringify(row.warm)} | ${counted(row.log)} | ${row.errorLines ?? 0} | ${row.upstream ? `${row.upstream.requests}/${row.upstream.open}/${row.upstream.serverCancelled}` : "-"} | ${row.rssKb ? row.rssKb.map((kb) => Math.round(kb / 1024)).join("→") : "-"} | ${row.note ?? ""} |`),
  ];
  const excerpts = new Map();
  for (const row of rows) {
    if (!row.excerpt) continue;
    const signature = row.excerpt.split("\n").slice(0, 2).join(" ").replace(/\d+/g, "N");
    if (!excerpts.has(signature)) excerpts.set(signature, { first: `${row.case} ${row.point}`, text: row.excerpt, rows: 0 });
    excerpts.get(signature).rows += 1;
  }
  if (excerpts.size) {
    lines.push("", "## Distinct first error excerpts", "");
    for (const item of excerpts.values()) lines.push(`### ${item.first} (${item.rows} rows)`, "```", item.text, "```", "");
  }
  fs.writeFileSync(path.join(results, "results.md"), `${lines.join("\n")}\n`);
}

async function main() {
  const stamp = SERVERS.map((server) => fs.readFileSync(path.join(work, `.output-${server}/e2e-build.txt`), "utf8").trim());
  const controls = await runControls();
  console.log(`controls ${JSON.stringify(controls)}`);
  await startStub();
  await startServers();
  console.log(`servers up: launcher ${pids.launcher}, app ${pids.app}, site ${pids.site}`);
  const startPids = { ...pids };
  const all = files();
  pingPath = all.app.filter((file) => file.path.startsWith("/assets/") && file.path.endsWith(".js") && all.site.some((other) => other.path === file.path)).sort((a, b) => a.size - b.size)[0].path;
  for (const server of SERVERS) baseline[server] = shape(await fetchRaw({ port: PORTS[server], request: rootRequest(server) }));

  try {
    for (const testCase of SUITE === "credit" ? creditCases() : [...assetCases(all), ...proxyCases(), ...webSocketCases()]) {
      if (!ONLY || ONLY.test(testCase.id)) await runCase(testCase);
    }
    if (SUITE === "default" && (!ONLY || ONLY.test("d-file"))) await fileCases();
  } finally {
    const endAlive = allAlive();
    const samePids = pids.app === startPids.app && pids.site === startPids.site;
    await stop(launcher);
    await stop(stub);
    const log = fs.readFileSync(logPath, "utf8");
    const grep = {
      "fixture-token": log.match(/sv1-fixture/g)?.length ?? 0,
      "prompt-marker": log.match(/sv1-prompt-marker/g)?.length ?? 0,
      "email-shaped": log.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g)?.length ?? 0,
      "dpop-proof": log.match(/eyJ9\./g)?.length ?? 0,
      "course-session-token": [...issuedTokens].filter((token) => log.includes(token)).length,
    };
    const totals = {};
    for (const row of rows) totals[row.verdict] = (totals[row.verdict] ?? 0) + 1;
    totals["same-pids-throughout"] = samePids && endAlive ? 1 : 0;
    const logTotals = analyse(log).counts;
    report({ stamp, controls, totals, grep, logTotals, startPids });
    console.log(`totals ${JSON.stringify(totals)}\ngrep ${JSON.stringify(grep)}\nlog ${JSON.stringify(logTotals)}`);
    const bad = rows.some((row) => row.verdict !== "PASS") || Object.values(grep).some(Boolean) || controls.some((item) => !item.detected) || !samePids || !endAlive;
    process.exitCode = bad ? 1 : 0;
  }
}

process.on("exit", () => { launcher?.kill("SIGTERM"); stub?.kill("SIGTERM"); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
await main();
