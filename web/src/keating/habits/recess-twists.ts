/* Versions of a taught sentence with one idea changed, for questions that ask which statement is wrong.
 *
 * Swapping in some other key term often reads as nonsense ("demand is substitutes") or happens to stay
 * true. Turning a word round or moving a number keeps the grammar and contradicts the sentence it came
 * from, so the learner has to know the lesson and cannot spot the lie by its shape. Deterministic, and
 * maths and code are never touched: those have their own mutations in recess-lesson.ts. */

export interface RecessTwist {
  /** The whole sentence, changed. Markdown, like the sentence it came from. */
  text: string;
  /** The words that changed, as they read before and after. */
  from: string;
  to: string;
}

/* `a/b` turns either way; `a>b` only forward, where the way back has another everyday sense. `_` is a space. */

/** Which way something goes. Turning two of these at once can make the sentence true again ("when supply
 * falls, the price rises"), so they only ever turn one at a time. */
const DIRECTIONS = `
increase/decrease increases/decreases increased/decreased increasing/decreasing
raises/lowers raised/lowered raising/lowering raise>lower rise/fall rises/falls rose/fell risen/fallen rising/falling
grows/shrinks grew/shrank grown/shrunk growing/shrinking doubles/halves doubled/halved doubling/halving
gains/loses gained/lost gaining/losing lose>gain wins>loses won>lost winning>losing
expands/contracts expanded/contracted expanding/contracting strengthens/weakens strengthened/weakened strengthening/weakening
absorbs/releases absorbed/released absorbing/releasing attracts/repels attracted/repelled attracting/repelling
accepts/rejects accepted/rejected includes/excludes included/excluded succeeds/fails creates/destroys created/destroyed
borrows/lends sends/receives buys/sells bought/sold saves/wastes saved/wasted saving/wasting supports/opposes
agrees/disagrees agreed/disagreed opens/closes opened/closed begins/ends began/ended starts/ends converges/diverges
enters>leaves entered>left maximises/minimises maximizes/minimizes maximise/minimise maximize/minimize
encourages/discourages encouraged/discouraged accelerates/slows speeds_up/slows_down heats_up/cools_down
goes_up/goes_down go_up/go_down went_up/went_down going_up/going_down moves_up/moves_down
higher/lower highest/lowest high/low faster/slower fastest/slowest quickly/slowly stronger/weaker strongest/weakest
longer/shorter longest/shortest wider/narrower widest/narrowest deeper/shallower thicker/thinner heavier/lighter
hotter/colder hottest/coldest warmer/cooler earlier/later earliest/latest older/younger oldest/youngest easier/harder
closer/further cheaper/more_expensive richer/poorer denser/sparser brighter/dimmer louder/quieter
more_than/less_than greater_than/less_than fewer>more less>more at_least/at_most the_most/the_least
always/never usually/rarely often/rarely commonly/rarely frequently>rarely together/apart forwards/backwards
identical_to/different_from the_same_as/different_from despite/because_of clockwise/anticlockwise counterclockwise>clockwise
`;

/** What something is called. Two of these set against each other change places as a pair. */
const KINDS = `
maximum/minimum maximal/minimal positive/negative positively/negatively horizontal/vertical horizontally/vertically
inner/outer inside/outside internal/external above/below top/bottom upper>lower leftmost/rightmost in_parallel/in_series
perpendicular>parallel concave/convex finite/infinite ascending/descending convergent/divergent linear/nonlinear
mutable/immutable synchronous/asynchronous lazily/eagerly lazy/eager permanent/temporary dominant/recessive
soluble/insoluble reversible/irreversible endothermic/exothermic aerobic/anaerobic haploid/diploid acidic/alkaline
singular/plural masculine/feminine formal/informal active/passive literal/figurative explicit/implicit explicitly/implicitly
direct/indirect directly/indirectly voluntary/involuntary conscious/unconscious valid/invalid legal/illegal
possible/impossible necessary/unnecessary dependent/independent independent_of/dependent_on equal/unequal stable/unstable
visible/invisible connected/disconnected efficient/inefficient regular/irregular elastic/inelastic expensive/cheap
buyers/sellers buyer/seller importers/exporters imports/exports winners/losers majority/minority surplus/shortage
profit/loss profits/losses numerator/denominator advantage/disadvantage advantages/disadvantages
long-term/short-term long-run/short-run
`;

