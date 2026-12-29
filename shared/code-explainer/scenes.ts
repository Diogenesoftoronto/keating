/**
 * One builder per scene layout. Each returns the markup of its scene and records
 * how it moves. To add a layout, add its shape to `CodeExplainerLayout`, a check
 * in the validator, and a builder here.
 */
import {
  codeExplainerWords, findCodeExplainerCue, type CodeExplainerCodeLayout, type CodeExplainerDiffLayout, type CodeExplainerGraph,
  type CodeExplainerLayout, type CodeExplainerLineRange, type CodeExplainerMapLayout, type CodeExplainerRecapLayout, type CodeExplainerScene, type CodeExplainerSpec,
  type CodeExplainerSplitLayout, type CodeExplainerTitleLayout, type CodeExplainerTreeLayout, type CodeExplainerWindow,
} from "../../packages/learner-contracts/src/code-explainer.js";
import { DETAIL_RATIO, EDGE_LABEL_SIZE, layoutFlow } from "./flow-layout.js";
import { flightBetween, PACES, planMap, type MapPlan } from "./map-layout.js";
import { EASE, type MotionTrack } from "./motion.js";
import { diffRows, PANE_PADDING, placePane, rowsInRanges, windowRows, type PaneRow, type SourceRow } from "./pane.js";
import { balanceText, escapeHtml, fitText, plainText, round, textWidth, wrapText } from "./text.js";
import { DIMMED, MAIN, TOKEN_COLOURS } from "./theme.js";
import { planSteps, type ExplainerSceneTiming } from "./timing.js";
import { buildTree, countRows, flattenRows, type TreeRow } from "./tree.js";

export interface SceneContext {
  spec: CodeExplainerSpec;
  scene: CodeExplainerScene;
  index: number;
  timing: ExplainerSceneTiming;
  track: MotionTrack;
}

interface Box { left: number; top: number; width: number; height: number }

const BORDER = 3;
const BAR = 58;
const PANE_MARGIN = 18;
/** Height of a pane that is not its rows. */
const CHROME = BORDER * 2 + BAR + PANE_MARGIN * 2;
const NOTE_WIDTH = 430;
const NOTE_SIZE = 42;
const NOTE_LINE = 52;
/** How far the hard shadow of a box in a diagram reaches. */
const SHADE = 8;

const at = (box: Partial<Box>): string => Object.entries(box).map(([side, value]) => `${side}:${round(value, 1)}px`).join(";");
const spans = (lines: readonly string[]): string => lines.map((line) => `<span>${escapeHtml(line)}</span>`).join("");
const identifier = (context: SceneContext, kind: string, index: number | string = ""): string => `s${context.index}${kind}${index}`;

const stepTimes = (context: SceneContext): number[] => planSteps(context.scene, context.timing);

/** Keeps the end of a path, which is the part that names the file. */
function shortPath(path: string, width: number, size: number): { directory: string; name: string } {
  const cut = path.lastIndexOf("/") + 1;
  const name = path.slice(cut);
  let folders = path.slice(0, cut).split("/").filter(Boolean);
  const shorten = () => folders.length === path.slice(0, cut).split("/").filter(Boolean).length ? path.slice(0, cut) : `…/${folders.map((folder) => `${folder}/`).join("")}`;
  while (folders.length && textWidth(shorten() + name, "code", size) > width) folders = folders.slice(1);
  return { directory: shorten() === "…/" && !cut ? "" : shorten(), name };
}

function pathHtml(path: string, width: number, size: number): string {
  const { directory, name } = shortPath(path, width, size);
  return `<p>${escapeHtml(directory)}<b>${escapeHtml(name)}</b></p>`;
}

interface FocusRows {
  ids: string[];
  /** Row heights while a step is on screen; `-1` is before the first one. */
  heights: (step: number) => readonly number[];
  steps: ReadonlyArray<{ at: number; rows: readonly number[] }>;
  /** Visible height of the pane. */
  view: number;
}

/** Runs of neighbouring rows, so lines that belong together share one highlight. */
function runsOf(rows: readonly number[]): Array<[first: number, last: number]> {
  const runs: Array<[number, number]> = [];
  for (const row of rows) {
    const last = runs.at(-1);
    if (last && row === last[1] + 1) last[1] = row;
    else runs.push([row, row]);
  }
  return runs;
}

