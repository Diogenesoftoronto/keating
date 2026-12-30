import { useState, type ReactNode } from "react";
import { Button, Sheet } from "../../design-system/kit";
import { useMediaQuery } from "../../hooks/use-media-query";

/** Below this the contents list opens over the page instead of beside it. */
const WIDE = "(min-width: 1100px)";
/** Choosing one of these from the list means the list has done its job. */
const CHOICES = ".cb-rail button, .cb-matches button, [role=treeitem]:not([aria-expanded])";

/** Three columns: what there is, the code, and what is worth saying about it. */
export function Panes({ view, side, sideLabel = "Contents", main, margin }: { view: string; side?: ReactNode; sideLabel?: string; main: ReactNode; margin?: ReactNode }) {
	const wide = useMediaQuery(WIDE);
	const [open, setOpen] = useState(false);
	return <div className="cb-panes" data-view={view} data-margin={margin ? "" : undefined} data-side={side && wide ? "" : undefined}>
		{side && (wide ? <aside className="cb-side">{side}</aside> : <>
			<Button size="sm" className="cb-side-open" glyph="menu" onClick={() => setOpen(true)}>{sideLabel}</Button>
			<Sheet open={open} onClose={() => setOpen(false)} title={sideLabel} className="cb-side-sheet"><div onClick={(event) => { if ((event.target as HTMLElement).closest(CHOICES)) setOpen(false); }}>{open && side}</div></Sheet>
		</>)}
		<main className="cb-main" tabIndex={-1}>{main}</main>
		{margin && <aside className="cb-margin">{margin}</aside>}
	</div>;
}
