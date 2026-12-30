/**
 * A Radicle repository pinned to one commit. Radicle has no central server: a
 * repository is known by its id, and any number of public seeds hold copies of
 * it, each perhaps a little behind the others. The seed named in a link is asked
 * first, then the well-known ones, over the same HTTP API that Radicle's own web
 * client reads.
 */
import { readArchive } from "./archive.js";
import { changeCommits, changedFiles, type SentCommit } from "./forge-diff.js";
import { encodePath, isObject, isoTime, readBytes, textOf, type FetchLike, type Json } from "./http.js";
import { cleanWords } from "./plain.js";
import { createSeeds, nameOf, parseCommit, type SeedProject } from "./radicle-seeds.js";
import { isCommitName, isGitRefName, isPublicHost, isRadicleId, radicleUrl } from "./ref.js";
import { atMost, commitId, createArchiveSource, FILES_AT_ONCE, isMissing, notUnderstood, type Server } from "./servers.js";
import { isSafeRepoPath, RepoSourceError, type RepoChange, type RepoDescription, type RepoDiffFile, type RepoSource } from "./source.js";
import { plainLine } from "./story/text.js";

/** Which repository to open. The `ref` of a successful `parseRepoRef` fits as it is. */
export interface RadicleTarget {
  /** The repository's id: `rad:z…`. */
  repo: string;
  /** A seed to ask first: the one in the link, or the one that answered last time. */
  host?: string;
  /** Branch, tag or full commit id; omitted or null for the default branch. */
  ref?: string | null;
  /** Limit the source to one directory. */
  subpath?: string;
  /** `RepoRef.file`. A Radicle link does not say whether a path is a folder or a file; when this equals `subpath`, the source finds out. */
  file?: string | null;
  /** `RepoRef.refPath`: lets a branch name containing slashes be told apart from the path after it. */
  refPath?: string | null;
}

export interface RadicleSourceOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
}

const STATES: Readonly<Record<string, RepoChange["state"]>> = { open: "open", draft: "open", archived: "closed", merged: "merged" };
const STATUSES: Readonly<Record<string, RepoDiffFile["status"]>> = { added: "added", copied: "added", deleted: "removed", modified: "modified", moved: "renamed" };
const SIGNS: Readonly<Record<string, string>> = { addition: "+", deletion: "-", context: " " };

/** A line of a diff: text, or its bytes when they are not UTF-8. */
function lineText(value: unknown): string {
  if (typeof value === "string") return value;
  return Array.isArray(value) ? new TextDecoder().decode(Uint8Array.from(value.map(Number))) : "";
}

/** The patch of one file. A seed sends its hunks as lists of lines, each with its own newline when it has one. */
function patchText(hunks: unknown): string {
  return (Array.isArray(hunks) ? hunks : []).filter(isObject).flatMap(({ header, lines }) => [
    lineText(header).replace(/\n$/, ""),
    ...(Array.isArray(lines) ? lines : []).filter(isObject).flatMap(({ type, line }) => {
      const sign = typeof type === "string" && Object.hasOwn(SIGNS, type) ? SIGNS[type]! : null;
      const text = lineText(line);
      return sign === null ? [] : text.endsWith("\n") ? [sign + text.slice(0, -1)] : [sign + text, "\\ No newline at end of file"];
    }),
  ]).join("\n");
}

/** Every file in a comparison that a seed sent. */
export function filesIn(value: unknown, seed: Server): RepoDiffFile[] {
  if (!isObject(value) || !Array.isArray(value.files)) throw notUnderstood("a comparison", seed);
  return value.files.filter(isObject).flatMap((file): RepoDiffFile[] => {
    const status = typeof file.status === "string" && Object.hasOwn(STATUSES, file.status) ? STATUSES[file.status]! : null;
    const path = file.path ?? file.newPath;
    if (!status || typeof path !== "string") return [];
    const diff = isObject(file.diff) ? file.diff : {};
    const { additions, deletions } = isObject(diff.stats) ? diff.stats : {} as Json;
    return [{
      path, ...(typeof file.oldPath === "string" ? { previousPath: file.oldPath } : {}), status,
      additions: Number(additions) || 0, deletions: Number(deletions) || 0, patch: patchText(diff.hunks),
    }];
  });
}

function parseDiff(value: unknown, subpath: string, seed: Server) {
  const changed = changedFiles(filesIn(value, seed), subpath);
  return (value as Json).truncated === true ? { ...changed, incomplete: true as const } : changed;
}

/**
 * Open a Radicle repository. Nothing is requested until the first method call,
 * and the commit found then is the one every later call reads, from whichever
 * seed has it.
 */