/** Moves the highlight, dims what is off topic and scrolls it into view. Returns the markup of the moving parts and where each step's focus ends up. */
function focusRows(context: SceneContext, focus: FocusRows): { bands: string; edges: string; centres: number[] } {
  const { track } = context;
  const { ids, steps, view } = focus;
  const count = Math.max(0, ...steps.map((step) => runsOf(step.rows).length));
  const bands = Array.from({ length: count }, (_, index) => identifier(context, "b", index));
  const roll = identifier(context, "v");
  const thumb = identifier(context, "h");
  // Fades over the first and last row tell the viewer that more lies beyond them.
  const [above, below] = [identifier(context, "u"), identifier(context, "d")];
  const lengthAt = (step: number) => focus.heights(step).reduce((sum, height) => sum + height, 0);
  const total = Math.max(...[-1, ...steps.keys()].map(lengthAt));
  const long = total > view;
  const opensLong = lengthAt(-1) > view;
  track.rest(bands, { y: 0, height: 0, opacity: 0 });
  track.rest(ids, { opacity: 1 });
  track.rest([roll, thumb], { y: 0 });
  track.rest([above], { opacity: 0 });
  track.rest([below], { opacity: opensLong ? 1 : 0 });
  const lit = new Set<string>();
  let scroll = 0;
  const centres = steps.map((step, index) => {
    const heights = focus.heights(index);
    const tops = heights.map((_, row) => heights.slice(0, row).reduce((sum, height) => sum + height, 0));
    const end = (row: number) => tops[row]! + heights[row]!;
    const content = end(heights.length - 1);
    const first = step.rows.length ? tops[step.rows[0]!]! : scroll;
    const last = step.rows.length ? end(step.rows.at(-1)!) : scroll + Math.min(view, content);
    const room = Math.min(40, view / 8);
    const inView = first >= scroll + (scroll > 0 ? room : 0) && last <= scroll + view - (scroll + view < content ? room : 0);
    if (!inView) scroll = last - first > view - room * 2 ? first - room : (first + last) / 2 - view / 2;
    scroll = Math.max(0, Math.min(scroll, content - view));
    track.move([roll], { y: -scroll }, step.at, 0.7, EASE.glide);
    if (long) {
      track.move([thumb], { y: scroll / total * view }, step.at, 0.7, EASE.glide);
      track.move([above], { opacity: scroll > 1 ? 1 : 0 }, step.at, 0.7, EASE.glide);
      track.move([below], { opacity: scroll + view < content - 1 ? 1 : 0 }, step.at, 0.7, EASE.glide);
    }
    const runs = runsOf(step.rows);
    bands.forEach((band, position) => {
      const run = runs[position];
      if (run) {
        track.move([band], { y: tops[run[0]]!, height: end(run[1]) - tops[run[0]]! }, step.at, lit.has(band) ? 0.6 : 0, EASE.glide);
        track.move([band], { opacity: 1 }, step.at, 0.35, EASE.fade);
        lit.add(band);
      } else {
        track.move([band], { opacity: 0 }, step.at, 0.25, EASE.fade);
        lit.delete(band);
      }
    });
    const active = new Set(step.rows);
    track.move(ids.filter((_, row) => !active.size || active.has(row)), { opacity: 1 }, step.at, 0.4, EASE.fade);
    track.move(ids.filter((_, row) => active.size > 0 && !active.has(row)), { opacity: DIMMED }, step.at, 0.4, EASE.fade);
    return Math.max(0, Math.min(view, (Math.max(first, scroll) + Math.min(last, scroll + view)) / 2 - scroll));
  });
  return {
    bands: bands.map((id) => `<div class="band" id="${id}"></div>`).join(""),
    edges: long ? `<i class="fade above" id="${above}"></i><i class="fade below" id="${below}"${opensLong ? ' style="opacity:1"' : ""}></i><div class="thumb" id="${thumb}" style="height:${round(view / total * view, 1)}px"></div>` : "",
    centres,
  };
}

interface TimedNote { note?: string; at: number; centre: number }

const noteLines = (note: string, width: number): string[] => balanceText(plainText(note), "margin", NOTE_SIZE, width);
/** Left edge of a note's text, past its rule. */
const NOTE_INSET = 29;
/** Room between a pane and its notes, crossed by a tick. */
const NOTE_GAP = 58;

/** The width a scene's notes take up beside a pane when their lines are as even as they can be. */
const noteColumn = (notes: readonly (string | undefined)[]): number =>
  Math.ceil(Math.max(0, ...notes.flatMap((note) => note ? noteLines(note, NOTE_WIDTH - NOTE_INSET).map((line) => textWidth(line, "margin", NOTE_SIZE)) : []))) + NOTE_INSET + 8;

/** Margin notes beside a pane, each tied to the middle of what it is about. */
function notesBeside(context: SceneContext, pane: Box, steps: readonly TimedNote[]): string {
  const { track, timing } = context;
  const edge = pane.left + pane.width;
  const left = edge + NOTE_GAP;
  return steps.map(({ note, at: start, centre }, index) => {
    if (!note) return "";
    const lines = noteLines(note, MAIN.left + MAIN.width - left - NOTE_INSET);
    const height = lines.length * NOTE_LINE + 8;
    const middle = pane.top + BORDER + BAR + PANE_MARGIN + centre;
    const top = Math.max(MAIN.top, Math.min(MAIN.top + MAIN.height - height, middle - height / 2));
    const id = identifier(context, "n", index);
    const tick = identifier(context, "t", index);
    const until = steps[index + 1]?.at ?? timing.duration;
    track.rest([id, tick], { autoAlpha: 0 });
    track.rest([tick], { scaleX: 0 });
    track.rest([id], { x: -14 });
    track.move([tick], { autoAlpha: 1, scaleX: 1 }, start + 0.1, 0.3);
    track.move([id], { autoAlpha: 1, x: 0 }, start + 0.25, 0.4);
    if (until < timing.duration) track.move([id, tick], { autoAlpha: 0 }, until, 0.2, EASE.fade);
    return `<i class="tick" id="${tick}" style="${at({ left: edge, top: middle - 2.5, width: left - edge })}"></i><p class="note" id="${id}" style="${at({ left, top })}">${spans(lines)}</p>`;
  }).join("");
}

/** Height that the notes under a picture take, with the gap above them. */
const roomForNotes = (steps: readonly { note?: string }[], width: number): number => {
  const height = Math.max(0, ...steps.map(({ note }) => note ? noteLines(note, width - 40).length * NOTE_LINE + 8 : 0));
  return height ? height + 40 : 0;
};

/** Notes under a diagram, one at a time. */
function notesBelow(context: SceneContext, box: Pick<Box, "left" | "top" | "width">, steps: readonly { note?: string }[]): string {
  const { track, timing } = context;
  const times = stepTimes(context);
  return steps.map(({ note }, index) => {
    if (!note) return "";
    const lines = noteLines(note, box.width - 40);
    const width = Math.max(...lines.map((line) => textWidth(line, "margin", NOTE_SIZE))) + NOTE_INSET;
    const id = identifier(context, "n", index);
    const until = times[index + 1] ?? timing.duration;
    track.rest([id], { autoAlpha: 0, y: 12 });
    track.move([id], { autoAlpha: 1, y: 0 }, times[index]! + 0.2, 0.4);
    if (until < timing.duration) track.move([id], { autoAlpha: 0 }, until, 0.2, EASE.fade);
    return `<p class="note" id="${id}" style="${at({ left: box.left + (box.width - width) / 2, top: box.top })}">${spans(lines)}</p>`;
  }).join("");
}

interface SourcePane {
  path: string;
  label: string;
  rows: SourceRow[];
  steps: ReadonlyArray<{ note?: string; pick: (rows: readonly PaneRow[]) => number[]; opens?: "removed" | "added" }>;
  box: Box;
  diff: boolean;
}

