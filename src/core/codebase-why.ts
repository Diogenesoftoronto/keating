/** `keating codebase why`: why a file, or a function or some lines in it, are the way they are, as far as anyone wrote it down. `keating codebase diff` hears from here why a change was made. */
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  analyseFile, asShown, changeName, checkpointIds, createWhyReader, declaredAt, ENTIRE_SETTINGS, FORGES, forgeLink, headingOf, isForge, isSilent, isTold, readEvidence, readMessage, readSessions, recordsHome, shortNumber, silenceOf, tellApart,
  tellOnce, titleOf, traceLines, whatWasSaid, whyChange, whyReview,
  type AskedSession, type Declared, type HistoryCommit, type IndexedSymbol, type LineRange, type LocatedRepo, type RepoChange, type RepoIdentity, type RepoPlace, type SaidOptions, type StorySourceKind, type ToldChange, type WhyChange,
  type WhyReaderOptions,
} from "../../shared/codebase/index.js";
import { blameLines, changesTo, openRecords, openRepository, readCommits, type BlamedChange, type GitRepository } from "./codebase-git.js";
import { color } from "./theme.js";

/** Why a place in the code is the way it is. `--json` prints it as it stands. */
export interface WhyAnswer {
  /** From the root of the repository. */
  path: string;
  /** Null when the whole file was asked about. */
  lines: LineRange | null;
  /** What the lines declare, when they are a function, a class or the like, and the commit it came with. That is null where it could not be told, as for one that is not committed yet. */
  declares: { name: string; cameWith: string | null } | null;
  /** The commit that is checked out. */
  commit: string;
  /** The address of the repository on its forge, when it is on one Keating knows. */
  repository: string | null;
  /** The changes that wrote the lines and the one that a function came with, or all changes to the file. Newest first. */
  changes: AnsweredChange[];
  /** The change that gave the file the name it has now. Null where it always had it, or where only a part of it was asked about. */
  renamed: Pick<AnsweredChange, "commit" | "title" | "date"> | null;
  /** Lines nobody has committed yet. */
  uncommitted: LineRange[];
  /** Recorded sessions that these changes name and that are not on this computer. */
  missingRecords: MissingRecord[];
}

/** Why one change was made, as far as anyone wrote it down. */
export interface ToldReason {
  /** Someone wrote down why, as far as Keating can tell from the words. */
  hasReason: boolean;
  /** Nobody wrote more than a title. */
  isBare: boolean;
  /** Who said what, in the order they are heard. */
  said: ToldWords[];
  /** What was thought of and not done. */
  turnedDown: string[];
  /** What the change itself suggests, where nobody says why. */
  guess: string | null;
  /** The pull request it came with and the issues it settles, where more may be written. */
  links: Array<{ label: string; kind: "pull" | "issue"; number: string; url: string }>;
}

export interface ToldWords {
  /** Whose words they are: "The commit message says". */
  label: string;
  /** What they are from, by its kind and what names it there: `commit:<sha>`, `pull:14`, `issue:12`, `session:<id>`. */
  id: string;
  kind: StorySourceKind;
  /** Its title. */
  source: string;
  by: string | null;
  date: string | null;
  /** Its page; null when it has none. */
  url: string | null;
  /** Word for word, with "…" where a sentence was cut. */
  quotes: string[];
}

export interface AnsweredChange extends ToldReason {
  commit: string;
  title: string;
  author: string;
  /** ISO-8601. */
  date: string;
  /** Its page on the forge; null when it was not pushed. */
  url: string | null;
  /** What the file was called after it. */
  path: string;
  /** The lines it wrote, of which none may be left; null when the whole file was asked about. */
  lines: LineRange[] | null;
  /** The file came with it. */
  isFirst: boolean;
  /** Title of the earlier change that tells the request behind both. */
  askedWith: string | null;
  /** Commits that the same request also led to. */
  also: string[];
}

/** Why the change was made that `keating codebase diff` is about: the problem first. `--json` prints it as it stands. */
export interface ChangeReason extends ToldReason {
  title: string;
  /** Null for a pull request, which can have many commits. */
  commit: string | null;
  /** What there is to say where nobody's words can be shown. Null where they can. */
  silence: string | null;
  /** Recorded sessions that it names and that are not on this computer. */
  missingRecords: MissingRecord[];
}

export interface MissingRecord {
  id: string;
  commit: string;
  /** Brings it here if the project shares it. Null when there is nowhere to fetch from. */
  fetch: string | null;
}

