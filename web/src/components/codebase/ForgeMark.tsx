import { FORGES, isForge, type ForgeKind, type LocatedRepo } from "../../../../shared/codebase/index.js";
import { KeatingGlyph, type GlyphName } from "../../design-system/glyphs";
import { sourceUrl } from "../../keating/codebase/address";
import type { CodeRange } from "./code-text";

const MARKS: Record<ForgeKind, GlyphName> = { github: "cat", tangled: "sheep", radicle: "sprout" };

/** The forge a repository is on, by its mark and its name. Nothing for one that is on none. */
export function ForgeMark({ kind }: { kind: LocatedRepo["kind"] }) {
	return isForge(kind) ? <span className="cb-forge"><KeatingGlyph name={MARKS[kind]} size={12} /> {FORGES[kind].name}</span> : null;
}

/** The way to the same lines on the repository's own forge. */
export function OpenOnForge({ repo, at }: { repo: LocatedRepo; at: { path: string } & Partial<CodeRange> }) {
	const href = sourceUrl(repo, at);
	if (!href || !isForge(repo.kind)) return null;
	const label = `Open these lines on ${FORGES[repo.kind].name}`;
	return <a className="k-icon k-sm k-bloom" href={href} target="_blank" rel="noreferrer" aria-label={label} title={label}><KeatingGlyph name="ext" /></a>;
}