function sourcePane(context: SceneContext, pane: SourcePane): string {
  const { track } = context;
  const { box, steps, diff } = pane;
  const times = stepTimes(context);
  const notes = steps.map((step) => step.note);
  const place = (width: number) => ({ widest: width, placed: placePane(pane.rows, { width: width - BORDER * 2, height: box.height - CHROME }, diff) });
  // Panes keep one width from scene to scene, unless short notes leave room that saves lines from breaking.
  const usual = place(notes.some(Boolean) ? box.width - NOTE_WIDTH - NOTE_GAP : box.width);
  const wider = notes.some(Boolean) && usual.placed.wrapped ? place(box.width - noteColumn(notes) - NOTE_GAP) : usual;
  const { widest, placed } = wider.placed.wrapped < usual.placed.wrapped ? wider : usual;
  const view = Math.min(placed.height, box.height - CHROME);
  const ids = placed.rows.map((_, index) => identifier(context, "r", index));

  // A change plays out as it is told: the old lines first, then what became of them.
  const stepOf = (side: "removed" | "added") => {
    const listed = steps.findIndex((step) => step.pick(placed.rows).some((row) => placed.rows[row]!.side === side));
    return listed < 0 ? 0 : listed;
  };
  const hasOld = placed.rows.some((row) => row.side !== "added");
  const opensAt = diff && hasOld ? stepOf("added") : -1;
  const heights = (step: number) => placed.rows.map((row) => row.side === "added" && step < opensAt ? 0 : row.height);
  if (diff) {
    const washes = ids.map((id) => `${id}w`);
    const of = (side: SourceRow["side"], list: readonly string[]) => list.filter((_, index) => placed.rows[index]!.side === side);
    track.rest(of("removed", washes), { opacity: 0 });
    track.move(of("removed", washes), { opacity: 1 }, times[stepOf("removed")]!, 0.4, EASE.fade);
    if (opensAt >= 0) {
      placed.rows.forEach((row, index) => {
        if (row.side !== "added") return;
        track.rest([ids[index]!], { height: 0 });
        track.move([ids[index]!], { height: row.height }, times[opensAt]!, 0.6, EASE.glide);
      });
    }
  }

  const focus = focusRows(context, { ids, heights, view, steps: steps.map((step, index) => ({ at: times[index]!, rows: step.pick(placed.rows) })) });
  const height = view + CHROME;
  const frame: Box = { left: box.left, top: box.top + (box.height - height) / 2, width: widest, height };
  const lines = placed.rows.map((row, index) => {
    const number = row.side === "removed" ? `data-old="${row.line}"` : `data-n="${row.line}"${row.oldLine === undefined ? "" : ` data-old="${row.oldLine}"`}`;
    const sign = !diff ? "" : row.side === "removed" ? "- " : row.side === "added" ? "+ " : "  ";
    const start = row.side === "added" && opensAt >= 0 ? 0 : row.height;
    const wash = row.side === "context" ? "" : `<b class="wash" id="${ids[index]}w"${row.side === "removed" ? ' style="opacity:0"' : ""}></b>`;
    return `<li class="line ${row.side}" id="${ids[index]}" ${number} style="height:${start}px">${wash}<span class="no" style="width:${placed.gutter}px">${sign}${row.line}</span><code>${row.html}</code></li>`;
  }).join("");
  const labelWidth = textWidth(pane.label, "code", 20);
  const html = `<div class="pane" data-path="${escapeHtml(pane.path)}" style="${at(frame)}"><div class="bar">${pathHtml(pane.path, widest - PANE_PADDING * 2 - labelWidth - 40, 23)}<span>${escapeHtml(pane.label)}</span></div>`
    + `<div class="view" style="height:${view}px;margin:${PANE_MARGIN}px 0"><div class="roll" id="${identifier(context, "v")}">${focus.bands}<ol style="font-size:${placed.size}px;line-height:${placed.lineHeight}px">${lines}</ol></div>${focus.edges}</div></div>`;
  return html + notesBeside(context, frame, notes.map((note, index) => ({ note, at: times[index]!, centre: focus.centres[index]! })));
}

