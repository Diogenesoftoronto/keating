/**
 * Reads for the desktop apps what a learner brings along, with the same code as
 * the web app. It calls no model.
 *
 * An app starts it as a child of its own when it is first needed, so that a long
 * paper never keeps the lessons waiting. It speaks JSON lines like the host
 * process (desktop/contract/host):
 *
 *   {"id":1,"method":"paper.open","params":{"paper":"arxiv/2201.11903"}}
 *
 * It says `host.ready` first and ends when its input does. `KEATING_PAPERS` names
 * the folder for the papers. `public`, beside this program, holds what the web app
 * would ask its server for.
 */
import { Console } from "node:console";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLines } from "../host/lines.js";
import { paperMethods } from "./paper.js";

const answers = process.stdout;
// Whatever a library prints must not be mistaken for an answer.
Object.assign(globalThis, { console: new Console(process.stderr, process.stderr) });
const send = (message: Record<string, unknown>) => { answers.write(`${JSON.stringify(message)}\n`); };

const papers = paperMethods({
	folder: process.env.KEATING_PAPERS ?? "",
	bundled: join(dirname(fileURLToPath(import.meta.url)), "public"),
	tell: (event, payload) => send({ event, payload }),
});

const methods = new Map<string, (params: Record<string, unknown>) => unknown>(Object.entries(papers).map(([name, method]) => [`paper.${name}`, method]));

readLines(process.stdin, (line) => {
	void (async () => {
		let id: unknown = null;
		try {
			const request = JSON.parse(line) as { id?: unknown; method?: unknown; params?: Record<string, unknown> };
			id = request.id ?? null;
			const method = typeof request.method === "string" ? methods.get(request.method) : undefined;
			if (!method) throw new Error("The reader has no such method.");
			send({ id, ok: true, result: await method(request.params ?? {}) ?? null });
		} catch (error) {
			send({ id, ok: false, error: { message: error instanceof Error ? error.message : String(error) } });
		}
	})();
}, () => process.exit(0));
send({ event: "host.ready", payload: { version: 1 } });
