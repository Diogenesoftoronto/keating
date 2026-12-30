/**
 * From an outline to a complete explainer. No model takes part: what lights up on
 * screen is found by looking in the bundled code for the names the narration says.
 */
import {
  CODE_EXPLAINER_LIMITS, CODE_EXPLAINER_VERSION, codeExplainerOutlineIssues, codeExplainerSpecIssues, codeExplainerWords,
  type CodeExplainerChange, type CodeExplainerDiffLayout, type CodeExplainerDiffStep, type CodeExplainerEdge, type CodeExplainerFile, type CodeExplainerGraph,
  type CodeExplainerLayout, type CodeExplainerLineRange, type CodeExplainerMapBox, type CodeExplainerMapLevel, type CodeExplainerMapStep, type CodeExplainerMark,
  type CodeExplainerNode, type CodeExplainerOutline, type CodeExplainerOutlineMap, type CodeExplainerScene, type CodeExplainerSpec, type CodeExplainerWindow,
} from "../../packages/learner-contracts/src/code-explainer.js";
import { diffRows, windowRows, type SourceRow } from "./pane.js";
import {
  arrowLabel, barePart, baseName, capital, changeOf, clean, codeSpans, counted, IDENTIFIER, isShort, lastPart, leadSymbol, linkSentence, nameIn, placeOf, sentence, spell,
  stopsOf, templateNarration, trimLabel, trimSentences, uniqueId, type Link, type Stop,
} from "./script.js";

export interface OutlineToSpecOptions {
  /** Narration by step id, as `writeNarration` returns it. A step without one gets the template's words. */
  narration?: Readonly<Record<string, string>>;
}

/** Seconds a piece of code stays on screen even when little is said about it. */
const CODE_SECONDS = 6;
/** The same for the title card, when there is nothing to say but the title. */
const TITLE_SECONDS = 3.5;
/** Rows of code a pane shows at once at its smallest type. */
const PANE_ROWS = 16;
/** Characters of a row before it breaks at that size. */
const PANE_COLUMNS = 100;

