import {
	stepAt, stepStart,
	type Atlas, type CodebaseQuestion, type CodebaseStory, type QuestionBank, type StoryDirection, type StoryEra, type StoryMoment, type StoryPerson, type StoryPulse, type StoryRole, type StorySource, type StoryThread,
} from "../../../../shared/codebase/index.js";

/** One part of the repository through time: a box on the first level of the map. */
export interface Stream {
	/** Id of its box; null when the record cannot tell one part from another. */
	box: string | null;
	name: string;
	/** Changes in each step of the record. */
	counts: readonly number[];
	/** The first step it was changed in. */
	from: number;
	total: number;
}

/** The boxes around a path, from its own up to the first level; none for the repository itself, and for a folder whose files lie in several. */
function around(atlas: Atlas, path: string): string[] {
	const ids: string[] = [];
	for (let node = atlas.locate(path); node.id; node = atlas.nodes.get(node.parent!)!) ids.push(node.id);
	return ids;
}

/** The first-level box around a path; null for the repository itself, and for a folder whose files lie in several. */
export const partOf = (atlas: Atlas, path: string): string | null => around(atlas, path).at(-1) ?? null;

/** Tells whether something said about a module or a file is about a box: it lies in there, or some of it does when it lies open in several. */
function saidOf(atlas: Atlas, id: string): (path: string) => boolean {
	const { files, modules } = atlas.index;
	const own = new Set(atlas.nodes.get(id)!.files.map((position) => modules[files[position]!.module]!.path));
	return (path) => { const boxes = around(atlas, path); return boxes.length ? boxes.includes(id) : own.has(path); };
}

/** The first-level boxes a turning point changed. */
export function partsChanged(atlas: Atlas, moment: StoryMoment): Set<string> {
	return new Set([...moment.modules, ...moment.paths].flatMap((path) => partOf(atlas, path) ?? []));
}

/**
 * The record as one stream for each part, in the order the parts appeared, the
 * busier first when they came together. Where the changed files are not known
 * from the beginning, all commits together are the first stream.
 */
export function streamsOf(atlas: Atlas, story: CodebaseStory): Stream[] {
	const { pulse } = story;
	const { files, modules } = atlas.index;
	const steps = pulse.all.length;
	const total = pulse.all.reduce((sum, count) => sum + count, 0);
	const whole: Stream[] = total ? [{ box: null, name: "all of it", counts: pulse.all, from: Math.max(0, pulse.all.findIndex(Boolean)), total }] : [];
	if (!pulse.modules.length) return whole;
	const sums = new Map<string, number[]>();
	const add = (box: string, count: (step: number) => number) => {
		const sum = sums.get(box) ?? new Array<number>(steps).fill(0);
		sums.set(box, sum);
		for (let step = 0; step < steps; step += 1) sum[step]! += count(step);
	};
	const held = modules.map(() => new Map<string, number[]>());
	files.forEach((file, position) => {
		const box = atlas.chains[position]?.[1];
		if (box === undefined) return;
		const boxes = held[file.module]!;
		boxes.set(box, [...(boxes.get(box) ?? []), position]);
	});
	pulse.modules.forEach((counts, module) => {
		const boxes = held[module]!;
		for (const [box, positions] of boxes) {
			if (boxes.size === 1) { add(box, (step) => counts[step]!); continue; }
			// A small module lies open on the first level. What its files record tells its boxes apart, and no box can have more than the module had.
			const own = new Array<number>(steps).fill(0);
			for (const position of positions) {
				const changes = pulse.files[position]?.changes ?? [];
				for (let pair = 0; pair < changes.length; pair += 2) own[changes[pair]!]! += changes[pair + 1]!;
			}
			add(box, (step) => Math.min(own[step]!, counts[step]!));
		}
	});
	const parts = [...sums].flatMap(([box, counts]): Stream[] => {
		const from = counts.findIndex(Boolean);
		return from < 0 ? [] : [{ box, name: atlas.nodes.get(box)!.name, counts, from, total: counts.reduce((sum, count) => sum + count, 0) }];
	}).sort((a, b) => a.from - b.from || b.total - a.total || (a.name < b.name ? -1 : 1));
	return pulse.filesFrom === undefined ? parts : [...whole, ...parts];
}

/** Where a time falls along the record, in steps from its beginning; between two steps for a day inside one. */
export function placeOf(pulse: StoryPulse, time: string | number): number {
	const step = stepAt(pulse, time);
	const start = stepStart(pulse, step);
	const place = step + (new Date(time).getTime() - start) / (stepStart(pulse, step + 1) - start);
	return Math.min(pulse.all.length, Math.max(0, place));
}

