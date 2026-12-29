import { afterAll, describe, expect, mock, test } from "bun:test";
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BONSAI_ENDPOINT, BONSAI_MODEL, BONSAI_MODEL_ID, BONSAI_PROJECTOR, BONSAI_RUNTIME_VERSION, bonsaiRuntimeAsset } from "../src/bonsai-runtime.js";
import { assertCredentialId, assertCredentialValue, CredentialVault } from "../src/credential-vault.js";
import { nativeProcessEnvironment, nativeWorkspacePath } from "../src/native-runtime.js";
import { desktopNavigationDestination, desktopNewWindowDestination } from "../src/navigation.js";
import { createOAuthCallbackAttempt, normalizedOAuthCallback, OAUTH_CALLBACK_PROVIDERS, validOAuthCallbackState, type DesktopOAuthProvider } from "../src/oauth-callback.js";
import { GEMMA_OFFLINE_MODEL, GEMMA_OFFLINE_MODEL_ID, OFFLINE_JUDGEMENT_MODEL_ID, OFFLINE_MODEL, offlineLabelRequest, offlineMessages, offlineRequest } from "../src/offline-contract.js";
import { OfflineRuntime, responseText } from "../src/offline-runtime.js";
import { isAllowedDesktopPermission } from "../src/permissions.js";
import { nitroEnvironment, resolveDesktopRuntimePaths } from "../src/runtime-paths.js";
import { assertBoundedSerializablePayload, createRequestIdTracker } from "../src/security.js";
import { cases, contractDirectory, expand, matches } from "./support/contract.js";
import { plant } from "./support/contract-tree.js";

const temporary: string[] = [];
afterAll(async () => { await Promise.all(temporary.map((path) => rm(path, { recursive: true, force: true }))); });
async function folder(): Promise<string> {
  const path = await realpath(await mkdtemp(join(tmpdir(), "keating-contract-")));
  temporary.push(path);
  return path;
}

/** Runs one case and says what came out in the words of the case files. */
async function outcome(run: () => unknown): Promise<{ result: unknown } | { error: string }> {
  try { return { result: await run() }; }
  catch (error) { return { error: (error as Error).message }; }
}
const short = (value: unknown) => { const text = JSON.stringify(value) ?? "nothing"; return text.length > 90 ? `${text.slice(0, 90)}…` : text; };
/** A whole file of cases is one test, and every case that went wrong is named. */
function expectNone(problems: string[]): void { expect(problems).toEqual([]); }

