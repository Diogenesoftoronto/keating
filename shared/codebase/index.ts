/**
 * Learning a codebase: a deterministic index of one repository at one commit,
 * and the tours, questions, search and change outlines derived from it. Pure
 * TypeScript with no Node or browser dependency; every read goes through a
 * `RepoSource`. The full guide is `docs/codebase-learning.md`.
 *
 * Exported below: the document types, reference parsing, path classification
 * and the source interface with its in-memory implementation.
 *
 * Landing on this branch, with these signatures:
 *
 *   createGitHubSource(target: { owner; repo; ref?; subpath?; refPath? }, options?: { fetch?; token? }): RepoSource
 *     Pass `parseRepoRef(url).ref` to open a link. To read a gallery snapshot's
 *     files, pass `{ owner: index.repo.owner, repo: index.repo.name, ref: index.repo.sha }`:
 *     with a full SHA, `readText(path)` is one request to the raw file host and
 *     no API call.
 *   buildCodebaseIndex(source: RepoSource, options?: {
 *     limits?: Partial<IndexLimits>; onProgress?: (progress: IndexProgress) => void; signal?: AbortSignal;
 *   }): Promise<{ index: CodebaseIndex; files: FileTexts; repository: RepoDescription }>
 *   validateCodebaseIndex(value: unknown): value is CodebaseIndex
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
 */
export * from "./types.js";
export { classifyPath, languageOfPath, type PathClass } from "./classify.js";
export { gitHubUrl, parseRepoRef, type ParsedRepoRef, type RepoRef, type RepoRefRejection } from "./ref.js";
export {
  createMemorySource, isSafeRepoPath, RepoSourceError,
  type MemorySourceInput, type RepoCommit, type RepoDescription, type RepoDiff, type RepoDiffFile,
  type RepoFileEntry, type RepoSource, type RepoSourceErrorDetail,
} from "./source.js";
