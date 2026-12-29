/** The turning points: the few dozen changes that explain the code as it is today. */
import { compareText, shortHash } from "../hash.js";
import type { StoryMoment, StoryMomentKind, StoryQuote, StoryReason } from "../story-types.js";
import type { Change, Material } from "./changes.js";
import { codeShare } from "./cues.js";
import type { ChangelogEntry, ChangelogItem, DecisionRecord } from "./documents.js";
import { kindOfTitle, readMessage, shortTitle } from "./messages.js";
import type { Someone } from "./people.js";
import { reasonsBehind, strengthOf, wordsOf, type Note } from "./reasons.js";
import { findReleases, versionLabel, type ReleaseRecord } from "./releases.js";
import { decisionReasoning } from "./decisions.js";
import { isSameQuote, type Sources } from "./sources.js";
import { fitQuote, isWhole, plainLine, quoteAround, readability, readable, sentencesOf } from "./text.js";
import { counted, DAY, span } from "./words.js";

const MOST_MOMENTS = 40;
/** Reading every message closely takes time that a very long history does not need. */
const MOST_READ = 700;

/** A moment on its way, with what it is worth. */
interface Candidate {
  kind: StoryMomentKind;
  id: string;
  title: string;
  time: number;
  score: number;
  change: Change | null;
  problem: StoryQuote | null;
  reasons: StoryReason[];
  turnedDown: StoryQuote[];
  /** Ids of its sources, most telling first. */
  sources: string[];
  /** Whoever raised it, made it, took it in or talked about it. */
  people: Array<{ person: Someone; part: StoryMoment["people"][number]["part"] }>;
  /** The version, for a release. */
  label?: string;
}

export interface Written {
  changelogs: readonly ChangelogEntry[];
  decisions: readonly DecisionRecord[];
}

export interface FoundMoments {
  /** Oldest first. */
  moments: StoryMoment[];
  /** Everyone a moment names. */
  people: Set<Someone>;
  releases: ReleaseRecord[];
}

/** How much a change did to the code of today, from 0 to about 4. */
const effect = ({ share }: Change) => Math.min(4, 1.3 * Math.log2(1 + share * 100));

/** How much of what a change added is still in the code, from 0 to 1; null while it is too young for that to say anything. */
function leftOf({ files, added, time, undoneBy }: Change, now: number): number | null {
  if (added <= 0 || now - time < 60 * DAY) return null;
  return undoneBy && !undoneBy.undoneBy ? 0 : Math.min(1, [...files.values()].reduce((sum, lines) => sum + lines, 0) / added);
}

/** What can be seen of a change's weight before reading closely what was written about it. */
function glance(change: Change): number {
  const said = change.messages.reduce((sum, { read }) => sum + Math.min(600, read.body.length), 0);
  const discussion = change.discussion ? Math.log2(1 + change.discussion.comments + change.discussion.support) * 0.3 : 0;
  return effect(change) + Math.min(1.5, said / 400) + Math.min(2, discussion) + Math.min(1.2, change.echoes * 0.4) + (change.isBreaking ? 0.8 : 0) + (change.replaced > 0.4 ? 0.8 : 0);
}

