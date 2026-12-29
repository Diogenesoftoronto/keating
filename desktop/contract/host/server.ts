import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { HostEvent, HostService } from "./host.js";

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const READY_INTERVAL_MS = 25;
/** Answers without an account, so it says only that the server is up. */
const READY_PATH = "/api/courses/session";
/** What a shell looks for to try another port. */
export const PORT_IN_USE = "The server's port is already in use.";

/**
 * Loads the server and reports the address it opened itself. An answer on the
 * port would not be enough: any other program on this computer could give it,
 * and would then be shown to the learner as Keating.
 */
const LOADER = `
const { parentPort, workerData } = require("node:worker_threads");
require("node:diagnostics_channel").subscribe("tracing:net.server.listen:asyncEnd", ({ server }) => parentPort.postMessage(server.address()));
import(workerData);
`;

/**
 * Runs the packaged Nitro server in a worker thread. A worker has an environment
 * of its own, so the server sees exactly the variables the shell names here and
 * nothing of the process around it.
 */
export class ServerService implements HostService {
	private worker: Worker | undefined;
	constructor(private readonly emit: HostEvent) {}

	async call(operation: string, params: Record<string, unknown>): Promise<unknown> {
		switch (operation) {
			case "start": return this.start(params);
			case "stop": return this.close();
			default: throw new Error("Server operation is not known.");
		}
	}

	private async start({ entry, environment, timeoutMs }: Record<string, unknown>): Promise<{ origin: string }> {
		if (this.worker) throw new Error("The server is already running.");
		if (typeof entry !== "string" || !entry) throw new Error("The server needs an entry file.");
		if (!environment || typeof environment !== "object" || Object.values(environment).some((value) => typeof value !== "string")) {
			throw new Error("The server needs an environment of text values.");
		}
		const env = environment as Record<string, string>;
		const origin = `http://${env.NITRO_HOST}:${env.NITRO_PORT}`;
		// The server's files are read relative to its own folder, never to where the shell was started.
		process.chdir(dirname(dirname(entry)));
		const worker = new Worker(LOADER, { eval: true, workerData: pathToFileURL(entry).href, env, stdout: true, stderr: true });
		this.worker = worker;
		worker.stdout.pipe(process.stderr, { end: false });
		worker.stderr.pipe(process.stderr, { end: false });
		let failure: Error | undefined;
		const failed = new Promise<void>((resolve) => {
			worker.once("error", (error: Error & { code?: string }) => {
				failure = error.code === "EADDRINUSE" ? new Error(PORT_IN_USE) : error;
				resolve();
			});
			worker.once("exit", (code) => {
				failure ??= new Error(`The server ended with code ${code}.`);
				resolve();
				if (this.worker !== worker) return;
				this.worker = undefined;
				this.emit("server.exit", { code });
			});
		});
		const listening = new Promise<void>((resolve) => {
			worker.on("message", (address: { address?: string; port?: number } | null) => {
				if (address?.address === env.NITRO_HOST && String(address?.port) === env.NITRO_PORT) resolve();
			});
		});
		const limit = typeof timeoutMs === "number" ? timeoutMs : DEFAULT_READY_TIMEOUT_MS;
		const deadline = Date.now() + limit;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, limit); });
		await Promise.race([listening, failed, late]);
		clearTimeout(timer);
		while (!failure && Date.now() < deadline) {
			try {
				const response = await fetch(origin + READY_PATH, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
				await response.body?.cancel();
				if (response.ok) return { origin };
			} catch { /* It listens, but its routes are not there yet. */ }
			await new Promise((resolve) => setTimeout(resolve, READY_INTERVAL_MS));
		}
		const reason = failure ?? new Error("The local server did not become ready in time.");
		await this.close();
		throw reason;
	}

	async close(): Promise<void> {
		const worker = this.worker;
		this.worker = undefined;
		await worker?.terminate();
	}
}
