/** One level of the map of a codebase, laid out for a screen. */
import { atlasPlate, layoutPlate, linkKey, plateCaption, type Atlas, type AtlasNeighbour, type AtlasNode } from "../../../shared/codebase/index.js";

const box = ({ id, kind, name, path, purpose, files, lines }: AtlasNode) => ({ id, kind, name, path, purpose, files: files.length, lines });
const neighbour = ({ node, count }: AtlasNeighbour) => ({ ...box(node), count });

/** The tip of the arrow at the end of a line between two boxes, or at its start for a link that goes back. */
function tip(d: string, back: boolean): string {
	const numbers = d.match(/-?[\d.]+/g)!.map(Number);
	const [startX, startY] = numbers as [number, number];
	if (numbers.length === 3) {
		const [x, behind] = back ? [startX, 7] : [numbers[2]!, -7];
		return `M${x + behind} ${startY - 4}L${x} ${startY}L${x + behind} ${startY + 4}z`;
	}
	const [x, y] = back ? [startX, startY] : numbers.slice(-2) as [number, number];
	// A line between two boxes of one row ends at the bottom of both.
	const behind = back || y === startY ? 7 : -7;
	return `M${x - 4} ${y + behind}L${x} ${y}L${x + 4} ${y + behind}z`;
}

export function plate(atlas: Atlas, { id, width, height }: { id: string; width: unknown; height: unknown }) {
	const level = atlasPlate(atlas, id);
	const room = { boxMin: 168, boxMax: 420, head: 88, innerMin: 0, innerMax: 0, pad: 0, gapX: 18, gapY: 46, width: Number(width) || 760, height: Number(height) || 420 };
	const { boxes, lines, ...size } = layoutPlate(level, room);
	const all = new Map([...level.rows.flat(), ...(level.rest ? [level.rest] : []), ...level.around].map((node) => [node.id, node]));
	return {
		...box(level.node), width: size.width, height: size.height, caption: plateCaption(level), trail: level.trail.map(({ id, name }) => ({ id, name })),
		boxes: boxes.map(({ id, x, y, width, height }) => ({ ...box(all.get(id)!), x, y, width, height })),
		links: lines.filter(({ implied }) => !implied).map(({ d, down, up }) => ({ d, tips: (down ? tip(d, false) : "") + (up ? tip(d, true) : ""), circular: up !== undefined && level.upward.has(linkKey(up)) })),
		beside: [...(level.rest ? [level.rest] : []), ...level.around].map(box), usedBy: level.usedBy.map(neighbour), uses: level.uses.map(neighbour),
		libraries: level.libraries.map(({ name }) => name), doors: level.doors.map(({ box, path, entry }) => ({ box, path, name: entry.name, reason: entry.reason })),
	};
}
