/**
 * Maps what the codebase tools produce, a tour or the walkthrough of a change,
 * onto an explainer outline and the excerpts it points at.
 */
import {
  CODE_EXPLAINER_LIMITS, codeExplainerOutlineIssues, codeExplainerSourceLines, isCodeExplainerPath,
  type CodeExplainerChange, type CodeExplainerFile, type CodeExplainerLineRange, type CodeExplainerMark, type CodeExplainerOutline, type CodeExplainerOutlineMap,
  type CodeExplainerOutlineStep,
} from "../../packages/learner-contracts/src/code-explainer.js";
import type { Atlas } from "../codebase/atlas.js";
import { languageOfPath } from "../codebase/classify.js";
import type { ChangeStep, ChangeWalkthrough, Citation, CodebaseTour, IndexDiff, TourStop } from "../codebase/types.js";
import { mapOf } from "./codebase-map.js";
import { leadSymbol } from "./script.js";
import { revealHidden, startOf } from "./text.js";

/** What `outlineToSpec` takes. */
export interface OutlineWithFiles { outline: CodeExplainerOutline; files: CodeExplainerFile[] }

interface OutlineWording extends Partial<Pick<CodeExplainerOutline, "title" | "subtitle" | "opening" | "seconds" | "theme" | "check">> {
  /** Every path of the repository, to draw the neighbours of the files that are visited. Defaults to the files in `atlas`. */
  paths?: readonly string[];
  /**
   * What `buildAtlas` makes of the index. The video then begins with the map of the
   * repository, as the app draws it, and goes from there to the part it is about.
   */
  atlas?: Atlas;
}

export interface TourOutlineOptions extends OutlineWording {
  /**
   * Ids of the stops to visit, in this order, for a video about one part of the
   * repository. It then opens by saying where that part is and what leads there. Ids
   * the tour no longer has are passed over. Defaults to the first six stops of the tour.
   */
  stops?: readonly string[];
}

export interface ChangeOutlineOptions extends OutlineWording {
  /** What happened to whole files, as `diffIndexes` reports it. */
  files?: IndexDiff["files"];
}

/** Several short videos teach better than a long one, so each aims to stay under two minutes. */
const SECONDS = 110;
/** More steps than this leave no time to say something about each. */
const MAXIMUM_STEPS = 6;

const tidy = (text: string, limit: number): string => startOf(revealHidden(text).replace(/\s+/g, " ").trim(), limit);
const label = (text: string): string => tidy(text, CODE_EXPLAINER_LIMITS.outlineLabel);

interface ShownStep { step: CodeExplainerOutlineStep; files: CodeExplainerFile[] }

function excerptFile(citation: Citation | null, text: string | undefined, revision?: "before"): CodeExplainerFile | undefined {
  if (!citation || !text?.trim()) return undefined;
  return { path: citation.path, language: languageOfPath(citation.path) ?? "text", source: text, startLine: citation.startLine, ...(revision ? { revision } : {}) };
}

/** An excerpt can be shorter than the range it was cut from. */
const linesOf = (file: CodeExplainerFile): CodeExplainerLineRange & { path: string } =>
  ({ path: file.path, startLine: file.startLine!, endLine: file.startLine! + codeExplainerSourceLines(file.source).length - 1 });

const wording = (title: string, why: string, symbols: readonly string[]) => ({
  title: label(title) || "Untitled", why: tidy(why, CODE_EXPLAINER_LIMITS.outlineText) || label(title) || "Untitled",
  symbols: symbols.slice(0, 12).map(label).filter(Boolean),
});

function tourStep(stop: TourStop, shown: ReadonlySet<string>, stops: readonly TourStop[]): ShownStep | undefined {
  const file = excerptFile(stop.citation, stop.excerpt);
  if (!file) return undefined;
  const edges = stop.next.flatMap(({ to, via, line }) => {
    const target = stops.find((other) => other.id === to);
    // A tour goes from the file that describes a package to where its code begins, also when no line of that file says so.
    if (!target || (stop.kind === "layout" && line === undefined)) return [];
    // A stop this video skips is still worth naming, as something outside it.
    const name = shown.has(to) ? to : leadSymbol(target) ?? label(target.path);
    return [{ to: name, ...(label(via) ? { label: label(via) } : {}), ...(line === undefined ? {} : { line }) }];
  }).slice(0, CODE_EXPLAINER_LIMITS.edges);
  return { step: { id: stop.id, ...wording(stop.title, stop.why, stop.symbols), ...linesOf(file), ...(edges.length ? { edges } : {}) }, files: [file] };
}

