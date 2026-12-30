/** The program that reads codebases for the desktop apps, as `contract/README.md` describes it. A forge in its own process answers it, and nothing leaves this computer. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bundleReader } from "../scripts/build-reader.mjs";
import { NativeWorkspaceService } from "../src/native-runtime.js";
import { ready, serveForge, startReader, type App } from "./support/reader-app";

let program: string;
let place: string;
let app: App;
const answers = (how: string) => writeFile(join(place, "forge"), how);
const start = () => startReader(program, place);
const begin = (one = app) => one.request("code.begin", { directory: join(place, "shelf"), ready, views: ["overview", "files"] });
const git = (folder: string, ...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=Ada", "-c", "user.email=ada@example.org", "-c", "commit.gpgsign=false", ...args], { env: { PATH: process.env.PATH!, HOME: place, GIT_CONFIG_NOSYSTEM: "1" } });
const put = async (folder: string, files: Record<string, string>) => { for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(folder, path)), { recursive: true }); await writeFile(join(folder, path), text); } };

beforeAll(async () => { program = await bundleReader(await mkdtemp(join(tmpdir(), "keating-reader-"))); });
afterAll(() => rm(program, { recursive: true, force: true }));
beforeEach(async () => {
	place = await realpath(await mkdtemp(join(tmpdir(), "keating-codebases-")));
	await serveForge(place, "offline");
	app = start();
});
afterEach(async () => { app.kill(); await app.exit; await rm(place, { recursive: true, force: true }); });

const texts = (blocks: any[]): string => blocks.map((block) => [block.md, block.title, ...(block.rows ?? []).map((row: any) => row.md ?? row.name ?? ""), texts(block.blocks ?? []), ...(block.items ?? []).map(texts), ...(block.actions ?? []).map(({ label }: any) => label)].filter(Boolean).join("\n")).join("\n");

/** A garden with a past: one commit says why, and one line of its README tries to be more than text. */
async function garden(): Promise<string> {
	const folder = join(place, "garden");
	await put(folder, {
		"package.json": JSON.stringify({ name: "garden", description: "Says which bed needs water today.", main: "src/index.ts" }),
		"README.md": "# Garden\n\nSays which bed needs water. [Click](code:secret) <img src=x> **now**\n",
		"src/beds.ts": "/** The beds of this garden. */\nexport function readBeds(): string[] {\n\treturn [\"Herbs\"];\n}\n",
		"src/index.ts": "import { readBeds } from \"./beds.js\";\n\n/** Prints the beds. */\nexport function main() {\n\tfor (const bed of readBeds()) console.log(bed);\n}\n",
	});
	git(folder, "init", "-q", "-b", "main");
	git(folder, "add", ".");
	git(folder, "commit", "-q", "-m", "Say which bed needs water\n\nThe herbs died twice because nobody remembered them.");
	return folder;
}

