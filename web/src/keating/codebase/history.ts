import {
	checkpointIds, createWhyReader, tellOnce, traceLines, whyChange, whyReview,
	type AskedSession, type Discussion, type HistoryCommit, type LineTrace, type LocatedRepo, type RepoChange, type WhyChange, type WhyCommit, type WhyReader,
} from "../../../../shared/codebase/index.js";
import { repositoryKey } from "./address";
import { loadHistory, saveHistory, snapshotId, type HistoryRow } from "./store";

/**
 * Why the code is the way it is: the changes to a file, the ones that wrote some
 * of its lines, and what was said about them. GitHub answers a visitor sixty
 * times an hour, so nothing is read before somebody asks, each method says what
 * it costs, and whatever was read stays with the repository on this device. The
 * note beside the code, the review of a change and the tutor share it.
 */

/** Lines of a file, counted from 1. */
export interface Lines {
	startLine: number;
	endLine: number;
}

export interface FileHistory {
	/** The change the file came with, under the name it has now. Null while that is further back than what was read. */
	first: WhyChange | null;
	/** The changes after it, newest first, as far as they were read. Merges are left out. */
	since: WhyChange[];
	/** Hundreds of older changes that were not read. */
	unread: number;
	/** Changes that name a recorded session nobody has looked at yet. */
	unasked: number;
}

export interface LineHistory {
	/**
	 * The changes that wrote the lines, newest first. `began`: the file came with this one, so the lines can be older than it says.
	 * `askedWith`: the title of the earlier one among them that tells what was asked for behind both.
	 */
	changes: Array<{ change: WhyChange; lines: Lines[]; began: boolean; askedWith?: string }>;
	/** Lines that were there before the oldest change that was read. */
	older: Lines[];
	/** Lines nobody could tell about. */
	unsure: Lines[];
}

/** Every method that reads rejects with what went wrong, and does nothing when it is known already. */
export interface CodeHistory {
	/** Whom it asks: "GitHub". */
	forge: string;
	/** Settles once what earlier visits read has been found on this device. Asks nobody. */
	recalled: Promise<void>;
	isRecalled(): boolean;
	/** For a page that shows any of this. The version changes whenever something new is known. */
	subscribe(listener: () => void): () => void;
	version(): number;

	/** What is known about a file; undefined before its changes were read. */
	file(path: string): FileHistory | undefined;
	/** Reads the latest hundred changes to a file, and what was asked for behind the newest of them. One question. `toFirst` also finds the one it came with, which takes a second question when there are more. */
	readFile(path: string, options?: { toFirst?: boolean }): Promise<void>;
	/** Reads the hundred changes before those. One question. */
	readOlder(path: string): Promise<void>;
	/** Reads the oldest changes, to find the one the file came with. One question. */
	readFirst(path: string): Promise<void>;
	/** Looks for what was asked for behind some more of its changes. Costs no question. */
	readRequests(path: string): Promise<void>;

	/** What is known about some lines; undefined before it was found out. */
	lines(path: string, lines: Lines): LineHistory | undefined;
	/** Finds the changes that wrote some lines, by comparing earlier versions of the file. `text` is the file as it is now. Costs no question beyond `readFile`. */
	readLines(path: string, lines: Lines, text: string, signal?: AbortSignal): Promise<void>;

	/** What was said about a commit or a change under review; undefined before it was read. */
	discussion(about: string | RepoChange): Discussion | undefined;
	/** Reads the pull request that brought a commit in, and the issue it settles. At most two questions. */
	readDiscussion(commit: Pick<HistoryCommit, "sha" | "message">): Promise<void>;

	/** Why a change under review was made, as far as is known. */
	review(change: RepoChange): WhyChange;
	/** Reads the issues it settles and what was asked for behind it. At most two questions. */
	readReview(change: RepoChange): Promise<void>;
}

/** What was read about one file, at the commit on screen. */
interface FileRecord {
	/** Newest first, without a gap. */
	commits: WhyCommit[];
	/** How many hundreds of them were read, and how many there are. */
	read: number;
	pages: number;
	/** The last of those hundreds, while others between it and `commits` were not read. */
	oldest?: WhyCommit[];
}
/** What was read about one change. Both stay out until somebody has looked. */
interface ChangeRecord {
	sessions?: AskedSession[];
	discussion?: Discussion;
}

/** Records looked at in one go. Each takes a few small files. */
const REQUESTS_AT_ONCE = 12;
/** A page does not wait longer than this for them: they appear when they come. */
const PATIENCE_MS = 4_000;

const isPlain = ({ parents }: HistoryCommit) => parents < 2;
const namesRecord = ({ message }: Pick<HistoryCommit, "message">) => checkpointIds(message).length > 0;

