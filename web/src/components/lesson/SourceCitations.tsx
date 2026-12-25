import { createContext, useContext } from "react";
import { sourceCitationLabel, sourceCitationUrl, type UiSourceCitation } from "@keating/learner-contracts";
import { KeatingGlyph } from "../../design-system/glyphs";
import "./lesson.css";

/** Opens cited lines beside the lesson. A codebase reader provides it; without one, citations link to the source. */
export const OpenSourceContext = createContext<((citation: UiSourceCitation) => void) | undefined>(undefined);

/** The lines that settle an answer. Show them after it: a path can give the answer away. */
export function SourceCitations({ citations }: { citations?: UiSourceCitation[] }) {
	const open = useContext(OpenSourceContext);
	if (!citations?.length) return null;
	return <ul className="lesson-citations" aria-label="Lines that settle this">
		{citations.map((citation) => {
			const label = sourceCitationLabel(citation);
			const url = open ? undefined : sourceCitationUrl(citation);
			const body = <><KeatingGlyph name="code" size={13} /><span>{label}</span></>;
			return <li key={label}>
				{open ? <button type="button" className="lesson-citation k-bloom" onClick={() => open(citation)}>{body}</button>
					: url ? <a className="lesson-citation k-bloom" href={url} target="_blank" rel="noreferrer">{body}</a>
						: <span className="lesson-citation">{body}</span>}
			</li>;
		})}
	</ul>;
}
