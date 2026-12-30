import type { UiQuestion } from "@keating/learner-contracts";
import type { PaperLicence } from "./licence.js";

/** Text as a file draws it. Units are PDF points from the top left corner; `y` is the baseline. */
export interface TextRun {
  text: string;
  x: number;
  y: number;
  width: number;
  /** Height of the letters. */
  size: number;
  /** Any name that is the same for the same font. */
  font: string;
}

export interface PageText {
  /** 1-based position in the file. */
  number: number;
  width: number;
  height: number;
  /** How far the page was turned clockwise to be read, when its text is set sideways. The sizes and places are those of the turned page. */
  turned?: 90 | 270;
  /** In the order the file draws them. */
  runs: readonly TextRun[];
}

/** An entry of the file's own table of contents. */
export interface Bookmark {
  title: string;
  page: number;
  /** 1 for a chapter or a main section. */
  depth: number;
}

export interface Box { x: number; y: number; width: number; height: number }

export const BLOCK_KINDS = [
  "title", "byline", "heading", "paragraph", "item", "caption", "reference",
  // Lines of a program, each on a line of its own in `text`.
  "listing",
  // Shown as a picture of the page.
  "figure", "table", "equation",
  // Footnotes, margins and imprint.
  "note",
] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

export interface Block {
  kind: BlockKind;
  /** What the block says. Empty for a figure or a table: its caption is a block of its own. */
  text: string;
  box: Box;
  /** Of a heading: 1 is a main section. */
  level?: 1 | 2 | 3;
  /** "Figure 2", on a caption and on the picture it describes. */
  label?: string;
  /** Letters of `text` set above or below the line, as `[from, to]`. */
  raised?: Array<[number, number]>;
  lowered?: Array<[number, number]>;
  /** Lines of the page with a formula that `text` gets wrong: a fraction, a root, a sign the file has no letter for. The reader shows them as printed. */
  formulas?: Box[];
  /** The paragraph began on the page before. */
  continues?: true;
}

/** One page of a paper as it can be read. A scan has no blocks. */
export interface PaperPage {
  number: number;
  width: number;
  height: number;
  turned?: 90 | 270;
  blocks: Block[];
}

/** A stretch of the paper that can be read as one. */
export interface PaperSection {
  title: string;
  /** Its number as printed. */
  number?: string;
  page: number;
  /** Where it starts: a place in its page's `blocks`. */
  block: number;
  /** References, thanks and declarations. The paper can be followed without them. */
  back?: true;
}

/** Words exactly as the paper has them, and the page they are on. */
export interface Passage { page: number; quote: string }

/** What is known about a paper before it is opened. */
export interface PaperMeta {
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  abstract?: string;
  licence?: PaperLicence;
  /** Every key it is known by (`paperKey`), so that one paper keeps one record however it was reached. */
  keys: string[];
}

/** Forms a question about a paper can take. The last three are made from how a paper is built, the others by someone who read it. */
export const PAPER_QUESTION_KINDS = ["predict", "passage", "argument", "claims", "limits", "place", "order", "figure"] as const;
export type PaperQuestionKind = (typeof PAPER_QUESTION_KINDS)[number];

export type PaperQuestionPayload = UiQuestion & { kind: "multiple_choice" | "multi_select" | "ordering" | "matching" | "classification" };

export interface PaperQuestion {
  id: string;
  kind: PaperQuestionKind;
  /** The section it is asked after, counted from 0. Absent when it is about the whole paper. */
  section?: number;
  /** `explanation` says why the passages settle it. */
  question: PaperQuestionPayload;
  /** What in the paper settles it. Never empty. */
  passages: Passage[];
}
