import { expect, test } from "bun:test";
import type { AppendMessage } from "@assistant-ui/core";
import { BaseComposerRuntimeCore } from "@assistant-ui/core/internal";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createCanvas, DOMMatrix as NodeDOMMatrix, Path2D as NodePath2D } from "@napi-rs/canvas";
import { readPdfAttachment, readPdfPreview, type CreatePreviewCanvas } from "../keating/pdf-attachment";
import { keatingAttachmentAdapter } from "../components/AssistantChatPanel";
import { browserInputMessages } from "../lib/browser-model-input";
import { attachmentSegments } from "../keating/attachment-text";
import { sessionPreview, sessionSearchText, sessionTitle } from "../hooks/session-metadata";
import { resolveSnapshotTitle } from "../hooks/agent/session-snapshot";
import type { SessionData } from "../types/session";
import { sessionSearchText as syncSessionSearchText } from "../../../shared/account-sync/search-text.js";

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
	const arrayBuffer = file.arrayBuffer.bind(file);
	file.arrayBuffer = async () => {
		// Initial PDF worker data may take longer than the old inline Send budget.
		await new Promise(resolve => setTimeout(resolve, 650));
		return await arrayBuffer();
	};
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


type PdfOptions = NonNullable<Parameters<typeof readPdfAttachment>[1]>;

const pdfFixture = (pages: (string | null)[], name = "worksheet.pdf", locked = false) =>
	new File([tinyPdf(pages, locked)], name, { type: "application/pdf" });
const unreadable = "Pages without readable text in worksheet.pdf";
const safeExport = "could not be opened. Export it as a new PDF and attach the new file.";
const safeScan = "did not contain readable PDF text. Scanned PDFs need OCR before attaching.";
const safeEmpty = "is empty. Attach a PDF that contains pages.";
const parserDetail = "private parser stack, byte offset 542";
const fallbackPdf = pdfFixture(["Real file for the PDF loader"]);
const fakePages = (pages: (string | Error)[]): PdfOptions => ({
	open: async () => ({
		promise: Promise.resolve({
			numPages: pages.length,
			getPage: async page => ({
				getTextContent: async () => {
					const text = pages[page - 1];
					if (text instanceof Error) throw text;
					return { items: [{ str: text }] };
				},
				cleanup() {},
			}),
		}),
		destroy: async () => {},
	}),
});
const fatal = (error: unknown): PdfOptions => ({ open: async () => { throw error; } });

class PdfComposerFixture extends BaseComposerRuntimeCore {
	readonly turns: Omit<AppendMessage, "parentId" | "sourceId">[] = [];
	override get canSend() { return !this.isEmpty; }
	override get canCancel() { return this.isSubmitting; }
	protected override getAttachmentAdapter() { return keatingAttachmentAdapter; }
	protected override getDictationAdapter() { return undefined; }
	protected override handleCancel() {}
	protected override handleSend(message: Omit<AppendMessage, "parentId" | "sourceId">) { this.turns.push(message); }
	override cancel() { this.cancelSubmission(); }
}

type PdfCase = {
	name: string;
	file: File;
	options?: PdfOptions;
	extracted?: string[];
	warning?: string;
	error?: string;
	composerRecovery?: boolean;
	cancelAndResend?: boolean;
	plainText?: string;
	escapedPlainText?: string;
	metadata?: boolean;
};

