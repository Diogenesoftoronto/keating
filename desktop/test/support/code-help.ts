/** What helped with a question about code, as a list of things that happened, so that it can be recorded. */
import { HelpLog } from "../../../shared/codebase/help.js";
import type { Help } from "../../../shared/evidence.js";

/** `["see", true]`, `["ask", id]`, `["hint", id]`, `["reveal", id]`, `["settle", id]`, and `["since", id]`, whose answers come back. */
export function helped(happened: ReadonlyArray<readonly ["see", boolean] | readonly ["ask" | "hint" | "reveal" | "settle" | "since", string]>): Help[] {
	const log = new HelpLog();
	return happened.flatMap((one) => {
		if (one[0] === "see") log.see(one[1]);
		else if (one[0] === "since") return [log.since(one[1])];
		else log[one[0]](one[1]);
		return [];
	});
}