export function buildMoments(material: Material, sources: Sources, bounds: ReadonlyArray<{ from: number; to: number }>, written: Written): FoundMoments {
  const { changes, history, index, issues, people } = material;
  const notes = notesByNumber(written.changelogs, sources);
  const releases = findReleases(material, written.changelogs);
  const versions = new Set(releases.map(({ label }) => label));
  const candidates: Candidate[] = [];
  const real = changes.filter((change) => !change.isRoutine);
  const records = new Map<Change, DecisionRecord[]>();
  for (const record of written.decisions) {
    const origin = changes.find(({ files }) => files.has(record.path));
    if (origin) { const list = records.get(origin); if (list) list.push(record); else records.set(origin, [record]); }
    const candidate = fromRecord(record, origin ?? null, material, sources);
    if (candidate) candidates.push(candidate);
  }

  const closest = real.map((change) => ({ change, worth: glance(change) })).sort((a, b) => b.worth - a.worth || a.change.time - b.change.time).slice(0, MOST_READ);
  for (const { change, worth } of closest) {
    // What a change that only adds a decision record has to say is in the record.
    if (records.has(change) && [...change.files.keys()].every((path) => records.get(change)!.some((record) => record.path === path) || /\.(?:md|rst|adoc|txt)$/i.test(path))) continue;
    const candidate = fromChange(change, worth, material, sources, notes);
    if (candidate) candidates.push(candidate);
  }
  // A version that was one large piece of work is told once, with what its notes say.
  for (const release of releases.filter(({ isMajor }) => isMajor)) {
    const candidate = fromRelease(release, releases, sources);
    if (!candidate) continue;
    const same = candidates.findIndex(({ kind, label }) => kind === "release" && label === release.label);
    if (same >= 0) candidates.splice(same, 1);
    candidates.push(candidate);
  }

  const wanted = Math.min(MOST_MOMENTS, Math.max(8, Math.round(Math.sqrt(real.length) * 0.9)));
  const chosen = choose(candidates, wanted - 1, bounds);
  const first = history.complete ? fromBeginning(changes, sources) : null;
  if (first && !chosen.some(({ change }) => change === first.change)) chosen.push(first);
  chosen.sort((a, b) => a.time - b.time || compareText(a.id, b.id));

  const named = new Set<Someone>();
  const usesNumbers = index.repo.owner !== null;
  const ids = new Set<string>();
  return {
    releases, people: named,
    moments: chosen.map((candidate): StoryMoment => {
      const { change, kind, title, time, problem, reasons, turnedDown } = candidate;
      let id = candidate.id;
      for (let count = 2; ids.has(id); count += 1) id = `${candidate.id}-${count}`;
      ids.add(id);
      const taking = candidate.people.slice(0, 8);
      for (const { person } of taking) named.add(person);
      return {
        id, kind, title: title.replaceAll("`", ""), date: new Date(time).toISOString(), problem, reasons, turnedDown,
        people: taking.map(({ person, part }) => ({ person: person.id, part })),
        modules: change ? modulesOf(change, index) : [],
        paths: change ? pathsOf(change, index) : [],
        change: !change ? null : change.pull && usesNumbers && /^\d{1,9}$/.test(change.pull) ? { pull: Number(change.pull) } : { commit: change.commit.sha },
        sources: [...new Set(candidate.sources)].slice(0, 12),
      };
    }),
  };

  /** Everyone who had a part in a change, those who raised it first. */
  function takingPart(change: Change, raised: readonly (string | null)[]): Candidate["people"] {
    const found: Candidate["people"] = [];
    const add = (person: Someone | null, part: Candidate["people"][number]["part"]) => { if (person && !found.some((other) => other.person === person)) found.push({ person, part }); };
    for (const name of raised) if (name) add(people.find(null, name), "raised");
    // Whoever asked for the work comes before the program that helped with it.
    for (const maker of [...change.makers].sort((a, b) => (a.kind === "person" ? 0 : 1) - (b.kind === "person" ? 0 : 1))) if (maker.kind !== "bot") add(maker, "made");
    for (const reviewer of change.reviewers) add(reviewer, "reviewed");
    for (const { author } of change.discussion?.replies ?? []) { const person = author ? people.find(null, author) : null; if (person?.kind === "person") add(person, "discussed"); }
    return found;
  }

  function fromChange(change: Change, worth: number, { placeOf }: Material, held: Sources, noted: ReadonlyMap<string, Note[]>): Candidate | null {
    const settled = change.closes.flatMap((number) => { const issue = issues.get(number); return issue?.kind === "issue" ? [issue] : []; });
    const part = modulesOf(change, index)[0] ?? null;
    const numbers = [...new Set([change.pull, ...change.closes].filter((number) => number !== null))];
    // One line of the changelog among many that a change settled is a detail of it.
    const own = numbers.flatMap((number) => noted.get(number) ?? []).map((note, _, all) => ({ ...note, weight: 0.85 / Math.sqrt(all.length) }));
    const undone = change.kind === "undo" ? changes.find(({ undoneBy }) => undoneBy === change) ?? null : null;
    const { problem, reasons, turnedDown } = reasonsBehind({
      commit: change.commit, commits: change.messages.slice(1).map(({ commit }) => commit), pull: change.discussion, issues: settled, sessions: history.sessions, notes: own, part: part === "." ? null : part, left: leftOf(change, material.to),
    }, held);
    if (!reasons.some(({ basis }) => basis !== "inferred") && change.share >= 0.02) {
      const said = [change.discussion?.body ? { text: readable(change.discussion.body), source: () => held.discussion(change.discussion!) } : null, { text: readable(wordsOf(change.commit)), source: () => held.commit(change.commit) }].filter((one) => one !== null);
      for (const { text, source } of said) {
        const sentences = sentencesOf(text);
        const at = sentences.slice(0, 4).findIndex((sentence) => readability(sentence.text) >= 0.7);
        const words = at < 0 ? null : quoteAround(text, sentences, at);
        if (words) { reasons.splice(0, reasons.length, { kind: change.kind ?? "design", basis: "stated", text: "This says what it is. Why it was needed, nobody wrote down.", quotes: [{ text: words, source: source() }] }); break; }
      }
    }
    const strength = strengthOf(reasons[0]?.basis);
    const size = change.added + change.removed;
    const only = (pattern: RegExp) => change.files.size > 0 && [...change.files.keys()].every((path) => pattern.test(placeKind(path)));
    let score = worth + (strength === 2 ? 1.6 : strength === 1 ? 1 : -1.6) + Math.min(1, turnedDown.length * 0.7) + (problem ? 0.4 : 0) + (own.length ? 0.5 : 0);
    if (settled.length) score += Math.min(1.6, Math.log2(1 + settled.reduce((sum, { comments, support }) => sum + comments + support, 0)) * 0.25);
    if (only(/^docs$/)) score -= 1.6; else if (only(/^(?:docs|test|config)$/)) score -= 1.1;
    if (change.kind === "upkeep" || change.kind === "docs") score -= 1;
    if (size < 12) score -= 1.4; else if (size < 40) score -= 0.5;
    if (change.undoneBy && !change.undoneBy.undoneBy) score -= 1;
    // Nobody wrote down why, and little of today's code comes from it: there is nothing to tell.
    if (strength === 0 && change.share < 0.02) return null;
    const text = `${change.title}\n${reasons.flatMap(({ quotes }) => quotes).map((quote) => quote.text).join("\n")}\n${problem?.text ?? ""}`;
    const version = releaseIn(change, versions);
    // Something broke when a fix says so, and it weighs more when it could have cost people their data or their safety.
    const isIncident = change.kind === "bug" || change.kind === "security";
    const isSerious = isIncident && /\b(?:regress(?:ion|ed)|cve-\d|vulnerab\w*|data loss|corrupt(?:s|ed|ion)?|outage|deadlock)\b/i.test(text);
    const isRewrite = (change.replaced > 0.45 && change.added > 100 && change.kind !== "undo") || (/\b(?:rewr(?:ite|ote|itten)|overhaul|redesign|from scratch)\b/i.test(change.title) && size > 400);
    if (isSerious) score += 0.6;
    if (undone) { if (undone.share + change.share < 0.0001 && strength === 0) return null; score += 1.6; }
    const kind = version ? "release" as const : undone ? "undo" as const : isRewrite ? "rewrite" as const : isIncident ? "incident" as const : "decision" as const;
    const itself = [change.discussion ? held.discussion(change.discussion) : null, held.commit(change.commit)].filter((id) => id !== null);
    return {
      kind, score, change, problem, reasons, turnedDown, time: change.time, id: change.pull ? `pull-${change.pull}` : `commit-${change.commit.sha.slice(0, 12)}`,
      ...(version ? { label: version.label } : {}),
      title: version ? `Version ${version.label}: ${shortTitle(lowerFirst(version.about), 50 - version.label.length)}` : undone ? `Taken back: ${shortTitle(lowerFirst(undone.title), 48)}` : shortTitle(change.title),
      sources: [...reasons.flatMap(({ quotes }) => quotes.map(({ source }) => source)), ...(problem ? [problem.source] : []), ...turnedDown.map(({ source }) => source), ...itself, ...settled.map((issue) => held.discussion(issue))],
      people: takingPart(change, settled.map(({ author }) => author)),
    };
    function placeKind(path: string): string { const at = placeOf(path); const module = at === null ? null : index.modules[at]!; const file = index.files.find((one) => one.path === path); return file?.category === "source" ? "source" : file?.category ?? module?.kind ?? "source"; }
  }

  function fromRecord(record: DecisionRecord, origin: Change | null, { index: { repo } }: Material, held: Sources): Candidate | null {
    const { problem, reasons, turnedDown, sources: cited } = decisionReasoning(record, held);
    if (!reasons.length && !problem) return null;
    const time = origin?.time ?? Date.parse(record.date ?? repo.committedAt ?? history.readAt);
    const isTurnedDown = /^(?:rejected|declined|withdrawn)$/.test(record.status);
    return {
      kind: "decision", change: origin, problem, reasons, turnedDown, time, id: `record-${slug(record.path)}`,
      title: isTurnedDown ? `Turned down: ${shortTitle(lowerFirst(record.title), 46)}` : shortTitle(record.title),
      // A project that writes its decisions down has said what mattered to it.
      score: 3.2 + (origin ? effect(origin) * 0.4 : 0) + reasons.length * 0.5 + Math.min(1, turnedDown.length * 0.5) + (problem ? 0.4 : 0) - (/^(?:superseded|deprecated)$/.test(record.status) ? 0.6 : 0),
      sources: [...cited, ...(origin?.discussion ? [held.discussion(origin.discussion)] : []), ...(origin ? [held.commit(origin.commit)] : [])],
      people: origin ? takingPart(origin, []) : [],
    };
  }

  function fromRelease(release: ReleaseRecord, all: readonly ReleaseRecord[], held: Sources): Candidate | null {
    const items = release.items.map((item) => ({ item, worth: itemWorth(item, changes) })).sort((a, b) => b.worth - a.worth);
    const best = items[0];
    if (!best && !release.isFirst) return null;
    const { intro } = release;
    const said = intro ? introQuote(intro.text) : null;
    const quotes = [
      ...(said ? [{ text: said, source: release.cite(held, intro!) }] : []),
      ...items.filter(({ worth }, at) => at < 2 && worth > (at ? 1.2 : -Infinity)).flatMap(({ item }) => { const text = itemQuote(item.text); return text && !isSameQuote({ text }, said ? { text: said } : null) ? [{ text, source: release.cite(held, item) }] : []; }),
    ].slice(0, 2);
    const name = `Version ${release.label}`;
    const lines = items.slice(0, 8).filter(({ worth }) => worth > 0).map(({ item }) => itemTitle(item.text, 58 - name.length)).filter(Boolean);
    // One that fits as it is says more than a weightier one that has to be cut.
    const what = lines.find((line) => !line.endsWith("…")) ?? lines[0] ?? "";
    const change = release.change;
    return {
      kind: "release", label: release.label, change, problem: null, turnedDown: [], time: release.time, id: `release-${slug(release.label)}`,
      reasons: quotes.length ? [{ kind: kindOfTitle(quotes[0]!.text) ?? "need", basis: "stated", text: sinceThen(release, all), quotes }] : [],
      title: what ? `${name}: ${what}` : release.isFirst ? `${name}, the first release` : name,
      score: 2.6 + (release.isFirst ? 0.8 : 0) + (release.weight === "major" ? 1.6 : 0) + Math.min(1.5, (best?.worth ?? 0) * 0.4) + Math.min(1, release.items.length / 30),
      sources: [...quotes.map(({ source }) => source), ...release.sources(held)],
      people: change ? takingPart(change, []).filter(({ part }) => part === "made") : [],
    };
  }

  /** How far a version is from the last one that mattered as much. */
  function sinceThen(release: ReleaseRecord, all: readonly ReleaseRecord[]): string {
    const { commits, timeOf, from } = material;
    const before = all.filter(({ time }) => time < release.time);
    const earlier = before.filter(({ weight }) => weight === "major").at(-1) ?? before.filter(({ weight }) => weight === "minor").at(-1);
    const since = earlier?.time ?? from;
    const count = commits.filter((commit) => { const time = timeOf(commit); return time > since && time <= release.time; }).length;
    if (!count || release.time - since < DAY) return release.isFirst ? "The first version." : "From the notes for this version.";
    return earlier ? `It came ${span(release.time - since, true)} and ${counted(count, "commit")} after version ${earlier.label}.` : release.isFirst ? `The first version, ${span(release.time - since, true)} and ${counted(count, "commit")} after the beginning.` : "From the notes for this version.";
  }
}

