/**
 * Reads a learner's codebase for the desktop app in Blood, with the same code as the web app and the command line
 * (shared/codebase). It calls no model and no network.
 *
 * The app starts it as a child of its own when a learner opens a folder, so that a large codebase never keeps the
 * lessons waiting. It speaks JSON lines like the host process (desktop/contract/host):
 *
 *   {"id":1,"method":"open","params":{"directory":"/home/ada/project"}}   what the codebase is, and a tour of it
 *   {"id":2,"method":"plate","params":{"id":"src"}}                       one level of the map, laid out
 *   {"id":3,"method":"file","params":{"path":"src/main.ts"}}              a file with what is known about it
 *   {"id":4,"method":"search","params":{"query":"where are lessons kept"}}
 *
 * While it reads a folder it tells {"event":"progress","payload":{"phase":"fetching","done":12,"total":80}}. It ends
 * when its input does.
 */
import { execFile } from "node:child_process";
import { Console } from "node:console";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
	atlasPlate, buildAtlas, buildCodebaseIndex, buildTour, layoutPlate, linkKey, plateCaption, searchCodebase,
	type Atlas, type AtlasNeighbour, type AtlasNode, type BuiltIndex, type CodebaseTour,
} from "../../../shared/codebase/index.js";
import { languageName } from "../../../shared/codebase/tour.js";
import { createLocalSource } from "../../../src/core/codebase-source.js";
import { readLines } from "../../contract/host/lines.js";

/** Longer files are shown up to here. */
const MOST_TEXT = 512 * 1024;
const PROGRESS_MS = 100;

const answers = process.stdout;
// Whatever a library prints must not be mistaken for an answer.
globalThis.console = new Console(process.stderr, process.stderr);
const send = (message: Record<string, unknown>) => { answers.write(`${JSON.stringify(message)}\n`); };

interface Opened { built: BuiltIndex; atlas: Atlas; tour: CodebaseTour }
let opened: Opened | undefined;

const known = (): Opened => {
	if (!opened) throw new Error("No codebase is open.");
	return opened;
};
const text = (value: unknown, name: string): string => {
	if (typeof value !== "string") throw new Error(`${name} must be a text.`);
	return value;
};

const box = ({ id, kind, name, path, purpose, files, lines }: AtlasNode) => ({ id, kind, name, path, purpose, files: files.length, lines });
const neighbour = ({ node, count }: AtlasNeighbour) => ({ ...box(node), count });

/**
 * A folder can bring settings for git that name programs, and git runs these when somebody only looks at the files.
 * They are taken back for this process. What learners have set for all of their folders stays.
 */
async function disarmGit(directory: string) {
	const { stdout } = await promisify(execFile)("git", ["-C", directory, "config", "--list", "--show-scope", "--name-only", "-z"]).catch(() => ({ stdout: "" }));
	const words = stdout.split("\0");
	const filters = words.filter((name, at) => at % 2 === 1 && /^(?:local|worktree)$/.test(words[at - 1]!) && /^filter\./i.test(name));
	const taken = [["core.fsmonitor", "false"], ...filters.map((name) => [name, /\.required$/i.test(name) ? "false" : ""])];
	taken.forEach(([name, value], at) => Object.assign(process.env, { [`GIT_CONFIG_KEY_${at}`]: name, [`GIT_CONFIG_VALUE_${at}`]: value }));
	// What a partial clone left out would come from the network, and by a program that the folder may name.
	Object.assign(process.env, { GIT_CONFIG_COUNT: String(taken.length), GIT_NO_LAZY_FETCH: "1" });
}

async function open(params: Record<string, unknown>) {
	const directory = resolve(text(params.directory, "The folder").replace(/^~(?=\/|$)/, homedir()));
	await disarmGit(directory);
	let last = 0;
	const built = await buildCodebaseIndex(createLocalSource(directory), {
		onProgress: ({ phase, filesDone: done, filesTotal: total }) => {
			if (Date.now() - last < PROGRESS_MS) return;
			last = Date.now();
			send({ event: "progress", payload: { phase, done, total } });
		},
	});
	const { index, files } = built;
	if (!index.files.length) throw new Error("There is nothing to read in this folder.");
	opened = { built, atlas: buildAtlas(index), tour: buildTour(index, files) };
	const { repo, stats, readme, license, packages, entryPoints, dependencies, skipped } = index;
	return {
		directory, name: repo.name, commit: repo.committedAt && !repo.dirty ? repo.sha.slice(0, 10) : "", changed: repo.dirty === true, summary: packages.find(({ description }) => description)?.description ?? readme?.summary ?? "",
		title: readme?.title ?? repo.name, licence: license?.spdx ?? "", files: stats.analysedFiles, lines: stats.lines,
		languages: stats.languages.slice(0, 5).map(({ language, lines }) => ({ name: languageName(language), lines })),
		doors: entryPoints.slice(0, 6).map(({ file, name, reason, line }) => ({ path: index.files[file]!.path, name, reason, line: line ?? 1 })),
		libraries: dependencies.slice(0, 10).map(({ name }) => name),
		left: skipped.reduce((sum, { count }) => sum + count, 0),
		tour: opened.tour.stops.map(({ id, title, path, startLine, endLine, why, symbols }) => ({ id, title, path, startLine, endLine, why, symbols })),
	};
}

