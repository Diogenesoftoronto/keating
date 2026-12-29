// Starts the finished app on the screen of this test run and drives it from outside, as a person would.
// Meant to run under scripts/screen.sh, which gives it a home folder and a screen of its own.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.HOME;
export const dataFolder = join(process.env.XDG_CONFIG_HOME, "@keating/desktop");
const browserLog = join(home, "browser.log");

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the page under `origin` has told about `name`. */
export const reported = (origin, name) => until(`the page's report "${name}"`, async () => (await (await fetch(`${origin}/reports`)).json())[name]);

/** Asks again and again until there is an answer. */
export async function until(what, ask, ms = 20_000) {
	const end = Date.now() + ms;
	for (;;) {
		const answer = await Promise.resolve().then(ask).catch(() => undefined);
		if (answer) return answer;
		if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}.`);
		await pause(50);
	}
}

/** Runs `code` in the page of an app that was started with `KEATING_TEST_PAGE: "remote"`. */
export async function inPage(origin, code) {
	const { value, error } = await (await fetch(`${origin}/run`, { method: "POST", body: code })).json();
	if (error !== undefined) throw new Error(error);
	return value;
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

/** Everything the app of this test run started that still runs, web view included. */
export function running(folder) {
	const lines = [];
	for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
		try {
			const line = readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
			const ours = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${home}`);
			if (ours && (line.startsWith(folder) || /WebKit(Web|Network|GPU)Process|xdg-dbus-proxy|bwrap|sleep 60\d/.test(line))) lines.push(`${pid} ${line.slice(0, 160)}`);
		} catch { /* It ended while we looked. */ }
	}
	return lines;
}

/** The web view's processes need a moment to notice that their app is gone. What still runs after it, stays. */
export async function leftBehind(folder) {
	for (let waited = 0; waited < 2000 && running(folder).length > 0; waited += 50) await pause(50);
	return running(folder);
}

export const tool = (...args) => execFileSync("xdotool", args, { encoding: "utf8" }).trim();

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
	return {
		pid: child.pid,
		ended,
		errors: () => errors,
		async window() {
			return until("the window", () => {
				if (over) throw new Error("The app ended.");
				return tool("search", "--onlyvisible", "--name", "^Keating$").split("\n")[0];
			});
		},
		/** The address of the server this app started. */
		async origin() {
			return until("the server", async () => {
				const { port } = JSON.parse(readFileSync(join(dataFolder, "blood-app.json"), "utf8"));
				const origin = `http://127.0.0.1:${port}`;
				return (await fetch(`${origin}/api/courses/session`)).ok && origin;
			});
		},
		async press(...keys) {
			tool("windowfocus", "--sync", await this.window());
			tool("key", ...keys);
		},
		/** Asks the window to close, as a click on its cross does. */
		async close() {
			execFileSync(join(folder, "../ask_to_close"), [await this.window()]);
			return this.end();
		},
		async end(ms = 15_000) {
			const result = await Promise.race([ended, pause(ms).then(() => "still running")]);
			if (result === "still running") process.kill(-child.pid, "SIGKILL");
			return result;
		},
	};
}

/** Takes a photograph of the whole screen. */
export function photograph(name) {
	const folder = process.env.PHOTOS;
	if (!folder) return;
	mkdirSync(folder, { recursive: true });
	execFileSync("import", ["-window", "root", join(folder, `${name}.png`)]);
}
