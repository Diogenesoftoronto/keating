import type { ReactNode } from "react";
import { useDesk } from "./desk";

/**
 * A sentence about code: Markdown with code spans only. A span that names a
 * file or a symbol opens it, so an explanation can be followed as it is read.
 */
export function CodeProse({ text, from }: { text: string; from?: { path: string; line: number } }) {
	const { navigator, open } = useDesk();
	return <>{text.split(/(`[^`]+`)/).map((part, index): ReactNode => {
		if (!part.startsWith("`") || part.length < 3) return part;
		const code = part.slice(1, -1);
		const name = code.replace(/\(.*\)$/, "");
		const target = navigator.file(name) ? { path: name } : from && navigator.definition(from.path, name, from.line);
		return target
			? <button type="button" key={index} className="cb-live" onClick={() => open("symbol" in target ? { path: target.path, startLine: target.startLine, endLine: target.endLine } : target)}><code>{code}</code></button>
			: <code key={index}>{code}</code>;
	})}</>;
}
