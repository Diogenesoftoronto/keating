import { MERCURY_2_PROFILE } from "../../packages/runtime-config/src/index.js";

export interface CommandSpec {
	name: string;
	args: string;
	section: string;
	description: string;
	shellOnly?: boolean;
	cliOnly?: boolean;
}

export const extensionCommandSpecs: CommandSpec[] = [
	{ name: "plan",         args: "<topic>",        section: "Teaching",      description: "Generate a deterministic lesson plan artifact." },
	{ name: "map",          args: "<topic>",        section: "Teaching",      description: "Generate a Mermaid concept map." },
	{ name: "animate",      args: "<topic>",        section: "Teaching",      description: "Generate a Hyperframes animation bundle." },
	{ name: "explain",      args: "<film.json> [options]", section: "Teaching", description: "Make a narrated film about code from an outline or a spec.", cliOnly: true },
	{ name: "codebase",     args: "index|tour|quiz|course|story|search|diff|why <repository|file> [options]", section: "Teaching", description: "Learn a repository: what is in it, a tour, questions, a whole course, its story, search, what changed, and why code is there.", cliOnly: true },
	{ name: "learn",        args: "<topic>",        section: "Teaching",      description: "Start a Socratic teaching session.", shellOnly: true },
	{ name: "diagnose",     args: "<topic>",        section: "Teaching",      description: "Map prerequisites and knowledge gaps.", shellOnly: true },
	{ name: "bridge",       args: "<topic>",        section: "Teaching",      description: "Show what of an idea carries over to other fields, and what does not.", shellOnly: true },
	{ name: "quiz",         args: "<topic>",        section: "Assessment",    description: "Generate retrieval practice questions." },
	{ name: "verify",       args: "<topic>",        section: "Assessment",    description: "Generate a fact-checking checklist before teaching." },
	{ name: "bench",        args: "[topic]",        section: "Optimization",  description: "Summarize recorded learner evidence and its measurement limits." },
	{ name: "teaching-bench", args: "[--cases <JSON pack>]", section: "Optimization", description: "Execute training episodes without accessing a release holdout.", cliOnly: true },
	{ name: "learning-check", args: "start|show|list|submit [options]", section: "Assessment", description: "Record revision-linked prechecks, postchecks, delayed recall, and transfer.", cliOnly: true },
	{ name: "evolve",       args: "[topic]",        section: "Optimization",  description: "Save unvalidated policy proposals; preserve the active policy." },
	{ name: "prompt-evolve",args: "[name]",         section: "Optimization",  description: "Propose a revised prompt template; preserve the source prompt." },
	{ name: "prompt-eval",  args: "<prompt>",         section: "Optimization",  description: "Evaluate a prompt template in a single pass." },
	{ name: "improve",      args: "[history|accept <id>|reject <id>]", section: "Self-Improvement", description: "Generate or resolve a self-improvement proposal." },
	{ name: "auto-improve", args: "",               section: "Self-Improvement", description: "Propose one teaching skill and require fresh validation and sealed holdout gates." },
	{ name: "edit",         args: "<file> [--backup-dir=DIR]", section: "Self-Improvement", description: "Apply a search/replace edit to a source file. Reads search/replace from stdin or prompts interactively.", cliOnly: true },
	{ name: "export",       args: "--finetune [options]", section: "Export", description: "Export Keating data for fine-tuning or downstream workflows.", cliOnly: true },
	{ name: "import",       args: "--finetune <path> [options]", section: "Export", description: "Import fine-tune JSONL as Keating session data.", cliOnly: true },
	{ name: "feedback",     args: "<up|down|confused> [topic] [--comment=text]", section: "Session",   description: "Record session feedback with optional comment." },
	{ name: "setup",        args: "",               section: "Session",       description: "Choose provider, model, thinking level and runtime." },
	{ name: "packages",     args: "[list|add <source>|remove <source>|recommended]", section: "Session", description: "Manage extra Pi packages loaded by Keating.", shellOnly: true },
	{ name: "timeline",     args: "",               section: "Review",        description: "Show engagement timeline for all topics." },
	{ name: "learner-state",args: "",               section: "Review",        description: "Show learner profile and session history." },
	{ name: "due",          args: "",               section: "Review",        description: "Show topics due for spaced-review." },
	{ name: "policy",       args: "",               section: "Session",       description: "Show the active hyperteacher policy." },
	{ name: "speech",       args: "",               section: "Session",       description: "Show optional voice-tool status.", shellOnly: true },
	{ name: "trace",        args: "[query]",        section: "Session",       description: "Browse debug traces and artifacts." },
	{ name: "outputs",      args: "",               section: "Session",       description: "Browse all Keating artifacts.", shellOnly: true },
	{ name: "version",      args: "",               section: "Session",       description: "Show the Keating version number.", shellOnly: true },
];