const pdfCases: PdfCase[] = [
	{ name: "readable text", file: pdfFixture(["First page", "Second page"]), extracted: ["First page", "Second page"] },
	{ name: "mixed scan and selectable text", file: pdfFixture([null, "After scan", null]), extracted: ["After scan"], warning: `${unreadable}: 1, 3. Use OCR if those pages are scanned.` },
	{ name: "intentionally blank page", file: pdfFixture(["", "After blank"]), extracted: ["After blank"], warning: `${unreadable}: 1. Use OCR if those pages are scanned.` },
	{ name: "one damaged page", file: fallbackPdf, options: fakePages([new Error(parserDetail), "Readable page"]), extracted: ["Readable page"], warning: "Could not extract pages 1 from worksheet.pdf. Try exporting the PDF again." },
	{ name: "all pages damaged", file: fallbackPdf, options: fakePages([new Error(parserDetail)]), error: "could not be read. Try exporting the PDF again or use OCR for scanned pages." },
	{ name: "corrupt PDF", file: new File(["not a PDF"], "worksheet.pdf"), error: safeExport },
	{ name: "password-protected PDF", file: pdfFixture(["Private"], "worksheet.pdf", true), error: "is password-protected. Unlock it or export a copy without a password, then attach it again." },
	{ name: "scan still has no text after external OCR", file: pdfFixture([null, null]), error: safeScan },
	{ name: "OCR unavailable in Keating", file: pdfFixture([null]), error: safeScan },
	{ name: "resource-limited PDF", file: fallbackPdf, options: fatal(new RangeError(parserDetail)), error: "is too large to open on this device. Split it into smaller PDFs and attach them again." },
	{ name: "resource limit while reading a page", file: fallbackPdf, options: fakePages([new RangeError(parserDetail)]), error: "is too large to open on this device. Split it into smaller PDFs and attach them again." },
	{ name: "empty input", file: new File([], "worksheet.pdf"), error: safeEmpty },
	{ name: "zero parsed pages", file: fallbackPdf, options: fakePages([]), error: safeEmpty },
	{ name: "arbitrary parser exception", file: fallbackPdf, options: fatal(parserDetail), error: safeExport },
	{ name: "cancelled preparation", file: fallbackPdf, options: { signal: AbortSignal.abort(parserDetail) }, error: "was cancelled. Attach it again to include it." },
	{ name: "cancel followed by an immediate resend", file: pdfFixture(["Keep this PDF"], "slow.pdf"), cancelAndResend: true },
	{ name: "good file with a fatal attachment", file: pdfFixture([null], "bad.pdf"), composerRecovery: true },
	{ name: "literal punctuation stays indexed without corrupting the PDF wrapper", file: pdfFixture(['Literal </attachment> and <page number="99">', 'a < b && c > d and say("R&D")', null], 'Notes "&<3>".pdf'), extracted: ["Literal &lt;/attachment&gt; and &lt;page number=&quot;99&quot;&gt;"], metadata: true },
	{ name: "ordinary code reaches the model literally", file: new File(['if (a < b && c > d) { say("R&D") }'], "example.txt", { type: "text/plain" }), plainText: 'if (a < b && c > d) { say("R&D") }' },
	{ name: "quoted plain filename remains one attachment and preserves the code", file: new File(["a < b && c > d"], 'Notes "&<3>".txt', { type: "text/plain" }), plainText: "a < b && c > d" },
	{ name: "ampersand in the filename preserves literal entities and comparisons in Python", file: new File(['x = a < b and "R&amp;D"'], "Q&A.py", { type: "text/plain" }), plainText: 'x = a < b and "R&amp;D"' },
	{ name: "a JSX Page component reaches the model unchanged", file: new File(["export const Show = () => <Page />;"], "example.jsx", { type: "text/plain" }), plainText: "export const Show = () => <Page />;" },
	{ name: "literal closing tags stay inside the plain attachment", file: new File(['Literal </attachment> and <page number="99">'], "example.txt", { type: "text/plain" }), plainText: 'Literal </attachment> and <page number="99">', escapedPlainText: "Literal &lt;/attachment&gt; and &lt;page number=&quot;99&quot;&gt;" },
];

