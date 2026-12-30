/**
 * The map of a codebase, one level at a time: where its boxes, arrows and pictures are, what lights up when a learner
 * points at something, and what the note beside it says. The rules, the measures and the words are those of
 * `web/src/components/codebase/atlas`. An app only draws it.
 */
import { plateCaption, stepStart, stopsTaught, type AtlasLink, type AtlasNeighbour, type AtlasNode, type AtlasPlate, type CodebaseCourse, type PlacedBox, type PlacedLine, type PlateSpace } from "../../../shared/codebase/index.js";
import { BLANK_CAPTION, fullName, heatCaption, LEAST_PICTURE, outlineIn, pictureSpace, placeStations, PLAYING_CAPTION, routeCaption, sizeOf, smallName, spaceFor, STATE_NAMES, tracksOf, wordsIn } from "../../../web/src/components/codebase/atlas/drawing.js";
import { litBy, type Pointed, type Tie } from "../../../web/src/components/codebase/atlas/lit.js";
import { fit, pictureIn } from "../../../web/src/components/codebase/atlas/zoom.js";
import { ago, plural } from "../../../web/src/components/codebase/labels.js";
import { sentence } from "../../../web/src/components/codebase/story/words.js";
import { bankWithStory, courseWithStory } from "../../../web/src/keating/codebase/course-story.js";
import { busiestOn, heatOf, scaleOf, stretchName, warmth } from "../../../web/src/keating/codebase/heat.js";
import { blankMap, blankMapId, mapProgress, questionsIn, stationsOn } from "../../../web/src/keating/codebase/map.js";
import { practiceBank } from "../../../web/src/keating/codebase/practice.js";
import { isDue, type CodebaseProgress, type ModuleProgress } from "../../../web/src/keating/codebase/progress.js";
import { chapterAt, ticksOf } from "../../../web/src/keating/codebase/story.js";
import { askFor, code, codeAt, link, partAt, plain, some, spans, type Block, type Row } from "./blocks.js";
import type { Study } from "./desk.js";
import { folded, storyOf } from "./note.js";

const KINDS: Record<AtlasNode["kind"], string> = { repository: "Whole repository", package: "Package", folder: "Folder", group: "Group of files", file: "File" };
const KEY_FILES = 5;
/** Longer lists open on request. */
const SHOWN = 6;
const PROOFS = 12;
/** Years or months named along the time that the map shows. */
const TICKS = 9;

