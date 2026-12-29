import { linkKey, type AtlasLink, type AtlasPlate } from "../../../../../shared/codebase/index.js";

/** What the learner is pointing at. */
export interface Pointed {
	kind: "box" | "line" | "elsewhere" | "library" | "door";
	id: string;
}

/** Marks an element as something that can be pointed at. */
export const pointAt = (kind: Pointed["kind"], id: string) => ({ "data-point": `${kind}:${id}` });

/** Reads that mark back from whatever is under the pointer or has the focus. */
export function pointedFrom(target: EventTarget | null): Pointed | undefined {
	const mark = (target as Partial<Element> | null)?.closest?.<HTMLElement | SVGElement>("[data-point]")?.dataset.point;
	const colon = mark?.indexOf(":") ?? -1;
	return mark && colon > 0 ? { kind: mark.slice(0, colon) as Pointed["kind"], id: mark.slice(colon + 1) } : undefined;
}

/** What one box gives to, or takes from, the thing pointed at. */
export interface Tie {
	side: "gives" | "takes";
	link: AtlasLink;
}

/** Everything on a level that is tied to one thing on it. */
export interface Lit {
	boxes: ReadonlySet<string>;
	/** Links the pointed-at box has to others, by `linkKey`. */
	uses: ReadonlySet<string>;
	/** Links others have to it. */
	usedBy: ReadonlySet<string>;
	elsewhere: ReadonlySet<string>;
	libraries: ReadonlySet<string>;
	/** By box id. */
	ties: ReadonlyMap<string, Tie[]>;
}

export function litBy(plate: AtlasPlate, pointed: Pointed): Lit {
	const { kind, id } = pointed;
	const boxes = new Set<string>();
	const uses = new Set<string>();
	const usedBy = new Set<string>();
	const elsewhere = new Set<string>();
	const libraries = new Set<string>();
	const ties = new Map<string, Tie[]>();
	const tie = (box: string, side: Tie["side"], link: AtlasLink) => { boxes.add(box); ties.set(box, [...ties.get(box) ?? [], { side, link }]); };
	const within = [...plate.links, ...plate.asides];
	if (kind === "box") {
		boxes.add(id);
		for (const link of within) {
			if (link.from === id) { uses.add(linkKey(link)); tie(link.to, "gives", link); }
			if (link.to === id) { usedBy.add(linkKey(link)); tie(link.from, "takes", link); }
		}
		for (const other of [...plate.uses, ...plate.usedBy]) if (other.links.some((link) => link.from === id || link.to === id)) elsewhere.add(other.node.id);
		for (const library of plate.libraries) if (library.boxes.includes(id)) libraries.add(library.name);
	} else if (kind === "line") {
		const [above, below] = id.split("\n");
		for (const link of plate.links) if ((link.from === above && link.to === below) || (link.from === below && link.to === above)) {
			uses.add(linkKey(link));
			boxes.add(link.from);
			tie(link.to, "gives", link);
		}
	} else if (kind === "elsewhere") {
		elsewhere.add(id);
		for (const other of plate.uses) if (other.node.id === id) for (const link of other.links) tie(link.from, "takes", link);
		for (const other of plate.usedBy) if (other.node.id === id) for (const link of other.links) tie(link.to, "gives", link);
	} else if (kind === "library") {
		libraries.add(id);
		for (const box of plate.libraries.find((library) => library.name === id)?.boxes ?? []) boxes.add(box);
	} else boxes.add(id);
	return { boxes, uses, usedBy, elsewhere, libraries, ties };
}