const lineLabel = ({ startLine, endLine, revision }: CodeExplainerLineRange & { revision?: "before" }): string =>
  `${revision ? "before · " : ""}${startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`}`;

function codeScene(context: SceneContext, layout: CodeExplainerCodeLayout): string {
  return sourcePane(context, {
    path: layout.path, label: lineLabel(layout), rows: windowRows(context.spec.files, layout), box: MAIN, diff: false,
    steps: layout.steps.map((step) => ({ note: step.note, pick: (rows) => rowsInRanges(rows, step.highlight) })),
  });
}

function diffScene(context: SceneContext, layout: CodeExplainerDiffLayout): string {
  const rows = diffRows(context.spec.files, layout);
  const count = (sign: string, side: SourceRow["side"]) => {
    const total = rows.filter((row) => row.side === side).length;
    return total ? `${sign}${total}` : "";
  };
  const totals = [count("−", "removed"), count("+", "added")].filter(Boolean).join(" ");
  const shown = (layout.after ?? layout.before)!;
  const renamed = layout.before && layout.after && layout.before.path !== layout.after.path ? `was ${layout.before.path.slice(layout.before.path.lastIndexOf("/") + 1)} · ` : "";
  return sourcePane(context, {
    path: shown.path, label: `${renamed}${totals ? `${totals} · ` : ""}${lineLabel(shown)}`, rows, box: MAIN, diff: true,
    steps: layout.steps.map((step) => ({
      note: step.note,
      pick: (placed) => [...new Set([...rowsInRanges(placed, step.before ?? [], "before"), ...rowsInRanges(placed, step.after ?? [])])].sort((left, right) => left - right),
    })),
  });
}

function treeScene(context: SceneContext, layout: CodeExplainerTreeLayout): string {
  const { spec } = context;
  const notes = layout.steps.some((step) => step.note);
  const changes = new Map((layout.marks ?? []).map((mark) => [mark.path, mark.change]));
  const paths = [...spec.files.filter((file) => !file.revision).map((file) => file.path), ...(spec.paths ?? [])];
  const rowHeights = [50, 46, 42, 38];
  const room = MAIN.height - CHROME;
  const options = { root: layout.root, changes, maximumRows: Math.floor(room / 46) };
  const tree = buildTree(paths, layout.steps.flatMap((step) => step.paths), options);
  const rows = flattenRows(tree);
  const rowHeight = rowHeights.find((height) => height * countRows(tree) <= room) ?? rowHeights.at(-1)!;
  const size = Math.round(rowHeight * 0.61);
  const view = Math.min(room, rows.length * rowHeight);
  const times = stepTimes(context);
  const ids = rows.map((_, index) => identifier(context, "r", index));
  const inside = (row: TreeRow, path: string) => row.kind !== "more" && (row.path === path || row.path.startsWith(`${path}/`));
  const focus = focusRows(context, {
    ids, view, heights: () => rows.map(() => rowHeight),
    steps: layout.steps.map((step, index) => ({ at: times[index]!, rows: rows.flatMap((row, position) => step.paths.some((path) => inside(row, path)) ? [position] : []) })),
  });
  const width = MAIN.width - NOTE_WIDTH - NOTE_GAP;
  const frame: Box = { left: notes ? MAIN.left : MAIN.left + (MAIN.width - width) / 2, top: MAIN.top + (MAIN.height - view - CHROME) / 2, width, height: view + CHROME };
  const indent = Math.round(size * 1.35);
  const list = (entries: readonly TreeRow[]): string => entries.map((row) => {
    const index = rows.indexOf(row);
    const cut = row.name.lastIndexOf("/") + 1;
    const name = row.kind === "more" ? `<span class="more">${escapeHtml(row.name)}</span>`
      : row.kind === "directory" ? `<span class="name dir">${escapeHtml(row.name)}/</span>`
      : `<span class="name"><span class="dir">${escapeHtml(row.name.slice(0, cut))}</span>${escapeHtml(row.name.slice(cut))}</span>`;
    const change = row.change ? `<span class="tag ${row.change}">${row.change}</span>` : "";
    const path = row.path ? ` data-path="${escapeHtml(row.path)}"` : "";
    const nested = row.children.length ? `<ul><i class="guide" style="${at({ left: PANE_PADDING + indent * row.depth + size * 0.4, top: rowHeight, height: countRows(row.children) * rowHeight })}"></i>${list(row.children)}</ul>` : "";
    return `<li><div class="row${row.change === "removed" ? " gone" : ""}" id="${ids[index]}"${path} style="height:${rowHeight}px;padding-left:${PANE_PADDING + indent * row.depth}px">${name}${change}</div>${nested}</li>`;
  }).join("");
  const summary = (["added", "changed", "removed"] as const).flatMap((change) => {
    const count = [...changes.values()].filter((value) => value === change).length;
    return count ? [`${count} ${change}`] : [];
  }).join(" · ");
  const heading = layout.root ?? spec.repo?.name ?? spec.title;
  const html = `<div class="board" style="${at(frame)}"><div class="bar"><p><b>${escapeHtml(heading)}</b></p><span>${summary}</span></div>`
    + `<div class="view" style="height:${view}px;margin:${PANE_MARGIN}px 0"><div class="roll" id="${identifier(context, "v")}">${focus.bands}<div class="tree" style="font-size:${size}px"><ul>${list(tree)}</ul></div></div>${focus.edges}</div></div>`;
  return html + (notes ? notesBeside(context, frame, layout.steps.map((step, index) => ({ note: step.note, at: times[index]!, centre: focus.centres[index]! }))) : "");
}

/** The boxes and arrows of one level of a map. The levels inside its boxes are drawn small, as the shapes they will have. */
function levelSvg(plans: ReadonlyMap<string, MapPlan>, plan: MapPlan, id: string, view: { width: number; height: number }, visible: boolean): string {
  const { place, type } = plan;
  const turned = (picture: { x: number; y: number; scale: number }) => `translate(${round(picture.x)} ${round(picture.y)}) scale(${round(picture.scale, 5)})`;
  const rect = (name: string, box: { x: number; y: number; width: number; height: number }, grow = 0) => `<rect class="${name}" x="${round(box.x + grow, 1)}" y="${round(box.y + grow, 1)}" width="${round(box.width, 1)}" height="${round(box.height, 1)}"/>`;
  const text = (name: string, lines: readonly string[], x: number, y: number, size: number, line: number) => lines.map((entry, index) =>
    `<text class="${name}" x="${round(x, 1)}" y="${round(y + (index + 0.5) * line + size * 0.35, 1)}" font-size="${round(size, 1)}">${escapeHtml(entry)}</text>`).join("");
  const small = plan.inside.map(({ id: inner, picture }) => {
    const level = plans.get(inner)!;
    return `<g class="small" transform="${turned(picture)}"><g transform="${turned(level.place)}">${level.lines.map((line) => `<path d="${line.d}"/>`).join("")}${level.boxes.map((box) => rect("", box)).join("")}</g></g>`;
  }).join("");
  const lines = plan.lines.map(({ from, to, d, heads }, index) => {
    const head = (end: boolean, side: string) => end ? ` marker-${side}="url(#${id}h)"` : "";
    return `<path class="link" id="${id}w${index}" data-from="${escapeHtml(from)}" data-to="${escapeHtml(to)}" d="${d}"${head(heads.from, "start")}${head(heads.to, "end")}/>`;
  }).join("");
  const boxes = plan.boxes.map((box, index) => `<g id="${id}b${index}" data-box="${escapeHtml(box.id)}">${rect("box", box)}<g class="on" id="${id}b${index}o">${rect("shade-on", box, SHADE)}${rect("box-on", box)}</g>`
    + `${text("name", box.name, box.words.x, box.words.y, type.name, type.nameLine)}${text("detail", box.purpose, box.words.x, box.words.y + box.name.length * type.nameLine, type.purpose, type.purposeLine)}</g>`).join("");
  return `<svg class="level" id="${id}" width="${view.width}" height="${view.height}" viewBox="0 0 ${view.width} ${view.height}"${visible ? ' style="visibility:inherit;opacity:1"' : ""}>`
    + `<defs><marker id="${id}h" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 .8L8 4L0 7.2z"/></marker></defs>`
    + `<rect class="ground" width="${view.width}" height="${view.height}"/><g transform="${turned(place)}">${lines}${boxes}${small}</g></svg>`;
}