const bare = (text: string) => text.replace(/`([^`\n]+)`/g, "$1");
const linkKey = ({ from, to }: { from: string; to: string }) => `${from}\n${to}`;

/* What the course and the questions say about the parts */

const courses = new WeakMap<Study["course"], { made?: CodebaseCourse; failed?: boolean }>();

/** The course once it is made. `wait` makes it first, which takes a while for a repository that was never opened before. */
async function courseOf(study: Study, wait: boolean): Promise<{ course?: CodebaseCourse; isPartial: boolean }> {
	let known = courses.get(study.course);
	if (!known) courses.set(study.course, known = {});
	if (!known.made && !known.failed && (wait || study.codebase.documents.course)) {
		await study.course().then((made) => { known.made = made; }, () => { known.failed = true; });
	}
	return { ...(known.made ? { course: known.made } : {}), isPartial: !known.made && !known.failed };
}

function known(study: Study, course: CodebaseCourse | undefined, progress: CodebaseProgress) {
	const { codebase: { documents: { index, tour, questions } }, story } = study;
	const told = story.current().story;
	const bank = bankWithStory(questions, index, told);
	return { taught: { stops: course ? stopsTaught(course, tour) : [] }, bank: practiceBank(bank, course && courseWithStory(course, index, told, bank), progress) };
}

/* One level */

const says = (side: Tie["side"], { names, count }: AtlasLink, most: number) => `${side === "gives" ? "Gives" : "Takes"} ${names.length ? `${code(names.slice(0, most).join(", "))}${names.length > most ? "…" : ""}` : plural(count, "thing")}`;

/** Everything that lights up when one thing on the level is pointed at. Arrows go by their place in the list. */
function lights(plate: AtlasPlate, lines: readonly PlacedLine[], pointed: Pointed) {
	const { boxes, uses, usedBy, elsewhere, libraries, ties } = litBy(plate, pointed);
	const among = (keys: ReadonlySet<string>) => lines.flatMap(({ down, up }, at) => [down, up].some((one) => one && keys.has(linkKey(one))) ? [at] : []);
	return {
		boxes: [...boxes], uses: among(uses), usedBy: among(usedBy), elsewhere: [...elsewhere], libraries: [...libraries],
		ties: Object.fromEntries([...ties].map(([id, all]) => [id, all.map(({ side, link: one }) => says(side, one, all.length > 1 ? 3 : 6))])),
	};
}

function pictureOf({ map }: Study, box: PlacedBox, small: PlateSpace, states: ReadonlyMap<string, ModuleProgress>, unit: number) {
	const { atlas: { nodes, index } } = map;
	const node = nodes.get(box.id)!;
	const frame = { x: 0, y: 0, width: box.inner.width, height: box.inner.height };
	if (node.kind === "file") {
		return { outline: outlineIn(index.files[node.files[0]!]!, frame, unit).map(({ symbol, name, ...place }) => ({ ...place, name, isOffered: symbol.exported === true })) };
	}
	if (frame.height < LEAST_PICTURE) return {};
	const level = map.layout(box.id, small);
	const { x, y, scale } = fit(frame, level);
	return {
		x, y, scale, lines: level.lines.filter(({ implied }) => !implied).map(({ d }) => d),
		boxes: level.boxes.map((one) => ({ id: one.id, x: one.x, y: one.y, width: one.width, height: one.height, state: states.get(one.id)!.state, name: smallName(nodes.get(one.id)!.name, { width: one.width * scale, height: one.height * scale }, unit) })),
	};
}

export interface Asked { id: string; width: number; height: number; unit: number; progress: CodebaseProgress; from?: string; wait: boolean }

/** A level as it is drawn for so much room. `from` is the level that the learner comes from, for the way there. */
export async function level(study: Study, { id: asked, width, height, unit, progress, from, wait }: Asked, now = Date.now()) {
	const { map } = study;
	const { atlas } = map;
	const node = atlas.locate(asked);
	const { id } = node;
	const { course, isPartial } = await courseOf(study, wait);
	const { taught, bank } = known(study, course, progress);
	const states = mapProgress(atlas, taught, bank, progress, now);
	const space = spaceFor(Math.max(300, Math.floor(width)), Math.floor(height), unit);
	const small = pictureSpace(space, unit);
	const plate = map.plate(id);
	const layout = map.layout(id, space);
	const { nodes } = atlas;
	const quiz = blankMap(plate);
	const order = [...layout.boxes].sort((a, b) => a.y - b.y || a.x - b.x);
	const nameOf = (one: string) => nodes.get(one)!.name;
	const tied = (box: string, name: (id: string) => string) => (["uses", "is used by"] as const).map((other) => {
		const names = plate.links.filter((one) => (other === "uses" ? one.from : one.to) === box).map((one) => name(other === "uses" ? one.to : one.from));
		return names.length ? ` ${other === "uses" ? "Uses" : "Used by"} ${names.join(", ")}.` : "";
	}).join("");
	const numbered = (box: string) => `part ${order.findIndex((one) => one.id === box) + 1}`;
	const placed = placeStations(layout, stationsOn(atlas, id, taught), unit);
	const all = stationsOn(atlas, id, taught);
	const chip = (one: AtlasNode) => ({ id: one.id, name: one.name, tip: bare(one.purpose) || one.path });
	const neighbour = ({ node: one, count }: AtlasNeighbour) => ({ id: one.id, name: one.name, count, tip: `${one.path}: ${plural(count, "place")}` });
	const pointed: Pointed[] = [
		...layout.boxes.map((box) => ({ kind: "box" as const, id: box.id })), ...[...(plate.rest ? [plate.rest] : []), ...plate.around].map((one) => ({ kind: "box" as const, id: one.id })),
		...layout.lines.map((line) => ({ kind: "line" as const, id: linkKey({ from: line.above, to: line.below }) })),
		...[...plate.usedBy, ...plate.uses].map((one) => ({ kind: "elsewhere" as const, id: one.node.id })), ...plate.libraries.map((one) => ({ kind: "library" as const, id: one.name })), ...plate.doors.map((door) => ({ kind: "door" as const, id: door.box })),
	];
	const story = study.story.current().story;
	const stops = new Set(all.map(({ number }) => number)).size;
	return {
		id, kind: node.kind, name: node.name, path: node.path, purpose: node.purpose, parent: node.parent, trail: plate.trail.map(({ id: at, name }) => ({ id: at, name })), isPartial,
		width: layout.width, height: layout.height, unit,
		caption: spans(plateCaption(plate) || node.purpose), captions: { route: routeCaption(stops), blank: BLANK_CAPTION },
		modes: ["links", ...(story && heatOf(atlas, story) ? ["heat"] : []), ...(taught.stops.length ? ["route"] : []), ...(quiz ? ["blank"] : [])],
		boxes: order.map((box) => {
			const one = nodes.get(box.id)!;
			const record = states.get(box.id)!;
			const ways = plate.doors.filter((door) => door.box === box.id).map(({ entry }) => bare(entry.reason)).join(" ");
			const place = { unit, isDoor: ways !== "", longest: sizeOf(one).length };
			return {
				id: box.id, kind: one.kind, name: one.name, path: one.path, purpose: spans(one.purpose), size: sizeOf(one), state: record.state, due: record.due, ways,
				x: box.x, y: box.y, width: box.width, height: box.height, room: box.words.width, inner: { x: box.inner.x - box.x, y: box.inner.y - box.y, width: box.inner.width, height: box.inner.height },
				words: wordsIn(box, one, { ...place, isBlank: false }), blankLines: wordsIn(box, one, { ...place, isBlank: true }).lines,
				label: [`${one.name}. ${bare(one.purpose)} ${sizeOf(one)}. `, `.${ways && ` ${ways}`}${tied(box.id, nameOf)}`], blankLabel: `${sizeOf(one)}.${tied(box.id, numbered)}`,
				picture: pictureOf(study, box, small, states, unit),
			};
		}),
		lines: layout.lines.map(({ d, down, up, above, below, implied }) => ({ d, down: down !== undefined, up: up !== undefined, above, below, implied, isCircle: up !== undefined && plate.upward.has(linkKey(up)) })),
		lit: Object.fromEntries(pointed.map((one) => [`${one.kind}:${one.id}`, lights(plate, layout.lines, one)])),
		doorsSay: plate.doors.every(({ entry }) => entry.kind === "exports") ? "Its users import" : "Starts from",
		doors: plate.doors.slice(0, 3).map(({ box, path, entry, file }) => ({ box, name: entry.name, file: file ?? "", tip: `${bare(entry.reason)} ${path}` })),
		usedBy: plate.usedBy.map(neighbour), uses: plate.uses.map(neighbour), libraries: plate.libraries.map(({ name, files }) => ({ name, tip: `Imported by ${plural(files, "file")} here` })),
		beside: [...(plate.rest ? [plate.rest] : []), ...plate.around].map((one) => ({
			...chip(one), size: sizeOf(one), count: one.kind === "file" || one.kind === "group" ? 0 : one.files.length, state: states.get(one.id)!.state, stops: all.filter(({ box }) => box === one.id).map(({ number, stop }) => ({ number, title: bare(stop.title) })),
		})),
		stations: placed.map(({ station: { stop, number }, x, y }) => ({ number, x, y, id: stop.id, title: bare(stop.title), isRead: progress.stops[stop.id] !== undefined })), tracks: tracksOf(layout, placed).map(({ d, away }) => ({ d, away })),
		start: id === "" && states.get("")!.state === "untouched" ? plate.doors.find((door) => layout.boxes.some((box) => box.id === door.box))?.box ?? null : null,
		blank: quiz ? { names: quiz.names, clues: Object.fromEntries([...quiz.clues].map(([box, clue]) => [box, spans(clue)])) } : null,
		meanings: Object.entries(STATE_NAMES).map(([state, { name, means }]) => ({ state, name, means })), hasCircles: plate.upward.size > 0,
		way: from === undefined || !nodes.has(from) || from === id ? null : wayBetween(study, from, id, space, small),
	};
}

/** The camera move between two levels: which one is outside, and where it holds the picture of the other. */
function wayBetween({ map }: Study, from: string, to: string, space: PlateSpace, small: PlateSpace) {
	const [inwards, outwards] = [pictureIn(map, from, to, space, small), pictureIn(map, to, from, space, small)];
	const picture = inwards ?? outwards;
	const through = (inner: string, outer: string) => { let at: string | null = inner; let last = inner; while (at !== null && at !== outer) { last = at; at = map.atlas.nodes.get(at)!.parent; } return at === null ? "" : last; };
	return {
		isInward: inwards !== undefined, picture: picture ?? null, isAlone: small !== space || [from, to].some((id) => map.atlas.nodes.get(id)!.kind === "file"),
		/** The box of the outer level that holds the inner one, to keep the learner's place. */
		through: inwards ? through(to, from) : outwards ? through(from, to) : "",
	};
}

/* What was being changed */

/** A level through time. Every list has one entry for each step that is known. */
export function heat(study: Study, { id: asked, unit, width, height }: Pick<Asked, "id" | "unit" | "width" | "height">) {
	const { map: { atlas, layout, plate: plateOf } } = study;
	const { story } = study.story.current();
	const record = story && heatOf(atlas, story);
	if (!record || !story) return null;
	const { id } = atlas.locate(asked);
	const plate = plateOf(id);
	const space = spaceFor(Math.max(300, Math.floor(width)), Math.floor(height), unit);
	const most = scaleOf(record, plate);
	const { first, steps, span } = record;
	const known = Array.from({ length: steps - first }, (_, at) => first + at);
	const parts = [...plate.rows.flat(), ...(plate.rest ? [plate.rest] : []), ...plate.around];
	const inside = plate.rows.flat().flatMap((box) => box.kind === "file" ? [] : box.children);
	const counts = record.counts(id).slice(first);
	return {
		steps: known.length, span, most, mostSays: plural(most, "edit"), playing: PLAYING_CAPTION, knowsBeginnings: story.pulse.filesFrom === undefined,
		when: known.map((step) => stretchName(record, story, step)), captions: known.map((step) => spans(heatCaption(busiestOn(record, plate, step), stretchName(record, story, step)))),
		chapters: known.map((step) => { const era = chapterAt(story, stepStart(story.pulse, step + 1) - 1); return era ? `chapter ${story.eras.indexOf(era) + 1}, ${era.title}` : ""; }),
		edits: Object.fromEntries(parts.map((one) => [one.id, known.map((step) => record.edits(one.id, step))])),
		/** How dark a part is, in hundredths. */
		shades: Object.fromEntries([...parts.map((one) => one.id), ...inside].map((one) => [one, known.map((step) => Math.round(warmth(record.edits(one, step), most) * 100))])),
		/** The first step at which a part was there. */
		since: Object.fromEntries([...parts.map((one) => one.id), ...inside].map((one) => [one, Math.max(0, known.findIndex((step) => record.isThere(one, step)))])),
		words: Object.fromEntries(layout(id, space).boxes.map((box) => {
			const one = atlas.nodes.get(box.id)!;
			return [box.id, wordsIn(box, one, { unit, isDoor: plate.doors.some((door) => door.box === box.id), isBlank: false, longest: Math.max("not there yet".length, plural(record.peak(box.id), "edit").length) })];
		})),
		record: { counts, most: Math.max(1, ...counts), from: Math.max(0, counts.findIndex(Boolean)) },
		ticks: ticksOf(story.pulse, TICKS).filter(({ place }) => place >= first).map(({ place, ...tick }) => ({ ...tick, place: place - first })),
	};
}

/* The note beside it */

function evidence({ stops, stopsRead, answered, right, questions, due }: ModuleProgress): Block[] {
	return some<Block>(
		stops > 0 && { t: "meter", label: "Places read", value: stopsRead, max: stops }, answered > 0 && { t: "meter", label: "Latest answers right", value: right, max: answered },
		!answered && questions > 0 && { t: "text", tone: "faint", md: "You have not been asked about it yet, so there is nothing to say about what you know." },
		due > 0 && { t: "text", tone: "faint", md: `${plural(due, "answer is", "answers are")} due again.` },
	);
}

const tieTo = (what: string, id: string) => `tie:${encodeURIComponent(`${what} ${id}`)}`;
const titled = (title: string, blocks: Block[], count?: number): Block[] => blocks.length ? [{ t: "title", md: title, ...(count === undefined ? {} : { count: count.toLocaleString() }) }, ...blocks] : [];
const neighbours = (title: string, what: string, found: readonly AtlasNeighbour[]): Block[] =>
	titled(title, folded(found.map(({ node, count }) => ({ md: plain(fullName(node)), note: plural(count, "place"), go: tieTo(what, node.id) })), SHOWN), found.length);

/** The arrows of a level as a list, for whoever cannot point at one. */
function arrowsOf({ map: { atlas: { nodes } } }: Study, plate: AtlasPlate): Block[] {
	const pairs = new Map(plate.links.map(({ from, to }) => { const pair = [from, to].sort(); return [pair.join("\n"), pair] as const; }));
	const rows = [...pairs].map(([pair, ids]): Row => ({ md: ids.map((id) => plain(nodes.get(id)!.name)).join(" and "), go: tieTo("pair", pair) }));
	return rows.length ? [{ t: "fold", title: plural(rows.length, "arrow"), blocks: [{ t: "links", rows }] }] : [];
}

/** A sentence about code, in which a name that leads somewhere is a link. */
function prose({ navigator }: Study, text: string, from: string | undefined): string {
	return text.split(/(`[^`]+`)/).map((part) => {
		if (!part.startsWith("`") || part.length < 3) return plain(part);
		const inner = part.slice(1, -1);
		const name = inner.replace(/\(.*\)$/, "");
		const target = navigator.file(name) ? { path: name } : from ? navigator.definition(from, name, 1) : undefined;
		return target ? link(code(inner), codeAt(target)) : code(inner);
	}).join("");
}