function changeStep(step: ChangeStep): ShownStep | undefined {
  const after = excerptFile(step.after, step.excerpts.after);
  const before = excerptFile(step.before, step.excerpts.before, "before");
  // Without the newer lines there is no telling what became of the old ones.
  const file = after ?? (step.after ? undefined : before);
  if (!file) return undefined;
  const altered = step.before !== null || step.kind === "modified" || step.kind === "signature" || step.kind === "moved";
  const change: CodeExplainerChange = !after ? "removed" : altered ? "changed" : "added";
  const what = tidy(step.what, CODE_EXPLAINER_LIMITS.outlineText);
  return {
    step: {
      id: step.id, ...wording(step.title, `${what}${what && !/[.!?]$/.test(what) ? "." : ""} ${step.why}`, step.symbols), ...linesOf(file), change,
      ...(after && before ? { before: linesOf(before) } : {}),
    },
    files: after && before ? [after, before] : [file],
  };
}

/** One path the contract refuses, such as a name with a backslash, should cost its step and not the whole video. */
const usable = (kind: CodeExplainerOutline["kind"]) => (shown: ShownStep | undefined): shown is ShownStep =>
  shown !== undefined && !codeExplainerOutlineIssues({ title: "One step", kind, steps: [shown.step] }, shown.files).length;

/**
 * Enough of a repository's paths to draw the folders around what is visited: one
 * path for each thing in every folder on the way. A folder too full to list is
 * left out whole, so the tree's "12 more" is always a count.
 */
function surroundings(paths: readonly string[], visited: readonly string[], room: number): string[] {
  const folders = new Set(["", ...visited.flatMap((path) => path.split("/").slice(0, -1).map((_, index, names) => `${names.slice(0, index + 1).join("/")}/`))]);
  const kept: string[] = [];
  for (const folder of folders) {
    const entries = new Map<string, string>();
    for (const path of paths) {
      if (!path.startsWith(folder) || !isCodeExplainerPath(path)) continue;
      const entry = folder + path.slice(folder.length).split("/", 1)[0]!;
      if (!entries.has(entry) && !visited.some((other) => other === entry || other.startsWith(`${entry}/`))) entries.set(entry, path);
    }
    if (kept.length + entries.size <= room) kept.push(...entries.values());
  }
  return kept;
}

/** The map of where some steps are. A box the contract refuses, for a name nobody can read, costs the map and not the whole video. */
function mapFor(kind: CodeExplainerOutline["kind"], steps: readonly ShownStep[], atlas: Atlas | undefined): CodeExplainerOutlineMap | undefined {
  const map = atlas && steps.length ? mapOf(atlas, [...new Set(steps.map(({ step }) => step.path))]) : undefined;
  return map && !codeExplainerOutlineIssues({ title: "A map", kind, map, steps: [steps[0]!.step] }, steps[0]!.files).length ? map : undefined;
}

function outlineOf(
  kind: CodeExplainerOutline["kind"], steps: readonly ShownStep[], repo: { owner: string | null; name: string; commit: string; baseCommit?: string | null },
  map: CodeExplainerOutlineMap | undefined, marks: CodeExplainerMark[], words: OutlineWording & { title: string },
): OutlineWithFiles | null {
  if (!steps.length) return null;
  const files = steps.flatMap((shown) => shown.files);
  const visited = [...new Set(files.map((file) => file.path))];
  const marked = marks.map((mark) => mark.path);
  const known = words.paths ?? words.atlas?.index.files.map((file) => file.path) ?? [];
  const paths = [...marked.filter((path) => !visited.includes(path)), ...surroundings(known, [...visited, ...marked], CODE_EXPLAINER_LIMITS.contextPaths - marks.length)];
  const commits = Object.entries({ commit: repo.commit, baseCommit: repo.baseCommit }).filter(([, id]) => id && /^[0-9a-f]{7,64}$/.test(id));
  const [subtitle, opening] = [words.subtitle, words.opening].map((text) => tidy(text ?? "", CODE_EXPLAINER_LIMITS.outlineText));
  return {
    outline: {
      title: label(words.title) || "Untitled", kind, ...(subtitle ? { subtitle } : {}), ...(opening ? { opening } : {}), seconds: words.seconds ?? SECONDS,
      repo: { name: tidy(repo.owner ? `${repo.owner}/${repo.name}` : repo.name, CODE_EXPLAINER_LIMITS.title) || "repository", ...Object.fromEntries(commits) },
      ...(words.theme ? { theme: words.theme } : {}), ...(paths.length ? { paths } : {}), ...(map ? { map } : {}), ...(marks.length ? { marks } : {}),
      steps: steps.map((shown) => shown.step), ...(words.check ? { check: words.check } : {}),
    },
    files,
  };
}