const rowText = (row: SourceRow): string => row.tokens.map((token) => token.text).join("");
const IMPORT = /^\s*(?:import|from|use|using|require|#include|export\s+(?:\*|\{[^}]*\})\s+from)\b/;
const LOOKS_LIKE_CODE = /[a-z\d][A-Z]|_/;
/** An attribute, a style or a key, such as `data-open-work`. Plain words can have hyphens too, so it only counts where the code has it. */
const HYPHENATED = /^[\p{L}_][\p{L}\p{N}_]*(?:-[\p{L}\p{N}_]+)+$/u;

/** The first row that uses a name in code rather than in a comment, a string or an import. */
function rowNaming(rows: readonly SourceRow[], name: string): SourceRow | undefined {
  const whole = new RegExp(`(?<![\\p{L}\\p{N}_$])${lastPart(name).replace(/[$]/g, "\\$&")}(?![\\p{L}\\p{N}_$])`, "u");
  const uses = rows.filter((row) => row.tokens.some((token) => token.kind !== "comment" && token.kind !== "string" && whole.test(token.text)));
  return uses.find((row) => !IMPORT.test(rowText(row))) ?? uses[0];
}

/** A stop with what is said there. */
interface Told extends Stop { narration: string }

interface Mention { cue: string; name: string; line: number; link?: Link }

/** Names the narration says that the shown code contains, in the order they are said, each with the line to light up. */
function mentionsIn({ narration, step, place, links }: Told, rows: readonly SourceRow[]): Mention[] {
  const known = new Set([...codeSpans(step.why), ...step.symbols ?? [], ...links.flatMap((link) => link.name ?? [])].flatMap((name) => [name, lastPart(name)]));
  const mentions: Mention[] = [];
  for (const word of codeExplainerWords(narration)) {
    const cue = barePart(word.text);
    const name = nameIn(word.text);
    const isName = HYPHENATED.test(name) || (IDENTIFIER.test(name) && (known.has(name) || LOOKS_LIKE_CODE.test(name)));
    if (!isName || cue.length > CODE_EXPLAINER_LIMITS.cue || place.endsWith(name)) continue;
    const link = links.find((candidate) => candidate.name && lastPart(candidate.name) === lastPart(name));
    const line = link?.line ?? rowNaming(rows, name)?.line;
    if (line !== undefined && !mentions.some((mention) => mention.line === line)) mentions.push({ cue, name, line, ...(link ? { link } : {}) });
  }
  return mentions.slice(0, 4);
}

const only = (line: number): CodeExplainerLineRange => ({ startLine: line, endLine: line });

/** Runs of neighbouring lines, joined across the smallest gaps where there are more than a step may name. */
function rangesOf(lines: readonly number[]): CodeExplainerLineRange[] {
  const ranges: CodeExplainerLineRange[] = [];
  for (const line of lines) {
    const last = ranges.at(-1);
    if (last && line === last.endLine + 1) last.endLine = line;
    else ranges.push(only(line));
  }
  while (ranges.length > CODE_EXPLAINER_LIMITS.ranges) {
    const gaps = ranges.slice(1).map((range, index) => range.startLine - ranges[index]!.endLine);
    const at = gaps.indexOf(Math.min(...gaps));
    ranges.splice(at, 2, { startLine: ranges[at]!.startLine, endLine: ranges[at + 1]!.endLine });
  }
  return ranges;
}

interface NamedGraph extends CodeExplainerGraph {
  /** How each node is spoken of. */
  names: Map<string, string>;
  /** The link each edge was drawn from. */
  links: Map<string, Link>;
}

/** Draws stops as nodes named after what they define, with the outside things they reach. `from` are the ones whose arrows are drawn. */
function graphOf(stops: readonly Stop[], from: readonly Stop[], files: readonly CodeExplainerFile[]): NamedGraph {
  const { nodes: room, nodeLabel } = CODE_EXPLAINER_LIMITS;
  const ids = new Set(stops.map((stop) => stop.id));
  const drawn = from.flatMap((stop) => stop.links.map((link) => ({ from: stop.id, link })));
  const names = new Map<string, string>();
  const name = (id: string, options: ReadonlyArray<string | undefined>) => {
    const used = new Set(names.values());
    const label = options.find((option) => option && !used.has(option)) ?? options.at(-1)!;
    names.set(id, label);
    return label;
  };
  const nodes = stops.filter((stop) => drawn.some((edge) => edge.from === stop.id || edge.link.to === stop.id)).slice(0, room).map(({ step, id, place }): CodeExplainerNode => {
    const symbol = leadSymbol(step);
    const defined = symbol !== undefined && files.some((file) => file.path === step.path && file.source.includes(lastPart(symbol)));
    return { id, label: name(id, [symbol, place, trimLabel(step.title, nodeLabel) || place]), path: step.path, ...(defined ? { symbol } : {}) };
  });
  const taken = new Set(ids);
  const outside = new Map([...new Set(drawn.map((edge) => edge.link.to).filter((to) => !ids.has(to)))].slice(0, room - nodes.length).map((to, index) => [to, uniqueId(`outside:${index + 1}`, taken)]));
  for (const [to, id] of outside) nodes.push({ id, label: name(id, [trimLabel(placeOf(to.replace(/\/+$/, "")) || to, nodeLabel)]) });
  const placed = new Set(nodes.map((node) => node.id));
  const links = new Map<string, Link>();
  const edges = drawn.map((edge) => ({ ...edge, to: outside.get(edge.link.to) ?? edge.link.to })).filter((edge) => placed.has(edge.from) && placed.has(edge.to))
    .slice(0, CODE_EXPLAINER_LIMITS.edges).map(({ from: start, to, link }, index): CodeExplainerEdge => {
      const id = `edge-${index + 1}`;
      links.set(id, link);
      const label = arrowLabel(link, names.get(to)!);
      return { id, from: start, to, ...(label ? { label } : {}) };
    });
  return { nodes: nodes.filter((node) => edges.some((edge) => edge.from === node.id || edge.to === node.id)), edges, names, links };
}

interface Focus { highlight: CodeExplainerLineRange[]; cue?: string; note?: string; link?: Link }

/** What to look at while a step is told: the parts the outline picked out, or else the lines its words mention. */
function focusOf(stop: Told, rows: readonly SourceRow[]): Focus[] {
  const { step } = stop;
  const overview: Focus[] = rows.length > 3 ? [{ highlight: [] }] : [];
  if (step.focus?.length) {
    const parts = step.focus.map(({ startLine, endLine, note }): Focus => ({ highlight: [{ startLine, endLine }], ...(note && clean(note) ? { note: clean(note) } : {}) }));
    return [...overview, ...parts].slice(0, CODE_EXPLAINER_LIMITS.steps);
  }
  const mentioned = mentionsIn(stop, rows).map(({ cue, line, link }): Focus => ({ highlight: [only(line)], cue, ...(link ? { link } : {}) }));
  if (mentioned.length) return [...overview, ...mentioned];
  const lead = leadSymbol(step);
  const line = lead === undefined ? undefined : rowNaming(rows, lead)?.line;
  return line === undefined || !overview.length ? [{ highlight: [] }] : [...overview, { highlight: [only(line)] }];
}

/**
 * How many rows of a long range to put on screen: a paneful, ending where a block
 * ends if one does nearby, or more when the scene points further down.
 */
function rowsToShow(rows: readonly SourceRow[], focus: readonly Focus[]): number {
  let used = 0;
  const cut = rows.findIndex((row) => (used += Math.min(5, Math.ceil(rowText(row).length / PANE_COLUMNS) || 1)) > PANE_ROWS);
  if (cut < 0) return rows.length;
  const pointed = Math.max(0, ...focus.flatMap((part) => part.highlight.map((range) => range.endLine - rows[0]!.line + 1)));
  const least = Math.min(rows.length, Math.max(1, pointed + 1));
  if (least > cut) return least;
  const blank = (at: number) => !rowText(rows[at]!).trim();
  for (let at = cut; at > Math.max(least, cut / 2); at--) if (blank(at) && !blank(at - 1)) return at;
  return cut;
}

const told = ({ cue, note }: Pick<Focus, "cue" | "note">) => ({ ...(cue ? { cue } : {}), ...(note ? { note } : {}) });
const windowOf = ({ path, startLine, endLine }: CodeExplainerWindow): CodeExplainerWindow => ({ path, startLine, endLine });

/** Code beside a small diagram of where it leads when both fit at a good size, and otherwise code with a note where it leaves the file. */
function codeLayout(stop: Told, stops: readonly Stop[], files: readonly CodeExplainerFile[]): CodeExplainerLayout {
  const range = windowOf(stop.step);
  const all = windowRows(files, range);
  const focus = focusOf(stop, all);
  const rows = all.slice(0, rowsToShow(all, focus));
  const window = { ...range, endLine: range.startLine + rows.length - 1 };
  if (stop.links.length && rows.length <= 14 && rows.every((row) => rowText(row).length <= 62)) {
    const { nodes, edges, links } = graphOf(stops, [{ ...stop, links: stop.links.slice(0, 3) }], files);
    if (edges.length) {
      return {
        type: "split", code: window, flow: { nodes, edges },
        steps: focus.map((part) => {
          const edge = part.link && edges.find((candidate) => links.get(candidate.id) === part.link);
          return { ...told(part), highlight: part.highlight, ...(edge ? { edges: [edge.id] } : { nodes: [stop.id] }) };
        }),
      };
    }
  }
  return {
    type: "code", ...window,
    steps: focus.map((part) => {
      // A reader's next question about a name from elsewhere is where it lives.
      const home = part.link?.stop;
      const note = part.note ?? (home && home.step.path !== stop.step.path ? `in ${home.place}` : undefined);
      return { ...told({ ...part, note }), highlight: part.highlight };
    }),
  };
}

type DiffWindows = Pick<CodeExplainerDiffLayout, "before" | "after">;

/** Keeps what changed and the lines around it when the whole range is longer than a pane. */
function framedChange({ before, after }: Required<DiffWindows>, rows: readonly SourceRow[]): DiffWindows {
  const changed = rows.flatMap((row, index) => row.side === "context" ? [] : [index]);
  if (rows.length <= PANE_ROWS || !changed.length) return { before, after };
  const [first, last] = [changed[0]!, changed.at(-1)!];
  const context = Math.max(3, Math.floor((PANE_ROWS - (last - first + 1)) / 2));
  const shown = rows.slice(Math.max(0, first - context), last + context + 1);
  const old = shown.flatMap((row) => row.side === "removed" ? row.line : row.oldLine ?? []);
  const current = shown.flatMap((row) => row.side === "removed" ? [] : row.line);
  const range = (path: string, lines: readonly number[]) => ({ path, startLine: Math.min(...lines), endLine: Math.max(...lines) });
  return { ...(old.length ? { before: range(before.path, old) } : {}), ...(current.length ? { after: range(after.path, current) } : {}) };
}

/** The old lines first, then what took their place. */
function comparison(stop: Told, windows: Required<DiffWindows>, files: readonly CodeExplainerFile[]): CodeExplainerDiffLayout {
  const shown = stop.step.focus?.length ? windows : framedChange(windows, diffRows(files, windows));
  const rows = diffRows(files, shown);
  if (stop.step.focus?.length) {
    return { type: "diff", ...shown, steps: focusOf(stop, rows.filter((row) => row.side !== "removed")).map((part) => ({ ...told(part), after: part.highlight })) };
  }
  const removed = rows.filter((row) => row.side === "removed");
  const added = rows.filter((row) => row.side === "added");
  const old: CodeExplainerDiffStep = removed.length ? { before: rangesOf(removed.map((row) => row.line)) } : {};
  if (!added.length) return { type: "diff", ...shown, steps: removed.length ? [{}, old] : [{}] };
  // The new lines open when the narration first names something only they contain.
  const cue = mentionsIn(stop, added).find((mention) => !rowNaming(removed, mention.name))?.cue;
  return { type: "diff", ...shown, steps: [old, { ...told({ cue }), after: rangesOf(added.map((row) => row.line)) }] };
}

/** A change that only adds or only removes is read like any other code. */
function diffLayout(stop: Told, files: readonly CodeExplainerFile[]): CodeExplainerDiffLayout {
  const { step } = stop;
  const own = windowOf(step);
  if (step.before && step.change !== "removed") return comparison(stop, { before: windowOf(step.before), after: own }, files);
  const side = step.change === "removed" ? "before" as const : "after" as const;
  const rows = diffRows(files, { [side]: own });
  const focus = focusOf(stop, rows);
  return {
    type: "diff", [side]: { ...own, endLine: own.startLine + rowsToShow(rows, focus) - 1 },
    steps: focus.map((part) => ({ ...told(part), [side]: part.highlight })),
  };
}

/** The first words of a sentence: enough to tell it from its neighbours, and short enough for a cue. */
function cueFrom(text: string): { cue?: string } {
  const words = codeExplainerWords(text);
  let count = Math.min(6, words.length);
  const cue = () => text.slice(words[0]!.start, words[count - 1]!.end);
  while (count > 0 && cue().length > CODE_EXPLAINER_LIMITS.cue) count--;
  return count ? { cue: cue() } : {};
}

/** The files the steps visit, in the order of the visits. */
const filesOf = (stops: readonly Stop[]): string[] => [...new Set(stops.map((stop) => stop.step.path))];

/** The boxes to go through to get into one of them, from the outside in. */
function wayInto(level: CodeExplainerMapLevel, id: string | undefined): CodeExplainerMapBox[] {
  for (const box of level.rows.flat()) {
    if (box.id === id) return [box];
    const further = box.inside ? wayInto(box.inside, id) : [];
    if (further.length) return [box, ...further];
  }
  return [];
}

/** The names of some boxes that have one. A box can also stand for `live-*` or for "9 other files". */
const namesOf = (boxes: readonly CodeExplainerMapBox[]): string[] => boxes.map((box) => clean(box.label)).filter((label) => !/\s|\*$/.test(label));

/** The whole repository, and the way into the part the steps are in. Says where to start, unless a file tree does so next. */
function mapScene({ kind }: CodeExplainerOutline, { name, whole, into, boxes }: CodeExplainerOutlineMap, stops: readonly Stop[], id: string, starts: boolean): CodeExplainerScene {
  const way = wayInto(whole, into);
  const names = namesOf(way);
  const paths = filesOf(stops);
  const parts = [`Here is ${clean(name)} as a whole.`];
  const steps: CodeExplainerMapStep[] = [{}];
  const say = (lead: string, rest: string, step: CodeExplainerMapStep) => { parts.push(`${lead} ${rest}.`); steps.push({ cue: lead, ...step }); };
  const inside = into === undefined ? {} : { into };
  if (into !== undefined) {
    say(kind === "change" ? "The change takes us into" : "We're going into", names.length > 3 ? `${names[0]}, and all the way down to ${names.at(-1)}` : names.join(", then ") || "one part of it", inside);
  }
  const level = (way.at(-1)?.inside ?? whole).rows.flat();
  const lit = boxes.flatMap((own) => level.find((box) => box.id === own) ?? []);
  const called = namesOf(lit);
  const some = `${spell(lit.length)} of its parts`;
  const where = paths.every((path) => boxes.includes(path)) ? paths.length === 1 ? `one file, ${stops[0]!.place}` : counted(paths.length, "file")
    : called.length < lit.length || lit.length > 3 ? some : lit.length === 1 ? called[0]! : `${some}, ${called.slice(0, -1).join(", ")} and ${called.at(-1)}`;
  say("What we'll look at is in", where, { ...inside, boxes });
  if (starts && paths.length > 1) say("We'll start with", stops[0]!.place, { ...inside, boxes: boxes.slice(0, 1) });
  return { id, title: "Where it lives", narration: parts.join(" "), layout: { type: "map", name, whole, steps } };
}

/** Where the visited files sit, or everything an update touched. */
function treeScene(outline: CodeExplainerOutline, stops: readonly Stop[], id: string): CodeExplainerScene {
  const paths = filesOf(stops);
  const change = outline.kind === "change";
  const given = outline.marks ?? [];
  const unmarked = paths.filter((path) => !given.some((mark) => mark.path === path)).map((path): CodeExplainerMark => ({ path, change: "changed" }));
  const marks = change ? [...given, ...unmarked].slice(0, CODE_EXPLAINER_LIMITS.marks) : [];
  const parts: string[] = [];
  let lead = "We'll start with";
  if (change && given.length) {
    const some = (kind: CodeExplainerChange, what: string) => {
      const count = marks.filter((mark) => mark.change === kind).length;
      return count ? [`${spell(count)} ${count === 1 ? "is" : "are"} ${what}`] : [];
    };
    const kinds = [...some("added", "new"), ...some("removed", "gone")];
    parts.push(`This update touches ${counted(marks.length, "file")}.`, ...(kinds.length ? [`${capital(kinds.join(", and "))}.`] : []));
    if (marks.length > paths.length) lead = paths.length === 1 ? "We'll look at" : `We'll look at ${spell(paths.length)} of them, starting with`;
  } else if (change) {
    parts.push(`We'll look at ${counted(paths.length, "file")} that changed.`);
  } else if (paths.length === 1) {
    lead = "All of it lives in one file,";
  } else {
    parts.push(`The code we need lives in ${counted(paths.length, "file")}.`);
    const folders = [...new Set(paths.flatMap((path) => path.split("/").slice(0, -1).map((_, index, names) => names.slice(0, index + 1).join("/"))))];
    const holding = (folder: string) => paths.filter((path) => path.startsWith(`${folder}/`)).length;
    const [home] = folders.filter((folder) => holding(folder) > paths.length / 2).sort((left, right) => holding(right) - holding(left) || right.length - left.length);
    if (home && paths.length > 2 && !clean(outline.opening ?? "").includes(home)) parts.push(holding(home) === paths.length ? `All of it is under ${home}.` : `${capital(spell(holding(home)))} of them are under ${home}.`);
  }
  return {
    id, title: change ? "What it touches" : "Where it lives", narration: [...parts, `${lead} ${stops[0]!.place}.`].join(" "),
    layout: { type: "tree", ...(marks.length ? { marks } : {}), steps: [{ paths: paths.slice(0, CODE_EXPLAINER_LIMITS.steps) }, { cue: lead, paths: [paths[0]!] }] },
  };
}

/** How the stops connect, one arrow at a time. Two boxes are not worth a scene. */
function routeScene(outline: CodeExplainerOutline, stops: readonly Stop[], files: readonly CodeExplainerFile[], id: string): CodeExplainerScene | undefined {
  const { nodes, edges, names, links } = graphOf(stops, stops, files);
  if (nodes.length < 3) return undefined;
  const first = edges.slice(0, isShort(outline) ? 3 : 5);
  const rest = edges.slice(first.length);
  const sentences = first.map((edge) => linkSentence(names.get(edge.from)!, names.get(edge.to)!, links.get(edge.id)!));
  return {
    id, title: "How the pieces connect",
    narration: ["Here is how the pieces connect.", ...sentences, ...(rest.length ? ["The other arrows show what else they lean on."] : [])].join(" "),
    layout: {
      type: "flow", nodes, edges,
      steps: [{}, ...first.map((edge, index) => ({ ...cueFrom(sentences[index]!), edges: [edge.id] })), ...(rest.length ? [{ cue: "The other arrows", edges: rest.map((edge) => edge.id) }] : [])],
    },
  };
}

/** Characters in one point of the recap. */
const RECAP_POINT = 110;
/** About ten seconds, spoken over the title card. */
const OPENING = 260;

/** A title that is too long ends at its last comma, if it has one, instead of in the middle of a thought. */
function pointOf(title: string, limit: number): string {
  const label = trimLabel(title, limit);
  const comma = label === title ? -1 : label.search(/[,;:][^,;:]*$/);
  return comma > limit / 3 ? label.slice(0, comma) : label;
}

/** What to take away from a step: what it is about, and where a tour found it. */
function recapPoint({ step, place }: Stop, change: boolean, alone: boolean): string {
  const title = clean(step.title) || place;
  // One or two words are a name rather than a statement, and so is the title of the only step.
  const explained = `${title}: ${trimSentences(step.why, RECAP_POINT)}`;
  if ((change ? title.split(" ").length <= 2 : alone) && explained.length <= RECAP_POINT) return explained;
  // `Matrix4.multiply` needs no "in Matrix4.js".
  const [stem] = baseName(step.path).split(".", 1);
  return change || (stem && title.includes(stem)) ? pointOf(title, RECAP_POINT) : `${pointOf(title, RECAP_POINT - place.length - 5)}, in ${place}`;
}

function recapScene(outline: CodeExplainerOutline, stops: readonly Stop[], id: string): CodeExplainerScene {
  const { kind, check } = outline;
  const most = isShort(outline) ? 3 : CODE_EXPLAINER_LIMITS.recapPoints;
  // Too many steps to list: keep the first, the last and an even spread between them.
  const picked = stops.length <= most ? stops : Array.from({ length: most }, (_, index) => stops[Math.round(index * (stops.length - 1) / (most - 1))]!);
  const points = [...new Set(picked.map((stop) => recapPoint(stop, kind === "change", stops.length === 1)))];
  const question = clean(check?.question ?? "");
  return {
    id, title: "What to remember",
    narration: [points.length > 1 ? "Let's go over it once more." : "Keep one thing in mind.", ...points.map(sentence), ...(question ? ["Now one for you.", sentence(question)] : [])].join(" "),
    layout: {
      type: "recap", points: points.map((text) => ({ text, ...cueFrom(text) })),
      ...(check && question ? { check: { question, ...(check.answer ? { answer: check.answer } : {}) } } : {}),
    },
  };
}

/** The title, and then where we are or what is coming. */
function introduction(outline: CodeExplainerOutline, stops: readonly Stop[], title: string, subtitle: string): string {
  const opening = trimSentences(outline.opening ?? "", OPENING, CODE_EXPLAINER_LIMITS.narration / 2);
  const coming = outline.kind === "change" ? "Here is what changed, and why it matters." : stops.length > 1 ? `We'll make ${counted(stops.length, "stop")}.` : "";
  // A title can be nothing but signs, and a scene has to say something.
  const said = [title, subtitle, opening || coming].filter((text) => codeExplainerWords(text).length);
  return said.length ? said.map(sentence).join(" ") : "Let's take a look.";
}

/**
 * Builds a whole explainer: a title card, where the code lives, how its pieces
 * connect when the outline says so, one scene for each step, and a recap. The same
 * outline always gives the same spec. Throws when the outline does not fit its
 * files, or when the narration given for a step cannot be used.
 */
export function outlineToSpec(outline: CodeExplainerOutline, files: readonly CodeExplainerFile[], options: OutlineToSpecOptions = {}): CodeExplainerSpec {
  const issues = codeExplainerOutlineIssues(outline, files);
  if (issues.length) throw new Error(`The outline is not valid.\n${issues.join("\n")}`);
  const change = outline.kind === "change";
  const kicker = change ? "What changed" : "Through the code";
  const stops = stopsOf(outline);
  const narration = { ...templateNarration(outline), ...options.narration };
  const title = trimLabel(outline.title, CODE_EXPLAINER_LIMITS.title) || kicker;
  const subtitle = trimSentences(outline.subtitle ?? "", CODE_EXPLAINER_LIMITS.subtitle);
  const taken = new Set(stops.map((stop) => stop.id));
  const { map, marks = [], paths = [] } = outline;
  const severalFiles = new Set([...filesOf(stops), ...marks.map((mark) => mark.path)]).size > 1;
  // After a map, a file tree has only one thing left to tell: what became of whole files. Without one, even a single file among its neighbours says where we are.
  const tree = map ? severalFiles && marks.length > 0 : severalFiles || (!change && paths.length > 0);
  const route = routeScene(outline, stops, files, uniqueId("scene:route", taken));
  const stepScene = (stop: Stop): CodeExplainerScene => {
    const said: Told = { ...stop, narration: narration[stop.id]! };
    const kind = changeOf(outline, stop.step);
    const comparable = kind !== undefined && (kind !== "changed" || stop.step.before !== undefined);
    return {
      id: stop.id, title: trimLabel(stop.step.title, CODE_EXPLAINER_LIMITS.sceneTitle) || stop.place, narration: said.narration, minSeconds: CODE_SECONDS,
      layout: comparable ? diffLayout(said, files) : codeLayout(said, stops, files),
    };
  };
  const spec: CodeExplainerSpec = {
    version: CODE_EXPLAINER_VERSION, title, ...(subtitle ? { subtitle } : {}), ...(outline.repo ? { repo: outline.repo } : {}), ...(outline.theme ? { theme: outline.theme } : {}),
    files: [...files], ...(outline.paths ? { paths: outline.paths } : {}),
    scenes: [
      { id: uniqueId("scene:intro", taken), title: change ? "What changed" : outline.opening ? "Where we are" : "Where we are going", narration: introduction(outline, stops, title, subtitle), minSeconds: TITLE_SECONDS, layout: { type: "title", kicker } },
      ...(map ? [mapScene(outline, map, stops, uniqueId("scene:map", taken), !tree)] : []),
      ...(tree ? [treeScene(outline, stops, uniqueId("scene:tree", taken))] : []),
      ...(route ? [route] : []),
      ...stops.map(stepScene),
      recapScene(outline, stops, uniqueId("scene:recap", taken)),
    ],
  };
  const problems = codeExplainerSpecIssues(spec);
  if (problems.length) throw new Error(`The outline does not make a valid explainer.\n${problems.join("\n")}`);
  return spec;
}
