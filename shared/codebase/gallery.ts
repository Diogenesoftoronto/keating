/** The public repositories Keating has already indexed, and the catalogue that lists them. */
import { isNamedByForge } from "./ref.js";
import { CODEBASE_SCHEMA_VERSION, type LanguageShare, type RepoIdentity } from "./types.js";
import { integer, isCommitId, isTimestamp, languageShare, list, nullable, oneOf, shape, text } from "./validate.js";

/** A repository chosen for the gallery. The rest of its catalogue entry is measured when the gallery is built. */
export interface GalleryPick {
  /** The forge it is on, when that is not GitHub. */
  kind?: "tangled" | "radicle";
  /** The account that holds it; null on Radicle, which has none. */
  owner: string | null;
  name: string;
  /** Its permanent id on Tangled or Radicle, as in `RepoIdentity`. */
  id?: string;
  /** One sentence on why this repository is worth reading. */
  reason: string;
  /** Two to four concepts a learner would recognise, all present in the code at the indexed commit. */
  teaches: string[];
  /** SPDX id. The build refuses to publish a repository whose licence file says otherwise. */
  license: string;
}

export interface GalleryEntry extends GalleryPick {
  /** The repository's own description on its forge. */
  description: string;
  /** The indexed commit. */
  sha: string;
  committedAt: string | null;
  defaultBranch: string;
  /** The four largest languages by lines. */
  languages: LanguageShare[];
  /** Analysed files, and lines in the source and test files among them. */
  files: number;
  lines: number;
  modules: number;
  /** Tour stops and questions in the published snapshot. */
  stops: number;
  questions: number;
}

/** The repository of a pick or an entry, named as the rest of Keating names one. */
export function galleryRepo({ kind, owner, name, id }: GalleryPick): Pick<RepoIdentity, "kind" | "owner" | "name" | "id"> {
  return { kind: kind ?? "github", owner, name, ...(id ? { id } : {}) };
}

/** Where the documents of a repository sit beside the catalogue. An account on GitHub cannot have a dot in its name, so no two forges can meet here. */
export function galleryFolder({ kind, owner, name, id }: GalleryPick): string {
  return kind === "radicle" ? `radicle.network/${id!.slice("rad:".length)}` : kind === "tangled" ? `tangled.org/${owner}/${name}` : `${owner}/${name}`;
}

/** `web/public/codebases/index.json`. Each repository's documents sit beside it, in its `galleryFolder`. */
export interface GalleryCatalogue {
  schemaVersion: typeof CODEBASE_SCHEMA_VERSION;
  /** ISO-8601 time of the build. */
  builtAt: string;
  repositories: GalleryEntry[];
}

const catalogue = shape({
  schemaVersion: (value) => value === CODEBASE_SCHEMA_VERSION,
  builtAt: isTimestamp,
  repositories: list(shape({
    owner: nullable(text(300)), name: text(255),
    description: text(500), reason: text(300), teaches: list(text(60), 4, 2), license: (value) => typeof value === "string" && /^[A-Za-z0-9.+-]{1,64}$/.test(value),
    sha: isCommitId, committedAt: nullable(isTimestamp), defaultBranch: text(255), languages: list(languageShare, 4),
    files: integer(), lines: integer(), modules: integer(), stops: integer(), questions: integer(),
  }, { kind: oneOf(["tangled", "radicle"]), id: text(100) }), 200),
});

export function isGalleryCatalogue(value: unknown): value is GalleryCatalogue {
  if (!catalogue(value)) return false;
  const { repositories } = value as GalleryCatalogue;
  return repositories.every((entry) => isNamedByForge(galleryRepo(entry)))
    && new Set(repositories.map((entry) => entry.id ?? `${entry.owner}/${entry.name}`.toLowerCase())).size === repositories.length;
}