/** Where in the repository some stops are. */
function whereabouts(repository: string, visited: readonly TourStop[]): string {
  const folders = visited.map((stop) => stop.path.split("/").slice(0, -1));
  const parting = folders[0]!.findIndex((name, index) => folders.some((names) => names[index] !== name));
  const shared = folders[0]!.slice(0, parting < 0 ? undefined : parting);
  const tops = [...new Set(folders.map(([name]) => name ? `\`${name}\`` : "its top folder"))];
  return shared.length ? `We are in \`${shared.join("/")}\`, in the ${repository} repository.`
    : tops.length === 1 ? `We are at the top of the ${repository} repository.`
    : `This part of ${repository} crosses ${tops.length > 3 ? "several folders" : `${tops.slice(0, -1).join(", ")} and ${tops.at(-1)}`}.`;
}

/** What leads to the first of some stops from outside them. What leads to a later one is not on the way in. */
function arrival(visited: readonly TourStop[], stops: readonly TourStop[]): string {
  const known = new Set(visited.map((stop) => stop.id));
  for (const stop of stops) {
    const name = leadSymbol(stop);
    const way = known.has(stop.id) || !name ? undefined : stop.next.find((edge) => edge.to === visited[0]!.id && /^(?:calls|creates|runs|starts|uses|imports|loads|mounts|opens)\s/.test(edge.via));
    if (way) return `We get here from \`${name}\`, which ${way.via}.`;
  }
  return "";
}

/** The outline of a tour, or null when none of its stops has lines to show. Its scenes keep the ids of the stops. */
export function tourOutline(tour: Pick<CodebaseTour, "repo" | "stops">, options: TourOutlineOptions = {}): OutlineWithFiles | null {
  const { stops: picked, ...words } = options;
  const chosen = picked ? [...new Set(picked)].flatMap((id) => tour.stops.find((stop) => stop.id === id) ?? []) : tour.stops;
  const wanted = chosen.filter((stop) => usable("tour")(tourStep(stop, new Set(), tour.stops))).slice(0, picked ? CODE_EXPLAINER_LIMITS.outlineSteps : MAXIMUM_STEPS);
  if (!wanted.length) return null;
  const shown = new Set(wanted.map((stop) => stop.id));
  const steps = wanted.map((stop) => tourStep(stop, shown, tour.stops)!);
  const map = mapFor("tour", steps, words.atlas);
  const { owner, name, sha } = tour.repo;
  // The map shows where it is, so only the way there is left to say.
  const opening = [...(map ? [] : [whereabouts(name, wanted)]), arrival(wanted, tour.stops)].join(" ").trim();
  return outlineOf("tour", steps, { owner, name, commit: sha }, map, [], {
    title: picked && wanted.length === 1 ? wanted[0]!.title : `How ${name} works`, ...(picked && opening ? { opening } : {}), ...words,
  });
}

/**
 * The outline of a change, or null when none of its steps has lines to show. Its
 * scenes keep the ids of the steps. For someone coming back to a repository, pass
 * an `opening` that says since when: "Here is what changed since you were last here."
 */
export function changeOutline(walkthrough: Pick<ChangeWalkthrough, "repo" | "from" | "to" | "title" | "summary" | "steps">, options: ChangeOutlineOptions = {}): OutlineWithFiles | null {
  const { files, ...words } = options;
  const steps = walkthrough.steps.map(changeStep).filter(usable("change")).slice(0, MAXIMUM_STEPS);
  const marks = new Map<string, CodeExplainerChange>();
  const mark = (paths: readonly string[], change: CodeExplainerChange) => { for (const path of paths) if (!marks.has(path) && isCodeExplainerPath(path)) marks.set(path, change); };
  if (files) {
    mark(files.added, "added");
    mark(files.removed, "removed");
    mark([...files.modified, ...files.moved.map((move) => move.to)], "changed");
  }
  const { owner, name } = walkthrough.repo;
  return outlineOf(
    "change", steps, { owner, name, commit: walkthrough.to, baseCommit: walkthrough.from }, mapFor("change", steps, words.atlas),
    // A list that had to be cut short would make the video miscount the files.
    marks.size <= CODE_EXPLAINER_LIMITS.marks ? [...marks].map(([path, change]) => ({ path, change })) : [],
    { title: walkthrough.title, subtitle: walkthrough.summary, ...words },
  );
}
