import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { whyReview, type HistoryDiscussion, type RepoChange } from "../../../shared/codebase/index.js";
import { DeskProvider, type CodebaseDesk } from "../components/codebase/desk";
import { AuthorsWords, ReviewWhy, WhyNote } from "../components/codebase/WhyNote";
import { historyOf } from "../keating/codebase/history";
import { createNavigator } from "../keating/codebase/navigate";
import { emptyProgress } from "../keating/codebase/progress";
import { BANK, INDEX, SHA, TEXTS, TOUR } from "./fixtures/codebase";

/** The note beside the code and the top of a review, from GitHub's replies to the words on the page. Everybody here is made up. */

const PATH = "src/config/load.ts";
const FILE = INDEX.files.find(({ path }) => path === PATH)!;
const REQUEST = "Cache the settings after they are read once. The shop answers slowly because every visit opens the file again.";
const RAW = "https://raw.githubusercontent.com/acme";

const id = (number: number) => number.toString(16).padStart(40, "0");
const entry = (number: number, message: string) => ({
	sha: id(number), html_url: `https://github.com/acme/x/commit/${id(number)}`, author: { login: "mira" }, parents: number > 1 ? [{ sha: id(number - 1) }] : [],
	commit: { message, author: { name: "Mira Olsen", email: "mira@example.org", date: `2026-0${number}-03T10:00:00Z` }, committer: { name: "Mira Olsen", date: `2026-0${number}-03T10:00:00Z` } },
});
const COMMITS = [
	entry(4, "Read the port as a number (#9)"),
	entry(3, "Cache the settings\n\nReading them took longer than the rest of a request, because nothing kept them.\n\nEntire-Checkpoint: a3b2c4d5e6f7\nSigned-off-by: Mira Olsen <mira@example.org>"),
	entry(2, "Run prettier"),
	entry(1, "Load settings from a file\n\nPeople had to edit the code to change the port, and lost their change with every update."),
];

const realFetch = globalThis.fetch;
let asked: string[] = [];
let rounds = 0;
/** A repository that nobody has asked about yet. */
let repo = INDEX.repo;

