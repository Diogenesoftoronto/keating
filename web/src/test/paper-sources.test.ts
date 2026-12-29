import { describe, expect, test } from "bun:test";
import { parsePaperRef, type PaperRef } from "../../../shared/papers/index.js";
import { allKeys, downloadPaper, findPaper, isPdf, MAX_PAPER_BYTES, placeToGetIt } from "../keating/papers/sources";

/** Replies recorded from each service. Nothing here reaches a network. */
const recorded = (name: string) => Bun.file(new URL(`../../../test/fixtures/papers/${name}.json`, import.meta.url)).json();
const ref = (input: string): PaperRef => { const parsed = parsePaperRef(input); if (!parsed.ok) throw new Error(parsed.message); return parsed.ref; };

function services(replies: Record<string, unknown>) {
	const asked: Array<{ url: string; init?: RequestInit }> = [];
	return { asked, fetch: async (url: string, init?: RequestInit) => {
		asked.push({ url, init });
		const key = Object.keys(replies).find((part) => url.includes(part));
		if (key === undefined) return new Response("", { status: 404 });
		const reply = replies[key];
		if (reply instanceof Error) throw reply;
		return Response.json(reply);
	} };
}

describe("finding a paper", () => {
	test("arXiv: DataCite says what it is, arXiv has it", async () => {
		const { fetch, asked } = services({ "api.datacite.org/dois/10.48550": await recorded("datacite-1602.03837") });
		const found = await findPaper(ref("arXiv:1602.03837v2"), { fetch });
		expect(found.meta?.title).toBe("Observation of Gravitational Waves from a Binary Black Hole Merger");
		expect(found.copies).toEqual(["https://arxiv.org/pdf/1602.03837v2"]);
		// The learner's sign-ins and the page they are on stay out of it.
		for (const { url, init } of asked) {
			expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
			expect(url).not.toMatch(/mailto|email|keating/i);
		}
	});

	test("a DOI: Europe PMC holds an open copy", async () => {
		const { fetch } = services({ europepmc: await recorded("europepmc-pone.0120644"), "api.crossref.org": await recorded("crossref-pone.0120644") });
		const found = await findPaper(ref("10.1371/journal.pone.0120644"), { fetch });
		expect(found.copies).toEqual(["https://europepmc.org/api/getPdf?pmcid=PMC4492928"]);
		expect(found.meta).toMatchObject({ licence: { id: "cc-by-4.0" }, year: 2015 });
		expect(found.meta?.keys).toContain("pmc:PMC4492928");
	});

	test("a DOI nobody holds openly: the authors' copy on arXiv", async () => {
		const { fetch } = services({ "dois?query": await recorded("datacite-copy"), "api.crossref.org": { message: { title: ["A paper"], DOI: "10.1103/PhysRevLett.116.061102" } } });
		const found = await findPaper(ref("10.1103/PhysRevLett.116.061102"), { fetch });
		expect(found.copies).toEqual(["https://arxiv.org/pdf/1602.03837"]);
		expect(found.meta?.title).toBe("A paper");
	});

	test("a search that answers with some other paper is not believed", async () => {
		const { fetch } = services({ europepmc: await recorded("europepmc-pone.0120644") });
		expect(await findPaper(ref("10.1000/something.else"), { fetch })).toEqual({ meta: undefined, copies: [] });
		expect(await findPaper(ref("PMID: 1"), { fetch })).toEqual({ meta: undefined, copies: [] });
	});

	test("a preprint goes through Keating's own server, in the version named", async () => {
		const { fetch } = services({ "api.biorxiv.org/details/biorxiv": await recorded("biorxiv-2020.03.22.002386") });
		const expected = (version: number) => [`/api/papers/pdf?paper=${encodeURIComponent(`biorxiv/10.1101/2020.03.22.002386v${version}`)}`];
		expect((await findPaper(ref("https://www.biorxiv.org/content/10.1101/2020.03.22.002386v1"), { fetch })).copies).toEqual(expected(1));
		const newest = await findPaper(ref("10.1101/2020.03.22.002386"), { fetch });
		expect(newest.copies[0]).toStartWith("/api/papers/pdf?paper=biorxiv");
		expect(newest.meta?.venue).toBe("bioRxiv");
	});

	test("when every service is down, the paper is still tried where it lives", async () => {
		const fetch = async () => { throw new TypeError("Failed to fetch"); };
		expect(await findPaper(ref("1602.03837"), { fetch })).toEqual({ meta: undefined, copies: ["https://arxiv.org/pdf/1602.03837"] });
		expect((await findPaper(ref("https://openreview.net/forum?id=YicbFdNTTy"), { fetch })).copies).toEqual([]);
		expect(placeToGetIt(ref("https://openreview.net/forum?id=YicbFdNTTy"))).toBe("https://openreview.net/pdf?id=YicbFdNTTy");
	});

	test("stopping stops at once", async () => {
		const stop = new AbortController();
		const fetch = async () => { stop.abort(); throw new DOMException("stopped", "AbortError"); };
		await expect(findPaper(ref("10.1000/x"), { fetch, signal: stop.signal })).rejects.toThrow();
	});
});

describe("fetching it", () => {
	const PDF = new TextEncoder().encode("%PDF-1.7 and the rest");
	const serve = (response: () => Response) => ({ fetch: async () => response() });

	test("gives the bytes and says how many have come", async () => {
		const seen: number[] = [];
		const bytes = await downloadPaper(["https://example.org/a.pdf"], { ...serve(() => new Response(PDF, { headers: { "Content-Length": String(PDF.length) } })), onReceived: ({ bytes, of }) => { seen.push(bytes); expect(of).toBe(PDF.length); } });
		expect(bytes).toEqual(PDF);
		expect(seen.at(-1)).toBe(PDF.length);
	});

	test("tries the next copy when one fails", async () => {
		const fetch = async (url: string) => url.includes("first") ? new Response("<html>", { headers: { "Content-Type": "application/pdf" } }) : new Response(PDF);
		expect(await downloadPaper(["https://first.example/a", "https://second.example/a"], { fetch })).toEqual(PDF);
	});

	test.each<[string, string[], () => Response]>([
		["closed", [], () => new Response(PDF)],
		["missing", ["https://example.org/a"], () => new Response("", { status: 404 })],
		["unreachable", ["https://example.org/a"], () => new Response("", { status: 403 })],
		["unreachable", ["https://example.org/a"], () => { throw new TypeError("Failed to fetch"); }],
		["not_a_pdf", ["https://example.org/a"], () => new Response("<html>Sign in</html>")],
		["too_large", ["https://example.org/a"], () => new Response(PDF, { headers: { "Content-Length": String(MAX_PAPER_BYTES + 1) } })],
	])("says %s when that is so", async (problem, copies, response) => {
		await expect(downloadPaper(copies, serve(response))).rejects.toMatchObject({ problem });
	});

	test("knows a PDF by how it begins", () => {
		expect(isPdf(PDF)).toBe(true);
		expect(isPdf(new TextEncoder().encode("\n\n%PDF-1.4"))).toBe(true);
		expect(isPdf(new TextEncoder().encode("<!doctype html>"))).toBe(false);
		expect(isPdf(new Uint8Array())).toBe(false);
	});
});

test("one paper has one set of keys, however it was reached", () => {
	expect(allKeys(ref("1602.03837"), { keys: ["arxiv:1602.03837", "doi:10.1103/physrevlett.116.061102"] }, ["pmc:PMC1"])).toEqual(["arxiv:1602.03837", "doi:10.48550/arxiv.1602.03837", "doi:10.1103/physrevlett.116.061102", "pmc:PMC1"]);
});
