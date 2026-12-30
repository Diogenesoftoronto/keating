import { z } from "zod";
import { forgeLink, parseRepoRef, RADICLE_SEEDS, repoAddress, targetOf, type LocatedRepo, type ParsedRepoRef, type RepoIdentity, type RepoRef } from "../../../../shared/codebase/index.js";
import type { CodeLocation } from "./navigate";
import type { ShelfEntry } from "./store";

/**
 * Where the codebase reader is. The path is a repository's address on its own
 * forge: a GitHub link opens here with `github.com` swapped for `/code`, and any
 * link with `/code/` in front of it. What is on screen lives in the search
 * parameters, so a view can be linked and Back works.
 */

export const CODEBASE_VIEWS = ["overview", "course", "films", "map", "files", "practice", "changes"] as const;
export type CodebaseView = typeof CODEBASE_VIEWS[number];
/** The tour became the reading inside the course. Its links still open, at the lesson that holds their stop. */
const asView = (view: unknown) => view === "tour" ? "course" : view;

const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

export const codebaseSearch = z.object({
	view: optional(z.preprocess(asView, z.enum(CODEBASE_VIEWS))),
	/** A unit of the course, a lesson in it and one of its steps, or the unit whose checkpoint is open. */
	unit: optional(z.string().min(1).max(200)),
	lesson: optional(z.string().min(1).max(200)),
	step: optional(z.string().min(1).max(200)),
	check: optional(z.string().min(1).max(200)),
	/** The film that is open. */
	film: optional(z.string().min(1).max(200)),
	/** Tour stop, change step, or turning point in the overview. */
	stop: optional(z.string().min(1).max(200)),
	path: optional(z.string().min(1).max(1024)),
	/** `12` or `12-30`. */
	lines: optional(z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^[1-9]\d{0,6}(?:-[1-9]\d{0,6})?$/))),
	module: optional(z.string().min(1).max(1024)),
	/** A saved chat about this code, to open beside it. */
	chat: optional(z.string().min(1).max(200)),
	/** The commit an update led to, when its walkthrough is open. */
	change: optional(z.string().regex(/^[0-9a-f]{7,64}$/i)),
});
export type CodebaseSearch = z.infer<typeof codebaseSearch>;

