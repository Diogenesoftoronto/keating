/**
 * The part of a Keating desktop app that stays JavaScript, for any shell.
 *
 * It carries what needs native Node modules or JavaScript engines: the
 * learner's peer-to-peer store, the local web server, the Needle embedder and
 * the Julia scorer. The shell starts it as a child and speaks JSON lines over
 * its standard input and output; ../README.md lists every message. A shell may
 * open all services in one host or give each a host of its own.
 *
 * The learner's secret arrives over standard input, never in arguments or the
 * environment, which other programs of the same user can read. When standard
 * input ends, the shell is gone and this process ends too.
 */
import { Console } from "node:console";
import { StoreService } from "./store.js";
import { ServerService } from "./server.js";
import { NeedleService } from "./needle.js";
import { JuliaService } from "./julia.js";
import { readLines } from "./lines.js";

export const HOST_PROTOCOL_VERSION = 1;
/** Leaves a slow disk time to finish; the shell ends a host that takes longer. */
const CLOSE_TIMEOUT_MS = 5_000;

export interface HostService {
	/** The operation's name without the service prefix, as in `store.get`. */
	call(operation: string, params: Record<string, unknown>): unknown;
	close(): Promise<void>;
}
export type HostEvent = (event: string, payload: unknown) => void;

// Standard output carries only the protocol. Anything a library prints goes to
// standard error, where it cannot be mistaken for an answer.
const answers = process.stdout;
globalThis.console = new Console(process.stderr, process.stderr);

function send(message: Record<string, unknown>): void {
	answers.write(`${JSON.stringify(message)}\n`);
}
const emit: HostEvent = (event, payload) => send({ event, payload });

const services: Record<string, HostService> = {
	store: new StoreService(emit),
	server: new ServerService(emit),
	needle: new NeedleService(),
	julia: new JuliaService(),
};

let closing: Promise<void> | undefined;
function close(code: number): Promise<void> {
	closing ??= (async () => {
		const deadline = setTimeout(() => process.exit(code || 1), CLOSE_TIMEOUT_MS);
		deadline.unref();
		await Promise.allSettled(Object.values(services).map((service) => service.close()));
		clearTimeout(deadline);
	})();
	return closing;
}

async function answer(line: string): Promise<void> {
	let id: unknown;
	try {
		const request = JSON.parse(line) as { id?: unknown; method?: unknown; params?: unknown };
		id = request.id;
		if (typeof request.method !== "string") throw new Error("Host method is invalid.");
		if (request.method === "close") {
			await close(0);
			send({ id, ok: true });
			process.exit(0);
		}
		if (closing) throw new Error("The host is closing.");
		const separator = request.method.indexOf(".");
		const name = request.method.slice(0, separator);
		const service = Object.hasOwn(services, name) ? services[name] : undefined;
		if (!service) throw new Error("Host service is not known.");
		const params = request.params ?? {};
		if (typeof params !== "object" || Array.isArray(params)) throw new Error("Host parameters are invalid.");
		const result = await service.call(request.method.slice(separator + 1), params as Record<string, unknown>);
		send({ id, ok: true, result });
	} catch (error) {
		send({ id: id ?? null, ok: false, error: { message: error instanceof Error ? error.message : String(error) } });
	}
}

process.on("SIGTERM", () => { void close(0).then(() => process.exit(0)); });
// Ctrl+C in a terminal reaches the whole group. The shell ends the host itself.
process.on("SIGINT", () => {});
process.on("unhandledRejection", (error) => { console.error("Unhandled rejection in the Keating host:", error); });
process.on("uncaughtException", (error) => {
	console.error("The Keating host failed:", error);
	void close(1).then(() => process.exit(1));
});

readLines(process.stdin, (line) => { void answer(line); }, () => { void close(0).then(() => process.exit(0)); });
emit("host.ready", { version: HOST_PROTOCOL_VERSION });
