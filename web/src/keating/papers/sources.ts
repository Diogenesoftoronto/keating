import { arxivCopy, fromBiorxiv, fromCrossref, fromDataCite, fromEuropePmc, keysOf, paperPath, parsePaperRef, sourcePage, type PaperMeta, type PaperRef } from "../../../../shared/papers/index.js";

/**
 * Where a paper comes from. Each service is asked by the browser itself, and
 * only for the paper the learner chose. bioRxiv, medRxiv and the ACL Anthology
 * give their PDFs to a server but not to a page of another site, so those go
 * through `/api/papers/pdf`. Nothing is sent but the paper's own number.
 */

/** What is known about a paper and where a copy of it may be fetched, most direct first. */
export interface FoundPaper {
	meta?: PaperMeta;
	copies: string[];
}

export type PaperProblem = "offline" | "missing" | "closed" | "unreachable" | "not_a_pdf" | "too_large" | "too_long" | "unreadable" | "gone" | "ask";
export class PaperSourceError extends Error {
	constructor(readonly problem: PaperProblem, message: string) { super(message); }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface Asking { fetch?: Fetch; signal?: AbortSignal }

const ASK_MS = 15_000;
const QUIET_MS = 30_000;
export const MAX_PAPER_BYTES = 40 * 1024 * 1024;
/** No sign-in, no address of the page that asks. */
const PLAIN: RequestInit = { credentials: "omit", referrerPolicy: "no-referrer" };

/** One question to one service. A service that is down or does not know the paper gives nothing: another may. */
async function ask(url: string, { fetch = globalThis.fetch.bind(globalThis), signal }: Asking): Promise<unknown> {
	const late = AbortSignal.timeout(ASK_MS);
	try {
		const response = await fetch(url, { ...PLAIN, signal: signal ? AbortSignal.any([signal, late]) : late, headers: { Accept: "application/json" } });
		return response.ok ? await response.json() : undefined;
	} catch (error) {
		signal?.throwIfAborted();
		void error;
		return undefined;
	}
}

const europePmc = (query: string, asking: Asking) => ask(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&resultType=core&pageSize=1`, asking).then(fromEuropePmc);
const europePmcFile = (pmcid: string) => `https://europepmc.org/api/getPdf?pmcid=${pmcid}`;
const arxivFile = (id: string, version?: number) => `https://arxiv.org/pdf/${id}${version ? `v${version}` : ""}`;
const throughKeating = (ref: PaperRef) => `/api/papers/pdf?paper=${encodeURIComponent(paperPath(ref).slice("/papers/".length))}`;

/** Where a browser can fetch a file the open index names: at its own address, unless that archive answers no other site. */
export function reachable(url: string): string {
	const parsed = parsePaperRef(url);
	return parsed.ok && (parsed.ref.source === "acl" || parsed.ref.source === "biorxiv" || parsed.ref.source === "medrxiv") ? throughKeating(parsed.ref) : url;
}
const isPreprint = (doi: string) => /^10\.(?:1101|64898)\//.test(doi);

async function preprint(doi: string, version: number | undefined, servers: ReadonlyArray<"biorxiv" | "medrxiv">, asking: Asking): Promise<FoundPaper | undefined> {
	for (const server of servers) {
		const found = fromBiorxiv(await ask(`https://api.biorxiv.org/details/${server}/${encodeURI(doi)}/na/json`, asking), version);
		if (found) return { meta: found.meta, copies: [throughKeating({ source: found.server, id: found.doi, version: found.version })] };
	}
	return undefined;
}

async function byDoi(doi: string, version: number | undefined, asking: Asking): Promise<FoundPaper> {
	if (isPreprint(doi)) {
		const found = await preprint(doi, version, ["biorxiv", "medrxiv"], asking);
		if (found) return found;
	}
	const [held, registered] = await Promise.all([europePmc(`DOI:"${doi.replaceAll("\"", "")}"`, asking), ask(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, asking).then(fromCrossref)]);
	// The search answers with its nearest match, so what it found has to be this very paper.
	const same = held?.meta.keys.includes(`doi:${doi}`) ? held : undefined;
	// Crossref writes a journal's name as the journal does, and says which version of a licence it means.
	const meta = same ? { ...registered, ...same.meta, venue: registered?.venue ?? same.meta.venue, licence: registered?.licence ?? same.meta.licence } : registered ?? fromDataCite(await ask(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`, asking));
	if (same?.pdf) return { meta, copies: [europePmcFile(same.pdf)] };
	// Authors often keep a copy on arXiv, which names the published paper it belongs to.
	const copy = arxivCopy(await ask(`https://api.datacite.org/dois?query=${encodeURIComponent(`relatedIdentifiers.relatedIdentifier:"${doi.replaceAll("\"", "")}"`)}&client-id=arxiv.content&page%5Bsize%5D=1`, asking));
	return { meta, copies: copy ? [arxivFile(copy)] : [] };
}

/** Asks the paper's own source, and those that keep copies of its papers, what it is and where to get it. */
export async function findPaper(ref: PaperRef, asking: Asking = {}): Promise<FoundPaper> {
	const { source, id, version } = ref;
	switch (source) {
		case "arxiv": return { meta: fromDataCite(await ask(`https://api.datacite.org/dois/10.48550/arXiv.${encodeURIComponent(id)}`, asking)), copies: [arxivFile(id, version)] };
		case "doi": return byDoi(id, version, asking);
		case "pmc": case "pubmed": {
			const held = await europePmc(source === "pmc" ? `PMCID:${id}` : `EXT_ID:${id} AND SRC:MED`, asking);
			const same = held?.meta.keys.includes(`${source}:${id}`) ? held : undefined;
			return { meta: same?.meta, copies: same?.pdf ? [europePmcFile(same.pdf)] : source === "pmc" ? [europePmcFile(id)] : [] };
		}
		case "biorxiv": case "medrxiv": return await preprint(id, version, [source], asking) ?? { copies: version ? [throughKeating(ref)] : [] };
		case "acl": return { meta: fromCrossref(await ask(`https://api.crossref.org/works/${encodeURIComponent(`10.18653/v1/${id}`)}`, asking)), copies: [throughKeating(ref)] };
		case "web": return { copies: [`https://${id}`] };
		case "openreview": case "file": case "keating": return { copies: [] };
	}
}

export interface Received { bytes: number; of?: number }

/** Fetches the first copy that is really a PDF. Says why when none is. */
export async function downloadPaper(copies: readonly string[], { fetch = globalThis.fetch.bind(globalThis), signal, onReceived }: Asking & { onReceived?(received: Received): void } = {}): Promise<Uint8Array> {
	let problem = new PaperSourceError("closed", "Its publisher does not let other sites fetch this paper.");
	for (const url of copies) {
		const stop = new AbortController();
		let quiet = setTimeout(() => stop.abort(), QUIET_MS);
		try {
			const response = await fetch(url, { ...PLAIN, signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal, headers: { Accept: "application/pdf" } });
			if (!response.ok || !response.body) {
				problem = response.status === 404 ? new PaperSourceError("missing", "The source has no PDF of this paper.") : new PaperSourceError("unreachable", "The source did not give out this paper just now.");
				continue;
			}
			const of = Number(response.headers.get("content-length")) || undefined;
			if (of && of > MAX_PAPER_BYTES) throw new PaperSourceError("too_large", "This PDF is larger than Keating opens.");
			const parts: Uint8Array[] = [];
			let bytes = 0;
			const reader = response.body.getReader();
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				clearTimeout(quiet);
				quiet = setTimeout(() => stop.abort(), QUIET_MS);
				parts.push(value);
				bytes += value.byteLength;
				if (bytes > MAX_PAPER_BYTES) { await reader.cancel(); throw new PaperSourceError("too_large", "This PDF is larger than Keating opens."); }
				onReceived?.({ bytes, of });
			}
			const file = new Uint8Array(bytes);
			let at = 0;
			for (const part of parts) { file.set(part, at); at += part.byteLength; }
			if (isPdf(file)) return file;
			problem = new PaperSourceError("not_a_pdf", "What came back was not a PDF.");
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof PaperSourceError) problem = error;
			else problem = globalThis.navigator?.onLine === false ? new PaperSourceError("offline", "This device is offline.") : new PaperSourceError("unreachable", "The source did not let Keating fetch this paper.");
		} finally {
			clearTimeout(quiet);
		}
	}
	throw problem;
}

/** Files begin with `%PDF`, sometimes after a few stray bytes. */
export function isPdf(bytes: Uint8Array): boolean {
	return new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
}

/** Where a reader can get the paper themselves when Keating cannot. */
export function placeToGetIt(ref: PaperRef): string | undefined {
	return ref.source === "openreview" ? `https://openreview.net/pdf?id=${ref.id}` : sourcePage(ref);
}

/** Every key this paper is known by, its own address first. */
export const allKeys = (ref: PaperRef, meta?: Pick<PaperMeta, "keys">, also: readonly string[] = []): string[] => [...new Set([...keysOf(ref), ...(meta?.keys ?? []), ...also])];
