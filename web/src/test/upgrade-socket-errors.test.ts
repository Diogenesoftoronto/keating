import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import config from "../../nitro.config";

// Production runs on Node, whose upgrade sockets and diagnostics channels Bun
// does not reproduce, so the scenario runs in a Node child.
const SCENARIO = `
import http from "node:http";
import net from "node:net";
import { guardUpgradeSockets } from "./guard.mjs";
if (process.argv[2] === "guarded") guardUpgradeSockets();
// "late": the upgrade handler is added only after listen() has finished, as with no host configured.
const late = process.argv[3] === "late";
let uncaught = 0;
process.on("uncaughtException", () => uncaught++);
const upgrade = "GET / HTTP/1.1\\r\\nHost: x\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n";
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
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
// A refusal written to the raw socket after some work, as crossws does it.
const upgrades = http.createServer();
const refuse = (_request, socket) => setTimeout(() => { socket.write("HTTP/1.1 401 Unauthorized\\r\\n\\r\\n"); socket.end("end"); }, 15);
if (!late) upgrades.on("upgrade", refuse);
const port = await listen(upgrades);
if (late) upgrades.on("upgrade", refuse);
for (let attempt = 0; attempt < 30; attempt++) await leave(port);
const stayed = await stay(port);
const plain = http.createServer((_request, response) => response.end("end"));
const plainReply = await stay(await listen(plain));
console.log(JSON.stringify({ uncaught, stayed, plainStatus: plainReply.split("\\r\\n")[0], plainListeners: plain.listenerCount("upgrade") }));
process.exit(0);
`;

function run(mode: "guarded" | "unguarded", order: "early" | "late" = "early") {
  const directory = mkdtempSync(join(tmpdir(), "keating-upgrade-"));
  try {
    const source = readFileSync(new URL("../../server/utils/upgrade-socket-errors.ts", import.meta.url), "utf8");
    writeFileSync(join(directory, "guard.mjs"), new Bun.Transpiler({ loader: "ts" }).transformSync(source));
    writeFileSync(join(directory, "scenario.mjs"), SCENARIO);
    const child = spawnSync("node", ["scenario.mjs", mode, order], { cwd: directory, encoding: "utf8", timeout: 20_000 });
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout) as { uncaught: number; stayed: string; plainStatus: string; plainListeners: number };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const REFUSAL = "HTTP/1.1 401 Unauthorized\r\n\r\nend";

test("a client leaving mid-upgrade raises nothing, and a client that stays is answered as before", () => {
  // The control shows the scenario really produces the failure.
  const unguarded = run("unguarded");
  expect(unguarded.uncaught).toBeGreaterThan(0);
  expect(unguarded.stayed).toBe(REFUSAL);

  const guarded = run("guarded");
  expect(guarded.uncaught).toBe(0);
  expect(guarded.stayed).toBe(REFUSAL);
  // A server without upgrade handling must not gain it.
  expect(guarded.plainListeners).toBe(0);
  expect(guarded.plainStatus).toBe("HTTP/1.1 200 OK");
});

test("the guard also covers a server whose upgrade handler is added after listen() (no host configured)", () => {
  const unguarded = run("unguarded", "late");
  expect(unguarded.uncaught).toBeGreaterThan(0);
  expect(unguarded.stayed).toBe(REFUSAL);

  const guarded = run("guarded", "late");
  expect(guarded.uncaught).toBe(0);
  expect(guarded.stayed).toBe(REFUSAL);
  expect(guarded.plainListeners).toBe(0);
  expect(guarded.plainStatus).toBe("HTTP/1.1 200 OK");
});

test("the guard plugin is registered", () => {
  expect(config.plugins).toContain("server/plugins/upgrade-socket-errors.ts");
});
