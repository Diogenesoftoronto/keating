import type { AskedSession, HistoryDiscussion, WhyCommit, WhyReader } from "../../../../shared/codebase/index.js";
import { INDEX, SHA } from "./codebase";

/** The past of one file, and a reader that answers from memory. Everybody in it is made up. */

export const REPO = { ...INDEX.repo, kind: "github" as const, owner: "acme", name: "serve", sha: SHA };
export const FILE = "src/server.ts";
export const REQUEST = "Close the port when the process is told to stop, so that a restart does not fail.";
export const RECORD = "Entire-Checkpoint: a3b2c4d5e6f7";

export const id = (number: number) => number.toString(16).padStart(40, "0");
/** Commit 1 is the oldest. */
export const commit = (number: number, message = `Change ${number}`): WhyCommit =>
	({ sha: id(number), message, author: "Mira Olsen", handle: "mira", coAuthors: [], date: new Date(Date.UTC(2026, 0, number % 300 + 1)).toISOString(), parents: number === 1 ? 0 : 1, parent: number === 1 ? null : id(number - 1) });
export const newestFirst = (count: number, message?: (number: number) => string | undefined) => Array.from({ length: count }, (_, at) => commit(count - at, message?.(count - at)));
export const session = (sha: string, files = [FILE]): AskedSession => ({ id: `a3b2c4d5e6f7-${sha.slice(-4)}`, commit: sha, date: "2026-02-01T00:00:00Z", prompts: [REQUEST], agent: "Claude Code", url: null, files });
export const ISSUE: HistoryDiscussion = { kind: "issue", number: 12, title: "Restarting fails half the time", body: "After a restart the port is still in use, and the server does not come up.", author: "tomas", url: "https://github.com/acme/serve/issues/12", openedAt: "2026-01-01T00:00:00Z", closedAt: null, state: "closed", labels: [], comments: 0, support: 0 };

/** A reader for a file that had other names: each of them with its changes, newest first, and today's name before the others. */
export function movedReader(names: ReadonlyArray<readonly [path: string, commits: readonly WhyCommit[]]>, { size = 100, ...more }: Partial<WhyReader> & { size?: number } = {}) {
	const under = (path: string) => names.find(([name]) => name === path)?.[1] ?? [];
	const { asked, reader: source } = reader([], {
		async commits(path, sha, { page = 1 } = {}) { asked.push(`commits ${path}@${sha.slice(-4)} ${page}`); return { commits: under(path).slice((page - 1) * size, page * size), pages: Math.ceil(under(path).length / size) || 1 }; },
		async nameBefore(path, sha) { asked.push(`name ${path}@${sha.slice(-4)}`); return under(path).at(-1)?.sha === sha ? names[names.findIndex(([name]) => name === path) + 1]?.[0] ?? null : null; },
		...more,
	});
	return { asked, reader: source };
}

/** The same on a forge that does not say how many changes there are: a page holds up to three of them and at times none. `isFound`: it can look for the first change by itself. */
export function walkedReader(names: ReadonlyArray<readonly [path: string, commits: readonly WhyCommit[]]>, { isFound = false, ...more }: Partial<WhyReader> & { isFound?: boolean } = {}) {
	const under = (path: string) => names.find(([name]) => name === path)?.[1] ?? [];
	const moved = movedReader(names, {
		async commits(path, sha, { page = 1, known = [] } = {}) {
			moved.asked.push(`commits ${path}@${sha.slice(-4)} ${page}`);
			const end = known.length + [2, 3, 1, 0][page % 4]!;
			return { commits: under(path).slice(known.length, end), pages: end < under(path).length || page === 1 ? page + 1 : page };
		},
		...(isFound ? { first: async (path, sha) => { moved.asked.push(`first ${path}@${sha.slice(-4)}`); return under(path).at(-1) ?? null; } } : {}),
		...more,
	});
	return moved;
}

/** A reader that answers from memory and writes down what it was asked. */
export function reader(commits: WhyCommit[], more: Partial<WhyReader> = {}) {
	const asked: string[] = [];
	const answer: WhyReader = {
		forge: "GitHub",
		async commits(path, sha, { page = 1 } = {}) { asked.push(`commits ${path}@${sha.slice(0, 4)} ${page}`); return { commits: commits.slice((page - 1) * 100, page * 100), pages: Math.max(1, Math.ceil(commits.length / 100)) }; },
		async nameBefore(path, sha) { asked.push(`name ${path}@${sha.slice(-4)}`); return null; },
		async text(path, sha) { asked.push(`text ${sha.slice(-4)}`); return `${path}\n`; },
		async discussion({ sha }) { asked.push(`discussion ${sha.slice(-4)}`); return { pull: null, issues: [ISSUE] }; },
		async issues() { asked.push("issues"); return [ISSUE]; },
		async sessions(list) { asked.push(`sessions ${list.length}`); return list.map(({ sha }) => session(sha)); },
		...more,
	};
	return { asked, reader: answer };
}
