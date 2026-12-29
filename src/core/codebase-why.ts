/** `keating codebase why`: why a file, or a function or some lines in it, are the way they are, as far as anyone wrote it down. */
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  analyseFile, asShown, checkpointIds, declaredAt, ENTIRE_SETTINGS, forgeLink, isTold, readMessage, readSessions, recordsHome, tellApart, tellOnce, traceLines, whatWasSaid, whyChange,
  type AskedSession, type Declared, type HistoryCommit, type IndexedSymbol, type LineRange, type RepoPlace, type StorySourceKind, type ToldChange,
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

export interface AnsweredChange {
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
  /** Someone wrote down why, as far as Keating can tell from the words. */
  hasReason: boolean;
  /** Nobody wrote more than a title. */
  isBare: boolean;
  /** Who said what, in their own words, with "…" where a sentence was cut: what was asked for first, then the commit message. */
  said: Array<{ label: string; kind: StorySourceKind; source: string; by: string | null; date: string | null; quotes: string[] }>;
  /** What was thought of and not done. */
  turnedDown: string[];
  /** What the change itself suggests, where nobody says why. */
  guess: string | null;
  /** Title of the earlier change that tells the request behind both. */
  askedWith: string | null;
  /** Commits that the same request also led to. */
  also: string[];
  /** The pull request it came with and the issues it settles, where more may be written. */
  links: Array<{ kind: "pull" | "issue"; number: string; url: string }>;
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
async function readRequests(repository: GitRepository, commits: readonly HistoryCommit[]): Promise<{ sessions: AskedSession[]; missing: MissingRecord[] }> {
  const named = new Map(commits.map((commit) => [commit, checkpointIds(commit.message)] as const).filter(([, ids]) => ids.length));
  if (!named.size) return { sessions: [], missing: [] };
  const records = await openRecords(repository);
  const held = await records.held([...named.values()].flat());
  const sessions = await readSessions([...named].flatMap(([commit, ids]) => ids.some((id) => held.has(id))
    ? [{ ...commit, message: ids.reduce((message, id) => held.has(id) ? message : message.replaceAll(id, ""), commit.message) }] : []), records.read, { limit: held.size });
  const missing = [...named].flatMap(([{ sha }, ids]) => ids.some((id) => held.has(id)) ? [] : [{ id: ids[0]!, commit: sha, fetch: fetchCommand(repository, ids[0]!) }]);
  return { sessions, missing };
}

/** Finds out why a place in the code is the way it is. `place` is a path, and may end in `:35`, `:35-48` or the name of something in it. */
export async function whyHere(cwd: string, place: string): Promise<WhyAnswer> {
  const { file, part } = readPlace(cwd, place);
  const repository = await openRepository(dirname(file)).catch((error: Error) => { throw /not a git repository/i.test(error.message) ? new Error(`${place} is not in a git repository, so there is no history to read.`) : error; });
  const { head, home, prefix } = repository;
  const path = `${prefix}${basename(file)}`;
  const isKnown = head !== null && Boolean((await repository.run(["ls-files", "--", path])).trim());
  if (!isKnown) throw new Error(`${path} is not committed yet, so git cannot say why it is there.`);
  const text = readFileSync(file, "utf8");
  const size = countLines(text);
  const asked = typeof part === "string" ? linesOf(path, text, part) : part;
  if (asked && asked.startLine > size) throw new Error(`${path} has only ${size} lines.`);
  const lines = asked && { ...asked, endLine: Math.min(asked.endLine, size) };
  const declared = lines ? declaredAt(path, text, lines) : undefined;

  const link = home && ((at?: RepoPlace) => forgeLink({ kind: home.forge, owner: home.owner, name: home.repo, id: home.id, host: home.host }, at) ?? null);
  // A commit that was not pushed has no page yet.
  const kept = new Set(link ? (await repository.run(["rev-list", "HEAD", "--not", "--remotes"])).split("\n") : []);
  const commitUrl = (sha: string) => link && !kept.has(sha) ? link({ commit: sha }) : null;

  const { commits, wrote, cameWith = null, renamed } = lines ? await behindLines(repository, path, lines, declared, commitUrl) : await behindFile(repository, path, commitUrl);
  const { sessions, missing } = await readRequests(repository, commits);
  const changes = commits.map((commit) => whyChange(commit, { sessions }, wrote.get(commit.sha)?.path ?? path));
  const told: ToldChange[] = lines ? tellApart(changes) : tellOnce(changes).map((change) => ({ change }));
  return {
    path, lines: asked, declares: declared ? { name: fullName(declared), cameWith } : null, commit: head!, repository: link && link(),
    // Only GitHub numbers its pull requests and issues in commit messages the way they are read here.
    changes: told.map((one) => answered(one, wrote.get(one.change.commit.sha), lines !== null, home?.forge === "github" ? link!() : null)),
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
  const { commit, title, path, turnedDown, reasons, also, isBare } = change;
  const { pull, closes } = readMessage(commit.message);
  return {
    commit: commit.sha, title, author: commit.author, date: commit.date, url: commit.url ?? null, path: path!,
    lines: hasLines ? wrote?.lines ?? [] : null, isFirst: wrote?.isFirst ?? false, hasReason: isTold(change), isBare,
    said: whatWasSaid(change).map(({ label, quotes, source }) => ({ label, kind: source.kind, source: source.title, by: source.by, date: source.date, quotes: quotes.map(asShown) })),
    turnedDown: turnedDown.map(asShown), guess: reasons.find(({ basis }) => basis === "inferred")?.text ?? null,
    askedWith: askedWith ?? null, also: also.map(({ sha }) => sha),
    links: gitHub ? [...(pull ? [{ kind: "pull" as const, number: pull, url: `${gitHub}/pull/${pull}` }] : []), ...closes.map((number) => ({ kind: "issue" as const, number, url: `${gitHub}/issues/${number}` }))] : [],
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

/** `path` is what the file is called now, for a change that tells where something began: the file can have had another name then. */
function tellChange({ commit, title, author, date, path: then, lines, isBare, hasReason, said, turnedDown, guess, askedWith, also, links }: AnsweredChange, { width, strong }: Telling, path = then): string {
  const wrapped = (text: string) => setIn(text, "  ", width);
  const quoted = (label: string, quotes: readonly string[]) => [`  ${label}:`, ...quotes.flatMap((quote) => setIn(quote, "    ", width))];
  return [
    ...setIn(title, "", width).map(strong),
    ...wrapped(`${seven(commit)}, ${author}, ${day(date)}${lines?.length ? `, ${spans(lines)}` : ""}`),
    ...(then !== path ? wrapped(`The file was called ${then} then.`) : []),
    // A request has no name on it: the record does not say who typed it, only to whom.
    ...said.flatMap(({ label, kind, source, date: on, quotes }) => quoted(kind === "session" ? `${label} (${source.replace(/^Asked of /, "")}${on ? `, ${day(on)}` : ""})` : label, quotes)),
    ...(turnedDown.length ? quoted("What was turned down", turnedDown) : []),
    ...(askedWith ? wrapped(`It was made for the same request as "${askedWith}", which is told with that change.`) : []),
    ...(also.length ? wrapped(`The same request also led to ${also.map(seven).join(", ")}.`) : []),
    ...(askedWith || hasReason || said.length ? [] : wrapped(isBare ? "The commit says no more than that." : "Keating found no reason in what was written.")),
    ...(guess ? wrapped(`Keating's guess: ${guess}`) : []),
    ...links.map(({ kind, number, url }) => `  ${kind === "pull" ? "Pull request" : "Issue"} ${number}: ${url}`),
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
  if (missingRecords.length) {
    const commands = [...new Set(missingRecords.flatMap(({ fetch }) => fetch ?? []))].slice(0, 3);
    parts.push([
      ...setIn(`${counted(missingRecords.length, "change")} ${missingRecords.length === 1 ? "names" : "name"} a recorded session that is not on this computer.${commands.length ? " If the project shares its records, this brings the latest here:" : ""}`, "", width),
      ...commands.map((command) => `  ${command}`),
    ].join("\n"));
  }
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
