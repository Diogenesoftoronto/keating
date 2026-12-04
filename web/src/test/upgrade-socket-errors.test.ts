import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import config from "../../nitro.config";
// web/tsconfig.json leaves out server/**; importing the guard and (type-only, so Nitro does not
// run here) the plugin brings both into `tsc`.
import type upgradeSocketPlugin from "../../server/plugins/upgrade-socket-errors";
import { guardUpgradeSockets } from "../../server/utils/upgrade-socket-errors";

// Production runs on Node, whose upgrade sockets and diagnostics channels Bun
// does not reproduce, so the scenario runs in a Node child.
const SCENARIO = `
import http from "node:http";
import net from "node:net";
import { guardUpgradeSockets } from "./guard.mjs";
const logs = [];
const warnings = [];
process.on("warning", (warning) => warnings.push(warning.name));
if (process.argv[2] === "guarded") guardUpgradeSockets((message) => logs.push(message));
// "default": the production call, logging with its default logger (stdout).
if (process.argv[2] === "default") guardUpgradeSockets();
// "late": the upgrade handler is added only after listen() has finished, as with no host configured.
const late = process.argv[3] === "late";
let uncaught = 0;
process.on("uncaughtException", () => uncaught++);
const upgrade = "GET / HTTP/1.1\\r\\nHost: x\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n";
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
const close = (server) => new Promise((done) => server.close(done));
const leave = (port) => new Promise((done) => {
  const socket = net.connect(port, "127.0.0.1", () => socket.write(upgrade, () => { socket.resetAndDestroy(); setTimeout(done, 30); }));
  socket.on("error", () => {});
});
const stay = (port) => new Promise((done) => {
  let received = "";
  const socket = net.connect(port, "127.0.0.1", () => socket.write(upgrade));
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => { received += chunk; if (received.endsWith("end")) socket.destroy(); });
  socket.on("close", () => done(received));
});
// Clients leaving mid-upgrade against a server; returns how many exceptions went uncaught.
const leaks = async (server) => {
  const before = uncaught;
  for (let attempt = 0; attempt < 10; attempt++) await leave(server.address().port);
  return uncaught - before;
};
const counts = (server) => ({ upgrade: server.listenerCount("upgrade"), newListener: server.listenerCount("newListener") });
// A refusal written to the raw socket after some work, as crossws does it.
const upgrades = http.createServer();
const refuse = (_request, socket) => setTimeout(() => { socket.write("HTTP/1.1 401 Unauthorized\\r\\n\\r\\n"); socket.end("end"); }, 15);
if (!late) upgrades.on("upgrade", refuse);
const port = await listen(upgrades);
if (late) upgrades.on("upgrade", refuse);
// Right after the app's handler arrives: one guard, and the pending hook gone.
const lateCounts = counts(upgrades);
// The guard must run before the app's handler, so it is in place even if that handler throws.
const appIndex = upgrades.listeners("upgrade").indexOf(refuse);
for (let attempt = 0; attempt < 30; attempt++) await leave(port);
const stayed = await stay(port);
// Listening again (a restart on the same server) must not add a second guard or leave a hook behind.
await close(upgrades);
await listen(upgrades);
const relisten = counts(upgrades);
await close(upgrades);
const plain = http.createServer((_request, response) => response.end("end"));
const plainReply = await stay(await listen(plain));
// A server without upgrade handling that listens many times keeps one pending hook, not one per listen.
for (let round = 0; round < 15; round++) { await close(plain); await listen(plain); }
const plainCounts = counts(plain);
await close(plain);
// A second server with upgrade handling is guarded (and logged) on its own.
const second = http.createServer();
second.on("upgrade", refuse);
await listen(second);
const secondIndex = second.listeners("upgrade").indexOf(refuse);
await close(second);
// removeAllListeners() drops the guard or the pending hook; the next listen must restore it.
const stripped = http.createServer();
stripped.on("upgrade", refuse);
await listen(stripped);
stripped.removeAllListeners("upgrade");
stripped.on("upgrade", refuse);
await close(stripped);
await listen(stripped);
const strippedIndex = stripped.listeners("upgrade").indexOf(refuse);
const strippedLeaks = await leaks(stripped);
await close(stripped);
const reset = http.createServer();
await listen(reset);
reset.removeAllListeners("newListener");
await close(reset);
await listen(reset);
reset.on("upgrade", refuse);
const resetIndex = reset.listeners("upgrade").indexOf(refuse);
const resetLeaks = await leaks(reset);
await close(reset);
console.log(JSON.stringify({
  uncaught, stayed, appIndex, relisten, plainCounts, logs, warnings, secondIndex, strippedIndex, resetIndex,
  lateCounts, strippedLeaks, resetLeaks, plainStatus: plainReply.split("\\r\\n")[0],
}));
process.exit(0);
`;

