import {
	atlasPlate, buildAtlas, layoutPlate,
	type Atlas, type AtlasNode, type AtlasPlate, type CodebaseIndex, type CodebaseQuestion, type CodebaseTour, type PlateLayout, type PlateSpace, type QuestionBank, type TourStop,
} from "../../../../shared/codebase/index.js";
import { emptyRecord, isDue, stateOf, type CodebaseProgress, type ModuleProgress } from "./progress";

/** The map of one repository, worked out as it is explored and kept for as long as its index is. */
export interface CodebaseMap {
	atlas: Atlas;
	plate(id: string): AtlasPlate;
	/** The same level always gets the same drawing for the same space, so the picture inside a box is the level it opens. */
	layout(id: string, space: PlateSpace): PlateLayout;
}

const maps = new WeakMap<CodebaseIndex, CodebaseMap>();
const SPACES_KEPT = 3;

export function codebaseMap(index: CodebaseIndex): CodebaseMap {
	let map = maps.get(index);
	if (map) return map;
	const atlas = buildAtlas(index);
	const plates = new Map<string, AtlasPlate>();
	/** Drawings for the spaces asked for last: the page's own, and the one its small pictures are made for. */
	const drawn = new Map<string, Map<string, PlateLayout>>();
	const plate = (id: string) => {
		let found = plates.get(id);
		if (!found) plates.set(id, found = atlasPlate(atlas, id));
		return found;
	};
	maps.set(index, map = {
		atlas, plate,
		layout(id, space) {
			const key = Object.values(space).join();
			let layouts = drawn.get(key);
			if (!layouts) {
				if (drawn.size >= SPACES_KEPT) drawn.delete(drawn.keys().next().value!);
				drawn.set(key, layouts = new Map());
			}
			let found = layouts.get(id);
			if (!found) layouts.set(id, found = layoutPlate(plate(id), space));
			return found;
		},
	});
	return map;
}

/** Positions of indexed files by path. */
function positions(atlas: Atlas): ReadonlyMap<string, number> {
	return new Map(atlas.index.files.map((file, position) => [file.path, position]));
}

const levels = (atlas: Atlas, position: number | undefined) => (position === undefined ? [] : atlas.chains[position]!);

/**
 * What the learner has shown about each box, added up from the stops and the
 * questions about the files inside it. A question counts for every box that
 * holds one of the lines that prove its answer.
 */
export function mapProgress(atlas: Atlas, { stops }: Pick<CodebaseTour, "stops">, bank: QuestionBank, progress: CodebaseProgress, now: number): ReadonlyMap<string, ModuleProgress> {
	const at = positions(atlas);
	const result = new Map<string, ModuleProgress>([...atlas.nodes.keys()].map((id) => [id, emptyRecord()]));
	for (const stop of stops) for (const id of levels(atlas, at.get(stop.path))) {
		const entry = result.get(id)!;
		entry.stops += 1;
		if (progress.stops[stop.id] && !progress.changed.includes(stop.id)) entry.stopsRead += 1;
	}
	for (const question of bank.questions) {
		const record = progress.questions[question.id];
		for (const id of new Set(question.citations.flatMap((citation) => levels(atlas, at.get(citation.path))))) {
			const entry = result.get(id)!;
			entry.questions += 1;
			if (!record) continue;
			entry.answered += 1;
			if (record.right) entry.right += 1;
			if (isDue(record, now)) entry.due += 1;
		}
	}
	for (const entry of result.values()) entry.state = stateOf(entry);
	return result;
}

/** The questions settled by code inside a box. */
export function questionsIn(atlas: Atlas, node: AtlasNode, bank: QuestionBank): CodebaseQuestion[] {
	const inside = new Set(node.files.map((position) => atlas.index.files[position]!.path));
	return bank.questions.filter((question) => question.citations.some((citation) => inside.has(citation.path)));
}

export interface Station {
	stop: TourStop;
	/** Its place among all the stops given, from 1. */
	number: number;
	/** The box on this level that holds the stop's code. */
	box: string;
}

/** The stops inside one box, in order, each at the part that holds its code. */
export function stationsOn(atlas: Atlas, id: string, { stops }: Pick<CodebaseTour, "stops">): Station[] {
	const at = positions(atlas);
	return stops.flatMap((stop, position) => {
		const chain = levels(atlas, at.get(stop.path));
		const depth = chain.indexOf(id);
		return depth >= 0 && chain[depth + 1] !== undefined ? [{ stop, number: position + 1, box: chain[depth + 1]! }] : [];
	});
}

export interface BlankMap {
	/** The names to put back, in alphabetical order. */
	names: string[];
	/** What each box still says about itself: its purpose, when that does not give the name away. */
	clues: ReadonlyMap<string, string>;
}

/** With fewer boxes there is nothing to work out, and with more it is a chore. */
const BLANK_BOXES = { least: 3, most: 14 };

/** A level with its names taken off, for the learner to put back; undefined when that would be no test. */
export function blankMap(plate: AtlasPlate): BlankMap | undefined {
	const boxes = plate.rows.flat();
	if (boxes.length < BLANK_BOXES.least || boxes.length > BLANK_BOXES.most) return undefined;
	const words = (name: string) => name.replace(/\.[^.]*$/, "").split(/[^\p{L}\d]+|(?<=\p{Ll})(?=\p{Lu})/u).filter((word) => word.length > 2).map((word) => word.toLowerCase());
	return {
		names: boxes.map((box) => box.name).sort((a, b) => a.localeCompare(b, "en")),
		clues: new Map(boxes.map((box) => {
			const said = box.purpose.toLowerCase();
			return [box.id, words(box.name).some((word) => said.includes(word)) ? "" : box.purpose];
		})),
	};
}

export const blankMapId = (id: string) => `map:${id || "."}`;

/** The same test as a question, so that an answer is kept and comes due again like any other. */
export function blankMapQuestion(atlas: Atlas, plate: AtlasPlate): CodebaseQuestion {
	const boxes = plate.rows.flat();
	const { index } = atlas;
	return {
		id: blankMapId(plate.node.id), kind: "structure", difficulty: boxes.length < 6 ? "easy" : boxes.length < 10 ? "medium" : "hard",
		question: {
			id: blankMapId(plate.node.id), kind: "matching", prompt: "Which part is which?",
			items: boxes.map((_, position) => `Part ${position + 1}`), choices: boxes.map((box) => ({ id: box.id, label: box.name })), correctMatches: boxes.map((box) => box.id),
		},
		citations: [], stopId: null, module: index.modules[index.files[plate.node.files[0]!]!.module]?.path ?? ".",
	};
}
