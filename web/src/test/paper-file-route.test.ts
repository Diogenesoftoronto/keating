import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { H3, type EventHandler } from "h3";
import config from "../../nitro.config";
import notFound from "../../server/api-not-found";
import readPaper from "../../server/api/papers/pdf.get";
import { MAX_PAPER_BYTES, paperFileAddress } from "../../server/utils/paper-file";
import { MemoryPublicAbuseStore, setPublicAbuseStoreForTests } from "../../server/utils/public-abuse";

/** Through the routes nitro.config declares, so one that is written but not registered fails here. */
const handlers = new Map<string, EventHandler>([["server/api-not-found.ts", notFound], ["server/api/papers/pdf.get.ts", readPaper]]);
const app = new H3();
for (const route of config.handlers ?? []) {
	const handler = typeof route.handler === "string" ? handlers.get(route.handler) : undefined;
	if (!handler || !route.route) continue;
	if (route.method) app.on(route.method, route.route, handler);
	else app.all(route.route, handler);
}

const PDF = new TextEncoder().encode(`%PDF-1.7\n${"x".repeat(5000)}\n%%EOF`);
const pdf = (init: ResponseInit = {}) => new Response(PDF, { headers: { "Content-Type": "application/pdf", "Content-Length": String(PDF.byteLength), "Set-Cookie": "tracker=1", ...init.headers }, ...("status" in init ? { status: init.status } : {}) });
const originalFetch = globalThis.fetch;
let asked: Array<{ url: string; headers: Headers }> = [];
let answer: (url: string) => Response | Promise<Response> = () => pdf();

beforeEach(() => {
	asked = [];
	answer = () => pdf();
	setPublicAbuseStoreForTests(new MemoryPublicAbuseStore(() => 1_000));
	globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
		asked.push({ url: String(input), headers: new Headers(init?.headers) });
		expect(init?.redirect).toBe("manual");
		return answer(String(input));
	}, { preconnect: originalFetch.preconnect }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; setPublicAbuseStoreForTests(); });

const get = (paper: string, headers: Record<string, string> = {}) => app.request(`http://keating.test/api/papers/pdf?paper=${encodeURIComponent(paper)}`, { headers });
const refusal = async (response: Response) => { const { code, message } = await response.json() as { code: string; message: string }; expect(message).toMatch(/^[A-Z].*\.$/); return `${response.status} ${code}`; };

describe("a paper from an archive", () => {
	test("arrives whole, as a PDF to keep, with nothing of the caller's passed on", async () => {
		const response = await get("biorxiv/10.1101/2020.12.30.424801v2", { cookie: "session=secret", authorization: "Bearer secret", "x-forwarded-for": "203.0.113.9" });
		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
		expect(response.headers.get("content-type")).toBe("application/pdf");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("content-disposition")).toStartWith("attachment");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(response.headers.get("access-control-allow-origin")).toBeNull();
		expect(asked.map((request) => request.url)).toEqual(["https://www.biorxiv.org/content/10.1101/2020.12.30.424801v2.full.pdf"]);
		expect([...asked[0]!.headers.keys()].sort()).toEqual(["accept", "user-agent"]);
		expect(asked[0]!.headers.get("user-agent")).not.toMatch(/keating|@|mailto/i);
	});

	test("may be redirected by the archive, within the archive", async () => {
		answer = (url) => url.includes("www.medrxiv") ? new Response(null, { status: 302, headers: { Location: "https://medrxiv.org/content/other.full.pdf" } }) : pdf();
		expect((await get("medrxiv/10.1101/2021.01.05.21249237v1")).status).toBe(200);
		expect(asked).toHaveLength(2);
	});

	test.each([
		["biorxiv/10.1101/265272v1", "https://www.biorxiv.org/content/10.1101/265272v1.full.pdf"],
		["acl/P16-1174", "https://aclanthology.org/P16-1174.pdf"],
		["acl/2020.acl-main.463", "https://aclanthology.org/2020.acl-main.463.pdf"],
	])("%s is at %s", (paper, address) => { expect(paperFileAddress(paper)?.href).toBe(address); });
});

