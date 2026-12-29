import { parseRepoRef } from "../../../shared/codebase/index.js";
import { codePath } from "../keating/codebase/address";

/** Where the codebase reader opens a pasted address, or what is wrong with it. */
export function readerPath(address: string): { path: string } | { problem: string } {
	const parsed = parseRepoRef(address);
	if (!parsed.ok) return { problem: parsed.message };
	const { lines } = parsed.ref;
	return { path: codePath(parsed.ref) + (lines ? `#L${lines.start}${lines.end > lines.start ? `-L${lines.end}` : ""}` : "") };
}
