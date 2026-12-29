import { parseRepoRef } from "../../../shared/codebase/index.js";
import { paperPath, parsePaperRef } from "../../../shared/papers/index.js";
import { codePath } from "../keating/codebase/address";
import type { Opens } from "./landing-address";

/** Where the app opens a pasted address, or what is wrong with it. */
export function readerPath(kind: Opens, address: string): { path: string } | { problem: string } {
	if (kind === "paper") {
		const parsed = parsePaperRef(address);
		return parsed.ok ? { path: paperPath(parsed.ref) } : { problem: parsed.message };
	}
	const parsed = parseRepoRef(address);
	if (!parsed.ok) return { problem: parsed.message };
	const { lines } = parsed.ref;
	return { path: codePath(parsed.ref) + (lines ? `#L${lines.start}${lines.end > lines.start ? `-L${lines.end}` : ""}` : "") };
}