beforeEach(() => {
	asked = [];
	repo = { ...INDEX.repo, name: `why-${rounds += 1}` };
	const record = `refs/heads/entire/checkpoints/v1/a3/b2c4d5e6f7`;
	const text = TEXTS[PATH]!;
	const files: Record<string, string> = {
		[`${record}/metadata.json`]: JSON.stringify({ checkpoint_id: "a3b2c4d5e6f7", files_touched: [PATH], sessions: [{ metadata: "/a3/b2c4d5e6f7/0/metadata.json", prompt: "/a3/b2c4d5e6f7/0/prompt.txt" }] }),
		[`${record}/0/metadata.json`]: JSON.stringify({ checkpoint_id: "a3b2c4d5e6f7", created_at: "2026-03-03T09:00:00Z", files_touched: [PATH], agent: "Claude Code", checkpoint_transcript_start: 0 }),
		[`${record}/0/prompt.txt`]: REQUEST,
		// Line 7 came with the third change and line 3 with the fourth.
		...Object.fromEntries([1, 2, 3, 4].map((number) => [`${id(number)}/${PATH}`, [
			(version: string) => number < 4 ? version.replace("{ port: number }", "{}") : version, (version: string) => number < 3 ? version.replace(', "utf8")', ").toString()") : version,
		].reduce((version, older) => older(version), text)])),
	};
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = String(input);
		asked.push(url);
		if (url.includes("/commits?")) return Response.json(COMMITS);
		const file = files[url.replace(`${RAW}/${repo.name}/`, "")];
		return file === undefined ? new Response("404: Not Found", { status: 404 }) : new Response(file);
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const nothing = () => {};
const desk = (more: Partial<CodebaseDesk> = {}): CodebaseDesk => ({
	repo, navigator: createNavigator(INDEX), texts: { peek: (path: string) => TEXTS[path], read: async (path: string) => TEXTS[path]! } as CodebaseDesk["texts"], tour: TOUR, taught: TOUR, questions: BANK,
	progress: emptyProgress("acme/serve", SHA, 1), now: Date.parse("2026-12-29T12:00:00Z"), open: nothing, openStop: nothing, openModule: nothing, show: nothing, practise: nothing, ask: nothing, markRead: nothing, answered: nothing, ...more,
});
const show = (part: React.ReactNode, more?: Partial<CodebaseDesk>) => renderToStaticMarkup(<DeskProvider value={desk(more)}>{part}</DeskProvider>);
const words = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
/** Whether some words come in this order. */
const inOrder = (text: string, ...parts: string[]) => { let from = 0; for (const part of parts) { const at = text.indexOf(part, from); if (at < 0) throw new Error(`"${part}" is missing after character ${from} of: ${text}`); from = at + part.length; } };

describe("the note beside the code", () => {
	test("says what it costs, and asks nobody before the learner does", async () => {
		const history = historyOf(repo)!;
		expect(show(<WhyNote file={FILE} />)).toBe("");
		await history.recalled;
		const note = words(show(<WhyNote file={FILE} lines={{ startLine: 6, endLine: 9 }} />));
		inOrder(note, "a few of the 60 questions GitHub answers in an hour", "Why is loadConfig here?", "Why is this file here?");
		expect(words(show(<WhyNote file={FILE} lines={{ startLine: 6, endLine: 7 }} />))).toContain("Why are lines 6 to 7 here?");
		expect(asked).toEqual([]);
	});

	test("tells why the file is here and why it changed, with who said so and where", async () => {
		await historyOf(repo)!.readFile(PATH, { toFirst: true });
		const markup = show(<WhyNote file={FILE} />);
		inOrder(words(markup),
			"Why this file is here", "Load settings from a file", "Mira Olsen, 12 months ago", "The commit message says", "People had to edit the code to change the port", "commit 0000000",
			"Why it changed since 3", "Cache the settings", "What was asked for", REQUEST, "Asked of Claude Code", "The commit message says", "because nothing kept them", "2 other changes");
		expect(markup).toContain(`href="https://github.com/acme/${repo.name}/blob/entire/checkpoints/v1/a3/b2c4d5e6f7/0/prompt.txt"`);
		expect(markup).not.toContain("example.org");
		// Analytics leaves out what stands in such an element, and nobody's words are anywhere else.
		const captured = markup.split(/<div class="[^"]*\bph-no-capture"/).map((part, at) => at ? part.slice(part.indexOf("</div>")) : part).join("");
		expect(words(captured)).toContain("Cache the settings");
		for (const quote of [REQUEST, "People had to edit the code", "prompt.txt"]) expect(captured).not.toContain(quote);
		expect(asked.filter((url) => url.startsWith("https://api.github.com/"))).toHaveLength(1);
	});

	test("tells why some lines are here, and sends whatever came with the file to the reason for the file", async () => {
		const history = historyOf(repo)!;
		await history.readLines(PATH, { startLine: 6, endLine: 9 }, TEXTS[PATH]!);
		inOrder(words(show(<WhyNote file={FILE} lines={{ startLine: 6, endLine: 9 }} />)),
			"Why loadConfig is here It came with the file. Why this file is here", "Load settings from a file", "Why loadConfig changed since", "Cache the settings", "line 7", "What was asked for", REQUEST, "Why the file changed since 3");
		await history.readLines(PATH, { startLine: 11, endLine: 13 }, TEXTS[PATH]!);
		inOrder(words(show(<WhyNote file={FILE} lines={{ startLine: 11, endLine: 13 }} />)), "Why parse is here It came with the file. No line of it has changed since. Why this file is here");
		await history.readLines(PATH, { startLine: 7, endLine: 8 }, TEXTS[PATH]!);
		inOrder(words(show(<WhyNote file={FILE} lines={{ startLine: 7, endLine: 8 }} />)), "Why lines 7 to 8 are here", "Cache the settings", "line 7", REQUEST, "Line 8 came with the file.", "Why this file is here");
	});

	test("begins with the change a function came with, and tells what has changed it since", async () => {
		// The first version of the file had neither the function nor what it calls.
		const without = TEXTS[PATH]!.slice(0, TEXTS[PATH]!.indexOf("/** Reads"));
		const answer = globalThis.fetch;
		globalThis.fetch = (async (input: string | URL | Request) => String(input).endsWith(`${id(1)}/${PATH}`) ? new Response(without) : answer(input)) as typeof fetch;
		const history = historyOf(repo)!;
		await history.readLines(PATH, { startLine: 6, endLine: 9 }, TEXTS[PATH]!);
		const note = words(show(<WhyNote file={FILE} lines={{ startLine: 6, endLine: 9 }} />));
		inOrder(note, "Why loadConfig is here", "Run prettier", "The commit says no more than that.", "Why loadConfig changed since", "Cache the settings", "line 7", REQUEST, "Why this file is here", "Load settings from a file", "Why the file changed since 3");
		expect(note).not.toContain("came with the file");
	});

	test("follows a file that was moved to where it began, and says what it was called and since when it has its name", async () => {
		const answer = globalThis.fetch;
		// The fourth change moved it. Before that it was settings.ts.
		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = decodeURIComponent(String(input));
			if (url.startsWith("https://api.github.com/")) asked.push(url);
			if (url.includes("/commits?")) return Response.json(url.includes(`sha=${SHA}&path=${PATH}&`) ? COMMITS.slice(0, 1) : url.includes(`sha=${id(3)}&path=settings.ts&`) ? COMMITS.slice(1) : []);
			if (url.endsWith(`/commits/${id(4)}`)) return Response.json({ ...COMMITS[0], files: [{ filename: PATH, status: "renamed", previous_filename: "settings.ts" }] });
			return url.includes(`/${id(4)}/`) ? answer(url) : url.endsWith("/settings.ts") ? answer(url.replace("settings.ts", PATH)) : new Response(null, { status: 404 });
		}) as typeof fetch;
		const history = historyOf(repo)!;
		await history.readLines(PATH, { startLine: 3, endLine: 3 }, TEXTS[PATH]!);
		const questions = () => asked.filter((url) => url.startsWith("https://api.github.com/")).length;
		// `Config` came with the file, so nobody has to ask for the rest.
		inOrder(words(show(<WhyNote file={FILE} lines={{ startLine: 3, endLine: 3 }} />)),
			"Why Config is here It came with the file.", "Why this file is here Load settings from a file Mira Olsen, 12 months ago The file was called settings.ts then.", "People had to edit the code to change the port",
			"It got the name it has now 9 months ago: Read the port as a number", "Why Config changed since Read the port as a number", "Why the file changed since 3");
		expect(questions()).toBe(3);
		// It is not said of a file that always had its name.
		expect(words(show(<WhyNote file={FILE} />))).not.toContain("another name");
	});

	test("offers to look for an earlier name where nobody has, and only there", async () => {
		const history = historyOf(repo)!;
		const [latest] = COMMITS;
		const answer = globalThis.fetch;
		globalThis.fetch = (async (input: string | URL | Request) => String(input).includes("/commits?") ? Response.json([latest]) : String(input).endsWith(`/commits/${id(4)}`) ? Response.json({ files: [{ filename: PATH, status: "added" }] }) : answer(input)) as typeof fetch;
		await history.readFile(PATH);
		inOrder(words(show(<WhyNote file={FILE} />)), "Why this file is here", "Read the port as a number", "It has not changed since.", "See whether it had another name before");
		await history.readFirst(PATH);
		expect(words(show(<WhyNote file={FILE} />))).toEndWith("It has not changed since.");
	});

	test("a change with nothing but a title says so, and offers the pull request it names", async () => {
		const history = historyOf(repo)!;
		const lines = { startLine: 3, endLine: 3 };
		await history.readLines(PATH, lines, TEXTS[PATH]!);
		inOrder(words(show(<WhyNote file={FILE} lines={lines} />)), "Why Config changed since", "Read the port as a number", "The commit says no more than that.", "See what pull request #9 says");
		await history.readDiscussion(history.lines(PATH, lines)!.since[0]!.change.commit);
		inOrder(words(show(<WhyNote file={FILE} lines={lines} />)), "Read the port as a number", "The commit says no more than that.", "No pull request or issue is linked to it.");
	});

	test("is not there where there is no forge to ask", () => {
		expect(show(<WhyNote file={FILE} />, { repo: { ...repo, kind: "local" } })).toBe("");
	});
});

