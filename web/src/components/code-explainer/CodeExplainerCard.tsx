import { useMemo } from "react";
import { LessonFrame } from "../lesson/LessonFrame";
import { StoredCodeExplainer } from "./CodeExplainerPlayer";

function titleOf(source: string): string | undefined {
	try {
		const { title } = JSON.parse(source) as { title?: unknown };
		return typeof title === "string" ? title : undefined;
	} catch {
		return undefined;
	}
}

/** A film in a conversation, from the JSON its tool call left there. */
export function CodeExplainerCard({ source }: { source: string }) {
	const title = useMemo(() => titleOf(source), [source]);
	return <LessonFrame glyph="play" title={title} kind="Film" className="cx-card"><StoredCodeExplainer source={source} /></LessonFrame>;
}
