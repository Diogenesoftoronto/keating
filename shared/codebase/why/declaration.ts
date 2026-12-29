/**
 * A function through time. Its lines are rewritten one by one, so the changes
 * that wrote them can all be younger than the one it came with, and that is the
 * one that says why it is there.
 */
import { analyseFile, analyseText } from "../analyse/index.js";
import type { IndexedSymbol } from "../types.js";
import type { LineRange } from "./lines.js";

/** A function, a class or anything else that a file declares. */
export interface Declared extends Pick<IndexedSymbol, "name" | "parent" | "line" | "endLine"> {
  /** Whether an earlier version of the file declares it too. */
  isIn(earlier: string): boolean;
}

/** Decorators and attributes belong to what they stand above. */
const isAttached = (line: string) => /^\s*(?:$|[@[]|#!?\[)/.test(line);

/**
 * What some lines declare, when they are one declaration. They may begin with
 * the comment above it, and may stop before its end when they begin with its
 * first line, as the first screen of a long class does. A single line of it is
 * only that line.
 */
export function declaredAt(path: string, text: string, { startLine, endLine }: LineRange): Declared | undefined {
  const { facts: { symbols }, masked } = analyseText(path, text);
  const [found, ...others] = symbols.filter(({ line }) => line >= startLine && line <= endLine).sort((a, b) => a.line - b.line || b.endLine - a.endLine);
  if (!found || others.some(({ line }) => line > found.endLine) || endLine > found.endLine + 1) return undefined;
  if (startLine === endLine && found.endLine > found.line) return undefined;
  if (startLine < found.line && (endLine < found.endLine - 1 || !masked.split("\n").slice(startLine - 1, found.line - 1).every(isAttached))) return undefined;

  const { name, parent, line } = found;
  // Where several classes have a method of this name, it has to be in the same one. Otherwise the class may have had another name then, or none.
  const isShared = symbols.some((other) => other.name === name && other.parent !== parent);
  const lines = (version: string) => version.split(/\r\n|\r|\n/).map((one) => one.trim());
  const head = lines(text)[line - 1]!;
  const isTelling = !isShared && lines(text).filter((one) => one === head).length === 1;
  return {
    name, ...(parent === undefined ? {} : { parent }), line, endLine: found.endLine,
    // Most versions have its first line as it is now, or do not have its name at all. The others have to be read as code.
    isIn: (earlier) => (isTelling && lines(earlier).includes(head)) || ((!/^[\w$]+$/.test(name) || earlier.includes(name))
      && analyseFile(path, earlier).symbols.some((other) => other.name === name && (!isShared || other.parent === parent))),
  };
}
