// The store that all Keating apps share, without this app: what another of them would leave in it, or find there.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { dataFolder } from "./app.mjs";

/** Opens the store with the host process of the app in `folder` and closes it when `use` is done. The app must not run. */
export async function withStore(folder, use) {
	const file = join(dataFolder, "keating-user-secret.bin");
	mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
	if (!existsSync(file)) writeFileSync(file, randomBytes(32), { mode: 0o600 });
	const host = spawn(join(folder, "resources/node"), [join(folder, "resources/host/host.js")], { stdio: ["pipe", "pipe", "inherit"] });
	const ended = once(host, "exit");
	const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
	let count = 0;
	const ask = async (method, params) => {
		const id = count += 1;
		host.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
		for (;;) {
			const { value: line, done } = await lines.next();
			if (done) throw new Error(`The host ended before it answered ${method}.`);
			const answer = JSON.parse(line);
			if (answer.id !== id) continue;
			if (!answer.ok) throw new Error(`${method}: ${line}`);
			return answer.result;
		}
	};
	try {
		await ask("store.open", { directory: join(dataFolder, "p2p"), secret: readFileSync(file).toString("hex"), label: "desktop:linux" });
		return await use({
			/** Puts records with an `id` into one of the stores of a learner's work. */
			put: (store, records) => ask("store.batch", { mutations: records.map((value) => ({ type: "put", store: `keating-db/${store}`, key: value.id, value })) }),
			all: (store) => ask("store.getAllFromIndex", { storeName: `keating-db/${store}`, indexName: "id" }),
		});
	} finally {
		host.stdin.end();
		await ended;
	}
}
