/** The first page: what was begun, and the repositories that come with the app. */
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { galleryRepo, type GalleryCatalogue } from "../../../shared/codebase/index.js";
import { ago, languageName, plural } from "../../../web/src/components/codebase/labels.js";
import { repositoryKey, repositoryName, repositorySplat } from "../../../web/src/keating/codebase/address.js";
import { loadCatalogue } from "../../../web/src/keating/codebase/library.js";
import type { CodebaseProgress } from "../../../web/src/keating/codebase/progress.js";
import { forgeMark, linkOf, listCodebases } from "./desk.js";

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
function done(progress: CodebaseProgress | undefined, stops: number, now: number) {
	const answers = Object.values(progress?.questions ?? {});
	return { read: Math.min(stops, Object.keys(progress?.stops ?? {}).length), answered: answers.length, right: answers.filter(({ right }) => right).length, due: answers.filter(({ srs }) => srs.dueAt <= now).length };
}

export async function shelf(records: readonly CodebaseProgress[], now = Date.now()) {
	const progress = new Map(records.map((record) => [record.key, record]));
	const begun = await listCodebases();
	const catalogue: GalleryCatalogue | null = await loadCatalogue().catch(() => null);
	return {
		begun: begun.map((entry) => {
			const { read, due } = done(progress.get(entry.key), entry.stops, now);
			return { key: entry.key, link: linkOf(entry), name: repositoryName(entry.repo), short: entry.repo.name, within: entry.folder ?? entry.repo.subpath ?? "", forge: forgeMark(entry.repo), read, stops: entry.stops, says: `${read} of ${plural(entry.stops, "stop")}${due ? ` · ${due} due` : ""}`, opened: `Opened ${ago(entry.openedAt, now)}` };
		}),
		ready: catalogue && catalogue.repositories.map((entry) => {
			const { read, answered, right } = done(progress.get(repositoryKey(entry)), entry.stops, now);
			const repo = galleryRepo(entry);
			const total = entry.languages.reduce((sum, { lines }) => sum + lines, 0) || 1;
			return {
				link: repositorySplat(repo), owner: entry.owner ?? "", name: entry.name, forge: forgeMark(repo), licence: entry.license.replaceAll(" OR ", " or "), reason: entry.reason, teaches: entry.teaches, isBegun: read > 0 || answered > 0,
				language: entry.languages[0] ? languageName(entry.languages[0].language) : "", shares: entry.languages.map(({ language, lines }) => ({ name: languageName(language), share: lines / total })),
				size: `${entry.languages.slice(0, 2).map(({ language }) => languageName(language)).join(", ")} · ${entry.lines.toLocaleString()} lines`,
				says: read || answered ? `${read} of ${entry.stops} stops read${answered ? ` · ${right} of ${answered} answers right` : ""}` : `${plural(entry.stops, "stop")} · ${plural(entry.questions, "question")}`,
			};
		}),
	};
}
