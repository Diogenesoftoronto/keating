/** The public repositories Keating has already indexed, and the catalogue that lists them. */
import { isGitHubOwner, isGitHubRepoName } from "./ref.js";
import { CODEBASE_SCHEMA_VERSION, type LanguageShare } from "./types.js";
import { integer, isCommitId, isTimestamp, languageShare, list, nullable, shape, text } from "./validate.js";

/** A repository chosen for the gallery. The rest of its catalogue entry is measured when the gallery is built. */
export interface GalleryPick {
  owner: string;
  name: string;
  /** One sentence on why this repository is worth reading. */
  reason: string;
  /** Two to four concepts a learner would recognise, all present in the code at the indexed commit. */
  teaches: string[];
  /** SPDX id. The build refuses to publish a repository whose licence file says otherwise. */
  license: string;
}

export interface GalleryEntry extends GalleryPick {
  /** The repository's own description on GitHub. */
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

/** `web/public/codebases/index.json`. Each repository's documents sit beside it under `<owner>/<name>/`. */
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
    owner: (value) => typeof value === "string" && isGitHubOwner(value),
    name: (value) => typeof value === "string" && isGitHubRepoName(value),
    description: text(500), reason: text(300), teaches: list(text(60), 4, 2), license: (value) => typeof value === "string" && /^[A-Za-z0-9.+-]{1,64}$/.test(value),
    sha: isCommitId, committedAt: nullable(isTimestamp), defaultBranch: text(255), languages: list(languageShare, 4),
    files: integer(), lines: integer(), modules: integer(), stops: integer(), questions: integer(),
  }), 200),
});

export function isGalleryCatalogue(value: unknown): value is GalleryCatalogue {
  if (!catalogue(value)) return false;
  const { repositories } = value as GalleryCatalogue;
  return new Set(repositories.map((entry) => `${entry.owner}/${entry.name}`.toLowerCase())).size === repositories.length;
}