/** Reads the part of the address after `/code/`, as the router hands it over: with its escapes undone. */
export function parseCodePath(splat: string, hash = ""): ParsedRepoRef {
	const path = splat.replace(/^\/*(?:https?:\/+)?/, "").split("/").map((segment) => {
		// Addresses this page wrote before were escaped twice.
		try { return encodeURIComponent(decodeURIComponent(segment)); } catch { return encodeURIComponent(segment); }
	});
	return parseRepoRef(path.join("/") + (hash && `#${hash.replace(/^#/, "")}`));
}

/**
 * The indexed file a link points at. A branch name can hold slashes, so the link
 * alone cannot say where the path starts; the list of files can.
 */
export function linkedFile(ref: Pick<RepoRef, "file" | "refPath">, holds: (path: string) => boolean): string | undefined {
	if (!ref.file) return undefined;
	if (holds(ref.file)) return ref.file;
	const parts = (ref.refPath ?? "").split("/");
	return parts.map((_, index) => parts.slice(index + 1).join("/")).find((path) => path && holds(path));
}

/** What a link calls its file, for one that no list of files holds. `branch` is what the copy was asked for, which can have slashes in its name. */
export function linkedPath({ file, refPath }: Pick<RepoRef, "file" | "refPath">, branch: string | null): string | undefined {
	return branch && refPath?.startsWith(`${branch}/`) ? refPath.slice(branch.length + 1) : file ?? undefined;
}

/** As much of a reference as an address needs. */
export type AnyRef = Parameters<typeof repoAddress>[0];

/** The reader's address for a reference, without the page origin. */
export const codePath = (ref: AnyRef) => `/code/${repoAddress(ref)}`;

/** The same for the router, which wants what follows `/code/` and escapes it itself. */
export const codeSplat = (ref: AnyRef) => repoAddress(ref).split("/").map(decodeURIComponent).join("/");

/** A reference to the whole of the repository that another one is about. */
export function wholeRepository({ forge, owner, repo, id, host }: AnyRef): AnyRef {
	return { forge, owner, repo, ...(id ? { id } : {}), ...(host ? { host } : {}) };
}

/** The address that opens a known repository, for the router, or a folder of it at a branch, tag or commit. */
export function repositorySplat(repo: Parameters<typeof targetOf>[0], at: string | null = null): string {
	const { host, ...target } = targetOf(repo, { ref: at })!;
	// A seed that is always asked need not be named.
	const seed = host && !(RADICLE_SEEDS as readonly string[]).includes(host) ? { host } : {};
	return codeSplat({ ...target, ...seed, refPath: at && [at, repo.subpath].filter(Boolean).join("/") });
}

/** The address that opens a saved copy again: the same folder, and the same branch when it was not the default one. */
export function savedSplat({ repo, ref, defaultBranch }: Pick<ShelfEntry, "repo" | "ref" | "defaultBranch">): string {
	return repositorySplat(repo, ref ?? (repo.subpath ? defaultBranch ?? "HEAD" : null));
}

/**
 * Identifies a repository, or a folder of one, across commits: progress and saved
 * copies are kept under it. On Tangled and Radicle that is the permanent id, in
 * which capitals can matter; a repository on GitHub goes by its name.
 */
export function repositoryKey(repo: { owner: string | null; name: string; id?: string; subpath?: string }): string {
	const folder = repo.subpath ? `/${repo.subpath}` : "";
	return repo.id ? repo.id + folder : `${repo.owner ?? "local"}/${repo.name}${folder}`.toLowerCase();
}

/** The address behind a key, for progress whose code is not on this device. A folder or a Tangled id has none that is certain to open. */
export function splatOfKey(key: string): string | undefined {
	if (!/^(?:rad:[^/]+|(?!local\/)[^/:]+\/[^/:]+)$/.test(key)) return undefined;
	const parsed = parseRepoRef(key.startsWith("rad:") ? key : `github.com/${key}`);
	return parsed.ok ? codeSplat(wholeRepository(parsed.ref)) : undefined;
}

/** What a learner's progress is kept under: the permanent id of the repository a link led to, or the name in the link where there is no such id. */
export function progressKey(ref: Pick<RepoRef, "owner" | "repo" | "subpath">, repo: RepoIdentity): string {
	return repositoryKey(repo.id ? repo : { owner: ref.owner, name: ref.repo, subpath: ref.subpath });
}

/** What to call a repository on screen. Radicle has no accounts, so a repository there goes by its own name. */
export const repositoryName = (repo: Pick<RepoIdentity, "owner" | "name">) => repo.owner ? `${repo.owner}/${repo.name}` : repo.name;

/** What a link to a change of a repository looks like, for whoever is asked to paste one. */
export function changeExample(repo: LocatedRepo): string {
	const { forge, owner, repo: name } = targetOf(repo)!;
	const address = decodeURIComponent(repoAddress({ forge, owner, repo: name, pull: "…" }));
	return forge === "github" ? `https://github.com/${address}` : address;
}

/** What a link calls its repository, before anything is known about it. An id is cut to its first digits. */
export function linkName({ owner, repo, id }: Pick<RepoRef, "owner" | "repo" | "id">): string {
	return owner !== null ? `${owner}/${repo}` : id && repo.length > 24 ? `${repo.slice(0, 16)}…` : repo;
}

/** Whether a link is to this repository, as far as the link tells: a Tangled handle can have changed since. */
export function isSameRepository(ref: Pick<RepoRef, "forge" | "owner" | "repo" | "id">, repo: Pick<RepoIdentity, "kind" | "owner" | "name" | "id">): boolean {
	if (ref.forge !== repo.kind) return false;
	return ref.id ? ref.id === repo.id : ref.owner?.toLowerCase() === repo.owner?.toLowerCase() && ref.repo.toLowerCase() === repo.name.toLowerCase();
}

export function parseLines(lines: string | undefined): { startLine: number; endLine: number } | undefined {
	const match = lines ? /^(\d+)(?:-(\d+))?$/.exec(lines) : null;
	if (!match) return undefined;
	const startLine = Number(match[1]);
	const endLine = match[2] ? Number(match[2]) : startLine;
	return endLine >= startLine ? { startLine, endLine } : { startLine: endLine, endLine: startLine };
}

export function linesParam(range: { startLine: number; endLine: number }): string {
	return range.endLine > range.startLine ? `${range.startLine}-${range.endLine}` : String(range.startLine);
}

/** The same lines on the repository's own forge, pinned to the commit being read; undefined for a repository that is on none. */
export function sourceUrl(repo: LocatedRepo, location?: Partial<CodeLocation> & { path: string }): string | undefined {
	return forgeLink(repo, { sha: repo.sha, ...location });
}
