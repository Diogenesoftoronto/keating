import { expect, test } from "bun:test";
import { createCanvas, DOMMatrix as NodeDOMMatrix, Path2D as NodePath2D } from "@napi-rs/canvas";
import { readPdfAttachment, readPdfPreview, type CreatePreviewCanvas } from "../keating/pdf-attachment";
import { keatingAttachmentAdapter } from "../components/AssistantChatPanel";
import { browserInputMessages } from "../lib/browser-model-input";
import { attachmentSegments } from "../keating/attachment-text";

/** A real two-page PDF with a text layer, built byte by byte so offsets are exact. */
function tinyPdf(pages: (string | null)[], locked = false): Uint8Array<ArrayBuffer> {
	const objects: string[] = [];
	const add = (body: string) => { objects.push(body); return objects.length; };
	const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
	const encryption = locked ? add(`<< /Filter /Standard /V 1 /R 2 /O <${"01".repeat(32)}> /U <${"02".repeat(32)}> /P -4 >>`) : null;
	const pagesId = objects.length + 1 + pages.length * 2;
	const kids: number[] = [];
	for (const text of pages) {
		// null draws a raster image with no text layer.
		const stream = text === null
			? "q 72 0 0 72 72 600 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID FF0000> EI Q"
			: `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
		const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
		kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
	}
	add(`<< /Type /Pages /Kids [${kids.map(id => `${id} 0 R`).join(" ")}] /Count ${kids.length} >>`);
	const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n`; });
	const xref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
	const protection = encryption ? ` /Encrypt ${encryption} 0 R /ID [<0011223344556677><0011223344556677>]` : "";
	out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R${protection} >>\nstartxref\n${xref}\n%%EOF\n`;
	return new TextEncoder().encode(out) as Uint8Array<ArrayBuffer>;
}

const nodeCanvas: CreatePreviewCanvas = (width, height) => createCanvas(width, height) as never;

test("an attached PDF gives the model its text and the chat a picture of page 1", async () => {
	// pdf.js draws with the global Path2D and DOMMatrix, and schedules drawing with
	// window.requestAnimationFrame whenever a `window` exists. Other suites leave DOM
	// stand-ins for all three, so this case runs against Node's canvas with no window.
	const scope = globalThis as Record<string, unknown>;
	const names = ["Path2D", "DOMMatrix", "window"] as const;
	const previous = names.map(name => [name, Object.getOwnPropertyDescriptor(scope, name)] as const);
	for (const name of names) Object.defineProperty(scope, name, { configurable: true, writable: true,
		value: name === "Path2D" ? NodePath2D : name === "DOMMatrix" ? NodeDOMMatrix : undefined });
	try { await firstPageCase(); }
	finally { for (const [name, descriptor] of previous) descriptor ? Object.defineProperty(scope, name, descriptor) : delete scope[name]; }
}, 30_000);

async function firstPageCase() {
	const file = Object.assign(new Blob([tinyPdf(["Concept Proposal: Keating", "Second page"])], { type: "application/pdf" }), { name: "draft.pdf" });
	const { text } = await readPdfAttachment(file);
	const preview = await readPdfPreview(file, { signal: new AbortController().signal, createCanvas: nodeCanvas });
	expect(text).toContain("Concept Proposal: Keating");
	expect(text).toContain('<page number="2">');
	expect(attachmentSegments(text)).toEqual([{ type: "attachment", file: { name: "draft.pdf", type: "application/pdf", kind: "PDF", pages: 2 } }]);
	expect(preview?.startsWith("data:image/jpeg;base64,")).toBe(true);
	// Small enough to save with the chat.
	expect(preview!.length).toBeLessThan(80_000);
}

test("a page that cannot be drawn still attaches the text", async () => {
	const file = Object.assign(new Blob([tinyPdf(["Only text"])], { type: "application/pdf" }), { name: "plain.pdf" });
	const broken: CreatePreviewCanvas = () => { throw new Error("no canvas here"); };
	const { text } = await readPdfAttachment(file);
	const preview = await readPdfPreview(file, { signal: new AbortController().signal, createCanvas: broken });
	expect(text).toContain("Only text");
	expect(preview).toBeUndefined();
}, 30_000);


test("an image-only PDF is refused with an OCR explanation", async () => {
	const file = new File([tinyPdf([null])], "scan.pdf", { type: "application/pdf" });
	await expect(readPdfAttachment(file)).rejects.toThrow("Scanned PDFs need OCR");
});

test("invalid, empty and locked PDFs give the learner different recovery guidance", async () => {
	const corrupt = new File(["not a PDF"], "bad.pdf", { type: "application/pdf" });
	const empty = new File([], "empty.pdf", { type: "application/pdf" });
	const locked = new File([tinyPdf(["Private"], true)], "locked.pdf", { type: "application/pdf" });
	await expect(readPdfAttachment(corrupt)).rejects.toThrow("bad.pdf could not be opened. Export it as a new PDF");
	await expect(readPdfAttachment(empty)).rejects.toThrow("empty.pdf is empty. Attach a PDF that contains pages.");
	await expect(readPdfAttachment(locked)).rejects.toThrow("locked.pdf is password-protected. Unlock it or export a copy without a password");
});

test("a mixed PDF identifies unreadable pages beside the file card and keeps subsequent text", async () => {
	const file = new File([tinyPdf([null, "Middle", null, "Last"])], "mixed.pdf", { type: "application/pdf" });
	const { text } = await readPdfAttachment(file);
	expect(text).toContain("Middle");
	expect(text).toContain("Last");
	expect(attachmentSegments(text)).toEqual([
		{ type: "attachment", file: { name: "mixed.pdf", type: "application/pdf", kind: "PDF", pages: 4 } },
		{ type: "text", text: "Pages without readable text in mixed.pdf: 1, 3. Scanned pages need OCR." },
	]);
});

test("the composer sends readable pages while the preview animation frame is held", async () => {
	let frameScheduled!: () => void;
	const scheduled = new Promise<void>(resolve => { frameScheduled = resolve; });
	const previous = ["window", "document"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
	Object.defineProperty(globalThis, "window", { configurable: true, value: {
		requestAnimationFrame: () => { frameScheduled(); return 1; },
		cancelAnimationFrame: () => {},
	} });
	Object.defineProperty(globalThis, "document", { configurable: true, value: {
		createElement: () => createCanvas(1, 1),
	} });
	try {
		const file = new File([tinyPdf(["Send this page", null, "Send the last page"])], "stalled.pdf", { type: "application/pdf" });
		const added = keatingAttachmentAdapter.add({ file });
		if (Symbol.asyncIterator in added) throw new Error("Expected a single added attachment.");
		const attachment = await added;
		await scheduled;
		const sent = await keatingAttachmentAdapter.send(attachment);
		const part = sent.content.find(part => part.type === "text");
		expect(part?.text).toContain("Send this page");
		expect(part?.text).toContain("Send the last page");
		expect(part?.text).toContain("Pages without readable text in stalled.pdf: 2.");
		const messages = browserInputMessages({
			messages: [{ role: "user", content: [{ type: "text", text: part!.text }], timestamp: 1 }],
		}, false);
		expect(JSON.stringify(messages)).toContain("Send this page");
		expect(JSON.stringify(sent.content)).not.toContain("keatingPreview");
	} finally {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	}
});
