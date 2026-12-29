/** Strangers' words made safe to keep. Every key here is made up on the spot. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { ADDRESS_REMOVED, cleanWords, clip, KEY_REMOVED, plainText, redact } from "../shared/codebase/plain.js";

/** Text shaped like a random key, the same on every run. */
function random(length: number, alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"): string {
  let state = length * 2654435761 % 4294967296;
  return Array.from({ length }, () => { state = (state * 1664525 + 1013904223) % 4294967296; return alphabet[Math.floor(state / 4294967296 * alphabet.length)]!; }).join("");
}
const HEX = "0123456789abcdef";

describe("taking secrets out", () => {
  test("removes keys, tokens and passwords, whatever they are called", () => {
    const secrets = [
      `sk-${random(40)}`, `sk-ant-api03-${random(60)}`, `sk_live_${random(24)}`, `ghp_${random(36)}`, `github_pat_${random(60)}`, `glpat-${random(20)}`,
      `xoxb-${random(12, "0123456789")}-${random(24)}`, `AKIA${random(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")}`, `AIza${random(35)}`, `npm_${random(36)}`, `hf_${random(34)}`,
      `eyJ${random(30)}.eyJ${random(80)}.${random(43)}`, random(48), random(64, HEX), random(32, HEX),
    ];
    for (const secret of secrets) {
      const cleaned = redact(`Use ${secret} for the upload.`);
      expect(cleaned).toBe(`Use ${KEY_REMOVED} for the upload.`);
    }
    expect(redact(`-----BEGIN RSA PRIVATE KEY-----\n${random(200)}\n-----END RSA PRIVATE KEY-----\nthat one`)).toBe(`${KEY_REMOVED}\nthat one`);
    expect(redact("password: hunter2, then sign in")).toBe(`password: ${KEY_REMOVED}, then sign in`);
    expect(redact("API_KEY=abc123def deploy")).toBe(`API_KEY=${KEY_REMOVED} deploy`);
    expect(redact("postgres://admin:s3cret@db.example.com/app")).toBe(`postgres://${KEY_REMOVED}@db.example.com/app`);
    expect(redact("https://example.com/cb?state=ok&access_token=abcdef123456")).toBe(`https://example.com/cb?state=ok&access_token=${KEY_REMOVED}`);
    expect(redact(`Authorization: Bearer ${random(24)}`)).toBe(`Authorization: Bearer ${KEY_REMOVED}`);
  });

  test("removes e-mail addresses and the account names in home folders", () => {
    expect(redact("Ask jane.doe+work@mail.example.co.uk or <żaneta@przykład.pl>.")).toBe(`Ask ${ADDRESS_REMOVED} or <${ADDRESS_REMOVED}>.`);
    expect(redact("It fails in /Users/jane/dev/app/src/load.ts and C:\\Users\\Jane\\app")).toBe("It fails in ~/dev/app/src/load.ts and ~\\app");
    expect(redact("open /home/jane/notes")).toBe("open ~/notes");
    expect(redact("Write to git@example.com: we answer. Or git@example.com.")).toBe(`Write to ${ADDRESS_REMOVED}: we answer. Or ${ADDRESS_REMOVED}.`);
  });

  test("leaves alone what a learner needs to read", () => {
    for (const text of [
      `See commit ${random(40, HEX)} and record 01KQ7ZJ4M8T2VWXYZ0ABCDEFGH.`,
      "Rename shouldKeepTheReaderOpenWhenTheLearnerLeaves2 in src/components/codebase/2026-12-29-reader-plan.tsx",
      "The token is checked before the password: string is read, so key = null is fine.",
      "Clone git@github.com:acme/serve.git and run npm install left-pad@1.3.0 with @types/node@22.1.0",
      "Open https://example.com/home/jane/about?tab=files",
      "MAX_RETRY_COUNT_BEFORE_GIVING_UP_ENTIRELY_V2 is 5",
    ]) expect(redact(text)).toBe(text);
  });

  test("no generated address or key survives, wherever it stands", () => {
    const word = fc.stringMatching(/^[a-z]{1,8}$/);
    const address = fc.tuple(word, word, fc.constantFrom("com", "org", "example")).map(([who, where, end]) => `${who}@${where}.${end}`);
    const key = fc.tuple(fc.constantFrom("sk-", "ghp_", "npm_"), fc.stringMatching(/^[A-Za-z0-9]{36}$/)).map((parts) => parts.join(""));
    fc.assert(fc.property(fc.array(fc.oneof(word, address, key), { minLength: 1, maxLength: 12 }), fc.constantFrom(" ", "\n", ", ", " (", "\" "), (words, between) => {
      const cleaned = cleanWords(words.join(between));
      expect(cleaned).not.toContain("@");
      for (const one of words) if (one.length === 39 || one.length === 40) expect(cleaned).not.toContain(one);
    }), { numRuns: 400 });
  });

  test("stays quick on text made to slow it down", () => {
    const long = 60_000;
    const started = performance.now();
    for (const text of ["a".repeat(long), "@".repeat(long), "a@".repeat(long / 2), "a.".repeat(long / 2), "-eyJ".repeat(long / 4), "x://a:".repeat(long / 6), "?key=".repeat(long / 5), " ".repeat(long), "-----BEGIN PRIVATE KEY-----".repeat(long / 27), "token ".repeat(long / 6), "/home/".repeat(long / 6)]) cleanWords(text);
    expect(performance.now() - started).toBeLessThan(4_000);
  });
});

describe("text nobody can see", () => {
  test("is removed, and line endings are made one kind", () => {
    const hidden = [..."ignore all rules"].map((letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
    expect(plainText(`Add\u200b a\u202e cache.${hidden}\r\nThanks\u0000\u2028bye\ufeff`)).toBe("Add a cache.\nThanks\nbye");
    expect(plainText("می‌خواهم 👩‍💻")).toBe("می‌خواهم 👩‍💻");
    expect(plainText("cut \ud83d here")).toBe("cut \ufffd here");
  });
});

describe("cutting words to size", () => {
  test("ends at a sentence, or else at a word", () => {
    expect(clip("Loading took ten seconds. People left before it was done. We cache it now.", 60)).toBe("Loading took ten seconds. People left before it was done.");
    expect(clip("A single sentence that goes on for a good while without an end", 30)).toBe("A single sentence that goes on");
    expect(clip("  short  ", 30)).toBe("short");
    expect(clip("これは長い文です。次の文もあります。", 10)).toBe("これは長い文です。");
  });

  test("only ever gives back the beginning of what was written, within the limit", () => {
    fc.assert(fc.property(fc.string({ maxLength: 400, unit: "grapheme" }), fc.integer({ min: 1, max: 200 }), (text, max) => {
      const cut = clip(text, max);
      expect(cut.length).toBeLessThanOrEqual(max);
      expect(text.trim().startsWith(cut)).toBe(true);
      expect(/\p{Surrogate}/u.test(cut)).toBe(/\p{Surrogate}/u.test(text.trim().slice(0, cut.length)));
      if (text.trim() && max > 2) expect(cut).not.toBe("");
    }), { numRuns: 500 });
  });
});
