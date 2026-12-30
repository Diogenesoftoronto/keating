// Measures how fast a program shows its window and how much memory it takes, with everything it starts:
//
//   scripts/screen.sh node scripts/measure.mjs <program> [arguments...]
//
// Each of five starts has a home folder of its own, so none finds anything from the one before. The time ends when the
// window can be seen. The memory is the proportional share (PSS) of all processes, five seconds later.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUNS = 5;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const windows = () => { try { return execFileSync("xdotool", ["search", "--onlyvisible", "--name", "."], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const median = (numbers) => numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)];

/** The processes that were started with this home folder. */
function processes(home) {
	return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).filter((pid) => {
		try { return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${home}`); } catch { return false; }
	});
}

const [program, ...args] = process.argv.slice(2);
const times = [], sizes = [];
let count = 0;
for (let run = 0; run < RUNS; run += 1) {
	const home = mkdtempSync(join(tmpdir(), "keating-measure-"));
	const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache") };
	const began = performance.now();
	const child = spawn(program, args, { env, stdio: "ignore", detached: true });
	while (!windows()) {
		if (performance.now() - began > 60_000) throw new Error("No window came.");
		await pause(5);
	}
	times.push(performance.now() - began);
	await pause(5000);
	const all = processes(home);
	count = all.length;
	sizes.push(all.reduce((sum, pid) => sum + Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0), 0) / 1024);
	process.kill(-child.pid, "SIGTERM");
	await Promise.race([new Promise((resolve) => child.once("exit", resolve)), pause(10_000)]);
	for (const pid of processes(home)) try { process.kill(Number(pid), "SIGKILL"); } catch { /* It has ended. */ }
}
console.log(`window after ${Math.round(median(times))} ms (${times.map(Math.round).join(", ")}), ${Math.round(median(sizes))} MB in ${count} processes (${sizes.map(Math.round).join(", ")})`);