/** Reads `src/queue.ts`, `src/queue.ts:35`, `src/queue.ts:35-48` or `src/queue.ts:retry`. A file whose own name ends like that is found by its name. */
function readPlace(cwd: string, place: string): { file: string; part: LineRange | string | null } {
  const isThere = (path: string) => statSync(resolve(cwd, path), { throwIfNoEntry: false });
  const [, path = place, name = null] = isThere(place) ? [] : /^(.+?):([^/\\]+)$/.exec(place) ?? [];
  const found = isThere(path);
  if (!found) throw new Error(`There is no file ${path} here.`);
  if (found.isDirectory()) throw new Error(`${path} is a folder. Name a file in it.`);
  const [, start, end = start] = /^(\d{1,9})(?:-(\d{1,9}))?$/.exec(name ?? "") ?? [];
  if (start === undefined) return { file: resolve(cwd, path), part: name };
  const lines = { startLine: Number(start), endLine: Number(end) };
  if (lines.startLine < 1 || lines.endLine < lines.startLine) throw new Error(`Lines are counted from 1, and the first comes before the last: ${path}:35-48.`);
  return { file: resolve(cwd, path), part: lines };
}

const countLines = (text: string) => text ? text.replace(/\n$/, "").split("\n").length : 0;
const listed = (names: readonly string[]) => new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);
/** What to call a declaration, so that it is not taken for another one of that name. */
const fullName = ({ name, parent }: Pick<IndexedSymbol, "name" | "parent">) => parent ? `${parent}.${name}` : name;