export function createHistory(repo: LocatedRepo, reader: WhyReader): CodeHistory {
	const key = repositoryKey(repo);
	const files = new Map<string, FileRecord>();
	const changes = new Map<string, ChangeRecord>();
	const traces = new Map<string, LineTrace>();
	const jobs = new Map<string, Promise<void>>();
	const listeners = new Set<() => void>();
	/** What the records come to. Worked out when it is looked at, and again after something changed. */
	const views = new Map<string, unknown>();
	/** Finding the reason in a long message takes a moment, so a change is told again only when more is known about it. */
	const told = new Map<string, { known: ChangeRecord | undefined; change: WhyChange }>();
	let version = 0;
	let isRecalled = false;
	/** A record was found, so this repository publishes what was asked for. */
	let hasRecords = false;

	const view = <T>(name: string, work: () => T): T => { if (!views.has(name)) views.set(name, work()); return views.get(name) as T; };
	const changed = (...rows: HistoryRow[]) => {
		version += 1;
		views.clear();
		if (rows.length) void saveHistory(key, rows).catch(() => { /* It is read again next time. */ });
		for (const listener of listeners) listener();
	};
	/** Two places that ask for the same thing wait for one answer. */
	const once = (name: string, work: () => Promise<void>): Promise<void> => {
		const running = jobs.get(name) ?? recalled.then(work).finally(() => jobs.delete(name));
		jobs.set(name, running);
		return running;
	};

	const why = (commit: WhyCommit, path: string): WhyChange => {
		const known = changes.get(commit.sha);
		const ready = told.get(`${commit.sha}:${path}`);
		if (ready && ready.known === known) return ready.change;
		const change = whyChange(commit, known, path);
		told.set(`${commit.sha}:${path}`, { known, change });
		return change;
	};

	const fileRow = (path: string): HistoryRow => ["file", path, { sha: repo.sha, ...files.get(path)! }];
	const learn = (name: string, found: ChangeRecord) => changes.set(name, { ...changes.get(name), ...found });
	const changeRow = (name: string): HistoryRow => ["change", name, changes.get(name)!];

	/** The oldest change in a list that is not a merge. */
	const beginning = ({ commits, read, pages, oldest }: FileRecord): WhyCommit | undefined => oldest?.findLast(isPlain) ?? (read >= pages ? commits.findLast(isPlain) ?? commits.at(-1) : undefined);
	/** Keeps more of the changes to a file. The oldest join the others once there is no gap between them. */
	const keep = (path: string, { oldest, ...record }: FileRecord) => {
		const { commits, read, pages } = record;
		files.set(path, oldest && read + 1 === pages ? { commits: [...commits, ...oldest], read: pages, pages } : oldest ? { ...record, oldest } : record);
		// Lines that were older than all of them can be told about now.
		for (const [name, { older }] of [...traces]) if (name.startsWith(`${path}#`) && older.length) traces.delete(name);
	};
	const unasked = (commits: readonly WhyCommit[]) => commits.filter((commit) => namesRecord(commit) && !changes.get(commit.sha)?.sessions);
	/** Looks at the records some commits name. That nothing was found is kept too, so nobody asks twice. */
	const ask = async (commits: readonly WhyCommit[]) => {
		const wanted = unasked(commits).slice(0, REQUESTS_AT_ONCE);
		if (!wanted.length) return;
		const found = await reader.sessions(wanted);
		hasRecords ||= found.length > 0;
		for (const { sha } of wanted) learn(sha, { sessions: found.filter(({ commit }) => commit === sha) });
		changed(...wanted.map(({ sha }) => changeRow(sha)));
	};
	/** The same for a page that can do without them: it waits a moment, and shows what it has if they cannot be read. */
	const askBriefly = (commits: readonly WhyCommit[]) => {
		const work = ask(commits).catch(() => undefined);
		return unasked(commits).length ? Promise.race([work, new Promise<void>((resolve) => { setTimeout(resolve, PATIENCE_MS); })]) : work;
	};
	const askAboutFile = (path: string) => {
		const record = files.get(path)!;
		const first = beginning(record);
		return askBriefly([...new Set([...(first ? [first] : []), ...record.commits])]);
	};

	const recalled = loadHistory(key).then((rows) => {
		for (const [kind, name, value] of rows) {
			if (kind === "change") changes.set(name, value as ChangeRecord);
			else { const { sha, ...record } = value as FileRecord & { sha: string }; if (sha === repo.sha) files.set(name, record); }
		}
		hasRecords = [...changes.values()].some(({ sessions }) => sessions?.length);
	}).catch(() => { /* Nothing was kept, or nothing can be. */ }).then(() => { isRecalled = true; changed(); });

	const nameOf = ({ kind, number, to }: RepoChange) => kind === "commit" ? to : `pull:${number}`;
	const readFile = (path: string, { toFirst = false } = {}) => once(`file:${path}`, async () => {
		if (files.has(path)) return;
		const { commits, pages } = await reader.commits(path, repo.sha);
		// The rest is worth showing without it, and it can be asked for again.
		const oldest = toFirst && pages > 1 ? await reader.commits(path, repo.sha, { page: pages }).catch(() => undefined) : undefined;
		keep(path, { commits, pages, read: 1, ...(oldest ? { oldest: oldest.commits } : {}) });
		await askAboutFile(path);
		changed(fileRow(path));
	});

	return {
		forge: reader.forge,
		recalled,
		isRecalled: () => isRecalled,
		subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
		version: () => version,

		file: (path) => view(`file:${path}`, () => {
			const record = files.get(path);
			if (!record) return undefined;
			const first = beginning(record);
			const told = tellOnce([...record.commits.filter((commit) => isPlain(commit) && commit.sha !== first?.sha), ...(first ? [first] : [])].map((commit) => why(commit, path)));
			return {
				first: first ? told.pop()! : null,
				since: told,
				unread: Math.max(0, record.pages - record.read - (record.oldest ? 1 : 0)),
				unasked: hasRecords ? unasked(record.commits).length : 0,
			};
		}),
		readFile,
		readOlder: (path) => once(`older:${path}`, async () => {
			const record = files.get(path);
			if (!record || record.read >= record.pages) return;
			const page = record.read + 1;
			const { commits, pages } = await reader.commits(path, repo.sha, { page });
			keep(path, { ...record, commits: [...record.commits, ...commits], read: page, pages });
			await askAboutFile(path);
			changed(fileRow(path));
		}),
		readFirst: (path) => once(`first:${path}`, async () => {
			const record = files.get(path);
			if (!record || beginning(record)) return;
			keep(path, { ...record, oldest: (await reader.commits(path, repo.sha, { page: record.pages })).commits });
			await askAboutFile(path);
			changed(fileRow(path));
		}),
		readRequests: (path) => once(`requests:${path}`, () => ask(files.get(path)?.commits ?? [])),

		lines: (path, { startLine, endLine }) => view(`lines:${path}#${startLine}-${endLine}`, () => {
			const trace = traces.get(`${path}#${startLine}-${endLine}`);
			const record = files.get(path);
			if (!trace || !record) return undefined;
			const commits = new Map(record.commits.map((commit) => [commit.sha, commit]));
			const changes = trace.changes.map(({ commit, lines, began = false }) => ({ change: why(commits.get(commit)!, path), lines, began }));
			const tellers = new Map(changes.map(({ change }) => [change.asked[0]?.text, change]));
			return { ...trace, changes: changes.map(({ change, ...rest }) => {
				const [request, ...others] = change.asked;
				const teller = request && tellers.get(request.text)!;
				return teller && teller !== change ? { change: { ...change, asked: others }, ...rest, askedWith: teller.title } : { change, ...rest };
			}) };
		}),
		async readLines(path, lines, text, signal) {
			const name = `${path}#${lines.startLine}-${lines.endLine}`;
			await readFile(path);
			if (traces.has(name)) return;
			const { commits } = files.get(path)!;
			const trace = await traceLines({ text, range: lines, commits, read: (sha) => reader.text(path, sha, signal), ...(signal ? { signal } : {}) });
			const wrote = new Set(trace.changes.map(({ commit }) => commit));
			await askBriefly(commits.filter(({ sha }) => wrote.has(sha)));
			traces.set(name, trace);
			changed();
		},

		discussion: (about) => changes.get(typeof about === "string" ? about : nameOf(about))?.discussion,
		readDiscussion: (commit) => once(`discussion:${commit.sha}`, async () => {
			if (changes.get(commit.sha)?.discussion) return;
			learn(commit.sha, { discussion: await reader.discussion(commit) });
			changed(changeRow(commit.sha));
		}),

		review: (change) => view(`review:${nameOf(change)}`, () => whyReview(change, changes.get(nameOf(change)))),
		readReview: (change) => once(`review:${nameOf(change)}`, async () => {
			const name = nameOf(change);
			const { kind, title, body, state, to, commits = [] } = change;
			const known = changes.get(name) ?? {};
			const said = [title, body ?? "", ...commits.map(({ message }) => message)].join("\n\n");
			const [discussion, sessions] = await Promise.allSettled([
				known.discussion ?? (kind === "commit" ? reader.discussion({ sha: to, message: commits[0]?.message ?? said }) : reader.issues(said).then((issues) => ({ pull: null, issues }))),
				known.sessions ?? reader.sessions(commits.slice(-REQUESTS_AT_ONCE)),
			]);
			learn(name, { ...(discussion.status === "fulfilled" ? { discussion: discussion.value } : {}), ...(sessions.status === "fulfilled" ? { sessions: sessions.value } : {}) });
			// What is still being talked about can read differently tomorrow.
			changed(...(state === "open" ? [] : [changeRow(name)]));
			if (discussion.status === "rejected") throw discussion.reason;
		}),
	};
}

/** Histories opened on this visit, so that every part of a page adds to the same one. */
const opened = new Map<string, CodeHistory>();
const KEPT = 4;

/** The history of the repository on screen, or undefined when its forge cannot say what changed one file. */
export function historyOf(repo: LocatedRepo): CodeHistory | undefined {
	const snapshot = snapshotId(repo);
	const known = opened.get(snapshot);
	if (known) return known;
	const reader = createWhyReader(repo);
	if (!reader) return undefined;
	const history = createHistory(repo, reader);
	opened.set(snapshot, history);
	for (const old of [...opened.keys()].slice(0, -KEPT)) opened.delete(old);
	return history;
}
