import type { CodebaseIndex } from "../../../../shared/codebase/index.js";

export interface ModuleMap {
	/** Module numbers by layer, the ones nothing depends on at the top. */
	layers: number[][];
	/** Tests, documents, examples and settings, which sit around the code rather than in it. */
	aside: number[];
	/** Modules left out because the map would be too crowded to read. */
	hidden: number;
	/** Modules the main path goes through, in order and without repeats. */
	path: number[];
}

/** Settling the order within each layer more often than this changes little. */
const SWEEPS = 6;

/**
 * Lays modules out by what they depend on. Within a layer, modules sit near the
 * ones that use them, so lines cross as little as a few passes can manage.
 */
export function moduleMap(index: CodebaseIndex, limit = 36): ModuleMap {
	const weight = index.modules.map(() => 0);
	for (const file of index.files) weight[file.module]! += file.rank;
	const path: number[] = [];
	for (const file of index.hotPaths[0]?.files ?? []) {
		const module = index.files[file]!.module;
		if (!path.includes(module)) path.push(module);
	}
	const code = index.modules.map((_, position) => position).filter((position) => index.modules[position]!.kind === "source" || path.includes(position));
	const aside = index.modules.map((_, position) => position).filter((position) => !code.includes(position));
	const kept = new Set([...path, ...[...code].sort((a, b) => weight[b]! - weight[a]!)].slice(0, Math.max(limit, path.length)));
	const byLayer = new Map<number, number[]>();
	for (const position of code) {
		if (!kept.has(position)) continue;
		const { layer } = index.modules[position]!;
		byLayer.set(layer, [...byLayer.get(layer) ?? [], position]);
	}
	const layers = [...byLayer].sort(([a], [b]) => b - a).map(([, modules]) => modules.sort((a, b) => weight[b]! - weight[a]!));
	const neighbours = new Map<number, number[]>([...kept].map((position) => [position, []]));
	for (const position of kept) for (const { to } of index.modules[position]!.dependsOn) {
		if (!kept.has(to)) continue;
		neighbours.get(position)!.push(to);
		neighbours.get(to)!.push(position);
	}
	const place = new Map<number, number>();
	const settle = (layer: number[]) => layer.forEach((position, at) => place.set(position, (at + 0.5) / layer.length));
	layers.forEach(settle);
	for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
		for (const layer of sweep % 2 ? [...layers].reverse() : layers) {
			const pull = new Map(layer.map((position) => {
				const near = neighbours.get(position)!.map((other) => place.get(other)!);
				return [position, near.length ? near.reduce((sum, value) => sum + value, 0) / near.length : place.get(position)!];
			}));
			layer.sort((a, b) => pull.get(a)! - pull.get(b)! || a - b);
			settle(layer);
		}
	}
	return { layers, aside, hidden: code.length - kept.size, path };
}