/** Used when a sentence has nothing better: the change is real but the statement leans on it less. */
const GENTLE = `
large/small larger/smaller largest/smallest before/after first/last strong/weak strongly/weakly
different/identical identical>different deep/shallow wet/dry hot/cold rich/poor
`;

/** Turned round only when the lesson uses both words, because either has other senses or no fixed opposite. */
const PAIRED = `
supply/demand producer/consumer producers/consumers parent/child parents/children caller/callee client/server
acid/base acids/bases anode/cathode oxidation/reduction oxidised/reduced oxidized/reduced reactant/product reactants/products
proton/electron protons/electrons row/column rows/columns major/minor sharp/flat arteries/veins artery/vein
plaintiff/defendant prosecution/defence prosecution/defense offer/acceptance left/right open/closed local/global
public/private static/dynamic input/output inputs/outputs even/odd true/false signal/noise cause/effect causes/effects
push/pop read/write reads/writes encode/decode encodes/decodes north/south east/west day/night war/peace
series/parallel simple/complex primary/secondary rational/irrational prime/composite known/unknown solid/liquid liquid/gas
`;

/** What may not sit beside a word for its opposite to make sense there. */
const FALLS_ON = /^\s+(?:on|into|under|apart|short|back|behind|mostly|mainly|largely|entirely|heavily)\b/i;
const TO_NEXT = /^\s+to\b/i;
/** "Pulls the chromatids apart" has an opposite; "adds the currents together" does not. */
const NOT_MOVED = /^(?!.*\b(?:pull|push|come|came|bring|brought|move|draw|drew|force|drift|slide|press|squeeze)(?:s|es|ed|ing)?\b)/is;
const GUARDS: Record<string, { before?: RegExp; after?: RegExp }> = {
  fall: { after: FALLS_ON }, falls: { after: FALLS_ON },
  high: { after: /^\s+(?:school|street|court|priest)\b/i },
  lower: { before: /\b(?:to|will|would|can|could|may|might|must|should|not|they|we|you|and)\s+$/i },
  longer: { before: /\b(?:no|any|much)\s+$/i, after: TO_NEXT },
  later: { before: /\bor\s+$/i, after: /^\s+on\b/i },
  often: { before: /\b(?:more|less|as|so)\s+$/i },
  first: { before: /\bat\s+$/i, after: /^\s*[,:]/ },
  last: { before: /\b(?:at|to|can|will|the)\s+$/i },
  before: { before: /\b(?:ever|never|as|day|long)\s+$/i },
  after: { before: /\b(?:look|looks|looking|named|take|takes)\s+$/i, after: /^\s+all\b/i },
  together: { before: NOT_MOVED, after: /^\s+with\b/i }, apart: { before: NOT_MOVED, after: /^\s+from\b/i },
  top: { before: /\bon\s+$/i }, above: { before: /\bthe\s+$/i },
  possible: { before: /\bas(?:\s+\S+)?\s+$/i },
  less: { before: /\b(?:or|no)\s+$/i, after: /^\s+than\b/i },
  small: { before: /\b(?:if|when)\b[^,;]*$/i }, large: { before: /\b(?:by\s+and|at|(?:if|when)\b[^,;]*)\s+$/i },
  different: { before: /\b(?:a|many|several|two|three|four|five|six|very|more)\s+$/i, after: /^\s+(?:from|to|than|kinds?|types?|ways?|things?)\b/i },
  closer: { after: /^\s+look\b/i }, further: { after: /^\s*(?:,|reading|on|details?|questions?)/i },
  ends: { after: /^\s+up\b/i }, sells: { after: /^\s+(?:out|itself)\b/i },
  sends: { after: /^\s+(?!(?:a|an|the|its|their|his|her|more|less|fewer)\b)/i },
  begins: { after: TO_NEXT }, began: { after: TO_NEXT }, starts: { after: TO_NEXT }, fails: { after: TO_NEXT },
  equal: { after: TO_NEXT }, connected: { after: TO_NEXT }, succeeds: { after: /^\s+(?:in|at)\b/i },
  independent: { after: /^\s+of\b/i }, dependent: { after: /^\s+on\b/i },
  lost: { after: /^\s+\S+\s+(?:war|battle|election|case|game|match|vote|race|appeal|trial)\b/i },
  direct: { after: /^\s+(?:the|a|an|your|it|them)\b/i }, open: { after: /^\s+(?:the|a|an|your|it|them|up)\b/i },
  read: { before: /\b(?:to|can|will)\s+$/i }, base: { after: /^\s+case/i }, left: { after: /^\s+(?:over|with|to|the|a|an)\b/i },
};

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** A number after one of these is a label, not a quantity. */
const NUMBERED = /\b(?:step|chapter|page|line|figure|part|unit|level|version|question|example|section|number|type|room|act|scene|python|http)\s+$/i;

