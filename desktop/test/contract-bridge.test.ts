import { beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cases, contractDirectory } from "./support/contract.js";

const KEY = "8f0c5b1e6a7d4c3b2a190817263544536271809fa0b1c2d3e4f5061728394a5b";
const ORIGIN = "http://127.0.0.1:43117";
const RECEIVER = "__keatingShell";
const source = readFileSync(join(contractDirectory, "bridge.js"), "utf8");
const models = JSON.parse(readFileSync(join(contractDirectory, "offline-models.json"), "utf8"));

interface Call { bridge: string; method: string; params?: any }
/** What a page sees, and the two things a shell does: answer a call, and tell the page something. */
interface Shell {
  page: any;
  calls: Call[];
  answer: (call: Call) => unknown;
  event(name: "peerstats" | "oauth-callback", payload: unknown): void;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs the injected script the way README.md tells a shell to. */
function openBridge({ origin = ORIGIN, frame = false, post, later = queueMicrotask }: { origin?: string; frame?: boolean; post?: (text: string) => void; later?: (task: () => void) => void } = {}) {
  const page: any = { location: { origin } };
  page.window = page;
  page.top = frame ? {} : page;
  const sent: string[] = [];
  const config = { key: KEY, origin: ORIGIN, receiver: RECEIVER, supportedModels: models.tutors, supportedJudgementModels: models.judges };
  const send = post ?? ((text: string) => { sent.push(text); });
  new Function("window", "post", "queueMicrotask", `${source}\ninstallKeatingBridge(${JSON.stringify(config)}, post);`)(page, send, later);
  const receive = (message: unknown) => page[RECEIVER]?.(JSON.stringify(message));
  return { page, sent, receive };
}
function read(text: string): any {
  expect(text.startsWith(KEY)).toBe(true);
  return JSON.parse(text.slice(KEY.length));
}

function contractShell(): Shell {
  const calls: Call[] = [];
  const shell: Shell = { page: undefined, calls, answer: () => undefined, event: (event, payload) => opened.receive({ event, payload }) };
  const opened = openBridge({ post: (text) => {
    const { id, bridge, method, params } = read(text);
    if (bridge === "channel") return;
    calls.push({ bridge, method, params });
    queueMicrotask(async () => {
      try { opened.receive({ id, ok: true, result: await shell.answer({ bridge, method, params }) }); }
      catch (error) { opened.receive({ id, ok: false, error: { message: (error as Error).message } }); }
    });
  } });
  shell.page = opened.page;
  return shell;
}

let listeners: Map<string, Set<(event: unknown, value: unknown) => void>>;
let exposed: Record<string, unknown>;
let invoke: (channel: string, ...values: any[]) => Promise<unknown>;
mock.module("electron", () => ({
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api; } },
  ipcRenderer: {
    invoke: (channel: string, ...values: unknown[]) => invoke(channel, ...values),
    on: (channel: string, listener: any) => { const set = listeners.get(channel) ?? new Set(); listeners.set(channel, set.add(listener)); },
    removeListener: (channel: string, listener: any) => { listeners.get(channel)?.delete(listener); },
  },
}));
let copies = 0;
async function electronShell(): Promise<Shell> {
  listeners = new Map();
  exposed = {};
  const calls: Call[] = [];
  const shell: Shell = { page: exposed, calls, answer: () => undefined, event: (name, payload) => {
    const [channel, value] = name === "peerstats" ? ["keating:p2p:event", { type: "peerstats", payload }] : ["keating:oauth-callback", payload];
    for (const listener of [...(listeners.get(channel as string) ?? [])]) listener({}, value);
  } };
  const plain = (value: any) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const ask = async (bridge: string, method: string, params?: any) => { const call = { bridge, method, params: plain(params) }; calls.push(call); return shell.answer(call); };
  invoke = async (channel, first, second) => {
    switch (channel) {
      case "keating:p2p:rpc": case "keating:credentials:rpc":
        try { return { id: first.id, ok: true, result: await ask(channel.split(":")[1]!, first.method, first.params) }; }
        catch (error) { return { id: first.id, ok: false, error: { message: (error as Error).message } }; }
      case "keating:oauth:prepare": return ask("desktop", "prepareOAuthCallback", { state: first, provider: second });
      case "keating:oauth:cancel": return ask("desktop", "cancelOAuthCallback");
      case "keating:native:rpc": return first.operation === "runtime.info" ? ask("desktop", "getNativeRuntime") : ask("desktop", "executeNative", first);
      case "keating:offline:rpc": {
        const name = ["generate", "scoreLabels"].includes(first) ? "request" : first === "cancelScoring" ? "requestId" : ["status", "download", "cancelDownload", "remove"].includes(first) ? "modelId" : undefined;
        return ask("offline", first, name && { [name]: second });
      }
      default: throw new Error(`Unexpected channel ${channel}`);
    }
  };
  await import(`../src/preload.cts?copy=${++copies}`);
  return shell;
}

