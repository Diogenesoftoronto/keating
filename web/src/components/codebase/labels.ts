const LANGUAGES: Record<string, string> = {
	typescript: "TypeScript", javascript: "JavaScript", tsx: "TypeScript", jsx: "JavaScript", python: "Python", go: "Go", rust: "Rust", java: "Java", kotlin: "Kotlin", swift: "Swift", c: "C", cpp: "C++", csharp: "C#",
	php: "PHP", ruby: "Ruby", bash: "Shell", shell: "Shell", html: "HTML", css: "CSS", scss: "Sass", json: "JSON", yaml: "YAML", toml: "TOML", markdown: "Markdown", sql: "SQL", graphql: "GraphQL", vue: "Vue", svelte: "Svelte",
	haskell: "Haskell", ocaml: "OCaml", elixir: "Elixir", erlang: "Erlang", scala: "Scala", clojure: "Clojure", lua: "Lua", zig: "Zig", nix: "Nix", dart: "Dart", r: "R", julia: "Julia", perl: "Perl", makefile: "Makefile", dockerfile: "Dockerfile",
};

export const languageName = (id: string) => LANGUAGES[id] ?? id.replace(/^\p{L}/u, (letter) => letter.toUpperCase());

export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** Folder names that say nothing on their own, so the folder above is kept with them. */
const VAGUE = new Set(["src", "lib", "main", "pkg", "internal", "source", "java", "test", "tests"]);

/** A module's own name, and the folder it sits in. */
export function moduleName(path: string): { name: string; within: string } {
	if (path === ".") return { name: "top folder", within: "" };
	const parts = path.split("/");
	const own = parts.length > 1 && VAGUE.has(parts.at(-1)!) ? -2 : -1;
	return { name: parts.slice(own).join("/"), within: parts.slice(0, own).join("/") };
}

/** "3 days ago", in the reader's language. */
export function ago(when: number | string, now = Date.now()): string {
	const seconds = Math.round((new Date(when).getTime() - now) / 1000);
	const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60]];
	for (const [unit, size] of units) if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
	return format.format(0, "minute");
}
