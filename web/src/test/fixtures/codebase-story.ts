import type { Citation, CodebaseQuestion, CodebaseStory, StorySource } from "../../../../shared/codebase/index.js";
import { SHA } from "./codebase";

/** The story of the three-file repository in `codebase.ts`. The people, the discussions and the repository are made up. */

const home = "https://github.com/acme/serve";
const cite = (path: string, startLine: number, endLine: number): Citation => ({ path, startLine, endLine, sha: SHA, excerptHash: "0".repeat(16) });
const day = (date: string) => `${date}T12:00:00Z`;
const [FIRST, NEWEST] = ["a1".repeat(20), "b2".repeat(20)];
const commit = (id: string, title: string, date: string, by: string): StorySource => ({ id: `commit:${id}`, kind: "commit", title, url: `${home}/commit/${id}`, date: day(date), by });
const pull = (number: number, title: string, date: string, by: string): StorySource => ({ id: `pull:${number}`, kind: "pull", title, url: `${home}/pull/${number}`, date: day(date), by, state: "merged" });
const issue = (number: number, title: string, date: string, by: string, state: "open" | "closed"): StorySource => ({ id: `issue:${number}`, kind: "issue", title, url: `${home}/issues/${number}`, date: day(date), by, state });

/** Changes in each month from March 2024 to December 2026. */
const COMMAND = [6, 9, 4, 2, 1, 0, 0, 3, 5, 8, 14, 11, 4, 2, 1, 1, 0, 2, 1, 0, 0, 4, 9, 16, 12, 6, 3, 2, 1, 1, 0, 2, 3, 5];
const CONFIG = [0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 12, 5, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export const STORY: CodebaseStory = {
	schemaVersion: 1,
	repo: { owner: "acme", name: "serve", sha: SHA },
	readAt: "2026-12-29T09:00:00Z",
	coverage: { commits: 214, complete: true, from: day("2024-03-04"), to: day("2026-12-18"), issues: 61, pulls: 48, gaps: ["Replies to issues were read only for the twelve most discussed ones."] },
	purpose: [
		{ text: "Every demo I gave began with ten minutes of server settings. `serve` is what is left when you take those away.", source: "document:README.md#5" },
		{ text: "One file in, one server out. If it needs a flag, it probably needs a different tool.", source: `commit:${FIRST}` },
	],
	people: [
		{ id: "wren", name: "Wren Halloway", handle: "wrenh", url: "https://github.com/wrenh", kind: "person", roles: ["started", "maintains"], areas: ["src", "src/config"], since: day("2024-03-04"), latest: day("2026-12-18") },
		{ id: "ovid", name: "Ovid Marsh", handle: "omarsh", url: "https://github.com/omarsh", kind: "person", roles: ["writes", "reviews"], areas: ["src"], since: day("2024-10-02"), latest: day("2026-12-11") },
		{ id: "juno", name: "Juno Prake", handle: "jprake", url: "https://github.com/jprake", kind: "person", roles: ["reports"], areas: [], since: day("2024-12-09"), latest: day("2025-02-14") },
		{ id: "claude", name: "Claude", handle: null, url: null, kind: "agent", roles: ["writes"], areas: ["src"], since: day("2026-01-20"), latest: day("2026-12-11") },
		{ id: "bumper", name: "bumper[bot]", handle: "bumper[bot]", url: null, kind: "bot", roles: [], areas: [], since: day("2025-04-01"), latest: day("2026-11-02") },
	],
	sources: [
		{ id: "document:README.md#5", kind: "document", title: "README.md", url: `${home}/blob/${SHA}/README.md#L5`, date: null, by: null },
		commit(FIRST, "Serve one folder from one file", "2024-03-04", "wren"),
		issue(12, "A typo in the config starts a server with no port", "2024-12-09", "juno", "closed"),
		pull(15, "Read the configuration before anything listens", "2024-12-20", "ovid"),
		pull(18, "Take the config watcher out again", "2025-02-14", "wren"),
		{ id: "release:v1.0.0", kind: "release", title: "1.0.0", url: `${home}/releases/tag/v1.0.0`, date: day("2025-03-01"), by: "wren" },
		issue(33, "Stopping the server drops requests that are still being answered", "2026-01-08", "juno", "closed"),
		pull(35, "Let the server finish what it is answering", "2026-01-26", "ovid"),
		pull(47, "Say which line of the configuration is wrong", "2026-12-11", "ovid"),
		commit(NEWEST, "Point at the line in the error for a missing port", "2026-12-18", "wren"),
		issue(41, "Read the configuration from the environment", "2026-05-20", "juno", "open"),
		issue(52, "The help text still mentions `--watch`", "2026-10-03", "ovid", "open"),
		{ id: "document:ROADMAP.md#3", kind: "document", title: "ROADMAP.md", url: `${home}/blob/${SHA}/ROADMAP.md#L3`, date: null, by: null },
		{ id: "document:CONTRIBUTING.md#8", kind: "document", title: "CONTRIBUTING.md, How we decide", url: `${home}/blob/${SHA}/CONTRIBUTING.md#L8`, date: null, by: null },
	],
	eras: [
		{ id: "first", from: day("2024-03-04"), to: "2024-10-01T00:00:00Z", title: "One command", summary: "A single file that served a folder, written over a spring and then left alone.", busiest: ["src"], appeared: ["src"], removed: [], joined: ["wren"], moments: ["one-file"] },
		{ id: "config", from: "2024-10-01T00:00:00Z", to: "2025-10-01T00:00:00Z", title: "Settings, and what they broke", summary: "People began to depend on it. Configuration became a part of its own in `src/config`, and a watcher came and went.", busiest: ["src", "src/config"], appeared: ["src/config"], removed: ["src/watch"], joined: ["ovid", "juno"], moments: ["check-first", "no-watcher", "one-point-oh"] },
		{ id: "steady", from: "2025-10-01T00:00:00Z", to: day("2026-12-18"), title: "Stopping well", summary: "Little was added. Most of the work went into how the server stops and how it explains mistakes.", busiest: ["src"], appeared: [], removed: [], joined: [], moments: ["finish-answers"] },
	],
	moments: [
		{ id: "one-file", kind: "beginning", title: "Serve one folder from one file", date: day("2024-03-04"), problem: null, reasons: [{ kind: "need", basis: "stated", text: "Setting up a server took longer than the demo it was for.", quotes: [{ text: "One file in, one server out. If it needs a flag, it probably needs a different tool.", source: `commit:${FIRST}` }] }], turnedDown: [], people: [{ person: "wren", part: "made" }], modules: ["src"], paths: ["src/server.ts"], change: { commit: FIRST }, sources: [`commit:${FIRST}`] },
		{ id: "check-first", kind: "decision", title: "Read the configuration before anything listens", date: day("2024-12-20"), problem: { text: "I wrote `prot: 8080` and got a server that listens on nothing and says nothing. It took me an hour.", source: "issue:12" }, reasons: [{ kind: "bug", basis: "linked", text: "A mistake in the configuration was only noticed after the server had started.", quotes: [{ text: "So a mistake stops the program, instead of a server nobody can reach.", source: "pull:15" }] }], turnedDown: [{ text: "We could fall back to port 3000, but then the typo is still there and nobody knows.", source: "pull:15" }], people: [{ person: "juno", part: "raised" }, { person: "ovid", part: "made" }, { person: "wren", part: "reviewed" }], modules: ["src/config", "src"], paths: ["src/config/load.ts", "src/cli.ts"], change: { pull: 15 }, sources: ["pull:15", "issue:12"] },
		{ id: "no-watcher", kind: "undo", title: "Take the config watcher out again", date: day("2025-02-14"), problem: null, reasons: [{ kind: "undo", basis: "stated", text: "Restarting on every save surprised people more than it helped them.", quotes: [{ text: "Three reports in a week, all the same: the server went away while I was typing.", source: "pull:18" }] }], turnedDown: [], people: [{ person: "wren", part: "made" }], modules: ["src/config"], paths: ["src/config/load.ts"], change: { pull: 18 }, sources: ["pull:18"] },
		{ id: "one-point-oh", kind: "release", title: "Version 1.0", date: day("2025-03-01"), problem: null, reasons: [{ kind: "design", basis: "stated", text: "The shape of the configuration file is now a promise.", quotes: [{ text: "From here on, a file that works today keeps working.", source: "release:v1.0.0" }] }], turnedDown: [], people: [{ person: "wren", part: "made" }], modules: ["src"], paths: ["src/cli.ts"], change: null, sources: ["release:v1.0.0"] },
		{ id: "finish-answers", kind: "incident", title: "Let the server finish what it is answering", date: day("2026-01-26"), problem: { text: "Every deploy cuts off whoever is downloading at that moment.", source: "issue:33" }, reasons: [{ kind: "design", basis: "inferred", text: "This looks like a fix: it changes how `listen` ends and adds a test.", quotes: [] }], turnedDown: [], people: [{ person: "juno", part: "raised" }, { person: "ovid", part: "made" }], modules: ["src"], paths: ["src/server.ts"], change: { pull: 35 }, sources: ["pull:35", "issue:33"] },
	],
	threads: [
		{ id: "errors", title: "Errors that say where to look", from: day("2026-10-20"), to: day("2026-12-18"), open: true, people: ["ovid", "wren"], modules: ["src/config", "src"], reasons: [{ kind: "need", basis: "stated", text: "An error should name the line to change.", quotes: [{ text: "Tell me the line, not the stack.", source: "pull:47" }] }], changes: [`commit:${NEWEST}`, "pull:47"] },
	],
	pulse: {
		step: "month", start: "2024-03-01", all: COMMAND.map((count, month) => count + CONFIG[month]!), modules: [COMMAND, CONFIG],
		files: [{ changes: [7, 2, 32, 2], recent: 2, fixes: 1 }, { changes: [9, 7, 10, 12, 23, 2], recent: 0, fixes: 4 }, { changes: [0, 6, 1, 9, 23, 14, 33, 4], recent: 5, fixes: 6 }],
	},
	direction: {
		parts: [
			{ module: "src", trend: "busy", text: "Changed ten times in the last three months, mostly to explain mistakes better." },
			{ module: "src/config", trend: "settled", text: "`src/cli.ts` and `src/server.ts` both lean on it, and it has not changed since March." },
		],
		wanted: ["issue:41"],
		planned: [{ text: "Next: settings from the environment, for people who run this in containers.", source: "document:ROADMAP.md#3" }],
	},
	foundations: [
		{ id: "rfc:9110", kind: "standard", title: "HTTP Semantics", url: "https://www.rfc-editor.org/rfc/rfc9110", citations: [cite("src/server.ts", 5, 7)], words: "Follows RFC 9110 for what `listen` may answer while it is stopping." },
		{ id: "doi:10.5555/1234567", kind: "paper", title: null, url: "https://doi.org/10.5555/1234567", citations: [cite("src/config/load.ts", 11, 13)], words: "Reads the file in one pass, as the paper suggests." },
	],
	takingPart: { guide: "CONTRIBUTING.md", conduct: null, decisions: { text: "Open an issue with the problem before the solution. Two of us have to agree that the problem is real.", source: "document:CONTRIBUTING.md#8" }, owners: [{ paths: "src/config/", people: ["ovid", "wren"] }], firstIssues: ["issue:52"] },
};

/** Questions about its reasons, as they join the questions about its code. */
export const WHY: CodebaseQuestion[] = [
	{
		id: "why-check-first", kind: "why", difficulty: "medium", module: "src/config", stopId: null, citations: [cite("src/config/load.ts", 6, 9)],
		question: { id: "why-check-first", kind: "multiple_choice", prompt: "What problem made them read the configuration before the server starts?", choices: [{ id: "a", label: "A typo gave a server that listened on nothing" }, { id: "b", label: "Reading it later was too slow" }, { id: "c", label: "Two servers could take the same port" }], correctAnswer: "a", explanation: "Somebody wrote `prot` for `port`, and nothing said so." },
		quotes: [{ text: "I wrote `prot: 8080` and got a server that listens on nothing and says nothing. It took me an hour.", title: "A typo in the config starts a server with no port", url: `${home}/issues/12`, date: day("2024-12-09") }],
	},
];
