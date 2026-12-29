import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { lex, lineAt, matchBrackets, splitLines } from "../shared/codebase/lex.js";

/** Masked code with the blanks squeezed, so a test reads as "what an analyser sees". */
const seen = (source: string, language: string, jsx = false) => lex(source, language, jsx).code.replace(/[ \n]+/g, " ").trim();
const comments = (source: string, language: string) => { const lexed = lex(source, language); return lexed.comments.map((span) => lexed.text.slice(span.start, span.end)); };

const cases: Array<[name: string, language: string, source: string, code: string]> = [
  ["keywords in strings and comments", "typescript", `const a = "class X {"; // function y() {\n/* } */ let b = 'it\\'s {';`, `const a = " "; let b = ' ';`],
  ["nested template literals", "typescript", "const s = `a ${f(`b ${g({ x: `}` })} c`)} d`; end();", "const s = ` {f(` {g({ x: ` ` })} `)} `; end();"],
  ["a regular expression against a division", "javascript", `const r = /[/"]{2}/g; const q = a / b / c; return /}/.test(x);`, `const r = / /g; const q = a / b / c; return / /.test(x);`],
  ["a division after a keyword-named property", "javascript", `x.in / 2; y.return / z; "}"`, `x.in / 2; y.return / z; " "`],
  ["Python triple quotes, prefixes and comments", "python", `x = """class A:\n  '''def b():'''\n""" # def c\ny = rb'\\'{' + f"{z}"`, `x = """ """ y = rb' ' + f" "`],
  ["Go raw strings and runes", "go", "s := `func x() {`; r := '{'; q := '\\''; t := \"}\"", "s := ` `; r := ' '; q := ' '; t := \" \""],
  ["Rust raw strings, lifetimes and nested comments", "rust", `fn f<'a>(x: &'a str) { let s = r#"} "quoted" {"#; let c = '{'; /* a /* b } */ c */ }`, `fn f<'a>(x: &'a str) { let s = r#" "#; let c = ' '; }`],
  ["C++ raw strings and digit separators", "cpp", `auto s = R"x(} )" {)x"; int n = 1'000'000; char c = '"';`, `auto s = R"x( )x"; int n = 1'000'000; char c = ' ';`],
  ["C# verbatim and interpolated strings", "csharp", `var p = @"C:\\"; var q = $@"a ""{b}"" {"; var r = $"{x}";`, `var p = @" "; var q = $@" "; var r = $" ";`],
  ["Kotlin templates with quotes inside", "kotlin", `val s = "a \${m["k {"]} b"; fun f() {}`, `val s = " "; fun f() {}`],
  ["Swift interpolation and raw strings", "swift", `let a = "x \\(f("}")) y"; let b = #"say "hi" }"#; func g() {}`, `let a = " "; let b = #" "#; func g() {}`],
  ["Java text blocks", "java", `String s = """\n  class X { "\n  """; int a;`, `String s = """ """; int a;`],
  ["Ruby heredocs, percent literals, regexes and interpolation", "ruby", `a = <<~SQL\n  def x {\nSQL\nb = %w[do end { )]; c = x.scan(/"\\/{/); d = "#{h["}"]}"; e = 4 / 2; assert_match /end/, f\n=begin\nclass Z\n=end\ng`, `a = <<~SQL SQL b = %w[ ]; c = x.scan(/ /); d = " "; e = 4 / 2; assert_match / /, f g`],
  ["shell heredocs, quotes and parameter hashes", "shell", `cat <<'EOF'\nfoo() {\nEOF\nn=\${#a[@]} # note {\nx="$(dirname "$0")/}"; y=$'it\\'s {'`, `cat <<'EOF' EOF n=\${#a[@]} x=" "; y=$' '`],
  ["PHP outside its tags, heredocs and attributes", "php", `<html>{ <?php #[Attr] $x = '?> {'; $y = <<<EOT\nfunction z() {\nEOT;\n// done ?> } <?= $x ?> {`, `#[Attr] $x = ' '; $y = <<<EOT EOT; $x`],
  ["JSX text, attributes and expressions", "typescript", `const v = <p title="it's {" {...rest}>Don't {items.map((i) => <b key={i}>{"}"}</b>)} stop</p>; next();`, `const v = <p title=" " {...rest}> {items.map((i) => <b key={i}>{" "}</b>)} </p>; next();`],
  ["generics that are not JSX", "typescript", `const id = <T,>(x: T) => x; const lt = a < b && c > d; f<string>("}");`, `const id = <T,>(x: T) => x; const lt = a < b && c > d; f<string>(" ");`],
];

