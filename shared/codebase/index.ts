/**
 * Learning a codebase: a deterministic index of one repository at one commit,
 * and the tours, questions, search and change outlines derived from it. Pure
 * TypeScript with no Node or browser dependency; every read goes through a
 * `RepoSource`. The full guide is `docs/codebase-learning.md`.
 *
 * Exported below: the document types and their validators, reference parsing,
 * path classification, the source interface with `createRepoSource` to open a
 * repository on GitHub, Tangled or Radicle and `createMemorySource` for text at
 * hand, `buildCodebaseIndex`, `analyseFile` for one file's full outline,
 * citations and quotes (`citeLines`, `checkCitation`, `verifyQuote`),
 * `buildTour`, `buildQuestions`, `searchCodebase`, `diffIndexes` and
 * `buildChangeWalkthrough` for two commits, the gallery catalogue, the shape of a
 * repository's story (`story-types.ts`: its people, reasons and direction), the
 * story itself (`buildStory`, from the `RepositoryHistory` that a reader brings
 * back: `createHistoryReader` for a forge, `storyDocuments` for its documents;
 * `createGitLogParser` reads git's own log, and `reasonsBehind` says why a single
 * change was made), the sessions recorded behind its commits (`readCheckpoint`,
 * `readSessions`), why one place is the way it is (`createWhyReader` reads the
 * changes to a file and what was said about one, `traceLines` finds the changes
 * that wrote some lines, and with `declaredAt` the one a function came with,
 * `whyChange` and `whatWasSaid` tell it), the atlas: the repository as nested
 * levels of boxes (`buildAtlas`, `atlasPlate`) and where each one is drawn
 * (`layoutPlate`), and the course: units, lessons, activities and checkpoints
 * (`buildCourse`).
 *
 * Landing on this branch, with this signature:
 *
 *   buildChangeQuestions(older: ChangeSide | undefined, newer: ChangeSide, walkthrough: ChangeWalkthrough, options?: { seed?; count? }): QuestionBank
 */
export * from "./types.js";
export * from "./story-types.js";
export { stepAt, stepStart, storyClock } from "./story-time.js";
export { buildStory } from "./story/build.js";
export { createGitLogParser, GIT_LOG_ARGUMENTS, GIT_TAG_ARGUMENTS, parseGitLog, parseGitTags, type GitLogOptions, type GitLogParser } from "./story/git-log.js";
export { createGitHubHistoryReader, type GitHubHistoryOptions, type GitHubHistoryTarget } from "./story/github.js";
export { storyDocuments } from "./story/documents.js";
export type { Allowance, HistoryReader } from "./story/history.js";
export { numbersIn, readMessage, type ReadMessage } from "./story/messages.js";
export { createHistoryReader } from "./story/reader.js";
export { reasonsBehind, type Behind, type Note, type Reasoning } from "./story/reasons.js";
export { createSources, type SourceOptions, type Sources } from "./story/sources.js";
export { analyseFile, type FileOutline } from "./analyse/index.js";
export { buildCodebaseIndex, type BuildIndexOptions, type BuiltIndex } from "./build.js";
export { buildChangeWalkthrough, type BuildChangeOptions, type ChangeSide } from "./changes.js";
export { checkCitation, citeLines, verifyQuote, type CitationCheck, type CitationProblem } from "./cite.js";
export {
  checkpointIds, checkpointPlaces, ENTIRE_SETTINGS, isCheckpointId, readCheckpoint, readSessions, recordsHome, sessionsBehind,
  type AskedSession, type CheckpointPlace, type ReadRecordFile, type ReadSessionsOptions, type RecordAddress, type RecordedCheckpoint, type RecordedSession, type RecordFile, type RecordsHome,
} from "./entire.js";
export { clip } from "./plain.js";
export {
  arrange, atlasPlate, buildAtlas, linkKey, plateCaption,
  type Atlas, type AtlasDoor, type AtlasKind, type AtlasLibrary, type AtlasLink, type AtlasNeighbour, type AtlasNode, type AtlasPlate, type AtlasProof,
} from "./atlas.js";
export { layoutPlate, PLATE_SPACE, trackBetween, type PlacedBox, type PlacedLine, type PlateLayout, type PlateRow, type PlateSpace, type Point, type Rect } from "./atlas-layout.js";
export { classifyPath, languageOfPath, type PathClass } from "./classify.js";
export { diffIndexes } from "./diff.js";
export {
  changeName, createRepoSource, FORGES, forgeLink, isForge, targetOf,
  type Forge, type LocatedRepo, type RepoSourceOptions, type RepoTarget,
} from "./forge.js";
export { GALLERY_PICKS, galleryFolder, galleryRepo, isGalleryCatalogue, type GalleryCatalogue, type GalleryEntry, type GalleryPick } from "./gallery.js";
export * from "./course.js";
export { createGitHubSource, type FetchLike, type FetchResponse, type GitHubSourceOptions, type GitHubTarget } from "./github.js";
export { askOnce } from "./http.js";
export { RADICLE_SEEDS } from "./radicle.js";
export { gitHubUrl, isCommitName, parseRepoRef, repoAddress, type ParsedRepoRef, type RepoPlace, type RepoRef, type RepoRefRejection } from "./ref.js";
export { DEFAULT_LIMITS } from "./select.js";
export {
  createMemorySource, isSafeRepoPath, RepoSourceError,
  type MemorySourceInput, type RepoChange, type RepoChangeRequest, type RepoCommit, type RepoDescription, type RepoDiffFile,
  type RepoFileEntry, type RepoSource, type RepoSourceErrorDetail,
} from "./source.js";
export { buildQuestions, type BuildQuestionsOptions } from "./questions.js";
export { searchCodebase, type SearchOptions } from "./search.js";
export { buildTour, type BuildTourOptions } from "./tour.js";
export { validateChangeWalkthrough, validateCodebaseIndex, validateCodebaseTour, validateQuestionBank } from "./validate.js";
export { asShown, authorsWords, isSilent, isTold, saysMore, tellApart, tellOnce, whatWasSaid, whyChange, whyReview, type CutQuote, type Evidence, type Said, type SaidOptions, type ToldChange, type WhyChange } from "./why/changes.js";
export { declaredAt, type Declared } from "./why/declaration.js";
export { traceLines, type LineRange, type LineTrace, type TracedChange, type TraceOptions } from "./why/lines.js";
export { createWhyReader, type Discussion, type FileCommits, type WhyCommit, type WhyReader, type WhyReaderOptions } from "./why/reader.js";
