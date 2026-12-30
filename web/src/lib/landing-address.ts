import { hostedNavigationHref } from "./hosted-navigation";

/** What a visitor can paste and have opened. */
export type Opens = "repository" | "paper";

/** A link to GitHub or Tangled, a git address on either, or a Radicle id. A bare `owner/name` is not enough: "TCP/IP" is a topic. */
const REPOSITORY = /^(?:(?:https?|ssh|git):\/\/)?(?:[\w.-]+@)?(?:www\.)?(?:github\.com|tangled\.(?:org|sh))[/:][\w.@:-]+\/\S+$|^rad:(?:\/\/)?z\S+$/i;
/** A page of a site that holds papers, a DOI, or an arXiv number that says it is one. */
const PAPER = /^(?:https?:\/\/)?(?:[\w-]+\.){0,3}(?:arxiv\.org|doi\.org|biorxiv\.org|medrxiv\.org|openreview\.net|aclanthology\.org|ncbi\.nlm\.nih\.gov|europepmc\.org)\/\S+$|^(?:doi:\s*)?10\.\d{4,9}\/\S+$|^arxiv:\s*\d\S+$/i;

/** What was typed, when it is an address, for a field that takes other things as well. */
export function whatOpens(text: string): Opens | undefined {
	const typed = text.trim();
	return REPOSITORY.test(typed) ? "repository" : PAPER.test(typed) ? "paper" : undefined;
}

/** Where a page of the app is for whoever reads the website: on its own host once that is published. */
export const appHref = (path: string): string => hostedNavigationHref(path, window.location.hostname, import.meta.env.KEATING_WEB_BUILD_TARGET === "app");

/** The parsers are loaded once somebody has an address for them. */
export const loadAddressReader = () => import("./address-reader");

/** Leaves for the reader. Resolves to what is wrong with the address when there is nothing to open. */
export async function openAddress(kind: Opens, address: string): Promise<string | undefined> {
	const { readerPath } = await loadAddressReader();
	const found = readerPath(kind, address);
	if ("problem" in found) return found.problem;
	window.location.assign(appHref(found.path));
}
