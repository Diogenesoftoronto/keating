/* Orderings a tutor gives without writing a numbered list: a sentence that says "then", a chain of
 * arrows, dated events, a line of working. Only an order the text itself states counts; a list of
 * reasons or examples is not one, however it is numbered.
 *
 * Text arrives as recess-lesson.ts masks it: a span of maths, code or emphasis is one opaque
 * placeholder, so nothing here can cut a formula in half. Callers restore the spans. */

const SPAN = /[-]/g;
const wordsIn = (masked: string) => (masked.replace(SPAN, " x ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
const tidy = (masked: string) => masked.trim().replace(/[.!;:,]+$/, "").trim();
const distinct = (steps: readonly string[]) => new Set(steps.map(step => step.toLowerCase())).size === steps.length;

export interface FoundOrder { steps: string[]; /** The words that introduced the steps, when there were any. */ lead?: string }

/** Words that open a clause leaning on the one before it, which is not a step of its own. */
const LEANS = /^(?:which|who|that|because|so|but|if|when|while|although|though|whereas|as|for|since|unless|until|where|not|or|and|like|such|including|especially)\b/i;
const LATER = "then|next|after that|finally|lastly|last of all|followed by";
/** Fewer than three steps is not an order worth asking for; more than eight is not one sentence. */
const enough = (steps: readonly string[]) => steps.length >= 3 && steps.length <= 8;

/** "Think of it as: differentiate the outside, leave the inside alone, then multiply." */
export function narratedOrder(masked: string): FoundOrder | null {
  const text = tidy(masked);
  const colon = /^([^:]{3,80}):\s+(.+)$/su.exec(text);
  const lead = colon && !new RegExp(`\\b(?:${LATER})\\b`, "i").test(colon[1]) ? tidy(colon[1]) : undefined;
  const body = (lead ? colon![2] : text).replace(/^(?:first(?:ly)?|to (?:start|begin))\b,?\s*/i, "");
  const parts = body.split(new RegExp(`\\s*[,;]\\s*(?:and\\s+)?(?=(?:${LATER})\\b)|\\s+and\\s+(?=(?:then|finally|lastly)\\b)`, "iu"));
  if (parts.length < 2) return null;
  // Clauses set off by commas before the first "then" are steps too, as long as each stands by itself.
  const opening = parts[0].split(/\s*,\s*(?:and\s+)?/u);
  const steps = [...opening, ...parts.slice(1).map(part => part.replace(new RegExp(`^(?:${LATER})\\b,?\\s*`, "i"), ""))].map(tidy);
  return enough(steps) && distinct(steps) && steps.every(step => wordsIn(step) >= 2 && !LEANS.test(step)) ? { steps, lead } : null;
}

const ARROW = /\s*(?:→|⟶|⇒|➜|-+>|=+>)\s*/u;
/** "sunlight → chlorophyll → electrons → ATP", in prose or in a line of code. */
export function chainOrder(text: string): FoundOrder | null {
  if (text.includes("\n")) return null;
  const colon = /^([^:→⟶⇒]{3,80}):\s+(.+)$/su.exec(tidy(text));
  const steps = (colon ? colon[2] : tidy(text)).split(ARROW).map(tidy);
  // "Energy goes battery → wires → lamp": what leads into the chain is not its first step.
  steps[0] = steps[0].replace(/^.{2,60}?\b(?:goes|go|runs?|flows?|travels?|moves?|passes|looks like|is|are|from)\b(?:\s+(?:like this|from|through))?:?\s+(?=\S)/iu, "");
  return enough(steps) && distinct(steps) && steps.every(step => step && wordsIn(step) <= 8) ? { steps, lead: colon ? tidy(colon[1]) : undefined } : null;
}

/** "a = b = c", or the lines of an aligned block: a line of working, one equality at a time. */
export function workingOrder(tex: string, splitEquals: (tex: string) => string[]): string[] | null {
  const body = tex.replace(/\\(?:begin|end)\{(?:aligned|align\*?|split|gathered)\}/g, "").replace(/&/g, "").trim();
  const lines = body.split(/\\\\(?:\[[^\]]*\])?/).map(line => line.trim()).filter(Boolean);
  const steps = lines.length >= 3 ? lines : lines.length === 1 ? splitEquals(lines[0]).map((side, index) => index ? `= ${side}` : side) : [];
  return enough(steps) && distinct(steps) && steps.every(step => step.replace(/^=\s*/, "")) ? steps : null;
}

const YEAR = "(?:1[0-9]{3}|20[0-9]{2})";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY = `(?:(?:early|late|mid)[- ])?(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(?:(?:${MONTHS.join("|")}|spring|summer|autumn|winter)\\s+)?(?:\\d{1,2},\\s+)?`;
/** Words that would give an event's place away once the year is taken off it. */
const TELLS = /\b(?:later|earlier|then|after|afterwards|before|next|following|previous|previously|subsequently|finally|eventually|first|last|already|until|since|by then|century|decade)\b/i;

export interface DatedEvent { year: number; /** 1 to 12, when the date names one. */ month?: number; event: string }

/** "In June 1914, a Serb nationalist shot the Archduke." as an event without its date, and the date to sort it by. */
export function datedEvent(masked: string): DatedEvent | null {
  const text = tidy(masked);
  const years = text.match(new RegExp(`(?<![\\p{L}\\p{N}])${YEAR}(?![\\p{L}\\p{N}])`, "gu")) ?? [];
  if (years.length !== 1) return null;
  const opening = new RegExp(`^(?:(?:in|on|by|around|about)\\s+)?${DAY}${YEAR}\\s*(?:[:,–—-]\\s*|\\s+)`, "iu");
  const inside = new RegExp(`,?\\s+(?:in|on|by|around|about)\\s+${DAY}${YEAR}(?![\\p{L}\\p{N}])|\\s*\\(${DAY}${YEAR}\\)`, "iu");
  const event = tidy(opening.test(text) ? text.replace(opening, "") : text.replace(inside, ""));
  if (event.includes(years[0]) || TELLS.test(event) || /^(?:it|this|that|these|those|he|she|they|we|you|there|which)\b/i.test(event)) return null;
  const named = new RegExp(`\\b(${MONTHS.join("|")})\\s+(?:\\d{1,2},\\s+)?${YEAR}`, "i").exec(text)?.[1];
  const month = named ? { month: MONTHS.indexOf(named.toLowerCase()) + 1 } : {};
  return wordsIn(event) >= 3 ? { year: Number(years[0]), ...month, event } : null;
}

/** Events in the order they happened. Two whose dates cannot be told apart have no order, so only the first told is kept. */
export function timeline(events: readonly DatedEvent[]): string[] | null {
  const kept: DatedEvent[] = [];
  for (const event of events) {
    if (!kept.some(other => other.year === event.year && (!other.month || !event.month || other.month === event.month))) kept.push(event);
  }
  const steps = kept.sort((a, b) => a.year - b.year || (a.month ?? 0) - (b.month ?? 0)).map(({ event }) => event);
  return steps.length >= 3 && distinct(steps) ? steps.slice(0, 8) : null;
}

const NOT_AN_ORDER = /\b(?:reasons?|causes?|factors?|types?|kinds?|examples?|ways|things|options|tips|parts|properties|features|principles|benefits|advantages|drawbacks|ideas|questions?|mistakes?|rules|facts|uses|terms|differences|exercises|problems)\b/i;
const AN_ORDER = /\b(?:steps?|stages?|phases?|order|process|sequence|procedure|recipe|in turn|how|runs?|works?|happens?|timeline|journey|path|cycle)\b/i;
/** Whether the words before a list say its items come in order. A numbered list counts unless its introduction says otherwise. */
export function introducesOrder(intro: string | undefined, numbered: boolean): boolean {
  const text = intro?.replace(SPAN, "x") ?? "";
  if (/\b(?:steps?|stages?|phases?|order|process|sequence|procedure|recipe|in turn)\b/i.test(text)) return true;
  return numbered && (!NOT_AN_ORDER.test(text) || AN_ORDER.test(text));
}
