import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  gitHubUrl, isDid, isGitHubOwner, isGitHubRepoName, isCommitName, isGitRefName, isPublicHost, isRadicleId, isTangledHandle, parseRepoRef, repoAddress, type RepoRef,
} from "../shared/codebase/ref.js";

const none: Omit<RepoRef, "forge" | "owner" | "repo"> = { ref: null, subpath: "", file: null, lines: null, pull: null, refPath: null };
const repo = (extra: Partial<RepoRef> = {}): RepoRef => ({ forge: "github", owner: "expressjs", repo: "express", ...none, ...extra });

const ACCOUNT = "did:plc:wshs7t2adsemcrrd4snkeqli";
const CORE = "did:plc:j5hmlfdrwkvtxm7cjmu7j2is";
const tangled = (extra: Partial<RepoRef> = {}): RepoRef => ({ forge: "tangled", owner: "tangled.org", repo: "core", ...none, ...extra });
const byId = (extra: Partial<RepoRef> = {}): RepoRef => ({ forge: "tangled", owner: null, repo: CORE, id: CORE, ...none, ...extra });

const RID = "rad:z3gqcJUoA1n9HaHKufZs5FCSGazv5";
const NODE = "z6MkireRatUThvd3qzfKht1S44wpm4FEWSSa4PRMTSQZ3voM";
const SHA = "132b8d173584e3e8601b3e338985b9f1a0cf0d1a";
const radicle = (extra: Partial<RepoRef> = {}): RepoRef => ({ forge: "radicle", owner: null, repo: RID, id: RID, ...none, ...extra });
const seeded = (extra: Partial<RepoRef> = {}) => radicle({ host: "seed.radicle.xyz", ...extra });

/** The address Keating gives a reference must lead to the same place. All of what follows `/tree/` is compared: where a branch name ends in it is a guess either way. */
function leadsBack(ref: RepoRef) {
  const place = ({ refPath, ref: at, subpath, file, lines, ...rest }: RepoRef) => {
    const whole = refPath ?? [at, subpath].filter(Boolean).join("/");
    return { ...rest, whole: isCommitName(whole) ? whole.toLowerCase() : whole, isFile: file !== null };
  };
  const again = parseRepoRef(repoAddress(ref));
  expect(again.ok ? place(again.ref) : again.message).toEqual(place(ref));
}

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
  for (const [input, ref] of accepted) test(input, () => { expect(parseRepoRef(input)).toEqual({ ok: true, ref }); leadsBack(ref); });
});

