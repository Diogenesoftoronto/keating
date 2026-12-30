/**
 * Loaded before every test file (`bunfig.toml`). A machine that runs the tests
 * may hold provider keys and sign-ins, and a test must never spend them: they
 * are out of reach here and in every process a test starts. A test that needs an
 * answer from a model gives one itself; see `stand-in-pi.ts`.
 */
import { mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

const LOCAL = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)$/;

for (const name of Object.keys(process.env)) {
  if (/(?:_API_KEY|_OAUTH_TOKEN|_AUTH_TOKEN|_ACCESS_TOKEN)$/.test(name)) delete process.env[name];
}

// Browsers for the page tests are found beside the real home, never inside the empty one.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= join(os.homedir(), ".cache", "ms-playwright");
const home = mkdtempSync(join(os.tmpdir(), "keating-test-home-"));
process.env.HOME = process.env.USERPROFILE = home;
for (const [name, path] of [["XDG_CONFIG_HOME", ".config"], ["XDG_DATA_HOME", ".local/share"], ["XDG_STATE_HOME", ".local/state"], ["XDG_CACHE_HOME", ".cache"]] as const) {
  process.env[name] = join(home, path);
}
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

// Bun answers `homedir()`, and fills in the environment of a process it starts, from what the
// test run itself was given. Both have to see the changes above.
const system = { ...os, homedir: () => process.env.HOME ?? home };
mock.module("node:os", () => ({ ...system, default: system }));
const { spawn, spawnSync } = Bun;
const withEnvironment = (start: (...args: any[]) => unknown) => (command: any, options?: any) => Array.isArray(command)
  ? start(command, { ...options, env: options?.env ?? process.env })
  : start({ ...command, env: command.env ?? process.env });
Object.assign(Bun, { spawn: withEnvironment(spawn), spawnSync: withEnvironment(spawnSync) });

const fetchLocal = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (/^https?:$/.test(url.protocol) && !LOCAL.test(url.hostname)) throw new Error(`A test tried to reach ${url.hostname}. Give it a recorded or made-up answer instead.`);
  return fetchLocal(input, init);
}, { preconnect: () => {} }) as typeof fetch;
