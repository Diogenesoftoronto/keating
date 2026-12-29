import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { HostEvent, HostService } from "./host.js";

const DEFAULT_READY_TIMEOUT_MS = 15_000;
const READY_INTERVAL_MS = 25;
/** Answers without an account, so it says only that the server is up. */
const READY_PATH = "/api/courses/session";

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
		const worker = new Worker(pathToFileURL(entry), { env, stdout: true, stderr: true });
		this.worker = worker;
		worker.stdout.pipe(process.stderr, { end: false });
		worker.stderr.pipe(process.stderr, { end: false });
		let failure: Error | undefined;
		worker.once("error", (error) => { failure = error instanceof Error ? error : new Error(String(error)); });
		worker.once("exit", (code) => {
			failure ??= new Error(`The server ended with code ${code}.`);
			if (this.worker !== worker) return;
			this.worker = undefined;
			this.emit("server.exit", { code });
		});
		const deadline = Date.now() + (typeof timeoutMs === "number" ? timeoutMs : DEFAULT_READY_TIMEOUT_MS);
		while (!failure && Date.now() < deadline) {
			try {
				const response = await fetch(origin + READY_PATH, { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
				await response.body?.cancel();
				if (response.ok) return { origin };
			} catch { /* Not listening yet. */ }
			await new Promise((resolve) => setTimeout(resolve, READY_INTERVAL_MS));
		}
		await this.close();
		throw failure ?? new Error("The local server did not become ready in time.");
	}

	async close(): Promise<void> {
		const worker = this.worker;
		this.worker = undefined;
		await worker?.terminate();
	}
}
