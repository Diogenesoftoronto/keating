import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a terminal that closes and stops the relay hangs up on Pi once, so Pi can save how the session ended", async () => {
  const directory = await mkdtemp(join(tmpdir(), "keating-relay-"));
  const [preload, log, address] = ["node-pty.ts", "log", "relay.sock"].map((name) => join(directory, name));
  await writeFile(log!, "");
  // Pi takes a moment to write the learner's record after the hangup.
  await writeFile(preload!, `
    import { plugin } from "bun";
    import { appendFileSync } from "node:fs";
    plugin({ name: "node-pty", setup: (build) => { build.module("node-pty", () => ({ loader: "object", exports: { spawn: () => {
      let exited = () => {};
      return { onData: () => ({ dispose() {} }), onExit: (listener) => { exited = listener; }, write() {},
        kill() { appendFileSync(${JSON.stringify(log)}, "hangup\\n"); setTimeout(() => exited({ exitCode: 0 }), 300); } };
    } } })); } });`);
  let connected!: (socket: Socket) => void;
  const connection = new Promise<Socket>((resolve) => { connected = resolve; });
  const server = createServer(connected);
  try {
    await new Promise<void>((resolve) => server.listen(address, resolve));
    const relay = Bun.spawn([process.execPath, "--preload", preload!, join(import.meta.dir, "../src/runtime/pi-pty-relay.ts"), address!, "/tmp/pi-rpc-entry.js"], { stdout: "ignore", stderr: "inherit" });
    const socket = await connection;
    await Bun.sleep(200);
    socket.destroy();
    await Bun.sleep(50);
    relay.kill("SIGTERM");
    expect(await relay.exited).toBe(0);
    expect(await readFile(log!, "utf8")).toBe("hangup\n");
  } finally { server.close(); await rm(directory, { recursive: true, force: true }); }
}, 20_000);
