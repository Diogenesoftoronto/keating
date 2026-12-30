import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";

/**
 * What a page keeps in IndexedDB and localStorage belongs to its address, port
 * included. Goals, cards, the learner's profile and settings are kept there, so
 * the app has to come back to the port of its last start.
 *
 * `desktop.json` is shared with the Rust app; its other fields are left alone.
 */
export async function choosePagePort(userData: string, isFree: (port: number) => Promise<boolean> = isFreePort): Promise<number> {
	const file = join(userData, "desktop.json");
	const memory = await readMemory(file);
	const last = isPort(memory["port"]) ? memory["port"] : await lastUsedPort(userData);
	// A program that has the port now may be gone next time, so the port stays remembered.
	const port = last && await isFree(last) ? last : await anotherPort(isFree);
	const home = last ?? port;
	if (memory["port"] !== home) {
		const temporary = `${file}.${process.pid}.tmp`;
		// A full disk must not keep the app from opening.
		await writeFile(temporary, JSON.stringify({ ...memory, port: home }), { mode: 0o600 }).then(() => rename(temporary, file)).catch(() => {});
	}
	return port;
}

const isPort = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1024 && (value as number) <= 65_535;

async function readMemory(file: string): Promise<Record<string, unknown>> {
	try {
		const memory: unknown = JSON.parse(await readFile(file, "utf8"));
		return memory && typeof memory === "object" && !Array.isArray(memory) ? { ...memory } : {};
	} catch {
		return {};
	}
}

/** Until 4.2 every start had a new port. The newest of those addresses has what the learner did last. */
async function lastUsedPort(userData: string): Promise<number | undefined> {
	const folder = join(userData, "IndexedDB");
	const names = await readdir(folder).catch(() => []);
	const used = await Promise.all(names.map(async (name) => {
		const port = Number(/^http_127\.0\.0\.1_(\d{4,5})\.indexeddb\.leveldb$/.exec(name)?.[1]);
		return isPort(port) ? { port, time: (await stat(join(folder, name))).mtimeMs } : null;
	}));
	return used.filter((entry) => entry !== null).sort((left, right) => right.time - left.time)[0]?.port;
}

/** Below the range from which systems take ports for outgoing connections, so that it is still free next time. */
async function anotherPort(isFree: (port: number) => Promise<boolean>): Promise<number> {
	for (let attempt = 0; attempt < 64; attempt += 1) {
		const port = 21_000 + Math.floor(Math.random() * 11_000);
		if (await isFree(port)) return port;
	}
	throw new Error("Keating found no free port on this computer.");
}

function isFreePort(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const server = createServer().once("error", () => resolve(false));
		server.listen({ host: "127.0.0.1", port }, () => server.close(() => resolve(true)));
	});
}