describe("parseRepoRef accepts Tangled's", () => {
  const accepted: Array<[string, RepoRef]> = [
    ["https://tangled.org/tangled.org/core", tangled()],
    ["https://tangled.org/@Tangled.org/core/", tangled()],
    ["https://tangled.sh/tangled.org/core", tangled()],
    ["tangled.org/tangled.org/core", tangled()],
    ["tangled.org/core", tangled()],
    ["@tangled.org/core", tangled()],
    ["https://tangled.org/core/tree/master/knot2", tangled({ ref: "master", subpath: "knot2", refPath: "master/knot2" })],
    ["tangled.org/core@feature/x", tangled({ ref: "feature/x" })],
    ["botless.tngl.sh/core-fork", tangled({ owner: "botless.tngl.sh", repo: "core-fork" })],
    [`https://tangled.org/${ACCOUNT}/core`, tangled({ owner: ACCOUNT })],
    [`https://tangled.org/${CORE}`, byId()],
    [`https://tangled.org/${CORE}/blob/master/readme.md`, byId({ ref: "master", file: "readme.md", refPath: "master/readme.md" })],
    ["https://tangled.org/tangled.org/core/tree/master", tangled({ ref: "master", refPath: "master" })],
    ["https://tangled.org/tangled.org/core/tree/feature%2Flogin/web/src", tangled({ ref: "feature/login", subpath: "web/src", refPath: "feature/login/web/src" })],
    ["https://tangled.org/tangled.org/core/blob/master/web/src/hooks.ts#L6-20", tangled({ ref: "master", file: "web/src/hooks.ts", lines: { start: 6, end: 20 }, refPath: "master/web/src/hooks.ts" })],
    ["https://tangled.org/tangled.org/core/blob/master/readme.md#L6-L20", tangled({ ref: "master", file: "readme.md", lines: { start: 6, end: 20 }, refPath: "master/readme.md" })],
    ["https://tangled.org/tangled.org/core/raw/master/readme.md", tangled({ ref: "master", file: "readme.md", refPath: "master/readme.md" })],
    ["https://tangled.org/tangled.org/core/commit/0B35D7157D39", tangled({ ref: "0b35d7157d39" })],
    [`https://tangled.org/tangled.org/core/commit/${SHA}.patch`, tangled({ ref: SHA })],
    [`https://tangled.org/tangled.org/core/commit/${"ab".repeat(32)}`, tangled({ ref: "ab".repeat(32) })],
    ["https://tangled.org/tangled.org/core/commits/master", tangled({ ref: "master" })],
    ["https://tangled.org/tangled.org/core/tags/v1.2.0", tangled({ ref: "v1.2.0" })],
    ["https://tangled.org/tangled.org/core/pulls/5094", tangled({ pull: "5094" })],
    ["https://tangled.org/tangled.org/core/pulls/3lzq4w5qk2c2a/2/interdiff", tangled({ pull: "3lzq4w5qk2c2a" })],
    ["https://tangled.org/tangled.org/core/pulls", tangled()],
    ["https://tangled.org/tangled.org/core/issues/41", tangled()],
    ["git@tangled.org:tangled.org/core", tangled()],
    ["git@knot1.tangled.sh:tangled.org/core.git", tangled()],
    [`git@knot.example.net:${ACCOUNT}/core`, tangled({ owner: ACCOUNT })],
    [`https://knot1.tangled.sh/${CORE}`, byId()],
    ["https://knot1.tangled.sh/tangled.org/core.git", tangled()],
    ["git clone https://tangled.org/tangled.org/core", tangled()],
    [`at://${CORE}/org.tangled.repo.manifest/self`, byId()],
    [`at://${ACCOUNT}/org.tangled.repo.declaration/core`, tangled({ owner: ACCOUNT })],
    ["at://tangled.org/sh.tangled.repo/core", tangled()],
    [`https://tangled.org/at://${CORE}/org.tangled.repo.manifest/self`, byId()],
  ];
  for (const [input, ref] of accepted) test(input, () => { expect(parseRepoRef(input)).toEqual({ ok: true, ref }); leadsBack(ref); });
});