/** The tip of the arrow at the end of a line between two boxes, or at its start for a link that goes back. */
function tip(d: string, back: boolean): string {
	const numbers = d.match(/-?[\d.]+/g)!.map(Number);
	const [startX, startY] = numbers as [number, number];
	if (numbers.length === 3) {
		const [x, behind] = back ? [startX, 7] : [numbers[2]!, -7];
		return `M${x + behind} ${startY - 4}L${x} ${startY}L${x + behind} ${startY + 4}z`;
	}
	const [x, y] = back ? [startX, startY] : numbers.slice(-2) as [number, number];
	// A line between two boxes of one row ends at the bottom of both.
	const behind = back || y === startY ? 7 : -7;
	return `M${x - 4} ${y + behind}L${x} ${y}L${x + 4} ${y + behind}z`;
}

function plate({ id, width, height }: Record<string, unknown>) {
	const { atlas } = known();
	const level = atlasPlate(atlas, text(id, "The place"));
	const room = { boxMin: 168, boxMax: 420, head: 88, innerMin: 0, innerMax: 0, pad: 0, gapX: 18, gapY: 46, width: Number(width) || 760, height: Number(height) || 420 };
	const { boxes, lines, ...size } = layoutPlate(level, room);
	const all = new Map([...level.rows.flat(), ...(level.rest ? [level.rest] : []), ...level.around].map((node) => [node.id, node]));
	return {
		...box(level.node), width: size.width, height: size.height, caption: plateCaption(level), trail: level.trail.map(({ id, name }) => ({ id, name })),
		boxes: boxes.map(({ id, x, y, width, height }) => ({ ...box(all.get(id)!), x, y, width, height })),
		links: lines.filter(({ implied }) => !implied).map(({ d, down, up }) => ({ d, tips: (down ? tip(d, false) : "") + (up ? tip(d, true) : ""), circular: up !== undefined && level.upward.has(linkKey(up)) })),
		beside: [...(level.rest ? [level.rest] : []), ...level.around].map(box), usedBy: level.usedBy.map(neighbour), uses: level.uses.map(neighbour),
		libraries: level.libraries.map(({ name }) => name), doors: level.doors.map(({ box, path, entry }) => ({ box, path, name: entry.name, reason: entry.reason })),
	};
}

function file({ path }: Record<string, unknown>) {
	const { built: { index, files }, atlas } = known();
	const at = index.files.findIndex((one) => one.path === path);
	const whole = files.get(text(path, "The path"));
	if (at < 0 || whole === undefined) throw new Error("This file was not read.");
	const { language, lines, summary, symbols, imports, category } = index.files[at]!;
	const place = atlas.chains[at]!.at(-2) ?? "";
	return {
		path, syntax: /\.[jt]sx$/.test(text(path, "The path")) ? text(path, "The path").slice(-3) : language ?? "", lines, category, summary: summary ?? "", place, text: whole.slice(0, MOST_TEXT), cut: whole.length > MOST_TEXT,
		symbols: symbols.map(({ name, kind, line, endLine, doc, parent }) => ({ name, kind, line, endLine, doc: doc ?? "", parent: parent ?? "" })),
		uses: imports.map(({ to, line, names }) => ({ path: index.files[to]!.path, line, names: names ?? [] })),
		usedBy: index.files.flatMap((one) => one.imports.filter(({ to }) => to === at).slice(0, 1).map(({ line, names }) => ({ path: one.path, line, names: names ?? [] }))),
	};
}

function search({ query }: Record<string, unknown>) {
	const { built: { index, files } } = known();
	return searchCodebase(index, text(query, "The question"), { files, limit: 20 });
}

const methods: Record<string, (params: Record<string, unknown>) => unknown> = { open, plate, file, search };

readLines(process.stdin, (line) => {
	void (async () => {
		let id: unknown = null;
		try {
			const request = JSON.parse(line) as { id?: unknown; method?: unknown; params?: Record<string, unknown> };
			id = request.id ?? null;
			const method = typeof request.method === "string" && Object.hasOwn(methods, request.method) ? methods[request.method] : undefined;
			if (!method) throw new Error("The reader has no such method.");
			send({ id, ok: true, result: await method(request.params ?? {}) });
		} catch (error) {
			send({ id, ok: false, error: { message: error instanceof Error ? error.message : String(error) } });
		}
	})();
}, () => process.exit(0));
send({ event: "ready" });
