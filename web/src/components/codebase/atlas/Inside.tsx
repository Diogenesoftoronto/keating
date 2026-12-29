import { memo } from "react";
import type { IndexedFile, IndexedSymbol, PlateSpace, Rect } from "../../../../../shared/codebase/index.js";
import type { CodebaseMap } from "../../../keating/codebase/map";
import type { ModuleProgress } from "../../../keating/codebase/progress";
import { heatColour, type HeatNow } from "./shade";
import { fit } from "./zoom";

/** Size of the small names in pixels, and the width of one letter at that size. */
const LETTERS = { size: 10, width: 6.1, pad: 5 };
/** Below this height a level drawn small is a smudge. */
const LEAST_HEIGHT = 34;
/** A name needs room for this many letters to say anything. */
const FEWEST_LETTERS = 6;

const short = (name: string, width: number) => {
	const room = Math.floor((width - LETTERS.pad * 2) / LETTERS.width);
	return room < Math.min(FEWEST_LETTERS, name.length) ? "" : name.length <= room ? name : `${name.slice(0, room - 1)}…`;
};

/** A file as its outline: each thing it defines, where it stands and how long it is. */
function FilePicture({ file, frame, names, unit }: { file: IndexedFile; frame: Rect; names: boolean; unit: number }) {
	const depth = (symbol: IndexedSymbol) => (symbol.parent ? 1 : 0);
	const at = (line: number) => ((line - 1) / Math.max(1, file.lines)) * frame.height;
	const text = LETTERS.size * unit;
	/** Bottom of the last name written, so that two never share a line. */
	let written = 0;
	return <svg className="ca-inside" width={frame.width} height={frame.height} aria-hidden="true">
		{file.symbols.map((symbol) => {
			const x = depth(symbol) * 9 * unit;
			const y = at(symbol.line);
			const height = Math.max(1.5, at(symbol.endLine + 1) - y - 1);
			const fits = names && height >= text * 1.15 && y >= written;
			if (fits) written = y + text * 1.2;
			return <g key={`${symbol.line}:${symbol.name}`}>
				<rect className="ca-symbol" data-offered={symbol.exported} data-inside={symbol.parent ? "" : undefined} x={x} y={y} width={Math.max(4, frame.width - x)} height={height} />
				{fits && <text x={x + LETTERS.pad * unit} y={y + text} fontSize={text}>{short(symbol.name, (frame.width - x) / unit)}</text>}
			</g>;
		})}
	</svg>;
}

/** What a box holds, drawn small: the level it opens, or the outline of a file. */
export const Inside = memo(function Inside({ map, id, space, frame, states, names, unit, heat, most }: {
	map: CodebaseMap;
	id: string;
	space: PlateSpace;
	frame: Rect;
	states: ReadonlyMap<string, ModuleProgress>;
	/** Off while the learner is putting the names back. */
	names: boolean;
	/** How much larger than usual the learner's text is. */
	unit: number;
	/** Shades what is inside on the scale of the level around it, so one shade means one amount everywhere on screen. */
	heat?: HeatNow;
	most: number;
}) {
	const { nodes, index } = map.atlas;
	const node = nodes.get(id)!;
	if (node.kind === "file") return <FilePicture file={index.files[node.files[0]!]!} frame={frame} names={names} unit={unit} />;
	if (frame.height < LEAST_HEIGHT) return null;
	const level = map.layout(id, space);
	const { x, y, scale } = fit({ x: 0, y: 0, width: frame.width, height: frame.height }, level);
	return <svg className="ca-inside" width={frame.width} height={frame.height} aria-hidden="true">
		<g transform={`translate(${x} ${y}) scale(${scale})`}>
			{level.lines.map((line) => !line.implied && <path key={`${line.above}>${line.below}`} d={line.d} />)}
			{level.boxes.map((box) => {
				const [width, height] = [box.width * scale, box.height * scale];
				const name = nodes.get(box.id)!.name;
				const label = names && height >= 15 * unit ? short(name.slice(name.lastIndexOf("/") + 1), width / unit) : "";
				return <g key={box.id}>
					<rect x={box.x} y={box.y} width={box.width} height={box.height} rx={3 / scale} data-state={heat ? undefined : states.get(box.id)?.state} data-absent={heat && !heat.heat.isThere(box.id, heat.step) || undefined} style={heat && { fill: heatColour(heat.heat.edits(box.id, heat.step), most) }} />
					{label && <text x={box.x + (LETTERS.pad * unit) / scale} y={box.y + (LETTERS.size * 1.15 * unit) / scale} fontSize={(LETTERS.size * unit) / scale}>{label}</text>}
				</g>;
			})}
		</g>
	</svg>;
});
