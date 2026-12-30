import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { Button, IconButton, Loading } from "../../design-system/kit";
import { listDocuments, loadDocument, loadDocumentFile, saveDocumentPages } from "../../keating/documents/document-store";
import { pageRanges } from "../../keating/documents/ingest-document";
import { openPdfPages, type PdfPages } from "../../keating/documents/pdf-pages";
import { mergePages, readScannedPages } from "../../keating/documents/read-document";
import { progressLabel, type ReadPage, type ReadProgress, type StoredDocument } from "../../keating/documents/types";
import { MarkdownBlock } from "../MarkdownBlock";
import "./document-reader.css";

import { hasOcrConsent, OCR_LICENSE, OCR_MODEL } from "../../keating/documents/ocr-consent";
import { OcrConsent } from "./OcrConsent";
/** Lines the model was less sure of than this are outlined differently, so the learner knows where to check. */
const UNSURE_BELOW = 0.85;

type Shelf = Awaited<ReturnType<typeof listDocuments>>;
type Loaded =
	| { status: "loading" }
	| { status: "missing" }
	| { status: "ready"; document: StoredDocument; bytes: Uint8Array };

interface DocumentReaderProps {
	documentId: string;
	onClose: () => void;
}

const percent = (part: number, whole: number) => `${(100 * part) / Math.max(1, whole)}%`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A page's number and size are enough to draw it; its lines are for outlining what was read. */
type SheetPage = Pick<ReadPage, "number" | "width" | "height"> & Partial<Pick<ReadPage, "lines">>;

/** One page as the file shows it, with the lines that were read outlined on request. */
function PageSheet({ pages, page, marks, selectable = false }: { pages: PdfPages | null; page: SheetPage; marks: boolean; selectable?: boolean }) {
	const layer = useRef<HTMLDivElement>(null);
	const [visible, setVisible] = useState(!selectable);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (!selectable || !frame.current) return;
		const observer = new IntersectionObserver((entries) => setVisible(entries.at(-1)!.isIntersecting), { rootMargin: "800px" });
		observer.observe(frame.current);
		return () => observer.disconnect();
	}, [selectable]);
	const frame = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLCanvasElement>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const node = frame.current;
		if (!node) return;
		const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		if (!visible) {
			if (canvas.current) canvas.current.width = 0;
			layer.current?.replaceChildren();
			return;
		}
		if (!pages || width < 40) return;
		let stale = false;
		// Paint off screen first, so a slow page never shows half-drawn over the one before it.
		const scratch = document.createElement("canvas");
		const text = selectable ? document.createElement("div") : undefined;
		if (text) text.className = "textLayer";
		void pages.draw(page.number, scratch, width, Math.min(2, window.devicePixelRatio || 1), text).then(() => {
			const target = canvas.current;
			if (stale || !target) return;
			if (text) layer.current?.replaceChildren(text);
			setFailed(false);
			target.width = scratch.width;
			target.height = scratch.height;
			target.getContext("2d")?.drawImage(scratch, 0, 0);
		}, () => { if (!stale) setFailed(true); });
		return () => { stale = true; };
	}, [pages, page.number, width, selectable, visible]);
	return (
		<div ref={frame} className="document-reader__sheet" style={{ aspectRatio: `${page.width} / ${page.height}` }}>
			<canvas ref={canvas} role="img" aria-label={`Page ${page.number} as it appears in the file`} />
			{selectable && <div ref={layer} />}
			{failed && <p role="alert">Could not draw page {page.number}. The text is still available.</p>}
			{marks ? page.lines?.map((line, index) => (
				<span
					key={index}
					className="document-reader__line"
					data-unsure={(line.confidence !== undefined && line.confidence < UNSURE_BELOW) || undefined}
					title={line.text}
					style={{ left: percent(line.x, page.width), top: percent(line.y, page.height), width: percent(line.width, page.width), height: percent(line.height, page.height) }}
				/>
			)) : null}
		</div>
	);
}

/**
 * A document the learner attached, opened again: each page as it looks in the
 * file beside the text Keating read from it. Scanned pages left unread when the
 * file was attached can be read from here.
 */
export function DocumentReader(props: DocumentReaderProps | { pages: PdfPages; page: SheetPage }) {
	if ("page" in props) return <PageSheet {...props} marks={false} selectable />;
	return <StoredDocumentView {...props} />;
}

