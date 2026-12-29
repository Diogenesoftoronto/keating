import { hostedNavigationHref } from "./hosted-navigation";

/** A link to GitHub or Tangled, a git address on either, or a Radicle id. A bare `owner/name` is not enough: "TCP/IP" is a topic. */
const ADDRESS = /^(?:(?:https?|ssh|git):\/\/)?(?:[\w.-]+@)?(?:www\.)?(?:github\.com|tangled\.(?:org|sh))[/:][\w.@:-]+\/\S+$|^rad:(?:\/\/)?z\S+$/i;

/** Whether what was typed is the address of a repository, for a field that takes other things as well. */
export const isRepositoryAddress = (text: string): boolean => ADDRESS.test(text.trim());

/** Where a page of the app is for whoever reads the website: on its own host once that is published. */
export const appHref = (path: string): string => hostedNavigationHref(path, window.location.hostname, import.meta.env.KEATING_WEB_BUILD_TARGET === "app");

/** The parser is loaded once somebody has an address for it. */
export const loadAddressReader = () => import("./repository-address");

/** Leaves for the codebase reader. Resolves to what is wrong with the address when there is nothing to open. */
export async function openRepository(address: string): Promise<string | undefined> {
	const { readerPath } = await loadAddressReader();
	const found = readerPath(address);
	if ("problem" in found) return found.problem;
	window.location.assign(appHref(found.path));
}
