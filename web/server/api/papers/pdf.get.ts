import { defineEventHandler, getRequestURL } from "h3";
import { acquirePublicConcurrency, consumePublicRateLimit } from "../../utils/public-abuse";
import { fetchPaperFile, PAPER_FILE_SECONDS, paperFileAddress, PaperFileError, type PaperFileProblem } from "../../utils/paper-file";

const STATUS: Record<PaperFileProblem, number> = { not_a_paper: 400, not_found: 404, not_a_pdf: 502, too_large: 413, unavailable: 502 };

/** One paper's PDF, from an archive that browsers on other sites may not read. See `paper-file.ts` for what it will not do. */
export default defineEventHandler(async (event) => {
	const refuse = (code: PaperFileProblem, message: string) => Response.json({ statusCode: STATUS[code], message, code }, { status: STATUS[code], headers: { "Cache-Control": "no-store" } });
	const address = paperFileAddress(getRequestURL(event).searchParams.get("paper") ?? "");
	if (!address) return refuse("not_a_paper", "This fetches papers from bioRxiv, medRxiv and the ACL Anthology only.");

	await consumePublicRateLimit(event, { bucket: "paper-file-client", limit: 30, windowSeconds: 600 });
	await consumePublicRateLimit(event, { bucket: "paper-file-global", key: "global", limit: 300, windowSeconds: 600 });
	const own = await acquirePublicConcurrency(event, { bucket: "paper-file-client", limit: 2, leaseSeconds: PAPER_FILE_SECONDS });
	let all: () => Promise<void>;
	try { all = await acquirePublicConcurrency(event, { bucket: "paper-file-global", key: "global", limit: 12, leaseSeconds: PAPER_FILE_SECONDS }); } catch (error) { await own(); throw error; }

	try {
		const { body, bytes } = await fetchPaperFile(address, event.req.signal, () => { void own(); void all(); });
		return new Response(body, { headers: {
			"Content-Type": "application/pdf", "X-Content-Type-Options": "nosniff", "Content-Disposition": "attachment; filename=\"paper.pdf\"",
			...(bytes ? { "Content-Length": String(bytes) } : {}),
		} });
	} catch (error) {
		if (error instanceof PaperFileError) return refuse(error.code, error.message);
		throw error;
	}
});
