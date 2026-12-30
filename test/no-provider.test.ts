import { expect, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDER_ENV_KEYS, providerIsConfigured } from "../src/core/provider-auth.js";

test("no test, and no process a test starts, can use a key or a sign-in of this machine", async () => {
  const keys = Object.values(PROVIDER_ENV_KEYS).flat();
  expect(keys.filter((key) => process.env[key] !== undefined)).toEqual([]);
  expect(homedir().startsWith(join(tmpdir(), "keating-test-home-"))).toBe(true);
  expect(Object.keys(PROVIDER_ENV_KEYS).filter((provider) => providerIsConfigured(homedir(), process.env, provider))).toEqual([]);
  const child = Bun.spawnSync([process.execPath, "-e", `console.log(JSON.stringify(${JSON.stringify(keys)}.filter((key) => process.env[key])), process.env.HOME)`]);
  expect(child.stdout.toString().trim()).toBe(`[] ${homedir()}`);
});

test("a request to another machine is refused before it leaves", async () => {
  await expect(fetch("https://api.openai.com/v1/models")).rejects.toThrow("A test tried to reach api.openai.com");
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("here") });
  try { expect(await (await fetch(server.url)).text()).toBe("here"); } finally { await server.stop(true); }
});