/** Names on the way to a level, without the first ones when they do not all fit. */
function trailText(names: readonly string[], size: number, width: number): string {
  const from = names.findIndex((_, index) => textWidth(`${index ? "… › " : ""}${names.slice(index).join(" › ")}`, "code", size) <= width);
  const shown = names.slice(from < 0 ? -1 : from);
  return `${shown.length < names.length ? "… › " : ""}${shown.slice(0, -1).map((name) => `${escapeHtml(name)} › `).join("")}<b>${escapeHtml(shown.at(-1)!)}</b>`;
}

/** A window onto the map. Going into a box, the camera flies until the small drawing in it is the level on screen. */
function mapScene(context: SceneContext, layout: CodeExplainerMapLayout): string {
  const { track, timing } = context;
  const { steps } = layout;
  const below = roomForNotes(steps, MAIN.width);
  const view = { width: MAIN.width - BORDER * 2, height: MAIN.height - BORDER * 2 - BAR - below };
  const plans = planMap(layout.whole, layout.name, view);
  const times = stepTimes(context);
  const order = [...plans.keys()];
  const level = (id: string) => identifier(context, "l", order.indexOf(id));
  const trail = (id: string) => identifier(context, "w", order.indexOf(id));
  const boxOf = (plan: MapPlan, id: string) => `${level(plan.id)}b${plan.boxes.findIndex((box) => box.id === id)}`;
  const first = steps[0]!.into ?? "";
  const seen = new Set([first]);
  const see = (id: string) => {
    const plan = plans.get(id)!;
    seen.add(id);
    track.rest([level(id), trail(id)], { autoAlpha: 0 });
    track.rest(plan.boxes.map((box) => boxOf(plan, box.id)), { opacity: 1 });
    track.rest(plan.boxes.map((box) => `${boxOf(plan, box.id)}o`), { opacity: 0 });
    track.rest(plan.lines.map((_, index) => `${level(id)}w${index}`), { opacity: 1 });
  };
  see(first);
  track.rest([level(first), trail(first)], { autoAlpha: 1 });

  /** Lights some boxes of a level and dims the rest of it. */
  const light = (id: string, lit: readonly string[], start: number) => {
    const plan = plans.get(id)!;
    const active = new Set(lit);
    const boxes = plan.boxes.map((box) => ({ own: boxOf(plan, box.id), on: active.has(box.id) }));
    const bright = (on: boolean) => !active.size || on;
    const lines = plan.lines.map((line, index) => ({ own: `${level(id)}w${index}`, on: active.has(line.from) && active.has(line.to) }));
    for (const on of [true, false]) {
      track.move(boxes.filter((box) => box.on === on).map((box) => `${box.own}o`), { opacity: on ? 1 : 0 }, start, 0.3, EASE.fade);
      track.move([...boxes, ...lines].filter((part) => bright(part.on) === on).map((part) => part.own), { opacity: on ? 1 : DIMMED }, start, 0.3, EASE.fade);
    }
  };

  let here = first;
  steps.forEach((step, index) => {
    const start = times[index]!;
    const there = step.into ?? "";
    // The flight ends early enough for what it leads to before the next step begins.
    const hops = flightBetween(plans, here, there, (times[index + 1] ?? timing.duration) - start - 0.4);
    for (const { outer, inner, inward, picture, at: after, duration, pace } of hops) {
      const begin = start + after;
      for (const id of [outer, inner]) if (!seen.has(id)) see(id);
      const [around, inside] = [level(outer), level(inner)];
      const spot = (x: number, y: number, scale: number) => ({ x: round(x, 3), y: round(y, 3), scale: round(scale, 3) });
      const [still, small] = [spot(0, 0, 1), spot(picture.x, picture.y, picture.scale)];
      const large = spot(-picture.x / picture.scale, -picture.y / picture.scale, 1 / picture.scale);
      const zoom = [inward ? large.scale : small.scale, pace] as const;
      // The one that is not on screen can be put anywhere.
      track.rest([around], inward ? still : large);
      track.rest([inside], inward ? small : still);
      track.move([around], inward ? large : still, begin, duration, zoom);
      track.move([inside], inward ? still : small, begin, duration, zoom);
      /** When the camera is some part of the way in, whichever way it goes. */
      const when = (part: number) => begin + duration * PACES[pace](inward ? part : 1 - part);
      const fade = (ids: string[], shows: boolean, from: number, to: number) => {
        const [one, other] = [when(from), when(to)];
        track.move(ids, { autoAlpha: shows === inward ? 1 : 0 }, Math.min(one, other), Math.abs(other - one), EASE.steady);
      };
      fade([inside], true, 0.08, 0.6);
      fade([around], false, 0.42, 0.92);
      fade([trail(outer)], false, 0.4, 0.55);
      fade([trail(inner)], true, 0.45, 0.6);
      if (inward) light(outer, [inner], begin - (after ? 0.3 : 0));
    }
    const last = hops.at(-1);
    light(there, step.boxes ?? [], last ? start + last.at + last.duration - 0.1 : start);
    here = there;
  });

  const shown = order.filter((id) => seen.has(id)).map((id) => plans.get(id)!);
  const names = shown.map((plan) => `<p id="${trail(plan.id)}"${plan.id === first ? "" : ' style="visibility:hidden;opacity:0"'}>${trailText(plan.trail, 23, MAIN.width - 100)}</p>`).join("");
  return `<div class="board map" style="${at({ ...MAIN, height: MAIN.height - below })}"><div class="bar">${names}</div><div class="view" style="height:${view.height}px">${shown.map((plan) => levelSvg(plans, plan, level(plan.id), view, plan.id === first)).join("")}</div></div>`
    + (below ? notesBelow(context, { left: MAIN.left, top: MAIN.top + MAIN.height - below + 40, width: MAIN.width }, steps) : "");
}