/** One part: what it is for, what it is tied to, and what the learner has shown about it. */
export async function note(study: Study, { id: asked, progress, wait }: Pick<Asked, "id" | "progress" | "wait">, views: ReadonlySet<string>, now = Date.now()) {
	const { map, navigator: { index }, codebase: { documents: { tour } } } = study;
	const node = map.atlas.locate(asked);
	const plate = map.plate(node.id);
	const { course } = await courseOf(study, wait);
	const { taught, bank } = known(study, course, progress);
	const record = mapProgress(map.atlas, taught, bank, progress, now).get(node.id)!;
	const inside = node.files.map((position) => index.files[position]!);
	const paths = new Set(inside.map(({ path }) => path));
	const questions = questionsIn(map.atlas, node, bank);
	const stops = taught.stops.flatMap((stop, position) => paths.has(stop.path) ? [{ stop, number: position + 1 }] : []);
	const key = [...inside].filter(({ category }) => category === "source").sort((a, b) => b.rank - a.rank).slice(0, KEY_FILES);
	const named = progress.questions[blankMapId(node.id)];
	const name = fullName(node);
	const whole = node.kind === "repository";
	const parts = study.story.current().story?.direction.parts ?? [];
	const steps: Row[] = stops.slice(0, SHOWN).map(({ stop, number }) => ({ md: `${progress.stops[stop.id] ? "✓ " : ""}${number}\\. ${spans(stop.title)}`, go: views.has("course") ? `stop:${stop.id}` : codeAt({ path: stop.path, startLine: stop.startLine, endLine: stop.endLine }) }));
	return {
		eyebrow: [KINDS[node.kind], sizeOf(node), whole ? index.stats.lines > 0 && `${plural(index.stats.lines, "line")} of code` : node.kind !== "file" && plural(node.lines, "line")].filter(Boolean).join(" · "), title: name,
		blocks: some<Block>(
			node.purpose && { t: "text", tone: "lede", md: prose(study, node.purpose, key[0]?.path) },
			plate.doors.slice(0, 3).map(({ path, entry }): Block => ({ t: "text", glyph: "play", md: `${spans(entry.reason)} ${link(code(path), codeAt({ path, ...(entry.line ? { startLine: entry.line, endLine: entry.line } : {}) }))}` })),
			evidence(record),
			{ t: "actions", actions: some(
				questions.length > 0 && views.has("practice") && { label: `Quiz me on it (${questions.length})`, glyph: "quiz", go: `practise:${encodeURIComponent(node.path)}` },
				blankMap(plate) && { label: "Name the parts", glyph: "layers", go: "map:blank" },
				{ label: "Ask about it", glyph: "message", kind: "ghost" as const, go: askFor(whole ? "Walk me through how this repository is put together, from where it starts." : `What is \`${name}\` responsible for, and what would break if it were gone?`) },
			) },
			named && { t: "text", tone: "faint", glyph: named.right ? "check" : "quiz", md: `${named.right ? "You named every part here" : "You have not named every part here yet"}, ${ago(named.answeredAt, now)}${isDue(named, now) ? ". It is due again" : ""}.` },
			whole ? titled("What stands out", parts.length ? [{ t: "links", rows: parts.map(({ module, text }) => ({ md: module === "." ? "The top folder" : plain(module), says: spans(text), go: partAt(module) })) }] : []) : storyOf(study, node.id, views, now),
			titled("In the course", steps.length ? [{ t: "links", rows: steps }] : [], stops.length),
			titled("Start with", key.length ? [{ t: "links", rows: key.map(({ path, summary }) => ({ md: plain(path), ...(summary ? { says: spans(summary) } : {}), go: codeAt({ path }) })) }] : []),
			neighbours("Used by", "usedBy", plate.usedBy), neighbours("Uses", "uses", plate.uses),
			arrowsOf(study, plate),
			plate.libraries.length > 0 && titled("From outside", [{ t: "text", tone: "soft", md: plate.libraries.map((library) => code(library.name)).join("  ") }]),
		),
		stops: tour.stops.length,
	};
}

