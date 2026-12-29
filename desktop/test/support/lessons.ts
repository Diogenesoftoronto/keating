/**
 * The lesson code of the web app, seen as the Rust app sees it: without the
 * fields that only web components need, and short where a result is long. The
 * rule files in `desktop/contract/rules` call these functions.
 */
import { parseReviewNotice } from "../../../web/src/keating/judgement/review-notice.js";
import { splitSearchSources } from "../../../web/src/components/web-search-result.js";
import { parseOpenUIMessageSegments } from "../../../web/src/keating/openui/segments.js";
import type { OpenUIDocumentScope } from "../../../web/src/keating/openui/types.js";

export function segments(text: string, scope: OpenUIDocumentScope) {
  return parseOpenUIMessageSegments(text, scope).map((segment) => {
    if (segment.type === "text") return segment.content;
    const { id, legacyIds, lifecycle, revision } = segment.metadata;
    return { id, legacyIds, lifecycle, revision, form: segment.format, source: segment.rawProgram, closed: segment.complete };
  });
}

/** The segments of every beginning of a text, as their lengths: `t12 b30 B64` is text, an open block, a closed one. */
export function arriving(text: string) {
  return Array.from({ length: text.length + 1 }, (_, end) =>
    parseOpenUIMessageSegments(text.slice(0, end), { sessionId: "s", messageId: "m" })
      .map((segment) => segment.type === "text" ? `t${segment.content.length}` : `${segment.complete ? "B" : "b"}${segment.rawProgram.length}`)
      .join(" "));
}

export function shown(reply: string) {
  const notice = parseReviewNotice(reply);
  const { text, sites } = splitSearchSources(notice?.text ?? reply);
  return { notice: notice?.kind ?? null, text: text.trim(), sources: sites.map(({ title, url }) => ({ title, url })) };
}
