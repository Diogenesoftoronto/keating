import {
	checkpointIds, createWhyReader, declaredAt, readMessage, tellApart, tellOnce, traceLines, whyChange, whyReview,
	type AskedSession, type Discussion, type FileCommits, type HistoryCommit, type LineTrace, type LocatedRepo, type RepoChange, type ToldChange, type WhyChange, type WhyCommit, type WhyReader,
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
	/** The change the file came with, whatever it was called then. Null while that is further back than what was read. */
	first: WhyChange | null;
	/** Nobody has looked yet whether the file had another name before that, and is older. */
	mayBeOlder: boolean;
	/** The change that gave it the name it has now, when it had another one before. */
	renamed?: WhyChange;
	/** The changes after the first, newest first, as far as they were read. Merges are left out, and so is one that is told with its request. */
	since: WhyChange[];
	/** How many changes after it were read, those told with others among them. */
	times: number;
	/** Pages of older changes that were not read. There can be more of them where the forge does not say how many there are. */
	unread: number;
	/** Changes that name a recorded session nobody has looked at yet. */
	unasked: number;
}

/** `lines`: those it wrote, which can be none for the change a function came with. `began`: the file came with it, so they can be older than it says. */
export type LineChange = ToldChange & { lines: Lines[]; began: boolean };

export interface LineHistory {
	/** What the lines declare, when they are a function, a class or the like. */
	name?: string;
	/** The change that it came with, or null when that is further back than what was read. Absent for other lines, and where it could not be told. */
	first?: LineChange | null;
	/** The changes that wrote the lines after that, newest first. All of them where there is no `first`. */
	since: LineChange[];
	/** Changes before it that some of its lines are from, as when it was taken out of something else. */
	before: LineChange[];
	/** Lines that were there before the oldest change that was read. */
	older: Lines[];
	/** Lines nobody could tell about. */
	unsure: Lines[];
}

/** Every method that reads rejects with what went wrong, and does nothing when it is known already. */
export interface CodeHistory {
	/** Whom it asks: "GitHub". */
	forge: string;
	/** How many questions that answers in an hour. Absent where there is no such limit. */
	hourly?: number;
	/** Settles once what earlier visits read has been found on this device. Asks nobody. */
	recalled: Promise<void>;
	isRecalled(): boolean;
	/** For a page that shows any of this. The version changes whenever something new is known. */
	subscribe(listener: () => void): () => void;
	version(): number;

	/** What is known about a file; undefined before its changes were read. */
	file(path: string): FileHistory | undefined;
	/** Reads the latest changes to a file, on GitHub a hundred of them, and what was asked for behind the newest. One question. `toFirst` also does what `readFirst` does, as far as it can. */
	readFile(path: string, options?: { toFirst?: boolean }): Promise<void>;
	/** Reads the page of changes before those. One question. */
	readOlder(path: string): Promise<void>;
	/**
	 * Finds the change the file came with, through the names it had. One question to see whether it had another name, two for each that it had,
	 * and one more for every name with over a hundred changes. Where the forge does not say how many there are and cannot look for it either, it reads up to five pages and can be asked to go on.
	 */
	readFirst(path: string): Promise<void>;
	/** Looks for what was asked for behind some more of its changes. Costs no question. */
	readRequests(path: string): Promise<void>;

	/** What is known about some lines; undefined before it was found out. */
	lines(path: string, lines: Lines): LineHistory | undefined;
	/**
	 * Finds the changes that wrote some lines, and the one that a function came with, by comparing earlier versions of the file. `text` is the file as it is now.
	 * Costs no question beyond `readFile`, unless they came with the file: then it takes one or two to see whether it had another name before.
	 * `toFirst` goes on to older changes until everything is found, for six more questions at most.
	 */
	readLines(path: string, lines: Lines, text: string, options?: { toFirst?: boolean; signal?: AbortSignal }): Promise<void>;

	/** The number of the pull request that a commit names. Null anywhere but on GitHub: a repository that moved from there still names the numbers it had there. */
	pullNamedBy(commit: Pick<HistoryCommit, "message">): string | null;
	/** What was said about a commit or a change under review; undefined before it was read. */
	discussion(about: string | RepoChange): Discussion | undefined;
	/** Reads the pull request that brought a commit in, and the issue it settles. At most two questions. */
	readDiscussion(commit: Pick<HistoryCommit, "sha" | "message">): Promise<void>;