/** A diagram with its notes underneath, centred in `box` as one group. */
function flowDiagram(context: SceneContext, graph: CodeExplainerGraph, steps: readonly { note?: string; nodes?: string[]; edges?: string[] }[], box: Box): string {
  const { track } = context;
  const below = roomForNotes(steps, box.width);
  // Every box casts a shadow past its right and lower edge.
  const area = { width: box.width - SHADE, height: box.height - below - SHADE };
  const plan = layoutFlow({
    nodes: graph.nodes.map((entry) => ({ ...entry, label: plainText(entry.label) })),
    edges: graph.edges.map((entry) => entry.label ? { ...entry, label: plainText(entry.label) } : entry),
  }, area);
  const drawn = { top: plan.bounds.y * plan.scale, height: plan.bounds.height * plan.scale + SHADE };
  const top = box.top + (box.height - drawn.height - below) / 2;
  const times = stepTimes(context);
  const node = (id: string) => identifier(context, "g", graph.nodes.findIndex((entry) => entry.id === id));
  const edge = (id: string) => identifier(context, "e", graph.edges.findIndex((entry) => entry.id === id));
  // Everything that dims, each with the part of the walk it belongs to.
  const parts = [
    ...graph.nodes.map((entry) => ({ id: node(entry.id), owner: node(entry.id) })),
    ...graph.edges.flatMap((entry) => [edge(entry.id), ...(entry.label ? [`${edge(entry.id)}l`] : [])].map((id) => ({ id, owner: edge(entry.id) }))),
  ];
  track.rest(parts.map((part) => part.id), { opacity: 1 });
  track.rest(graph.nodes.map((entry) => `${node(entry.id)}o`), { opacity: 0 });
  track.rest(graph.edges.flatMap((entry) => [`${edge(entry.id)}w`, `${edge(entry.id)}a`]), { opacity: 0 });
  track.rest(graph.edges.map((entry) => `${edge(entry.id)}w`), { strokeDashoffset: 1 });
  const visited = new Set<string>();
  let lit = new Set<string>();
  steps.forEach((step, index) => {
    const start = times[index]!;
    const activeEdges = graph.edges.filter((entry) => step.edges?.includes(entry.id));
    const activeNodes = new Set([...(step.nodes ?? []), ...activeEdges.flatMap((entry) => [entry.from, entry.to])]);
    const overview = !activeNodes.size;
    for (const id of activeNodes) visited.add(node(id));
    for (const entry of activeEdges) visited.add(edge(entry.id));
    // Where the walk has been stays readable; where it has yet to go waits in the background.
    const shows = (part: { owner: string }) => overview || visited.has(part.owner);
    track.move(parts.filter(shows).map((part) => part.id), { opacity: 1 }, start, 0.4, EASE.fade);
    track.move(parts.filter((part) => !shows(part)).map((part) => part.id), { opacity: DIMMED }, start, 0.4, EASE.fade);
    const arrives = new Set(activeEdges.map((entry) => entry.to));
    const leaves = new Set(activeEdges.map((entry) => entry.from));
    for (const entry of graph.nodes) {
      const active = activeNodes.has(entry.id);
      // A node at the far end of an arrow lights up when the arrow reaches it.
      const delay = active && arrives.has(entry.id) && !leaves.has(entry.id) ? 0.55 : 0;
      track.move([`${node(entry.id)}o`], { opacity: active ? 1 : 0 }, start + delay, 0.3, EASE.fade);
    }
    const next = new Set(activeEdges.map((entry) => entry.id));
    for (const entry of graph.edges) {
      const id = edge(entry.id);
      if (next.has(entry.id) && !lit.has(entry.id)) {
        track.move([`${id}w`], { opacity: 1 }, start, 0, EASE.steady);
        track.move([`${id}w`], { strokeDashoffset: 0 }, start, 0.6, EASE.glide);
        track.move([`${id}a`], { opacity: 1 }, start + 0.5, 0.15, EASE.fade);
      } else if (!next.has(entry.id) && lit.has(entry.id)) {
        track.move([`${id}w`, `${id}a`], { opacity: 0 }, start, 0.3, EASE.fade);
        track.move([`${id}w`], { strokeDashoffset: 1 }, start + 0.3, 0, EASE.steady);
      }
    }
    lit = next;
  });

  const detailSize = round(plan.size * DETAIL_RATIO, 1);
  const lineHeight = plan.size * 1.25;
  const nodes = plan.nodes.map((entry) => {
    const id = node(entry.id);
    const { x, y, width, height } = entry;
    const middle = x + width / 2;
    const block = entry.label.length * lineHeight + (entry.detail ? detailSize * 1.25 + 8 : 0);
    const top = y + (height - block) / 2;
    const rect = (name: string, dx = 0) => `<rect class="${name}" x="${round(x + dx, 1)}" y="${round(y + dx, 1)}" width="${width}" height="${height}"/>`;
    const text = entry.label.map((line, index) => `<text x="${round(middle, 1)}" y="${round(top + (index + 0.78) * lineHeight, 1)}" text-anchor="middle" font-size="${plan.size}" font-weight="700">${escapeHtml(line)}</text>`).join("");
    const detail = entry.detail ? `<text class="detail" x="${round(middle, 1)}" y="${round(y + (height + block) / 2 - detailSize * 0.3, 1)}" text-anchor="middle" font-size="${detailSize}">${escapeHtml(entry.detail)}</text>` : "";
    return `<g id="${id}" data-node="${escapeHtml(entry.id)}">${rect("shade", SHADE)}${rect("box")}<g class="on" id="${id}o">${rect("shade-on", SHADE)}${rect("box-on")}</g>${text}${detail}</g>`;
  }).join("");
  const edges = plan.edges.map((entry) => {
    const id = edge(entry.id);
    const head = (name: string, reach: number, half: number) => `<path class="${name}" d="M${round(entry.tip.x, 1)} ${round(entry.tip.y, 1)}l${-reach} ${-half}v${half * 2}z" transform="rotate(${entry.angle} ${round(entry.tip.x, 1)} ${round(entry.tip.y, 1)})"/>`;
    return `<g id="${id}" data-edge="${escapeHtml(entry.id)}"><path class="wire" d="${entry.path}"/>${head("head-off", 17, 9)}<path class="wire-on on" id="${id}w" pathLength="1" stroke-dasharray="1 1" stroke-dashoffset="1" d="${entry.path}"/><g class="on" id="${id}a">${head("head-on", 24, 14)}</g></g>`;
  }).join("");
  const labels = plan.edges.map((entry) => {
    if (!entry.label) return "";
    const { x, y, width, height, lines } = entry.label;
    // The plate keeps covering the line while its words dim.
    return `<rect class="plate" x="${round(x, 1)}" y="${round(y, 1)}" width="${width}" height="${height}"/><g id="${edge(entry.id)}l">${lines.map((line, index) => `<text x="${round(x + width / 2, 1)}" y="${round(y + 24 + index * 26, 1)}" text-anchor="middle" font-size="${EDGE_LABEL_SIZE}" font-weight="600">${escapeHtml(line)}</text>`).join("")}</g>`;
  }).join("");
  const place = at({ left: box.left, top: top - drawn.top, ...area });
  return `<svg class="flow" style="${place}" viewBox="0 0 ${round(area.width / plan.scale, 1)} ${round(area.height / plan.scale, 1)}">${edges}${labels}${nodes}</svg>`
    + (below ? notesBelow(context, { left: box.left, top: top + drawn.height + 40, width: box.width }, steps) : "");
}

