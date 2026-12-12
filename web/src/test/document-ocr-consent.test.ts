import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { OcrConsent } from "../components/documents/OcrConsent";
import { readDocument, readScannedPages } from "../keating/documents/read-document";
import { acceptOcrLicense, hasOcrConsent, OCR_LICENSE } from "../keating/documents/ocr-consent";
import type { ReadPage } from "../keating/documents/types";

test("mixed PDFs read their text immediately and only send an OCR job after the license is accepted", async () => {
	const page = (number: number, source: ReadPage["source"]): ReadPage => ({
		number, width: 40, height: 60, source, markdown: source === "pending" ? "" : "text", lines: [],
	});
	const requests: string[] = [];
	class Reader extends EventTarget {
		postMessage({ kind, id }: { kind: string; id: number }) {
			requests.push(kind);
			queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: {
				id, kind: kind === "survey" ? "surveyed" : "read",
				pages: kind === "survey" ? [page(1, "text"), page(2, "pending")] : [page(2, "ocr")],
			} })));
		}
		terminate() {}
	}
	const previous = ["window", "Worker"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
	const values = new Map<string, string>();
	Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
		getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
	} } });
	Object.defineProperty(globalThis, "Worker", { configurable: true, value: Reader });
	try {
		const markup = renderToStaticMarkup(createElement(OcrConsent, { onEnable() {} }));
		expect(markup).toContain(OCR_LICENSE);
		expect(markup).toContain("Enable scanned-page reading");
		const bytes = new Uint8Array();
		expect((await readDocument(bytes)).map(p => p.source)).toEqual(["text", "pending"]);
		await expect(readScannedPages(bytes, [2])).rejects.toThrow("Enable scanned-page reading");
		expect(requests).toEqual(["survey"]);
		acceptOcrLicense();
		expect([...values.values()]).toEqual(["yes"]);
		expect(hasOcrConsent()).toBe(true);
		expect((await readDocument(bytes)).map(p => p.source)).toEqual(["text", "ocr"]);
		expect(requests).toEqual(["survey", "survey", "ocr"]);
		// A cancelled job discards the idle test worker before the real Worker is restored.
		const controller = new AbortController();
		const stopped = readDocument(bytes, { signal: controller.signal });
		controller.abort();
		await expect(stopped).rejects.toThrow("Reading was cancelled.");
	} finally {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	}
});
