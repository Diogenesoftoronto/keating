/** Turning what a learner pastes into a reference to a repository on GitHub, Tangled or Radicle. */
import { isSafeRepoPath } from "./source.js";
import type { ForgeKind, RepoIdentity } from "./types.js";

export interface RepoRef {
  /** The forge the repository is on. */
  forge: ForgeKind;
  /** The account in the link: a GitHub account, or a Tangled handle or DID. Null when the link names the repository by its id alone. */
  owner: string | null;
  /** The repository's name in the link, or its id when the link has no name for it. */
  repo: string;
  /** The forge's permanent id of the repository, when the link gives it: `rad:z…` on Radicle, `did:plc:…` on Tangled. */
  id?: string;
  /** The Radicle seed the link names, which is asked first. */
  host?: string;
  /** Branch, tag or SHA named by the input; null means the default branch. */
  ref: string | null;
  /** Directory to limit the index to; "" for the whole repository. */
  subpath: string;
  /**
   * The file a link points at. Radicle writes a link to a file and one to a
   * folder the same way: `subpath` then holds the same path, and the source finds
   * out which of the two it is.
   */
  file: string | null;
  /** Line range from a `#L10-L20` fragment on a file link. */
  lines: { start: number; end: number } | null;
  /**
   * The pull request or patch a link is to: a number on GitHub, where `ref` is
   * then that pull request's head, and the forge's own id for it elsewhere.
   */
  pull: number | string | null;
  /**
   * Everything after `/tree/` or `/blob/`. A branch name may contain slashes, so
   * `ref` and the path are only the likeliest split of this; a source tries
   * longer prefixes of it when `ref` does not exist.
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

/** Pages of tangled.org that are not `core`, the one repository with an address of a single word. */
const TANGLED_PAGES = new Set([
  "about", "account", "blog", "brand", "docs", "download", "explore", "feed", "following", "home", "issues", "keys", "knots", "login",
  "logout", "new", "notifications", "oauth", "preferences", "privacy", "pulls", "repo", "search", "settings", "signup", "spindles",
  "starred", "strings", "terms", "timeline", "trending", "xrpc",
]);

/** Pages of a Tangled repository that still name the repository itself. */
const TANGLED_TABS = new Set([
  "archive", "artifacts", "branches", "compare", "feed.atom", "fork", "forks", "issues", "languages", "pipelines", "search", "settings", "stars", "tags",
]);
/** What can follow a Tangled repository, and so also follow a repository's own DID. */
const TANGLED_SECTIONS = new Set([...TANGLED_TABS, "tree", "blob", "raw", "commit", "commits", "history", "pulls"]);

const HOSTS = new Map<string, "github" | "tangled">([
  ["github.com", "github"], ["www.github.com", "github"],
  ["tangled.org", "tangled"], ["www.tangled.org", "tangled"], ["tangled.sh", "tangled"], ["www.tangled.sh", "tangled"],
]);
/** Forges Keating cannot read. Knowing them keeps `gitlab.com/someone` from being taken for a Tangled handle. */
const OTHER_FORGES = /(?:^|\.)(?:github\.com|github\.io|githubusercontent\.com|gitlab\.com|bitbucket\.org|codeberg\.org|gitea\.com|sr\.ht|sourceforge\.net|launchpad\.net|azure\.com|visualstudio\.com|huggingface\.co|gitee\.com|npmjs\.com|pypi\.org|crates\.io)$|^(?:gitlab|gitea|forgejo|bitbucket)\./;
const RADICLE_SITES = /(?:^|\.)radicle\.(?:xyz|network|garden|dev)$/;
const URL_SCHEMES = new Set(["https", "http", "ssh", "git", "git+https", "git+ssh"]);
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function reject(reason: RepoRefRejection, message: string): { ok: false; reason: RepoRefRejection; message: string } {
  return { ok: false, reason, message };
}

/**
 * GitHub account names: 1-39 letters, digits or single hyphens, not starting or
 * ending with a hyphen. Enterprise-managed accounts add `_` and a short code.
 */
export function isGitHubOwner(value: string): boolean {
  return value.length <= 39 && /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]+)?$/.test(value);
}

