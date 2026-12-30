import { KeatingGlyph } from "../../../design-system/glyphs";
import type { RepoIdentity, StoryChange, StorySource } from "../../../../../shared/codebase/index.js";
import { streamPath } from "../../../keating/codebase/story";
import { CodeProse } from "../CodeProse";
import { CodeSpans } from "../../lesson/CodeSpans";
import { useDesk } from "../desk";
import { ago, plural } from "../labels";
import { Because, Names, Parts, Quote, useStory } from "./parts";
import { sentence, TRENDS } from "./words";

/** The commit or pull request behind a source, to walk through here. GitHub counts its pull requests; other forges give each an id. */
function changeOf(source: StorySource, forge: RepoIdentity["kind"]): StoryChange | undefined {
	const [, id] = /^(?:pull|commit):(.+)$/.exec(source.id) ?? [];
	return !id ? undefined : source.kind === "commit" ? { commit: id } : source.kind === "pull" ? { pull: forge === "github" ? Number(id) : id } : undefined;
}

/** A line out of the record: walked through here when it is a change, read where it was written otherwise. */
export function Entry({ id }: { id: string }) {
	const { source } = useStory();
	const { now, repo, review } = useDesk();
	const found = source(id);
	if (!found) return null;
	const change = review && changeOf(found, repo.kind);
	const away = !change && found.url;
	const words = <><span><CodeSpans text={found.title} />{away && <KeatingGlyph name="ext" size={11} label="Opens in a new tab" />}</span>{found.date && <small>{ago(found.date, now)}</small>}</>;
	return <li>{change ? <button type="button" onClick={() => review!(change)}>{words}</button> : away ? <a href={away} target="_blank" rel="noreferrer">{words}</a> : <span>{words}</span>}</li>;
}

/** What is being worked on, and which parts are moving or have come to rest. */
export function Now() {
	const { now, navigator: { index }, openModule } = useDesk();
	const { story: { threads, direction, pulse } } = useStory();
	const module = new Map(index.modules.map((entry, position) => [entry.path, pulse.modules[position]]));
	return <>
		{threads.length > 0 && <ul className="cs-threads">{threads.map((thread) => <li key={thread.id} data-open={thread.open || undefined}>
			<h3><CodeSpans text={thread.title} /></h3>
			<p className="cs-when">{thread.open ? <>Going on since {sentence.month(thread.from)}, last change {ago(thread.to, now)}</> : <>Finished {ago(thread.to, now)}</>}</p>
			{thread.reasons.slice(0, 2).map((reason) => <Because key={reason.text} reason={reason} full />)}
			{(thread.people.length > 0 || thread.modules.length > 0) && <p className="cs-who">{thread.people.length > 0 && <Names ids={thread.people} />}{thread.modules.length > 0 && <>{thread.people.length > 0 ? ", in " : "In "}<Parts paths={thread.modules} /></>}.</p>}
			{thread.changes.length > 0 && <details className="cb-more"><summary>{plural(thread.changes.length, "change")}</summary><ul className="cb-links">{thread.changes.map((id) => <Entry key={id} id={id} />)}</ul></details>}
		</li>)}</ul>}
		{direction.parts.length > 0 && <ul className="cs-moving" aria-label="Parts that stand out">{direction.parts.map(({ module: path, trend, text }) => {
			const counts = module.get(path);
			return <li key={path}>
				<button type="button" className="cb-link cs-path" onClick={() => openModule(path)}>{path === "." ? "The top folder" : path}</button>
				{counts?.some(Boolean) ? <svg viewBox={`0 0 ${counts.length} 24`} preserveAspectRatio="none" aria-hidden="true"><path d={streamPath({ counts, from: counts.findIndex(Boolean) }, Math.max(...counts), 24)} /></svg> : <span />}
				<p><b data-trend={trend}>{TRENDS[trend]}.</b> <CodeProse text={text} /></p>
			</li>;
		})}</ul>}
	</>;
}

/** What its makers say comes next, and what people ask them for. */
export function Next() {
	const { story: { direction } } = useStory();
	return <>
		{direction.planned.map((quote) => <Quote key={quote.text} quote={quote} />)}
		{direction.wanted.length > 0 && <div className="cs-list"><h3>What people ask for most</h3><ul className="cb-links">{direction.wanted.map((id) => <Entry key={id} id={id} />)}</ul></div>}
	</>;
}