describe("the top of a review", () => {
	const issue: HistoryDiscussion = {
		kind: "issue", number: 12, title: "Orders vanish when the database restarts", body: "We lost four orders last night. Every job that is running when the database restarts fails, and is never tried again.",
		author: "tomas", url: "https://github.com/acme/serve/issues/12", openedAt: "2026-01-01T00:00:00Z", closedAt: null, state: "closed", labels: [], comments: 0, support: 0,
	};
	const change: RepoChange = {
		kind: "pull", number: 14, title: "Retry failed jobs", author: "mira", date: "2026-03-01T00:00:00Z", url: "https://github.com/acme/serve/pull/14", state: "merged", from: id(1), to: id(2),
		body: "Jobs are tried three times now, so that a short outage does not lose any of them.\n\nFixes #12", files: [{ path: PATH, status: "modified", additions: 4, deletions: 1 }],
	};
	const review = (about: RepoChange, issues: HistoryDiscussion[] = []) => { const why = whyReview(about, { discussion: { pull: null, issues } }); return { top: words(show(<ReviewWhy change={about} why={why} />)), rest: show(<AuthorsWords change={about} why={why} />) }; };

	test("says what the problem was before what the author did about it", () => {
		const { top, rest } = review(change, [issue]);
		inOrder(top, "The problem it answers", "We lost four orders last night.", "tomas", "Orders vanish when the database restarts", "The pull request says", "so that a short outage does not lose any of them");
		// Nothing is left but "Fixes #12", and that issue is on the page.
		expect(rest).toBe("");
	});

	test("does not say the title of an issue twice when it is the problem", () => {
		const { top } = review(change, [{ ...issue, body: "### Version\n\n2.1" }]);
		inOrder(top, "The problem it answers", issue.title, "tomas", "issue #12", "The pull request says");
		expect(top.split(issue.title)).toHaveLength(2);
	});

	test("folds the author's whole text away when some of it is quoted, and shows it when none of it is", () => {
		const { rest } = review({ ...change, body: `${change.body}\n\n## How to test\n\nStop the database for a minute.\n\nSigned-off-by: Mira Olsen <mira@example.org>` });
		expect(rest).toStartWith('<details class="cw-words"><summary>');
		expect(words(rest)).toContain("Stop the database for a minute.");
		expect(rest).not.toContain("example.org");
		const { top, rest: shown } = review({ ...change, body: "```\nretry(job, 3)\n```" });
		expect(top).not.toContain("retry(job, 3)");
		expect(shown).toStartWith('<details class="cw-words" open="">');
	});

	test("shows what the author wrote where Keating finds no reason in it, and does not say that there is none", () => {
		const { top, rest } = review({ ...change, title: "Try jobs again", body: "Three tries, then the job is put aside." });
		inOrder(top, "The pull request says", "Three tries, then the job is put aside.");
		expect(top).not.toContain("Nobody wrote");
		expect(rest).toBe("");
	});

	test("names the writer of a commit message beside its words, because others are heard before", () => {
		const { top } = review({ ...change, kind: "commit", number: null, author: "Mira Olsen", state: null, commits: [{ sha: change.to, message: `${change.title}\n\n${change.body}`, author: "Mira Olsen", handle: "mira", coAuthors: [], date: change.date!, parents: 1, url: change.url }] }, [issue]);
		inOrder(top, "The problem it answers", "tomas", "The commit message says", "so that a short outage does not lose any of them", "Mira Olsen", "commit 0000000", "10 months ago");
	});

	test("marks a guess as one, and says that nobody wrote anything only after it has looked", async () => {
		const quiet: RepoChange = { ...change, kind: "commit", number: null, title: "Fix worker loop", body: null, state: null };
		expect(review(quiet).top).toContain("Keating’s guess");
		const silent = { ...quiet, title: "Wip", files: [] };
		expect(review(silent).top).toBe("The commit says no more than that.");
		await historyOf(repo)!.readReview(silent);
		expect(review(silent).top).toBe("Nobody wrote down why this was done.");
	});

	test("does not repeat the title of what a merge brought in, which stands above", () => {
		const merge: RepoChange = { ...change, kind: "commit", number: null, title: "Merge pull request #25 from acme/prune", body: "Say how to run it", state: null, files: [] };
		expect(review(merge).rest).toBe("");
		expect(words(review({ ...merge, body: "Say how to run it\n\n| a | b |\n|---|---|\n| 1 | 2 |" }).rest)).toContain("| 1 | 2 |");
	});

	test("shows the way to a pull request that has only a title, because its comments may say more", async () => {
		const answer = globalThis.fetch;
		const pull = { number: 21, title: "Wip", body: null, html_url: "https://github.com/acme/serve/pull/21", user: { login: "mira" }, state: "closed", created_at: "2026-03-01T00:00:00Z", closed_at: "2026-03-02T00:00:00Z", merged_at: "2026-03-02T00:00:00Z", comments: 7 };
		globalThis.fetch = (async (input: string) => input.includes(`/commits/${change.to}/pulls`) ? Response.json([pull]) : answer(input)) as unknown as typeof fetch;
		const silent: RepoChange = { ...change, kind: "commit", number: null, title: "Wip", body: null, state: null, files: [] };
		await historyOf(repo)!.readReview(silent);
		const { top } = review(silent);
		expect(top).toBe("The commit says no more than that, and the pull request was opened with only a title. Pull request #21, 7 comments");
	});
});
