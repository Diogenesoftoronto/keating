// Starts the finished app on the screen of this test run and drives it from outside, as a person would.
// Meant to run under scripts/screen.sh, which gives it a home folder and a screen of its own.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const home = process.env.HOME;
export const dataFolder = join(process.env.XDG_CONFIG_HOME, "@keating/desktop");
const browserLog = join(home, "browser.log");

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asks again and again until there is an answer. Says at the end why the last question had none. */
export async function until(what, ask, ms = 20_000) {
	const end = Date.now() + ms;
	for (;;) {
		let why = "";
		const answer = await Promise.resolve().then(ask).catch((error) => { why = ` ${error.message}`; });
		if (answer) return answer;
		if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}.${why}`);
		await pause(50);
	}
}

/** Starts a keyring for this test run only. An open one keeps its entries when it is started again, open or not. */
export async function startKeyring({ open }) {
	const daemon = spawn("gnome-keyring-daemon", ["--foreground", "--components=secrets", ...(open ? ["--unlock"] : [])], { stdio: ["pipe", "ignore", "ignore"] });
	daemon.stdin.end(open ? "test" : "");
	const ended = new Promise((resolve) => daemon.once("exit", resolve));
	// Asking the keyring itself would make the bus start another one.
	await until("the keyring", () => execFileSync("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
		"--method", "org.freedesktop.DBus.NameHasOwner", "org.freedesktop.secrets"], { encoding: "utf8" }).includes("true"), 5000);
	return { stop: () => { daemon.kill(); return ended; } };
}

/** The addresses the system's browser was given. */
export const browsed = () => (existsSync(browserLog) ? readFileSync(browserLog, "utf8").split("\n").filter(Boolean) : []);

/** Every file of the learner that holds `text` as it is. */
export function filesWith(text) {
	return readdirSync(dataFolder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
		.filter((path) => readFileSync(path).includes(text));
}

/** Tests of which each needs the ones before: after the first that fails, the others say so and end at once. */
export function steps(test) {
	let failed = "";
	return (name, body) => test(name, async () => {
		if (failed) throw new Error(`"${failed}" failed before.`);
		try { await body(); } catch (error) { failed = name; throw error; }
	});
}

/** Everything the app of this test run started that still runs. */
export function running(folder) {
	const lines = [];
	for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
		try {
			const line = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
			const ours = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${home}`);
			if (ours && line.startsWith(folder)) lines.push(`${pid} ${line.slice(0, 160)}`);
		} catch { /* It ended while we looked. */ }
	}
	return lines;
}

export const tool = (...args) => execFileSync("xdotool", args, { encoding: "utf8" }).trim();

/** Takes a photograph of the whole screen, once everything has found its place. */
export async function photograph(name) {
	const folder = process.env.PHOTOS;
	if (!folder) return;
	await pause(900);
	mkdirSync(folder, { recursive: true });
	execFileSync("import", ["-window", "root", join(folder, `${name}.png`)]);
}

/** Reads the window as a screen reader does. */
function startReader() {
	const child = spawn("python3", [fileURLToPath(new URL("screen_reader.py", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const ask = async (question) => { child.stdin.write(`${JSON.stringify(question)}\n`); return JSON.parse((await lines.next()).value); };
	return { stop: () => child.stdin.end(), parts: (pid) => ask({ pid }), press: (number) => ask({ press: number }), focused: () => ask({ focused: true }) };
}

const started = [];
/** Ends every app that a failed test has left behind. */
export const killAll = () => { for (const app of started) app.kill(); };

const matches = (wanted, words) => (wanted instanceof RegExp ? wanted.test(words) : words === wanted);

export async function start(folder, { env = {}, args = [] } = {}) {
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "xdg-open"), `#!/bin/sh\necho "$1" >> '${browserLog}'\n`, { mode: 0o755 });
	const child = spawn(join(folder, "keating"), args, {
		env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env }, stdio: ["ignore", "inherit", "pipe"], detached: true,
	});
	let errors = "";
	child.stderr.on("data", (part) => { errors += part; });
	const ended = new Promise((resolve) => child.once("exit", (code, signal) => resolve(signal ?? code)));
	let over = false;
	void ended.then(() => { over = true; });
	const reader = startReader();
	const app = {
		pid: child.pid,
		ended,
		errors: () => errors,
		async window() {
			return until("the window", () => {
				if (over) throw new Error("The app ended.");
				return tool("search", "--onlyvisible", "--name", "Keating$").split("\n")[0];
			});
		},
		/** Every part that can be seen. */
		parts: () => reader.parts(child.pid),
		/** All words that can be read, one part a line. */
		async words() { return (await app.parts()).map((part) => part.text ?? part.name).filter(Boolean).join("\n"); },
		/** The part with this role and name. Names and words may be given as patterns. */
		async find(role, name, ms = 15_000) {
			let last = [];
			try {
				return await until(`${role} ${name}`, async () => {
					last = await app.parts();
					return last.find((part) => part.role === role && (matches(name, part.name) || (part.text !== undefined && matches(name, part.text))));
				}, ms);
			} catch (error) {
				const there = last.map((part) => `  ${part.role} "${part.name}" ${part.text ? JSON.stringify(part.text) : ""} ${part.states.join(" ")}`).join("\n");
				throw new Error(`${error.message} The app ${over ? "has ended" : "is running"}${errors ? ` and wrote:\n${errors}` : "."}\nThere is:\n${there}`);
			}
		},
		/** Waits until these words are on the screen. */
		reads: (words, ms) => until(`the words ${words}`, async () => matches(words, await app.words()) || (typeof words === "string" && (await app.words()).includes(words)), ms),
		/** Presses a key that moves the keyboard, and gives the part that has it then. */
		async move(key = "Tab") {
			const { moves } = await reader.focused();
			await app.press(key);
			// A key that leads nowhere is no reason to wait for long.
			const now = await until("the keyboard to move", async () => { const at = await reader.focused(); return at.moves > moves && at; }, 1000).catch(() => undefined);
			return now?.part ?? undefined;
		},
		/** Brings the keyboard to a part with the Tab key, as somebody does who uses no mouse. */
		async focus(role, name, key = "Tab") {
			const part = await app.find(role, name);
			if (part.states.includes("focused")) return part;
			for (let count = 0; count < 80; count += 1) {
				const now = await app.move(key);
				if (now?.role === role && (matches(name, now.name) || (now.text !== undefined && matches(name, now.text)))) return now;
			}
			throw new Error(`The Tab key does not lead to ${role} ${name}.`);
		},
		/** Uses a button, as a screen reader does for somebody. */
		async use(role, name) {
			return until(`${role} ${name} to be usable`, async () => {
				const part = await app.find(role, name);
				return part.states.includes("sensitive") && (await reader.press(part.number)) && part;
			});
		},
		async type(text) {
			tool("windowfocus", "--sync", await app.window());
			tool("type", "--delay", "4", text);
		},
		async press(...keys) {
			tool("windowfocus", "--sync", await app.window());
			tool("key", ...keys);
		},
		/** Asks the window to close, as a click on its cross does. */
		async close() {
			execFileSync(process.env.ASK_TO_CLOSE, [await app.window()]);
			return app.end();
		},
		async end(ms = 15_000) {
			const result = await Promise.race([ended, pause(ms).then(() => "still running")]);
			app.kill();
			return result;
		},
		/** Ends whatever is left of it. For the end of a test that has failed. */
		kill() {
			reader.stop();
			if (!over) process.kill(-child.pid, "SIGKILL");
			child.unref();
			child.stderr.destroy();
		},
	};
	started.push(app);
	return app;
}