/** Why an arrow is there: the lines of code behind it. `what` is a `tie:` address, or `pair` with the two boxes of an arrow. */
export function why(study: Study, { id, what }: { id: string; what: string }) {
	const { map } = study;
	const { atlas: { nodes } } = map;
	const plate = map.plate(map.atlas.locate(id).id);
	const cut = what.indexOf(" ");
	const [kind, other] = [what.slice(0, cut), what.slice(cut + 1)];
	const pair = other.split("\n");
	const links = kind === "uses" ? plate.uses.find(({ node }) => node.id === other)?.links ?? [] : kind === "usedBy" ? plate.usedBy.find(({ node }) => node.id === other)?.links ?? []
		: [[pair[0], pair[1]], [pair[1], pair[0]]].flatMap(([from, to]) => plate.links.find((one) => one.from === from && one.to === to) ?? []);
	if (!links.length) return null;
	const nameOf = (one: string) => fullName(nodes.get(one)!);
	const [first] = links;
	return {
		eyebrow: `${plural(links.reduce((sum, { count }) => sum + count, 0), "place")} in the code`, title: "", says: links.map(({ from, to }) => `${nodes.get(from)!.name} uses ${nodes.get(to)!.name}`).join(", and "),
		blocks: some<Block>(
			links.flatMap((one): Block[] => some<Block>(
				{ t: "title", level: 3, md: `${link(plain(nameOf(one.from)), partAt(one.from))} uses ${link(plain(nameOf(one.to)), partAt(one.to))}` },
				one.names.length > 0 && one.count > 1 && { t: "text", tone: "faint", md: `Mostly for ${code(one.names.join(", "))}` },
				folded(one.proofs.map(({ from, line, to, names, reference }) => ({
					md: code(`${from}:${line}`), says: `${names.length ? `takes ${code(names.join(", "))}` : reference ? "refers to it" : "loads it"} from ${plain(to.split("/").pop()!)}`, go: codeAt({ path: from, startLine: line, endLine: line }),
				})), PROOFS),
				one.count > one.proofs.length && { t: "text", tone: "faint", md: `These are the ${one.proofs.length} most central of ${one.count.toLocaleString()}.` },
			)),
			{ t: "actions", actions: [{ label: "Ask about this link", glyph: "message", kind: "ghost", go: askFor(`Why does \`${nameOf(first!.from)}\` depend on \`${nameOf(first!.to)}\`? Show me the lines that matter.`) }] },
		),
	};
}

