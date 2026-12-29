/**
 * Writes the piece of a real repository that the landing page lets a visitor explore: Flask as
 * Keating indexes it, less everything its map never reads.
 *
 *   git clone https://github.com/pallets/flask && git -C flask checkout <commit>
 *   bun scripts/landing-codebase.ts flask
 *
 * The sentences beside the map were written for one commit. After moving to another, run
 * `bun test web/src/test/landing-codebase.test.ts`: it checks each of them against the new file.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { atlasPlate, buildAtlas, buildCodebaseIndex, buildCourse, buildQuestions, buildTour, createMemorySource, type CodebaseIndex, type FileTexts } from "../shared/codebase/index.js";
import { CODEBASE_FILE, FLASK, type LandingCodebase } from "../web/src/components/landing-codebase";

const OUT = resolve(import.meta.dir, "../web/public", CODEBASE_FILE.slice(1));

/** What the map draws from: names, sizes, outlines and who imports whom. */
export function cutIndex({ schemaVersion, analyser, repo, readme, license, packages, files, modules, entryPoints }: CodebaseIndex): CodebaseIndex {
	return {
		schemaVersion, analyser, repo, readme, license, packages, entryPoints,
		files: files.map(({ path, category, language, lines, module, rank, summary, symbols, imports, external }) => ({
			path, category, language, lines, module, rank, ...(summary ? { summary } : {}), imports, ...(external ? { external } : {}),
			symbols: symbols.map(({ signature: _signature, doc: _doc, ...symbol }) => symbol),
		})),
		modules: modules.map(({ path, purpose }) => ({ path, purpose })),
	} as unknown as CodebaseIndex;
}

export function cutCodebase(index: CodebaseIndex, files: FileTexts, textOf: (path: string) => string): LandingCodebase {
	const proof = atlasPlate(buildAtlas(index), FLASK.level).links.filter((link) => link.to === FLASK.answer).map(({ proofs: [first] }) => {
		const { from: path, line } = first!;
		return { path, line, text: textOf(path).split("\n")[line - 1]!.trim() };
	}).sort((a, b) => a.path.localeCompare(b.path, "en"));
	const tour = buildTour(index, files);
	const { units } = buildCourse(index, files, { tour, questions: buildQuestions(index, files, { tour }) });
	const minutes = units.flatMap((unit) => unit.lessons).reduce((sum, lesson) => sum + lesson.minutes, 0);
	return { index: cutIndex(index), proof, course: { units: units.map((unit) => unit.title), minutes } };
}

if (import.meta.main) {
	const checkout = process.argv[2];
	if (!checkout) throw new Error("Give the folder of a Flask checkout.");
	const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
	const paths = git("ls-tree", "-r", "--name-only", "-z", "HEAD").split("\0").filter(Boolean);
	const texts = Object.fromEntries(paths.map((path) => [path, git("show", `HEAD:${path}`)]));
	const sha = git("rev-parse", "HEAD").trim();
	const { index, files } = await buildCodebaseIndex(createMemorySource({ files: texts, sha, name: "flask", committedAt: new Date(git("show", "-s", "--format=%cI", "HEAD").trim()).toISOString() }));
	index.repo = { ...index.repo, kind: "github", owner: "pallets" };
	const cut = cutCodebase(index, files, (path) => texts[path]!);
	mkdirSync(dirname(OUT), { recursive: true });
	writeFileSync(OUT, JSON.stringify(cut));
	console.log(`${basename(OUT)}: ${index.repo.owner}/${index.repo.name} at ${sha.slice(0, 7)}, ${index.files.length} files, ${Math.round(JSON.stringify(cut).length / 1024)} KB, ${Math.round(Bun.gzipSync(JSON.stringify(cut)).length / 1024)} KB compressed`);
	console.log(`  course: ${cut.course.units.length} units, ${cut.course.minutes} minutes`);
	for (const { path, line, text } of cut.proof) console.log(`  ${path}:${line}  ${text}`);
}
