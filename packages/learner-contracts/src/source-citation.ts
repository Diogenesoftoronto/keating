import { hasOnlyKeys, isBoundedArray, isBoundedString } from "./validation.js";

/** Lines of a repository that settle an answer. Line numbers are 1-based and inclusive. */
export interface UiSourceCitation {
  /** Repository-relative path with forward slashes. */
  path: string;
  startLine: number;
  endLine: number;
  /** `owner/name`, when the learner is not already reading that repository. */
  repo?: string;
  /** The commit the lines were read at. */
  sha?: string;
  /** Fingerprint of the cited lines, so a file that changed is noticed instead of misquoted. */
  excerptHash?: string;
}

const CITATION_KEYS = new Set(["path", "startLine", "endLine", "repo", "sha", "excerptHash"]);
const MAX_CITATIONS = 8;

function isRepositoryPath(value: unknown): value is string {
  return isBoundedString(value, 1024, false)
    && !/[\u0000-\u001f\u007f\\]/.test(value)
    && value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function isLineNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function validateSourceCitation(value: unknown): value is UiSourceCitation {
  if (!hasOnlyKeys(value, CITATION_KEYS)) return false;
  const citation = value as UiSourceCitation;
  return isRepositoryPath(citation.path)
    && isLineNumber(citation.startLine) && isLineNumber(citation.endLine) && citation.endLine >= citation.startLine
    && (citation.repo === undefined || (isBoundedString(citation.repo, 141) && /^[A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+$/.test(citation.repo) && !/\/\.{1,2}$/.test(citation.repo)))
    && (citation.sha === undefined || (typeof citation.sha === "string" && /^[0-9a-f]{7,64}$/.test(citation.sha)))
    && (citation.excerptHash === undefined || (typeof citation.excerptHash === "string" && /^[A-Za-z0-9:._-]{1,128}$/.test(citation.excerptHash)));
}

export function validateSourceCitations(value: unknown): value is UiSourceCitation[] {
  return isBoundedArray(value, MAX_CITATIONS) && value.every(validateSourceCitation);
}

/** The citations worth showing out of whatever a model wrote. The question stands without the rest. */
export function readSourceCitations(value: unknown): UiSourceCitation[] {
  return Array.isArray(value) ? value.filter(validateSourceCitation).slice(0, MAX_CITATIONS) : [];
}

/** `src/app.ts:12-18`, the form editors and terminals already know how to open. */
export function sourceCitationLabel({ path, startLine, endLine }: UiSourceCitation): string {
  return `${path}:${startLine}${endLine === startLine ? "" : `-${endLine}`}`;
}

/** The cited lines on GitHub, or undefined when the citation names no repository. */
export function sourceCitationUrl({ path, startLine, endLine, repo, sha }: UiSourceCitation): string | undefined {
  if (!repo) return undefined;
  const file = path.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/blob/${sha ?? "HEAD"}/${file}#L${startLine}${endLine === startLine ? "" : `-L${endLine}`}`;
}
