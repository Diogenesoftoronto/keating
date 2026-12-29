import { z } from "zod";
import { forgeLink, parseRepoRef, repoAddress, type LocatedRepo, type ParsedRepoRef, type RepoIdentity, type RepoRef } from "../../../../shared/codebase/index.js";
import type { CodeLocation } from "./navigate";

/**
 * Where the codebase reader is. The path is a repository's address on its own
 * forge: a GitHub link opens here with `github.com` swapped for `/code`, and any
 * link with `/code/` in front of it. What is on screen lives in the search
 * parameters, so a view can be linked and Back works.
 */

export const CODEBASE_VIEWS = ["tour", "map", "files", "practice", "changes"] as const;
export type CodebaseView = typeof CODEBASE_VIEWS[number];

const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

export const codebaseSearch = z.object({
	view: optional(z.enum(CODEBASE_VIEWS)),
	/** Tour stop or change step. */
	stop: optional(z.string().min(1).max(200)),
	path: optional(z.string().min(1).max(1024)),
	/** `12` or `12-30`. */
	lines: optional(z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^[1-9]\d{0,6}(?:-[1-9]\d{0,6})?$/))),
	module: optional(z.string().min(1).max(1024)),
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

type AnyRef = Parameters<typeof repoAddress>[0];

/** The reader's address for a reference, without the page origin. */
export const codePath = (ref: AnyRef) => `/code/${repoAddress(ref)}`;

/** The same for the router, which wants what follows `/code/` and escapes it itself. */
export const codeSplat = (ref: AnyRef) => repoAddress(ref).split("/").map(decodeURIComponent).join("/");

/** A reference to the whole of the repository that another one is about. */
export function wholeRepository({ forge, owner, repo, id, host }: AnyRef): AnyRef {
	return { forge, owner, repo, ...(id ? { id } : {}), ...(host ? { host } : {}) };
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

/** What to call a repository on screen. Radicle has no accounts, so a repository there goes by its own name. */
export const repositoryName = (repo: Pick<RepoIdentity, "owner" | "name">) => repo.owner ? `${repo.owner}/${repo.name}` : repo.name;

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
