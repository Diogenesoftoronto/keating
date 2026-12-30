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
  /** SPDX id, or a choice of them: `Apache-2.0 OR MIT`. The build refuses to publish a repository whose licence file says otherwise. */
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
  /** Units of its course, those that its story brings among them, and questions about its code. */
  units: number;
  questions: number;
}

/**
 * What the gallery is built from. Every licence here was read in the repository's
 * own licence file, and every concept was found in its code.
 */
export const GALLERY_PICKS: readonly GalleryPick[] = [
  {
    owner: "karpathy", name: "micrograd", license: "MIT",
    reason: "Backpropagation in about a hundred lines of Python, with a small neural network library on top.",
    teaches: ["Automatic differentiation", "Operator overloading", "Neural networks"],
  },
  {
    owner: "antirez", name: "kilo", license: "BSD-2-Clause",
    reason: "A whole text editor in one C file, with no library between it and the terminal.",
    teaches: ["Terminal raw mode", "Escape sequences", "Syntax highlighting"],
  },
  {
    owner: "sindresorhus", name: "ky", license: "MIT",
    reason: "Shows what it takes to put a kinder interface on something the browser already does.",
    teaches: ["Wrapping a platform API", "Retries and timeouts", "Hooks"],
  },
  {
    kind: "tangled", id: "did:plc:fpp3tb3sxtikwyfxt3pi7gdl", owner: "bomb.sh", name: "args", license: "MIT",
    reason: "One function turns a command line into an object, and the types know its shape beforehand.",
    teaches: ["Parsing command-line flags", "Turning text into values", "Programming with types"],
  },
  {
    kind: "tangled", id: "did:plc:d6yl2ckcddohm5vawjrz6n6a", owner: "tangled.org", name: "sdk-ts", license: "MIT",
    reason: "A client for a web service whose calls hand back their failures, so the types list what can go wrong.",
    teaches: ["Errors as values", "Branded types", "Retrying politely"],
  },
  {
    kind: "tangled", id: "did:plc:5b2kxhfjohcb5h53sil4deie", owner: "permadeath.com", name: "gnome-shell-extension-tangled-reviewer", license: "MIT",
    reason: "The part that decides never touches the network: it takes a message and answers with what to do next.",
    teaches: ["State machines", "Keeping side effects apart", "Messages between processes"],
  },
  {
    kind: "radicle", id: "rad:z3wj3YmZmrYJkLY9GwgdpiMD7YUQ", owner: null, name: "koan", license: "MIT",
    reason: "A small language you can follow all the way, from the text of a program to its answer.",
    teaches: ["Lexing", "Operator precedence", "Walking a syntax tree"],
  },
  {
    kind: "radicle", id: "rad:zwTxygwuz5LDGBq255RA2CbNGrz8", owner: null, name: "radicle-ci-broker", license: "Apache-2.0 OR MIT",
    reason: "Turns events in a repository into runs of a program, and notes the reason for each decision.",
    teaches: ["Filtering events", "Job queues", "Running programs with a time limit"],
  },
  {
    kind: "radicle", id: "rad:z39WbeupErKS8TwbDS5yU8eZSa3C", owner: null, name: "unsynn", license: "Apache-2.0 OR MIT",
    reason: "Large parsers are made by putting small ones together, and a failed attempt leaves no trace.",
    teaches: ["Parser combinators", "Backtracking", "Generic types"],
  },
];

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
    description: text(500), reason: text(300), teaches: list(text(60), 4, 2), license: (value) => typeof value === "string" && value.length <= 64 && /^[A-Za-z0-9.+-]+(?: OR [A-Za-z0-9.+-]+)*$/.test(value),
    sha: isCommitId, committedAt: nullable(isTimestamp), defaultBranch: text(255), languages: list(languageShare, 4),
    files: integer(), lines: integer(), modules: integer(), units: integer(), questions: integer(),
  }, { kind: oneOf(["tangled", "radicle"]), id: text(100) }), 200),
});

export function isGalleryCatalogue(value: unknown): value is GalleryCatalogue {
  if (!catalogue(value)) return false;
  const { repositories } = value as GalleryCatalogue;
  return repositories.every((entry) => isNamedByForge(galleryRepo(entry)))
    && new Set(repositories.map((entry) => entry.id ?? `${entry.owner}/${entry.name}`.toLowerCase())).size === repositories.length;
}