describe("parseRepoRef accepts Radicle's", () => {
  const folder = { ref: "main", subpath: "crates/radicle", file: "crates/radicle", refPath: "main/crates/radicle" };
  const accepted: Array<[string, RepoRef]> = [
    [RID, radicle()],
    [`rad clone ${RID}`, radicle()],
    [`rad://${RID.slice(4)}`, radicle()],
    [`rad://${RID.slice(4)}/${NODE}`, radicle({ ref: `refs/namespaces/${NODE}/HEAD` })],
    [`https://app.radicle.xyz/nodes/seed.radicle.xyz/${RID}`, seeded()],
    [`https://radicle.network/nodes/seed.radicle.xyz/${encodeURIComponent(RID)}`, seeded()],
    [`https://app.radicle.xyz/seeds/seed.radicle.xyz/${RID}`, seeded()],
    [`https://explorer.example.net/nodes/seed.example.net:8443/${RID}`, radicle({ host: "seed.example.net:8443" })],
    [`nodes/seed.radicle.xyz/${RID}`, seeded()],
    [`https://seed.radicle.xyz/${RID.slice(4)}.git`, seeded()],
    [`seed.example.net/${RID.slice(4)}.git`, radicle({ host: "seed.example.net" })],
    [`https://app.radicle.xyz/nodes/seed.radicle.xyz/${RID}/tree/main/crates/radicle`, seeded(folder)],
    [`${RID}/tree/main/crates/radicle/`, radicle(folder)],
    [`https://radicle.network/nodes/seed.radicle.xyz/${RID}/tree/${SHA}/README.md#L12`, seeded({ ref: SHA, file: "README.md", lines: { start: 12, end: 12 }, refPath: `${SHA}/README.md` })],
    [`${RID}/tree/${SHA}`, radicle({ ref: SHA, refPath: SHA })],
    [`${RID}/remotes/${NODE}/tree/fix/x`, radicle({ ref: `refs/namespaces/${NODE}/refs/heads/fix`, subpath: "x", file: "x", refPath: `refs/namespaces/${NODE}/refs/heads/fix/x` })],
    [`${RID}/remotes/${NODE}/tree/${SHA}/src`, radicle({ ref: SHA, subpath: "src", file: "src", refPath: `${SHA}/src` })],
    [`${RID}/commits/${SHA}`, radicle({ ref: SHA })],
    [`${RID}/history/main`, radicle({ ref: "main" })],
    [`https://app.radicle.xyz/nodes/seed.radicle.xyz/${RID}/patches/${SHA}?tab=changes`, seeded({ pull: SHA })],
    [`${RID}/patches/${SHA}/${"ab".repeat(20)}`, radicle({ pull: SHA })],
    [`${RID}/issues/${SHA}`, radicle()],
    [`${RID}/patches`, radicle()],
  ];
  for (const [input, ref] of accepted) test(input, () => { expect(parseRepoRef(input)).toEqual({ ok: true, ref }); leadsBack(ref); });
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
    ["-a/b", "invalid_owner"], ["a--b/c", "invalid_owner"], ["3.12/c", "invalid_owner"], [`${"a".repeat(40)}/b`, "invalid_owner"],
    ["a/..", "invalid_repo"], ["a/b!", "invalid_repo"], [`a/${"b".repeat(101)}`, "invalid_repo"],
    ["a/b@bad..ref", "invalid_ref"], ["a/b@x~1", "invalid_ref"], ["https://github.com/a/b/commit/zzz", "invalid_ref"],
    ["https://github.com/a/b/tree/main/..%2F..%2Fetc", "invalid_path"], ["https://github.com/a/b/blob/main/x%00y", "invalid_path"],
    ["git@gitlab.com:some.one/repo.git", "unsupported_host"], ["codeberg.org/forgejo", "unsupported_host"], ["https://gitlab.example.net/a.b/c", "unsupported_host"],
    ["https://example.com/some/page", "unsupported_host"], ["https://knot.example.net/a.b/c/tree/main", "unsupported_host"],
    ["https://tangled.org/tangled.org", "malformed"], ["https://tangled.org", "malformed"],
    ["https://tangled.org/login", "reserved_path"], ["https://tangled.org/nodot/core", "invalid_owner"], ["https://tangled.org/a.local/core", "invalid_owner"],
    ["https://tangled.org/a.b/..", "invalid_repo"], ["https://tangled.org/a.b/c/commit/main", "invalid_ref"], ["https://tangled.org/a.b/c/nonsense", "malformed"],
    ["https://tangled.org/a.b/c/tree/main/..%2F..%2Fetc", "invalid_path"], ["https://tangled.org/a.b/c/pulls/a%2Fb", "malformed"],
    ["at://a.b/app.bsky.feed.post/3lzq", "malformed"], ["at://a.b/org.tangled.repo.manifest/self", "malformed"], ["at://a.b/sh.tangled.repo", "malformed"],
    ["rad:z3gq", "invalid_repo"], [`${RID}0`, "invalid_repo"], ["https://app.radicle.xyz/nodes/seed.radicle.xyz", "reserved_path"],
    ["https://app.radicle.xyz/nodes/seed.radicle.xyz/heartwood", "malformed"], ["https://radicle.xyz/guides", "reserved_path"],
    [`https://app.radicle.xyz/nodes/127.0.0.1:8080/${RID}`, "malformed"], [`https://app.radicle.xyz/nodes/localhost/${RID}`, "malformed"],
    [`https://app.radicle.xyz/nodes/router.lan/${RID}`, "malformed"], [`https://app.radicle.xyz/nodes/a.b@evil/${RID}`, "malformed"],
    [`${RID}/commits/main`, "invalid_ref"], [`${RID}/patches/7`, "malformed"], [`${RID}/remotes/me/tree/main`, "malformed"], [`${RID}/nonsense`, "malformed"],
    [`${RID}/tree/main/..%2F..%2Fetc`, "invalid_path"], [`${RID}/tree/main//x`, "invalid_path"],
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

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const handle = fc.tuple(label, label, fc.constantFrom("org", "net", "dev", "tngl.sh")).map((parts) => parts.join(".")).filter((value) => isTangledHandle(value) && isPublicHost(value) && !/(?:^|\.)(?:radicle|tangled|gitlab|gitea|forgejo|bitbucket)\./.test(value));
const rid = fc.stringMatching(/^[1-9A-HJ-NP-Za-km-z]{27,28}$/).map((body) => `rad:z${body}`);
const sha = fc.stringMatching(/^[0-9a-f]{40}$/);

describe("parseRepoRef properties", () => {
  test("every way of writing a repository gives the same reference", () => {
    fc.assert(fc.property(owner, name, (o, r) => {
      const expected = { ok: true, ref: { forge: "github", owner: o, repo: r, ...none } };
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
  test("every way of writing a Tangled repository gives the same reference", () => {
    fc.assert(fc.property(handle, name.filter((value) => !isDid(value)), (h, r) => {
      const expected = { ok: true, ref: { forge: "tangled", owner: h, repo: r, ...none } };
      for (const form of [`${h}/${r}`, `@${h}/${r}`, `https://tangled.org/${h}/${r}`, `https://tangled.org/@${h}/${r}/?x=1#y`, `tangled.org/${h}/${r}`, `https://tangled.sh/${h}/${r}`, `git@tangled.org:${h}/${r}`, `git@knot.example.net:${h}/${r}.git`, `https://knot.example.net/${h}/${r}`, `at://${h}/sh.tangled.repo/${r}`]) {
        expect([form, parseRepoRef(form)]).toEqual([form, expected as never]);
      }
    }));
  });
  test("every way of writing a Radicle repository gives the same id, and names the seed when the link does", () => {
    fc.assert(fc.property(rid, handle, (id, seed) => {
      const expected = { forge: "radicle", owner: null, repo: id, id, ...none };
      for (const form of [id, `rad://${id.slice(4)}`, `rad clone ${id}`, `${id}/issues`, `https://radicle.network/${id}`]) expect([form, parseRepoRef(form)]).toEqual([form, { ok: true, ref: expected } as never]);
      for (const form of [`https://app.radicle.xyz/nodes/${seed}/${id}`, `https://radicle.network/nodes/${seed}/${encodeURIComponent(id)}/`, `nodes/${seed}/${id}`, `https://${seed}/${id.slice(4)}.git`]) {
        expect([form, parseRepoRef(form)]).toEqual([form, { ok: true, ref: { ...expected, host: seed } } as never]);
      }
    }));
  });
  test("folder, file, commit and change links round-trip on every forge", () => {
    fc.assert(fc.property(handle, name, rid, ref, path, sha, (h, r, id, at, parts, commit) => {
      const encoded = parts.map(encodeURIComponent).join("/");
      const whole = parts.join("/");
      expect(parseRepoRef(`https://tangled.org/${h}/${r}/tree/${at}/${encoded}`)).toMatchObject({ ok: true, ref: { ref: at, subpath: whole, file: null } });
      expect(parseRepoRef(`https://tangled.org/${h}/${r}/blob/${at}/${encoded}#L3-9`)).toMatchObject({ ok: true, ref: { ref: at, subpath: "", file: whole, lines: { start: 3, end: 9 } } });
      expect(parseRepoRef(`https://tangled.org/${h}/${r}/commit/${commit}`)).toMatchObject({ ok: true, ref: { ref: commit, pull: null } });
      expect(parseRepoRef(`${id}/tree/${at}/${encoded}`)).toMatchObject({ ok: true, ref: { ref: at, subpath: whole, file: whole, refPath: `${at}/${whole}` } });
      expect(parseRepoRef(`${id}/tree/${commit}/${encoded}#L7`)).toMatchObject({ ok: true, ref: { ref: commit, subpath: "", file: whole, lines: { start: 7, end: 7 } } });
      expect(parseRepoRef(`${id}/commits/${commit}`)).toMatchObject({ ok: true, ref: { ref: commit, refPath: null, pull: null } });
      expect(parseRepoRef(`${id}/patches/${commit}`)).toMatchObject({ ok: true, ref: { ref: null, pull: commit } });
      const links = [`https://github.com/${r}/${r}/blob/${at}/${encoded}#L3`, `https://tangled.org/${h}/${r}/blob/${at}/${encoded}`, `https://app.radicle.xyz/nodes/${h}/${id}/tree/${at}/${encoded}`, `${id}/remotes/${NODE}/tree/${at}/${encoded}#L2`];
      for (const link of links) { const parsed = parseRepoRef(link); if (parsed.ok) leadsBack(parsed.ref); }
    }));
  });
  test("whatever is accepted is safe to put in a request", () => {
    const text = (maxLength: number) => fc.string({ maxLength });
    const start = fc.constantFrom("https://github.com/", "https://tangled.org/", "https://knot.example.net/", "https://app.radicle.xyz/nodes/", "nodes/a.b/rad:", "rad:z", "at://", "git@", "", RID, `https://tangled.org/${CORE}/`, "https://tangled.org/a.b/");
    const anything = fc.oneof(text(60), fc.webUrl(), fc.tuple(start, text(12), text(12), text(20)).map(([begin, a, b, c]) => `${begin}${a}/${b}/${c}`), fc.tuple(start, fc.constantFrom("tree", "blob", "commit", "commits", "pulls", "patches", "remotes"), text(20)).map(([begin, section, rest]) => `${begin}/${section}/${rest}`));
    fc.assert(fc.property(anything, (input) => {
      const parsed = parseRepoRef(input);
      if (!parsed.ok) return expect(parsed.message.length).toBeGreaterThan(0);
      const { forge, owner, repo: named, id, host, ref: at, subpath, file, pull } = parsed.ref;
      if (forge === "github") expect([isGitHubOwner(owner!), isGitHubRepoName(named), id, host]).toEqual([true, true, undefined, undefined]);
      if (forge === "tangled") expect([owner === null ? isDid(id!) && named === id : (isTangledHandle(owner) || isDid(owner)) && isGitHubRepoName(named), host]).toEqual([true, undefined]);
      if (forge === "radicle") expect([owner, isRadicleId(id!), named === id, host === undefined || isPublicHost(host)]).toEqual([null, true, true, true]);
      if (at !== null) expect(isGitRefName(at)).toBe(true);
      if (typeof pull === "string") expect(pull).toMatch(/^[A-Za-z0-9._~-]{1,64}$/);
      for (const place of [subpath, file ?? ""]) expect(place.split("/").some((part) => part === "." || part === "..")).toBe(false);
      leadsBack(parsed.ref);
    }), { numRuns: 3000 });
  });
  test("only servers on the public internet are ever asked", () => {
    for (const host of ["seed.radicle.xyz", "oak.radicle.garden:443", "a-b.example.org", "xn--bcher-kva.example.net"]) expect([host, isPublicHost(host)]).toEqual([host, true]);
    for (const host of ["", "localhost", "localhost:8080", "127.0.0.1", "10.0.0.7:80", "169.254.169.254", "[::1]", "0x7f.1", "2130706433", "router", "nas.local", "db.internal", "home.arpa", "x.lan", "a..b", "-a.com", "a.com:0", "a.com:99999", "a.com:80:80", "a.com/x", "a.com?x", "a@b.com", "a.com.", " a.com"]) {
      expect([host, isPublicHost(host)]).toEqual([host, false]);
    }
  });
  test("gitHubUrl links back to a reference that parses", () => {
    fc.assert(fc.property(owner, name, path, fc.nat(500), fc.nat(50), (o, r, parts, start, span) => {
      const sha = "0123456789abcdef0123456789abcdef01234567";
      const url = gitHubUrl({ owner: o, repo: r }, { sha, path: parts.join("/"), startLine: start + 1, endLine: start + 1 + span });
      expect(parseRepoRef(url)).toMatchObject({ ok: true, ref: { owner: o, repo: r, ref: sha, file: parts.join("/"), lines: { start: start + 1, end: start + 1 + span } } });
    }));
  });
});