function splitScene(context: SceneContext, layout: CodeExplainerSplitLayout): string {
  const width = 1120;
  const left = MAIN.left + width + 64;
  const window: CodeExplainerWindow = layout.code;
  return sourcePane(context, {
    path: window.path, label: lineLabel(window), rows: windowRows(context.spec.files, window), box: { ...MAIN, width }, diff: false,
    steps: layout.steps.map((step) => ({ pick: (rows) => rowsInRanges(rows, step.highlight) })),
  }) + flowDiagram(context, layout.flow, layout.steps, { ...MAIN, left, width: MAIN.left + MAIN.width - left });
}

function recapScene(context: SceneContext, layout: CodeExplainerRecapLayout): string {
  const { track, scene, timing } = context;
  const times = stepTimes(context);
  const asks = layout.check;
  const width = asks ? 1010 : MAIN.width;
  const textWidthLimit = width - 84;
  const gap = 34;
  const sizes = [44, 40, 37, 34, 31];
  const set = (size: number) => layout.points.map((point) => wrapText(plainText(point.text), "code", size, textWidthLimit));
  const heightOf = (size: number) => set(size).reduce((sum, lines) => sum + lines.length * size * 1.36, 0) + (layout.points.length - 1) * gap;
  const size = sizes.find((candidate) => heightOf(candidate) <= MAIN.height) ?? sizes.at(-1)!;
  const line = size * 1.36;
  let top = MAIN.top + (MAIN.height - heightOf(size)) / 2;
  const points = set(size).map((lines, index) => {
    const id = identifier(context, "p", index);
    track.rest([id], { autoAlpha: 0, x: -20 });
    track.move([id], { autoAlpha: 1, x: 0 }, Math.max(0.2, times[index]! - (index ? 0 : 0.4)), 0.5);
    const html = `<li class="point" id="${id}" style="visibility:hidden;opacity:0;${at({ left: MAIN.left, top })}"><b class="num" style="margin-top:${round((line - 44) / 2, 1)}px">${index + 1}</b><p class="lines" style="font-size:${size}px;line-height:${round(line, 1)}px">${spans(lines)}</p></li>`;
    top += lines.length * line + gap;
    return html;
  }).join("");
  if (!asks) return `<ol>${points}</ol>`;
  const left = MAIN.left + width + 60;
  const box = MAIN.left + MAIN.width - left;
  const question = fitText(plainText(asks.question), "margin", [52, 48, 44, 40], box - 82, 7);
  const questionLine = Math.round(question.size * 1.22);
  const height = 34 * 2 + 46 + 22 + question.lines.length * questionLine + 6;
  // The question appears as it is asked, or once the points are made.
  const words = codeExplainerWords(asks.question).slice(0, 4).map((word) => word.text).join(" ");
  const spoken = findCodeExplainerCue(scene.narration, words);
  const last = times.at(-1)!;
  const start = Math.min(timing.duration - 1, Math.max(last + 0.8, spoken >= 0 ? timing.words[spoken]!.s - timing.start - 0.2 : last + (timing.duration - last) * 0.45));
  const id = identifier(context, "q");
  track.rest([id], { autoAlpha: 0, y: 24 });
  track.move([id], { autoAlpha: 1, y: 0 }, start, 0.55);
  return `<ol>${points}</ol><div class="ask" id="${id}" style="visibility:hidden;opacity:0;${at({ left, top: MAIN.top + (MAIN.height - height) / 2, width: box, height })}"><p class="kicker">Check yourself</p><p class="lines" style="font-size:${question.size}px;line-height:${questionLine}px">${spans(question.lines)}</p></div>`;
}

const linesOf = (window: CodeExplainerWindow): number => window.endLine - window.startLine + 1;

/** The fullest windows of code an explainer shows, one per file, ending with the fullest. */
function fullestWindows(spec: CodeExplainerSpec, count: number): CodeExplainerWindow[] {
  const windows = spec.scenes.flatMap(({ layout }): CodeExplainerWindow[] => layout.type === "code" ? [layout] : layout.type === "split" ? [layout.code]
    : layout.type === "diff" ? layout.after ? [layout.after] : [{ ...layout.before!, revision: "before" }] : []);
  return windows.sort((left, right) => linesOf(right) - linesOf(left))
    .filter((window, index, all) => all.findIndex((other) => other.path === window.path) === index).slice(0, count).reverse();
}

