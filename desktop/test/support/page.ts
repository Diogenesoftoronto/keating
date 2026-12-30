/**
 * The page that an app without a browser of its own puts around one that a tutor wrote. Its source is in
 * `desktop/contract/page`, and beside it what is made of the source: `made.html`, one whole file, and `policies.json`,
 * what each page may load.
 *
 * Two marks are left in `made.html`: `{{policy}}`, and `{{page}}` for what the tutor wrote, as JSON without a `<`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { INTERACTIVE_PAGE_LIBRARIES, interactivePageCsp, type InteractiveLibraryId } from "../../../web/src/keating/interactive-page/index.js";
import { contractDirectory } from "./contract.js";

const directory = join(contractDirectory, "page");
export const madePath = join(directory, "made.html");
export const policiesPath = join(directory, "policies.json");

/** Puts the texts in place of their marks. Each is taken as it is, whatever is in it. */
export const fill = (page: string, texts: Record<string, string>): string => page.replace(/\{\{(\w+)\}\}/g, (mark, name) => texts[name] ?? mark);

/** As in the web app, but the frame of a page takes only a document that was made in the browser. */
const policy = (libraries: InteractiveLibraryId[]): string => interactivePageCsp(libraries).replace("frame-src 'none'", "frame-src blob:");

/** By the libraries of a page, in the order of the alphabet. An animation has the one that hyperframes-bridge.ts gives it. */
export function writePolicies(): string {
  const names = (Object.keys(INTERACTIVE_PAGE_LIBRARIES) as InteractiveLibraryId[]).sort();
  const sets = names.reduce<InteractiveLibraryId[][]>((sets, name) => [...sets, ...sets.map((set) => [...set, name])], [[]]);
  const policies = Object.fromEntries(sets.map((set) => [set.join(" "), policy(set)]));
  policies.animation = policy([]).replace("script-src 'unsafe-inline'", "script-src 'unsafe-inline' https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js");
  return `${JSON.stringify(policies, null, 2)}\n`;
}

/** Every bundler writes the same script a little differently, so `made.html` says which source it was made from. */
export async function makePage(): Promise<string> {
  const source = readFileSync(join(directory, "page.html"), "utf8");
  const built = await Bun.build({ entrypoints: [join(directory, "page.ts")], target: "browser", metafile: true });
  if (!built.success) throw new AggregateError(built.logs, "The page did not build.");
  const hash = createHash("sha256").update(source);
  // The bundler names files from the folder it runs in. Whole paths have the same order wherever that is.
  for (const file of Object.keys(built.metafile!.inputs).map((name) => resolve(name)).sort()) hash.update(readFileSync(file));
  const script = (await built.outputs[0]!.text()).replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--");
  return fill(source, { script: `// Made by desktop/scripts/record-page.ts from the source ${hash.digest("hex")}\n${script}` });
}

export const sourceOf = (page: string): string | undefined => page.match(/from the source ([0-9a-f]{64})/)?.[1];
