/**
 * What a learner's work shows, and when. The courses on /learn and the course of
 * a repository both read it here, so an answer counts for the same everywhere.
 *
 * "The learner saw it" (exposure), "did it with help" (assisted), "did it alone"
 * (independent), "still knew it later" (recall) and "used it somewhere new"
 * (transfer) are different kinds of evidence and never stand in for one another.
 */
export const EVIDENCE_KINDS = ["exposure", "assisted", "independent", "recall", "transfer"] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const EVIDENCE_LABELS: Record<EvidenceKind, string> = {
  exposure: "Read",
  assisted: "Answered with help",
  independent: "Answered alone",
  recall: "Recalled later",
  transfer: "Applied to a new case",
};

/** Hours to wait after seeing something before knowing it says anything about memory. */
export const RECALL_DELAY_HOURS = 12;
export const recallOpensAt = (seenAt: number): number => seenAt + RECALL_DELAY_HOURS * 3_600_000;

/** What a piece of work is for. */
export type WorkPurpose = "learn" | "practice" | "recall" | "transfer";

/** What help was in view when an answer was given. */
export interface Help {
  hintShown: boolean;
  /** The explanation, the code or the answer itself could be seen, or the tutor was asked. */
  materialVisible: boolean;
}

/**
 * Which kind of evidence an answer is. Help in view always makes it "assisted",
 * whatever it was for: an answer given with the hint open is not recall and not
 * transfer.
 */
export function evidenceKindFor(purpose: WorkPurpose, help: Help): EvidenceKind {
  if (purpose === "learn") return "exposure";
  if (help.hintShown || help.materialVisible) return "assisted";
  return purpose === "practice" ? "independent" : purpose;
}

export function countEvidence(kinds: Iterable<EvidenceKind>): Record<EvidenceKind, number> {
  const counts: Record<EvidenceKind, number> = { exposure: 0, assisted: 0, independent: 0, recall: 0, transfer: 0 };
  for (const kind of kinds) counts[kind] += 1;
  return counts;
}
