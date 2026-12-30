/** Practice as an app draws it: what can be asked, one round, and one question after the other. */
import { notTakenApart, QUESTION_KINDS, type CodebaseQuestion, type QuestionBank, type QuestionKind } from "../../../shared/codebase/index.js";
import { plural } from "../../../web/src/components/codebase/labels.js";
import { questionsIn } from "../../../web/src/keating/codebase/map.js";
import { composeRound, QUESTION_KIND_LABELS, questionsFor, ROUND_SIZE, type RoundOptions } from "../../../web/src/keating/codebase/practice.js";
import { isDue, type CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { codeAt, spans } from "./blocks.js";
import type { Study } from "./desk.js";
import { asked, bankOf } from "./taught.js";
import { questionTask, type Ask } from "./tasks.js";

export type About = Pick<RoundOptions, "module" | "stopId" | "path" | "kinds"> & { only?: readonly string[] };

/** What an app says a round is about, without anything else that may stand there. */
export function aboutOf(value: unknown): About {
	const { module, stopId, path, kinds, only } = (value ?? {}) as Record<string, unknown>;
	const texts = (list: unknown): string[] | undefined => (Array.isArray(list) ? list.filter((one): one is string => typeof one === "string") : undefined);
	const chosen = texts(kinds)?.filter((kind): kind is QuestionKind => (QUESTION_KINDS as readonly string[]).includes(kind));
	const these = texts(only);
	return { ...(typeof module === "string" ? { module } : {}), ...(typeof stopId === "string" ? { stopId } : {}), ...(typeof path === "string" ? { path } : {}), ...(chosen?.length ? { kinds: chosen } : {}), ...(these ? { only: these } : {}) };
}

/** Before a round: the kinds there are, the parts of the code, and what was answered so far. */
export async function start(study: Study, progress: CodebaseProgress, { kinds = [], module }: About, now: number) {
	const { index, tour } = study.codebase.documents;
	const bank = await asked(study, progress);
	if (!bank.questions.length) {
		const unread = notTakenApart(index);
		return { none: `${unread ? `Most of this repository is ${unread}, which Keating cannot take apart yet, so it has nothing to check answers against.` : "Keating found too little structure in this repository to ask about it fairly."} You can still read it and ask your own.` };
	}
	const pool = questionsFor(bank, { kinds, ...(module === undefined ? {} : { module }) });
	const due = pool.filter((question) => isDue(progress.questions[question.id], now)).length;
	const fresh = pool.filter((question) => !progress.questions[question.id]).length;
	const count = (kind: QuestionKind) => bank.questions.filter((question) => question.kind === kind && (module === undefined || question.module === module)).length;
	const modules = index.modules.filter((entry) => bank.questions.some((question) => question.module === entry.path));
	return {
		hasRead: tour.stops.some((stop) => progress.stops[stop.id]),
		kinds: QUESTION_KINDS.filter(count).map((kind) => ({ kind, ...QUESTION_KIND_LABELS[kind], count: count(kind) })),
		modules: modules.length > 1 ? modules.map(({ path }) => ({ path, name: path === "." ? "The top folder" : path })) : [],
		label: `Start ${plural(Math.min(ROUND_SIZE, pool.length), "question")}`, isEmpty: !pool.length, note: [due ? `${due} due again` : "", fresh ? `${fresh} not asked yet` : "nothing new left"].filter(Boolean).join(" · "),
		soFar: soFar(bank, progress, now),
	};
}

/** What the learner has been asked and got right, by kind of question. */
const soFar = ({ questions }: QuestionBank, progress: CodebaseProgress, now: number) => QUESTION_KINDS.flatMap((kind) => {
	const records = questions.flatMap((question) => question.kind === kind ? progress.questions[question.id] ?? [] : []);
	return records.length ? [{ name: QUESTION_KIND_LABELS[kind].name, right: records.filter((record) => record.right).length, answered: records.length, due: records.filter((record) => isDue(record, now)).length }] : [];
});

const row = ({ id, kind, question, citations: [proof] }: CodebaseQuestion) => ({ id, kind: QUESTION_KIND_LABELS[kind].name, md: spans(question.prompt), prompt: question.prompt, ...(proof ? { line: `${proof.path}:${proof.startLine}`, go: codeAt(proof) } : {}) });

/** The questions of one round. A path can name a file or, on the map, any part of the code. */
export async function round(study: Study, progress: CodebaseProgress, about: About, now: number) {
	const bank = await asked(study, progress);
	const { path, ...rest } = about;
	const part = path === undefined || study.navigator.file(path) ? undefined : [...study.map.atlas.nodes.values()].find((node) => node.path === path);
	const wanted = part ? { ...rest, ...(part.id ? { only: questionsIn(study.map.atlas, part, bank).map(({ id }) => id) } : {}) } : about;
	return { questions: composeRound(bank, progress, { ...wanted, now }).map(row) };
}

/** Any question there is: a round can hold one that a checkpoint has kept for itself since. */
export async function questionCalled(study: Study, progress: CodebaseProgress | undefined, id: string): Promise<CodebaseQuestion> {
	const isIt = (question: CodebaseQuestion) => question.id === id;
	const found = (await asked(study, progress)).questions.find(isIt) ?? bankOf(study).questions.find(isIt);
	if (!found) throw new Error("There is no such question.");
	return found;
}

export const question = async (study: Study, progress: CodebaseProgress | undefined, id: string): Promise<Ask> => questionTask(study, await questionCalled(study, progress, id));
