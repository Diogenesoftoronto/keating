import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { gitHubUrl, isGitHubOwner, isGitHubRepoName, isGitRefName, parseRepoRef, type RepoRef } from "../shared/codebase/ref.js";

const none: Omit<RepoRef, "owner" | "repo"> = { ref: null, subpath: "", file: null, lines: null, pull: null, refPath: null };
const repo = (extra: Partial<RepoRef> = {}): RepoRef => ({ owner: "expressjs", repo: "express", ...none, ...extra });

describe("parseRepoRef accepts", () => {
  const accepted: Array<[string, RepoRef]> = [
    ["https://github.com/expressjs/express", repo()],
    ["http://www.github.com/expressjs/express/", repo()],
    ["github.com/expressjs/express", repo()],
    ["expressjs/express", repo()],
    ["  expressjs/express  ", repo()],
    ["expressjs/express.git", repo()],
    ["https://github.com/expressjs/express.git?tab=readme#usage", repo()],
    ["git@github.com:expressjs/express.git", repo()],
    ["ssh://git@github.com/expressjs/express.git", repo()],
    ["git+https://github.com/expressjs/express.git", repo()],
    ["https://github.com/expressjs/express/issues?q=is%3Aopen", repo()],
    ["expressjs/express@4.x", repo({ ref: "4.x" })],
    ["expressjs/express@feature/routing", repo({ ref: "feature/routing" })],
    ["https://github.com/expressjs/express/tree/master", repo({ ref: "master", refPath: "master" })],
    ["https://github.com/expressjs/express/tree/master/lib/router/", repo({ ref: "master", subpath: "lib/router", refPath: "master/lib/router" })],
    ["https://github.com/expressjs/express/blob/master/lib/application.js#L59-L83", repo({ ref: "master", file: "lib/application.js", lines: { start: 59, end: 83 }, refPath: "master/lib/application.js" })],
    ["https://github.com/expressjs/express/blob/master/History.md?plain=1#L7", repo({ ref: "master", file: "History.md", lines: { start: 7, end: 7 }, refPath: "master/History.md" })],
    ["https://github.com/expressjs/express/blob/master/a%20b/%23.md", repo({ ref: "master", file: "a b/#.md", refPath: "master/a b/#.md" })],
    ["https://github.com/expressjs/express/commit/43FCA52DB5B6", repo({ ref: "43fca52db5b6" })],
    ["https://github.com/expressjs/express/pull/6525/files", repo({ pull: 6525, ref: "refs/pull/6525/head" })],
    ["https://github.com/expressjs/express/releases/tag/v5.1.0", repo({ ref: "v5.1.0" })],
  ];
  for (const [input, ref] of accepted) test(input, () => expect(parseRepoRef(input)).toEqual({ ok: true, ref }));
});

describe("parseRepoRef rejects", () => {
  const rejected: Array<[string, string]> = [
    ["", "empty"], ["   ", "empty"], ["a".repeat(3000), "too_long"],
    ["express", "malformed"], ["./src/core", "malformed"], ["/home/me/project", "malformed"], ["~/project", "malformed"],
    ["expressjs express", "malformed"], ["expressjs\\express", "malformed"], ["expressjs//express", "malformed"],
    ["javascript://github.com/a/b", "malformed"], ["file:///etc/passwd", "malformed"],
    ["https://github.com/expressjs/express/tree/", "malformed"], ["https://github.com/expressjs/express/nonsense/x", "malformed"],
    ["https://github.com/a/%E0%A4%A", "malformed"],
    ["https://gitlab.com/a/b", "unsupported_host"], ["https://github.com.evil.example/a/b", "unsupported_host"],
    ["https://github.com@evil.example/a/b", "unsupported_host"], ["git@gitlab.com:a/b.git", "unsupported_host"], ["gitlab.com/a/b", "unsupported_host"],
    ["https://gist.github.com/a/b", "unsupported_host"], ["https://api.github.com/repos/a/b", "unsupported_host"],
    ["https://github.com/settings/tokens", "reserved_path"], ["https://github.com/topics/python", "reserved_path"],
    ["-a/b", "invalid_owner"], ["a--b/c", "invalid_owner"], ["a.b/c", "invalid_owner"], [`${"a".repeat(40)}/b`, "invalid_owner"],
    ["a/..", "invalid_repo"], ["a/b!", "invalid_repo"], [`a/${"b".repeat(101)}`, "invalid_repo"],
    ["a/b@bad..ref", "invalid_ref"], ["a/b@x~1", "invalid_ref"], ["https://github.com/a/b/commit/zzz", "invalid_ref"],
    ["https://github.com/a/b/tree/main/..%2F..%2Fetc", "invalid_path"], ["https://github.com/a/b/blob/main/x%00y", "invalid_path"],
  ];
  for (const [input, reason] of rejected) test(`${JSON.stringify(input.slice(0, 60))} as ${reason}`, () => expect(parseRepoRef(input)).toMatchObject({ ok: false, reason }));

  test("explains every rejection in a sentence", () => {
    for (const [input] of rejected) {
      const parsed = parseRepoRef(input);
      expect(parsed.ok ? "" : parsed.message).toMatch(/^.{10,}\.$/s);
    }
  });
  test("anything that is not text", () => expect(parseRepoRef(null as unknown as string)).toMatchObject({ ok: false, reason: "malformed" }));
});

