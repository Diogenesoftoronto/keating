/**
 * Papers as Keating reads them.
 *
 * - `ref.ts` turns what a learner pastes into the address of one paper, and
 *   `paperPage` turns a cited id into the page that opens it.
 * - `metadata.ts` and `licence.ts` read what public services say about it.
 * - `pdf-text.ts` takes the text out of a PDF. `layout.ts` turns its pages into headings, paragraphs, figures and
 *   tables in reading order; `sections.ts` finds its parts.
 * - `passage.ts` finds a quoted passage again, `mentions.ts` finds the sources and
 *   figures a text points to, `structure.ts` asks questions about a paper nobody
 *   has prepared.
 * - `open-index.ts` describes and checks the open index in `web/public/papers/`.
 *   `cards.ts` makes it from the cards people write. Only the script uses that one, so it is not exported here.
 *
 * Nothing here fetches, stores or draws: it runs the same in the browser, on the
 * server and in `scripts/build-paper-index.ts`. docs/open-papers.md is the guide.
 */
export { isOpenLicence, licenceMeaning, readLicence, type PaperLicence } from "./licence.js";
export { readLayout } from "./layout.js";
export { cutText, mentionReader, readReferences, type Mention, type MentionReader, type Reference } from "./mentions.js";
export { arxivCopy, authorLine, fromBiorxiv, fromCrossref, fromDataCite, fromEuropePmc, plainText, type EuropePmcRecord, type PreprintRecord } from "./metadata.js";
export {
  answerResolves, INDEX_VERSION, validateOpenIndex, validateOutline, validateQuestions,
  type IndexedPaper, type OpenPaperIndex, type PaperGroup, type PaperLevel, type PaperOutline, type PaperQuestions,
} from "./open-index.js";
export { readBookmarks, readPageText, type PdfTextSource } from "./pdf-text.js";
export { findQuote, isWritten, locatePassage, sentencesOf, type PlacedQuote, type Span } from "./passage.js";
export {
  describePaperRef, keysOf, OWN_PAPER, OWN_PAPER_PAGE, PAPER_SOURCES, paperKey, paperPage, paperPath, parsePaperRef, refFromPath, sourcePage,
  type PaperRef, type PaperRefRejection, type PaperSource, type ParsedPaperRef,
} from "./ref.js";
export { countWords, isBackMatter, readFigures, readHeading, readingMinutes, readSections, sectionAt, sectionBlocks, sectionWords, type PaperFigure } from "./sections.js";
export { structureQuestions } from "./structure.js";
export {
  BLOCK_KINDS, PAPER_QUESTION_KINDS,
  type Block, type BlockKind, type Bookmark, type Box, type PageText, type PaperMeta, type PaperPage, type PaperQuestion, type PaperQuestionKind, type PaperQuestionPayload,
  type PaperSection, type Passage, type TextRun,
} from "./types.js";
