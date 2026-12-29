/** Small repositories of random files: real-looking lines of several languages next to stray brackets, open comments and binary noise. */
import fc from "fast-check";

const word = fc.constantFrom("alpha", "beta", "gamma", "delta", "store", "index", "main", "util");
const place = fc.tuple(fc.constantFrom("", "src/", "src/core/", "lib/", "test/", "examples/", "packages/kit/"), word, fc.constantFrom(".ts", ".js", ".py", ".go", ".rs", ".md", ".java", ".c", ".rb", ".json", ".html")).map((parts) => parts.join(""));
const line = fc.oneof(
  word.map((name) => `import { ${name} } from "./${name}";`), word.map((name) => `from ${name} import thing`), word.map((name) => `export function ${name}(a, b) { return a < b; }`),
  fc.tuple(word, word).map(([name, other]) => `export function ${name}(a: number, limit = 10): number {\n  if (a >= limit && a !== 0) return ${other}(a - 1, limit);\n  return a;\n}`),
  word.map((name) => `def ${name}(a):\n    return a`), word.map((name) => `# ${name}\n\nAbout ${name} and more.`), word.map((name) => `<script src="${name}.js"></script>`),
  word.map((name) => `{ "name": "${name}", "main": "./${name}.js", "bin": "${name}.ts" }`), fc.string({ maxLength: 40, unit: "binary" }), fc.constantFrom("/** Does a thing. */", "class A {", "}", "fn main() {}", "mod store;", "/*", "'''", "`"),
);

export const randomRepository = fc.dictionary(place, fc.array(line, { maxLength: 12 }).map((lines) => lines.join("\n")), { minKeys: 1, maxKeys: 14 });
