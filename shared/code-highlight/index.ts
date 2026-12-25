/**
 * Source text as lines of coloured tokens, for anything that shows code line by
 * line: the codebase reader, its questions, and code explainers. Pure and
 * synchronous, with the same result in Node, Bun and the browser.
 */
import { refractor } from "refractor/core";
import bash from "refractor/bash";
import c from "refractor/c";
import clojure from "refractor/clojure";
import cmake from "refractor/cmake";
import cpp from "refractor/cpp";
import csharp from "refractor/csharp";
import css from "refractor/css";
import dart from "refractor/dart";
import docker from "refractor/docker";
import elixir from "refractor/elixir";
import go from "refractor/go";
import goModule from "refractor/go-module";
import graphql from "refractor/graphql";
import groovy from "refractor/groovy";
import haskell from "refractor/haskell";
import hcl from "refractor/hcl";
import ini from "refractor/ini";
import java from "refractor/java";
import javascript from "refractor/javascript";
import json from "refractor/json";
import jsx from "refractor/jsx";
import julia from "refractor/julia";
import kotlin from "refractor/kotlin";
import less from "refractor/less";
import lua from "refractor/lua";
import makefile from "refractor/makefile";
import markdown from "refractor/markdown";
import markup from "refractor/markup";
import nix from "refractor/nix";
import perl from "refractor/perl";
import php from "refractor/php";
import protobuf from "refractor/protobuf";
import python from "refractor/python";
import r from "refractor/r";
import ruby from "refractor/ruby";
import rust from "refractor/rust";
import scala from "refractor/scala";
import scss from "refractor/scss";
import solidity from "refractor/solidity";
import sql from "refractor/sql";
import swift from "refractor/swift";
import toml from "refractor/toml";
import tsx from "refractor/tsx";
import typescript from "refractor/typescript";
import yaml from "refractor/yaml";
import zig from "refractor/zig";

for (const grammar of [
  bash, c, clojure, cmake, cpp, csharp, css, dart, docker, elixir, go, goModule, graphql, groovy, haskell, hcl, ini, java,
  javascript, json, jsx, julia, kotlin, less, lua, makefile, markdown, markup, nix, perl, php, protobuf, python, r, ruby,
  rust, scala, scss, solidity, sql, swift, toml, tsx, typescript, yaml, zig,
]) refractor.register(grammar);

export const CODE_TOKEN_KINDS = ["comment", "string", "number", "keyword", "function", "type", "property", "tag", "operator", "punctuation"] as const;
export type CodeTokenKind = typeof CODE_TOKEN_KINDS[number];

export interface CodeToken {
  text: string;
  /** Absent for plain names and whitespace. */
  kind?: CodeTokenKind;
}
export type CodeLine = CodeToken[];

/** Language ids the codebase index uses, where the grammar goes by another name. */
const GRAMMAR_FOR: Readonly<Record<string, string>> = {
  shell: "bash", fish: "bash", html: "markup", xml: "markup", vue: "markup", svelte: "markup", astro: "markup",
  dockerfile: "docker", terraform: "hcl", gomod: "go-module", "objective-c": "c", starlark: "python",
};

const KIND_FOR: Readonly<Record<string, CodeTokenKind>> = {
  comment: "comment", prolog: "comment", doctype: "comment", cdata: "comment", shebang: "comment", blockquote: "comment",
  string: "string", char: "string", regex: "string", url: "string", "template-punctuation": "string", "attr-value": "string", "code-snippet": "string",
  number: "number", boolean: "number", constant: "number", symbol: "number", nil: "number",
  keyword: "keyword", atrule: "keyword", important: "keyword", directive: "keyword", "directive-hash": "keyword", instruction: "keyword", title: "keyword",
  function: "function", "function-definition": "function", "function-name": "function", macro: "function", decorator: "function", annotation: "function", attribute: "function",
  "class-name": "type", builtin: "type", namespace: "type", "lifetime-annotation": "type",
  property: "property", "attr-name": "property", key: "property", "literal-property": "property", variable: "property",
  tag: "tag", selector: "tag",
  operator: "operator", punctuation: "punctuation",
};

/** Longer than this and a grammar's backtracking costs more than its colours are worth. */
const MAX_CHARACTERS = 600_000;
const MAX_LINE_CHARACTERS = 4_000;

/** Prism registers these itself, with no rules in them. */
const EMPTY_GRAMMARS = new Set(["plain", "plaintext", "text", "txt"]);

interface GrammarNode { type: string; value?: string; children?: readonly GrammarNode[]; properties?: { className?: unknown } }

function grammarName(language: string | null | undefined, path: string | undefined): string | undefined {
  // The index calls every flavour of a language by one id; only the extension tells markup in code apart.
  const name = path && /\.tsx$/i.test(path) ? "tsx" : path && /\.jsx$/i.test(path) ? "jsx" : language ?? undefined;
  const grammar = name && Object.hasOwn(GRAMMAR_FOR, name) ? GRAMMAR_FOR[name] : name;
  return grammar && !EMPTY_GRAMMARS.has(grammar) && refractor.registered(grammar) ? grammar : undefined;
}

export function canHighlight(language: string | null | undefined, path?: string): boolean {
  return grammarName(language, path) !== undefined;
}

/**
 * One entry per line of `source`. The tokens of a line join back into exactly
 * that line; an unknown language gives plain text rather than a guess.
 */
export function codeLines(source: string, language?: string | null, path?: string): CodeLine[] {
  const text = source.replace(/\r\n?/g, "\n");
  const plain = () => text.split("\n").map((line): CodeLine => line ? [{ text: line }] : []);
  const grammar = grammarName(language, path);
  if (!grammar || text.length > MAX_CHARACTERS || text.split("\n").some((line) => line.length > MAX_LINE_CHARACTERS)) return plain();

  const lines: CodeLine[] = [[]];
  const push = (value: string, kind: CodeTokenKind | undefined) => {
    value.split("\n").forEach((part, index) => {
      if (index) lines.push([]);
      if (!part) return;
      const line = lines[lines.length - 1]!;
      const last = line[line.length - 1];
      if (last && last.kind === kind) last.text += part;
      else line.push(kind ? { text: part, kind } : { text: part });
    });
  };
  const visit = (node: GrammarNode, inherited: CodeTokenKind | undefined) => {
    if (node.type === "text") return push(node.value ?? "", inherited);
    const names = Array.isArray(node.properties?.className) ? node.properties.className.map(String) : [];
    // Code spliced into a template string is code again, not string.
    const kind = names.includes("interpolation") ? undefined
      : names.map((name) => Object.hasOwn(KIND_FOR, name) ? KIND_FOR[name] : undefined).find(Boolean) ?? inherited;
    for (const child of node.children ?? []) visit(child, kind);
  };
  visit(refractor.highlight(text, grammar) as GrammarNode, undefined);
  return lines;
}
