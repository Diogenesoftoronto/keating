/**
 * The chat composer turns an attached file into model text wrapped in
 * `<attachment name="…" type="…">…</attachment>` (a PDF also carries
 * `<pdf>`/`<page>` tags). That wrapper is for the model. A reader should see
 * the attachment, not the markup; the saved text stays the raw source.
 */
import { decodeAttachmentMarkup } from "../../../shared/attachment-markup.js";

/** The model text for one attached file; `attachmentMarkdown` reads it back for display. */
export function attachmentText(name: string, type: string, body: string, encoding?: "xml"): string {
	// A PDF already contains escaped page data. Keep ordinary text literal
	// unless its name or content could be read as part of the file envelope.
	const escapeBody = !encoding && /<\/attachment>|<attachment name="/i.test(body);
	const escapeAttributes = /["<>&]/.test(name + type);
	const format = encoding ?? (escapeBody ? "xml" : escapeAttributes ? "attributes" : undefined);
	const attributes = format ? `name="${escapeAttachmentMarkup(name)}" type="${escapeAttachmentMarkup(type)}" encoding="${format}"`
		: `name="${name}" type="${type}"`;
	const fileText = escapeBody ? escapeAttachmentMarkup(body) : body;
	return `<attachment ${attributes}>\n${fileText}\n</attachment>`;
}

const markupEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as const;

export function escapeAttachmentMarkup(text: string): string {
	return text.replace(/[&<>"]/g, character => markupEntities[character as keyof typeof markupEntities]);
}

/**
 * A small picture of an attachment's first page, rendered on this device when
 * the file was attached. It rides on the attachment's text part as
 * `keatingPreview`: saved with the chat, shown in it, never sent to a model
 * (providers read a text part's `text` only).
 */
export const ATTACHMENT_PREVIEW_FIELD = "keatingPreview";

/**
 * Id of the document as stored on this device (keating/documents), so the
 * file row can open it again. Like the preview: saved with the chat, shown in
 * it, never sent to a model.
 */
export const ATTACHMENT_DOCUMENT_FIELD = "keatingDocument";

/** Display-only MIME parameter carrying "PDF, 2 pages" from the saved text to the file card. */
export const ATTACHMENT_DETAIL_PARAM = "keating-detail";
/** Display-only MIME parameter carrying the stored document's id to the file card. */
export const ATTACHMENT_DOCUMENT_PARAM = "keating-doc";

const DOCUMENT_ID = /^[a-f0-9]{32}$/;

export function attachmentCardOf(mimeType: string | undefined): { type: string; detail: string; warning?: string; document?: string } | null {
	const match = mimeType?.match(new RegExp(`^([^;]*);${ATTACHMENT_DETAIL_PARAM}=([^;]*)(?:;keating-warning=([^;]*))?(?:;${ATTACHMENT_DOCUMENT_PARAM}=([a-f0-9]{32}))?$`));
	if (!match) return null;
	try {
		return { type: match[1], detail: decodeURIComponent(match[2]),
			...(match[4] ? { document: match[4] } : {}),
			...(match[3] ? { warning: decodeURIComponent(match[3]) } : {}) };
	} catch { return null; }
}

export function attachmentDocumentOf(part: unknown): string | undefined {
	const value = part && typeof part === "object" ? (part as Record<string, unknown>)[ATTACHMENT_DOCUMENT_FIELD] : undefined;
	return typeof value === "string" && DOCUMENT_ID.test(value) ? value : undefined;
}

export function attachmentPreviewOf(part: unknown): string | undefined {
	const value = part && typeof part === "object" ? (part as Record<string, unknown>)[ATTACHMENT_PREVIEW_FIELD] : undefined;
	return typeof value === "string" && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(value) && value.length <= 400_000 ? value : undefined;
}

const ATTACHMENT_BLOCK = /<attachment name="([^"]*)" type="([^"]*)"(?: encoding="(xml|attributes)")?>([\s\S]*?)(?:<\/attachment>|$)/g;

function kindLabel(type: string, name: string): string {
	if (type === "application/pdf" || /\.pdf$/i.test(name)) return "PDF";
	const extension = name.match(/\.([a-z0-9]{1,8})$/i)?.[1];
	return extension ? extension.toUpperCase() : "File";
}

function escapeMarkdown(text: string): string {
	return text.replace(/[\\`*_[\]<>#|~$&]/g, "\\$&");
}

/** A PDF states its length on `<pdf pages="…">`, because unread and over-long pages are left out of the text; older ones are counted. */
function pageCount(block: string): number {
	const stated = Number(block.match(/<pdf filename="[^"]*" pages="(\d+)">/)?.[1]);
	return stated > 0 ? stated : block.match(/<page number="\d+">/g)?.length ?? 0;
}

export interface AttachedFile { name: string; type: string; kind: string; pages: number; warning?: string }
export type AttachmentSegment = { type: "text"; text: string } | { type: "attachment"; file: AttachedFile };

/** The learner's own words and each attached file, in order. Text without a wrapper is one text segment. */
export function attachmentSegments(text: string): AttachmentSegment[] {
	if (!text.includes("<attachment name=")) return [{ type: "text", text }];
	const segments: AttachmentSegment[] = [];
	let cursor = 0;
	const pushText = (value: string) => { if (value.trim()) segments.push({ type: "text", text: value.trim() }); };
	for (const match of text.matchAll(ATTACHMENT_BLOCK)) {
		pushText(text.slice(cursor, match.index));
		const [block, nameAttr = "", typeAttr = "", encoded, body] = match;
		const name = (encoded ? decodeAttachmentMarkup(nameAttr) : nameAttr) || "file";
		const type = encoded ? decodeAttachmentMarkup(typeAttr) : typeAttr;
		const warning = encoded === "xml" && type === "application/pdf"
			? [...body.matchAll(/<attachment-warning>([^<]*)<\/attachment-warning>/g)]
				.map(entry => decodeAttachmentMarkup(entry[1])).join(" ")
			: "";
		segments.push({ type: "attachment", file: { name, type, kind: kindLabel(type, name),
			pages: type === "application/pdf" ? pageCount(block) : 0, ...(warning ? { warning } : {}) } });
		cursor = match.index + block.length;
	}
	pushText(text.slice(cursor));
	return segments;
}

/** Exact ranges of the text around attached files. */
export function textOutsideAttachments(text: string): { start: number; end: number }[] {
	const ranges: { start: number; end: number }[] = [];
	let cursor = 0;
	for (const match of text.matchAll(ATTACHMENT_BLOCK)) {
		ranges.push({ start: cursor, end: match.index });
		cursor = match.index + match[0].length;
	}
	ranges.push({ start: cursor, end: text.length });
	return ranges.filter(({ start, end }) => text.slice(start, end).trim());
}

/** "PDF, 2 pages", "MD", "File". */
export function attachmentDetail(file: Pick<AttachedFile, "kind" | "pages">): string {
	return file.pages > 0 ? `${file.kind}, ${file.pages} ${file.pages === 1 ? "page" : "pages"}` : file.kind;
}

/** One readable line per attached file, e.g. "Attached **draft.pdf** · PDF, 2 pages". */
export function attachmentMarkdown(text: string): string {
	if (!text.includes("<attachment name=")) return text;
	return attachmentSegments(text)
		.map(segment => segment.type === "text" ? segment.text
			: `*Attached* **${escapeMarkdown(segment.file.name)}** · ${attachmentDetail(segment.file)}${segment.file.warning ? `\n\n> ${escapeMarkdown(segment.file.warning)}` : ""}`)
		.join("\n\n");
}
