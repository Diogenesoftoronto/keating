// Measures how fast a program can be used and how much memory it takes, with everything it starts:
//
//   scripts/alone.sh scripts/screen.sh node scripts/measure.mjs <program> [arguments...] [-- <another program> [arguments...]]
//
// Several programs take turns, so that a busy computer slows all of them alike. Each of five starts has a home folder
// of its own, so none finds anything from the one before. Two times count from the start: until a window can be seen,
// and until it shows what it still shows ten seconds later. The memory is the proportional share (PSS) of all
// processes after these ten seconds.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const RUNS = 5;
const WATCHED_MS = 10_000;
/** A blinking caret and a small moving picture are no change. */
const SAME = 0.01;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const windows = () => { try { return execFileSync("xdotool", ["search", "--onlyvisible", "--name", "."], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
const picture = () => execFileSync("import", ["-silent", "-window", "root", "-depth", "8", "rgb:-"], { maxBuffer: 64 * 1024 * 1024 });
const median = (numbers) => numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)];
const told = (numbers) => `${Math.round(median(numbers))} (${numbers.map(Math.round).join(", ")})`;

/** Which share of two pictures is not the same. */
function difference(one, other) {
	let count = 0;
	for (let at = 0; at < one.length; at += 3) if (one[at] !== other[at] || one[at + 1] !== other[at + 1] || one[at + 2] !== other[at + 2]) count += 1;
	return count / (one.length / 3);
}

/** What `first` has started, and what was started for it. Some programs write over their environment, and some leave their parents. */
function processes(first, home) {
	const all = new Map();
	for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(Number)) {
		try {
			// The name of a program can have spaces and brackets in it.
			const [, parent, , session] = readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ").map(Number);
			all.set(pid, { parent, isOwn: pid === first || session === first || readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${home}`) });
		} catch { /* It has ended, or it is somebody else's. */ }
	}
	const isOwn = (pid) => all.has(pid) && (all.get(pid).isOwn || isOwn(all.get(pid).parent));
	return [...all.keys()].filter(isOwn);
}

async function start([program, ...args]) {
	const home = mkdtempSync(join(tmpdir(), "keating-measure-"));
	const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache") };
	const began = performance.now();
	const child = spawn(program, args, { env, stdio: "ignore", detached: true });
	const ended = new Promise((resolve) => child.once("exit", resolve));
	try {
		while (!windows()) {
			if (performance.now() - began > 60_000) throw new Error(`${program} shows no window.`);
			await pause(5);
		}
		const seen = performance.now() - began;
		const pictures = [];
		while (performance.now() - began < seen + WATCHED_MS) {
			const at = performance.now() - began;
			pictures.push({ at, shown: picture() });
			await pause(20);
		}
		const last = pictures.at(-1).shown;
		const changing = pictures.findLastIndex(({ shown }) => difference(shown, last) > SAME);
		const all = processes(child.pid, home);
		const memory = all.reduce((sum, pid) => sum + Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0), 0) / 1024;
		return { seen, ready: pictures[Math.min(changing + 1, pictures.length - 1)].at, memory, count: all.length };
	} finally {
		try { process.kill(-child.pid, "SIGTERM"); } catch { /* It has ended. */ }
		await Promise.race([ended, pause(10_000)]);
		for (const pid of processes(child.pid, home)) try { process.kill(pid, "SIGKILL"); } catch { /* It has ended. */ }
		// Electron alone writes some 200 MB into it.
		rmSync(home, { recursive: true, force: true, maxRetries: 5 });
	}
}

const programs = [[]];
for (const word of process.argv.slice(2)) if (word === "--") programs.push([]); else programs.at(-1).push(word);
const starts = programs.map(() => []);
for (let run = 0; run < RUNS; run += 1) for (const [at, program] of programs.entries()) starts[at].push(await start(program));
for (const [at, [program]] of programs.entries()) {
	const of = (name) => told(starts[at].map((one) => one[name]));
	console.log(`${basename(program)}: window after ${of("seen")} ms, page after ${of("ready")} ms, ${of("memory")} MB in ${median(starts[at].map(({ count }) => count))} processes`);
}
