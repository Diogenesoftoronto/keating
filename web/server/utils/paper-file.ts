import { refFromPath } from "../../../shared/papers/ref";

/**
 * PDFs from the three archives that give them to anyone but not to a browser on
 * another site. The caller names a paper; the address is written here, so this
 * can fetch nothing else. Nothing of the caller's is passed on.
 */

const preprint = (host: string) => (id: string, version?: number) => version && /^10\.\d{4,5}\/\d[\d.]*$/.test(id) ? `https://${host}/content/${id}v${version}.full.pdf` : undefined;
const ARCHIVES: Record<string, (id: string, version?: number) => string | undefined> = {
	biorxiv: preprint("www.biorxiv.org"),
	medrxiv: preprint("www.medrxiv.org"),
	acl: (id) => `https://aclanthology.org/${id}.pdf`,
};
const HOSTS = new Set(["www.biorxiv.org", "biorxiv.org", "www.medrxiv.org", "medrxiv.org", "aclanthology.org", "www.aclanthology.org"]);
const MAX_REDIRECTS = 3;
export const MAX_PAPER_BYTES = 40 * 1024 * 1024;
/** For the archive to begin answering. */
const ANSWER_MS = 20_000;
/** For the whole file. */
export const PAPER_FILE_SECONDS = 90;

export type PaperFileProblem = "not_a_paper" | "not_found" | "not_a_pdf" | "too_large" | "unavailable";
export class PaperFileError extends Error {
	constructor(readonly code: PaperFileProblem, message: string) { super(message); }
}

/** The address of a paper's PDF, from `biorxiv/10.1101/2020.12.30.424801v2` or `acl/P16-1174`. */
export function paperFileAddress(paper: string): URL | undefined {
	const ref = refFromPath(paper);
	const address = ref && Object.hasOwn(ARCHIVES, ref.source) ? ARCHIVES[ref.source]!(ref.id, ref.version) : undefined;
	return address ? new URL(address) : undefined;
}

const allowed = (url: URL) => url.protocol === "https:" && HOSTS.has(url.hostname) && !url.port && !url.username;

/** Follows the archive's own redirects, and none that lead anywhere else. */
async function ask(address: URL, signal: AbortSignal): Promise<Response> {
	let url = address;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		if (!allowed(url)) break;
		const response = await fetch(url, { redirect: "manual", signal, headers: { Accept: "application/pdf", "User-Agent": "Mozilla/5.0 (compatible; paper-reader/1.0)" } });
		const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
		if (!next) return response;
		await response.body?.cancel();
		if (!URL.canParse(next, url)) break;
		url = new URL(next, url);
	}
	throw new PaperFileError("unavailable", "The archive sent this request somewhere Keating does not go.");
}

export interface PaperFile { body: ReadableStream<Uint8Array>; bytes?: number }

/**
 * Fetches a PDF as a stream. It has begun to arrive, and begins as a PDF does,
 * before this returns. `done` is called once, however the stream ends.
 */
export async function fetchPaperFile(address: URL, signal: AbortSignal, done: () => void): Promise<PaperFile> {
	const stop = new AbortController();
	const late = setTimeout(() => stop.abort(), ANSWER_MS);
	const whole = setTimeout(() => stop.abort(), PAPER_FILE_SECONDS * 1000);
	let ended = false;
	const end = () => { if (!ended) { ended = true; clearTimeout(late); clearTimeout(whole); done(); } };
	try {
		const response = await ask(address, AbortSignal.any([signal, stop.signal]));
		const type = response.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase();
		const declared = Number(response.headers.get("content-length") ?? Number.NaN);
		const refuse = async (code: PaperFileProblem, message: string) => { await response.body?.cancel(); throw new PaperFileError(code, message); };
		if (response.status === 404 || response.status === 410) await refuse("not_found", "The archive has no PDF of this paper.");
		if (!response.ok || !response.body) await refuse("unavailable", "The archive did not give out this paper just now.");
		if (type !== "application/pdf" && type !== "application/octet-stream") await refuse("not_a_pdf", "The archive answered with something other than a PDF.");
		if (declared > MAX_PAPER_BYTES) await refuse("too_large", "This PDF is larger than Keating opens.");

		const reader = response.body!.getReader();
		const first: Uint8Array[] = [];
		let size = 0;
		while (size < 5) {
			const { value, done: over } = await reader.read();
			if (over) break;
			first.push(value);
			size += value.byteLength;
		}
		clearTimeout(late);
		if (!new TextDecoder("latin1").decode(Buffer.concat(first).subarray(0, 5)).startsWith("%PDF")) {
			await reader.cancel();
			throw new PaperFileError("not_a_pdf", "The archive answered with something other than a PDF.");
		}
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				try {
					const held = first.shift();
					if (held) return controller.enqueue(held);
					const { value, done: over } = await reader.read();
					if (over) { end(); return controller.close(); }
					size += value.byteLength;
					if (size > MAX_PAPER_BYTES) { await reader.cancel(); throw new PaperFileError("too_large", "This PDF is larger than Keating opens."); }
					controller.enqueue(value);
				} catch (error) { end(); controller.error(error); }
			},
			async cancel(reason) { end(); await reader.cancel(reason); },
		});
		return { body, ...(Number.isSafeInteger(declared) && declared > 0 ? { bytes: declared } : {}) };
	} catch (error) {
		end();
		if (error instanceof PaperFileError) throw error;
		throw new PaperFileError("unavailable", "The archive did not answer in time.");
	}
}