/** The lines of what a file declares as `retry` or `Queue.retry`. */
function linesOf(path: string, text: string, asked: string): LineRange {
  const { symbols } = analyseFile(path, text);
  const name = asked.replace(/::|#/g, ".");
  const named = symbols.filter((symbol) => symbol.name === name || fullName(symbol) === name);
  // A function outside of every class has no longer name to be asked for by.
  const outside = named.filter(({ parent }) => !parent);
  const found = outside.length ? outside : named;
  const names = [...new Set((found.length ? found : symbols.filter(({ parent }) => !parent)).map(fullName))];
  if (!names.length) throw new Error(`Keating finds nothing declared in ${path}. Ask about its lines: ${path}:3-9.`);
  if (!found.length) throw new Error(`${path} declares no ${asked}. It has ${listed(names.length > 8 ? [...names.slice(0, 7), `${names.length - 7} more`] : names)}.`);
  if (names.length > 1) throw new Error(`${path} declares ${asked} more than once. Ask for ${new Intl.ListFormat("en-GB", { type: "disjunction" }).format(names)}.`);
  // Several with one name are the ways to call it, and the longest is the code.
  const { line, endLine } = found.reduce((longest, symbol) => symbol.endLine - symbol.line > longest.endLine - longest.line ? symbol : longest);
  return { startLine: line, endLine };
}

/** Where a record can be fetched from, and how: a session of its own ref is a small download, and the whole branch may not be. */
function fetchCommand(repository: GitRepository, id: string): string | null {
  let settings = "";
  try { settings = readFileSync(join(repository.root, ENTIRE_SETTINGS), "utf8"); } catch { /* It keeps its records with the code. */ }
  const apart = recordsHome(settings);
  const from = apart ? `https://${apart.provider}.com/${apart.owner}/${apart.repo}.git` : repository.remote;
  if (!from) return null;
  const ref = id.length === 12 ? "entire/checkpoints/v1" : `refs/entire/checkpoints/${id.slice(-2)}/${id}`;
  return `git fetch ${from} ${ref}:${id.length === 12 ? `refs/remotes/${apart ? "records" : from}/${ref}` : ref}`;
}

/** Reads what was asked for behind some commits, as far as the records are on this computer. */
export async function readRequests(repository: GitRepository, commits: readonly HistoryCommit[]): Promise<{ sessions: AskedSession[]; missing: MissingRecord[] }> {
  const named = new Map(commits.map((commit) => [commit, checkpointIds(commit.message)] as const).filter(([, ids]) => ids.length));
  if (!named.size) return { sessions: [], missing: [] };
  const records = await openRecords(repository);
  const held = await records.held([...named.values()].flat());
  const sessions = await readSessions([...named].flatMap(([commit, ids]) => ids.some((id) => held.has(id))
    ? [{ ...commit, message: ids.reduce((message, id) => held.has(id) ? message : message.replaceAll(id, ""), commit.message) }] : []), records.read, { limit: held.size });
  const missing = [...named].flatMap(([{ sha }, ids]) => ids.some((id) => held.has(id)) ? [] : [{ id: ids[0]!, commit: sha, fetch: fetchCommand(repository, ids[0]!) }]);
  return { sessions, missing };
}

/** The addresses of commits up to `tip` on the forge the repository is on, and the start of all of them where that is GitHub. */
export async function addressesIn({ home, run }: GitRepository, tip: string) {
  const link = home && ((at?: RepoPlace) => forgeLink({ kind: home.forge, owner: home.owner, name: home.repo, id: home.id, host: home.host }, at) ?? null);
  // A commit that was not pushed has no page yet.
  const kept = new Set(link ? (await run(["rev-list", tip, "--not", "--remotes"])).split("\n") : []);
  return { repository: link && link(), gitHub: home?.forge === "github" ? link!() : null, commitUrl: (sha: string) => link && !kept.has(sha) ? link({ commit: sha }) : null };
}

/** Finds out why a place in the code is the way it is. `place` is a path, and may end in `:35`, `:35-48` or the name of something in it. */
export async function whyHere(cwd: string, place: string): Promise<WhyAnswer> {
  const { file, part } = readPlace(cwd, place);
  const repository = await openRepository(dirname(file)).catch((error: Error) => { throw /not a git repository/i.test(error.message) ? new Error(`${place} is not in a git repository, so there is no history to read.`) : error; });
  const { head, prefix } = repository;
  const path = `${prefix}${basename(file)}`;
  const isKnown = head !== null && Boolean((await repository.run(["ls-files", "--", path])).trim());
  if (!isKnown) throw new Error(`${path} is not committed yet, so git cannot say why it is there.`);
  const text = readFileSync(file, "utf8");
  const size = countLines(text);
  const asked = typeof part === "string" ? linesOf(path, text, part) : part;
  if (asked && asked.startLine > size) throw new Error(`${path} has only ${size} lines.`);
  const lines = asked && { ...asked, endLine: Math.min(asked.endLine, size) };
  const declared = lines ? declaredAt(path, text, lines) : undefined;

  const { repository: address, gitHub, commitUrl } = await addressesIn(repository, "HEAD");
  const { commits, wrote, cameWith = null, renamed } = lines ? await behindLines(repository, path, lines, declared, commitUrl) : await behindFile(repository, path, commitUrl);
  const { sessions, missing } = await readRequests(repository, commits);
  const changes = commits.map((commit) => whyChange(commit, { sessions }, wrote.get(commit.sha)?.path ?? path));
  const told: ToldChange[] = lines ? tellApart(changes) : tellOnce(changes).map((change) => ({ change }));
  return {
    path, lines: asked, declares: declared ? { name: fullName(declared), cameWith } : null, commit: head!, repository: address,
    changes: told.map((one) => answered(one, wrote.get(one.change.commit.sha), lines !== null, gitHub)),
    renamed: renamed ? { commit: renamed.sha, title: readMessage(renamed.message).title, date: renamed.date } : null,
    uncommitted: wrote.get(null)?.lines ?? [], missingRecords: missing,
  };
}

interface Behind {
  /** Newest first, without merges. */
  commits: HistoryCommit[];
  wrote: Map<string | null, BlamedChange>;
  /** The one among them that a declaration came with. */
  cameWith?: string | null;
  /** The one that gave the file its present name. */
  renamed?: HistoryCommit | undefined;
}

async function behindLines(repository: GitRepository, path: string, lines: LineRange, declared: Declared | undefined, commitUrl: (sha: string) => string | null): Promise<Behind> {
  const [blamed, { came, order }] = await Promise.all([blameLines(repository, path, lines), declared ? beginningOf(repository, path, declared) : { came: null, order: [] as string[] }]);
  const wrote = new Map(blamed.map((change) => [change.commit, change]));
  if (came && !wrote.has(came.commit)) wrote.set(came.commit, came);
  const commits = await readCommits(repository, [...wrote.keys()].filter((sha) => sha !== null), commitUrl);
  return { commits: commits.sort((a, b) => order.indexOf(a.sha) - order.indexOf(b.sha) || Date.parse(b.date) - Date.parse(a.date)), wrote, cameWith: came?.commit ?? null };
}

/** The commit that a declaration came with, whatever the file was called then, and all the changes to the file in their order. */
async function beginningOf(repository: GitRepository, path: string, declared: Declared): Promise<{ came: (BlamedChange & { commit: string }) | null; order: string[] }> {
  const changes = await changesTo(repository, path);
  const names = new Map(changes.flatMap(({ sha, files }) => { const { path: then = path, previousPath: before = then } = files?.[0] ?? {}; return [[sha, then], [`${sha}^`, before]] as const; }));
  const read = (commit: string) => repository.run(["cat-file", "blob", `${commit}:${names.get(commit) ?? path}`]).catch(() => null);
  const order = changes.map(({ sha }) => sha);
  const text = await read(repository.head!);
  // It can have been written since the last commit.
  if (text === null || !declared.isIn(text)) return { came: null, order };
  const { came } = await traceLines({ text, range: null, declaration: declared, read, commits: changes.map(({ sha, parents }) => ({ sha, parent: parents ? `${sha}^` : null, parents })) });
  return { came: came ? { commit: came.commit, lines: [], path: names.get(came.commit)!, isFirst: came.began ?? false } : null, order };
}

async function behindFile(repository: GitRepository, path: string, commitUrl: (sha: string) => string | null): Promise<Behind> {
  const all = (await changesTo(repository, path, commitUrl)).filter(({ parents }) => parents < 2);
  const first = all.at(-1);
  const wrote = new Map(all.map(({ sha, files }) => [sha, { commit: sha, lines: [], path: files?.[0]?.path ?? path, isFirst: sha === first?.sha }]));
  // The rest of what a commit changed was not read, and nothing may be guessed from a part of it. For the first one it is worth reading.
  const commits = all.map(({ files: _, ...commit }) => commit);
  return { commits: [...commits.slice(0, -1), ...first ? await readCommits(repository, [first.sha], commitUrl) : []], wrote, renamed: all.find(({ files }) => files?.[0]?.previousPath) };
}

function answered({ change, askedWith }: ToldChange, wrote: BlamedChange | undefined, hasLines: boolean, gitHub: string | null): AnsweredChange {
  const { commit, title, path, also } = change;
  return {
    commit: commit.sha, title, author: commit.author, date: commit.date, url: commit.url ?? null, path: path!, lines: hasLines ? wrote?.lines ?? [] : null, isFirst: wrote?.isFirst ?? false,
    ...toldReason(change, linksIn(commit.message, gitHub)), askedWith: askedWith ?? null, also: also.map(({ sha }) => sha),
  };
}

function toldReason(change: WhyChange, links: ToldReason["links"], options?: SaidOptions): ToldReason {
  const { turnedDown, reasons, isBare } = change;
  return {
    hasReason: isTold(change), isBare,
    said: whatWasSaid(change, options).map(({ label, quotes, source: { id, kind, title, by, date, url } }) => ({ label, id, kind, source: title, by, date: date || null, url, quotes: quotes.map(asShown) })),
    turnedDown: turnedDown.map(asShown), guess: reasons.find(({ basis }) => basis === "inferred")?.text ?? null, links,
  };
}

type Linked = ToldReason["links"][number];
const linkTo = (forge: RepoIdentity["kind"], kind: Linked["kind"], number: number | string, url: string): Linked =>
  ({ label: capital(kind === "pull" ? changeName(forge, { pull: number }) : `issue ${shortNumber(number)}`), kind, number: String(number), url });

/** What a message names. Only GitHub numbers its pull requests and issues in the way they are read here. */
function linksIn(message: string, gitHub: string | null): Linked[] {
  const { pull, closes } = readMessage(message, gitHub?.replace(/^https:\/\//, ""));
  return gitHub ? [...(pull ? [linkTo("github", "pull", pull, `${gitHub}/pull/${pull}`)] : []), ...closes.map((number) => linkTo("github", "issue", number, `${gitHub}/issues/${number}`))] : [];
}

/** A merge that brings in more commits than this is about no single thing, and none of them speaks for it. */
const MOST_MERGED = 30;

/** Why a commit of the repository in a folder was made, in its own words and those of whoever asked for it. For a merge, the commits it brought in are heard as well. */
export async function whyCommitted(folder: string, commit: string): Promise<ChangeReason> {
  const repository = await openRepository(folder);
  const { gitHub, commitUrl } = await addressesIn(repository, commit);
  // The first commit has nothing before it, and git says so with an error.
  const since = (await repository.run(["rev-list", "--no-merges", `--max-count=${MOST_MERGED + 1}`, `${commit}^1..${commit}`]).catch(() => "")).split("\n").filter(Boolean);
  const read = await readCommits(repository, [...new Set([commit, ...(since.length > MOST_MERGED ? [] : since)])], commitUrl);
  const itself = read.find(({ sha }) => sha === commit)!;
  const { sessions, missing } = await readRequests(repository, read);
  const change = whyChange(itself, { sessions, commits: read.filter((one) => one !== itself) });
  return { title: headingOf(itself.message), commit, ...toldReason(change, linksIn(itself.message, gitHub), { problemFirst: true }), silence: isSilent(change) ? silenceOf(change) : null, missingRecords: missing };
}

/** Why a change on a forge was made. What its author wrote is known already. The rest takes two questions at most, and what is not answered is left out. */
export async function whyProposed(change: RepoChange, repo: LocatedRepo, options: WhyReaderOptions = {}): Promise<ChangeReason> {
  const { kind } = repo;
  const reader = createWhyReader(repo, options);
  const { sessions, discussion } = reader ? await readEvidence(change, reader) : {};
  const why = whyReview(change, { sessions, discussion });
  const proposal = isForge(kind) ? FORGES[kind].change : undefined;
  const talk = discussion && [discussion.pull, ...discussion.issues].flatMap((one) => one ? [linkTo(kind, one.kind, one.number, one.url)] : []);
  const links = [...(change.kind === "pull" ? [linkTo(kind, "pull", change.number!, change.url)] : []), ...talk ?? linksIn(why.commit.message, kind === "github" ? forgeLink(repo) ?? null : null)];
  return {
    title: titleOf(change), commit: change.kind === "commit" ? change.to : null, ...toldReason(why, links.filter(({ url }, at) => links.findIndex((one) => one.url === url) === at), { problemFirst: true, proposal }),
    silence: isSilent(why) ? silenceOf(why, { discussion, under: change, proposal }) : null, missingRecords: [],
  };
}

/* Telling it */

/** How the answer is laid out. */
export interface Telling {
  /** Columns to fit it in. */
  width: number;
  /** Shows every change, not only the latest few. */
  isWhole: boolean;
  /** Makes titles and headings stand out. */
  strong(text: string): string;
}

/** Changes with a reason, and changes without one, that are shown before the rest is asked for. */
const LATEST = 5;

const seven = (sha: string) => sha.slice(0, 7);
const day = (date: string) => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

function spans(ranges: readonly LineRange[]): string {
  const named = ranges.map(({ startLine, endLine }) => endLine > startLine ? `${startLine} to ${endLine}` : String(startLine));
  return `${ranges.length === 1 && ranges[0]!.startLine === ranges[0]!.endLine ? "line" : "lines"} ${new Intl.ListFormat("en-GB", { type: "conjunction" }).format(named)}`;
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Text in lines of at most `width` characters, each of them set in. Line breaks that only served someone's own width are undone. */
export function setIn(text: string, indent: string, width: number): string[] {
  const flowing = text.replace(/(?<=\S)[ \t]*\n(?!\s|[-*+•] |\d+[.)] |$)/g, " ");
  return flowing.split("\n").flatMap((paragraph) => {
    const lines = [""];
    for (const word of paragraph.trim().split(/\s+/)) {
      const line = lines.at(-1)!;
      if (line && indent.length + line.length + 1 + word.length > width) lines.push(word);
      else lines[lines.length - 1] = line ? `${line} ${word}` : word;
    }
    return lines.map((line) => line && `${indent}${line}`);
  });
}

/** Lines that fit, each set in by `indent`. */
type Wrap = (text: string, indent: string) => string[];

/** What some words are called, with who wrote them, when, and in which commit, unless that is the one the change is. */
export function nameWords({ label, id, kind, source, by, date }: ToldWords, commit: string | null): string {
  // A request has no name on it: the record does not say who typed it, only to whom.
  const about = [kind === "session" ? source.replace(/^Asked of /, "") : by, date && day(date), kind === "commit" && id !== `commit:${commit}` && `commit ${seven(id.slice(7))}`].filter(Boolean);
  return about.length ? `${label} (${about.join(", ")})` : label;
}

const quoted = (label: string, quotes: readonly string[], wrap: Wrap) => [...wrap(`${label}:`, "  "), ...quotes.flatMap((quote) => wrap(quote, "    "))];
const tellTurnedDown = ({ turnedDown }: ToldReason, wrap: Wrap) => turnedDown.length ? quoted("What was turned down", turnedDown, wrap) : [];
const tellGuess = ({ guess }: ToldReason, wrap: Wrap) => guess ? wrap(`Keating's guess: ${guess}`, "  ") : [];
const tellLinks = ({ links }: ToldReason) => links.map(({ label, url }) => `  ${label}: ${url}`);

/** Says that records are not here, and how to bring them, if the project shares them. A command stays in one line, so that it can be copied. */
function tellMissing(records: readonly MissingRecord[], who: string, wrap: Wrap, indent: string): string[] {
  const commands = [...new Set(records.flatMap(({ fetch }) => fetch ?? []))].slice(0, 3);
  return [
    ...wrap(`${who} a recorded session that is not on this computer.${commands.length ? ` If the project shares its records, this brings ${records.length > 1 ? "the latest" : "it"} here:` : ""}`, indent),
    ...commands.map((command) => `${indent}  ${command}`),
  ];
}

/** Why a change was made, for a terminal: the part that comes before what the change did. */
export function tellReason(reason: ChangeReason, wrap: Wrap): string[] {
  const { commit, said, silence, missingRecords } = reason;
  return [
    ...said.flatMap((words) => quoted(nameWords(words, commit), words.quotes, wrap)),
    ...tellTurnedDown(reason, wrap), ...(silence ? wrap(silence, "  ") : []), ...tellGuess(reason, wrap), ...tellLinks(reason),
    ...(missingRecords.length ? tellMissing(missingRecords, missingRecords.length > 1 ? `${missingRecords.length} of its commits name` : "It names", wrap, "  ") : []),
  ];
}

/** `path` is what the file is called now, for a change that tells where something began: the file can have had another name then. */
function tellChange(change: AnsweredChange, { width, strong }: Telling, path = change.path): string {
  const { commit, title, author, date, path: then, lines, isBare, hasReason, said, askedWith, also } = change;
  const wrap: Wrap = (text, indent) => setIn(text, indent, width);
  const wrapped = (text: string) => wrap(text, "  ");
  return [
    ...wrap(title, "").map(strong),
    ...wrapped(`${seven(commit)}, ${author}, ${day(date)}${lines?.length ? `, ${spans(lines)}` : ""}`),
    ...(then !== path ? wrapped(`The file was called ${then} then.`) : []),
    // Who made the change and when stands right above.
    ...said.flatMap((words) => quoted(words.kind === "commit" ? words.label : nameWords(words, commit), words.quotes, wrap)),
    ...tellTurnedDown(change, wrap),
    ...(askedWith ? wrapped(`It was made for the same request as "${askedWith}", which is told with that change.`) : []),
    ...(also.length ? wrapped(`The same request also led to ${also.map(seven).join(", ")}.`) : []),
    ...(askedWith || hasReason || said.length ? [] : wrapped(isBare ? "The commit says no more than that." : "Keating found no reason in what was written.")),
    ...tellGuess(change, wrap), ...tellLinks(change),
  ].join("\n");
}

/** Those that say why, as they are, and the others by their titles. */
function tellSome(changes: readonly AnsweredChange[], telling: Telling): string[] {
  const most = telling.isWhole ? Infinity : LATEST;
  const says = ({ hasReason, askedWith }: AnsweredChange) => hasReason || askedWith !== null;
  const told = changes.filter(says);
  const others = changes.filter((change) => !says(change));
  const hidden = Math.max(0, told.length - most) + Math.max(0, others.length - most);
  return [
    ...told.slice(0, most).map((change) => tellChange(change, telling)),
    ...(others.length ? [[
      `Keating found no reason in ${told.length ? `${others.length} of them` : "what was written about them"}:`,
      ...others.slice(0, most).flatMap(({ commit, title, date }) => setIn(`${seven(commit)}, ${day(date)}: ${title}`, "  ", telling.width)),
    ].join("\n")] : []),
    ...(hidden ? [`${counted(hidden, "older change")} ${hidden === 1 ? "is" : "are"} not shown. Add --all to see ${hidden === 1 ? "it" : "them"}.`] : []),
  ];
}

/** The answer in words, for a terminal. */
export function tellWhy({ path, lines, declares, changes, renamed, uncommitted, missingRecords }: WhyAnswer, { width = 80, isWhole = false, strong = (text) => text }: Partial<Telling> = {}): string {
  const telling = { width, isWhole, strong };
  const parts: string[] = [];
  if (lines) {
    const tell = (title: string, some: readonly AnsweredChange[]) => some.length ? [...title ? [strong(title)] : [], ...some.length > LATEST && !isWhole ? tellSome(some, telling) : some.map((change) => tellChange(change, telling))] : [];
    parts.push(strong(declares ? `${declares.name}, ${spans([lines])} of ${path}` : `${path}, ${spans([lines])}`));
    // A function is older than most of its lines, so it begins with the change that brought it.
    const at = changes.findIndex(({ commit }) => commit === declares?.cameWith);
    if (at < 0) parts.push(...tell("", changes));
    else parts.push(strong("Why it is here:"), tellChange({ ...changes[at]!, lines: null }, telling, path), ...tell("Why it changed since:", changes.slice(0, at)), ...tell("Some of its lines are older than that:", changes.slice(at + 1)));
    if (uncommitted.length) parts.push(`${capital(spans(uncommitted))} ${uncommitted.length === 1 && uncommitted[0]!.startLine === uncommitted[0]!.endLine ? "is" : "are"} not committed yet.`);
  } else {
    const first = changes.find(({ isFirst }) => isFirst);
    const since = changes.filter((change) => change !== first);
    // One that is told with its request is not in the list, and happened all the same.
    const times = changes.reduce((sum, { also }) => sum + also.length, since.length);
    const often = times === 1 ? "once" : `${times} times`;
    parts.push(strong(path), ...first ? [strong("Why it is here:"), tellChange(first, telling, path)] : [],
      ...renamed ? [setIn(`It got the name it has now on ${day(renamed.date)}: ${renamed.title}`, "", width).join("\n")] : [],
      since.length ? strong(`Why it changed since, ${often}:`) : times ? `It changed ${often} since, for the same request.` : "It has not changed since.", ...tellSome(since, telling));
  }
  if (missingRecords.length) parts.push(tellMissing(missingRecords, `${counted(missingRecords.length, "change")} ${missingRecords.length === 1 ? "names" : "name"}`, (text, indent) => setIn(text, indent, width), "").join("\n"));
  return parts.join("\n\n");
}

const HELP = `Usage: keating codebase why <file>[:<name>|:<line>[-<line>]] [--all] [--json]

Tells why a file, or a part of it, is the way it is, in the words of whoever asked for it or wrote it.

  src/queue.ts        Why the file is here, and why it changed since.
  src/queue.ts:retry  The same for a function, a class or anything else it declares.
                      Write Queue.retry where several have that name.
  src/queue.ts:35     Why line 35 is the way it is.
  src/queue.ts:35-48  The same for lines 35 to 48.

  --all   Show every change, not only the latest.
  --json  Print everything that was found as data.

It reads the history of the repository you are in with git, and asks no server. Where Entire recorded the sessions
behind a commit, you see what was asked for. Otherwise the words are those of the commit message.

The guide is docs/codebase-history.md.`;

export interface WhyTools extends Pick<Telling, "strong"> {
  say(line: string): void;
  /** Columns of the terminal. */
  width: number;
}

const inTerminal = (): WhyTools => ({
  say: console.log, width: process.stdout.columns || 80,
  strong: process.stdout.isTTY && !process.env.NO_COLOR ? (text) => `${color.bold}${text}${color.reset}` : (text) => text,
});

export async function codebaseWhyCommand(cwd: string, args: readonly string[], tools: Partial<WhyTools> = {}): Promise<void> {
  const { say, width, strong } = { ...inTerminal(), ...tools };
  if (args.includes("--help") || args.includes("-h")) return say(HELP);
  const [place, ...more] = args.filter((arg) => arg !== "--json" && arg !== "--all");
  const odd = args.find((arg) => arg.startsWith("-") && arg !== "--json" && arg !== "--all") ?? more[0];
  if (!place || odd) throw new Error(`${odd ? `why does not know what to do with ${odd}` : "why needs a file"}. Run keating codebase why --help.`);
  const answer = await whyHere(cwd, place);
  say(args.includes("--json") ? JSON.stringify(answer, null, 2) : tellWhy(answer, { width: Math.max(40, Math.min(width, 100)), isWhole: args.includes("--all"), strong }));
}
