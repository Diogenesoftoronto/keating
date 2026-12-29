/** Why a repository exists, in the words of whoever made it. */
import { baseName, directoryOf } from "../classify.js";
import { splitLines } from "../lex.js";
import type { StoryQuote } from "../story-types.js";
import type { Material } from "./changes.js";
import { wordsOf } from "./reasons.js";
import { isSameQuote, type Sources } from "./sources.js";
import { isTornOff, quoteAround, readability, readable, sentencesOf, withoutReferences, type Sentence } from "./text.js";

/** A sentence that says what the thing is or what it is for. */
const SAYS = /\b(?:is|are|was|provides?|implements?|helps?|lets?|makes?|enables?|allows?|offers?|aims?|designed|intended|built|meant|goal|purpose|for)\b/i;
/** A sentence that says why anyone made it. */
const WHY = /\b(?:because|so that|in order to|instead of|goals?|aims? to|designed to|motivat\w+|purpose|why|wanted|began as|started as|grew out of|inspired by|created to|needed|problem|frustrat\w+|philosophy|believes?)\b/i;
const NOT_PURPOSE = /\b(?:install\w*|pip|npm|cargo|licen[cs]ed?|copyright|click|download|badge|sponsor\w*|donat\w+|documentation (?:is|can)|see the|join|discord|slack|twitter|pull requests?|contribut\w+|version \d|supported versions|run the|example|below|above|translat\w+|deprecated|build status|note that|warning|fake|official (?:source|site|website|page|repo\w*))\b/i;
const WHY_SECTION = /^(?:why|motivation|about|overview|introduction|background|goals?|purpose|philosophy|what is|features? overview|history|rationale)\b/i;
/** Speaks of the whole and not of a part of it: "The goal of this library is …", "Postbox exists because …". `@` is where the name goes. */
const OF_THE_WHOLE = String.raw`^(?:the (?:\w+ )?(?:aim|goal|idea|motivation|point|purpose|reason) (?:of|behind|for) )?(?:@|this (?:[\w-]+ )?(?:app|application|crate|library|module|package|program|project|repository|server|service|tool))\b`;

/** The first sentence of a README often links to what it names, and reads no worse for that. */
const linked = ({ text, isItem }: Sentence) => isItem ? text : text.replace(/(?<!!)\[([^\]\n]{1,80})\]\([^()\s]{1,300}\)/g, "$1");

export function readPurpose({ index, files, changes, history, root }: Material, sources: Sources): StoryQuote[] {
  const found: StoryQuote[] = [];
  const add = (text: string | null, source: () => string) => {
    if (!text) return;
    const same = found.findIndex((quote) => isSameQuote(quote, { text }));
    // Of two quotes that overlap, the longer one stays.
    if (same >= 0) { if (text.length > found[same]!.text.length) found[same] = { text, source: source() }; } else if (found.length < 4) found.push({ text, source: source() });
  };

  const { subpath } = index.repo;
  const itsName = (subpath ? baseName(subpath) : index.repo.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[-_.]/g, "[-_. ]?");
  const { readme } = index;
  const raw = readme ? files.get(readme.path) : undefined;
  if (readme && raw !== undefined) {
    const text = readable(raw);
    const sentences = sentencesOf(text);
    const name = new RegExp(`\\b${itsName}\\b`, "i");
    // Further down, a readme speaks of its parts, its examples and other projects.
    const isAboutIt = ({ text: said, section }: Sentence) => section === sentences[0]!.section || section === readme.title || WHY_SECTION.test(section) || name.test(said);
    const worth = (sentence: Sentence, at: number) => {
      const said = linked(sentence);
      return readability(said) * 2 + (WHY.test(said) ? 1.4 : 0) + (SAYS.test(said) ? 0.8 : 0) + (name.test(said) ? 0.7 : 0) + (WHY_SECTION.test(sentence.section) ? 1 : 0)
        - (NOT_PURPOSE.test(said) ? 2 : 0) - Math.min(2.5, at * 0.12) - (/[?:]$/.test(said) ? 0.8 : 0) - (sentence.isItem ? 0.6 : 0);
    };
    const ranked = sentences.slice(0, 60).map((sentence, at) => ({ at, worth: readability(linked(sentence)) >= 0.6 && isAboutIt(sentence) ? worth(sentence, at) : 0 })).filter(({ worth: value }) => value >= 2.6).sort((a, b) => b.worth - a.worth || a.at - b.at);
    const lineOf = (offset: number) => text.slice(0, offset).split("\n").length;
    const whole = withoutReferences(raw).replaceAll("\r\n", "\n");
    // Comments are taken out for reading, which moves the lines below them; the original decides.
    for (const { at } of ranked.slice(0, 2).sort((a, b) => a.at - b.at)) {
      const quote = quoteAround(text, sentences, at);
      // "It builds on …" says nothing without the sentence that names it, which can be another project.
      if (!quote || isTornOff(quote, sentences, at)) continue;
      const start = whole.indexOf(quote);
      const line = start >= 0 ? whole.slice(0, start).split("\n").length : lineOf(sentences[at]!.start);
      add(quote, () => sources.lines("document", readme.path, line, line + quote.split("\n").length - 1, sentences[at]!.section || readme.title || readme.path));
    }
  }

  /* What a package says of itself in one line, when it has no readme or one that says less. */
  if (!found.length) for (const { path, description } of index.packages) {
    const line = directoryOf(path) === subpath && description && readability(description) >= 0.6 ? splitLines(files.get(path) ?? "").findIndex((text) => text.includes(description)) + 1 : 0;
    if (line) { add(description, () => sources.lines("document", path, line, line, path)); break; }
  }

  /* What was said about it at the very beginning, when somebody said it. The first commit is all there was; what came after may be about a detail. */
  const ofTheWhole = new RegExp(OF_THE_WHOLE.replace("@", () => itsName), "i");
  const first = history.complete ? changes.slice(0, 12).flatMap(({ commit }) => commit ?? []) : root ? (history.beginnings ?? []).slice(-12).reverse() : [];
  for (const commit of first) {
    const text = readable(wordsOf(commit));
    const sentences = sentencesOf(text);
    const at = sentences.slice(0, 12).findIndex((sentence) => readability(sentence.text) >= 0.8 && WHY.test(sentence.text) && !NOT_PURPOSE.test(sentence.text) && (commit.parents === 0 || ofTheWhole.test(sentence.text)));
    const quote = at < 0 ? null : quoteAround(text, sentences, at, WHY);
    if (!quote || isTornOff(quote, sentences, at)) continue;
    add(quote, () => sources.commit(commit));
    break;
  }
  return found;
}
