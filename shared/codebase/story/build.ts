/**
 * From what was read about a repository to its story. Pure and deterministic:
 * the same index, files and history always give the same document, with no
 * network and no model, and it works on whatever was read, down to one commit.
 */
import { STORY_SCHEMA_VERSION, type CodebaseStory, type RepositoryHistory, type StoryReason } from "../story-types.js";
import type { CodebaseIndex, FileTexts } from "../types.js";
import { compareText } from "../hash.js";
import { gather, type Material } from "./changes.js";
import { readDirection } from "./direction.js";
import { readChangelogs, readDecisions } from "./documents.js";
import { boundsOf, findStretches, nameEras } from "./eras.js";
import { pastOfFolder } from "./folder.js";
import { readFoundations } from "./foundations.js";
import { NO_FILES } from "./history.js";
import { homeOf } from "./messages.js";
import { buildMoments } from "./moments.js";
import { notesByNumber } from "./notes.js";
import { buildPulse } from "./pulse.js";
import { readPurpose } from "./purpose.js";
import { findReleases } from "./releases.js";
import { readRoles } from "./roles.js";
import { createSources } from "./sources.js";
import { readTakingPart } from "./taking-part.js";
import { plainLine } from "./text.js";
import { readThreads } from "./threads.js";
import { counted } from "./words.js";

export function buildStory(index: CodebaseIndex, files: FileTexts, history: RepositoryHistory): CodebaseStory {
  const material = gather(index, files, pastOfFolder(index, history));
  const { people } = material;
  const sources = createSources({ personOf: (name, handle) => people.find(name, handle)?.id ?? null, cite: { index, files } });
  const changelogs = readChangelogs(files, homeOf(history.home ?? index.repo));
  const decisions = readDecisions(files);

  const releases = findReleases(material, changelogs);

  const pulse = buildPulse(material);
  const stretches = findStretches(material, pulse, releases);
  const { moments, people: inMoments } = buildMoments(material, sources, boundsOf(material, stretches), { changelogs, decisions, releases });
  const { eras, people: inEras } = nameEras(material, pulse, stretches, moments, releases);
  const purpose = readPurpose(material, sources);
  const roles = readRoles(material);
  const direction = readDirection(material, pulse, sources, changelogs);
  const { takingPart, people: keepers } = readTakingPart(material, sources);
  const { threads, people: inThreads } = readThreads(material, sources, notesByNumber(changelogs, sources));

  /* Everything named so far, each once. */
  const cited = new Set<string>([...purpose.map(({ source }) => source), ...direction.wanted, ...direction.planned.map(({ source }) => source), ...(takingPart.decisions ? [takingPart.decisions.source] : []), ...takingPart.firstIssues, ...threads.flatMap(({ changes, reasons }) => [...changes, ...reasons.flatMap(({ quotes }) => quotes.map(({ source }) => source))]), ...moments.flatMap((moment) => [...moment.sources, ...moment.turnedDown.map(({ source }) => source), ...(moment.problem ? [moment.problem.source] : []), ...moment.reasons.flatMap(({ quotes }) => quotes.map(({ source }) => source))])]);
  const kept = sources.pick(cited);
  const named = new Set([...inMoments, ...inEras, ...roles.active, ...keepers, ...inThreads]);
  const byId = new Map([...people.all].map((one) => [one.id, one]));
  for (const { by } of kept) { const one = by ? byId.get(by) : undefined; if (one) named.add(one); }

  /* Only here is everything that was quoted at hand, and all of what it was quoted from. */
  const { marked } = sources;
  const explained = <T extends { reasons: StoryReason[] }>(one: T): T => ({ ...one, reasons: one.reasons.map((reason) => ({ ...reason, quotes: reason.quotes.map(marked) })) });

  return {
    schemaVersion: STORY_SCHEMA_VERSION,
    repo: { owner: index.repo.owner, name: index.repo.name, sha: index.repo.sha },
    ...(index.repo.subpath ? { folder: index.repo.subpath } : {}),
    readAt: new Date(history.readAt).toISOString(),
    coverage: coverageOf(material, unsaid(index, purpose.length > 0, takingPart.guide !== null)),
    purpose: purpose.map(marked),
    people: [...named].sort((a, b) => a.first - b.first || compareText(a.id, b.id)).map((one) => roles.describe(one, keepers.has(one))),
    sources: kept,
    eras,
    moments: moments.map((moment) => ({ ...explained(moment), problem: moment.problem && marked(moment.problem), turnedDown: moment.turnedDown.map(marked) })),
    threads: threads.map(explained),
    pulse,
    direction: { ...direction, planned: direction.planned.map(marked) },
    foundations: readFoundations(index, files),
    takingPart: { ...takingPart, decisions: takingPart.decisions && marked(takingPart.decisions) },
  };
}

/** What a folder does not say of itself, and the repository around it may. */
function unsaid({ repo }: CodebaseIndex, hasPurpose: boolean, hasGuide: boolean): string[] {
  const left = [...(hasPurpose ? [] : ["what it is for"]), ...(hasGuide ? [] : ["how to join in"])];
  return repo.subpath && left.length ? [`Nothing in this folder says ${left.join(" or ")}. The repository around it may, but only the folder was read.`] : [];
}

function coverageOf({ history, commits, from, to }: Material, more: readonly string[]): CodebaseStory["coverage"] {
  const issues = history.discussions.filter(({ kind }) => kind === "issue").length;
  const gaps = history.gaps.map((gap) => plainLine(gap, 300)).filter(Boolean);
  if (!history.complete && commits.length && !gaps.some((gap) => /commit/i.test(gap))) gaps.push(`Only the latest ${counted(commits.length, "commit")} ${commits.length === 1 ? "was" : "were"} read, so the beginnings are missing.`);
  if (commits.length && !commits.some(({ files }) => files?.length)) gaps.push(NO_FILES);
  gaps.push(...more);
  return {
    commits: commits.length, complete: history.complete, issues, pulls: history.discussions.length - issues, gaps: [...new Set(gaps)].slice(0, 12),
    from: commits.length ? new Date(from).toISOString() : null, to: commits.length ? new Date(to).toISOString() : null,
  };
}
