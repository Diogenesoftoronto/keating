import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { canHighlight, codeLines, type CodeLine, type CodeTokenKind } from "../shared/code-highlight/index.js";

const joined = (lines: CodeLine[]) => lines.map((line) => line.map((token) => token.text).join("")).join("\n");
const kindOf = (lines: CodeLine[], text: string): CodeTokenKind | "plain" | undefined => {
  for (const token of lines.flat()) if (token.text === text) return token.kind ?? "plain";
  return undefined;
};

describe("code lines", () => {
  test("never change, drop or move a character, whatever the language and however broken the code", () => {
    const fragment = fc.oneof(
      fc.string({ maxLength: 24 }),
      fc.constantFrom("`a ${b", "/* open", "'''", "\"", "<div>", "=> {", "#include <x>", "fn main() {", "\t", "\n\n", "```", "é🙂", "{{", "%w["),
    );
    fc.assert(fc.property(
      fc.array(fragment, { maxLength: 12 }).map((parts) => parts.join("\n").replace(/\r\n?/g, "\n")),
      fc.constantFrom("typescript", "python", "go", "rust", "ruby", "php", "cpp", "shell", "markdown", "html", "yaml", "klingon", null),
      (source, language) => {
        const lines = codeLines(source, language);
        expect(joined(lines)).toBe(source);
        expect(lines).toHaveLength(source.split("\n").length);
      },
    ), { numRuns: 300 });
  });

  test("colour a token across the lines it spans", () => {
    const lines = codeLines("/* one\n   two */\nconst text = `a ${name}\nb`;", "typescript");
    expect(lines[0]).toEqual([{ text: "/* one", kind: "comment" }]);
    expect(lines[1]).toEqual([{ text: "   two */", kind: "comment" }]);
    expect(kindOf(lines, "const")).toBe("keyword");
    expect(kindOf(lines, "name")).toBe("plain");
    expect(lines[3]![0]).toEqual({ text: "b`", kind: "string" });
  });

  test("know the languages an index reports, and tell markup in code by its extension", () => {
    for (const language of ["typescript", "javascript", "python", "go", "rust", "java", "kotlin", "c", "cpp", "csharp", "ruby", "php", "swift", "shell", "markdown", "json", "yaml", "toml", "html", "css", "dockerfile", "gomod"]) {
      expect({ language, known: canHighlight(language) }).toEqual({ language, known: true });
    }
    expect(canHighlight("text")).toBe(false);
    expect(canHighlight(null)).toBe(false);
    expect(kindOf(codeLines("const a = <b>x</b>;", "typescript", "a.tsx"), "b")).toBe("tag");
    expect(kindOf(codeLines("def greet(name: str) -> None:", "python"), "greet")).toBe("function");
    expect(kindOf(codeLines("func main() {}", "go"), "func")).toBe("keyword");
  });

  test("leave minified and enormous text plain instead of stalling on it", () => {
    const minified = `const a=${"[".repeat(5_000)}`;
    expect(codeLines(minified, "javascript")).toEqual([[{ text: minified }]]);
    expect(codeLines("a\r\nb\rc", "text")).toEqual([[{ text: "a" }], [{ text: "b" }], [{ text: "c" }]]);
    expect(codeLines("")).toEqual([[]]);
  });
});