	/** Why a change under review was made, as far as is known. */
	review(change: RepoChange): WhyChange;
	/** Reads the issues it settles and what was asked for behind it. At most two questions. */
	readReview(change: RepoChange): Promise<void>;
}

/** What was read about a file under one of the names it had. */
interface NameRecord {
	path: string;
	/** The commit that its changes were looked up from. */
	from: string;
	/** Newest first, without a gap. */
	commits: WhyCommit[];
	/** How many pages of them were read, and how many there are as far as the forge has said. */
	read: number;
	pages: number;
	/** The last of those pages, while others between it and `commits` were not read. */
	oldest?: WhyCommit[];
	/** The change that gave the file this name, where it was found by itself and `commits` do not go back to it yet. */
	start?: WhyCommit;
}
/** What was read about one file, at the commit on screen. */
interface FileRecord {
	/** Each name of it that is known, the latest first. */
	names: NameRecord[];
	/** It had no other name before those. */
	isWhole?: true;
}
/** What was read about one change. Both stay out until somebody has looked. */
interface ChangeRecord {
	sessions?: AskedSession[];
	discussion?: Discussion;
}
/** Where some lines are from, what they declare, and how many changes there were to choose from. */
type KnownTrace = LineTrace & { name?: string; among: number };

/** Records looked at in one go. Each takes a few small files. */
const REQUESTS_AT_ONCE = 12;
/** A page does not wait longer than this for them: they appear when they come. */
const PATIENCE_MS = 4_000;
/** Earlier names that are followed in one go. Few files had more than two. */
const NAMES_AT_ONCE = 3;
/** What looking for some lines may ask in one go, once the latest changes are known. */
const QUESTIONS_AT_ONCE = 6;
/** What an earlier name takes, with the changes under it. */
const FOR_A_NAME = 2;
/** Pages that are read one after another in one go where the forge does not say which one is the last. */
const PAGES_AT_ONCE = 5;

const isPlain = ({ parents }: HistoryCommit) => parents < 2;
const namesRecord = ({ message }: Pick<HistoryCommit, "message">) => checkpointIds(message).length > 0;

/** The change that a file got one of its names with: the oldest one under it, once that was read. */
const startOf = ({ commits, read, pages, oldest, start }: NameRecord): WhyCommit | undefined => read < pages ? oldest?.at(-1) ?? start : commits.at(-1);
/** The change that a file came with, as far as is known. */
const firstOf = ({ names }: FileRecord) => startOf(names.at(-1)!);
/** It is known for sure: the file had no other name, or came with the first commit there is. */
const isSettled = (record: FileRecord) => record.isWhole === true || firstOf(record)?.parent === null;
/** The changes that are known without a gap, newest first. */
const unbroken = ({ names }: FileRecord): WhyCommit[] => {
	const gap = names.findIndex(({ read, pages }) => read < pages);
	return names.slice(0, gap < 0 ? names.length : gap + 1).flatMap(({ commits }) => commits);
};
/** What the file was called at each commit that is known, and at those they were made on. An earlier name comes later here, so it holds for the commit that a move was made on. */
const callsIn = ({ names }: FileRecord) => new Map(names.flatMap(({ path, from, commits, oldest = [], start }) =>
	[from, ...[...commits, ...oldest, ...(start ? [start] : [])].flatMap(({ sha, parent }) => [sha, parent])].map((sha) => [sha, path] as const)));
/** Closes the gap between the changes under a name and its oldest ones once nothing is missing there. */
const joined = (name: NameRecord): NameRecord => {
	const { oldest, start, ...all } = name;
	const { commits, read, pages } = all;
	if (read >= pages || (start && commits.at(-1)?.sha === start.sha)) return { ...all, pages: read };
	return oldest && read + 1 === pages ? { ...all, commits: [...commits, ...oldest], read: pages } : name;
};
/** A name with one more page of its changes: the next, or the last of all. A page that follows neither only tells how many there are. */
const withPage = (name: NameRecord, page: number, { commits, pages }: FileCommits): NameRecord => joined(
	page === name.read + 1 ? { ...name, commits: [...name.commits, ...commits], read: page, pages }
		: page > name.read && page === pages ? { ...name, oldest: commits, pages } : { ...name, pages: Math.max(name.pages, pages) });

