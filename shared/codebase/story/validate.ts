/**
 * Checks a story that comes back from storage, from the gallery or from a file,
 * the way `../validate.ts` checks everything else. Afterwards a page can rely on
 * all of it: every id leads somewhere, every link is `https`, time runs one way,
 * and nothing is longer than there is room for or holds what a reader cannot see.
 */
import { plainText } from "../plain.js";
import { isSafeRepoPath } from "../source.js";
import {
  STORY_BASES, STORY_MOMENT_KINDS, STORY_REASON_KINDS, STORY_ROLES, STORY_SCHEMA_VERSION, STORY_SOURCE_KINDS, STORY_TRENDS,
  type CodebaseStory, type StoryPulse, type StoryQuote, type StoryReason,
} from "../story-types.js";
import type { Citation, CodebaseIndex } from "../types.js";
import { citation, cutEnds, integer, isCommitId, isDirectory, isId, isTimestamp, isWebAddress, list, nullable, oneOf, prose, reference, shape, text, unique, words, type Check } from "../validate.js";
import { MAX_QUOTE, MAX_TITLE } from "./text.js";

const MOST_FILES = 20_000;
/** Months from 1980 to 2100 and some to spare; there are never more than 80 weeks. */
const MOST_STEPS = 1500;
/** People, sources: many more than forty moments and twelve threads can name. */
const MOST_NAMED = 2000;

/** Words of strangers, as `plainText` leaves them. */
const plain = (check: Check): Check => (value) => check(value) && plainText(value as string) === value;
const title = plain(text(MAX_TITLE));
/** Keating's own words. They can name several parts of the code, whose paths can be long. */
const sentences = plain(words(5000));
const isDay: Check = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value));
/** The kind of a source and what names it there, which can be a path. */
const sourceId = text(1200);
const change: Check = (value) => shape({ commit: isCommitId })(value) || shape({ pull: (name) => integer(1)(name) || text(200)(name) })(value);
const quote = shape({ text: plain(words(MAX_QUOTE)), source: sourceId }, cutEnds);
const reasons = list(shape({ kind: oneOf(STORY_REASON_KINDS), basis: oneOf(STORY_BASES), text: sentences, quotes: list(quote, 4) }), 8);
const modules = list(isDirectory, 16);
const people = list(isId, 64);
const counts = list(integer(), MOST_STEPS);

const story = shape({
  schemaVersion: oneOf([STORY_SCHEMA_VERSION]),
  repo: reference,
  readAt: isTimestamp,
  coverage: shape({ commits: integer(), complete: oneOf([true, false]), from: nullable(isTimestamp), to: nullable(isTimestamp), issues: integer(), pulls: integer(), gaps: list(plain(text(300)), 12) }),
  purpose: list(quote, 4),
  people: list(shape({
    id: isId, name: title, handle: nullable(title), url: nullable(isWebAddress), kind: oneOf(["person", "agent", "bot"]), roles: list(oneOf(STORY_ROLES), STORY_ROLES.length), areas: list(isDirectory, 4),
    since: nullable(isTimestamp), latest: nullable(isTimestamp),
  }), MOST_NAMED),
  sources: list(shape(
    { id: sourceId, kind: oneOf(STORY_SOURCE_KINDS), title, url: nullable(isWebAddress), date: nullable(isTimestamp), by: nullable(isId) },
    { state: oneOf(["open", "closed", "merged"]), citation },
  ), MOST_NAMED),
  eras: list(shape({ id: isId, from: isTimestamp, to: isTimestamp, title, summary: sentences, busiest: modules, appeared: modules, removed: modules, joined: people, moments: list(isId, 40) }), 12),
  moments: list(shape({
    id: isId, kind: oneOf(STORY_MOMENT_KINDS), title, date: isTimestamp, problem: nullable(quote), reasons, turnedDown: list(quote, 8),
    people: list(shape({ person: isId, part: oneOf(["raised", "made", "reviewed", "discussed"]) }), 32), modules, paths: list(isSafeRepoPath, 12), change: nullable(change), sources: list(sourceId, 32),
  }), 40),
  threads: list(shape({ id: isId, title, from: isTimestamp, to: isTimestamp, open: oneOf([true, false]), people, modules, reasons, changes: list(sourceId, 64, 1) }), 12),
  pulse: shape({
    step: oneOf(["week", "month"]), start: isDay, all: counts, modules: list(counts, MOST_FILES),
    files: list(nullable(shape({ changes: list(integer(), 2 * MOST_STEPS, 2), recent: integer(), fixes: integer() })), MOST_FILES),
  }, { filesFrom: integer() }),
  direction: shape({ parts: list(shape({ module: isDirectory, trend: oneOf(STORY_TRENDS), text: sentences }), 16), wanted: list(sourceId, 12), planned: list(quote, 12) }),
  foundations: list(shape({ id: text(2000), kind: oneOf(["paper", "standard", "article"]), title: nullable(title), url: isWebAddress, citations: list(citation, 6, 1), words: plain(prose(400)) }), 40),
  takingPart: shape({
    guide: nullable(isSafeRepoPath), conduct: nullable(isSafeRepoPath), decisions: nullable(quote), owners: list(shape({ paths: plain(text(400)), people: list(isId, 32, 1) }), 24), firstIssues: list(sourceId, 12),
  }),
}, { folder: isSafeRepoPath });