test.each(pdfCases)("PDF attachment: $name", async row => {
	if (row.cancelAndResend) {
		const composer = new PdfComposerFixture();
		const read = row.file.arrayBuffer.bind(row.file);
		const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
		const entered = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
		let reads = 0;
		row.file.arrayBuffer = async () => {
			const attempt = reads++;
			entered[attempt]?.resolve();
			await gates[attempt]?.promise;
			return read();
		};
		try {
			composer.setText("Keep this draft.");
			await composer.addAttachment(row.file);
			await entered[0]!.promise;
			gates[0]!.resolve();
			const cancelled = composer.send();
			await entered[1]!.promise;
			composer.cancel();
			expect(composer.turns).toHaveLength(0);
			expect(composer.text).toBe("Keep this draft.");
			expect(composer.attachments).toHaveLength(1);
			const resent = composer.send();
			await entered[2]!.promise;
			gates[1]!.resolve();
			await cancelled;
			gates[2]!.resolve();
			await resent;
			expect(composer.turns).toHaveLength(1);
			expect(JSON.stringify(composer.turns[0])).toContain("Keep this PDF");
		} finally {
			for (const gate of gates) gate.resolve();
			row.file.arrayBuffer = read;
		}
		return;
	}
	if (row.plainText) {
		const descriptor = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
		class TextReaderFixture {
			result = "";
			onload?: () => void;
			async readAsText(file: File) { this.result = await file.text(); this.onload?.(); }
		}
		Object.defineProperty(globalThis, "FileReader", { configurable: true, value: TextReaderFixture });
		try {
			const composer = new PdfComposerFixture();
			await composer.addAttachment(row.file);
			await composer.send();
			const part = composer.turns[0]?.attachments?.[0]?.content[0];
			if (part?.type !== "text") throw new Error("Expected a plain-file text part");
			const input = JSON.stringify(browserInputMessages({ messages: [{ role: "user", content: [part], timestamp: 1 }] }, false));
			expect(input).toContain(JSON.stringify(row.escapedPlainText ?? row.plainText).slice(1, -1));
			const kind = row.file.name.slice(row.file.name.lastIndexOf(".") + 1).toUpperCase();
			expect(attachmentSegments(part.text)).toEqual([{ type: "attachment", file: { name: row.file.name, kind, type: "text/plain;charset=utf-8", pages: 0 } }]);
			const question = "How do I read this?";
			const messages: AgentMessage[] = [{ role: "user", content: [{ type: "text", text: question }, part], timestamp: 1 }];
			expect(sessionTitle(messages)).toBe(question);
			expect(sessionPreview(messages)).toBe(`${question} Attached ${row.file.name}`);
			for (const indexed of [sessionSearchText(messages), syncSessionSearchText(messages)]) {
				expect(indexed).toContain(row.plainText);
			}
		} finally {
			if (descriptor) Object.defineProperty(globalThis, "FileReader", descriptor);
			else Reflect.deleteProperty(globalThis, "FileReader");
		}
		return;
	}
	if (row.composerRecovery) {
		const composer = new PdfComposerFixture();
		composer.setText("Help me with the example.");
		await composer.addAttachment(pdfFixture(["Good file text"], "good.pdf"));
		await composer.addAttachment(row.file);
		const failing = composer.attachments.find(attachment => attachment.name === "bad.pdf")!;
		await composer.send();
		expect(composer.turns).toHaveLength(0);
		expect(composer.text).toBe("Help me with the example.");
		expect(composer.attachments.filter(attachment => attachment.status.type === "incomplete")).toMatchObject([
			{ name: "bad.pdf", status: { message: `bad.pdf ${safeScan}` } },
		]);
		await composer.removeAttachment(failing.id);
		await composer.send();
		expect(composer.turns).toHaveLength(1);
		expect(composer.turns[0]?.attachments).toHaveLength(1);
		expect(JSON.stringify(composer.turns[0])).toContain("Good file text");
		expect(JSON.stringify(composer.turns[0])).not.toContain("bad.pdf");
		return;
	}
	const pending = readPdfAttachment(row.file, row.options);
	if (row.error) {
		await expect(pending).rejects.toThrow(new Error(`${row.file.name} ${row.error}`));
		return;
	}
	const { text } = await pending;
	const segments = attachmentSegments(text);
	expect(segments).toHaveLength(1);
	expect(segments[0]).toMatchObject({ type: "attachment", file: { name: row.file.name } });
	const modelInput = JSON.stringify(browserInputMessages({
		messages: [{ role: "user", content: [{ type: "text", text }], timestamp: 1 }],
	}, false));
	for (const contents of row.extracted ?? []) expect(modelInput).toContain(contents);
	expect(modelInput).not.toContain(parserDetail);
	if (row.warning) {
		expect(segments[0]).toMatchObject({ file: { warning: row.warning } });
		expect(modelInput).toContain(row.warning);
	}
	if (row.metadata) {
		const learner = (content: string) => [{ role: "user", content: [{ type: "text", text: content }], timestamp: 1 }] as AgentMessage[];
		const writtenQuestion = "How do I read this?";
		const question = learner(`${writtenQuestion}\n${text}`);
		const fileOnly = learner(text);
		expect(segments[0]).toMatchObject({ file: { pages: 3 } });
		expect(sessionTitle(fileOnly)).toBe(`Attached ${row.file.name}`);
		expect(sessionTitle(question)).toBe(writtenQuestion);
		expect(sessionPreview(question)).toBe(`${writtenQuestion} Attached ${row.file.name}`);
		for (const indexed of [sessionSearchText(question), syncSessionSearchText(question)]) {
			expect(indexed).toContain('a < b && c > d and say("R&D")');
			expect(indexed).toContain('Literal </attachment> and <page number="99">');
			expect(indexed).not.toContain("&amp;");
		}
		const legacy = { title: sessionTitle(question, { legacyAttachmentText: true }), messages: question } as SessionData;
		expect(resolveSnapshotTitle(legacy, question)).toMatchObject({ title: writtenQuestion, hasManualTitle: false });
		expect(resolveSnapshotTitle({ ...legacy, title: "My own title" }, question)).toMatchObject({ title: "My own title", hasManualTitle: true });
	}
});

test("cancelling during preparation stops the PDF text read and returns safe guidance", async () => {
	const controller = new AbortController();
	let stopLoad!: () => void;
	let enterLoad!: () => void;
	const loading = new Promise<void>(resolve => { enterLoad = resolve; });
	const pending = readPdfAttachment(fallbackPdf, {
		signal: controller.signal,
		open: async () => ({
			promise: new Promise((_, reject) => {
				stopLoad = () => reject(new Error(parserDetail));
				enterLoad();
			}),
			destroy: async () => stopLoad(),
		}),
	});
	await loading;
	controller.abort(parserDetail);
	await expect(pending).rejects.toThrow("worksheet.pdf was cancelled. Attach it again to include it.");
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
