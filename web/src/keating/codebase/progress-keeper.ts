import { RecordKeeper, type KeptRecord, type RecordChange } from "../record-keeper";
import { emptyProgress, type CodebaseProgress } from "./progress";
import { changeProgress } from "./store";

/** What one step in learning does to the progress it finds. */
export type ProgressChange = RecordChange<CodebaseProgress>;
export type KeptProgress = KeptRecord<CodebaseProgress>;

/** Keeps the progress of one repository while its page is open. */
export class ProgressKeeper extends RecordKeeper<CodebaseProgress> {
	constructor(progress: CodebaseProgress, show: (now: KeptProgress) => void) {
		super(progress, (change, { key, sha }) => changeProgress(key, (stored = emptyProgress(key, sha, Date.now())) => change(stored)), show);
	}
}
