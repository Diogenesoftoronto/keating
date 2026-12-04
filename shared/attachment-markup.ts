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
