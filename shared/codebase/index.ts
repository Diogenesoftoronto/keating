/**
 * Learning a codebase: a deterministic index of one repository at one commit,
 * and the tours, questions, search and change outlines derived from it. Pure
 * TypeScript with no Node or browser dependency; every read goes through a
 * `RepoSource`. The full guide is `docs/codebase-learning.md`.
 *
 * Exported below: the document types and their validators, reference parsing,
 * path classification, the source interface with its GitHub and in-memory
 * implementations, `analyseFile` for one file's full outline, and the gallery
 * catalogue.
 *
 * Landing on this branch, with these signatures:
 *
 *   buildCodebaseIndex(source: RepoSource, options?: {
 *     limits?: Partial<IndexLimits>; onProgress?: (progress: IndexProgress) => void; signal?: AbortSignal;
 *     known?: ReadonlyMap<string, string>;
 *   }): Promise<{ index: CodebaseIndex; files: FileTexts; blobs: ReadonlyMap<string, string>; repository: RepoDescription }>
 *     `known` maps git blob ids to text already held, which is then not fetched
 *     again; `blobs` maps each analysed path to its blob id, to store for next time.
 *   searchCodebase(index: CodebaseIndex, query: string, options?: { files?: FileTexts; limit?: number }): SearchResult[]
 *   buildTour(index: CodebaseIndex, files: FileTexts, options?: { maxStops?: number }): CodebaseTour
 *   buildQuestions(index: CodebaseIndex, files: FileTexts, options?: {
 *     seed?: string; count?: number; kinds?: readonly QuestionKind[]; tour?: CodebaseTour;
 *   }): QuestionBank
 *   checkCitation(index: CodebaseIndex, citation: unknown, fileText?: string):
 *     { ok: true; excerptChecked: boolean } | { ok: false; reason: CitationProblem; message: string }
 *   verifyQuote(fileText: string, quote: string): { startLine: number; endLine: number } | null
 *   diffIndexes(older: CodebaseIndex, newer: CodebaseIndex): IndexDiff
 *   buildChangeWalkthrough(older: { index; files }, newer: { index; files }, options?: { tour?; questions? }): ChangeWalkthrough
 *   buildChangeQuestions(older: { index; files }, newer: { index; files }, walkthrough: ChangeWalkthrough, options?: { seed?; count? }): QuestionBank
 */
export * from "./types.js";
export { analyseFile, type FileOutline } from "./analyse/index.js";
export { classifyPath, languageOfPath, type PathClass } from "./classify.js";
export {
  changeName, createRepoSource, FORGES, forgeLink, isForge, targetOf,
  type Forge, type RepoSourceOptions, type RepoTarget,
} from "./forge.js";
export { isGalleryCatalogue, type GalleryCatalogue, type GalleryEntry, type GalleryPick } from "./gallery.js";
export { createGitHubSource, type FetchLike, type FetchResponse, type GitHubSourceOptions, type GitHubTarget } from "./github.js";
export { gitHubUrl, parseRepoRef, type ParsedRepoRef, type RepoPlace, type RepoRef, type RepoRefRejection } from "./ref.js";
export {
  createMemorySource, isSafeRepoPath, RepoSourceError,
  type MemorySourceInput, type RepoChange, type RepoChangeRequest, type RepoCommit, type RepoDescription, type RepoDiffFile,
  type RepoFileEntry, type RepoSource, type RepoSourceErrorDetail,
} from "./source.js";
export { validateCodebaseIndex, validateCodebaseTour, validateQuestionBank } from "./validate.js";
