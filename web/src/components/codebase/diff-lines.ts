/** Two short texts held against each other, line by line. */
export interface DiffRow {
	kind: "same" | "added" | "removed";
	text: string;
	before?: number;
	after?: number;
}

/** Lines of two short texts matched up by their longest common subsequence. */
export function diffLines(before: string[], after: string[], beforeStart = 1, afterStart = 1): DiffRow[] {
	const width = after.length + 1;
	const longest = new Uint32Array((before.length + 1) * width);
	for (let i = before.length - 1; i >= 0; i -= 1) for (let j = after.length - 1; j >= 0; j -= 1) {
		longest[i * width + j] = before[i] === after[j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!);
	}
	const rows: DiffRow[] = [];
	let i = 0;
	let j = 0;
	while (i < before.length || j < after.length) {
		if (i < before.length && j < after.length && before[i] === after[j]) rows.push({ kind: "same", text: after[j]!, before: beforeStart + i++, after: afterStart + j++ });
		else if (j >= after.length || (i < before.length && longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!)) rows.push({ kind: "removed", text: before[i]!, before: beforeStart + i++ });
		else rows.push({ kind: "added", text: after[j]!, after: afterStart + j++ });
	}
	return rows;
}