/** Maths, code and links are opaque: a swap inside one would break it. */
const OPAQUE = /```[\s\S]*?```|\$\$[\s\S]+?\$\$|\$(?![\s$])[^$\n]+?(?<![\s\\])\$|`[^`\n]+`|\]\([^)]*\)|https?:\/\/\S+/g;
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Table = ReadonlyMap<string, readonly string[]>;
function tableOf(source: string): Table {
  const table = new Map<string, string[]>();
  const add = (from: string, to: string) => {
    const key = from.replace(/_/g, " ");
    table.set(key, [...table.get(key) ?? [], to.replace(/_/g, " ")]);
  };
  for (const entry of source.trim().split(/\s+/)) {
    const oneWay = entry.includes(">");
    const [a, b] = entry.split(oneWay ? ">" : "/");
    add(a, b);
    if (!oneWay) add(b, a);
  }
  return table;
}
const directions = tableOf(DIRECTIONS), kinds = tableOf(KINDS), gentle = tableOf(GENTLE), paired = tableOf(PAIRED);

const NEGATORS = ["in", "im", "un", "non", "ir", "il", "dis", "anti"];
const DESCRIBES = /(?:ic|ive|al|able|ible|ed|ent|ant|ate|ous|ect|ar|ite|ete|act|ary)$/i;
const NOT_NEGATED = /^(?:discovered|covered|intent|tent|interned|informed|formed|invented|vented|disposed|posed|impressed|pressed|imported|ported|inspired|disappointed|appointed)$/i;

/** "elastic" for "inelastic" and the way back, when the lesson really uses both words. */
export function recessNegation(word: string, vocabulary: ReadonlySet<string>): string | null {
  if (word.length < 5 || !DESCRIBES.test(word) || NOT_NEGATED.test(word)) return null;
  for (const prefix of NEGATORS) {
    const joined = [prefix + word, `${prefix}-${word}`].find(item => vocabulary.has(item));
    if (joined) return joined;
    if (!word.startsWith(prefix)) continue;
    const bare = word.slice(prefix.length).replace(/^-/, "");
    if (bare.length >= 5 && !NOT_NEGATED.test(bare) && vocabulary.has(bare)) return bare;
  }
  return null;
}

/** The lower-cased words of a lesson, which decide the swaps that need both words to have been taught. */
export function recessVocabulary(texts: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const text of texts) for (const word of text.replace(OPAQUE, " ").match(WORD) ?? []) out.add(word.toLowerCase());
  return out;
}

const vowelSound = (word: string) => /^(?:hour|honest|honou?r|heir)/i.test(word)
  || (/^[aefio]/i.test(word) || /^u(?!ni|se|sa|ti|ro)/i.test(word)) && !/^(?:one|once|eu)/i.test(word);
const matchCase = (from: string, to: string) => /^\p{Lu}/u.test(from) ? to[0].toUpperCase() + to.slice(1) : to;

/** Puts `to` over `from` at `start`, with the article in front of it agreeing. */
function replaceAt(text: string, start: number, from: string, to: string): string {
  const before = text.slice(0, start).replace(/\b(a|an)(\s+[*_]*)$/i, (_, article: string, gap: string) => {
    const next = vowelSound(to) ? "an" : "a";
    return (/^A/.test(article) ? next[0].toUpperCase() + next.slice(1) : next) + gap;
  });
  return before + matchCase(from, to) + text.slice(start + from.length);
}
/** Two words of one sentence change places, later one first so the earlier offset holds. */
const exchange = (text: string, a: { at: number; word: string }, b: { at: number; word: string }) => {
  const [first, second] = a.at < b.at ? [a, b] : [b, a];
  return replaceAt(replaceAt(text, second.at, second.word, first.word.toLowerCase()), first.at, first.word, second.word.toLowerCase());
};

function numbersNear(value: number): number[] {
  if (value >= 1000 && value <= 2100) return [value + 4, value - 5];
  if (value <= 1) return [];
  if (value % 2 === 0) return [value / 2 > 1 ? value / 2 : value * 2, value + 1];
  return value > 12 ? [value * 2, Math.round(value / 2)] : [value + 1, value * 2];
}

/** A pair belongs to two sides of the sentence, or one side acts on the other: only then may both swap. */
const TWO_SIDES = /[;,]|\b(?:whereas|while|but|and|then|to|into|onto|from)\b/i;
const JOINED = /^[\s*_]*(?:or|and|\/|–|-)[\s*_]*(?:the\s+|a\s+|an\s+)?[*_]*$/i;

/**
 * Every one-idea change this sentence allows, the most telling first: two sides put the wrong way round,
 * then a word turned to an opposite the lesson also taught, then any other opposite, then a moved
 * number, then the gentler opposites.
 */
export function recessTwists(sentence: string, vocabulary: ReadonlySet<string> = new Set()): RecessTwist[] {
  const opaque = [...sentence.matchAll(OPAQUE)].map(match => [match.index!, match.index! + match[0].length] as const);
  const free = (from: number, to: number) => !opaque.some(([start, end]) => from < end && to > start);
  const found: { twist: RecessTwist; rank: number; at: number }[] = [];
  const add = (rank: number, at: number, from: string, to: string, text = replaceAt(sentence, at, from, to)) =>
    found.push({ twist: { text, from, to }, rank, at });

  // "parentheses instead of brackets", "from light to sound", "turns sugar into ATP": the two sides change places.
  const NOUNS = "(?:(?:the|a|an)\\s+)?([*_]*[\\p{L}\\p{N}][\\p{L}\\p{N}'’-]*(?:\\s+[\\p{L}\\p{N}][\\p{L}\\p{N}'’-]*)?[*_]*)";
  const STOPS = "(?=\\s*(?:[,;:.!?)]|$)|\\s+(?:and|because|so|when|in|unless|until|while|if|by|at)\\b)";
  for (const [link, lead] of [["instead of|rather than", ""], ["to", "\\bfrom\\s+"], ["into", "\\b(?:turns?|converts?|changes|transforms?|translates?)\\s+"]] as const) {
    for (const match of sentence.matchAll(new RegExp(`${lead}${NOUNS}\\s+(?:${link})\\s+${NOUNS}${STOPS}`, "giu"))) {
      const [whole, first, right] = match;
      // What precedes "instead of" may run past the noun ("uses parentheses"), so only its last word trades places.
      const left = lead ? first : first.split(/\s+/).at(-1)!;
      const start = match.index! + whole.indexOf(first, lead ? whole.search(/\s/) : 0);
      const leftAt = start + first.length - left.length, rightAt = match.index! + whole.lastIndexOf(right);
      if (!free(match.index!, match.index! + whole.length) || left.toLowerCase() === right.toLowerCase()) continue;
      if (left.split(/\s+/).length < right.split(/\s+/).length && !lead || /ing$/i.test(left) !== /ing$/i.test(right)) continue;
      add(0, leftAt, `${left} … ${right}`, `${right} … ${left}`,
        sentence.slice(0, leftAt) + right + sentence.slice(leftAt + left.length, rightAt) + left + sentence.slice(rightAt + right.length));
    }
  }

  const places = new Map<string, { at: number; word: string }[]>();
  for (const match of sentence.matchAll(WORD)) {
    if (!free(match.index!, match.index! + match[0].length)) continue;
    const key = match[0].toLowerCase();
    places.set(key, [...places.get(key) ?? [], { at: match.index!, word: match[0] }]);
  }
  for (const [lower, seen] of places) for (const { at, word } of seen) {
    const before = sentence.slice(0, at), after = sentence.slice(at + word.length);
    if (/^\p{Lu}/u.test(word) && /[\p{L}\p{N}]/u.test(before)) continue; // "First World War" and "High Court" are names
    if (/\bhow\s+[*_]*$/i.test(before)) continue; // "how quickly it falls" allows for either direction

    // Phrases are looked up by their first word and win over it: "the most", "at least", "in parallel".
    let phrased = false;
    for (const count of [3, 2]) {
      const phrase = new RegExp(`^${escaped(word)}${"\\s+\\p{L}+".repeat(count - 1)}(?![\\p{L}\\p{N}])`, "u").exec(sentence.slice(at))?.[0];
      const key = phrase?.toLowerCase().replace(/\s+/g, " ");
      if (phrase && key) for (const to of [...directions.get(key) ?? [], ...kinds.get(key) ?? []]) {
        phrased = true;
        const other = kinds.has(key) ? [...sentence.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escaped(to)}(?![\\p{L}\\p{N}])`, "giu"))] : [];
        // "In series … in parallel": the later mention of the pair is covered by the first one's swap.
        if (other.length !== 1) add(2, at, phrase, to);
        else if (at < other[0].index!) add(0, at, `${phrase} … ${other[0][0]}`, `${other[0][0]} … ${phrase}`, exchange(sentence, { at, word: phrase }, { at: other[0].index!, word: other[0][0] }));
      }
      if (phrased) break;
    }
    if (phrased) continue;

    if (!(GUARDS[lower]?.before?.test(before) || GUARDS[lower]?.after?.test(after))) {
      const negation = recessNegation(lower, vocabulary);
      const options = [
        ...(negation ? [{ to: negation, rank: 1, pair: true }] : []),
        ...(directions.get(lower) ?? []).map(to => ({ to, rank: 2, pair: false })),
        ...(kinds.get(lower) ?? []).filter(to => to !== negation).map(to => ({ to, rank: 2, pair: true })),
        ...(paired.get(lower) ?? []).filter(to => vocabulary.has(to)).map(to => ({ to, rank: 2, pair: true })),
        ...(gentle.get(lower) ?? []).map(to => ({ to, rank: 4, pair: /^(?:hot|cold|different|identical)$/.test(lower) })),
      ];
      for (const { to, rank, pair } of options) {
        const opposite = places.get(to);
        if (opposite) {
          const between = sentence.slice(Math.min(at + word.length, opposite[0].at + to.length), Math.max(at, opposite[0].at));
          if (JOINED.test(between)) continue; // "a maximum or minimum" says the same either way round
          if (pair && seen.length === 1 && opposite.length === 1 && TWO_SIDES.test(between)) {
            if (at < opposite[0].at) add(0, at, `${word} … ${opposite[0].word}`, `${opposite[0].word} … ${word}`, exchange(sentence, { at, word }, opposite[0]));
            continue;
          }
        }
        add(rank === 2 && vocabulary.has(to) ? 1 : rank, at, word, to);
      }
      if (lower === "more" && !/\b(?:or|no|any|once|one|two|three)\s+$/i.test(before) && /^\s*(?:\p{L}|[.,;]|$)/u.test(after)) {
        const next = after.match(WORD)?.[0] ?? "";
        add(2, at, word, /[^s]s$/i.test(next) || /^(?:people|children|men|women)$/i.test(next) ? "fewer" : "less");
      }
    }

    // "the same rules" has no one-word opposite, so the article goes with it.
    if (lower === "same" && /\bthe\s+$/i.test(before)) {
      const from = /\bthe\s+$/i.exec(before)!, next = after.match(WORD)?.slice(0, 2) ?? [];
      const noun = /^\s+(?!(?:as|time|way|thing|place|everywhere|no|whether|regardless|for|in|on|at|when|if|because|and|or|but|across|to|from|until|while|even|here|again|each|every|after|before|between|whatever|since)\b)\p{L}/iu.test(after);
      if (noun) add(4, from.index, before.slice(from.index) + word, next.some(item => /[^s]s$/i.test(item)) ? "different" : "a different");
      else if (/\b(?:is|are|was|were)\s+the\s+$/i.test(before)) add(4, from.index, before.slice(from.index) + word, "different");
    }

    // A count the sentence goes on to list ("three parts: …") can be checked by counting, so it is left alone.
    const value = NUMBER_WORDS.indexOf(lower);
    if (value > 1 && !after.includes(":")) for (const near of numbersNear(value)) if (near > 1 && near < NUMBER_WORDS.length) add(3, at, word, NUMBER_WORDS[near]);
  }

  for (const match of sentence.matchAll(/(?<![\p{L}\p{N}.,/#^_-])\d{1,4}(?![\p{L}\p{N}/^_-]|[.,]\d)/gu)) {
    const at = match.index!, value = Number(match[0]);
    if (!free(at, at + match[0].length) || NUMBERED.test(sentence.slice(0, at))) continue;
    for (const near of numbersNear(value)) add(3, at, match[0], String(near));
  }

  const seen = new Set([sentence]);
  return found.sort((a, b) => a.rank - b.rank || a.at - b.at).map(item => item.twist).filter(({ text }) => {
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}
