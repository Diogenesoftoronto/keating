/** What to call the thing that an index is about: a repository, or the one folder of it that was read. */
import { tick } from "./story/words.js";
import type { RepoIdentity } from "./types.js";

type Subject = Pick<RepoIdentity, "name" | "subpath">;

/** As part of a sentence. Markdown with code spans only: "keating", "`packages/queue`". */
export const subjectOf = ({ name, subpath }: Subject): string => subpath ? tick(subpath) : name;

/** Where it stands alone, as in a title: "keating", "packages/queue in keating". */
export const titleOfSubject = ({ name, subpath }: Subject): string => subpath ? `${subpath} in ${name}` : name;
