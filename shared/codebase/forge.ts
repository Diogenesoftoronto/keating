/**
 * The forges Keating reads, and the one place that knows how they differ. To add
 * another: a kind in `types.ts`, its links in `ref.ts`, a `RepoSource` for it, and
 * a case in each function here.
 */
import { createGitHubSource } from "./github.js";
import type { FetchLike } from "./http.js";
import { createRadicleSource } from "./radicle.js";
import { RADICLE_SEEDS } from "./radicle-seeds.js";
import { gitHubUrl, radicleUrl, tangledUrl, type RepoPlace, type RepoRef } from "./ref.js";
import type { RepoChange, RepoChangeRequest, RepoSource } from "./source.js";
import { createTangledSource } from "./tangled.js";
import { FORGE_KINDS, type ForgeKind, type RepoIdentity } from "./types.js";

/** How a forge is spoken of. Words that depend on the forge belong here, so that no screen or command has to ask which one it is. */
export interface Forge {
  name: string;
  /** What people there call a proposed change, and several of them. */
  change: "pull request" | "patch";
  changes: "pull requests" | "patches";
  /** How to ask for one change, as an instruction. */
  askForChange: string;
  /** Where its list of recent commits comes from, and what a reader should know about it. */
  history: string;
  /** What they call one of the many servers that hold repositories; null where there is one. */
  server: "knot" | "seed" | null;
}

export const FORGES: Readonly<Record<ForgeKind, Forge>> = {
  github: {
    name: "GitHub", change: "pull request", changes: "pull requests", server: null,
    askForChange: "Paste a GitHub link, a pull request number or a commit id.",
    history: "The list comes from GitHub, which allows sixty questions an hour from one network.",
  },
  tangled: {
    name: "Tangled", change: "pull request", changes: "pull requests", server: "knot",
    askForChange: "Paste a Tangled link, a pull request number or a commit id.",
    history: "The list comes from Tangled.",
  },
  radicle: {
    name: "Radicle", change: "patch", changes: "patches", server: "seed",
    askForChange: "Paste a Radicle link, or the whole id of a patch.",
    history: "The list comes from a Radicle seed, and is always of the whole repository.",
  },
};

export function isForge(kind: RepoIdentity["kind"]): kind is ForgeKind {
  return (FORGE_KINDS as readonly string[]).includes(kind);
}

/** Which repository to open and at which commit. The `ref` of a successful `parseRepoRef` fits as it is. */
export type RepoTarget = Pick<RepoRef, "forge" | "owner" | "repo" | "id" | "host"> & Partial<Pick<RepoRef, "ref" | "subpath" | "file" | "refPath">>;

/** A stored repository and, on Radicle, a seed that is known to hold it. */
export type LocatedRepo = RepoIdentity & { host?: string };

export interface RepoSourceOptions {
  /** Defaults to the runtime's own `fetch`. */
  fetch?: FetchLike;
  /** A GitHub token, which raises GitHub's limit. Sent to GitHub's API and nowhere else. */
  token?: string;
}

/** Opens a repository on whichever forge it is on. Nothing is requested until the first method call. */
export function createRepoSource(target: RepoTarget, { fetch, token }: RepoSourceOptions = {}): RepoSource {
  const { forge, owner, ...rest } = target;
  switch (forge) {
    case "tangled": return createTangledSource({ owner, ...rest }, { fetch });
    case "radicle": return createRadicleSource(rest, { fetch });
    case "github":
      if (owner === null) throw new TypeError("A GitHub repository needs an owner.");
      return createGitHubSource({ owner, ...rest }, { fetch, token });
  }
}

/** The target that opens a stored repository again: the same commit and folder, unless told otherwise. Null for one that is on no forge. */
export function targetOf(repo: Pick<LocatedRepo, "kind" | "owner" | "name" | "id" | "host"> & Partial<LocatedRepo>, at: Partial<Pick<RepoTarget, "ref" | "subpath">> = {}): RepoTarget | null {
  const { kind, owner, name, id, sha = null, subpath = "", host } = repo;
  if (!isForge(kind)) return null;
  // Radicle knows a repository by its id alone.
  return { forge: kind, owner, repo: kind === "radicle" ? id! : name, ...(id ? { id } : {}), ...(host ? { host } : {}), ref: sha, subpath, ...at };
}

/** The address of a repository on its own forge, or of a place in it; undefined for one that is on no forge. */
export function forgeLink(repo: Pick<LocatedRepo, "kind" | "owner" | "name" | "id" | "host">, at?: RepoPlace): string | undefined {
  if (repo.kind === "github") return repo.owner === null ? undefined : gitHubUrl({ owner: repo.owner, repo: repo.name }, at);
  if (repo.id === undefined) return undefined;
  if (repo.kind === "tangled") return tangledUrl(repo.id, at);
  return repo.kind === "radicle" ? radicleUrl(repo.id, repo.host ?? RADICLE_SEEDS[0], at) : undefined;
}

/** What to call a change in a sentence: "pull request #12", "patch 2f43a4a", "commit a9b07aa". */
export function changeName(forge: RepoIdentity["kind"], change: RepoChangeRequest | RepoChange): string {
  const [pull, commit] = "kind" in change ? [change.number, change.to] : "pull" in change ? [change.pull, null] : [null, change.commit];
  if (pull === null) return `commit ${commit!.slice(0, 7)}`;
  const word = isForge(forge) ? FORGES[forge].change : "pull request";
  // Numbers are written with a sign; ids, which are long, by their first digits.
  return /^\d{1,9}$/.test(String(pull)) ? `${word} #${pull}` : `${word} ${String(pull).slice(0, 7)}`;
}
