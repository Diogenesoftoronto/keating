/** Turning what a learner pastes into a GitHub repository reference. */
import { isSafeRepoPath } from "./source.js";

export interface RepoRef {
  owner: string;
  repo: string;
  /** Branch, tag or SHA named by the input; null means the default branch. */
  ref: string | null;
  /** Directory to limit the index to; "" for the whole repository. */
  subpath: string;
  /** The file a `/blob/` link points at. */
  file: string | null;
  /** Line range from a `#L10-L20` fragment on a file link. */
  lines: { start: number; end: number } | null;
  /** Pull request number from a `/pull/<n>` link; `ref` is then that pull request's head. */
  pull: number | null;
  /**
   * Everything after `/tree/` or `/blob/`. A branch name may contain slashes, so
   * `ref` and the path are only the likeliest split of this; the GitHub source
   * tries longer prefixes of it when `ref` does not exist.
   */
  refPath: string | null;
}

export type RepoRefRejection =
  | "empty" | "too_long" | "malformed" | "unsupported_host" | "reserved_path"
  | "invalid_owner" | "invalid_repo" | "invalid_ref" | "invalid_path";

export type ParsedRepoRef =
  | { ok: true; ref: RepoRef }
  | { ok: false; reason: RepoRefRejection; message: string };

/** First path segments of github.com that are site pages, never account names. */
const RESERVED_OWNERS = new Set([
  "about", "account", "apps", "blog", "codespaces", "collections", "contact", "customer-stories", "dashboard",
  "discussions", "enterprise", "events", "explore", "features", "gist", "issues", "join", "login", "logout",
  "marketplace", "new", "notifications", "organizations", "orgs", "pricing", "pulls", "readme", "search",
  "security", "sessions", "settings", "signup", "site", "sponsors", "stars", "team", "topics", "trending", "users",
]);

/** Tabs of a repository page that still name the repository itself. */
const REPOSITORY_TABS = new Set([
  "issues", "pulls", "actions", "releases", "tags", "branches", "wiki", "projects", "security", "pulse",
  "graphs", "network", "discussions", "activity", "stargazers", "watchers", "forks", "commits",
]);

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const URL_SCHEMES = new Set(["https", "http", "ssh", "git", "git+https", "git+ssh"]);

function reject(reason: RepoRefRejection, message: string): ParsedRepoRef {
  return { ok: false, reason, message };
}

/**
 * GitHub account names: 1-39 letters, digits or single hyphens, not starting or
 * ending with a hyphen. Enterprise-managed accounts add `_` and a short code.
 */
export function isGitHubOwner(value: string): boolean {
  return value.length <= 39 && /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]+)?$/.test(value);
}

/** GitHub repository names: 1-100 of letters, digits, ".", "-" and "_", other than "." and "..", and not ending in ".git". */
export function isGitHubRepoName(value: string): boolean {
  return /^[A-Za-z0-9._-]{1,100}$/.test(value) && value !== "." && value !== ".." && !value.toLowerCase().endsWith(".git");
}

