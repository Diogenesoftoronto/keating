import { memo } from "react";
import type { IndexedFile, PlateSpace, Rect } from "../../../../../shared/codebase/index.js";
import type { CodebaseMap } from "../../../keating/codebase/map";
import type { ModuleProgress } from "../../../keating/codebase/progress";
import { LEAST_PICTURE, LETTERS, outlineIn, smallName } from "./drawing";
import { heatColour, type HeatNow } from "./shade";
import { fit } from "./zoom";

/** A file as its outline: each thing it defines, where it stands and how long it is. */
function FilePicture({ file, frame, names, unit }: { file: IndexedFile; frame: Rect; names: boolean; unit: number }) {
	const text = LETTERS.size * unit;
	return <svg className="ca-inside" width={frame.width} height={frame.height} aria-hidden="true">
		{outlineIn(file, frame, unit).map(({ symbol, x, y, width, height, name }) => <g key={`${symbol.line}:${symbol.name}`}>
			<rect className="ca-symbol" data-offered={symbol.exported} data-inside={symbol.parent ? "" : undefined} x={x} y={y} width={width} height={height} />
			{names && name && <text x={x + LETTERS.pad * unit} y={y + text} fontSize={text}>{name}</text>}
		</g>)}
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
	if (frame.height < LEAST_PICTURE) return null;
	const level = map.layout(id, space);
	const { x, y, scale } = fit({ x: 0, y: 0, width: frame.width, height: frame.height }, level);
	return <svg className="ca-inside" width={frame.width} height={frame.height} aria-hidden="true">
		<g transform={`translate(${x} ${y}) scale(${scale})`}>
			{level.lines.map((line) => !line.implied && <path key={`${line.above}>${line.below}`} d={line.d} />)}
			{level.boxes.map((box) => {
				const [width, height] = [box.width * scale, box.height * scale];
				const label = names ? smallName(nodes.get(box.id)!.name, { width, height }, unit) : "";
				return <g key={box.id}>
					<rect x={box.x} y={box.y} width={box.width} height={box.height} rx={3 / scale} data-state={heat ? undefined : states.get(box.id)?.state} data-absent={heat && !heat.heat.isThere(box.id, heat.step) || undefined} style={heat && { fill: heatColour(heat.heat.edits(box.id, heat.step), most) }} />
					{label && <text x={box.x + (LETTERS.pad * unit) / scale} y={box.y + (LETTERS.size * 1.15 * unit) / scale} fontSize={(LETTERS.size * unit) / scale}>{label}</text>}
				</g>;
			})}
		</g>
	</svg>;
});
