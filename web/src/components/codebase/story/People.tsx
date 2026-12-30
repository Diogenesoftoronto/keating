import type { StoryPerson } from "../../../../../shared/codebase/index.js";
import { peopleAround, rolesOf, unplaced } from "../../../keating/codebase/story";
import { useDesk } from "../desk";
import { ago } from "../labels";
import { Names, Parts, PersonName, useStory } from "./parts";
import { sentence } from "./words";

function Person({ person, isEarlier }: { person: StoryPerson; isEarlier?: boolean }) {
	const { now } = useDesk();
	const { story } = useStory();
	const { coverage } = story;
	const roles = new Intl.ListFormat(undefined, { type: "conjunction" }).format(rolesOf(story, person));
	return <li>
		<p><b><PersonName person={person} /></b>{roles && ` ${roles}`}.{person.areas.length > 0 && <> {isEarlier ? "Worked on" : "Knows"} <Parts paths={person.areas} />.</>}</p>
		{person.since && <small>{coverage.complete ? "Here since" : "In the record since"} {sentence.month(person.since)}{person.latest && <>, last seen {ago(person.latest, now)}</>}</small>}
	</li>;
}

/** Who makes this, in the order they came. What each one does is said; how much is not. */
export function People() {
	const { story } = useStory();
	const { around, earlier } = peopleAround(story);
	const helpers = (kind: StoryPerson["kind"]) => story.people.filter((person) => person.kind === kind).map((person) => person.id);
	const [agents, bots] = [helpers("agent"), helpers("bot")];
	const accounts = unplaced(story).map((person) => person.id);
	return <>
		{around.length > 0 && <ul className="cs-people">{around.map((person) => <Person key={person.id} person={person} />)}</ul>}
		{earlier.length > 0 && (around.length ? <details className="cb-more"><summary>{earlier.length} who worked on it before</summary><ul className="cs-people">{earlier.map((person) => <Person key={person.id} person={person} isEarlier />)}</ul></details> : <ul className="cs-people">{earlier.map((person) => <Person key={person.id} person={person} isEarlier />)}</ul>)}
		{accounts.length > 0 && <p className="cs-helpers">No commit names {accounts.length > 1 ? "these accounts, so each" : "this account, so it"} may belong to someone who is listed here under another name: <Names ids={accounts} />.</p>}
		{agents.length > 0 && <p className="cs-helpers">Some of it was written with AI coding agents, which commits name as authors or co-authors: <Names ids={agents} />.</p>}
		{bots.length > 0 && <p className="cs-helpers">Automated accounts keep parts of it up to date: <Names ids={bots} />.</p>}
	</>;
}