/** The parts of git's ref-name rules that matter for a name carried in a URL. */
export function isGitRefName(value: string): boolean {
  return value.length > 0 && value.length <= 255
    && !/[\u0000- \u007f~^:?*[\\]/.test(value)
    && !value.includes("..") && !value.includes("@{") && value !== "@"
    && !value.startsWith("-") && !value.endsWith(".")
    && value.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

function parseLines(fragment: string): RepoRef["lines"] {
  const match = /^L([1-9]\d{0,6})(?:C\d+)?(?:-L([1-9]\d{0,6})(?:C\d+)?)?$/.exec(fragment);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  return end >= start ? { start, end } : null;
}

/** Split the input into a github.com path and an `@ref` suffix, or say why it names no GitHub repository. */
function repositoryPath(text: string): { path: string; ref: string | null } | ParsedRepoRef {
  const otherHost = (host: string) => reject("unsupported_host", `Only github.com repositories are supported, not ${host}.`);
  const url = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?(\/.*)?$/.exec(text);
  if (url) {
    if (!URL_SCHEMES.has(url[1]!.toLowerCase())) return reject("malformed", "Only web and git addresses are supported.");
    return GITHUB_HOSTS.has(url[2]!.toLowerCase()) ? { path: url[3] ?? "", ref: null } : otherHost(url[2]!);
  }
  const ssh = /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+):(?!\/)(.+)$/.exec(text);
  if (ssh) return GITHUB_HOSTS.has(ssh[1]!.toLowerCase()) ? { path: ssh[2]!, ref: null } : otherHost(ssh[1]!);

  const segments = text.split("/");
  const first = segments[0]!;
  if (GITHUB_HOSTS.has(first.toLowerCase())) return { path: text.slice(first.length), ref: null };
  if (segments.length > 2 && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(first)) return otherHost(first);
  if (/^[./~]/.test(text)) return reject("malformed", "That looks like a file path, not a GitHub repository.");
  // In owner/repo@ref the ref may itself contain "@" or "/"; the repository cannot contain "@".
  const shorthand = /^([^/@]+\/[^/@]+)@(.+)$/.exec(text);
  return shorthand ? { path: shorthand[1]!, ref: shorthand[2]! } : { path: text, ref: null };
}

/**
 * Accepts github.com links (repository, `/tree/`, `/blob/`, `/commit/`,
 * `/pull/`, `/releases/tag/`), `owner/repo`, `owner/repo@ref`, and SSH or
 * `.git` clone addresses. Query strings and trailing slashes are ignored, and a
 * fragment only matters as the line range of a file link.
 */
export function parseRepoRef(input: string): ParsedRepoRef {
  if (typeof input !== "string") return reject("malformed", "A repository reference must be text.");
  const trimmed = input.trim();
  if (!trimmed) return reject("empty", "Enter a GitHub link or owner/repo.");
  if (trimmed.length > 2048) return reject("too_long", "That reference is too long to be a GitHub link.");
  if (/[\s\\\u0000-\u001f\u007f]/.test(trimmed)) return reject("malformed", "A repository reference cannot contain spaces, backslashes or control characters.");

  const [address, ...fragments] = trimmed.split("#");
  const located = repositoryPath(address!.split("?")[0]!);
  if ("ok" in located) return located;

  const segments = located.path.replace(/^\/+|\/+$/g, "").split("/");
  if (segments.length < 2 || segments.includes("")) {
    return reject("malformed", "Expected owner/repo, for example https://github.com/expressjs/express.");
  }
  let parts: string[];
  try { parts = segments.map(decodeURIComponent); } catch { return reject("malformed", "That link has a broken percent-escape."); }

  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, "");
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return reject("reserved_path", `github.com/${owner} is a GitHub page, not a repository.`);
  if (!isGitHubOwner(owner)) return reject("invalid_owner", `"${owner}" is not a valid GitHub account name.`);
  if (!isGitHubRepoName(repo)) return reject("invalid_repo", `"${repo}" is not a valid GitHub repository name.`);

  const base: RepoRef = { owner, repo, ref: null, subpath: "", file: null, lines: null, pull: null, refPath: null };
  const invalidRef = (ref: string) => reject("invalid_ref", `"${ref}" is not a valid branch, tag or commit name.`);
  const [section, ...tail] = parts.slice(2);
  if (located.ref !== null) {
    if (section !== undefined) return reject("malformed", "Use owner/repo@ref, or paste the full GitHub link for a folder.");
    const ref = located.ref;
    return isGitRefName(ref) ? { ok: true, ref: { ...base, ref } } : invalidRef(ref);
  }
  if (section === undefined) return { ok: true, ref: base };

  if (section === "tree" || section === "blob" || section === "blame" || section === "raw" || section === "edit") {
    const [ref, ...rest] = tail;
    if (ref === undefined) return reject("malformed", `A /${section}/ link needs a branch, tag or commit after it.`);
    if (!isGitRefName(ref)) return invalidRef(ref);
    const path = rest.join("/");
    if (path && !isSafeRepoPath(path)) return reject("invalid_path", "That link's path contains parts a repository path cannot have.");
    const pinned = { ...base, ref, refPath: tail.join("/") };
    if (section === "tree") return { ok: true, ref: { ...pinned, subpath: path } };
    if (!path) return reject("malformed", `A /${section}/ link needs a file path.`);
    return { ok: true, ref: { ...pinned, file: path, lines: parseLines(fragments.join("#")) } };
  }
  if (section === "commit") {
    const sha = tail[0] ?? "";
    if (!/^[0-9a-fA-F]{7,40}$/.test(sha)) return reject("invalid_ref", `"${sha}" is not a commit id.`);
    return { ok: true, ref: { ...base, ref: sha.toLowerCase() } };
  }
  if (section === "pull") {
    if (!/^[1-9]\d{0,8}$/.test(tail[0] ?? "")) return reject("malformed", "A /pull/ link needs a pull request number.");
    return { ok: true, ref: { ...base, pull: Number(tail[0]), ref: `refs/pull/${tail[0]}/head` } };
  }
  if ((section === "releases" && tail[0] === "tag" && tail.length > 1) || (section === "commits" && tail.length)) {
    const ref = (section === "releases" ? tail.slice(1) : tail).join("/");
    return isGitRefName(ref) ? { ok: true, ref: { ...base, ref } } : invalidRef(ref);
  }
  if (REPOSITORY_TABS.has(section)) return { ok: true, ref: base };
  return reject("malformed", `github.com/${owner}/${repo}/${section} is not a repository, folder, file, commit or pull request link.`);
}

/** The github.com address of a repository, or of a path and line range in it at one commit. */
export function gitHubUrl(repo: { owner: string; repo: string }, at?: { sha: string; path?: string; startLine?: number; endLine?: number }): string {
  const base = `https://github.com/${repo.owner}/${repo.repo}`;
  if (!at) return base;
  if (!at.path) return `${base}/tree/${at.sha}`;
  const { startLine, endLine } = at;
  const anchor = startLine ? `#L${startLine}${endLine && endLine > startLine ? `-L${endLine}` : ""}` : "";
  return `${base}/blob/${at.sha}/${at.path.split("/").map(encodeURIComponent).join("/")}${anchor}`;
}
