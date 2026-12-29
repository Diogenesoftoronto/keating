import { useDesk } from "../desk";
import { nextWords, type NextWords } from "./next-words";
import { useStudy } from "./study";

/** What the learner would do best to do now, in words, with the way there. */
export function useNext(): Omit<NextWords, "at"> & { run?(): void } {
	const { show } = useDesk();
	const { course, standing, record, now, go } = useStudy();
	const { at, ...words } = nextWords(course, record, standing, now);
	return { ...words, ...(at ? { run: () => at === "practice" ? show("practice") : go(at) } : {}) };
}