type Counts = { upgrade: number; newListener: number };
type Outcome = {
  uncaught: number; stayed: string; appIndex: number; relisten: Counts; plainCounts: Counts;
  logs: string[]; warnings: string[]; plainStatus: string;
  secondIndex: number; strippedIndex: number; resetIndex: number; stdout: string[];
  lateCounts: Counts; strippedLeaks: number; resetLeaks: number;
};

function run(mode: "guarded" | "unguarded" | "default", order: "early" | "late" = "early") {
  const directory = mkdtempSync(join(tmpdir(), "keating-upgrade-"));
  try {
    const source = readFileSync(new URL("../../server/utils/upgrade-socket-errors.ts", import.meta.url), "utf8");
    writeFileSync(join(directory, "guard.mjs"), new Bun.Transpiler({ loader: "ts" }).transformSync(source));
    writeFileSync(join(directory, "scenario.mjs"), SCENARIO);
    const child = spawnSync("node", ["scenario.mjs", mode, order], { cwd: directory, encoding: "utf8", timeout: 45_000 });
    expect(child.signal, `scenario killed (hung or looping): ${child.stderr.slice(-500)}`).toBeNull();
    expect(child.status, child.stderr).toBe(0);
    const lines = child.stdout.trim().split("\n");
    return { ...JSON.parse(lines.at(-1)!), stdout: lines.slice(0, -1) } as Outcome;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const REFUSAL = "HTTP/1.1 401 Unauthorized\r\n\r\nend";
const ATTACHED = "[keating] upgrade socket error guard attached";
// Each test spawns Node twice (about 2 s each when idle); allow for a loaded machine.
const SCENARIO_TIMEOUT = 120_000;

function expectGuarded(guarded: Outcome, unguarded: Outcome) {
  expect(guarded.uncaught).toBe(0);
  expect(guarded.stayed).toBe(REFUSAL);
  // Guard first, then the app's handler.
  expect(guarded.appIndex).toBe(1);
  // One guard after a restart, and no leftover newListener hook.
  expect(guarded.relisten).toEqual({ upgrade: unguarded.relisten.upgrade + 1, newListener: unguarded.relisten.newListener });
  // One line per attach: the first server (not again on its restart), the second, the stripped
  // server twice (before and after removeAllListeners), and the reset server.
  expect(guarded.logs).toEqual(Array(5).fill(ATTACHED));
  expect(guarded.secondIndex).toBe(1);
  // After removeAllListeners(), the next listen guards the server again, and the guard works.
  expect(guarded.strippedIndex).toBe(1);
  expect(guarded.resetIndex).toBe(1);
  expect(guarded.strippedLeaks).toBe(0);
  expect(guarded.resetLeaks).toBe(0);
  expect(guarded.lateCounts).toEqual({ upgrade: unguarded.lateCounts.upgrade + 1, newListener: unguarded.lateCounts.newListener });
  // A server without upgrade handling must not gain it, and repeated listens leave one pending hook.
  expect(guarded.plainCounts).toEqual({ upgrade: 0, newListener: unguarded.plainCounts.newListener + 1 });
  expect(guarded.warnings).not.toContain("MaxListenersExceededWarning");
  expect(guarded.plainStatus).toBe("HTTP/1.1 200 OK");
}

test("a client leaving mid-upgrade raises nothing, and a client that stays is answered as before", () => {
  // The control shows the scenario really produces the failure.
  const unguarded = run("unguarded");
  expect(unguarded.uncaught).toBeGreaterThan(0);
  expect(unguarded.stayed).toBe(REFUSAL);
  expect(unguarded.appIndex).toBe(0);
  // The controls for the re-guarded servers really leak without the guard.
  expect(unguarded.strippedLeaks).toBeGreaterThan(0);
  expect(unguarded.resetLeaks).toBeGreaterThan(0);
  expectGuarded(run("guarded"), unguarded);
}, SCENARIO_TIMEOUT);

test("the guard also covers a server whose upgrade handler is added after listen() (no host configured)", () => {
  const unguarded = run("unguarded", "late");
  expect(unguarded.uncaught).toBeGreaterThan(0);
  expect(unguarded.stayed).toBe(REFUSAL);
  expectGuarded(run("guarded", "late"), unguarded);
}, SCENARIO_TIMEOUT);

test("the production call logs each attach with the default logger", () => {
  const outcome = run("default");
  expect(outcome.uncaught).toBe(0);
  expect(outcome.stdout).toEqual(Array(5).fill(ATTACHED));
}, SCENARIO_TIMEOUT);

test("the guard plugin is registered", () => {
  expect(typeof guardUpgradeSockets).toBe("function");
  expect(config.plugins).toContain("server/plugins/upgrade-socket-errors.ts");
});
