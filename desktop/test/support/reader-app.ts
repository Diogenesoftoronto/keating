/** The program that reads codebases for the desktop apps, driven as an app drives it. A forge in its own process answers it, and nothing leaves this computer. */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
/** The codebases that ship with the app. */
export const ready = join(root, "web/public/codebases");
const recording = join(root, "test/fixtures/codebase/github-micrograd.json");

/** Takes the place of the network in the reader and in its threads. What `$FORGE` holds is how it answers. */
const forge = `
import { readFileSync } from "node:fs";
const { sha, api, raw } = JSON.parse(readFileSync(${JSON.stringify(recording)}, "utf8"));
const files = Object.fromEntries(Object.entries(raw).map(([path, body]) => ["https://raw.githubusercontent.com/karpathy/micrograd/" + sha + "/" + path, body]));
globalThis.fetch = async (url, init) => {
	const how = readFileSync(process.env.FORGE, "utf8");
	if (how === "never") return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal.reason)));
	if (how === "offline") throw new TypeError("fetch failed");
	if (how === "limited") return new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" } });
	const known = url.replace("ada/tiny", "karpathy/micrograd");
	const body = api[known] ?? files[known];
	return body === undefined ? new Response("{}", { status: 404 }) : new Response((typeof body === "string" ? body : JSON.stringify(body)).replaceAll("karpathy/micrograd", "ada/tiny"));
};`;

/** The app's side of the protocol. */
export class App {
	readonly events: any[] = [];
	readonly exit: Promise<number | null>;
	stderr = "";
	private readonly child: ChildProcessWithoutNullStreams;
	private readonly waiting = new Map<number, (answer: any) => void>();
	private sequence = 0;
	constructor(program: string, env: Record<string, string>) {
		this.child = spawn("node", [join(program, "reader.js")], { env: { PATH: process.env.PATH ?? "", LANG: "en_US.UTF-8", ...env } });
		this.exit = new Promise((resolve) => this.child.once("close", resolve));
		let rest = "";
		this.child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			const lines = (rest + chunk).split("\n");
			rest = lines.pop()!;
			for (const line of lines) {
				const message = JSON.parse(line);
				if (message.event) this.events.push(message);
				else this.waiting.get(message.id)?.(message);
			}
		});
		this.child.stderr.setEncoding("utf8").on("data", (chunk: string) => { this.stderr += chunk; });
		this.child.stdin.on("error", () => {});
	}
	async request(method: string, params: Record<string, unknown> = {}): Promise<any> {
		const id = ++this.sequence;
		const answered = new Promise<any>((resolve) => this.waiting.set(id, resolve));
		this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
		const answer = await Promise.race([answered, this.exit.then((code) => ({ ok: false, error: { message: `ended with ${code}: ${this.stderr}` } }))]);
		if (!answer.ok) throw new Error(answer.error.message);
		return answer.result;
	}
	async close() { this.child.stdin.end(); return this.exit; }
	kill() { this.child.kill("SIGKILL"); }
}

/** Puts the forge beside the learner's folders, and says how it answers. */
export async function serveForge(place: string, how: string): Promise<void> {
	await writeFile(join(place, "forge.mjs"), forge);
	await writeFile(join(place, "forge"), how);
}
export const startReader = (program: string, place: string) => new App(program, { HOME: place, FORGE: join(place, "forge"), NODE_OPTIONS: `--import ${pathToFileURL(join(place, "forge.mjs"))}` });
