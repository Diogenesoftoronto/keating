import { expect, test } from "bun:test";
import { electron } from "./support/electron.js";

const ORIGIN = "http://127.0.0.1:43117";

test("the page's credential calls get through to the service, also those without parameters", async () => {
  const { registerCredentialIpc } = await import("../src/credential-ipc.js");
  const contents = { id: 1, getURL: () => `${ORIGIN}/`, isDestroyed: () => false, once() {}, removeListener() {} };
  const saved = new Map<string, string>();
  const service = {
    status: async () => ({ persistence: "encrypted" }),
    get: async (id: string) => saved.get(id) ?? null,
    set: async (id: string, value: string) => { saved.set(id, value); },
    delete: async (id: string) => { saved.delete(id); },
    keys: async () => [...saved.keys()],
    has: async (id: string) => saved.has(id),
    clear: async () => saved.clear(),
  };
  const stop = registerCredentialIpc({ webContents: contents, once() {}, removeListener() {} } as any, service as any, ORIGIN);
  // Electron hands a request over with its undefined fields, as a structured clone does.
  electron.invoke = async (channel, request) => electron.handlers.get(channel)!({ sender: contents }, structuredClone(request));
  try {
    await import("../src/preload.cts?copy=credentials");
    const page = electron.exposed.keatingCredentials as any;
    expect(await page.status()).toEqual({ persistence: "encrypted" });
    await page.set("openai", "not-a-real-key");
    expect(await page.keys()).toEqual(["openai"]);
    expect(await page.get("openai")).toBe("not-a-real-key");
    await page.clear();
    expect(await page.has("openai")).toBe(false);
  } finally { stop(); }
});
