/** What a README talks about: the names it writes as code and the words it uses most, which say better than any count of imports what a project is about. */

export interface Talk {
  /** Its examples and everything between backticks, a line each. */
  code: string;
  /** How often each name stands in an example or between backticks, in the order they first do. */
  names: ReadonlyMap<string, number>;
  /** How often each word is used outside of them, by `rootOf`; headings count twice. */
  words: ReadonlyMap<string, number>;
}

/** Words that turn up in the README of any project, by `rootOf`. */
const EVERYDAY = new Set(`about above after also available before both build code config configuration contribute copyright create data default depend describe detail develop different directory document
  each example file first follow from full function have help here http https improve include info inform install into just know language library license like line list make many method more most must name need
  note object only option other output over page parameter part please possible project provide read readme return running same script section should simple some source specific start string such support sure test than that
  their them then there these they thing this time tool type under usage used user using value variable version want well what when where which will with without work write written your`.split(/\s+/).map(rootOf));

/** The part of a word that its forms share: "parser", "parsers" and "parsing", or "format" and "formatter". */
export function rootOf(word: string): string {
  let root = word.toLowerCase().replace(/ies$/, "y");
  for (let round = 0; round < 2; round += 1) root = root.replace(/(?<=.{3})(?:ations?|ators?|ating|ated|ates?|ings?|ers?|ors?|ed|es|(?<!s)s|e)$/, "");
  return root.replace(/(.)\1$/, "$1");
}

/** The words that a name is put together from. */
export const wordsOf = (name: string): string[] => name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? [];

/** Characters read of a line: longer ones hold pictures or data. */
const LONGEST_LINE = 2000;

export function talkOf(readme: string): Talk {
  const code: string[] = [];
  const names = new Map<string, number>();
  const words = new Map<string, number>();
  const count = (map: Map<string, number>, key: string, by = 1) => { map.set(key, (map.get(key) ?? 0) + by); };
  let isCode = false;
  for (const all of readme.split("\n")) {
    const line = all.slice(0, LONGEST_LINE);
    if (/^\s*(?:```|~~~)/.test(line)) { isCode = !isCode; continue; }
    const isExample = isCode || /^(?: {4}|\t)/.test(line);
    for (const part of isExample ? [line] : [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]!)) { code.push(part); for (const [name] of part.matchAll(/[A-Za-z_$][\w$]{2,}/g)) count(names, name); }
    if (isExample) continue;
    const plain = line.replace(/`[^`]*`|\]\([^)]*\)|https?:\S+|<[^>]*>/g, " ");
    for (const [word] of plain.matchAll(/[A-Za-z]{4,}/g)) { const root = rootOf(word); if (!EVERYDAY.has(root)) count(words, root, /^#{2,}\s/.test(line) ? 2 : 1); }
  }
  return { code: code.join("\n"), names, words };
}
