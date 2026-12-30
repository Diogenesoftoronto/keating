/**
 * Learning a codebase: an index of one repository at one commit, and everything made from it: tours,
 * questions, search, changes, the map, the story of its people and reasons, and the course. Pure
 * TypeScript with no Node or browser dependency: files are read through a `RepoSource`, the past
 * through a `HistoryReader`. The full guide is `docs/codebase-learning.md`.
 */
export * from "./types.js";
export * from "./story-types.js";
export { stepAt, stepStart, storyClock } from "./story-time.js";
export { buildStory } from "./story/build.js";
export { createGitLogParser, GIT_LOG_ARGUMENTS, GIT_TAG_ARGUMENTS, parseGitLog, parseGitTags, type GitLogOptions, type GitLogParser } from "./story/git-log.js";
export { createGitHubHistoryReader, type GitHubHistoryOptions, type GitHubHistoryTarget } from "./story/github.js";
export { storyDocuments } from "./story/documents.js";
export type { Allowance, HistoryReader } from "./story/history.js";
export { withTalk } from "./story/talk.js";
export { numbersIn, readMessage, type ReadMessage } from "./story/messages.js";
export { createHistoryReader } from "./story/reader.js";
export { reasonsBehind, type Behind, type Note, type Reasoning } from "./story/reasons.js";
export { buildStoryQuestions, type BuildStoryQuestionsOptions } from "./story/questions.js";
export { createSources, type SourceOptions, type Sources } from "./story/sources.js";
export { buildStoryUnits } from "./story/units.js";
export { isStoryOf, validateCodebaseStory } from "./story/validate.js";
export { analyseFile, type FileOutline } from "./analyse/index.js";
export { sourceBefore } from "./before.js";
export { buildCodebaseIndex, type BuildIndexOptions, type BuiltIndex } from "./build.js";
export { buildChangeQuestions, type BuildChangeQuestionsOptions } from "./change-questions.js";
export { buildChangeWalkthrough, type BuildChangeOptions, type ChangeSide } from "./changes.js";
export { checkCitation, citeLines, verifyQuote, type CitationCheck, type CitationProblem } from "./cite.js";
export {
  checkpointIds, checkpointPlaces, ENTIRE_SETTINGS, isCheckpointId, readCheckpoint, readSessions, recordsHome, sessionsBehind,
  type AskedSession, type CheckpointPlace, type ReadRecordFile, type ReadSessionsOptions, type RecordAddress, type RecordedCheckpoint, type RecordedSession, type RecordFile, type RecordsHome,
} from "./entire.js";
export { clip, plainText } from "./plain.js";
export { aboutOf } from "./readme.js";
export { subjectOf, titleOfSubject } from "./subject.js";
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
export { RADICLE_SEEDS } from "./radicle-seeds.js";
export { gitHubUrl, isCommitName, parseRepoRef, repoAddress, type ParsedRepoRef, type RepoPlace, type RepoRef, type RepoRefRejection } from "./ref.js";
export { DEFAULT_LIMITS } from "./select.js";
export {
  createMemorySource, isSafeRepoPath, RepoSourceError,
  type MemorySourceInput, type RepoChange, type RepoChangeRequest, type RepoCommit, type RepoDescription, type RepoDiffFile,
  type RepoFileEntry, type RepoSource, type RepoSourceErrorDetail,
} from "./source.js";
export { buildQuestions, type BuildQuestionsOptions } from "./questions.js";
export { searchCodebase, searchSteps, type SearchOptions } from "./search.js";
export { buildTour, notTakenApart, type BuildTourOptions } from "./tour.js";
export { validateChangeWalkthrough, validateCodebaseIndex, validateCodebaseTour, validateQuestionBank } from "./validate.js";
export { asShown } from "./story/text.js";
export { authorsWords, headingOf, isSilent, isTold, saysMore, shortNumber, silenceOf, tellApart, tellOnce, titleOf, whatWasSaid, whyChange, whyReview, type Evidence, type Said, type SaidOptions, type ToldChange, type WhyChange } from "./why/changes.js";
export { declaredAt, type Declared } from "./why/declaration.js";
export { traceLines, type LineRange, type LineTrace, type TracedChange, type TraceOptions } from "./why/lines.js";
export { createWhyReader, readEvidence, type Discussion, type FileCommits, type WhyCommit, type WhyReader, type WhyReaderOptions } from "./why/reader.js";
