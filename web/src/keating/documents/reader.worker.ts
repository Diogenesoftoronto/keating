/// <reference lib="webworker" />
import init, { LiteParse, OcriaNano, type ParsedPage } from "@llamaindex/liteparse-wasm";
import wasmUrl from "@llamaindex/liteparse-wasm/liteparse_wasm_bg.wasm?url";
import { pageNeedsOcr, type ReadPage } from "./types";

/**
 * Reads documents off the main thread. Two jobs:
 *
 * - "survey": read every page's text layer and say which pages have none.
 * - "ocr": read the named pages from their images with OCRia-nano-1.5.
 *
 * Several of these workers can share one document's scanned pages, because
 * the model runs on a single thread inside each.
 */

export type ReaderRequest =
	| { id: number; kind: "survey"; bytes: Uint8Array }
	| { id: number; kind: "ocr"; bytes: Uint8Array; pages: number[]; modelBaseUrl?: string };

export type ReaderReply =
	| { id: number; kind: "surveyed"; pages: ReadPage[] }
	| { id: number; kind: "model-ready" }
	/** One scanned page has been read; the final pages follow in "read". */
	| { id: number; kind: "page"; page: number }
	| { id: number; kind: "read"; pages: ReadPage[] }
	| { id: number; kind: "failed"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const tenth = (value: number) => Math.round(value * 10) / 10;

let ready: Promise<unknown> | null = null;
let model: Promise<OcriaNano> | null = null;

function loadModel(baseUrl?: string): Promise<OcriaNano> {
	// Every recognizer, so a page in Arabic or Japanese is not forced through the Latin one, plus the table and layout model.
	model ??= OcriaNano.fromUrl(baseUrl ? { baseUrl } : {}).catch((error: unknown) => {
		model = null;
		throw error;
	});
	return model;
}

function toReadPage(page: ParsedPage, source: ReadPage["source"]): ReadPage {
	return {
		number: page.pageNum,
		width: tenth(page.width),
		height: tenth(page.height),
		markdown: (page.markdown || page.text || "").trim(),
		source,
		lines: page.textItems
			.filter((item) => item.text.trim())
			.map((item) => ({
				text: item.text,
				x: tenth(item.x),
				y: tenth(item.y),
				width: tenth(item.width),
				height: tenth(item.height),
				...(source === "ocr" && item.confidence !== undefined ? { confidence: Math.round(item.confidence * 100) / 100 } : {}),
			})),
	};
}

async function survey(bytes: Uint8Array): Promise<ReadPage[]> {
	const parser = new LiteParse({ ocrEnabled: false, outputFormat: "markdown", quiet: true });
	try {
		const complexity = new Map((await parser.isComplex(bytes)).map((page) => [page.pageNumber, page]));
		const result = await parser.parse(bytes);
		return result.pages.map((page) => {
			const verdict = complexity.get(page.pageNum);
			const scanned = verdict ? pageNeedsOcr(verdict, page.text) : !page.text.trim();
			return scanned ? { ...toReadPage(page, "pending"), markdown: "", lines: [] } : toReadPage(page, "text");
		});
	} finally {
		parser.free();
	}
}

async function ocr(request: Extract<ReaderRequest, { kind: "ocr" }>): Promise<ReadPage[]> {
	const ocria = await loadModel(request.modelBaseUrl);
	scope.postMessage({ id: request.id, kind: "model-ready" } satisfies ReaderReply);
	const parser = LiteParse.withOcriaNano({
		ocrEnabled: true,
		outputFormat: "markdown",
		quiet: true,
		targetPages: request.pages.join(","),
		onOcrPage: (page) => scope.postMessage({ id: request.id, kind: "page", page: page.pageNum } satisfies ReaderReply),
	}, ocria);
	try {
		const result = await parser.parse(request.bytes);
		return result.pages.map((page) => toReadPage(page, "ocr"));
	} finally {
		parser.free();
	}
}

scope.onmessage = async (event: MessageEvent<ReaderRequest>) => {
	const request = event.data;
	try {
		ready ??= init({ module_or_path: wasmUrl });
		await ready;
		const reply: ReaderReply = request.kind === "survey"
			? { id: request.id, kind: "surveyed", pages: await survey(request.bytes) }
			: { id: request.id, kind: "read", pages: await ocr(request) };
		scope.postMessage(reply);
	} catch (error) {
		scope.postMessage({ id: request.id, kind: "failed", message: error instanceof Error ? error.message : String(error) } satisfies ReaderReply);
	}
};