/** GitHub repository names: 1-100 of letters, digits, ".", "-" and "_", other than "." and "..", and not ending in ".git". Tangled's fit the same rule. */
export function isGitHubRepoName(value: string): boolean {
  return /^[A-Za-z0-9._-]{1,100}$/.test(value) && value !== "." && value !== ".." && !value.toLowerCase().endsWith(".git");
}

/** Handles on the AT Protocol are domain names, outside the zones that only mean something on a private network. */
export function isTangledHandle(value: string): boolean {
  return value.length <= 253 && DOMAIN.test(value) && !/\.(?:alt|arpa|example|internal|invalid|local|localhost|onion)$/i.test(value);
}

/** A permanent AT Protocol id. Tangled gives one to every account and every repository. */
export function isDid(value: string): boolean {
  return /^did:plc:[a-z2-7]{24}$/.test(value) || (value.startsWith("did:web:") && isTangledHandle(value.slice("did:web:".length)));
}

/** A Radicle repository id: `rad:` and a base58 hash, in which upper and lower case differ. */
export function isRadicleId(value: string): boolean {
  return /^rad:z[1-9A-HJ-NP-Za-km-z]{20,50}$/.test(value);
}

/** A Radicle node id, which names one contributor's copy of a repository. */
function isNodeId(value: string): boolean {
  return /^z6Mk[1-9A-HJ-NP-Za-km-z]{40,48}$/.test(value);
}

/**
 * A server on the public internet, by name and optional port. Never an IP
 * address, a bare name or a private zone: a pasted link or a repository's record
 * must not be able to point the learner's browser at their own network.
 */
export function isPublicHost(value: string): boolean {
  const [name = "", port, ...rest] = value.split(":");
  return rest.length === 0 && name.length <= 253 && DOMAIN.test(name)
    && !/(?:^|\.)(?:alt|arpa|corp|example|home|internal|intranet|invalid|lan|local|localdomain|localhost|onion|private|test)$/i.test(name)
    && (port === undefined || (/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65_535));
}

/** Whether a stored repository is named the way its forge names them, so that it can be found again. */
export function isNamedByForge({ kind, owner, name, id }: Pick<RepoIdentity, "kind" | "owner" | "name" | "id">): boolean {
  if (kind === "github") return id === undefined && owner !== null && isGitHubOwner(owner) && isGitHubRepoName(name);
  if (kind === "tangled") return id !== undefined && isDid(id) && owner !== null && (isTangledHandle(owner) || isDid(owner)) && isGitHubRepoName(name);
  if (kind === "radicle") return id !== undefined && isRadicleId(id) && owner === null;
  return id === undefined;
}

/** A commit id, whole or shortened. Repositories made with SHA-256 have ids of 64 digits. */
export function isCommitName(value: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(value);
}