const isInOrder = (times: readonly string[]) => times.every((time, at) => at === 0 || Date.parse(times[at - 1]!) <= Date.parse(time));

/** Every count has its step, and a file's steps come one after the other, none of them before anybody looked. */
function isCounted({ step, start, all, modules: parts, files, filesFrom = 0 }: StoryPulse): boolean {
  return (step === "week" ? new Date(start).getUTCDay() === 1 : start.endsWith("-01"))
    && filesFrom <= all.length && parts.every((counted) => counted.length === all.length)
    && files.every((file) => {
      if (!file) return true;
      const steps = file.changes.filter((_, at) => at % 2 === 0);
      const often = file.changes.filter((_, at) => at % 2 === 1);
      const total = often.reduce((sum, count) => sum + count, 0);
      return steps.length === often.length && often.every((count) => count > 0) && file.recent <= total && file.fixes <= total
        && steps.every((at, position) => at >= (position ? steps[position - 1]! + 1 : filesFrom) && at < all.length);
    });
}

/** Whether a value is a well-formed story in which every id resolves. `isStoryOf` compares it with an index. */
export function validateCodebaseStory(value: unknown): value is CodebaseStory {
  if (!story(value)) return false;
  const { repo, coverage, purpose, people: everyone, sources, eras, moments, threads, pulse, direction, foundations, takingPart } = value as CodebaseStory;
  const kinds = new Map(sources.map(({ id, kind }) => [id, kind]));
  const [persons, points] = [everyone, moments].map((items: ReadonlyArray<{ id: string }>) => new Set(items.map(({ id }) => id)));
  const areAll = (ids: readonly string[], known: { has(id: string): boolean }) => unique(ids) && ids.every((id) => known.has(id));
  const areIssues = (ids: readonly string[]) => unique(ids) && ids.every((id) => kinds.get(id) === "issue");
  const areHeard = (quotes: readonly StoryQuote[]) => quotes.every(({ source }) => kinds.has(source));
  // Only a guess may come without words.
  const areGiven = (given: readonly StoryReason[]) => given.every(({ basis, quotes }) => (basis === "inferred" || quotes.length > 0) && areHeard(quotes));
  const isCited = ({ startLine, endLine, sha }: Citation) => startLine <= endLine && sha === repo.sha;
  return [everyone, sources, eras, moments, threads, foundations].every((items: ReadonlyArray<{ id: string }>) => unique(items.map(({ id }) => id)))
    && (coverage.from === null || coverage.to === null ? coverage.from === coverage.to : isInOrder([coverage.from, coverage.to]))
    && areHeard([...purpose, ...direction.planned, ...(takingPart.decisions ? [takingPart.decisions] : [])])
    && sources.every(({ by, citation: cited }) => (by === null || persons!.has(by)) && (!cited || isCited(cited)))
    && isInOrder(eras.flatMap(({ from, to }) => [from, to])) && eras.every((era, at) => (at === 0 || Date.parse(era.from) === Date.parse(eras[at - 1]!.to)) && areAll(era.joined, persons!) && areAll(era.moments, points!))
    && isInOrder(moments.map(({ date }) => date))
    && moments.every((moment) => areGiven(moment.reasons) && areHeard([...moment.turnedDown, ...(moment.problem ? [moment.problem] : [])]) && areAll(moment.sources, kinds) && moment.people.every(({ person }) => persons!.has(person)))
    && isInOrder(threads.map(({ to }) => to).reverse())
    && threads.every((thread) => isInOrder([thread.from, thread.to]) && areGiven(thread.reasons) && areAll(thread.people, persons!) && unique(thread.changes) && thread.changes.every((id) => /^(?:commit|pull)$/.test(kinds.get(id) ?? "")))
    && isCounted(pulse) && unique(direction.parts.map(({ module }) => module)) && areIssues(direction.wanted)
    && foundations.every(({ citations }) => citations.every(isCited))
    && takingPart.owners.every((owned) => areAll(owned.people, persons!)) && areIssues(takingPart.firstIssues);
}

/**
 * Whether a story was written for this very index. Its pulse knows files and
 * modules by their place in the index, so a story kept from an index that was
 * built in another way would say of one file what is true of another.
 */
export function isStoryOf({ repo, files, modules: parts }: CodebaseIndex, { repo: told, folder = "", people: everyone, moments, threads, pulse, direction }: CodebaseStory): boolean {
  const paths = new Set(parts.map(({ path }) => path));
  return told.sha === repo.sha && folder === repo.subpath && pulse.files.length === files.length && (pulse.modules.length === 0 || pulse.modules.length === parts.length)
    && [...everyone.flatMap(({ areas }) => areas), ...[...moments, ...threads].flatMap(({ modules: named }) => named), ...direction.parts.map(({ module }) => module)].every((path) => paths.has(path));
}