/** A quiet part is still there, so its stream never thins to nothing. */
const THREAD = 0.05;

/**
 * How wide a stream runs for a number of changes, from 0 to 1. The square root
 * keeps a part with four changes in sight beside one with four hundred.
 */
export const streamWidth = (count: number, most: number): number => Math.max(THREAD, most ? Math.sqrt(count / most) : 0);

/** The outline of a stream, symmetrical about its middle, with a step for a unit of width and `height` units from edge to edge. */
export function streamPath(stream: Pick<Stream, "counts" | "from">, most: number, height: number): string {
	const { counts, from } = stream;
	const middle = height / 2;
	const round = (value: number) => Math.round(value * 100) / 100;
	const points: Array<[number, number]> = [[from, THREAD], ...counts.slice(from).map((count, offset): [number, number] => [from + offset + 0.5, streamWidth(count, most)]), [counts.length, THREAD]];
	const edge = (side: 1 | -1, along: Array<[number, number]>) => along.map(([x, width], position) => {
		const y = round(middle + side * width * middle);
		if (!position) return `${x} ${y}`;
		const [before, was] = along[position - 1]!;
		const half = round((before + x) / 2);
		return `C${half} ${round(middle + side * was * middle)} ${half} ${y} ${x} ${y}`;
	}).join("");
	return `M${edge(-1, points)}L${edge(1, [...points].reverse())}Z`;
}

/** Labels along the time line, about `room` of them at most, none so close to the end that it would run past it. */
export function ticksOf(pulse: StoryPulse, room: number): Array<{ place: number; label: string; year: boolean }> {
	const steps = pulse.all.length;
	const first = new Date(stepStart(pulse, 0));
	const end = stepStart(pulse, steps);
	const last = steps - (steps / room) * 0.6;
	const months = Math.max(1, (end - first.getTime()) / 2_629_800_000);
	// Whole years, halves, quarters or months: the finest that leaves room to read them.
	const every = [1, 2, 3, 6, 12, 24, 60, 120, 240].find((step) => months / step <= room) ?? 480;
	const name = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
	const ticks: Array<{ place: number; label: string; year: boolean }> = [];
	const count = first.getUTCFullYear() * 12 + first.getUTCMonth();
	for (let month = Math.ceil(count / every) * every; ; month += every) {
		const time = Date.UTC(Math.floor(month / 12), month % 12, 1);
		if (time >= end) return ticks;
		if (time < first.getTime()) continue;
		const year = month % 12 === 0;
		const place = placeOf(pulse, time);
		if (place <= last) ticks.push({ place, label: year ? String(month / 12) : name.format(time), year });
	}
}

/** A step in words: "October 2026", or "the week of 5 October 2026". */
export function stepName(pulse: StoryPulse, step: number): string {
	const time = stepStart(pulse, step);
	return pulse.step === "month"
		? new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(time)
		: `the week of ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(time)}`;
}

/** The chapter a time belongs to: the last one that had begun. */
export function chapterAt(story: CodebaseStory, time: string | number): StoryEra | undefined {
	const at = new Date(time).getTime();
	return story.eras.findLast((era) => new Date(era.from).getTime() <= at) ?? story.eras[0];
}

/** Finding what a story refers to by id. */
export interface StoryLookup {
	source(id: string): StorySource | undefined;
	person(id: string): StoryPerson | undefined;
	moment(id: string): StoryMoment | undefined;
}

const lookups = new WeakMap<CodebaseStory, StoryLookup>();

export function lookup(story: CodebaseStory): StoryLookup {
	let found = lookups.get(story);
	if (!found) {
		const [sources, people, moments] = [story.sources, story.people, story.moments].map((entries) => new Map(entries.map((entry) => [entry.id, entry]))) as [Map<string, StorySource>, Map<string, StoryPerson>, Map<string, StoryMoment>];
		lookups.set(story, found = { source: (id) => sources.get(id), person: (id) => people.get(id), moment: (id) => moments.get(id) });
	}
	return found;
}

/** Whether a turning point is a version that is told from its notes. They list what came with it, and seldom why. */
export const isFromNotes = (moment: string): boolean => moment.startsWith("release-");

