/** Words that strangers wrote, made safe to show, to store and to hand to a model. */
import { normaliseNewlines } from "./hash.js";

/**
 * Characters nobody sees: controls, direction marks, zero-width spaces and tag
 * characters. They can carry text that a model reads and a person does not. The
 * two joiners stay, because Persian, Hindi and emoji are spelled with them.
 */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;
const HALF_PAIR = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** The same text with plain line endings and nothing in it that a reader cannot see. */
export function plainText(text: string): string {
  return normaliseNewlines(text).replace(/[\u2028\u2029]/g, "\n").replace(HALF_PAIR, "\ufffd").replace(UNSEEN, "");
}

export const KEY_REMOVED = "[key removed]";
export const ADDRESS_REMOVED = "[address removed]";

/** Shapes that only ever belong to a credential. */
const CREDENTIALS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,12000}?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  /\beyJ[\w-]{8,4000}\.[\w-]{8,8000}(?:\.[\w-]{0,4000})?/g,
  /\b(?:sk|rk|pk|whsec)[-_][\w-]{16,400}/g,
  /\b(?:gh[oprsu]|github_pat|npm|hf|dop_v1|shpat|shpss|lin_api|sbp|gsk|xai|tvly|r8)_[A-Za-z0-9_]{16,400}/g,
  /\b(?:glpat|gldt|xox[a-z]|xapp|xai|tvly|pplx|pypi|fw)-[\w-]{12,400}/g,
  /\b(?:AKIA|ASIA|AROA|AIDA|ANPA)[0-9A-Z]{16}\b/g,
  /\b(?:AIza[\w-]{30,60}|ya29\.[\w-]{20,1000}|SG\.[\w-]{16,60}\.[\w-]{16,100})/g,
];
const IN_ADDRESS = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@]{0,200}:[^\s/@]{1,400}@/gi;
const IN_QUERY = /([?&][\w.-]{0,40}(?:key|token|sig|signature|secret|password|auth|credential|session|code)=)[^\s&#"'<>)]{4,}/gi;
const NAMED = /\b((?:api|access|private|secret|signing|client)?[ _-]?(?:key|secret|token|password|passwd|passphrase|pwd|credential)s?["'`]?[ \t]{0,3}(?::|=|is)[ \t]{0,3}["'`]?)([^\s"'`,;]{6,400})/gi;
const SCHEME = /\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]{16,}/g;
/**
 * A run long enough to be a key. Paths fall apart at their slashes, and `isRandom` looks at each part. What follows
 * `rad:` or `did:plc:` is the permanent id of a repository on Radicle or Tangled, and part of every link to it.
 */
const LONG_RUN = /(?<![\w+=-]|\brad(?::(?:\/\/)?|%)|\bdid(?::plc:|%3[Aa]plc%))[\w+=-]{24,}(?![\w+=-])/g;

/** Commit ids and the ids of recorded sessions, which end in a number when a record holds several, are long and random too, and are not secrets. */
const PUBLIC_ID = /^(?:[0-9a-f]{40}|[0-7][0-9A-HJKMNP-TV-Z]{25}(?:-\d{1,4})?)$/;

/** Whether letters, capitals and digits change places as often as chance would have it. Names people choose rarely do. */
function isRandom(run: string): boolean {
  return run.split(/[-_]/).some((part) => {
    if (part.length < 16 || (part.match(/\d/g)?.length ?? 0) < 3) return false;
    const kind = (character: string) => /\d/.test(character) ? 0 : character === character.toUpperCase() ? 1 : 2;
    let changes = 0;
    for (let index = 1; index < part.length; index += 1) if (kind(part[index]!) !== kind(part[index - 1]!)) changes += 1;
    return changes / (part.length - 1) >= 0.3;
  });
}

/** The start only counts at the edge of a word, so a long run of letters is read once. `git@host:owner/name` is where a repository is, and nobody's address. */
const MAIL = /(?<![\p{L}\p{N}._%+-])(?!git@[\p{L}\p{N}.-]{1,253}[:/][^\s:/])[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24}/gu;
/** A home folder carries its owner's account name. */
const HOME = /(?<![\w.~/\\-])(?:\/(?:Users|home|var\/home)\/|[A-Za-z]:\\Users\\)[^\s/\\:"'`<>|]{1,64}/g;

/** Takes out e-mail addresses, account names in home folders, and anything that looks like a key, a token or a password. */
export function redact(text: string): string {
  let out = text;
  for (const shape of CREDENTIALS) out = out.replace(shape, KEY_REMOVED);
  return out
    .replace(IN_ADDRESS, `$1${KEY_REMOVED}@`)
    .replace(IN_QUERY, `$1${KEY_REMOVED}`)
    .replace(SCHEME, `$1 ${KEY_REMOVED}`)
    // "token: string" is a type and "the token is checked" is a sentence: a password has digits or signs in it.
    .replace(NAMED, (whole, name: string, value: string) => /[\d!#$%^&*]/.test(value) && /\p{L}/u.test(value) && !/^\W*\[/.test(value) ? `${name}${KEY_REMOVED}` : whole)
    .replace(LONG_RUN, (run) => !PUBLIC_ID.test(run) && isRandom(run) ? KEY_REMOVED : run)
    .replace(MAIL, ADDRESS_REMOVED)
    .replace(HOME, "~");
}

/** Text from outside, ready to keep: nothing unseen, no secrets and no addresses. */
export function cleanWords(text: string): string {
  return redact(plainText(text));
}

const SENTENCE_END = /[.!?…:;](?=["'”’)\]]*\s)|[。！？]|\n/g;

/**
 * At most `max` characters from the start of a text, cut where a sentence or
 * else a word ends. What is left is exactly what was written.
 */
export function clip(text: string, max: number): string {
  const whole = text.trim();
  if (whole.length <= max) return whole;
  const head = whole.slice(0, max + 1);
  let end = 0;
  for (const match of head.matchAll(SENTENCE_END)) if (match.index < max) end = match.index + (match[0] === "\n" ? 0 : 1);
  if (end < max / 3) end = Math.max(head.search(/\s\S*$/), 0);
  if (end < max / 3) end = max;
  // Never between the two halves of one character.
  if (/[\ud800-\udbff]/.test(whole[end - 1]!)) end -= 1;
  return whole.slice(0, end).trim();
}