describe("the shared desktop cases hold for the Electron app", () => {
  test("addresses", () => {
    const { appOrigin, navigate, newWindow } = cases("navigation");
    const place = (destination: "app" | { browser: string } | null) => destination === "app" ? "app" : destination ? new URL(destination.browser).href : "refuse";
    expectNone([
      ...navigate.filter(({ url, to }: any) => place(desktopNavigationDestination(url, appOrigin)) !== to).map(({ url }: any) => `navigate ${url}`),
      ...newWindow.filter(({ url, to }: any) => place(desktopNewWindowDestination(url, appOrigin)) !== to).map(({ url }: any) => `new window ${url}`),
    ]);
  });

  test("camera, microphone and everything else a page may ask for", () => {
    const { appOrigin, cases: list } = cases("permissions");
    expectNone(list.filter((item: any) => isAllowedDesktopPermission({
      ownerMatches: item.ownWindow, permission: item.permission, requestingOrigin: item.origin, isMainFrame: item.mainFrame, mediaTypes: item.media,
    }, appOrigin) !== item.allow).map(short));
  });

  test("size and shape of a request", async () => {
    const problems: string[] = [];
    for (const item of cases("payloads").cases) {
      const answer = await outcome(() => assertBoundedSerializablePayload(expand(item.value)));
      if (("error" in answer ? answer.error : undefined) !== item.error) problems.push(`${item.name}: ${short(answer)}`);
    }
    expectNone(problems);
  });

  test("request ids that were used before", () => {
    for (const { limit, ids, fresh } of cases("request-ids").cases) {
      const tracker = createRequestIdTracker(limit);
      expect(ids.map((id: string) => tracker.claim(id))).toEqual(fresh);
    }
    const { limit } = cases("request-ids");
    const tracker = createRequestIdTracker();
    for (let index = 0; index < limit; index += 1) tracker.claim(String(index));
    expect(tracker.claim("0")).toBe(false);
    tracker.claim("one more");
    expect(tracker.claim("0")).toBe(true);
  });

  const origin = "http://127.0.0.1:43117";
  const handlers = new Map<string, (event: unknown, request: unknown) => Promise<any>>();
  mock.module("electron", () => ({ ipcMain: { handle: (channel: string, handler: any) => handlers.set(channel, handler), removeHandler: (channel: string) => handlers.delete(channel) } }));
  const contents = { id: 1, once() {}, removeListener() {}, send() {}, isDestroyed: () => false, getURL: () => origin };
  const window = { webContents: contents, once() {}, removeListener() {}, isDestroyed: () => false } as any;
  const event = { sender: contents, senderFrame: { url: `${origin}/chat` } };
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value));

  async function requests(channel: string, list: any[], calls: unknown[][]): Promise<string[]> {
    const problems: string[] = [];
    for (const [index, item] of list.entries()) {
      calls.length = 0;
      const request = expand({ method: item.method, ...("params" in item ? { params: item.params } : {}) });
      const answer = await handlers.get(channel)!(event, { id: `case-${index}`, ...request });
      const label = `${item.name ?? ""} ${short(request)}`;
      if (answer.id !== `case-${index}`) {
        // A request that could not be read has no id to answer to.
        if (!item.error || answer.id !== "") problems.push(`${label}: answered ${short(answer.id)}`);
      }
      if ((answer.ok ? undefined : answer.error.message) !== item.error) problems.push(`${label}: ${short(answer)}`);
      if (!matches(wire(calls), item.call ? [expand(item.call)] : [], true)) problems.push(`${label}: reached ${short(calls)}`);
    }
    return problems;
  }

  test("what the page may ask of the store", async () => {
    const { registerP2PIpc } = await import("../src/ipc.js");
    const { cases: list, failure, replay } = cases("store-requests");
    const calls: unknown[][] = [];
    let broken = false;
    const backend: any = Object.fromEntries(["get", "set", "delete", "keys", "getAllFromIndex", "clear", "has", "batch", "stats", "getQuotaInfo", "requestPersistence"].map((name) => [name, (...values: unknown[]) => {
      if (broken) throw new Error("EACCES: /home/learner/.config");
      calls.push([name, ...values.map((value) => value === undefined ? null : value)]);
      return null;
    }]));
    const stop = registerP2PIpc(window, backend, { appOrigin: origin });
    try {
      expectNone(await requests("keating:p2p:rpc", list, calls));
      const handle = handlers.get("keating:p2p:rpc")!;
      expect(await handle(event, { id: "case-0", method: "stats" })).toEqual({ id: "case-0", ok: false, error: { message: replay } });
      broken = true;
      expect(await handle(event, { id: "broken", method: "quota" })).toEqual({ id: "broken", ok: false, error: { message: failure.message } });
    } finally { stop(); }
  });

  test("what the page may ask of the credential service", async () => {
    const { registerCredentialIpc } = await import("../src/credential-ipc.js");
    const { requests: list, failure, replay } = cases("credentials");
    const calls: unknown[][] = [];
    let broken = false;
    const service: any = Object.fromEntries(["status", "get", "set", "delete", "keys", "has", "clear"].map((name) => [name, async (...values: unknown[]) => {
      if (broken) throw new Error("EACCES: /home/learner/.config");
      calls.push([name, ...values]);
      return null;
    }]));
    const stop = registerCredentialIpc(window, service, origin);
    try {
      expectNone(await requests("keating:credentials:rpc", list, calls));
      const handle = handlers.get("keating:credentials:rpc")!;
      expect(await handle(event, { id: "case-0", method: "status" })).toEqual({ id: "case-0", ok: false, error: { message: replay } });
      broken = true;
      expect(await handle(event, { id: "broken", method: "status" })).toEqual({ id: "broken", ok: false, error: { message: failure.message } });
    } finally { stop(); }
  });

  test("names and contents of credentials", () => {
    const { ids, values } = cases("credentials");
    const accepted = (check: () => unknown) => { try { check(); return true; } catch { return false; } };
    expectNone([
      ...ids.filter(({ id, valid }: any) => accepted(() => assertCredentialId(expand(id))) !== valid).map(short),
      ...values.filter(({ value, valid }: any) => accepted(() => assertCredentialValue(expand(value))) !== valid).map(short),
    ]);
  });

  test("the credential file", async () => {
    const { documents, files, written } = cases("vault");
    const codec = { isEncryptionAvailable: () => true, encryptString: () => new Uint8Array(Buffer.from("djExYWJj", "base64")), decryptString: () => "" };
    const problems = await Promise.all(documents.map(async (item: any) => {
      const path = join(await folder(), "credentials.v1.json");
      const text = item.text ?? JSON.stringify(expand(item.document)).padEnd(item.padTo ?? 0);
      await writeFile(path, text, { mode: 0o600 });
      const vault = new CredentialVault({ path, codec });
      const answer = await outcome(() => vault.keys());
      const right = item.error ? "error" in answer && answer.error === item.error
        : "result" in answer && (item.ids ? matches(answer.result, item.ids, true) : (answer.result as string[]).length === item.count);
      // A file that was refused is not replaced either.
      const change = item.error ? await outcome(() => vault.set("openai", "x")) : undefined;
      const kept = !item.error || (change && "error" in change && change.error === item.error && await readFile(path, "utf8") === text);
      return right && kept ? [] : [`${short(item)}: ${short(answer)}${kept ? "" : ", and the file was changed"}`];
    }));
    expectNone(problems.flat());

    if (process.platform !== "win32") {
      for (const item of files) {
        const directory = await folder();
        const path = join(directory, "credentials.v1.json");
        if (item.kind === "folder") await mkdir(path);
        else await writeFile(item.kind === "link" ? join(directory, "elsewhere") : path, documents[0].text, { mode: 0o600 });
        if (item.kind === "link") await symlink(join(directory, "elsewhere"), path);
        if (item.mode) await chmod(path, Number.parseInt(item.mode, 8));
        const answer = await outcome(() => new CredentialVault({ path, codec }).keys());
        expect(answer).toEqual(item.accepted ? { result: [] } : { error: item.error });
      }
    }

    const path = join(await folder(), "new", "credentials.v1.json");
    await new CredentialVault({ path, codec }).set("openai", "x");
    expect(await readFile(path, "utf8")).toBe(written.text);
    expect(JSON.parse(written.text)).toEqual(written.document);
    if (process.platform !== "win32") expect(((await lstat(path)).mode & 0o777).toString(8).padStart(4, "0")).toBe(written.mode);
  });

  test("Chromium's encryption, read with Node's own cryptography", () => {
    const { linux, macos, windows } = cases("safe-storage");
    const cbc = (part: any, prefix: string, rounds: number) => (ciphertext: string) => {
      const bytes = Buffer.from(ciphertext, "base64");
      if (bytes.subarray(0, 3).toString() !== prefix) throw new Error("prefix");
      const key = pbkdf2Sync(part.password, "saltysalt", rounds, 16, "sha1");
      expect(key.toString("hex")).toBe(part.key);
      const cipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
      return Buffer.concat([cipher.update(bytes.subarray(3)), cipher.final()]).toString("utf8");
    };
    const gcm = (ciphertext: string) => {
      const bytes = Buffer.from(ciphertext, "base64");
      if (bytes.subarray(0, 3).toString() !== "v10") throw new Error("prefix");
      const cipher = createDecipheriv("aes-256-gcm", Buffer.from(windows.key, "hex"), bytes.subarray(3, 15), { authTagLength: 16 });
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(15, -16)), cipher.final()]).toString("utf8");
    };
    for (const [part, read] of [[linux, cbc(linux, "v11", 1)], [macos, cbc(macos, "v10", 1003)], [windows, gcm]] as const) {
      for (const { plaintext, ciphertext } of part.cases) expect(read(ciphertext)).toBe(plaintext);
      for (const { ciphertext } of part.refused) expect(() => read(ciphertext)).toThrow();
    }
  });

  test.skipIf(process.platform === "win32")("paths in the workspace", async () => {
    const { tree, cases: list } = cases("workspace-paths");
    const home = await folder();
    const root = join(home, "workspace"), outside = join(home, "outside");
    await plant({ root, outside, tree });
    const problems: string[] = [];
    for (const item of list) {
      const path = expand(item.path);
      const asked = typeof path === "string" ? path.replace("{root}", root).replace("{outside}", outside) : path;
      const answer = await outcome(async () => relative(root, await nativeWorkspacePath(root, asked, item.allowRoot ?? true)));
      const right = item.fails ? "error" in answer : item.error ? "error" in answer && answer.error === item.error : "result" in answer && answer.result === item.to;
      if (!right) problems.push(`${short(item)}: ${short(answer)}`);
    }
    expectNone(problems);
  });

  const node = async (group: string) => {
    const script = fileURLToPath(new URL("./support/contract-node.ts", import.meta.url));
    const { stdout } = await promisify(execFile)("node", ["--no-warnings", "--experimental-transform-types", script, group], { timeout: 50_000 });
    return JSON.parse(stdout) as { steps: number; problems: string[] };
  };
  test.skipIf(process.platform === "win32")("workspace operations and programs", async () => {
    const { steps, problems } = await node("workspace");
    expectNone(problems);
    expect(steps).toBeGreaterThan(100);
  }, 60_000);
  test("sign-in requests on a real socket", async () => {
    const { steps, problems } = await node("sign-in");
    expectNone(problems);
    expect(steps).toBe(cases("oauth").requests.cases.length);
  }, 60_000);

  test("the environment of programs and of the local server", async () => {
    const { inherited, workspace, server } = cases("environment");
    const own = process.env;
    const inside = async (parent: Record<string, string>, run: () => unknown) => {
      process.env = { ...parent };
      try { return await outcome(run); } finally { process.env = own; }
    };
    const problems: string[] = [];
    for (const item of workspace) {
      const answer = await inside(item.parent, () => nativeProcessEnvironment(expand(item.extra)));
      const right = item.error ? "error" in answer && answer.error === item.error
        : "result" in answer && (item.result ? matches(answer.result, item.result, true) : Object.keys(answer.result as object).length === item.count);
      if (!right) problems.push(`${short(item)}: ${short(answer)}`);
    }
    expectNone(problems);
    const everything = Object.fromEntries([...inherited, "NODE_PATH", "XDG_RUNTIME_DIR", "ANTHROPIC_API_KEY"].map((name: string) => [name, "x"]));
    expect(await inside(everything, () => Object.keys(nativeProcessEnvironment(undefined)).sort())).toEqual({ result: [...inherited].sort() });
    for (const { parent, data, port, includes } of server) {
      const paths = resolveDesktopRuntimePaths({ isPackaged: true, moduleDir: "/app", resourcesPath: "/resources", userData: data });
      expect(nitroEnvironment(paths, port, parent)).toMatchObject(includes);
    }
  });

  test("sign-in addresses, states and attempts", () => {
    const { providers, states, callbacks, attempts } = cases("oauth");
    expect(OAUTH_CALLBACK_PROVIDERS).toEqual(providers);
    expectNone(states.filter(({ state, valid }: any) => validOAuthCallbackState(expand(state)) !== valid).map(short));
    expectNone(callbacks.cases.filter((item: any) => {
      const provider = item.provider as DesktopOAuthProvider;
      const callback = normalizedOAuthCallback(expand(item.target), `http://127.0.0.1:${providers[provider].port}`, provider);
      return (callback?.url.toString() ?? null) !== expand(item.url);
    }).map(short));
    const words: Record<string, string> = { right: "r".repeat(32), wrong: "w".repeat(32) };
    for (const { steps } of attempts.cases) {
      let now = 0;
      const attempt = createOAuthCallbackAttempt(words.right!, () => now);
      for (const step of steps) {
        now = step.at;
        expect(attempt(words[step.state]!)).toBe(step.status);
      }
    }
  });

  test("the offline tutor's requests, conversations and answers", async () => {
    const { requests: list, labels, conversations, answers } = cases("offline");
    const problems: string[] = [];
    for (const item of list) {
      const answer = await outcome(() => offlineRequest(expand(item.request)));
      if (!matches(answer, item.error ? { error: item.error } : { result: expand(item.result) }, true)) problems.push(`${short(item)}: ${short(answer)}`);
    }
    for (const item of labels) {
      const answer = await outcome(() => offlineLabelRequest(expand(item.request)));
      if (("result" in answer) !== item.valid) problems.push(`${short(item)}: ${short(answer)}`);
    }
    for (const item of conversations) {
      const answer = await outcome(() => offlineMessages(item.prompt, item.media).split("\n").map((line) => JSON.parse(line)));
      if (!matches(answer, item.error ? { error: item.error } : { result: item.lines }, true)) problems.push(`${short(item)}: ${short(answer)}`);
    }
    for (const item of answers) {
      const answer = await outcome(() => responseText(item.raw));
      if (!(item.fails ? "error" in answer : matches(answer, item.error ? { error: item.error } : { result: item.text }, true))) problems.push(`${short(item)}: ${short(answer)}`);
    }
    expectNone(problems);
  });

  test.skipIf(process.platform === "win32")("the judge's numbers", async () => {
    const problems = await Promise.all(cases("offline").scores.map(async (item: any) => {
      const directory = await folder();
      const executable = join(directory, "runner");
      await writeFile(join(directory, "printed"), item.printed);
      await writeFile(executable, `#!/bin/sh\ncat "$(dirname "$0")/printed"\n`, { mode: 0o700 });
      await writeFile(join(directory, "weights"), "weights");
      const model = { file: "weights", url: "https://unused.invalid", bytes: 7, sha256: new Bun.CryptoHasher("sha256").update("weights").digest("hex") };
      const runtime = new OfflineRuntime({ directory, executable, model, probe: async () => {} });
      const answer = await runtime.scoreLabels({ requestId: "a", modelId: OFFLINE_JUDGEMENT_MODEL_ID, prompt: "x", labelCount: item.count });
      await runtime.stop();
      return matches(answer, item.scores && { modelId: OFFLINE_JUDGEMENT_MODEL_ID, negativeLogLikelihoods: item.scores }, true) ? [] : [`${short(item)}: ${short(answer)}`];
    }));
    expectNone(problems.flat());
  });

  test("the list of offline models", async () => {
    const list = JSON.parse(await readFile(join(contractDirectory, "offline-models.json"), "utf8"));
    const { JULIA_MODEL_ID } = await import("../../shared/julia/manifest.js");
    expect(list.tutors).toEqual([OFFLINE_JUDGEMENT_MODEL_ID, GEMMA_OFFLINE_MODEL_ID, BONSAI_MODEL_ID]);
    expect(list.judges).toEqual([OFFLINE_JUDGEMENT_MODEL_ID, JULIA_MODEL_ID]);
    expect(list.julia.id).toBe(JULIA_MODEL_ID);
    expect(list.liteRt).toEqual({ [OFFLINE_JUDGEMENT_MODEL_ID]: { ...OFFLINE_MODEL, multimodal: false }, [GEMMA_OFFLINE_MODEL_ID]: { ...GEMMA_OFFLINE_MODEL, multimodal: true } });
    expect(list.bonsai).toMatchObject({ id: BONSAI_MODEL_ID, runtime: BONSAI_RUNTIME_VERSION, endpoint: BONSAI_ENDPOINT, model: BONSAI_MODEL, projector: BONSAI_PROJECTOR });
    for (const [target, asset] of Object.entries(list.bonsai.runtimes)) {
      const [system, processor, backend] = target.split(":") as [NodeJS.Platform, string, "cpu" | "metal" | "cuda"];
      expect(bonsaiRuntimeAsset(backend, system, processor)).toEqual(asset as any);
    }
    const runner = await readFile(new URL("../src/offline-runtime.ts", import.meta.url), "utf8");
    expect(runner).toContain(JSON.stringify(list.runner.identity));
  });
});
