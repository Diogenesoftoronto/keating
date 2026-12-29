import { z } from "zod";
import { gitHubUrl, parseRepoRef, type ParsedRepoRef, type RepoIdentity, type RepoRef } from "../../../../shared/codebase/index.js";
import type { CodeLocation } from "./navigate";

/**
 * Where the codebase reader is. The path is a GitHub address with another host,
 * so any repository, folder, file, commit or pull request link opens here by
 * swapping `github.com` for `/code`; what is on screen lives in the search
 * parameters, so a view can be linked and Back works.
 */

export const CODEBASE_VIEWS = ["course", "map", "files", "practice", "changes"] as const;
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

/** Reads the part of the address after `/code/`. */
export function parseCodePath(splat: string, hash = ""): ParsedRepoRef {
	return parseRepoRef(`https://github.com/${splat.replace(/^\/+/, "")}${hash && !hash.startsWith("#") ? `#${hash}` : hash}`);
}

/**
 * The indexed file a GitHub file link points at. A branch name can hold slashes,
 * so the link alone cannot say where the path starts; the list of files can.
 */
export function linkedFile(ref: Pick<RepoRef, "file" | "refPath">, holds: (path: string) => boolean): string | undefined {
	if (!ref.file) return undefined;
	if (holds(ref.file)) return ref.file;
	const parts = (ref.refPath ?? "").split("/");
	return parts.map((_, index) => parts.slice(index + 1).join("/")).find((path) => path && holds(path));
}

/** The reader's address for a reference, without the page origin. */
export function codePath(ref: Pick<RepoRef, "owner" | "repo"> & Partial<RepoRef>): string {
	const base = `/code/${ref.owner}/${ref.repo}`;
	if (ref.pull) return `${base}/pull/${ref.pull}`;
	if (ref.refPath) return `${base}/${ref.file ? "blob" : "tree"}/${ref.refPath.split("/").map(encodeURIComponent).join("/")}`;
	if (!ref.ref) return base;
	return /^[0-9a-f]{7,40}$/i.test(ref.ref) && !ref.subpath
		? `${base}/commit/${ref.ref}`
		: `${base}/tree/${[...ref.ref.split("/"), ...(ref.subpath ? ref.subpath.split("/") : [])].map(encodeURIComponent).join("/")}`;
}

/** Identifies a repository, or a folder of one, across commits: progress and saved copies are kept under it. */
export function repositoryKey(repo: { owner: string | null; name: string; subpath?: string }): string {
	return `${repo.owner ?? "local"}/${repo.name}${repo.subpath ? `/${repo.subpath}` : ""}`.toLowerCase();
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

/** The same lines on GitHub, pinned to the commit being read; undefined for a repository that is not there. */
export function sourceUrl(repo: Pick<RepoIdentity, "owner" | "name" | "sha">, location?: Partial<CodeLocation> & { path: string }): string | undefined {
	return repo.owner ? gitHubUrl({ owner: repo.owner, repo: repo.name }, { sha: repo.sha, ...location }) : undefined;
}
