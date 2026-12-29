/** One attached file in the saved text of a learner turn: name, type, encoding and body. */
export const ATTACHMENT_BLOCK = /<attachment name="([^"]*)" type="([^"]*)"(?: encoding="(xml|attributes)")?>([\s\S]*?)(?:<\/attachment>|$)/g;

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