/** The parts of git's ref-name rules that matter for a name carried in a URL. */
export function isGitRefName(value: string): boolean {
  return value.length > 0 && value.length <= 255
    && !/[\u0000- \u007f~^:?*[\\]/.test(value)
    && !value.includes("..") && !value.includes("@{") && value !== "@"
    && !value.startsWith("-") && !value.endsWith(".")
    && value.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** `L10`, GitHub's `L10-L20` and Tangled's `L10-20`. */
function parseLines(fragment: string): RepoRef["lines"] {
  const match = /^L([1-9]\d{0,6})(?:C\d+)?(?:-L?([1-9]\d{0,6})(?:C\d+)?)?$/.exec(fragment);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  return end >= start ? { start, end } : null;
}

/** Which forge an address is on, and the decoded segments of its path there. For Radicle they start with the repository id. */
interface Located {
  forge: ForgeKind;
  parts: string[];
  /** A Radicle seed. */
  host?: string;
  /** The `@ref` of a shorthand. */
  ref: string | null;
}

const unsupported = (host: string) => reject("unsupported_host", `Keating opens repositories on GitHub, Tangled and Radicle, not on ${host}.`);
const brokenEscape = () => reject("malformed", "That link has a broken percent-escape.");

function decoded(path: string): string[] | null {
  try { return path.replace(/^\/+|\/+$/g, "").split("/").map(decodeURIComponent); } catch { return null; }
}

/**
 * Radicle repositories in a path, wherever it is served: anyone can run a seed
 * or the web client, and the repository id says what the address is. Seeds take
 * clone addresses that end in the id without its `rad:`.
 */
function radicleParts(parts: string[], server?: string): Located | ReturnType<typeof reject> | null {
  const first = parts[0]!;
  if (first === "nodes" || first === "seeds") {
    const [, host = "", id = ""] = parts;
    if (id.startsWith("rad:")) return { forge: "radicle", parts: parts.slice(2), host: host.toLowerCase(), ref: null };
    if (!server || !RADICLE_SITES.test(server)) return null;
    return id ? reject("malformed", `"${id}" is a short name that only ${host} knows. Paste the repository's id instead: it starts with rad:z and stands beside the name on its page.`)
      : reject("reserved_path", "That link is to a Radicle seed, not to a repository on it.");
  }
  if (first.startsWith("rad:")) return { forge: "radicle", parts, ...(server && !RADICLE_SITES.test(server) ? { host: server } : {}), ref: null };
  const clone = /^(z[1-9A-HJ-NP-Za-km-z]{20,50})\.git$/.exec(first);
  if (clone && server && parts.length === 1) return { forge: "radicle", parts: [`rad:${clone[1]}`], host: server, ref: null };
  return null;
}

/** Clone addresses on a knot, which can be anyone's server: an account and a repository, or a repository's DID, and nothing after them. */
function isKnotPath(parts: readonly string[]): boolean {
  const account = parts[0]!;
  return parts.length === 1 ? isDid(account.replace(/\.git$/i, "")) : parts.length === 2 && (isDid(account) || isTangledHandle(account));
}

function onHost(host: string, path: string): Located | ReturnType<typeof reject> {
  const server = host.toLowerCase();
  const parts = decoded(path);
  if (!parts) return brokenEscape();
  const forge = HOSTS.get(server);
  if (forge) return { forge, parts, ref: null };
  const radicle = radicleParts(parts, server);
  if (radicle) return radicle;
  if (RADICLE_SITES.test(server)) return reject("reserved_path", "That Radicle page is not a repository. Paste a link to one, or its id, which starts with rad:z.");
  return !OTHER_FORGES.test(server) && isKnotPath(parts) ? { forge: "tangled", parts, ref: null } : unsupported(host);
}

/** An `at://` address: the record that declares a Tangled repository, or the repository itself by its DID. */
function atAddress(text: string): Located | ReturnType<typeof reject> {
  const [authority = "", collection, key] = text.replace(/^at:\/*/i, "").split("/");
  const repository = collection === "org.tangled.repo.declaration" || collection === "sh.tangled.repo" ? [authority, key ?? ""]
    : collection === "org.tangled.repo.manifest" ? [authority]
      : collection === "org.tangled.track.ticket" && key ? [authority, "pulls", key] : null;
  if (!repository || (repository.length !== 2 && !isDid(authority))) return reject("malformed", "That AT Protocol address is not a Tangled repository.");
  return { forge: "tangled", parts: repository, ref: null };
}

/** Split the input into a forge, a path there and an `@ref` suffix, or say why it names no repository Keating can read. */
function locate(text: string): Located | ReturnType<typeof reject> {
  if (/^at:\//i.test(text)) return atAddress(text);
  // Radicle's git remotes: rad://<id>, or rad://<id>/<node> for one contributor's copy.
  const remote = /^rad:\/\/(z[^/]+)(?:\/(z6Mk[^/]+))?\/?$/.exec(text);
  if (remote) return { forge: "radicle", parts: [`rad:${remote[1]!.replace(/\.git$/, "")}`, ...(remote[2] ? ["remotes", remote[2]] : [])], ref: null };
  const url = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?(\/.*)?$/.exec(text);
  if (url) {
    if (!URL_SCHEMES.has(url[1]!.toLowerCase())) return reject("malformed", "Only web and git addresses are supported.");
    return onHost(url[2]!, url[3] ?? "");
  }
  const ssh = /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+):(?!\/)(.+)$/.exec(text);
  if (ssh) return onHost(ssh[1]!, ssh[2]!);

  // In owner/repo@ref the ref may itself contain "@" or "/"; the repository cannot contain "@".
  const shorthand = /^(@?[^/@]+)\/([^/@]+)@(.+)$/.exec(text);
  const parts = decoded(shorthand ? `${shorthand[1]}/${shorthand[2]}` : text);
  if (!parts) return brokenEscape();
  const ref = shorthand ? shorthand[3]! : null;
  const first = parts[0]!.toLowerCase();
  const radicle = radicleParts(parts);
  if (radicle) return radicle;
  // The first word is a server, or the domain name that is someone's Tangled handle. GitHub account names have no dot.
  if (DOMAIN.test(first)) {
    const known = HOSTS.get(first);
    if (known) return { forge: known, parts: parts.length > 1 ? parts.slice(1) : [""], ref };
    if (OTHER_FORGES.test(first)) return unsupported(first);
    const served = RADICLE_SITES.test(first) ? onHost(first, text.slice(first.length)) : parts.length > 1 ? radicleParts(parts.slice(1), first) : null;
    if (served) return served;
    if (parts.length > 2) return onHost(first, text.slice(first.length));
  }
  const account = first.replace(/^@/, "");
  if (isDid(account) || (parts.length === 2 && isTangledHandle(account))) return { forge: "tangled", parts, ref };
  if (/^[./~]/.test(text)) return reject("malformed", "That looks like a file path, not a repository.");
  return { forge: "github", parts, ref };
}

const invalidRef = (ref: string) => reject("invalid_ref", `"${ref}" is not a valid branch, tag or commit name.`);
const invalidPath = () => reject("invalid_path", "That link's path contains parts a repository path cannot have.");
const nowhere = { ref: null, subpath: "", file: null, lines: null, pull: null, refPath: null };

function gitHubRef({ parts, ref: shorthand }: Located, lines: RepoRef["lines"]): ParsedRepoRef {
  if (parts.length < 2 || parts.includes("")) return reject("malformed", "Expected owner/repo, for example https://github.com/expressjs/express.");
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, "");
  if (RESERVED_OWNERS.has(owner.toLowerCase())) return reject("reserved_path", `github.com/${owner} is a GitHub page, not a repository.`);
  if (!isGitHubOwner(owner)) return reject("invalid_owner", `"${owner}" is not a valid GitHub account name.`);
  if (!isGitHubRepoName(repo)) return reject("invalid_repo", `"${repo}" is not a valid GitHub repository name.`);

  const base: RepoRef = { forge: "github", owner, repo, ...nowhere };
  const [section, ...tail] = parts.slice(2);
  if (shorthand !== null) return isGitRefName(shorthand) ? { ok: true, ref: { ...base, ref: shorthand } } : invalidRef(shorthand);
  if (section === undefined) return { ok: true, ref: base };

  if (section === "tree" || section === "blob" || section === "blame" || section === "raw" || section === "edit") return placed(base, section, tail, section === "tree" ? "folder" : "file", lines);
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

/** The reference for a link to a folder or a file: a branch, tag or commit, then a path. */
function placed(base: RepoRef, section: string, [ref, ...rest]: string[], kind: "folder" | "file" | "either", lines: RepoRef["lines"], within = ""): ParsedRepoRef {
  if (ref === undefined) return reject("malformed", `A /${section}/ link needs a branch, tag or commit after it.`);
  if (!isGitRefName(ref)) return invalidRef(ref);
  const path = rest.join("/");
  if (path && !isSafeRepoPath(path)) return invalidPath();
  const pinned = { ...base, ref: within + ref, refPath: within + [ref, ...rest].join("/") };
  if (kind === "folder" || !path) return kind === "file" ? reject("malformed", `A /${section}/ link needs a file path.`) : { ok: true, ref: { ...pinned, subpath: path } };
  // Only a file has lines.
  return { ok: true, ref: { ...pinned, file: path, lines, ...(kind === "either" && !lines ? { subpath: path } : {}) } };
}

function tangledRef(located: Located, lines: RepoRef["lines"]): ParsedRepoRef {
  let { parts } = located;
  // The site shows any at:// address that follows its own.
  if (/^at:$/i.test(parts[0]!)) {
    const address = atAddress(parts.join("/"));
    if ("ok" in address) return address;
    ({ parts } = address);
  }
  if (parts.includes("")) return reject("malformed", "Expected handle/repository, for example https://tangled.org/tangled.org/core.");
  const first = parts[0]!.replace(/^@/, "");
  let base: RepoRef;
  let rest: string[];
  if (parts.length === 1 && !isDid(first.replace(/\.git$/i, "")) || first === "core") {
    if (first.includes(".") || first.startsWith("did:")) return reject("malformed", `${first} is an account. Add the name of one of its repositories: ${first}/name.`);
    if (TANGLED_PAGES.has(first.toLowerCase())) return reject("reserved_path", `tangled.org/${first} is a page about Tangled, not a repository.`);
    // Tangled's own account may be left out of its addresses.
    base = { forge: "tangled", owner: "tangled.org", repo: first.replace(/\.git$/i, ""), ...nowhere };
    rest = parts.slice(1);
  } else if (isDid(first.replace(/\.git$/i, "")) && (parts.length === 1 || TANGLED_SECTIONS.has(parts[1]!))) {
    const id = first.replace(/\.git$/i, "");
    base = { forge: "tangled", owner: null, repo: id, id, ...nowhere };
    rest = parts.slice(1);
  } else {
    if (!isDid(first) && !isTangledHandle(first)) return reject("invalid_owner", `"${first}" is not a Tangled handle. Handles look like a domain name.`);
    base = { forge: "tangled", owner: isDid(first) ? first : first.toLowerCase(), repo: parts[1]!.replace(/\.git$/i, ""), ...nowhere };
    rest = parts.slice(2);
  }
  if (base.owner !== null && !isGitHubRepoName(base.repo)) return reject("invalid_repo", `"${base.repo}" is not a valid Tangled repository name.`);

  if (located.ref !== null) return isGitRefName(located.ref) ? { ok: true, ref: { ...base, ref: located.ref } } : invalidRef(located.ref);
  const [section, ...tail] = rest;
  if (section === undefined) return { ok: true, ref: base };
  if (section === "tree" || section === "blob" || section === "raw") return placed(base, section, tail, section === "tree" ? "folder" : "file", lines);
  if (section === "commit") {
    const sha = (tail[0] ?? "").replace(/\.(?:patch|diff)$/, "");
    return isCommitName(sha) ? { ok: true, ref: { ...base, ref: sha.toLowerCase() } } : reject("invalid_ref", `"${sha}" is not a commit id.`);
  }
  if (section === "pulls" && tail.length && tail[0] !== "new") {
    const key = tail[0]!;
    return /^[A-Za-z0-9._~-]{1,64}$/.test(key) ? { ok: true, ref: { ...base, pull: key } } : reject("malformed", "A /pulls/ link needs a pull request after it.");
  }
  if ((section === "commits" || section === "history" || section === "tags" || section === "archive") && tail.length) {
    const ref = tail[0]!.replace(/\.(?:tar\.gz|zip)$/, "");
    return isGitRefName(ref) ? { ok: true, ref: { ...base, ref } } : invalidRef(ref);
  }
  if (TANGLED_SECTIONS.has(section)) return { ok: true, ref: base };
  return reject("malformed", `/${section} after a Tangled repository is not a folder, file, commit or pull request link.`);
}

function radicleRef({ parts, host }: Located, lines: RepoRef["lines"]): ParsedRepoRef {
  const id = parts[0]!;
  if (!isRadicleId(id)) return reject("invalid_repo", `"${id}" is not a Radicle repository id. Copy all of it: capital and small letters matter.`);
  if (host !== undefined && !isPublicHost(host)) return reject("malformed", `${host} is not a public seed. Paste a link that names one, or the repository's id alone.`);
  const base: RepoRef = { forge: "radicle", owner: null, repo: id, id, ...(host ? { host } : {}), ...nowhere };
  let rest = parts.slice(1);
  if (rest.includes("")) return invalidPath();
  // One contributor's branches live in a namespace of their own inside the repository.
  let within = "";
  if (rest[0] === "remotes" && rest.length > 1) {
    const node = rest[1]!.replace(/^did:key:/, "");
    if (!isNodeId(node)) return reject("malformed", `"${rest[1]}" is not a Radicle contributor.`);
    within = `refs/namespaces/${node}/refs/heads/`;
    rest = rest.slice(2);
  }
  const [section, ...tail] = rest;
  if (section === undefined || section === "remotes") return { ok: true, ref: within ? { ...base, ref: within.replace("refs/heads/", "HEAD") } : base };
  if (section === "tree") return placed(base, section, tail, "either", lines, /^[0-9a-f]{40,64}$/.test(tail[0] ?? "") ? "" : within);
  if (section === "history" && tail.length) {
    const ref = tail.join("/");
    return isGitRefName(ref) ? { ok: true, ref: { ...base, ref: isCommitName(ref) ? ref : within + ref } } : invalidRef(ref);
  }
  if (section === "commits" && tail.length) {
    return isCommitName(tail[0]!) ? { ok: true, ref: { ...base, ref: tail[0]!.toLowerCase() } } : reject("invalid_ref", `"${tail[0]}" is not a commit id.`);
  }
  if (section === "patches" && tail.length) {
    return isCommitName(tail[0]!) ? { ok: true, ref: { ...base, pull: tail[0]!.toLowerCase() } } : reject("malformed", `"${tail[0]}" is not a patch id.`);
  }
  if (section === "history" || section === "commits" || section === "patches" || section === "issues" || section === "releases") return { ok: true, ref: base };
  return reject("malformed", `/${section} after a Radicle repository is not a folder, file, commit or patch link.`);
}

/**
 * Accepts what people copy from the three forges. On any of them: a link to a
 * repository, folder, file, line, commit, issue page, and pull request or patch,
 * and the address to clone it from, with or without the command. Also
 * `owner/repo` and `owner/repo@ref` for GitHub, the same with a handle for
 * Tangled, `at://` addresses of Tangled repositories, and `rad:z…` ids. Query
 * strings and trailing slashes are ignored, and a fragment only matters as the
 * line range of a file link.
 */
export function parseRepoRef(input: string): ParsedRepoRef {
  if (typeof input !== "string") return reject("malformed", "A repository reference must be text.");
  const trimmed = input.trim().replace(/^\$?\s*(?:git|rad)\s+clone\s+(\S+)$/, "$1");
  if (!trimmed) return reject("empty", "Paste a link to a repository, or type owner/repo.");
  if (trimmed.length > 2048) return reject("too_long", "That is too long to be a link to a repository.");
  if (/[\s\\\u0000-\u001f\u007f]/.test(trimmed)) return reject("malformed", "A repository reference cannot contain spaces, backslashes or control characters.");

  const [address, ...fragments] = trimmed.split("#");
  const located = locate(address!.split("?")[0]!);
  if ("ok" in located) return located;
  const lines = parseLines(fragments.join("#"));
  return located.forge === "github" ? gitHubRef(located, lines) : located.forge === "tangled" ? tangledRef(located, lines) : radicleRef(located, lines);
}

/** Something in a repository to link to: a commit, a pull request or patch, or its files as they were at one commit. */
export type RepoPlace = { commit: string } | { pull: number | string } | { sha: string; path?: string; startLine?: number; endLine?: number };

/** What stands between a repository and the rest of an address on each forge. A folder is under `tree` on all of them. */
const WORDS: Readonly<Record<ForgeKind, { commit: string; pull: string; file: string }>> = {
  github: { commit: "commit", pull: "pull", file: "blob" },
  tangled: { commit: "commit", pull: "pulls", file: "blob" },
  radicle: { commit: "commits", pull: "patches", file: "tree" },
};

const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/**
 * The shortest address of a reference, which `parseRepoRef` reads back as the
 * same one: a path on github.com for GitHub, the same after its host for
 * Tangled, and the repository's id for Radicle, after the seed when there is one.
 */
export function repoAddress(ref: Pick<RepoRef, "forge" | "owner" | "repo"> & Partial<RepoRef>): string {
  const { forge, owner, repo, host, refPath, subpath } = ref;
  const words = WORDS[forge];
  const named = owner === null ? repo : `${owner}/${repo}`;
  const base = forge === "tangled" ? `tangled.org/${named}` : host ? `nodes/${host}/${named}` : named;
  if (ref.pull) return `${base}/${words.pull}/${encodeURIComponent(ref.pull)}`;
  if (!ref.ref) return base;
  if (!refPath && !subpath && isCommitName(ref.ref)) return `${base}/${words.commit}/${ref.ref}`;
  // On Radicle a contributor's branches have addresses of their own.
  const [within = "", node] = /^refs\/namespaces\/([^/]+)\/(?:HEAD$|refs\/heads\/)/.exec(refPath ?? ref.ref) ?? [];
  const from = node ? `${base}/remotes/${node}` : base;
  const path = (refPath ?? [ref.ref, subpath].filter(Boolean).join("/")).slice(within.length);
  return path ? `${from}/${ref.file ? words.file : "tree"}/${encoded(path)}` : from;
}

/** The address of a place in a repository. The forges also differ in how they write a range of lines. */
function placeUrl(base: string, forge: ForgeKind, at: RepoPlace | undefined, range: (start: number, end: number) => string): string {
  const words = WORDS[forge];
  if (!at) return base;
  if ("commit" in at) return `${base}/${words.commit}/${at.commit}`;
  if ("pull" in at) return `${base}/${words.pull}/${encodeURIComponent(at.pull)}`;
  if (!at.path) return `${base}/tree/${at.sha}`;
  const { startLine, endLine } = at;
  const lines = startLine ? `#L${endLine && endLine > startLine ? range(startLine, endLine) : startLine}` : "";
  return `${base}/${words.file}/${at.sha}/${encoded(at.path)}${lines}`;
}

/** The github.com address of a repository, or of a place in it. */
export function gitHubUrl(repo: { owner: string; repo: string }, at?: RepoPlace): string {
  return placeUrl(`https://github.com/${repo.owner}/${repo.repo}`, "github", at, (start, end) => `${start}-L${end}`);
}

/** The tangled.org address of a repository by its own DID, which leads on to the name it has today. */
export function tangledUrl(id: string, at?: RepoPlace): string {
  return placeUrl(`https://tangled.org/${id}`, "tangled", at, (start, end) => `${start}-${end}`);
}

/** Where Radicle's web client shows a repository, as the seed `host` holds it. It marks one line, not a range. */
export function radicleUrl(id: string, host: string, at?: RepoPlace): string {
  return placeUrl(`https://radicle.network/nodes/${host}/${id}`, "radicle", at, String);
}