export function DocumentViewSwitch({ side, onChange, paper = false }: {
	side: "page" | "text"; onChange: (value: "page" | "text") => void; paper?: boolean;
}) {
	return <div className={paper ? "rd-seg" : "document-reader__switch"} role="radiogroup" aria-label="Show">
		{(["text", "page"] as const).map(value => (
			<button key={value} type="button" role="radio" aria-checked={side === value} tabIndex={side === value ? 0 : -1}
				onKeyDown={event => {
					if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
					event.preventDefault();
					onChange(value === "text" ? "page" : "text");
					(event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[aria-checked="false"]'))?.focus();
				}}
				onClick={() => onChange(value)}>
				{paper ? (value === "text" ? "Read" : "PDF") : (value === "text" ? "Text" : "Page")}
			</button>
		))}
	</div>;
}

function StoredDocumentView({ documentId, onClose }: DocumentReaderProps) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [id, setId] = useState(documentId);
	const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
	const [pdf, setPdf] = useState<PdfPages | null>(null);
	const [shelf, setShelf] = useState<Shelf>([]);
	const [pageNumber, setPageNumber] = useState(1);
	const [marks, setMarks] = useState(false);
	const [side, setSide] = useState<"page" | "text">("text");
	const [reading, setReading] = useState<ReadProgress | null>(null);
	const [notice, setNotice] = useState("");
	const stopReading = useRef<AbortController | null>(null);

	useEffect(() => {
		const node = dialog.current;
		if (node && !node.open) {
			node.showModal();
			// Start on the dialog itself, so the arrow keys turn pages at once and Tab reaches the first control next.
			node.focus();
		}
		void listDocuments().then(setShelf, () => {});
		return () => stopReading.current?.abort();
	}, []);

	useEffect(() => {
		let stale = false;
		let opened: PdfPages | null = null;
		setLoaded({ status: "loading" });
		setPdf(null);
		setPageNumber(1);
		setNotice("");
		void (async () => {
			const [document, file] = await Promise.all([loadDocument(id), loadDocumentFile(id)]);
			if (stale) return;
			if (!document || !file) {
				setLoaded({ status: "missing" });
				return;
			}
			const bytes = new Uint8Array(await file.arrayBuffer());
			if (stale) return;
			setLoaded({ status: "ready", document, bytes });
			// The text is already here; a file whose pages will not draw still opens, without its pictures.
			try {
				opened = await openPdfPages(bytes);
			} catch {
				if (!stale) setNotice("The pages could not be drawn, so only the text that was read is shown.");
				return;
			}
			if (stale) opened.close();
			else setPdf(opened);
		})().catch(() => { if (!stale) setLoaded({ status: "missing" }); });
		return () => {
			stale = true;
			opened?.close();
		};
	}, [id]);

	const document = loaded.status === "ready" ? loaded.document : null;
	const page = document?.pages.find((candidate) => candidate.number === pageNumber) ?? document?.pages[0];
	const facts = useMemo(() => {
		if (!document) return [];
		const count = (source: ReadPage["source"]) => document.pages.filter((candidate) => candidate.source === source).length;
		return [
			plural(document.pages.length, "page", "pages"),
			count("ocr") ? `${count("ocr")} read from scans` : "",
			count("pending") ? `${count("pending")} not read yet` : "",
		].filter(Boolean);
	}, [document]);
	const pending = useMemo(() => document?.pages.filter((candidate) => candidate.source === "pending").map((candidate) => candidate.number) ?? [], [document]);

	const turn = (step: number) => {
		if (!document) return;
		setPageNumber((current) => Math.max(1, Math.min(document.pages.length, current + step)));
	};
	const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
		if (event.target instanceof Element && event.target.closest("select, input, textarea, [role=radiogroup]")) return;
		if (event.key === "ArrowRight" || event.key === "PageDown") turn(1);
		else if (event.key === "ArrowLeft" || event.key === "PageUp") turn(-1);
		else return;
		event.preventDefault();
	};
	const readPending = async () => {
		if (loaded.status !== "ready" || !pending.length) return;
		const controller = new AbortController();
		stopReading.current = controller;
		setNotice("");
		setReading({ stage: "model" });
		try {
			const read = await readScannedPages(loaded.bytes, pending, { signal: controller.signal, onProgress: setReading });
			const pages = mergePages(loaded.document.pages, read);
			await saveDocumentPages(loaded.document.id, pages);
			setLoaded({ ...loaded, document: { ...loaded.document, pages } });
			setNotice("These pages are read now. Attach the file again to send them to your tutor.");
		} catch (error) {
			if (!(error instanceof DOMException && error.name === "AbortError")) {
				setNotice(error instanceof Error ? `Reading stopped: ${error.message}` : "Reading stopped.");
			}
		} finally {
			stopReading.current = null;
			setReading(null);
		}
	};
	const copyPage = async () => {
		if (!page?.markdown) return;
		try {
			await navigator.clipboard.writeText(page.markdown);
			setNotice(`Copied the text of page ${page.number}.`);
		} catch {
			setNotice("This browser did not allow copying.");
		}
	};

	return (
		<dialog ref={dialog} tabIndex={-1} className="document-reader" aria-label={document ? document.name : "Document"} onClose={onClose} onKeyDown={onKeyDown}>
			<header className="document-reader__header">
				<KeatingGlyph name="doc" size={18} />
				<div className="document-reader__title">
					{shelf.length > 1 ? (
						<select aria-label="Document" value={id} onChange={(event) => setId(event.target.value)}>
							{shelf.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
						</select>
					) : <h2>{document?.name ?? "Document"}</h2>}
					<p>{facts.join(" · ")}</p>
				</div>
				<div className="document-reader__actions">
					<IconButton glyph={marks ? "eye" : "eyeoff"} label={marks ? "Hide what was read" : "Show what was read on the page"} pressed={marks} onClick={() => setMarks((current) => !current)} />
					<IconButton glyph="copy" label="Copy this page's text" disabled={!page?.markdown} onClick={() => void copyPage()} />
					<IconButton glyph="x" label="Close document" onClick={() => dialog.current?.close()} />
				</div>
			</header>

			{pending.length ? (
				<div className="document-reader__banner">
					{reading ? (
						<>
							<span role="status">{progressLabel(reading)}…</span>
							<Button size="sm" variant="line" onClick={() => stopReading.current?.abort()}>Stop</Button>
						</>
					) : (
						<>
							<span>{pending.length === 1 ? `Page ${pending[0]} is a scan` : `Pages ${pageRanges(pending)} are scans`} that Keating has not read yet.</span>
							{hasOcrConsent()
								? <Button size="sm" variant="primary" glyph="scan" onClick={() => void readPending()}>Read {pending.length === 1 ? "it" : "them"} now</Button>
								: <OcrConsent onEnable={() => void readPending()} />}
						</>
					)}
				</div>
			) : null}
			{notice ? <p className="document-reader__notice" role="status">{notice}</p> : null}

			{loaded.status === "loading" ? <Loading label="Opening the document" /> : null}
			{loaded.status === "missing" ? (
				<p className="document-reader__empty">This document is not stored in this browser any more. Attach the file again to open it here.</p>
			) : null}
			{document && page ? (
				<div className="document-reader__body" data-side={side}>
					<nav className="document-reader__pages" aria-label="Pages">
						<ol>
							{document.pages.map((candidate) => (
								<li key={candidate.number}>
									<button
										type="button"
										aria-label={`Page ${candidate.number}${candidate.source === "ocr" ? ", read from a scan" : candidate.source === "pending" ? ", not read yet" : ""}`}
										aria-current={candidate.number === page.number ? "page" : undefined}
										data-source={candidate.source}
										onClick={() => setPageNumber(candidate.number)}
									>
										{candidate.number}
									</button>
								</li>
							))}
						</ol>
					</nav>
					<DocumentViewSwitch side={side} onChange={setSide} />
					<section className="document-reader__original" aria-label={`Page ${page.number} in the file`}>
						<PageSheet pages={pdf} page={page} marks={marks} />
					</section>
					<article className="document-reader__text" aria-label={`Text read from page ${page.number}`}>
						<p className="document-reader__source">
							Page {page.number} of {document.pages.length}
							{page.source === "ocr" ? " · read from a scan, so check anything that matters against the page" : ""}
						</p>
						{page.source === "pending" ? (
							<p className="document-reader__empty">This scanned page has not been read yet.</p>
						) : page.markdown ? (
							<MarkdownBlock content={page.markdown} />
						) : (
							<p className="document-reader__empty">No text on this page.</p>
						)}
					</article>
				</div>
			) : null}

			<footer className="document-reader__footer">
				<span>Read on this device; the file is not uploaded.</span>
				<span>Scanned pages are read by <a href={OCR_MODEL} target="_blank" rel="noreferrer">OCRia-nano-1.5</a> from LlamaIndex. <a href={OCR_LICENSE} target="_blank" rel="noreferrer">Model license</a> · <a href="/vendor/document-reader/LiteParse-LICENSE.txt" target="_blank" rel="noreferrer">LiteParse license</a></span>
			</footer>
		</dialog>
	);
}