for (const [name, open] of [["the Electron preload", electronShell], ["the injected script", async () => contractShell()]] as const) {
  describe(`the page's desktop objects from ${name}`, () => {
    let shell: Shell;
    beforeEach(async () => { shell = await open(); });

    test("names every object and every function", () => {
      const shape = Object.fromEntries(["keatingP2P", "keatingCredentials", "keatingDesktop", "keatingOffline"].map((object) => [object, Object.keys(shell.page[object]).sort()]));
      expect(shape).toEqual({
        keatingP2P: ["call", "onPeerStats"],
        keatingCredentials: ["clear", "delete", "get", "has", "keys", "set", "status"],
        keatingDesktop: ["cancelOAuthCallback", "executeNative", "getNativeRuntime", "onOAuthCallback", "prepareOAuthCallback"],
        keatingOffline: ["cancelDownload", "cancelGeneration", "cancelScoring", "download", "generate", "remove", "scoreLabels", "status", "supportedJudgementModels", "supportedModels", "unloadJudgement"],
      });
      expect([...shell.page.keatingOffline.supportedModels]).toEqual(models.tutors);
      expect([...shell.page.keatingOffline.supportedJudgementModels]).toEqual(models.judges);
    });

    test("carries every call with its parameters, and its answer back", async () => {
      const { keatingP2P, keatingCredentials, keatingDesktop, keatingOffline } = shell.page;
      shell.answer = ({ method }) => ({ answered: method });
      const request = { prompt: "Why?", modelId: "m", media: [{ turn: 0, type: "image", data: "aGk=", mimeType: "image/png" }] };
      const answers = await Promise.all([
        keatingP2P.call("get", { storeName: "sessions", key: "s1" }), keatingP2P.call("stats"),
        keatingCredentials.status(), keatingCredentials.get("openai"), keatingCredentials.set("openai", "x"), keatingCredentials.delete("openai"), keatingCredentials.keys(), keatingCredentials.has("openai"), keatingCredentials.clear(),
        keatingDesktop.prepareOAuthCallback("state"), keatingDesktop.prepareOAuthCallback("state", "anthropic"), keatingDesktop.cancelOAuthCallback(), keatingDesktop.getNativeRuntime(), keatingDesktop.executeNative("fs.list", { path: "src" }), keatingDesktop.executeNative("process.list"),
        keatingOffline.status("m"), keatingOffline.status(), keatingOffline.download("m"), keatingOffline.cancelDownload("m"), keatingOffline.remove("m"), keatingOffline.generate(request), keatingOffline.cancelGeneration(), keatingOffline.scoreLabels({ requestId: "r" }), keatingOffline.cancelScoring("r"), keatingOffline.unloadJudgement(),
      ]);
      expect(answers).toEqual(shell.calls.map(({ method }) => ({ answered: method })));
      expect(shell.calls).toEqual([
        { bridge: "p2p", method: "get", params: { storeName: "sessions", key: "s1" } }, { bridge: "p2p", method: "stats", params: undefined },
        { bridge: "credentials", method: "status", params: undefined }, { bridge: "credentials", method: "get", params: { id: "openai" } }, { bridge: "credentials", method: "set", params: { id: "openai", value: "x" } }, { bridge: "credentials", method: "delete", params: { id: "openai" } }, { bridge: "credentials", method: "keys", params: undefined }, { bridge: "credentials", method: "has", params: { id: "openai" } }, { bridge: "credentials", method: "clear", params: undefined },
        { bridge: "desktop", method: "prepareOAuthCallback", params: { state: "state", provider: "openai-codex" } }, { bridge: "desktop", method: "prepareOAuthCallback", params: { state: "state", provider: "anthropic" } }, { bridge: "desktop", method: "cancelOAuthCallback", params: undefined }, { bridge: "desktop", method: "getNativeRuntime", params: undefined }, { bridge: "desktop", method: "executeNative", params: { operation: "fs.list", payload: { path: "src" } } }, { bridge: "desktop", method: "executeNative", params: { operation: "process.list" } },
        { bridge: "offline", method: "status", params: { modelId: "m" } }, { bridge: "offline", method: "status", params: {} }, { bridge: "offline", method: "download", params: { modelId: "m" } }, { bridge: "offline", method: "cancelDownload", params: { modelId: "m" } }, { bridge: "offline", method: "remove", params: { modelId: "m" } }, { bridge: "offline", method: "generate", params: { request } }, { bridge: "offline", method: "cancelGeneration", params: undefined }, { bridge: "offline", method: "scoreLabels", params: { request: { requestId: "r" } } }, { bridge: "offline", method: "cancelScoring", params: { requestId: "r" } }, { bridge: "offline", method: "unloadJudgement", params: undefined },
      ]);
    });

    test("keeps answers apart when they come back in another order", async () => {
      shell.answer = async ({ params }) => { await new Promise((resolve) => setTimeout(resolve, params.key === "slow" ? 20 : 0)); return params.key; };
      expect(await Promise.all(["slow", "quick"].map((key) => shell.page.keatingP2P.call("get", { storeName: "s", key })))).toEqual(["slow", "quick"]);
    });

    test("hands a refusal to the caller in the shell's words", async () => {
      shell.answer = ({ bridge }) => { throw new Error(`No ${bridge}.`); };
      const { keatingP2P, keatingCredentials, keatingDesktop, keatingOffline } = shell.page;
      await expect(keatingP2P.call("get", {})).rejects.toThrow("No p2p.");
      await expect(keatingCredentials.get("x")).rejects.toThrow("No credentials.");
      await expect(keatingDesktop.executeNative("fs.read", {})).rejects.toThrow("No desktop.");
      await expect(keatingOffline.generate({ prompt: "x" })).rejects.toThrow("No offline.");
      await expect(keatingP2P.call("get", 1n as any)).rejects.toThrow();
      await expect(keatingP2P.call("get", (() => {}) as any)).rejects.toThrow("JSON-compatible");
    });

    test("tells every listener about connected devices until it leaves", () => {
      const heard: unknown[] = [];
      const leave = shell.page.keatingP2P.onPeerStats((stats: unknown) => heard.push(["first", stats]));
      shell.page.keatingP2P.onPeerStats((stats: unknown) => heard.push(["second", stats]));
      shell.event("peerstats", { peers: 1 });
      leave();
      shell.event("peerstats", { peers: 2 });
      expect(heard).toEqual([["first", { peers: 1 }], ["second", { peers: 1 }], ["second", { peers: 2 }]]);
    });

    test("keeps a sign-in that arrives before the page listens, once", async () => {
      const url = "http://127.0.0.1:1455/auth/callback?code=abc&state=xyz";
      shell.event("oauth-callback", url);
      const heard: unknown[] = [];
      const leave = shell.page.keatingDesktop.onOAuthCallback((value: unknown) => heard.push(["first", value]));
      await settle();
      shell.page.keatingDesktop.onOAuthCallback((value: unknown) => heard.push(["second", value]));
      await settle();
      expect(heard).toEqual([["first", url]]);
      leave();
      shell.event("oauth-callback", url);
      expect(heard).toEqual([["first", url], ["second", url]]);
    });

    test("forgets a waiting sign-in when another begins or it is cancelled", async () => {
      const heard: unknown[] = [];
      for (const forget of ["prepareOAuthCallback", "cancelOAuthCallback"]) {
        shell.event("oauth-callback", "http://127.0.0.1:1455/auth/callback?code=abc&state=xyz");
        await shell.page.keatingDesktop[forget]("state");
        shell.page.keatingDesktop.onOAuthCallback((value: unknown) => heard.push(value))();
        await settle();
      }
      expect(heard).toEqual([]);
    });

    test("lets no address but a sign-in callback through", async () => {
      const heard: unknown[] = [];
      shell.page.keatingDesktop.onOAuthCallback((value: unknown) => heard.push(value));
      for (const value of [
        "https://evil.example/auth/callback?code=a", "http://127.0.0.1:1455/callback?code=a", "http://127.0.0.1:9999/auth/callback?code=a", "http://name@127.0.0.1:1455/auth/callback?code=a",
        "http://127.0.0.1:1455/auth/callback?code=a#b", "javascript:alert(1)", "", 7, null, { url: "x" }, `http://127.0.0.1:1455/auth/callback?code=${"a".repeat(4096)}`,
      ]) shell.event("oauth-callback", value);
      expect(heard).toEqual([]);
      for (const { port, path } of Object.values(cases("oauth").providers) as any[]) shell.event("oauth-callback", `http://127.0.0.1:${port}${path}?code=a&state=b`);
      expect(heard).toEqual(["http://127.0.0.1:1455/auth/callback?code=a&state=b", "http://127.0.0.1:53692/callback?code=a&state=b", "http://127.0.0.1:53693/notorganic/callback?code=a&state=b"]);
    });
  });
}