/** Where `keating <name>` takes more than `/<name>` in the shell does. */
const COMMAND_LINE_ROWS: Record<string, Partial<CommandSpec>> = {
	"auto-improve": { args: "[--cases <JSON pack>] [--force]" },
	due: { args: "[--readiness]" },
	setup: { args: "[--yes]", description: "Choose provider, model, thinking level and runtime. --yes writes the defaults without asking." },
};

export const cliCommandSpecs: CommandSpec[] = [
	{ name: "openui-diagnostics", args: "<export.json|->|schema [filters]", section: "Review", description: "Measure OpenUI use and response timing from content-free turn evidence." },
	{ name: "sync", args: "[login|logout|status|list|open <id>|add <file>]", section: "Core", description: "Sync encrypted account conversations across devices; keep hosted inference separate." },
	{ name: "shell",        args: "[prompt]",       section: "Core",          description: "Launch the AI-powered hyperteacher shell." },
	{ name: "tui",          args: "[prompt]",       section: "Core",          description: "Launch the OpenTUI host over Pi RPC." },
	{ name: "profile",      args: "[--name=NAME] [--image=FILE|--initials=XY|--learner]", section: "Core", description: "Show or set the name and portrait beside your messages in the terminal app." },
	{ name: "login",        args: `[notorganic] [--manual] [--model=inkling-2-small|balanced|flint|${MERCURY_2_PROFILE.id}] [--tutor] [--judgement] | --status`, section: "Core", description: "Connect Not Organic hosted inference, with optional tutor consultation and judgement access." },
	{ name: "logout",       args: "[notorganic]",   section: "Core",          description: "Remove the project-scoped Not Organic capability." },
	{ name: "auth",         args: "status",         section: "Core",          description: "Show Not Organic capability status without exposing credentials." },
	{ name: "web",          args: "[port] [runtime options]", section: "Core", description: "Serve the web app, on port 3000 unless you name one. keating web --help says who can reach it and where code runs." },
	{ name: "webmcp",       args: "[port] [--host=127.0.0.1]", section: "Core", description: "Expose Keating tools over MCP Streamable HTTP, on port 3928 unless you name one." },
	{ name: "doctor",       args: "",               section: "Core",          description: "Inspect AI runtime and renderer configuration." },
	{ name: "package",      args: "list|add <source>|remove <source>|recommended", section: "Core", description: "Manage extra Pi packages loaded by Keating." },
	{ name: "version",      args: "",               section: "Core",          description: "Show the Keating version number." },
	...extensionCommandSpecs.filter(s => !s.shellOnly).map(spec => ({ ...spec, ...COMMAND_LINE_ROWS[spec.name] })),
];

export interface CommandSection {
	title: string;
	commands: Array<{ usage: string; description: string }>;
}

export function shellCommandSections(): CommandSection[] {
	const map = new Map<string, Array<{ usage: string; description: string }>>();
	for (const spec of extensionCommandSpecs) {
		if (spec.cliOnly) continue;
		const usage = `/${spec.name}${spec.args ? ` ${spec.args}` : ""}`;
		if (!map.has(spec.section)) map.set(spec.section, []);
		map.get(spec.section)!.push({ usage, description: spec.description });
	}
	return Array.from(map.entries()).map(([title, commands]) => ({ title, commands }));
}

export function cliCommandSections(): CommandSection[] {
	const map = new Map<string, Array<{ usage: string; description: string }>>();
	for (const spec of cliCommandSpecs) {
		const usage = `keating ${spec.name}${spec.args ? ` ${spec.args}` : ""}`;
		if (!map.has(spec.section)) map.set(spec.section, []);
		map.get(spec.section)!.push({ usage, description: spec.description });
	}
	return Array.from(map.entries()).map(([title, commands]) => ({ title, commands }));
}

export function formatSlashUsage(spec: CommandSpec): string {
	return `/${spec.name}${spec.args ? ` ${spec.args}` : ""}`;
}

export function formatCliUsage(spec: CommandSpec): string {
	return `keating ${spec.name}${spec.args ? ` ${spec.args}` : ""}`;
}