/** The turning points that changed a part, oldest first. */
export function momentsIn(atlas: Atlas, story: CodebaseStory, box: string): StoryMoment[] {
	return story.moments.filter((moment) => [...moment.modules, ...moment.paths].some((path) => around(atlas, path).includes(box)));
}

/** The people whose work shows they know a part, in the order they came. */
export function peopleIn(atlas: Atlas, story: CodebaseStory, box: string): StoryPerson[] {
	const isHere = saidOf(atlas, box);
	return people(story).filter((person) => person.areas.some(isHere));
}

/** What the history says about one part of the map. */
export interface PartStory {
	/** Edits that were read, and how many of them mended something. An edit is one file changed by one commit. */
	edits: number;
	fixes: number;
	/** The last step with an edit; -1 when there is none. */
	last: number;
	/** What is happening to it, in a sentence. */
	trend?: StoryDirection["parts"][number];
	/** Work on it that is still going on. */
	threads: StoryThread[];
	/** Newest first. */
	moments: StoryMoment[];
	people: StoryPerson[];
}

export function storyOfPart(atlas: Atlas, story: CodebaseStory, id: string): PartStory {
	const isHere = saidOf(atlas, id);
	let [edits, fixes, last] = [0, 0, -1];
	for (const position of atlas.nodes.get(id)!.files) {
		const record = story.pulse.files[position];
		if (!record) continue;
		fixes += record.fixes;
		record.changes.forEach((value, at) => { if (at % 2) edits += value; else last = Math.max(last, value); });
	}
	return {
		edits, fixes, last,
		trend: story.direction.parts.find((part) => isHere(part.module)),
		threads: story.threads.filter((thread) => thread.open && thread.modules.some(isHere)),
		moments: momentsIn(atlas, story, id).reverse(),
		people: peopleIn(atlas, story, id),
	};
}

/** What the record shows someone doing here, in words that follow their name. */
export const ROLES: Record<StoryRole, string> = {
	started: "started it", maintains: "looks after it", reviews: "reviews changes", writes: "writes code", documents: "writes documentation", reports: "reports problems",
};
const ROLES_BEFORE: Record<StoryRole, string> = {
	started: "started it", maintains: "looked after it", reviews: "reviewed changes", writes: "wrote code", documents: "wrote documentation", reports: "reported problems",
};

/** Everyone, in the order they came: the one order that puts nobody above anybody. */
export function people(story: CodebaseStory): StoryPerson[] {
	return story.people.filter((person) => person.kind === "person").sort((a, b) => (a.since ?? "9999") < (b.since ?? "9999") ? -1 : 1);
}

/** Whoever did something in the last four months of the record is around, and so is whoever the repository names as looking after it. */
const AROUND = 120 * 86_400_000;

const isAround = ({ coverage, readAt }: CodebaseStory, { latest }: StoryPerson) => latest === null || Date.parse(coverage.to ?? readAt) - Date.parse(latest) < AROUND;

/** Everyone, those who are around apart from those who were here before. */
export function peopleAround(story: CodebaseStory): { around: StoryPerson[]; earlier: StoryPerson[] } {
	const everyone = people(story);
	return { around: everyone.filter((person) => isAround(story, person)), earlier: everyone.filter((person) => !isAround(story, person)) };
}

/** What someone does here, or did when they are not around any more. */
export function rolesOf(story: CodebaseStory, person: StoryPerson): string[] {
	const words = isAround(story, person) ? ROLES : ROLES_BEFORE;
	return person.roles.map((role) => words[role]);
}

/**
 * Accounts that look after it and that no commit names. Where commits carry only
 * names, as on Radicle and Tangled, each can belong to somebody who is listed
 * under another one.
 */
export function unplaced({ people }: CodebaseStory): StoryPerson[] {
	const works = ({ roles }: StoryPerson) => roles.some((role) => role !== "maintains" && role !== "reports");
	return people.some((person) => person.kind === "person" && person.handle === null && works(person)) ? people.filter((person) => person.handle !== null && person.roles.includes("maintains") && !works(person)) : [];
}

/**
 * A question about the reasons in one chapter: one that quotes something
 * written in it, not yet answered right, chosen the same way every time.
 */
export function questionIn(story: CodebaseStory, era: StoryEra, bank: QuestionBank, right: (id: string) => boolean): CodebaseQuestion | undefined {
	const here = bank.questions.filter((question) => question.kind === "why" && question.quotes?.some((quote) => quote.date && chapterAt(story, quote.date)?.id === era.id));
	return here.find((question) => !right(question.id)) ?? here[0];
}