/** Some of it was there before the changes that it was looked for in. */
const isOlder = ({ came, older }: LineTrace) => came === null || older.length > 0;
/** Some of it came with the file, and nobody has looked yet whether the file is older than that. */
const cameWithFile = ({ came, changes }: LineTrace, record: FileRecord) =>
	!isSettled(record) && [came, ...changes].some((change) => change?.began && change.commit === firstOf(record)?.sha);
/** What seemed to come with the file is older where that change is known by now to have only moved it. */
const pastMoves = <T extends LineTrace>(trace: T, { names }: FileRecord): T => {
	const moves = new Set(names.slice(0, -1).map((name) => startOf(name)?.sha));
	const isPast = (change: LineTrace["came"]) => change?.began === true && moves.has(change.commit);
	const past = trace.changes.filter(isPast);
	return !past.length && !isPast(trace.came) ? trace : {
		...trace, ...(isPast(trace.came) ? { came: null } : {}), changes: trace.changes.filter((change) => !isPast(change)),
		older: [...trace.older, ...past.flatMap(({ lines }) => lines)].sort((a, b) => a.startLine - b.startLine),
	};
};

export function createHistory(repo: LocatedRepo, reader: WhyReader): CodeHistory {
	const key = repositoryKey(repo);
	const files = new Map<string, FileRecord>();
	const changes = new Map<string, ChangeRecord>();
	const traces = new Map<string, KnownTrace>();
	const jobs = new Map<string, Promise<unknown>>();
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
	const once = <T,>(name: string, work: () => Promise<T>): Promise<T> => {
		const running = jobs.get(name) ?? recalled.then(work).finally(() => jobs.delete(name));
		jobs.set(name, running);
		return running as Promise<T>;
	};

	const why = (commit: WhyCommit, path: string): WhyChange => {
		const known = changes.get(commit.sha);
		const ready = told.get(`${commit.sha}:${path}`);
		if (ready && ready.known === known) return ready.change;
		const change = whyChange(commit, known, path);
		told.set(`${commit.sha}:${path}`, { known, change });
		return change;
	};

	/** Tells changes to a file by what it was called when they were made. */
	const teller = (record: FileRecord) => { const calls = callsIn(record); return (commit: WhyCommit) => why(commit, calls.get(commit.sha)!); };

	const fileRow = (path: string): HistoryRow => ["file", path, { sha: repo.sha, ...files.get(path)! }];
	const learn = (name: string, found: ChangeRecord) => changes.set(name, { ...changes.get(name), ...found });
	const changeRow = (name: string): HistoryRow => ["change", name, changes.get(name)!];

	/** A page of the changes to a file under one of its names. */
	const pageOf = (path: string, from: string, page = 1, known: readonly WhyCommit[] = []) => once(`commits:${path}@${from} ${page}`, () => reader.commits(path, from, { page, known }));
	const readLatest = async (path: string) => {
		if (files.has(path)) return;
		const { commits, pages } = await pageOf(path, repo.sha);
		if (!files.has(path)) files.set(path, { names: [{ path, from: repo.sha, commits, read: 1, pages }] });
	};
	/** Adds to what is known about one of the names by now. More of it can have been read while an answer was on its way. */
	const learnName = (path: string, at: number, add: (name: NameRecord) => NameRecord) => {
		const { names, ...record } = files.get(path)!;
		files.set(path, { ...record, names: names.map((name, index) => index === at ? add(name) : name) });
	};
	const readPages = async (path: string, at: number, pages: readonly number[]) => {
		const { path: name, from, commits } = files.get(path)!.names[at]!;
		const found = await Promise.all(pages.map((page) => pageOf(name, from, page, commits)));
		learnName(path, at, (known) => found.reduce<NameRecord>((sum, answer, place) => withPage(sum, pages[place]!, answer), known));
	};
	/** Finds the change that gave a file the earliest of its names that is known. It is on the last page, and where the forge does not say which one that is, at the end of a walk unless the forge can look for it by itself. */
	const readStart = async (path: string) => {
		for (let turn = 0; turn < PAGES_AT_ONCE; turn += 1) {
			const { names } = files.get(path)!;
			const at = names.length - 1;
			const { path: name, from, commits, read, pages } = names[at]!;
			if (read >= pages || startOf(names[at]!)) return;
			const start = turn || !reader.first ? null : await once(`start:${name}@${from}`, () => reader.first!(name, from, { known: commits }));
			if (start) learnName(path, at, (known) => joined({ ...known, start }));
			else await readPages(path, at, [pages]);
		}
	};
	/** Looks for what a file was called before the earliest name that is known, and reads the latest changes under that one. Resolves with the number of questions it took. */
	const readName = (path: string) => once(`name:${path}`, async () => {
		const known = files.get(path)!;
		const start = firstOf(known);
		if (!start?.parent || isSettled(known)) return 0;
		const before = await reader.nameBefore(known.names.at(-1)!.path, start.sha);
		const found = before === null ? null : await pageOf(before, start.parent);
		// More can have been read about the later names in the meantime.
		const { names } = files.get(path)!;
		files.set(path, before !== null && found?.commits.length ? { names: [...names, { path: before, from: start.parent, commits: found.commits, read: 1, pages: found.pages }] } : { names, isWhole: true });
		return found ? 2 : 1;
	});
	/** Reads on where the first gap is: at most so many pages under that name, or else the name before the earliest. Resolves with the number of questions it took. */
	const readOn = (path: string, most: number) => once(`on:${path}`, async () => {
		const { names } = files.get(path)!;
		const at = names.findIndex(({ read, pages }) => read < pages);
		if (at < 0) return readName(path);
		const { read, pages, oldest } = names[at]!;
		const next = Array.from({ length: Math.min(most, pages - read - (oldest ? 1 : 0)) }, (_, index) => read + 1 + index);
		await readPages(path, at, next);
		return next.length;
	});
	/** Goes back to the change that a file came with, name by name. */
	const goToFirst = async (path: string) => {
		for (let round = 0; round <= NAMES_AT_ONCE; round += 1) {
			await readStart(path);
			if (round === NAMES_AT_ONCE || !await readName(path)) return;
		}
	};
	/** The commits that a trace is about, newest first. */
	const traced = (path: string, { changes: wrote, came }: LineTrace) => { const names = new Set([came, ...wrote].map((change) => change?.commit)); return unbroken(files.get(path)!).filter(({ sha }) => names.has(sha)); };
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
	/** Ends what was read about a file: asks for the requests behind it, keeps it and shows it. */
	const show = async (path: string) => {
		const record = files.get(path)!;
		const first = firstOf(record);
		await askBriefly([...new Set([...(first ? [first] : []), ...unbroken(record)])]);
		changed(fileRow(path));
	};

	const recalled = loadHistory(key).then((rows) => {
		for (const [kind, name, value] of rows) {
			if (kind === "change") changes.set(name, value as ChangeRecord);
			// A row without names is from an earlier version of this page, and is read again.
			else { const { sha, names, ...record } = value as Partial<FileRecord> & { sha: string }; if (sha === repo.sha && names) files.set(name, { ...record, names }); }
		}
		hasRecords = [...changes.values()].some(({ sessions }) => sessions?.length);
	}).catch(() => { /* Nothing was kept, or nothing can be. */ }).then(() => { isRecalled = true; changed(); });

	const nameOf = ({ kind, number, to }: RepoChange) => kind === "commit" ? to : `pull:${number}`;
	const readFile = (path: string, { toFirst = false } = {}) => once(`file:${path}${toFirst ? " to the first" : ""}`, async () => {
		const known = files.get(path);
		await readLatest(path);
		// The rest is worth showing without it, and it can be asked for again.
		if (toFirst) await goToFirst(path).catch(() => undefined);
		if (files.get(path) !== known) await show(path);
	});

	return {
		forge: reader.forge,
		...(reader.hourly === undefined ? {} : { hourly: reader.hourly }),
		recalled,
		isRecalled: () => isRecalled,
		subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
		version: () => version,

		file: (path) => view(`file:${path}`, () => {
			const record = files.get(path);
			if (!record) return undefined;
			const { names } = record;
			const tell = teller(record);
			const first = firstOf(record);
			const known = unbroken(record);
			const later = known.filter((commit) => isPlain(commit) && commit.sha !== first?.sha);
			const told = tellOnce([...later, ...(first ? [first] : [])].map(tell));
			return {
				first: first ? told.pop()! : null,
				mayBeOlder: first !== undefined && !isSettled(record),
				...(names.length > 1 ? { renamed: tell(startOf(names[0]!)!) } : {}),
				since: told,
				times: later.length,
				unread: names.reduce((sum, { read, pages, oldest }) => sum + pages - read - (oldest ? 1 : 0), 0),
				unasked: hasRecords ? unasked(known).length : 0,
			};
		}),
		readFile,
		readOlder: (path) => once(`older:${path}`, async () => {
			if (files.get(path)?.names.some(({ read, pages }) => read < pages) && await readOn(path, 1)) await show(path);
		}),
		readFirst: (path) => once(`first:${path}`, async () => {
			const known = files.get(path);
			if (!known) return;
			// What it found on the way is kept, whatever stopped it.
			try { await goToFirst(path); } finally { if (files.get(path) !== known) await show(path); }
		}),
		readRequests: (path) => once(`requests:${path}`, async () => { const record = files.get(path); if (record) await ask(unbroken(record)); }),

		lines: (path, { startLine, endLine }) => view(`lines:${path}#${startLine}-${endLine}`, () => {
			const trace = traces.get(`${path}#${startLine}-${endLine}`);
			const record = files.get(path);
			if (!trace || !record) return undefined;
			const known = pastMoves(trace, record);
			const { name, changes: wrote, came, older, unsure } = known;
			const told = tellApart(traced(path, known).map(teller(record))).map((one): LineChange => {
				const own = wrote.find(({ commit }) => commit === one.change.commit.sha);
				return { ...one, lines: own?.lines ?? [], began: (own ?? came)?.began ?? false };
			});
			const at = came ? told.findIndex(({ change }) => change.commit.sha === came.commit) : told.length;
			return { ...(name === undefined ? {} : { name }), ...(came === undefined ? {} : { first: told[at] ?? null }), since: told.slice(0, at), before: told.slice(at + 1), older, unsure };
		}),
		async readLines(path, lines, text, { toFirst = false, signal } = {}) {
			const name = `${path}#${lines.startLine}-${lines.endLine}`;
			await readFile(path);
			const latest = files.get(path)!;
			const declaration = declaredAt(path, text, lines);
			const versions = new Map<string, Promise<string | null>>();
			const look = async (record: FileRecord): Promise<KnownTrace> => {
				const [commits, calls] = [unbroken(record), callsIn(record)];
				const read = (sha: string) => {
					const called = calls.get(sha) ?? path;
					const at = `${sha}:${called}`;
					if (!versions.has(at)) versions.set(at, reader.text(called, sha, signal));
					return versions.get(at)!;
				};
				return { ...await traceLines({ text, range: lines, declaration, commits, read, most: reader.versions, ...(signal ? { signal } : {}) }), ...(declaration ? { name: declaration.name } : {}), among: commits.length };
			};
			const before = traces.get(name);
			let trace = before;
			let failure: unknown;
			for (let left = QUESTIONS_AT_ONCE; ;) {
				const record = files.get(path)!;
				// What was older than all the changes that were read is looked for again once there are more of them.
				if (!trace || (trace.among < unbroken(record).length && isOlder(pastMoves(trace, record)))) trace = await look(record);
				if (left < FOR_A_NAME || !(cameWithFile(trace, record) || (toFirst && isOlder(trace)))) break;
				try {
					const asked = await readOn(path, left);
					if (!asked) break;
					left -= asked;
				} catch (error) { failure = error; break; }
			}
			const [record, { came }] = [files.get(path)!, trace];
			if (trace !== before || record !== latest) {
				// What was asked for behind the change it came with matters most.
				const [first, wrote] = [firstOf(record), traced(path, trace).sort((a, b) => Number(b.sha === came?.commit) - Number(a.sha === came?.commit))];
				await askBriefly([...new Set([...wrote, ...(first ? [first] : [])])]);
				traces.set(name, trace);
				changed(...(record !== latest ? [fileRow(path)] : []));
			}
			// What was found is on the page. Whoever asked for more hears why there is none.
			if (toFirst && failure) throw failure;
		},

		pullNamedBy: ({ message }) => repo.kind === "github" ? readMessage(message).pull : null,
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
