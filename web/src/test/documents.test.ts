import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { AppendMessage } from "@assistant-ui/react";
import { IDBFactory } from "fake-indexeddb";
import { contentFromAppendMessage } from "../components/chat/user-message";
import { attachmentCardOf, attachmentDocumentOf, attachmentSegments, attachmentText } from "../keating/attachment-text";
import {
	deleteDocument, documentId, listDocuments, loadDocument, loadDocumentFile, resetDocumentStore, saveDocument, saveDocumentPages,
} from "../keating/documents/document-store";
import { documentModelText, pageRanges } from "../keating/documents/ingest-document";
import { dealPages, mergePages } from "../keating/documents/read-document";
import { pageNeedsOcr, progressLabel, type ReadPage } from "../keating/documents/types";
import { browserInputMessages } from "../lib/browser-model-input";

const page = (number: number, source: ReadPage["source"], markdown = `Page ${number} text`): ReadPage =>
	({ number, width: 612, height: 792, markdown: source === "pending" ? "" : markdown, source, lines: [] });

describe("which pages are read from their image", () => {
	test("scans, empty and garbled pages are; sparse text and pictures beside real text are not", () => {
		expect(pageNeedsOcr({ needsOcr: true, reasons: ["scanned"] }, "")).toBe(true);
		expect(pageNeedsOcr({ needsOcr: true, reasons: ["garbled"] }, "□□□ □□")).toBe(true);
		expect(pageNeedsOcr({ needsOcr: true, reasons: ["sparse-text"] }, "Exercice 1")).toBe(false);
		expect(pageNeedsOcr({ needsOcr: true, reasons: ["embedded-images"] }, "Figure 2 shows the apparatus.")).toBe(false);
		expect(pageNeedsOcr({ needsOcr: true, reasons: ["sparse-text"] }, "  ")).toBe(true);
		expect(pageNeedsOcr({ needsOcr: false, reasons: [] }, "")).toBe(false);
	});

	test("scanned pages are dealt out so each worker's share spans the document", () => {
		expect(dealPages([2, 3, 4, 5, 6], 2)).toEqual([[2, 4, 6], [3, 5]]);
		expect(dealPages([7], 3)).toEqual([[7]]);
		expect(dealPages([1, 2], 0)).toEqual([[1, 2]]);
	});

	test("pages read later replace their placeholders in document order", () => {
		const merged = mergePages([page(1, "text"), page(2, "pending"), page(3, "pending")], [page(3, "ocr", "three"), page(2, "ocr", "two")]);
		expect(merged.map((entry) => [entry.number, entry.source, entry.markdown])).toEqual([[1, "text", "Page 1 text"], [2, "ocr", "two"], [3, "ocr", "three"]]);
	});

	test("progress reads as the page being worked on", () => {
		expect(progressLabel({ stage: "opening" })).toBe("Opening");
		expect(progressLabel({ stage: "model" })).toBe("Getting the reading model");
		expect(progressLabel({ stage: "reading", done: 0, of: 12 })).toBe("Reading page 1 of 12");
		expect(progressLabel({ stage: "reading", done: 12, of: 12 })).toBe("Reading page 12 of 12");
	});
});

describe("the text a tutor receives", () => {
	test("page numbers collapse into ranges", () => {
		expect(pageRanges([2, 5, 6, 7, 9])).toBe("2, 5–7, 9");
		expect(pageRanges([])).toBe("");
	});

	test("a fully digital document is its pages and nothing else", () => {
		expect(documentModelText("notes.pdf", [page(1, "text"), page(2, "text")])).toBe(
			'<pdf filename="notes.pdf" pages="2">\n<page number="1">\nPage 1 text\n</page>\n<page number="2">\nPage 2 text\n</page>\n</pdf>');
	});

	test("the tutor is told which pages came from OCR and which are unread", () => {
		const text = documentModelText("scan.pdf", [page(1, "text"), page(2, "ocr"), page(3, "ocr"), page(4, "pending")]);
		expect(text).toContain("Read from scanned pages by OCR, so small misreadings are possible: 2–3.");
		expect(text).toContain("Scanned and not read yet, so not included: 4.");
		expect(text).not.toContain('<page number="4">');
	});

	test("a long document is cut at a page boundary and says what is missing", () => {
		const pages = [page(1, "text", "a".repeat(60)), page(2, "text", "b".repeat(60)), page(3, "text", "c".repeat(60))];
		const text = documentModelText("book.pdf", pages, 100);
		expect(text).toContain('<page number="1">');
		expect(text).not.toContain('<page number="2">');
		expect(text).toContain("Left out because the document is long: 2–3.");
		// The first page is sent whatever its length.
		expect(documentModelText("book.pdf", [page(1, "text", "a".repeat(500))], 100)).toContain("a".repeat(500));
	});

	test("the chat row shows the document's real length, not just the pages sent", () => {
		const text = attachmentText("scan.pdf", "application/pdf", documentModelText("scan.pdf", [page(1, "text"), page(2, "pending"), page(3, "pending")]));
		expect(attachmentSegments(text)).toEqual([{ type: "attachment", file: { name: "scan.pdf", type: "application/pdf", kind: "PDF", pages: 3 } }]);
	});
});