export function createRadicleSource(target: RadicleTarget, options: RadicleSourceOptions = {}): RepoSource {
  const { repo: id, host, ref: wantedRef = null, refPath = null, file = null } = target;
  const wantedSubpath = (target.subpath ?? "").replace(/^\/+|\/+$/g, "");
  if (!isRadicleId(id) || (host !== undefined && !isPublicHost(host)) || (wantedRef !== null && !isGitRefName(wantedRef)) || (wantedSubpath !== "" && !isSafeRepoPath(wantedSubpath))) {
    throw new TypeError("createRadicleSource needs a valid repository id, seed, ref and subpath; parseRepoRef checks them.");
  }
  const seeds = createSeeds(id, host, options.fetch);
  const { ask, certain, get, json, project } = seeds;
  const oneOfFew = atMost(FILES_AT_ONCE);

  /** Everything with a name in a repository, or in one contributor's copy of it, and the commit each stands for. */
  const names = async (seed: Server, { branches, tags }: SeedProject, node: string | null, signal?: AbortSignal): Promise<Map<string, string>> => {
    const known = new Map<string, string>();
    const add = (name: string, sha: unknown) => { const commit = commitId(sha); if (commit) known.set(name, commit); };
    if (node) {
      // A seed answers with an error of its own when it does not know the contributor.
      const reply = await json(seed, `/remotes/${node}`, "ref", `${seed.who} has nothing from that contributor to ${seeds.name}.`, signal)
        .catch((error: unknown) => { if (error instanceof RepoSourceError && error.detail.code === "network" && error.detail.status !== null) throw new RepoSourceError({ code: "not_found", what: "ref" }, `${seed.who} has nothing from that contributor to ${seeds.name}.`); throw error; });
      for (const [name, sha] of Object.entries(isObject(reply) && isObject(reply.heads) ? reply.heads : {})) add(`refs/namespaces/${node}/refs/heads/${name}`, sha);
      return known;
    }
    for (const [name, sha] of Object.entries(branches)) { add(name, sha); add(name.replace(/^refs\/heads\//, ""), sha); }
    for (const [name, tag] of Object.entries(tags)) { add(name, isObject(tag) ? tag.commit : null); if (!known.has(name.replace(/^refs\/tags\//, ""))) add(name.replace(/^refs\/tags\//, ""), isObject(tag) ? tag.commit : null); }
    return known;
  };

  /** The commit a link names, with what is left of its path. */
  const resolve = async (seed: Server, about: SeedProject, signal?: AbortSignal): Promise<{ sha: string; ref: string | null; subpath: string; file: string | null }> => {
    const asked = { ref: wantedRef, subpath: wantedSubpath, file };
    if (wantedRef === null) return { sha: about.head, ...asked };
    const whole = commitId(wantedRef.toLowerCase());
    if (whole) return { sha: whole, ...asked };
    const node = /^refs\/namespaces\/([^/]+)\//.exec(wantedRef)?.[1] ?? null;
    const known = await names(seed, about, node, signal);
    // A contributor's own default branch goes by the same name as the repository's.
    const named = node && wantedRef.endsWith("/HEAD") ? `refs/namespaces/${node}/refs/heads/${about.defaultBranch ?? "main"}` : wantedRef;
    const exact = known.get(named);
    if (exact) return { sha: exact, ...asked };
    const longer = refPath ? [...known.keys()].filter((name) => refPath === name || refPath.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0] : undefined;
    if (longer) {
      const rest = refPath!.slice(longer.length + 1);
      return { sha: known.get(longer)!, ref: longer, subpath: wantedSubpath ? rest : "", file: file === null ? null : rest || null };
    }
    throw new RepoSourceError({ code: "not_found", what: "ref" }, isCommitName(wantedRef)
      ? `Radicle needs the whole id of a commit, and ${wantedRef} is only the start of one.`
      : `${seeds.name} has nothing named ${wantedRef.replace(/^refs\/namespaces\/[^/]+\/(?:refs\/heads\/)?/, "")}.`);
  };

  const readPatch = async (seed: Server, patch: string, signal?: AbortSignal): Promise<RepoChange> => {
    const said = `${seeds.name} has no patch ${patch.slice(0, 7)}.`;
    const reply = await json(seed, `/patches/${patch}`, "ref", said, signal);
    if (!isObject(reply)) throw notUnderstood("a patch", seed);
    const { title, author, state, merges, revisions } = reply;
    const sent = (Array.isArray(revisions) ? revisions : []).filter(isObject);
    const merge = (Array.isArray(merges) ? merges : []).filter(isObject)[0];
    const merged = merge ? sent.findIndex((revision) => revision.id === merge.revision) : -1;
    // Radicle's own tool can add a last revision after a merge that compares the merged commit with itself.
    let number = merged < 0 ? sent.length : merged + 1;
    while (number > 1 && sent[number - 1]!.base === sent[number - 1]!.oid) number -= 1;
    const [first, shown] = [sent[0], sent[number - 1]];
    const from = commitId(shown?.base);
    const to = commitId(shown?.oid);
    const status = isObject(state) && typeof state.status === "string" && Object.hasOwn(STATES, state.status) ? STATES[state.status]! : null;
    if (!first || !shown || !from || !to || !status) throw notUnderstood("a patch", seed);
    const comparison = await json(seed, `/diff/${from}/${to}`, "ref", `${seeds.name} no longer has the commits of this patch.`, signal);
    const { diff, commits } = isObject(comparison) ? comparison : {} as Json;
    const sentCommits = (Array.isArray(commits) ? commits : []).filter((commit) => isObject(commit) && commitId(commit.id)).map((commit) => parseCommit(commit, seed).sent);
    const [by, sentBy] = [nameOf(author), nameOf(shown.author)];
    return {
      kind: "pull", number: patch, title: plainLine(textOf(title) ?? "") || `Patch ${patch.slice(0, 7)}`, body: textOf(cleanWords(textOf(first.description) ?? "")), author: by,
      date: isoTime(merge?.timestamp) ?? isoTime(first.timestamp), url: radicleUrl(id, seed.host, { pull: patch }), state: status, from, to,
      ...parseDiff(diff, wantedSubpath, seed), ...commitsOf(seed, sentCommits),
      ...(sent.length > 1 ? { revision: { number, of: sent.length, author: sentBy === by ? null : sentBy } } : {}),
    };
  };

  const commitsOf = (seed: Server, sent: readonly SentCommit[]) => changeCommits(sent, (commit) => radicleUrl(id, seed.host, { commit }));

  const readCommit = async (seed: Server, commit: string, signal?: AbortSignal): Promise<RepoChange> => {
    const reply = await json(seed, `/commits/${commit}`, "ref", `${seeds.name} has no commit ${commit.slice(0, 7)}.`, signal);
    const { sha, subject, body, author, date, sent } = parseCommit(isObject(reply) ? reply.commit : null, seed);
    return {
      kind: "commit", number: null, title: subject, body, author, date, url: radicleUrl(id, seed.host, { commit: sha }), state: null,
      from: sent.parents[0] ?? null, to: sha, ...parseDiff((reply as Json).diff, wantedSubpath, seed), ...commitsOf(seed, [sent]),
    };
  };

  return createArchiveSource({
    sha: commitId(wantedRef),
    subpath: wantedSubpath,
    describe: (signal) => ask(async (seed): Promise<RepoDescription> => {
      const about = await project(seed, signal);
      const { sha, ref, subpath, file: linked } = await resolve(seed, about, signal);
      const [[commit], isFolder] = await Promise.all([
        seeds.log(seed, sha, 1, 0, signal),
        !subpath || linked !== subpath || json(seed, `/tree/${sha}/${encodePath(subpath)}`, "path", "", signal).then(() => true, (error: unknown) => { if (isMissing(error, "path")) return false; throw error; }),
      ]);
      const { name, description, defaultBranch } = about;
      return { kind: "radicle", id, owner: null, name, sha, subpath: isFolder ? subpath : "", committedAt: commit!.date, ref, defaultBranch, description, homepage: null, license: null, host: seed.host };
    }, signal),
    archive: (sha, subpath, signal) => ask(async (seed) => {
      const response = await certain(seed, get(seed, `/raw/${id}/${sha}.tar.gz?prefix=false`, "ref", `${seeds.name} has no commit ${sha.slice(0, 7)}.`, signal), signal);
      return readArchive(response, { ...seed, subpath, signal });
    }, signal),
    file: (sha, path, signal) => oneOfFew(() => ask(async (seed) => {
      const response = await certain(seed, get(seed, `/raw/${id}/${sha}/${encodePath(path)}`, "path", `${seeds.name} has no file ${path} at this commit.`, signal), signal);
      return readBytes(response, { ...seed, signal });
    }, signal)),
    // Seeds cannot limit the history to one folder.
    async listCommits(sha, _, limit, signal) {
      return (await ask((seed) => certain(seed, seeds.log(seed, sha, limit, 0, signal), signal), signal)).map(({ body, sent, ...commit }) => commit);
    },
    async readChange(change, signal) {
      const wanted = String("commit" in change ? change.commit : change.pull).toLowerCase();
      if (!commitId(wanted)) {
        throw new RepoSourceError({ code: "not_found", what: "ref" }, isCommitName(wanted) ? `Radicle needs the whole id, and ${wanted} is only the start of one. Copy the link from the page of the ${"commit" in change ? "commit" : "patch"}.` : "That is not a commit or a patch on Radicle.");
      }
      return ask(async (seed) => {
        await project(seed, signal);
        return "commit" in change ? readCommit(seed, wanted, signal) : readPatch(seed, wanted, signal);
      }, signal);
    },
  });
}
