/**
 * Which messages of a recorded session say why the code is there.
 *
 * Most do not. Tools write many of them, many more are replies such as "yes" or
 * "commit and push", and a long session holds requests about other work. A
 * message counts as a request when it names what is wanted without the ones
 * around it, and it belongs to a commit when the two talk about the same thing.
 * Both are decided by counting words, so the same session always gives the same
 * answer and nobody's words are sent anywhere to find out.
 */
import { cleanWords, clip } from "./plain.js";
import type { HistoryCommit } from "./story-types.js";

const MAX_REQUEST = 2_000;

/* ── What the person typed ───────────────────────────────────────────────── */

const TAG = /<([a-z][a-z0-9]{0,30}(?:[-_][a-z0-9]{1,30}){0,6})(\s[^<>]{0,400})?>/g;
/** Tags that tools put around text have a hyphen or an underscore in their name, or say who sent it. */
const isToolTag = (name: string, attributes = "") => /[-_]/.test(name) || /^\s+(?:from|to|session|agent)=/.test(attributes);
/** Tags an editor puts around what the person typed. */
const TYPED_TAG = /^user[-_](?:query|request|message|input|prompt)$/;
const PASTED_TAG = /^pasted[-_](?:content|text)$/;
/** How messages begin that a tool wrote in the person's name. A command's own options are left when its name is taken off. */
const TOOL_WROTE = /^(?:This session is being continued from a previous conversation|Caveat: The messages below|\[Request interrupted|Base directory for this skill|Another \w+ session sent|Stop hook feedback|\[Subagent |Background (?:command|task) |I hit my usage limit while|--[a-z])/i;
/** Editors list the open files first and put the message under a heading of its own. */
const TYPED_HEADING = /^#{1,3} My request(?: for [\w ]{1,30})?:?[ \t]*$/im;
const ATTACHMENT = /\[(?:Image|Screenshot|Pasted text|File|Attachment)\b[^\]\n]{0,300}\]/gi;
const HIDDEN_NOTE = /<!--[\s\S]*?-->/g;
/** Lines of an earlier reply that the message quotes, and lines copied from a terminal: a time, a prompt, a frame, a stack trace. */
const COPIED_LINE = /^(?:>|\s*(?:\[?\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d\b|.*[❯│├└┌█]|\s*at \S.*:\d+:\d+\)?$)/;
/** `/review` and `/plugin:skill`, but not a path such as `/api/users`. */
const COMMAND = /^\/[a-z][\w:-]{0,60}(?=\s|$)/i;

/** A message without what a tool wrote or put around it, and what was pasted into it, apart. */
function ownWords(message: string): { typed: string; pasted: string } {
  let typed = "";
  let pasted = "";
  let at = 0;
  const unclosed = new Set<string>();
  TAG.lastIndex = 0;
  for (let tag = TAG.exec(message); tag; tag = TAG.exec(message)) {
    const name = tag[1]!;
    if (!isToolTag(name, tag[2])) continue;
    const from = tag.index + tag[0].length;
    const close = unclosed.has(name) ? -1 : message.indexOf(`</${name}`, from);
    if (close < 0) {
      unclosed.add(name);
      // A message that opens with a tool's tag is the tool's, even when its end is missing.
      if (!message.slice(0, tag.index).trim()) return { typed: "", pasted: "" };
      continue;
    }
    const end = message.indexOf(">", close);
    const inside = message.slice(from, close);
    typed += message.slice(at, tag.index);
    if (TYPED_TAG.test(name)) typed += inside;
    else if (PASTED_TAG.test(name)) pasted += `${inside}\n\n`;
    at = end < 0 ? message.length : end + 1;
    TAG.lastIndex = at;
  }
  typed += message.slice(at);
  const heading = TYPED_HEADING.exec(typed);
  if (heading) typed = typed.slice(heading.index + heading[0].length);
  typed = typed.replace(ATTACHMENT, "").replace(HIDDEN_NOTE, "").split("\n").filter((line) => !COPIED_LINE.test(line)).join("\n").trim().replace(COMMAND, "").trim();
  return { typed: TOOL_WROTE.test(typed) ? "" : typed, pasted: pasted.trim() };
}

/** Asks for a second look at finished work, which says nothing about why the work was wanted. */
const ASKS_FOR_REVIEW = /^(?:(?:please|can you|could you|now|also)[ ,]+){0,2}(?:you are (?:an?|the) [^.\n]{0,80}\breviewer\b|(?:(?:do|perform|run|give|conduct|make) (?:me )?(?:an?|the|another|one more) )?(?:(?:independent|strict|security|correctness|code|architecture|quick|full|second|third|final|last|careful|thorough|fresh|read-only|pre-push|adversarial|and)[ ,]+){0,6}review\b(?! (?:comments?|findings?|feedback|nits?|notes?|threads?)))/i;

const tidy = (text: string) => text.split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n");

/** What one message of a session asks for, in the words that were typed and with secrets taken out; null when it does not say. */
export function requestIn(message: string): string | null {
  const { typed, pasted } = ownWords(message);
  // "Do this" above a pasted brief: the brief is what was asked for.
  const request = clip(tidy(cleanWords(isClear(typed) ? typed : pasted)), MAX_REQUEST);
  return isClear(request) && !ASKS_FOR_REVIEW.test(request) ? request : null;
}

/* ── What a text is about ────────────────────────────────────────────────── */

const listOf = (words: string) => new Set(words.split(" "));
/** English words that hold a sentence together without saying what it is about. */
const SMALL = listOf("a about above actually after again all also always am an and any anything are as ask at away back be because been before being below best better both but by can cannot cant come could did do does doing don done dont down each either else even ever every everything few first for from get give go goes going gone good got great had has have having he hello help her here hey hi him his hm hmm how however i if im in instead into is it its ive just keep know last later least let lets like little ll look looks lot make makes many may maybe me mean might mine more most much must my myself need needs never next nice no none nope not nothing now of off oh ok okay on once one only or other our out over own perhaps please pretty put quite rather re really right same say see seem seems she should so some something soon still such sure take takes tell than thank thanks that thats the their them then there these they thing things think this those though through time to together too took try two under until up us use used uses using ve very want wants was way we well were what when where which while who why will with within without wont work works would yea yeah yep yes yet you your yours yup yupp");
/** Words about running the session rather than about the code. */
const RUNNING = listOf("agent agents approve approved branch cancel check checks ci commit commits committed continue finish fix fixed fixes implement latest limit link main master merge merged merging open plan plans pr proceed pull push pushed rebase request reset resolve retry review reviewed reviews run running send session ship skill start stop subagent subagents task tasks test tests thread threads ticket tickets usage wait worktree コミット プッシュ マージ ブランチ レビュー テスト");
/** Words that turn up in any commit, so sharing them shows little, however many they are. */
const COMMON = listOf("add added adds app build bug bugs change changed changes class cli code command commands config data default docs error errors failing feature file files function functions handle handling improve issue issues line lines list message method missing move name names new number old option options output page path paths project read remove removed removes rename repo repository return returns set setting settings setup show side src string support text type types ui update updated updates user users value values version view web write wrong");

/**
 * Scripts that put no spaces between words. Neighbouring characters stand in for
 * words there: two of them in Chinese, four in the others. Hiragana mostly holds
 * a sentence together, and Katakana spells whole words of its own.
 */
const UNSPACED = /\p{Script=Han}+|\p{Script=Hiragana}+|[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;
const KATAKANA = /([\p{Script=Katakana}ー]+)/gu;
/** A piece of such a run, which is less than a word. */
const PIECE = /^[\p{Script=Han}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** The telling words of a text in lower case, with names taken apart, and plurals and endings folded together. */
export function terms(text: string): Set<string> {
  const found = new Set<string>();
  const spaced = text.normalize("NFKC").replace(UNSPACED, (run) => {
    if (/^\p{Script=Hiragana}/u.test(run)) return " ";
    const size = Math.min(run.length, /^\p{Script=Han}/u.test(run) ? 2 : 4);
    for (let index = 0; index + size <= run.length; index += 1) found.add(run.slice(index, index + size));
    return " ";
  }).replace(KATAKANA, " $1 ").replace(/(\p{Ll}|\d)(?=\p{Lu})/gu, "$1 ");
  for (const [word] of spaced.toLowerCase().matchAll(/[\p{L}\p{N}]{2,40}/gu)) {
    if (SMALL.has(word) || /^\d+$/.test(word)) continue;
    // Short words lose their plural alone: "jobs" and "job" are one, but "shed" is not "sh".
    found.add(RUNNING.has(word) || COMMON.has(word) || word.length < 4 ? word : word.replace(word.length < 5 ? /(?<!s)s$/ : /(?:ies|ing|ed|es|s)$/, ""));
  }
  return found;
}

const CLEAR_TERMS = 4;
const CODE_BLOCK = /```[\s\S]*?(?:```|$)/g;
/** All of a link but the name of the site says nothing by itself. */
const WEB_ADDRESS = /\bhttps?:\/\/(?:www\.)?([\w-]{1,60})\S*/g;

/**
 * Whether a message says what is wanted without the ones around it. It has to
 * hold four different words that are about something: "fix it", "continue" and
 * "ok, commit and push" hold none.
 */
export function isClear(message: string): boolean {
  let telling = 0;
  for (const term of terms(message.replace(CODE_BLOCK, " ").replace(WEB_ADDRESS, " $1 "))) if (!RUNNING.has(term)) telling += PIECE.test(term) ? 0.5 : 1;
  return telling >= CLEAR_TERMS;
}

/* ── Which change a request is about ─────────────────────────────────────── */

/** What a commit says about itself, for finding the requests that led to it. */
export type CommitAbout = Pick<HistoryCommit, "sha" | "message" | "date" | "files">;

/** Whether most of a text is English, as commit messages mostly are. */
function isEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return words.filter((word) => SMALL.has(word)).length >= words.length * 0.2;
}

const MOST_FROM_COMMON = 2;

/**
 * How many times over a request passes for being about a change: 1 is just
 * enough. Words of the commit's title and names of its files weigh most, words
 * that turn up everywhere hardly count, and a long request has to share more,
 * because it shares some words with anything. `only` marks the one request of a
 * session that began with this change. It needs less, and nothing at all when it
 * is in another language than the message.
 */
export function closeness(request: string, commit: CommitAbout, files: readonly string[], only = false): number {
  const [subject = "", ...body] = commit.message.split("\n");
  const weights = new Map<string, number>();
  const weigh = (text: string, weight: number) => { for (const term of terms(text)) weights.set(term, Math.max(weights.get(term) ?? 0, weight)); };
  weigh(body.filter((line) => !/^\s*(?:[\w-]+-by|Entire-Checkpoint):/i.test(line)).join("\n"), 1);
  weigh(files.join(" "), 1);
  weigh(files.map((path) => path.split("/").pop()!.replace(/\.[^.]+$/, "")).join(" "), 2);
  weigh(subject, 3);
  const about = terms(request);
  let shared = 0;
  let common = 0;
  for (const term of about) {
    const weight = weights.get(term) ?? 0;
    if (COMMON.has(term)) common += weight / 3;
    else if (!RUNNING.has(term)) shared += PIECE.test(term) ? weight / 2 : weight;
  }
  shared += Math.min(MOST_FROM_COMMON, common);
  const enough = 3 + about.size / 25;
  if (!only) return shared / enough;
  return isEnglish(request) ? shared / Math.min(2, enough) : Math.max(1, shared / enough);
}