const SHEET_ROWS = 32;
/** Borders and title bar of a sheet. */
const SHEET_CHROME = 52;

/** A page of code too small to read, drawn from the real lines, to show what the explainer is about to open. */
function sheet(context: SceneContext, window: CodeExplainerWindow, box: { left: number; top: number; height: number }, index: number): string {
  const [columnWidth, rowHeight, bar] = [6.2, 15, 7];
  const shapes = new Map<string, string>();
  windowRows(context.spec.files, window).slice(0, SHEET_ROWS).forEach((row, line) => {
    let column = 0;
    for (const token of row.tokens) {
      for (const part of token.text.replace(/\t/g, "  ").split(/(\s+)/)) {
        if (part.trim() && column < 72) {
          const kind = token.kind ?? "plain";
          const width = Math.min(part.length, 72 - column) * columnWidth - 2;
          shapes.set(kind, `${shapes.get(kind) ?? ""}M${round(column * columnWidth, 1)} ${line * rowHeight}h${round(width, 1)}v${bar}h${round(-width, 1)}z`);
        }
        column += part.length;
      }
    }
  });
  const id = identifier(context, "m", index);
  context.track.rest([id], { y: 0, opacity: 1 });
  const paths = [...shapes].map(([kind, d]) => `<path fill="${TOKEN_COLOURS[kind] ?? "#dcefe0"}" opacity=".85" d="${d}"/>`).join("");
  return `<div class="sheet" id="${id}" style="${at(box)}"><div class="bar">${pathHtml(window.path.slice(window.path.lastIndexOf("/") + 1), 420, 19)}</div><svg width="464" height="${box.height - SHEET_CHROME}" viewBox="-20 -18 464 ${box.height - SHEET_CHROME}">${paths}</svg></div>`;
}

function titleScene(context: SceneContext, layout: CodeExplainerTitleLayout): string {
  const { spec, track } = context;
  const heading = plainText(layout.heading ?? spec.title);
  const subheading = layout.subheading ?? (layout.heading === undefined ? spec.subtitle : undefined);
  const windows = fullestWindows(spec, 3);
  const width = windows.length ? 1040 : 1500;
  const title = fitText(heading, "display", [128, 116, 104, 92, 82, 72], width, 3);
  const lines = subheading ? wrapText(plainText(subheading), "code", 33, Math.min(width, 980)) : [];
  const { name, commit, baseCommit } = spec.repo ?? {};
  const short = (id: string) => /^[0-9a-f]{12,}$/.test(id) ? id.slice(0, 7) : id;
  const versions = [baseCommit, commit].filter((id): id is string => Boolean(id)).map(short).join(" to ");
  const from = name ? `<p class="from"><b>${escapeHtml(name)}</b>${versions ? `<span>${escapeHtml(versions)}</span>` : ""}</p>` : "";
  const parts = ["k", "h", "l"].map((part) => identifier(context, part));
  // The first frame is also the poster, so the heading is there from the start and only the supporting parts arrive.
  if (context.index > 0) {
    track.rest(parts, { opacity: 0, y: 26 });
    parts.forEach((id, index) => track.move([id], { opacity: 1, y: 0 }, 0.1 + index * 0.12, 0.6));
  }
  const hidden = context.index > 0 ? ' style="opacity:0"' : "";
  const height = SHEET_CHROME + 36 + Math.min(SHEET_ROWS, Math.max(16, ...windows.map(linesOf))) * 15;
  const [across, down] = [52, 74];
  const behind = windows.length - 1;
  const sheets = windows.map((window, index) => sheet(context, window, { left: 1250 + (behind - index) * across - behind * 20, top: 500 - (height + behind * down) / 2 + index * down, height }, index)).join("");
  windows.forEach((_, index) => {
    const id = identifier(context, "m", index);
    track.move([id], { y: -14 }, 0.2 + index * 0.1, Math.max(2, context.timing.duration - 0.6), "sine.inOut");
  });
  return `<div class="cover"${windows.length ? "" : ' style="width:1728px"'}>${layout.kicker ? `<p class="kicker" id="${parts[0]}"${hidden}>${escapeHtml(plainText(layout.kicker))}</p>` : ""}`
    + `<h1 id="${parts[1]}" class="lines-h" style="font-size:${title.size}px;line-height:${Math.round(title.size * 1.04)}px${context.index > 0 ? ";opacity:0" : ""}">${title.lines.map(escapeHtml).join("<br>")}</h1>`
    + `<div id="${parts[2]}"${hidden}>${lines.length ? `<p class="lines">${spans(lines)}</p>` : ""}${from}</div></div>${sheets}`;
}

/** The chapter heading above every scene but a title card, which has its own. */
function chapterHead(context: SceneContext, chapter: number): string {
  const title = fitText(plainText(context.scene.title), "display", [52, 46, 40, 35], 1240, 1);
  const { repo } = context.spec;
  return `<header class="head"><b class="num">${String(chapter).padStart(2, "0")}</b><h2 style="font-size:${title.size}px">${escapeHtml(title.lines.join(" "))}</h2>${repo ? `<span class="repo">${escapeHtml(repo.name.slice(0, 28))}</span>` : ""}</header>`;
}

function layoutHtml(context: SceneContext, layout: CodeExplainerLayout): string {
  switch (layout.type) {
    case "title": return titleScene(context, layout);
    case "map": return mapScene(context, layout);
    case "tree": return treeScene(context, layout);
    case "code": return codeScene(context, layout);
    case "diff": return diffScene(context, layout);
    case "flow": return flowDiagram(context, layout, layout.steps, MAIN);
    case "split": return splitScene(context, layout);
    case "recap": return recapScene(context, layout);
  }
}

export function sceneHtml(context: SceneContext): string {
  const { layout } = context.scene;
  const chapter = context.spec.scenes.slice(0, context.index + 1).filter((scene) => scene.layout.type !== "title").length;
  return (layout.type === "title" ? "" : chapterHead(context, chapter)) + layoutHtml(context, layout);
}
