import type { Citation, CodebaseIndex, CodebaseQuestion, CodebaseTour, FileEdge, IndexedFile, IndexedSymbol, QuestionBank, TourStop } from "../../../../shared/codebase/index.js";

/** A three-file repository: a command that loads its configuration and starts a server. */

export const SHA = "1234567890abcdef1234567890abcdef12345678";

export const TEXTS: Readonly<Record<string, string>> = {
	"src/cli.ts": `import { loadConfig } from "./config/load";
import { startServer } from "./server";

/** Runs the command. */
export function main(argv: string[]) {
	const config = loadConfig(argv[0] ?? "app.json");
	return startServer(config);
}
`,
	"src/config/load.ts": `import { readFileSync } from "node:fs";

export interface Config { port: number }

/** Reads a configuration file. */
export function loadConfig(path: string): Config {
	const text = readFileSync(path, "utf8");
	return parse(text);
}

function parse(text: string): Config {
	return JSON.parse(text);
}
`,
	"src/server.ts": `import type { Config } from "./config/load";

export class Server {
	constructor(private readonly config: Config) {}
	listen() {
		return this.config.port;
	}
}

export function startServer(config: Config) {
	return new Server(config).listen();
}
`,
};

const symbol = (name: string, kind: IndexedSymbol["kind"], line: number, endLine: number, rest: Partial<IndexedSymbol> = {}): IndexedSymbol => ({ name, kind, line, endLine, ...rest });
const exported = { exported: true } as const;

function file(path: string, module: number, rank: number, layer: number, symbols: IndexedSymbol[], imports: FileEdge[]): IndexedFile {
	const text = TEXTS[path]!;
	const lines = text.split("\n").length - 1;
	return { path, category: "source", language: "typescript", size: text.length, lines, code: lines, comments: 0, complexity: 1, hash: path.padEnd(16, "0").slice(0, 16), module, rank, layer, symbols, imports };
}

export const INDEX: CodebaseIndex = {
	schemaVersion: 1,
	analyser: 1,
	repo: { kind: "github", owner: "acme", name: "serve", sha: SHA, subpath: "", committedAt: "2026-12-01T00:00:00Z" },
	limits: { maxFiles: 100, maxFileBytes: 100_000, maxTotalBytes: 1_000_000, maxIndexBytes: 1_000_000 },
	stats: { listedFiles: 3, listedBytes: 900, analysedFiles: 3, analysedBytes: 900, lines: 33, symbols: 7, edges: 3, cycles: 0, languages: [{ language: "typescript", files: 3, lines: 33 }] },
	readme: null,
	license: null,
	packages: [],
	files: [
		file("src/cli.ts", 0, 100_000, 2, [symbol("main", "function", 5, 8, { ...exported, doc: "Runs the command.", signature: "function main(argv: string[])" })],
			[{ to: 1, line: 1, names: ["loadConfig"] }, { to: 2, line: 2, names: ["startServer"] }]),
		file("src/config/load.ts", 1, 600_000, 0, [
			symbol("Config", "interface", 3, 3, exported),
			symbol("loadConfig", "function", 6, 9, { ...exported, doc: "Reads a configuration file." }),
			symbol("parse", "function", 11, 13),
		], []),
		file("src/server.ts", 0, 300_000, 1, [
			symbol("Server", "class", 3, 8, exported),
			symbol("constructor", "method", 4, 4, { parent: "Server" }),
			symbol("listen", "method", 5, 7, { parent: "Server" }),
			symbol("startServer", "function", 10, 12, exported),
		], [{ to: 1, line: 1, names: ["Config"] }]),
	],
	skipped: [],
	modules: [
		{ path: "src", name: "src", kind: "source", purpose: "The command and its server.", purposeSource: "derived", files: 2, lines: 20, languages: ["typescript"], dependsOn: [{ to: 1, edges: 2 }], layer: 1, keyFiles: [2, 0] },
		{ path: "src/config", name: "config", kind: "source", purpose: "Reads configuration.", purposeSource: "doc-comment", files: 1, lines: 13, languages: ["typescript"], dependsOn: [], layer: 0, keyFiles: [1] },
	],
	entryPoints: [{ file: 0, kind: "main-function", name: "main", reason: "src/cli.ts exports main", line: 5 }],
	hotPaths: [{ entry: 0, files: [0, 1] }],
	cycles: [],
	dependencies: [{ name: "node:fs", files: 1 }],
};

const cite = (path: string, startLine: number, endLine: number): Citation => ({ path, startLine, endLine, sha: SHA, excerptHash: "0".repeat(16) });
export const excerpt = (path: string, startLine: number, endLine: number) => TEXTS[path]!.split("\n").slice(startLine - 1, endLine).join("\n");

function stop(id: string, kind: TourStop["kind"], title: string, path: string, startLine: number, endLine: number, module: string, rest: Partial<TourStop> = {}): TourStop {
	return { id, kind, title, path, startLine, endLine, symbols: [], why: `Look at \`${title}\`.`, module, prerequisites: [], next: [], citation: cite(path, startLine, endLine), excerpt: excerpt(path, startLine, endLine), ...rest };
}

export const TOUR: CodebaseTour = {
	schemaVersion: 1,
	repo: { owner: "acme", name: "serve", sha: SHA },
	stops: [
		stop("entry", "entry", "main", "src/cli.ts", 5, 8, "src", { symbols: ["main"], next: [{ to: "config", via: "calls `loadConfig`", line: 6 }, { to: "server", via: "calls `startServer`", line: 7 }] }),
		stop("config", "spine", "loadConfig", "src/config/load.ts", 6, 9, "src/config", { symbols: ["loadConfig"], prerequisites: ["entry"] }),
		stop("server", "spine", "startServer", "src/server.ts", 10, 12, "src", { symbols: ["startServer"], prerequisites: ["entry"] }),
	],
};

function question(id: string, kind: CodebaseQuestion["kind"], difficulty: CodebaseQuestion["difficulty"], module: string, stopId: string | null, citation: Citation): CodebaseQuestion {
	return {
		id, kind, difficulty, module, stopId, citations: [citation],
		question: { id, kind: "multiple_choice", prompt: `Question ${id}?`, choices: [{ id: "a", label: "The right one" }, { id: "b", label: "The wrong one" }], correctAnswer: "a", explanation: `Because of ${citation.path}.` },
	};
}

export const BANK: QuestionBank = {
	schemaVersion: 1,
	repo: { owner: "acme", name: "serve", sha: SHA },
	seed: "test",
	questions: [
		question("q1", "locate", "easy", "src/config", "config", cite("src/config/load.ts", 6, 6)),
		question("q2", "structure", "easy", "src", "server", cite("src/server.ts", 1, 1)),
		question("q3", "trace", "medium", "src", "entry", cite("src/cli.ts", 5, 8)),
		question("q4", "read", "medium", "src/config", "config", cite("src/config/load.ts", 8, 8)),
		question("q5", "locate", "medium", "src", "server", cite("src/server.ts", 10, 10)),
		question("q6", "read", "hard", "src", "server", cite("src/server.ts", 6, 6)),
		question("q7", "structure", "hard", "src", null, cite("src/cli.ts", 1, 2)),
	],
};