const word = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
const owner = fc.array(word, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("-")).filter((name) => isGitHubOwner(name) && parseRepoRef(`${name}/x`).ok);
const name = fc.stringMatching(/^[A-Za-z0-9._-]{1,30}$/).filter(isGitHubRepoName);
const ref = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,20}$/).filter(isGitRefName);
const path = fc.array(fc.string({ minLength: 1, maxLength: 10, unit: "grapheme" }).filter((part) => !/[\\/\u0000-\u001f\u007f]/.test(part) && !/^\.\.?$/.test(part) && !/[\ud800-\udfff]/u.test(part)), { minLength: 1, maxLength: 4 });

describe("parseRepoRef properties", () => {
  test("every way of writing a repository gives the same reference", () => {
    fc.assert(fc.property(owner, name, (o, r) => {
      const expected = { ok: true, ref: { owner: o, repo: r, ...none } };
      for (const form of [`${o}/${r}`, `https://github.com/${o}/${r}`, `https://github.com/${o}/${r}.git`, `git@github.com:${o}/${r}.git`, `github.com/${o}/${r}/`, `https://github.com/${o}/${r}/?x=1#y`]) {
        expect(parseRepoRef(form)).toEqual(expected as never);
      }
    }));
  });
  test("a folder or file link round-trips its ref and path", () => {
    fc.assert(fc.property(owner, name, ref, path, (o, r, at, parts) => {
      const encoded = parts.map(encodeURIComponent).join("/");
      expect(parseRepoRef(`https://github.com/${o}/${r}/tree/${at}/${encoded}`)).toMatchObject({ ok: true, ref: { ref: at, subpath: parts.join("/") } });
      expect(parseRepoRef(`https://github.com/${o}/${r}/blob/${at}/${encoded}#L3-L9`)).toMatchObject({ ok: true, ref: { ref: at, file: parts.join("/"), lines: { start: 3, end: 9 } } });
    }));
  });
  test("whatever is accepted is safe to put in a request", () => {
    const anything = fc.oneof(fc.string({ maxLength: 60 }), fc.webUrl(), fc.tuple(fc.string({ maxLength: 12 }), fc.string({ maxLength: 12 }), fc.string({ maxLength: 20 })).map(([a, b, c]) => `https://github.com/${a}/${b}/${c}`));
    fc.assert(fc.property(anything, (input) => {
      const parsed = parseRepoRef(input);
      if (!parsed.ok) return expect(parsed.message.length).toBeGreaterThan(0);
      expect(isGitHubOwner(parsed.ref.owner)).toBe(true);
      expect(isGitHubRepoName(parsed.ref.repo)).toBe(true);
      if (parsed.ref.ref !== null) expect(isGitRefName(parsed.ref.ref)).toBe(true);
      expect(parsed.ref.subpath.split("/")).not.toContain("..");
    }), { numRuns: 500 });
  });
  test("gitHubUrl links back to a reference that parses", () => {
    fc.assert(fc.property(owner, name, path, fc.nat(500), fc.nat(50), (o, r, parts, start, span) => {
      const sha = "0123456789abcdef0123456789abcdef01234567";
      const url = gitHubUrl({ owner: o, repo: r }, { sha, path: parts.join("/"), startLine: start + 1, endLine: start + 1 + span });
      expect(parseRepoRef(url)).toMatchObject({ ok: true, ref: { owner: o, repo: r, ref: sha, file: parts.join("/"), lines: { start: start + 1, end: start + 1 + span } } });
    }));
  });
});
