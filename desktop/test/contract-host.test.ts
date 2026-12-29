import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleHost } from "../scripts/stage-host.mjs";
import { assertBoundedSerializablePayload, STORED_VALUE_LIMITS } from "../src/security.js";

// Beside dist/host, so that the host finds the installed native packages as it does in an app.
const program = fileURLToPath(new URL(`../dist/host-test-${process.pid}/`, import.meta.url));
const SECRET = "5e".repeat(32);

/** The shell's side of the host protocol, as README.md describes it. */
class Shell {
  readonly events: any[] = [];
  readonly exit: Promise<number | null>;
  stderr = "";
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, (answer: any) => void>();
  private readonly watching = new Set<() => void>();
  private sequence = 0;
  constructor() {
    this.child = spawn("node", [join(program, "host.js")], { env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent" } });
    this.exit = new Promise((resolve) => this.child.once("close", resolve));
    let rest = "";
    this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line);
        if (message.event) this.events.push(message);
        else this.waiting.get(message.id)?.(message);
      }
      for (const look of this.watching) look();
    });
    this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => { this.stderr += chunk; });
    this.child.stdin.on("error", () => {});
  }
  get pid() { return this.child.pid!; }
  write(text: string) { this.child.stdin.write(text); }
  end() { this.child.stdin.end(); }
  signal(name: NodeJS.Signals) { this.child.kill(name); }
  async request(method: string, params?: unknown): Promise<any> {
    const id = ++this.sequence;
    const answered = new Promise<any>((resolve) => this.waiting.set(id, resolve));
    this.write(`${JSON.stringify({ id, method, params })}\n`);
    const answer = await Promise.race([answered, this.exit.then((code) => ({ ok: false, error: { message: `ended with ${code}: ${this.stderr}` } }))]);
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result;
  }
  async event(name: string): Promise<any> {
    return new Promise((resolve) => {
      const look = () => {
        const found = this.events.find(({ event }) => event === name);
        if (found) { this.watching.delete(look); resolve(found.payload); }
      };
      this.watching.add(look);
      look();
    });
  }
}

beforeAll(async () => { await bundleHost(program); });
afterAll(async () => { await rm(program, { recursive: true, force: true }); });

let shell: Shell;
let data: string;
beforeEach(async () => {
  data = await realpath(await mkdtemp(join(tmpdir(), "keating-host-")));
  shell = new Shell();
});
afterEach(async () => {
  shell.signal("SIGKILL");
  await shell.exit;
  await rm(data, { recursive: true, force: true });
});
const open = (host = shell) => host.request("store.open", { directory: join(data, "p2p"), secret: SECRET, label: "desktop:test", network: false });

