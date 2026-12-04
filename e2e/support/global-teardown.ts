import fs from "node:fs";

/** Fail the run if the server under test tried to reach any non-loopback host. */
export default function globalTeardown() {
	const file = process.env.KEATING_E2E_SERVER_BLOCKS;
	if (!file || !fs.existsSync(file)) return;
	const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
	if (!lines.length) return;
	const hosts = [...new Set(lines.map(line => { try { return JSON.parse(line).host; } catch { return line; } }))];
	console.error(`offline-guard: the Nitro server tried to reach ${hosts.join(", ")} (${lines.length} attempts, all refused)`);
	if (process.env.KEATING_E2E_ALLOW_SERVER_BLOCKS !== "1") process.exitCode = 1;
}