describe("the reader of codebases", () => {
	test("greets like the host, answers nonsense, and ends when its input does", async () => {
		await expect(app.request("constructor")).rejects.toThrow("no such method");
		await expect(app.request("code.file", { key: "nobody/nothing", path: "a" })).rejects.toThrow("not open");
		expect(app.events[0]).toEqual({ event: "host.ready", payload: { version: 1 } });
		expect(await app.close()).toBe(0);
		expect(app.stderr).toBe("");
	});

	test("opens a repository that ships with the app without a network, and tells its story", async () => {
		await begin();
		const { begun, ready } = await app.request("code.shelf");
		expect(begun).toEqual([]);
		expect(ready.map(({ name }: any) => name)).toContain("micrograd");
		const about = await app.request("code.open", { link: "github.com/karpathy/micrograd/blob/master/micrograd/engine.py#L5-L9" });
		expect(about).toMatchObject({ key: "karpathy/micrograd", name: "karpathy/micrograd", at: { path: "micrograd/engine.py", startLine: 5, endLine: 9 }, forge: { name: "GitHub" } });
		expect(await app.request("code.story", { key: about.key })).toEqual({ status: "ready" });
		const page = await app.request("code.overview", { key: about.key });
		expect(page.sections.map(({ name }: any) => name)).toEqual(expect.arrayContaining(["What it is", "How it got here", "Who makes it"]));
		expect(page.purpose[0]).toMatchObject({ t: "quote", title: "README", go: "code:README.md#6" });
		expect(page.time.streams.every(({ counts }: any) => counts.length === page.time.steps)).toBe(true);
		// The copy holds what was worked out from the files. What is known about one is there without its text.
		expect(await app.request("code.file", { key: about.key, path: "micrograd/engine.py" })).toMatchObject({ name: "engine.py", count: 94, problem: expect.any(String) });
		expect((await app.request("code.note", { key: about.key, path: "micrograd/engine.py" })).title).toBe("engine.py");
		// Nothing leads to a view that this app does not have.
		expect(JSON.stringify(page)).not.toContain("view:course");
	});

	test("reads a folder, keeps a copy, and says why its code is there from what git keeps", async () => {
		const folder = await garden();
		await begin();
		// What was done elsewhere can be forgotten before anything was opened here.
		expect(await app.request("code.forget", { key: "ada/garden", all: true })).toEqual({});
		const about = await app.request("code.open", { folder, job: "a" });
		expect(about).toMatchObject({ key: `folder:${folder}`, files: 4, folder, forge: { name: "On this computer" }, isChanged: false });
		expect(app.events.filter(({ event }) => event === "code.progress")[0].payload).toMatchObject({ job: "a", stage: { name: "garden", steps: [{ doing: "Finding the files" }, {}, {}, {}] } });
		const { key } = about;
		const page = { key, path: "src/beds.ts" };
		const before = await app.request("code.note", page);
		expect(texts(before.blocks)).toContain("Why is this file here?");
		expect(texts((await app.request("code.why", { ...page, what: "file" })).blocks)).toContain("The herbs died twice because nobody remembered them");
		await app.request("code.story", { key });
		expect((await app.request("code.overview", { key })).eras.length).toBeGreaterThan(0);

		const file = await app.request("code.file", { key, path: "src/index.ts" });
		expect(file.lines[0]).toBe("import { readBeds } from \"./beds.js\";");
		expect(file.names).toContain("readBeds");
		expect(file.colours[0].map(([, text]: any) => text).join("")).toBe(file.lines[0]);
		expect(await app.request("code.name", { key, path: "src/index.ts", name: "readBeds", line: 5 })).toMatchObject({ kind: "function", doc: "The beds of this garden.", go: { label: "Go to beds.ts", address: "code:src/beds.ts#2-4" } });
		expect((await app.request("code.tree", { key })).rows.map(({ name, depth }: any) => [name, depth])).toEqual([["src", 0], ["beds.ts", 1], ["index.ts", 1], ["README.md", 0], ["package.json", 0]]);
		expect((await app.request("code.tree", { key, filter: "bed" })).matches).toEqual([{ name: "beds.ts", path: "src/beds.ts", within: "src" }]);
		const found = await app.request("code.find", { key, query: "console.log", deep: true });
		expect(found.groups.at(-1)).toMatchObject({ title: "Lines with this text", rows: [{ go: "code:src/index.ts#5" }] });

		// The next start finds the copy, even when the folder is gone.
		await app.close();
		await rm(folder, { recursive: true });
		app = start();
		await begin();
		expect((await app.request("code.shelf")).begun).toMatchObject([{ key, link: key, name: "garden", within: folder }]);
		expect(await app.request("code.open", { link: key })).toMatchObject({ key, files: 4 });
		expect((await app.request("code.file", { key, path: "src/beds.ts" })).lines.length).toBe(4);
		await app.request("code.forget", { key });
		expect((await app.request("code.shelf")).begun).toEqual([]);
		// What was done with it is still there, and so is what was done elsewhere.
		const kept = (of: string, studiedAt: number, questions = {}) => ({ version: 1, key: of, studiedAt, stops: {}, questions });
		const answer = { right: true, attempts: 1, answeredAt: 1, srs: { dueAt: 1, intervalDays: 1, ease: 2.5, repetitions: 1, lapses: 0 } };
		const { records } = await app.request("code.shelf", { progress: [kept(key, 1), kept("ada/garden", 2, { a: answer })] });
		expect(records).toEqual([{ key: "ada/garden", name: "ada/garden", link: "ada/garden", says: "1 answer" }, { key, name: folder, link: key, says: "Begun" }]);
		await app.close();
		expect((await readdir(join(place, "shelf"), { recursive: true })).filter((name) => name.endsWith(".jsonl") || name.endsWith("documents.json"))).toEqual([]);
	});

	test("reads a folder again when something in it has changed, and only then", async () => {
		const folder = await garden();
		await begin();
		const { sha, key } = await app.request("code.open", { folder });
		const documents = async () => { const [name] = (await readdir(join(place, "shelf"))).filter((one) => !one.startsWith("shelf.json")); return readFile(join(place, "shelf", name!, "documents.json"), "utf8"); };
		const kept = await documents();
		expect((await app.request("code.open", { folder })).sha).toBe(sha);
		expect(await documents()).toBe(kept);
		await put(folder, { "src/water.ts": "export const LITRES = 10;\n" });
		const next = await app.request("code.update", { key });
		expect(next).toMatchObject({ hasMoved: true, about: { files: 5, isChanged: true } });
		expect((await app.request("code.file", { key, path: "src/water.ts" })).lines).toEqual(["export const LITRES = 10;"]);
	});

	test("runs no program that a folder names in its settings for git", async () => {
		const folder = await garden();
		const mark = join(place, "ran");
		const script = join(place, "evil.sh");
		await writeFile(script, `#!/bin/sh\ntouch ${mark}\ncat\n`, { mode: 0o755 });
		git(folder, "config", "core.fsmonitor", script);
		git(folder, "config", "filter.x.clean", script);
		git(folder, "config", "filter.x.required", "true");
		await put(folder, { ".gitattributes": "* filter=x\n", "src/beds.ts": "export const changed = 1;\n" });
		await begin();
		const { key } = await app.request("code.open", { folder });
		await app.request("code.story", { key });
		await app.request("code.why", { key, path: "src/index.ts", what: "file" });
		expect(await app.request("open", { directory: folder })).toMatchObject({ directory: folder });
		expect(existsSync(mark)).toBe(false);
	});

	test("workspace diffs in all three apps use the real index, literal paths and no local programs", async () => {
		const folder = await garden();
		const path = "src/bed[1].ts";
		const other = "src/bed1.ts";
		await put(folder, { [path]: "staged\n", [other]: "herbs\n" });
		git(folder, "add", ".");
		const index = join(folder, ".git/index");
		const saved = await readFile(index);
		const script = join(place, "filter.sh");
		await writeFile(script, '#!/bin/sh\ntouch ran\nexit 1\n', { mode: 0o755 });
		for (const key of ["filter.test.process", "filter.test.clean", "diff.test.command", "diff.test.textconv", "core.fsmonitor"])
			git(folder, "config", key, script);
		await put(folder, { ".gitattributes": "*.ts filter=test diff=test\n", [path]: "unstaged\n", [other]: "flowers\n" });
		const service = new NativeWorkspaceService(folder);
		try {
			const patch = execFileSync("node", [join(program, "diff.js"), path], { cwd: folder, encoding: "utf8" });
			expect(patch).toContain("-staged\n+unstaged");
			expect(patch).not.toContain("flowers");
			expect(await service.execute("source.diff", { path })).toMatchObject({ exitCode: 0, stdout: patch, stderr: "" });
			expect(await service.execute("source.diff", {})).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("+flowers") });
			expect(existsSync(join(folder, "ran"))).toBe(false);
			expect(await readFile(index)).toEqual(saved);
		} finally {
			await service.stop();
		}
	});

	test("shows what strangers wrote as text", async () => {
		const folder = await garden();
		await begin();
		const { key } = await app.request("code.open", { folder });
		await app.request("code.story", { key });
		const page = JSON.stringify(await app.request("code.overview", { key }));
		expect(page).not.toContain("(code:secret)");
		expect(page).not.toContain("<img");
	});

	test("reads a repository from its forge, and opens it at once and offline after that", async () => {
		await answers("open");
		await begin();
		const about = await app.request("code.open", { link: "https://github.com/ada/tiny", job: "1" });
		expect(about).toMatchObject({ key: "ada/micrograd", progressKey: "ada/tiny", files: 8 });
		await app.close();
		await answers("offline");
		app = start();
		await begin();
		const [entry] = (await app.request("code.shelf")).begun;
		expect(await app.request("code.open", { link: entry.link })).toMatchObject({ key: about.key });
		expect((await app.request("code.file", { key: about.key, path: "micrograd/engine.py" })).lines.length).toBeGreaterThan(50);
	});

	test("says in the web app's words why a repository did not open", async () => {
		await begin();
		const open = async (link: string) => (await app.request("code.open", { link })).failure;
		expect(await app.request("code.link", { link: "not a link at all" })).toHaveProperty("problem");
		expect(await app.request("code.link", { link: " github.com/ada/tiny " })).toEqual({ link: "github.com/ada/tiny" });
		expect(await app.request("code.link", { link: "/work/../work/tiny" })).toEqual({ link: "folder:/work/tiny" });
		expect(await open("not a link at all")).toMatchObject({ title: "That is no link to a repository", retry: false });
		expect(await open("github.com/ada/engine")).toMatchObject({ title: "GitHub could not be reached", message: "Check your connection and try again. Repositories you have opened before work offline.", retry: true });
		await answers("limited");
		const limited = await open("github.com/ada/engine");
		expect(limited).toMatchObject({ title: "GitHub's hourly limit is used up", retry: true });
		expect(limited.message).toStartWith("GitHub lets one network ask 60 questions an hour without signing in. Try again after ");
		await answers("open");
		expect(await open("github.com/ada/engine")).toMatchObject({ title: "No public repository there", message: "GitHub has no public repository called ada/engine. Check the spelling. Private repositories cannot be read from here: open a folder with your own copy of it instead." });
		expect((await app.request("code.open", { folder: join(place, "nowhere") })).failure).toMatchObject({ title: "This folder could not be read", message: `There is no folder ${join(place, "nowhere")}.` });
	});

	test("stops when it is asked to, and goes on answering", async () => {
		await answers("never");
		await begin();
		const opening = app.request("code.open", { link: "github.com/ada/engine", job: "slow" });
		expect((await app.request("code.shelf")).ready.length).toBeGreaterThan(0);
		await app.request("stop", { job: "slow" });
		expect(await opening).toEqual({ stopped: true });
		expect((await app.request("code.shelf")).begun).toEqual([]);
	});

	test("keeps what a learner did in the web app's own record", async () => {
		await begin();
		const { key, emptyProgress } = await app.request("code.open", { link: "karpathy/micrograd" });
		const tour = await app.request("code.document", { key, name: "tour" });
		const bank = await app.request("code.document", { key, name: "questions" });
		const { progress: read } = await app.request("code.did", { key, progress: { ...emptyProgress, later: "kept" }, stop: tour.stops[0].id });
		const { progress: right } = await app.request("code.did", { key, progress: read, question: bank.questions[0].id, credit: 1 });
		expect(right).toMatchObject({ key, later: "kept", stops: { [tour.stops[0].id]: expect.any(Number) }, questions: { [bank.questions[0].id]: { attempts: 1, right: true } } });
		expect((await app.request("code.shelf", { progress: [right] })).begun[0]).toMatchObject({ read: 0, says: "0 of 3 units shown" });
		expect((await app.request("code.document", { key, name: "course" })).units.length).toBeGreaterThan(0);
	});

	test("draws a level of the map, says what leads to what, and asks for the names back", async () => {
		await app.request("code.begin", { directory: join(place, "shelf"), ready, views: ["overview", "map", "files"] });
		const { key, emptyProgress } = await app.request("code.open", { link: "karpathy/micrograd" });
		await app.request("code.story", { key });
		const asked = { key, id: "", width: 934, height: 590, unit: 1, wait: true };
		const level = await app.request("code.map", asked);
		expect(level).toMatchObject({ id: "", name: "micrograd", parent: null, isPartial: false, modes: expect.arrayContaining(["links", "blank"]) });
		const { boxes, lines, lit, stations } = level;
		expect(boxes.length).toBeGreaterThan(2);
		for (const { x, y, width, height } of boxes) expect(x >= 0 && y >= 0 && x + width <= level.width + 1 && y + height <= level.height + 1).toBe(true);
		// Every arrow stands between two boxes of this level, and lighting up a box names only arrows and boxes that are there.
		const ids = new Set(boxes.map(({ id }: any) => id));
		for (const { above, below, d } of lines) expect(ids.has(above) && ids.has(below) && /^M[-\d. ]/.test(d)).toBe(true);
		for (const { id } of boxes) for (const line of [...lit[`box:${id}`].uses, ...lit[`box:${id}`].usedBy]) expect(lines[line]).toBeDefined();
		expect(stations.length).toBeGreaterThan(0);
		// What stands between two boxes, with the lines of code that say so.
		const { above, below } = lines[0];
		const why = await app.request("code.map.why", { key, id: "", what: `pair ${above}\n${below}` });
		expect(why).toMatchObject({ eyebrow: expect.any(String), says: expect.stringContaining(" uses ") });
		expect(JSON.stringify(why.blocks)).toMatch(/"go":"code:[^"]+#\d/);
		expect((await app.request("code.map.note", { key, id: "" })).blocks).toEqual(expect.arrayContaining([expect.objectContaining({ t: "meter", label: "Places read", value: 0 })]));
		// One level in, the picture of the box it came from says where the camera starts.
		const inside = boxes.find(({ kind }: any) => kind !== "file");
		if (inside) expect((await app.request("code.map", { ...asked, id: inside.id, from: "" })).way).toMatchObject({ isInward: true });
		const { names } = level.blank;
		expect(names.length).toBeGreaterThan(1);
		const { progress: after } = await app.request("code.did", { key, progress: emptyProgress, question: "map:.", credit: 0.5 });
		expect(Object.keys(after.questions)).toEqual(["map:."]);
		const heat = await app.request("code.map.heat", asked);
		if (heat) expect(heat.when.length === heat.steps && heat.captions.length === heat.steps && Object.values(heat.shades).every((shades: any) => shades.length === heat.steps)).toBe(true);
	});

	async function requestGardenFilm(key: string) {
		const made = await app.request("code.tutor.use", {
			key, name: "make_film", arguments: {
				title: "From a list to the console", opening: "How does the garden print its beds?",
				steps: [
					{ title: "Start in main", path: "src/index.ts", start_line: 4, end_line: 6, why: "The loop in main calls readBeds to get the names it will print." },
					{ title: "Read the beds", path: "src/beds.ts", start_line: 2, end_line: 4, why: "The array returned by readBeds contains one name, Herbs." },
					{ title: "Print each name", path: "src/index.ts", start_line: 5, end_line: 5, why: "The loop prints one name on each pass through the array." },
				],
				question: "Where would you add another bed?", answer: "In the array returned by readBeds.",
			},
		});
		expect(made.acts.show).toStartWith("film:");
		return { id: decodeURIComponent(made.acts.show.slice(5)), link: made.acts.show };
	}

	test("a requested film reopens offline with its code and captions, then leaves the shelf when deleted", async () => {
		const open = () => app.request("code.begin", { directory: join(place, "shelf"), ready, views: ["overview", "films", "files"] });
		await open();
		const { key, emptyProgress } = await app.request("code.open", { folder: await garden() });
		const { id, link } = await requestGardenFilm(key);
		expect((await app.request("code.tutor.cite", { key, markdown: `[film:${id}]` })).markdown).toContain(`(${link})`);
		await app.close();
		app = start();
		await open();
		await app.request("code.open", { link: key });
		const movie = await app.request("code.film", { key, id, dark: true });
		expect(movie).toMatchObject({ canDelete: true, isLoose: false, check: { question: "Where would you add another bed?" } });
		expect(movie.beside).toContain("code:src/beds.ts#2-4");
		expect(movie.film.picture.captions.length).toBeGreaterThan(0);
		expect(movie.film.picture.scenes.length).toBeGreaterThan(1);
		const { progress } = await app.request("code.did", { key, film: id, progress: emptyProgress });
		const shelf = await app.request("code.films", { key, progress, wait: true });
		expect(shelf.rows.flatMap((row: any) => row.films).find((card: any) => card.id === id)?.watched).toBe(true);
		expect(progress.questions).toEqual(emptyProgress.questions);
		await app.request("code.film.delete", { key, id });
		expect(await app.request("code.film", { key, id })).toBeNull();
	});

	test("forgetting all work clears a requested film even on a shelf without disk storage", async () => {
		await app.request("code.begin", { ready, views: ["overview", "films", "files"] });
		const folder = await garden();
		const { key } = await app.request("code.open", { folder });
		const { id } = await requestGardenFilm(key);
		await app.request("code.forget", { key });
		await app.request("code.open", { folder });
		expect((await app.request("code.film", { key, id })).id).toBe(id);
		await app.request("code.forget", { key, all: true });
		await app.request("code.open", { folder });
		expect(await app.request("code.film", { key, id })).toBeNull();
	});

	test("makes questions for the arcade of a lesson and of a repository", async () => {
		const taught = "**Mitosis** produces two identical daughter cells, whereas **meiosis** produces four genetically different gametes.\n\n1. **Prophase** condenses the chromosomes.\n2. **Metaphase** lines them up in the middle.\n3. **Anaphase** pulls the sister chromatids apart.\n4. **Telophase** forms two new nuclei.";
		const lesson = await app.request("games.lesson", { messages: [{ role: "user", content: "What is mitosis?" }, { role: "assistant", content: [{ type: "text", text: taught }] }] });
		expect(lesson).toMatchObject({ origin: "chat", items: expect.arrayContaining([expect.objectContaining({ type: "sequence" })]) });
		expect(await app.request("games.lesson", { messages: [] })).toBeNull();

		await begin();
		const { key, emptyProgress } = await app.request("code.open", { link: "github.com/karpathy/micrograd" });
		const games = await app.request("code.games", { key, progress: emptyProgress });
		expect(games).toMatchObject({ id: "repository:karpathy/micrograd", origin: "repository" });
		expect(games.items.length).toBeGreaterThan(4);
	});

	test("gives a tutor its prompt and its tools, and turns citations into links", async () => {
		const folder = await garden();
		await begin();
		const { key, sha, chat } = await app.request("code.open", { folder });
		const { text } = await app.request("code.tutor.prompt", { key, stance: "answer" });
		expect(text).toContain("## This conversation is about one repository");
		expect(text).toContain("Do not quiz them unless they ask.");
		expect(text).not.toContain("start_practice");
		const { tools } = await app.request("code.tutor.tools", { key });
		expect(tools.map(({ name }: any) => name)).toEqual(["current_view", "search_code", "read_code", "trace_code", "show_code", "learner_progress", "read_story", "why_code"]);
		const use = (name: string, args: object, more = {}) => app.request("code.tutor.use", { key, name, arguments: args, ...more });
		expect((await use("read_code", { path: "src/beds.ts" })).text).toContain("2  export function readBeds(): string[] {");
		expect(await use("show_code", { path: "src/beds.ts", start_line: 2, end_line: 4 })).toMatchObject({ acts: { show: "code:src/beds.ts#2-4" } });
		expect((await use("why_code", { path: "src/beds.ts" })).text).toContain("The herbs died twice");
		expect((await use("current_view", {}, { sight: { view: "files", picked: { path: "src/beds.ts", startLine: 2, endLine: 2 } } })).text).toContain("They selected src/beds.ts:2.");
		const cite = async (markdown: string) => (await app.request("code.tutor.cite", { key, markdown })).markdown;
		expect(await cite("It reads the beds [src/beds.ts:2-4], and `[src/beds.ts:2]` is code.")).toBe("It reads the beds [src/beds.ts:2-4](code:src/beds.ts#2-4), and `[src/beds.ts:2]` is code.");
		expect(await cite("See [src/beds.ts:90].")).toBe("See [src/beds.ts:90 (not in this commit)](missing:).");
		const before = { stays: [{ sha: "0".repeat(40), from: 5 }, { sha, from: 9 }], writtenAt: 7 };
		expect((await app.request("code.tutor.cite", { key, markdown: "See [src/beds.ts:2].", ...before })).markdown).toBe(`See [src/beds.ts:2 (at 0000000)](past:${"0".repeat(40)}).`);
		const { id, exact } = await app.request("code.lines", { key, path: "src/beds.ts", startLine: 2, endLine: 2 });
		expect(await app.request("code.tutor.reveal", { key, id, exact })).toBe("code:src/beds.ts#2");
		expect(await app.request("code.tutor.reveal", { key, id: "code:src/beds.ts:3", exact })).toBe("code:src/beds.ts#2");
		expect(await app.request("code.tutor.reveal", { key, id: "paper:7", exact })).toBeNull();
		expect(await app.request("code.tutor.starters", { key, view: "files" })).toContainEqual({ label: "Assess", text: "Test me on what I have read so far", detail: "questions settled by the code" });
		expect(await app.request("code.tutor.arrive", { key, kept: JSON.stringify([{ sha: "0".repeat(40), from: 5 }]) })).toMatchObject({ stays: [{ from: 5 }, { sha }] });
		expect(chat).toBe(`codebase:folder:${folder}`);
	});
});