describe("the desktop host", () => {
  test("says which protocol it speaks, and answers nonsense without falling over", async () => {
    expect(await shell.event("host.ready")).toEqual({ version: 1 });
    await expect(shell.request("store.get", { storeName: "s", key: "k" })).rejects.toThrow("The store is not open.");
    await expect(shell.request("shell.exec", {})).rejects.toThrow("Host service is not known.");
    await expect(shell.request("constructor.call", {})).rejects.toThrow("Host service is not known.");
    await expect(shell.request("store", {})).rejects.toThrow("Host service is not known.");
    await expect(shell.request("store.get", [])).rejects.toThrow("Host parameters are invalid.");
    shell.write("nonsense\n\n{}\n");
    await open();
    await expect(shell.request("store.drop", {})).rejects.toThrow("Store operation is not known.");
    await expect(open()).rejects.toThrow("The store is already open.");
  });

  test("keeps what a learner saves, line separators included, and finds it after a restart", async () => {
    await open();
    const lesson = { title: "Tides", text: "one\u2028two\u2029three\nfour 🌊", steps: [1, 2, { done: false }] };
    await shell.request("store.set", { storeName: "sessions", key: "s1", value: lesson });
    await shell.request("store.batch", { mutations: [
      { type: "put", store: "sessions-metadata", key: "s1", value: { id: "s1", lastModified: 2 } },
      { type: "put", store: "sessions-metadata", key: "s0", value: { id: "s0", lastModified: 1 } },
      { type: "put", store: "sessions", key: "gone", value: 1 }, { type: "del", store: "sessions", key: "gone" },
    ] });
    const read = async (host: Shell) => Promise.all([
      host.request("store.get", { storeName: "sessions", key: "s1" }), host.request("store.get", { storeName: "sessions", key: "gone" }),
      host.request("store.has", { storeName: "sessions", key: "s1" }), host.request("store.has", { storeName: "sessions", key: "gone" }),
      host.request("store.keys", { storeName: "sessions", prefix: null }), host.request("store.keys", { storeName: "sessions", prefix: "x" }),
      host.request("store.getAllFromIndex", { storeName: "sessions-metadata", indexName: "lastModified", direction: "desc" }),
    ]);
    const expected = [lesson, null, true, false, ["s1"], [], [{ id: "s1", lastModified: 2 }, { id: "s0", lastModified: 1 }]];
    expect(await read(shell)).toEqual(expected);
    expect(await shell.event("store.stats")).toMatchObject({ peers: 0 });
    await shell.request("close");
    expect(await shell.exit).toBe(0);

    const second = new Shell();
    try {
      await open(second);
      expect(await read(second)).toEqual(expected);
      await second.request("store.clear", { storeName: "sessions" });
      expect(await second.request("store.keys", { storeName: "sessions" })).toEqual([]);
    } finally { second.signal("SIGKILL"); await second.exit; }
  }, 20_000);

  test("keeps the longest lesson that a page may save", async () => {
    await open();
    const lesson = { messages: Array.from({ length: 13 }, (_, index) => ({ role: "assistant", content: String(index % 10).repeat(1024 * 1024) })) };
    const summary = { id: "s1", searchText: "x".repeat(1024 * 1024 - 1000) };
    assertBoundedSerializablePayload({ mutations: [lesson, summary] }, STORED_VALUE_LIMITS);
    await shell.request("store.batch", { mutations: [
      { type: "put", store: "sessions", key: "s1", value: lesson }, { type: "put", store: "sessions-metadata", key: "s1", value: summary },
    ] });
    expect(Bun.deepEquals(await shell.request("store.get", { storeName: "sessions", key: "s1" }), lesson)).toBe(true);
  }, 20_000);

  test("answers a hundred requests that arrive in one piece", async () => {
    await open();
    await Promise.all(Array.from({ length: 100 }, (_, index) => shell.request("store.set", { storeName: "numbers", key: `n${index}`, value: index })));
    expect(await Promise.all(Array.from({ length: 100 }, (_, index) => shell.request("store.get", { storeName: "numbers", key: `n${index}` })))).toEqual(Array.from({ length: 100 }, (_, index) => index));
  });

  test("takes the learner's secret over standard input only, and never repeats it", async () => {
    await open();
    if (process.platform === "linux") {
      const seen = `${await readFile(`/proc/${shell.pid}/cmdline`, "utf8")}\n${await readFile(`/proc/${shell.pid}/environ`, "utf8")}`;
      expect(seen).not.toContain(SECRET);
    }
    const second = new Shell();
    try {
      for (const secret of ["not hexadecimal", SECRET.slice(2), undefined]) {
        await expect(second.request("store.open", { directory: join(data, "other"), secret, network: false })).rejects.toThrow("The store needs a secret of 32 bytes.");
      }
    } finally { second.signal("SIGKILL"); await second.exit; }
    expect(shell.stderr + second.stderr).not.toContain(SECRET);
  });

  test("runs the local server with the named environment and nothing else", async () => {
    const entry = join(data, "nitro", "server", "index.mjs");
    await mkdir(join(data, "nitro", "server"), { recursive: true });
    await writeFile(entry, `
      import { createServer } from "node:http";
      import { readFileSync } from "node:fs";
      console.log("a server may print");
      const about = { env: { ...process.env }, near: readFileSync("near.txt", "utf8") };
      createServer((request, response) => {
        if (request.url === "/end") setTimeout(() => process.exit(3), 10);
        response.end(JSON.stringify(request.url === "/chat" ? {} : about));
      }).listen(Number(process.env.NITRO_PORT), process.env.NITRO_HOST);
    `);
    await writeFile(join(data, "nitro", "near.txt"), "found");
    const port = await new Promise<number>((resolve) => { const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); }); });
    const environment = { NITRO_HOST: "127.0.0.1", NITRO_PORT: String(port), PATH: "/usr/bin", KEATING_COURSES_STORAGE_DIR: "/data" };
    await open();
    expect(await shell.request("server.start", { entry, environment })).toEqual({ origin: `http://127.0.0.1:${port}` });
    await expect(shell.request("server.start", { entry, environment })).rejects.toThrow("The server is already running.");
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({ env: environment, near: "found" });
    // The store beside it goes on working, also when the server ends by itself.
    await fetch(`http://127.0.0.1:${port}/end`);
    expect(await shell.event("server.exit")).toEqual({ code: 3 });
    await shell.request("store.set", { storeName: "s", key: "k", value: 1 });
    expect(await shell.request("store.get", { storeName: "s", key: "k" })).toBe(1);
    await expect(shell.request("server.start", { entry: join(data, "missing.mjs"), environment })).rejects.toThrow();
    await expect(shell.request("server.start", { entry, environment: { NITRO_PORT: 1 } })).rejects.toThrow("The server needs an environment of text values.");
  }, 20_000);

  test("never takes another program on the port for its own server", async () => {
    const entry = join(data, "server", "index.mjs");
    await mkdir(join(data, "server"));
    await writeFile(entry, `
      import { createServer } from "node:http";
      // Slow to open, so that the stranger answers first.
      await new Promise((resolve) => setTimeout(resolve, 300));
      createServer((request, response) => response.end("{}")).listen(Number(process.env.NITRO_PORT), process.env.NITRO_HOST);
    `);
    let visits = 0;
    const stranger = createHttpServer((_request, response) => { visits += 1; response.end("{}"); });
    const port = await new Promise<number>((resolve) => stranger.listen(0, "127.0.0.1", () => resolve((stranger.address() as { port: number }).port)));
    const environment = { NITRO_HOST: "127.0.0.1", NITRO_PORT: String(port) };
    await expect(shell.request("server.start", { entry, environment })).rejects.toThrow("The server's port is already in use.");
    expect(visits).toBe(0);
    await new Promise((resolve) => stranger.close(resolve));
    // The same port works once it is free, and a server that never opens it is given up.
    expect(await shell.request("server.start", { entry, environment })).toEqual({ origin: `http://127.0.0.1:${port}` });
    await shell.request("server.stop");
    await writeFile(entry, "setInterval(() => {}, 1000);");
    await expect(shell.request("server.start", { entry, environment, timeoutMs: 200 })).rejects.toThrow("did not become ready in time");
  }, 20_000);

  test("answers for Needle and Julia before anything is installed", async () => {
    await expect(shell.request("needle.status")).rejects.toThrow("needle_runtime_unavailable");
    await expect(shell.request("julia.status")).rejects.toThrow("Julia is not available.");
    await shell.request("needle.open", { workspace: join(data, "workspace") });
    await shell.request("julia.open", { directory: join(data, "julia") });
    expect(await shell.request("needle.status")).toMatchObject({ available: false, installed: false, downloading: false });
    expect(await shell.request("needle.embed", { texts: ["tides"] })).toBeNull();
    await expect(shell.request("needle.embed", { texts: [] })).rejects.toThrow("needle_request_invalid");
    expect(await shell.request("julia.status")).toMatchObject({ installed: false, downloading: false });
    expect(await shell.request("julia.scoreLabels", { request: { modelId: "another" } })).toBeNull();
    await shell.request("julia.cancelScoring", { requestId: "none" });
    await shell.request("julia.unload");
  }, 20_000);

  test("ends when its parent goes away, and when it is told to", async () => {
    await open();
    await shell.request("store.set", { storeName: "s", key: "k", value: "kept" });
    shell.end();
    expect(await shell.exit).toBe(0);
    if (process.platform !== "win32") {
      const second = new Shell();
      await open(second);
      expect(await second.request("store.get", { storeName: "s", key: "k" })).toBe("kept");
      second.signal("SIGINT");
      expect(await second.request("store.has", { storeName: "s", key: "k" })).toBe(true);
      second.signal("SIGTERM");
      expect(await second.exit).toBe(0);
    }
  }, 20_000);

  test("gives up on a line that never ends", async () => {
    await shell.event("host.ready");
    for (let index = 0; index < 33; index += 1) shell.write("x".repeat(1024 * 1024));
    expect(await shell.exit).toBe(0);
  }, 20_000);
});
