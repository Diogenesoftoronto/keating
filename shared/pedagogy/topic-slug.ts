/** A letter the ASCII rule below would delete along with every other letter of its script. */
const OTHER_SCRIPT = /(?![\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}])\p{L}/u;

function joinWords(text: string, separators: RegExp, maxLength: number): string {
  const words = text.replace(separators, "-").replace(/^-+/, "");
  return [...words].slice(0, maxLength).join("").replace(/-+$/, "");
}

/**
 * The key a topic is filed under. Lesson files, quiz history, reviews and
 * feedback all join on it, so two topics must not share one.
 *
 * A name in the Latin script gets the ASCII key already stored for it. A name
 * with a letter from another script keeps its own letters instead. A name with
 * no letters or digits has no key and returns an empty string.
 */
export function topicSlug(name: string, maxLength = Number.POSITIVE_INFINITY): string {
  const text = name.normalize("NFC").toLowerCase()
    .replace(/(^|[^\p{L}\p{N}])([a-z])\+\+/gu, "$1$2 plus plus ")
    .replace(/(^|[^\p{L}\p{N}])([a-z])#/gu, "$1$2 sharp ");
  const own = joinWords(text, /[^\p{L}\p{M}\p{N}]+/gu, maxLength);
  return OTHER_SCRIPT.test(own) ? own : joinWords(text, /[^a-z0-9]+/g, maxLength);
}

/** A topic's name as a heading. Only first letters change, so "DNA" and "newton's" survive. */
export function topicTitle(name: string): string {
  return name.trim().replace(/(^|[\s-])(\p{Ll})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/**
 * The start of an id built from a slug. Learner contracts accept only short
 * ASCII ids, so a slug that is neither is replaced by its hash.
 */
export function slugIdStem(slug: string): string {
  if (/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return slug;
  let hash = 0x811c9dc5;
  for (let index = 0; index < slug.length; index += 1) {
    hash = Math.imul(hash ^ slug.charCodeAt(index), 0x01000193);
  }
  return `topic-${(hash >>> 0).toString(36)}`;
}
