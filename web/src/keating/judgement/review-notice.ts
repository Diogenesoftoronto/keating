/**
 * Tags a published tutor turn that did not pass the full draft review so the
 * chat can render it distinctly. The marker is an HTML comment, so a renderer
 * that does not understand it still hides it; model input strips it.
 */
export type ReviewNoticeKind = "unverified" | "withheld";

export const SAVED_GRADE_EXPLANATION_NOTICE = "Your grade is saved on the original question. The tutor could not finish the explanation.";

const MARKER = /^<!--keating:review=(unverified|withheld)-->\n?/;

export function withReviewNotice(kind: ReviewNoticeKind, text: string): string {
  return `<!--keating:review=${kind}-->\n${text}`;
}

/**
 * A reply whose opening was on screen before its review finished cannot be
 * re-marked from the start. The marker then sits where the unreviewed part begins.
 */
const CONTINUATION_MARKER = /\n<!--keating:review=unverified-->\n?/;

/** Marks the part of `text` after an opening the learner has already seen as not fully verified. */
export function withUnverifiedContinuation(opening: string, text: string): string {
  if (!opening || !text.startsWith(opening)) return withReviewNotice("unverified", text);
  const rest = text.slice(opening.length).replace(/^\s+/, "");
  return rest ? `${opening}\n\n<!--keating:review=unverified-->\n${rest}` : opening;
}

export function parseReviewNotice(text: string): { kind: ReviewNoticeKind; text: string } | null {
  const match = MARKER.exec(text);
  if (match) return { kind: match[1] as ReviewNoticeKind, text: text.slice(match[0].length) };
  return CONTINUATION_MARKER.test(text) ? { kind: "unverified", text: text.replace(CONTINUATION_MARKER, "\n") } : null;
}

export function stripReviewNotice(text: string): string {
  return text.replace(MARKER, "").replace(CONTINUATION_MARKER, "\n");
}

/**
 * The learner-facing reason a reply was withheld: the first paragraph of the
 * stored explanation, without check identifiers or the diagnostic counts line
 * (those remain in the transcript for developer details). Works on messages
 * stored by earlier versions too.
 */
export function withheldSummary(text: string): string {
  const first = text.split(/\n{2,}/).map(part => part.trim()).find(part => part && !/^Failure:/.test(part)) ?? "";
  return first.replace(/\s*Blocking checks:[^.]*\.?/, "").trim();
}
