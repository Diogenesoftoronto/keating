import type { ImpactActivity } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { useDesk } from "../desk";
import { CodeSpans } from "../../lesson/CodeSpans";

export interface ImpactBoardProps {
	activity: ImpactActivity;
	/** Paths the learner has ticked. */
	paths: readonly string[];
	onPaths(paths: string[]): void;
	/** Says of each file whether it uses the name, and where. */
	checked: boolean;
}

/** Files to judge by what they are for: which of them would a change reach? */
export function ImpactBoard({ activity, paths, onPaths, checked }: ImpactBoardProps) {
	const { open } = useDesk();
	return <ul className="cc-files" role="group" aria-label="Files to choose from">{activity.candidates.map(({ path, about, use }) => {
		const picked = paths.includes(path);
		const slash = path.lastIndexOf("/") + 1;
		const result = !checked ? undefined : picked === Boolean(use) ? use ? "right" : "left" : "wrong";
		return <li key={path} data-result={result}>
			<label>
				{checked ? <span className="cc-mark">{result !== "left" && <KeatingGlyph name={result === "right" ? "check" : "x"} size={13} label={result === "right" ? "Right" : "Not right"} />}</span>
					: <input type="checkbox" checked={picked} onChange={() => onPaths(picked ? paths.filter((one) => one !== path) : [...paths, path])} />}
				<span><code><span>{path.slice(0, slash)}</span><b>{path.slice(slash)}</b></code>{about && <small><CodeSpans text={about} /></small>}
					{checked && result === "wrong" && <em>{use ? "You left this one out." : "You chose this one, and it does not."}</em>}</span>
			</label>
			{checked && use && <button type="button" className="cb-link" onClick={() => open({ path, startLine: use.startLine, endLine: use.endLine })}>line {use.startLine}</button>}
		</li>;
	})}</ul>;
}
