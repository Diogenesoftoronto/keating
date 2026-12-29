import type { Readable } from "node:stream";

/** Longer than any request a shell may forward, so a longer line is a fault, not a message. */
export const MAX_LINE_BYTES = 32 * 1024 * 1024;

/**
 * Calls `onLine` for every line that ends in "\n". Node's own readline also
 * splits at U+2028 and U+2029, which JSON allows inside a string, so a lesson
 * containing one of them would arrive in two halves.
 */
export function readLines(input: Readable, onLine: (line: string) => void, onEnd: () => void): void {
	let chunks: Buffer[] = [];
	let size = 0;
	let ended = false;
	const end = () => {
		if (ended) return;
		ended = true;
		onEnd();
	};
	input.on("data", (data: Buffer) => {
		let start = 0;
		for (let newline = data.indexOf(10); newline >= 0; newline = data.indexOf(10, start)) {
			const line = Buffer.concat([...chunks, data.subarray(start, newline)]).toString("utf8");
			chunks = [];
			size = 0;
			start = newline + 1;
			if (line.trim()) onLine(line);
		}
		if (start < data.length) {
			chunks.push(data.subarray(start));
			size += data.length - start;
			if (size > MAX_LINE_BYTES) {
				input.destroy();
				end();
			}
		}
	});
	input.once("end", end);
	input.once("close", end);
	input.once("error", end);
}