describe("lex", () => {
  for (const [name, language, source, code] of cases) test(name, () => expect(seen(source, language, language === "typescript")).toBe(code));

  test("only the script of a single-file component is code", () => {
    const source = "<template>\n  <a v-if=\"x {\">it's</a>\n</template>\n<script setup lang=\"ts\">\nconst a = 1;\n</script>\n<style>b { }</style>\n";
    expect(seen(source, "vue")).toBe("const a = 1;");
    expect(lineAt(lex(source, "vue").lineStarts, lex(source, "vue").code.indexOf("const"))).toBe(5);
  });
  test("reports comments with their exact text and whether they stand alone", () => {
    expect(comments("a(); // one\n  /** two\n   * lines */\nb();", "typescript")).toEqual(["// one", "/** two\n   * lines */"]);
    expect(lex("a(); // one\n  // two", "typescript").comments.map((span) => span.own)).toEqual([false, true]);
  });
  test("text it does not know is returned as it is", () => expect(lex("a 'b' # c", null).code).toBe("a 'b' # c"));

  const snippet = fc.array(fc.constantFrom("'", '"', "`", "${", "}", "{", "(", ")", "[", "]", "/*", "*/", "//", "#", "\\", "\n", "\r\n", " ", "a", "<", ">", "</", "/>", "<<EOF", "EOF", "r#\"", "\"#", '"""', "%w[", "?>", "<?php", "class", "é", "😀"), { maxLength: 40 }).map((parts) => parts.join(""));
  const language = fc.constantFrom("typescript", "python", "go", "rust", "java", "kotlin", "c", "cpp", "csharp", "ruby", "php", "swift", "shell", "vue", "css", "lua", null);

  test("never throws, moves an offset or loses a line, whatever the input", () => {
    fc.assert(fc.property(snippet, language, fc.boolean(), (source, lang, jsx) => {
      const { text, code, lineStarts, comments: spans } = lex(source, lang, jsx);
      expect(code.length).toBe(text.length);
      expect(code.split("\n").length).toBe(text.split("\n").length);
      expect(lineStarts.length).toBe(text.split("\n").length);
      for (let at = 0; at < code.length; at += 1) if (code[at] !== text[at] && code[at] !== " ") throw new Error(`changed ${at}`);
      for (const span of spans) expect(span.end).toBeGreaterThan(span.start);
    }), { numRuns: 2000 });
  });
  test("bracket partners point at each other and nest", () => {
    fc.assert(fc.property(snippet, (source) => {
      const code = lex(source, "typescript").code;
      const partner = matchBrackets(code);
      for (let at = 0; at < code.length; at += 1) {
        const other = partner[at]!;
        if (other < 0) continue;
        expect(partner[other]).toBe(at);
        expect(["()", "[]", "{}"]).toContain(at < other ? code[at]! + code[other]! : code[other]! + code[at]!);
      }
    }), { numRuns: 500 });
  });
  test("splitLines drops only the empty line a final newline opens", () => {
    expect(splitLines("a\r\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
    expect(splitLines("")).toEqual([""]);
  });
});

test("Ruby's punctuation variables do not open a string", () => {
  const source = `def rest(text)\n  text =~ /a/\n  [$', $", $\`, $~].join('x')\nend\n`;
  expect(lex(source, "ruby").code).toBe(`def rest(text)\n  text =~ / /\n  [$', $", $\`, $~].join(' ')\nend\n`);
});
