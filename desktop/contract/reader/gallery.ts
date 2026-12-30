/** The first page: what was begun, and the repositories that come with the app. */
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { galleryRepo, type GalleryCatalogue } from "../../../shared/codebase/index.js";
import { ago, languageName, plural } from "../../../web/src/components/codebase/labels.js";
import { repositoryKey, repositoryName, repositorySplat, splatOfKey } from "../../../web/src/keating/codebase/address.js";
import { isBegun, unitsShown } from "../../../web/src/keating/codebase/course-progress.js";
import { loadCatalogue } from "../../../web/src/keating/codebase/library.js";
import type { CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { forgeMark, linkOf, listCodebases, ownFolder } from "./desk.js";

/** The web app fetches the prepared repositories from its own server. Here they lie in a folder of the app. */
export function serveGallery(folder: string | undefined) {
	const web = globalThis.fetch;
	const serve = async (path: string): Promise<Response> => {
		const wanted = normalize(decodeURIComponent(path.slice("/codebases/".length)));
		if (!folder || /^(?:\.\.|[\\/]|[a-z]:)/i.test(wanted)) return new Response("", { status: 404 });
		return readFile(join(folder, wanted)).then((bytes) => new Response(new Uint8Array(bytes), { headers: { "content-type": "application/json" } }), () => new Response("", { status: 404 }));
	};
	globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => typeof input === "string" && input.startsWith("/codebases/") ? serve(input) : web(input, init)) as typeof fetch;
}

/** What a learner has done with a repository, from progress alone: its documents may no longer be here. */
function done(progress: CodebaseProgress | undefined, now: number, units?: readonly string[]) {
	const answers = Object.values(progress?.questions ?? {});
	return { shown: unitsShown(progress?.course, units), begun: progress?.course !== undefined && isBegun(progress.course), answered: answers.length, right: answers.filter(({ right }) => right).length, due: answers.filter(({ srs }) => srs.dueAt <= now).length };
}

export async function shelf(records: readonly CodebaseProgress[], now = Date.now()) {
	const progress = new Map(records.map((record) => [record.key, record]));
	const begun = await listCodebases();
	const here = new Set(begun.map(({ key }) => key));
	const catalogue: GalleryCatalogue | null = await loadCatalogue().catch(() => null);
	return {
		begun: begun.map((entry) => {
			const { shown, due } = done(progress.get(entry.key), now, entry.units);
			const units = entry.units?.length ?? 0;
			return { key: entry.key, link: linkOf(entry), name: repositoryName(entry.repo), short: entry.repo.name, within: entry.folder ?? entry.repo.subpath ?? "", forge: forgeMark(entry.repo), read: shown, stops: units, says: [units ? `${shown} of ${plural(units, "unit")} shown` : plural(entry.files, "file"), ...(due > 0 ? [plural(due, "question due", "questions due")] : [])].join(" · "), opened: `Opened ${ago(entry.openedAt, now)}` };
		}),
		// What they did with a repository whose code is not here: it was removed, or the record came from another computer.
		records: [...progress.values()].filter(({ key }) => !here.has(key)).sort((a, b) => b.studiedAt - a.studiedAt).map((record) => {
			const { key } = record;
			const { shown, answered } = done(record, now);
			const says = [...(shown > 0 ? [`${plural(shown, "unit")} shown`] : []), ...(answered > 0 ? [plural(answered, "answer")] : [])];
			return { key, name: ownFolder(key) ?? key, link: ownFolder(key) === undefined ? splatOfKey(key) ?? "" : key, says: says.join(" · ") || "Begun" };
		}),
		ready: catalogue && catalogue.repositories.map((entry) => {
			const { shown, begun: started, answered, right } = done(progress.get(repositoryKey(entry)), now);
			const repo = galleryRepo(entry);
			const total = entry.languages.reduce((sum, { lines }) => sum + lines, 0) || 1;
			return {
				link: repositorySplat(repo), owner: entry.owner ?? "", name: entry.name, forge: forgeMark(repo), licence: entry.license.replaceAll(" OR ", " or "), reason: entry.reason, teaches: entry.teaches, isBegun: started || answered > 0,
				language: entry.languages[0] ? languageName(entry.languages[0].language) : "", shares: entry.languages.map(({ language, lines }) => ({ name: languageName(language), share: lines / total })),
				size: `${entry.languages.slice(0, 2).map(({ language }) => languageName(language)).join(", ")} · ${entry.lines.toLocaleString()} lines`,
				says: started || answered ? `${Math.min(shown, entry.units)} of ${plural(entry.units, "unit")} shown${answered ? ` · ${right} of ${answered} answers right` : ""}` : `A course in ${plural(entry.units, "unit")} · ${plural(entry.questions, "question")}`,
			};
		}),
	};
}
