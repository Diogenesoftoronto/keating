/** One attached file in the saved text of a learner turn: name, type, encoding and body. */
export const ATTACHMENT_BLOCK = /<attachment name="([^"]*)" type="([^"]*)"(?: encoding="(xml|attributes)")?>([\s\S]*?)(?:<\/attachment>|$)/g;

/** An attached file, or a file or skill the terminal wrote into the turn for `keating @essay.md` or `/skill:name`. */
const INSERTED_BLOCK = new RegExp(`${ATTACHMENT_BLOCK.source}|<file name="[^"]*">[\\s\\S]*?(?:</file>|$)|<skill name="[^"]*" location="[^"]*">[\\s\\S]*?(?:</skill>|$)`, "g");

/** Exact ranges of the text around attached files, opened files and skills. */
export function textOutsideAttachments(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(INSERTED_BLOCK)) {
    ranges.push({ start: cursor, end: match.index });
    cursor = match.index + match[0].length;
  }
  ranges.push({ start: cursor, end: text.length });
  return ranges.filter(({ start, end }) => text.slice(start, end).trim());
}

/** The model text for one attached file; the web app's `attachmentMarkdown` reads it back for display. */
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

export function decodeAttachmentMarkup(text: string): string {
  return text.replace(/&(amp|lt|gt|quot);/g, entity => {
    switch (entity) {
      case "&amp;": return "&";
      case "&lt;": return "<";
      case "&gt;": return ">";
      default: return '"';
    }
  });
}

/** Keep the stored envelope intact and index the characters that actually occur in its file data. */
export function decodeAttachmentsForSearch(text: string): string {
  if (!text.includes(' encoding="')) return text;
  return text.replace(/(<attachment name="[^"]*" type="[^"]*" encoding="(xml|attributes)">)([\s\S]*?<\/attachment>)/g,
    (_attachment, tag, encoding, body) => decodeAttachmentMarkup(tag) + (encoding === "xml" ? decodeAttachmentMarkup(body) : body));
}
