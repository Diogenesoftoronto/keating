import type { ReactNode } from "react";
import { asShown, type CodebaseStory, type StoryPerson, type StoryQuote, type StoryReason } from "../../../../../shared/codebase/index.js";
import { lookup, type StoryLookup } from "../../../keating/codebase/story";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { Written, WrittenWords } from "../WrittenWords";

/** The story on screen. Only for parts of a page that are shown once there is one. */
export function useStory(): StoryLookup & { story: CodebaseStory } {
	const { story } = useDesk();
	if (!story) throw new Error("useStory must be used where the story has been read.");
	return { story, ...lookup(story) };
}

/** "one, two and three", for anything that can be shown. */
function Listed({ keys, show }: { keys: readonly string[]; show(key: string): ReactNode }) {
	return <>{new Intl.ListFormat(undefined, { type: "conjunction" }).formatToParts([...new Set(keys)]).map((part, index) => part.type === "element" ? <span key={index}>{show(part.value)}</span> : part.value)}</>;
}

export function PersonName({ person }: { person: StoryPerson }) {
	const name = person.url ? <a href={person.url} target="_blank" rel="noreferrer">{person.name}</a> : person.name;
	return <span className="cs-person" title={person.kind === "agent" ? `${person.name} is an AI coding agent` : person.kind === "bot" ? `${person.name} is an automated account` : undefined}>{name}{person.kind === "agent" && <small> (AI)</small>}</span>;
}

/** People by id, in a sentence. */
export function Names({ ids }: { ids: readonly string[] }) {
	const { person } = useStory();
	return <Listed keys={ids.filter((id) => person(id))} show={(id) => <PersonName person={person(id)!} />} />;
}

/** Parts of the code in a sentence, each leading to its place on the map. */
export function Parts({ paths }: { paths: readonly string[] }) {
	const { openModule } = useDesk();
	return <Listed keys={paths} show={(path) => <button type="button" className="cb-link cs-path" onClick={() => openModule(path)}>{path === "." ? "the top folder" : path}</button>} />;
}

/** Words out of the record. A document in the repository opens beside its lines; anything else opens where it was written. */
export function Quote({ quote }: { quote: StoryQuote }) {
	const { source: id, ...words } = quote;
	const { source, person } = useStory();
	const { open, now } = useDesk();
	const from = source(id);
	if (!from) return null;
	const { citation } = from;
	// The heading of a README is the name of the project, which is no help under words about it.
	const title = citation && /(?:^|\/)readme[^/]*$/i.test(citation.path) ? "README" : from.title;
	return <WrittenWords {...words} title={title} url={from.url} date={from.date} by={from.by ? person(from.by)?.name : undefined} now={now} open={citation && (() => open(citation))} />;
}

/**
 * Why something was done. In short it is the words that say so; in full, what
 * Keating reads in them and the words. What nobody wrote down is marked as a guess, always.
 */
export function Because({ reason, full = false }: { reason: StoryReason; full?: boolean }) {
	const [said] = reason.quotes;
	if (!full && said) return <p className="cs-because cs-said"><q><Written text={asShown(said)} /></q></p>;
	return <div className="cs-because">
		<p><CodeProse text={reason.text} /> {reason.basis === "inferred" && <em className="cs-guess" title="Keating found no reason in what was written. This is what the change itself suggests.">Keating’s guess</em>}</p>
		{full && reason.quotes.map((quote) => <Quote key={quote.text} quote={quote} />)}
	</div>;
}