describe("the injected script on the raw channel", () => {
  test("starts only in the main frame of the app's own address", () => {
    for (const options of [{ frame: true }, { origin: "http://127.0.0.1:43118" }, { origin: "null" }, { frame: true, origin: "null" }]) {
      const { page, sent } = openBridge(options);
      expect(Object.keys(page).filter((name) => name.startsWith("keating"))).toEqual([]);
      expect(page[RECEIVER]).toBeUndefined();
      expect(sent).toEqual([]);
    }
  });

  test("says that it is ready, and never uses an id twice, even after a reload", async () => {
    const first = openBridge(), second = openBridge();
    expect(read(first.sent[0]!)).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}-0$/), bridge: "channel", method: "open" });
    void first.page.keatingP2P.call("stats");
    void first.page.keatingCredentials.status();
    void second.page.keatingP2P.call("stats");
    const ids = [...first.sent, ...second.sent].map((text) => read(text).id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("leaves the page nothing to replace, and no way to the key", () => {
    const { page } = openBridge();
    for (const name of ["keatingP2P", "keatingCredentials", "keatingDesktop", "keatingOffline", RECEIVER]) {
      const { writable, configurable } = Object.getOwnPropertyDescriptor(page, name)!;
      expect({ name, writable, configurable }).toEqual({ name, writable: false, configurable: false });
    }
    for (const name of ["keatingP2P", "keatingCredentials", "keatingDesktop", "keatingOffline"]) expect(Object.isFrozen(page[name])).toBe(true);
    expect(Object.isFrozen(page.keatingOffline.supportedModels)).toBe(true);
    const text = Object.values(page).flatMap((value: any) => typeof value === "function" ? [String(value)] : value && typeof value === "object" && value !== page && value !== page.location ? Object.values(value).map(String) : []);
    expect(text.join("\n")).not.toContain(KEY);
  });

  test("answers from a page before this one, unknown events and strange fields change nothing", async () => {
    const { page, sent, receive } = openBridge();
    const answer = page.keatingP2P.call("get", { storeName: "s", key: "k" });
    receive({ id: "0000000000000000-1", ok: true, result: "another page's" });
    receive({ event: "constructor", payload: {} });
    receive({ event: "toString", payload: {} });
    const { id } = read(sent.at(-1)!);
    page[RECEIVER](`{"id":${JSON.stringify(id)},"ok":true,"result":{"__proto__":{"admin":true},"text":"one\u2028two"}}`);
    const result = await answer;
    expect(result.admin).toBeUndefined();
    expect(Object.keys(result)).toEqual(["__proto__", "text"]);
    expect(({} as any).admin).toBeUndefined();
    receive({ id, ok: false, error: { message: "late" } });
  });

  test("refuses at once when the channel cannot carry the message", async () => {
    let open = true;
    const { page } = openBridge({ post: () => { if (!open) throw new Error("native detail: /home/learner"); } });
    open = false;
    await expect(page.keatingCredentials.keys()).rejects.toThrow("Secure credential storage failed");
    await expect(page.keatingDesktop.getNativeRuntime()).rejects.toThrow("The desktop app could not complete the request.");
  });

  test("one listener that fails does not keep a sign-in from the next", () => {
    const tasks: (() => void)[] = [];
    const { page, receive } = openBridge({ later: (task) => { tasks.push(task); } });
    const heard: unknown[] = [];
    page.keatingDesktop.onOAuthCallback(() => { throw new Error("listener"); });
    page.keatingDesktop.onOAuthCallback((value: unknown) => heard.push(value));
    receive({ event: "oauth-callback", payload: "http://127.0.0.1:1455/auth/callback?code=a&state=b" });
    expect(heard).toHaveLength(1);
    // The failure still reaches the page's own error reporting.
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!).toThrow("listener");
  });

  test("gives a late listener the last known number of devices", async () => {
    const { page, receive } = openBridge();
    receive({ event: "peerstats", payload: { peers: 3 } });
    const heard: unknown[] = [];
    page.keatingP2P.onPeerStats((stats: unknown) => heard.push(stats));
    await settle();
    expect(heard).toEqual([{ peers: 3 }]);
  });

  test("its messages are the ones the channel cases accept", () => {
    const { key, cases: list } = cases("channel");
    const accepted = list.filter((item: any) => item.request).map((item: any) => JSON.parse(item.text.replace("{key}", "")));
    const { page, sent } = openBridge();
    void page.keatingP2P.call("get", { storeName: "sessions", key: "s1" });
    void page.keatingCredentials.status();
    void page.keatingDesktop.getNativeRuntime();
    void page.keatingOffline.status();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.map((text) => ({ ...read(text), id: "" }))).toEqual(accepted.map((item: any) => ({ ...item, id: "" })));
  });
});