/** The version that a change says it is, with what the title says about it: "Release 4.0: time-aware tutoring". A bare number counts when a version has it. */
function releaseIn({ commit, discussion, title }: Change, versions: ReadonlySet<string>): { label: string; about: string } | null {
  for (const line of [discussion?.title, commit.message.split("\n", 1)[0], title]) {
    const [, named, number, about] = /^((?:release|version|publish|ship)\s+v?|v)?(\d{1,4}\.\d+(?:\.\d+){0,2})\s*(?:[:,–—-]|\s-)\s+(\S.{3,})$/i.exec(line?.trim() ?? "") ?? [];
    if (number && about && (named || versions.has(versionLabel(number)))) return { label: versionLabel(number), about };
  }
  return null;
}

/** A changelog item without the reference in front of it: `[BUG #820](https://…): `. The rest stays as it was written. */
const withoutReference = (text: string) => text.replace(/^(?:\[[^\]]{1,60}\]\([^)]{1,300}\)|\*\*\[?[^*]{1,60}\]?(?:\([^)]{1,300}\))?\*\*|\[?(?:gh-|#)\d+\]?|[A-Z]{3,12} #?\d+)\s*[:.–-]?\s+/, "");

/** Items of a changelog by the number they name, ready to be quoted. */
function notesByNumber(changelogs: readonly ChangelogEntry[], sources: Sources): ReadonlyMap<string, Note[]> {
  const found = new Map<string, Note[]>();
  for (const { path, version, items } of changelogs) for (const { text, line, endLine, numbers } of items) for (const number of numbers.slice(0, 5)) {
    const note: Note = { text: withoutReference(text), weight: 0.95, source: () => sources.lines("document", path, line, endLine, version ? `Version ${version}` : "Not released yet") };
    const list = found.get(number);
    if (list) list.push(note); else found.set(number, [note]);
  }
  return found;
}

function itemWorth(item: ChangelogItem, changes: readonly Change[]): number {
  const text = withoutReference(item.text);
  const first = sentencesOf(readable(text))[0]?.text ?? text;
  if (!readability(first)) return -1;
  const linked = item.numbers.length ? changes.filter(({ pull, closes }) => (pull && item.numbers.includes(pull)) || closes.some((number) => item.numbers.includes(number))) : [];
  return (/break|incompatib|highlight|major|important/i.test(item.under) ? 1.5 : /feature|added|new|change/i.test(item.under) ? 0.8 : /fix|bug|internal|deprecat/i.test(item.under) ? -0.4 : 0)
    + (/\b(?:drop(?:s|ped)?|remov\w+|rewr\w+|new|introduc\w+|replac\w+|now|no longer|requires?|support(?:s|ed)?|add(?:s|ed)?|default)\b/i.test(first) ? 0.6 : 0)
    + (/\b(?:because|so that|in order to|to avoid|instead of)\b/i.test(text) ? 0.7 : 0)
    + Math.min(2.5, linked.reduce((sum, change) => sum + effect(change), 0)) + (first.length > 200 ? -0.5 : 0) - (/^(?:in order|when|if|while|because|since|as|after|before|to|for)\b/i.test(first) ? 0.8 : 0) + (/\b(?:typo|docs?|documentation|lint|ci)\b/i.test(first) ? -0.8 : 0);
}

function itemQuote(raw: string): string | null {
  const text = readable(withoutReference(raw));
  const first = sentencesOf(text).find((sentence) => readability(sentence.text) >= 0.4);
  return first ? fitQuote(first.text) : null;
}

/** The sentence that says what a version is about, from what its notes say before they list anything. */
function introQuote(raw: string): string | null {
  const sentences = sentencesOf(raw).slice(0, 25);
  const best = sentences.map((sentence, at) => ({
    at, worth: (readability(sentence.text) >= 0.6 ? 0 : -9) - at * 0.12 + (/\b(?:headlin\w+|notabl[ey]|highlight\w*|biggest|most (?:important|significant|notable)|main (?:change|feature|goal|focus)|focus\w*|brings?|introduc\w+|rewr\w+|drop(?:s|ped)?|first (?:stable|public)?\s*(?:version|release))\b/i.test(sentence.text) ? 2 : 0)
      + (/\b(?:because|so that|in order to|goal|reason|motivat\w+|which means)\b/i.test(sentence.text) ? 1.2 : 0) + (/\b(?:new|feature|support|breaking|performance|faster)\b/i.test(sentence.text) ? 0.6 : 0)
      - (/\b(?:thank|sponsor|download|install|upgrade (?:guide|now)|see (?:the|below)|changelog|bug fix(?:es)? release|if you|please|released on|patch release)\b/i.test(sentence.text) ? 2.5 : 0),
  })).sort((a, b) => b.worth - a.worth)[0];
  return best && best.worth > 1 ? quoteAround(raw, sentences, best.at) : null;
}

/** The start of a changelog item as part of a title. */
function itemTitle(raw: string, max: number): string {
  const plain = plainLine((sentencesOf(readable(withoutReference(raw)))[0]?.text ?? raw).replace(/\s+/g, " "), 400)
    .replace(/[\s,(]*:(?:pr|issue|ghpr|ghissue|gh|pull|ticket|user)s?:`[^`]*`\)?/gi, "").replace(/:[a-z]+:`~?([^`<]+?)(?:\s*<[^>]*>)?`/gi, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_]{2}([^*_]+)[*_]{2}/g, "$1").replace(/`{2}([^`]+)`{2}/g, "`$1`")
    .replace(/^\W*(?:\[?#\d+\]?|(?:BUG|FEATURE|PERF|BREAKING CHANGES?|Feature|Bug)\s*(?:#?\d+)?)\s*[:.]?\s*/i, "").replace(/^(?:\*\*)?[\w /-]{2,20}(?:\*\*)?:\s+/, "").replace(/\s*\(?#\d+\)?/g, "").trim();
  // A title made of paths and names from the code says nothing to someone who is new to it.
  if (plain.split(/\s+/).length < 2 || codeShare(plain) > 0.3) return "";
  const title = shortTitle(lowerFirst(plain), Math.max(20, max));
  return codeShare(title) > 0.2 || !isWhole(title) ? "" : title;
}

const lowerFirst = (text: string) => /^[A-Z][a-z]+(?:\s|$)/.test(text) && !/^(?:I|Python|Windows|Linux|Rust|Node|Git|React|Docker|Go|Java|Ruby|Swift|English|Chrome|Safari|Firefox|Mac)\b/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text;

const slug = (text: string) => { const plain = text.replace(/\.[a-z]+$/i, "").replace(/[^A-Za-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, ""); return plain && plain.length <= 80 ? plain : `${plain.slice(-60).replace(/^[-.]+/, "")}-${shortHash(text)}`; };

/** Paths of the modules a change did most to: code first, then tests and documents, and the top of the repository last. */
export function modulesOf(change: Change, index: Material["index"], most = 4): string[] {
  const lines = [...change.modules].map(([module, { added, removed, files }]) => ({ path: index.modules[module]!.path, order: index.modules[module]!.path === "." ? 2 : index.modules[module]!.kind === "source" ? 0 : 1, lines: added + removed + files }));
  const total = lines.reduce((sum, one) => sum + one.lines, 0) || 1;
  return lines.filter((one) => one.lines / total > 0.06).sort((a, b) => a.order - b.order || b.lines - a.lines || compareText(a.path, b.path)).slice(0, most).map(({ path }) => path);
}

function pathsOf(change: Change, index: Material["index"]): string[] {
  const known = new Map(index.files.map((file) => [file.path, file]));
  return [...change.files].flatMap(([path, left]) => { const file = known.get(path); return file ? [{ path, worth: Math.log2(2 + left) * (file.category === "source" ? 1 : 0.35) * (0.5 + Math.min(2, file.rank * index.files.length / 1_000_000)) }] : []; })
    .sort((a, b) => b.worth - a.worth || compareText(a.path, b.path)).slice(0, 12).map(({ path }) => path);
}

/** The first commit, with the first words anyone wrote about the project. */
function fromBeginning(changes: readonly Change[], sources: Sources): Candidate | null {
  const change = changes.find(({ commit }) => commit.parents === 0) ?? changes[0];
  if (!change) return null;
  const { problem, reasons, turnedDown } = reasonsBehind({ commit: change.commit }, sources);
  const told = reasons.filter(({ basis }) => basis === "stated");
  const title = readMessage(change.commit.message);
  return {
    kind: "beginning", id: "beginning", score: Infinity, time: change.time, change, problem: told.length ? problem : null, reasons: told, turnedDown: told.length ? turnedDown : [],
    title: title.isRoutine || title.title.split(/\s+/).length < 3 ? "The first commit" : `The first commit: ${shortTitle(lowerFirst(title.title), 42)}`,
    sources: [sources.commit(change.commit)], people: change.makers.filter(({ kind }) => kind !== "bot").map((person) => ({ person, part: "made" as const })),
  };
}

/**
 * Pick the ones to tell: the weightiest first, and each further one from the same
 * weeks, the same part or the same era counting for less, so that the whole
 * record is told and no single month fills it.
 */
function choose(candidates: readonly Candidate[], wanted: number, bounds: ReadonlyArray<{ from: number; to: number }>): Candidate[] {
  const eraOf = (time: number) => { const at = bounds.findIndex(({ to }) => time < to); return at < 0 ? bounds.length - 1 : at; };
  const left = candidates.map((candidate) => ({ candidate, era: eraOf(candidate.time), part: candidate.change ? [...candidate.change.modules].sort((a, b) => b[1].added + b[1].removed - a[1].added - a[1].removed)[0]?.[0] : undefined }));
  left.sort((a, b) => b.candidate.score - a.candidate.score || a.candidate.time - b.candidate.time || compareText(a.candidate.id, b.candidate.id));
  const chosen: typeof left = [];
  const quota = Math.max(1, wanted / Math.max(1, bounds.length));
  while (chosen.length < wanted && left.length) {
    let [best, value] = [-1, 1.2];
    left.forEach((one, at) => {
      const same = chosen.filter(({ era }) => era === one.era).length;
      let worth = one.candidate.score - Math.max(0, same - quota) * 0.5 / Math.sqrt(quota) + (same === 0 ? 1 : 0);
      if (worth <= value) return;
      for (const other of chosen) {
        const days = Math.abs(other.candidate.time - one.candidate.time) / DAY;
        if (other.candidate.kind === "release" && one.candidate.kind === "release") continue;
        if (other.part === one.part && days < 60) worth -= days < 4 ? 1.1 : 0.35;
        else if (days < 2) worth -= 0.4;
        if (other.candidate.title === one.candidate.title) worth -= 3;
      }
      if (worth > value) [best, value] = [at, worth];
    });
    if (best < 0) break;
    chosen.push(...left.splice(best, 1));
  }
  return chosen.map(({ candidate }) => candidate);
}