describe("what it will not fetch", () => {
	test.each([
		"", "arxiv/1706.03762", "doi/10.1371/journal.pone.0120644", "web/example.org/a.pdf", "https://example.org/a.pdf", "biorxiv/https://example.org", "biorxiv/10.1101/265272",
		"acl/../admin", "acl/P16-1174/../../x", "acl/P16-1174?x=1", "acl/P16-1174#x", "biorxiv/10.1101/1@example.org/v1", "biorxiv/10.1101/..%2f..%2fv1\\x", "file/0123456789abcdef0123456789abcdef", "constructor/x",
	])("%p", async (paper) => {
		const response = await get(paper);
		if (response.status === 200) throw new Error(`fetched ${asked[0]?.url}`);
		expect(await refusal(response)).toBe("400 not_a_paper");
		expect(asked).toEqual([]);
	});

	test.each(["https://example.org/paper.pdf", "http://www.biorxiv.org/a.pdf", "https://www.biorxiv.org:8443/a.pdf", "https://user@www.biorxiv.org/a.pdf", "https://www.biorxiv.org.example.org/a.pdf", "http://169.254.169.254/latest", "file:///etc/passwd", "//localhost/a.pdf"])("a redirect to %s", async (location) => {
		answer = () => new Response(null, { status: 302, headers: { Location: location } });
		expect(await refusal(await get("acl/P16-1174"))).toBe("502 unavailable");
		expect(asked).toHaveLength(1);
	});

	test("a redirect that never ends", async () => {
		answer = () => new Response(null, { status: 302, headers: { Location: "https://aclanthology.org/again.pdf" } });
		expect(await refusal(await get("acl/P16-1174"))).toBe("502 unavailable");
		expect(asked).toHaveLength(4);
	});

	test("a page dressed as a paper", async () => {
		answer = () => new Response("<html>Checking your browser</html>", { headers: { "Content-Type": "application/pdf" } });
		expect(await refusal(await get("acl/P16-1174"))).toBe("502 not_a_pdf");
		answer = () => new Response(PDF, { headers: { "Content-Type": "text/html" } });
		expect(await refusal(await get("acl/P16-1174"))).toBe("502 not_a_pdf");
	});

	test("a file that is too large, whether it says so or not", async () => {
		answer = () => pdf({ headers: { "Content-Type": "application/pdf", "Content-Length": String(MAX_PAPER_BYTES + 1) } });
		expect(await refusal(await get("acl/P16-1174"))).toBe("413 too_large");
		const block = new Uint8Array(8 * 1024 * 1024);
		block.set(PDF.subarray(0, 8));
		let sent = 0;
		answer = () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { sent += block.byteLength; controller.enqueue(block); } }), { headers: { "Content-Type": "application/pdf" } });
		const response = await get("acl/P16-1174");
		await expect(response.arrayBuffer()).rejects.toThrow();
		expect(sent).toBeLessThan(MAX_PAPER_BYTES + 4 * block.byteLength);
	});

	test("what the archive does not have, or will not give", async () => {
		answer = () => new Response("gone", { status: 404 });
		expect(await refusal(await get("acl/P16-1174"))).toBe("404 not_found");
		answer = () => new Response("no", { status: 403 });
		expect(await refusal(await get("acl/P16-1174"))).toBe("502 unavailable");
		answer = () => { throw new TypeError("connection reset"); };
		expect(await refusal(await get("acl/P16-1174"))).toBe("502 unavailable");
	});

	test("more than thirty in ten minutes, or more than two at once", async () => {
		const held: Response[] = [await get("acl/P16-1174"), await get("acl/P16-1174")];
		const third = await get("acl/P16-1174");
		expect(third.status).toBe(429);
		expect(third.headers.get("retry-after")).not.toBeNull();
		for (const response of held) await response.arrayBuffer();
		for (let count = 3; count < 30; count += 1) { const response = await get("acl/P16-1174"); expect(response.status).toBe(200); await response.arrayBuffer(); }
		expect((await get("acl/P16-1174")).status).toBe(429);
	});

	test("anything but a GET", async () => {
		const response = await app.request("http://keating.test/api/papers/pdf?paper=acl/P16-1174", { method: "POST" });
		expect(response.status).toBe(404);
		expect(asked).toEqual([]);
	});
});
