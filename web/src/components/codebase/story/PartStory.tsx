import { useMemo } from "react";
import { heatOf, stretchName } from "../../../keating/codebase/heat";
import { codebaseMap } from "../../../keating/codebase/map";
import { stepName, storyOfPart } from "../../../keating/codebase/story";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { ago, plural } from "../labels";
import { Because, Names, useStory } from "./parts";
import "./story.css";

/** Longer lists open on request. */
const SHOWN = 3;

/** What the history says about one part of the map: what is happening to it, what made it this way, and who knows it. */
export function PartStory({ id }: { id: string }) {
	const { now, openMoment, navigator: { index } } = useDesk();
	const { story } = useStory();
	const { atlas } = codebaseMap(index);
	const { edits, fixes, last, trend, threads, moments, people } = useMemo(() => storyOfPart(atlas, story, id), [atlas, story, id]);
	if (!edits && !trend && !threads.length && !moments.length && !people.length) return null;
	const isFile = atlas.nodes.get(id)!.kind === "file";
	const heat = isFile ? undefined : heatOf(atlas, story);
	const lately = heat?.edits(id, heat.steps - 1);
	const turns = moments.map((moment) => <li key={moment.id}><button type="button" onClick={() => openMoment?.(moment.id)}><span><CodeSpans text={moment.title} /></span><small>{ago(moment.date, now)}</small></button></li>);
	return <>
		{(edits > 0 || trend || threads.length > 0 || people.length > 0) && <section><h4>{isFile ? "How it changed" : "What is changing"}</h4>
			{trend && <p><CodeProse text={trend.text} /></p>}
			{edits > 0 && (isFile
				? <p className="cb-faint">{plural(edits, "commit")} changed it{fixes > 0 && <>, {fixes.toLocaleString()} of them to mend something</>}. The last was in {stepName(story.pulse, last)}.</p>
				: <p className="cb-faint" title="An edit is one file changed by one commit">{lately ? plural(lately, "edit") : "No edits"} in {stretchName(heat!, story, heat!.steps - 1)}.{fixes > 0 && <> Of {plural(edits, "edit")} in all, {fixes.toLocaleString()} mended something.</>}</p>)}
			{threads.map((thread) => <div key={thread.id} className="cs-going"><h5><CodeSpans text={thread.title} /></h5>{thread.reasons[0] && <Because reason={thread.reasons[0]} />}</div>)}
			{people.length > 0 && <p className="cs-who">Known by <Names ids={people.map((person) => person.id)} />.</p>}
		</section>}
		{turns.length > 0 && <section><h4>What made it this way <span>{turns.length}</span></h4><ul className="cb-links">{turns.slice(0, SHOWN)}</ul>
			{turns.length > SHOWN && <details className="cb-more"><summary>{turns.length - SHOWN} more</summary><ul className="cb-links">{turns.slice(SHOWN)}</ul></details>}</section>}
	</>;
}

/** The parts of the repository that stand out, and what is happening to each. */
export function StandingOut() {
	const { openModule } = useDesk();
	const { story: { direction: { parts } } } = useStory();
	if (!parts.length) return null;
	return <section><h4>What stands out</h4><ul className="cb-links">{parts.map(({ module, text }) => <li key={module}><button type="button" onClick={() => openModule(module)}><span>{module === "." ? "The top folder" : module}</span><small><CodeSpans text={text} /></small></button></li>)}</ul></section>;
}