describe("a stored document's id travels with the chat, not to the model", () => {
	const id = "0123456789abcdef0123456789abcdef";
	const text = attachmentText("scan.pdf", "application/pdf", documentModelText("scan.pdf", [page(1, "ocr", "Concept")]));
	const message = {
		role: "user",
		content: [{ type: "text", text: "Here are my notes" }],
		attachments: [{ id: "a", type: "document", name: "scan.pdf", contentType: "application/pdf", status: { type: "complete" },
			content: [{ type: "text", text, keatingDocument: id }] }],
	} as unknown as AppendMessage;

	test("the saved turn keeps the id and the request leaves it out", () => {
		const content = contentFromAppendMessage(message);
		expect(attachmentDocumentOf(content[1])).toBe(id);
		const browser = JSON.stringify(browserInputMessages({ systemPrompt: "Tutor", messages: [{ role: "user", content, timestamp: 1 }] } as never, false));
		expect(browser).toContain("Concept");
		expect(browser).not.toContain("keatingDocument");
		expect(browser).not.toContain(id);
	});

	test("only a well-formed id is accepted, from the part or from the file card", () => {
		expect(attachmentDocumentOf({ keatingDocument: "../../etc/passwd" })).toBeUndefined();
		expect(attachmentDocumentOf({ keatingDocument: id.toUpperCase() })).toBeUndefined();
		expect(attachmentCardOf(`application/pdf;keating-detail=PDF%2C%203%20pages;keating-doc=${id}`)).toEqual({ type: "application/pdf", detail: "PDF, 3 pages", document: id });
		expect(attachmentCardOf("application/pdf;keating-detail=PDF%2C%203%20pages;keating-doc=nope")).toBeNull();
		expect(attachmentCardOf("application/pdf;keating-detail=PDF%2C%203%20pages")).toEqual({ type: "application/pdf", detail: "PDF, 3 pages" });
	});
});

describe("documents kept on this device", () => {
	let original: PropertyDescriptor | undefined;
	beforeEach(() => {
		original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
		Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: new IDBFactory() });
		resetDocumentStore();
	});
	afterEach(() => {
		if (original) Object.defineProperty(globalThis, "indexedDB", original);
		else Reflect.deleteProperty(globalThis, "indexedDB");
		resetDocumentStore();
	});

	test("the same bytes always get the same id", async () => {
		const first = await documentId(new TextEncoder().encode("%PDF-1.7 one"));
		expect(first).toMatch(/^[a-f0-9]{32}$/);
		expect(await documentId(new TextEncoder().encode("%PDF-1.7 one"))).toBe(first);
		expect(await documentId(new TextEncoder().encode("%PDF-1.7 two"))).not.toBe(first);
	});

	test("a document comes back with its file, and later reading replaces its pages", async () => {
		const file = new Blob(["%PDF-1.7 scan"], { type: "application/pdf" });
		await saveDocument({ id: "a".repeat(32), name: "scan.pdf", type: "application/pdf", size: file.size, addedAt: "2026-12-11T10:00:00.000Z", pages: [page(1, "text"), page(2, "pending")] }, file);
		await saveDocument({ id: "b".repeat(32), name: "later.pdf", type: "application/pdf", size: 3, addedAt: "2026-12-11T11:00:00.000Z", pages: [page(1, "text")] }, new Blob(["abc"]));
		expect((await loadDocument("a".repeat(32)))?.pages.map((entry) => entry.source)).toEqual(["text", "pending"]);
		expect(await (await loadDocumentFile("a".repeat(32)))?.text()).toBe("%PDF-1.7 scan");
		expect((await listDocuments()).map((entry) => [entry.name, entry.pageCount])).toEqual([["later.pdf", 1], ["scan.pdf", 2]]);

		await saveDocumentPages("a".repeat(32), [page(1, "text"), page(2, "ocr", "now read")]);
		expect((await loadDocument("a".repeat(32)))?.pages[1]).toMatchObject({ source: "ocr", markdown: "now read" });

		await deleteDocument("a".repeat(32));
		expect(await loadDocument("a".repeat(32))).toBeUndefined();
		expect(await loadDocumentFile("a".repeat(32))).toBeUndefined();
		expect(await loadDocument("missing")).toBeUndefined();
	});
});
