import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { choosePagePort } from "../src/page-port.js";

let data: string;
const memory = async () => JSON.parse(await readFile(join(data, "desktop.json"), "utf8"));
const visited = async (port: number, day: number) => {
	const folder = join(data, "IndexedDB", `http_127.0.0.1_${port}.indexeddb.leveldb`);
	await mkdir(folder, { recursive: true });
	await utimes(folder, day, day);
};

beforeEach(async () => { data = await mkdtemp(join(tmpdir(), "keating-port-")); });
afterEach(() => rm(data, { recursive: true, force: true }));

test("a new learner's page keeps its address", async () => {
	const port = await choosePagePort(data);
	expect(port).toBeGreaterThanOrEqual(21_000);
	expect(port).toBeLessThan(32_000);
	expect([await choosePagePort(data), await choosePagePort(data)]).toEqual([port, port]);
	expect(await readdir(data)).toEqual(["desktop.json"]);
});

test("after an update the page returns to the address it used last", async () => {
	await visited(41_001, 1_000);
	await visited(41_003, 3_000);
	await visited(41_002, 2_000);
	await mkdir(join(data, "IndexedDB", "https_keating.help_0.indexeddb.leveldb"));
	expect(await choosePagePort(data, async () => true)).toBe(41_003);
	await visited(41_002, 9_000);
	expect(await choosePagePort(data, async () => true)).toBe(41_003);
});

test("another program on the port costs one visit elsewhere, not the address", async () => {
	const other = createServer();
	await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
	const { port } = other.address() as { port: number };
	await writeFile(join(data, "desktop.json"), JSON.stringify({ port, window: { width: 900 } }));
	expect(await choosePagePort(data)).not.toBe(port);
	await new Promise((resolve) => other.close(resolve));
	expect(await choosePagePort(data)).toBe(port);
	expect(await memory()).toEqual({ port, window: { width: 900 } });
});

test.each(["", "{", "[]", "null", '{"port":80}', '{"port":"41001"}', '{"port":70000}'])("a damaged memory (%s) only means a fresh start", async (content) => {
	await writeFile(join(data, "desktop.json"), content);
	const port = await choosePagePort(data);
	expect((await memory()).port).toBe(port);
	expect(await choosePagePort(data)).toBe(port);
});
