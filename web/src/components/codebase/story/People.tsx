import type { StoryPerson } from "../../../../../shared/codebase/index.js";
import { people } from "../../../keating/codebase/story";
import { useDesk } from "../desk";
import { ago } from "../labels";
import { Names, Parts, PersonName, useStory } from "./parts";
import { ROLES, sentence } from "./words";

const DAY = 86_400_000;
/** Whoever did something this close to the end of the record is around. */
const AROUND = 120 * DAY;

function Person({ person }: { person: StoryPerson }) {
	const { now } = useDesk();
	const { story: { coverage } } = useStory();
	const roles = new Intl.ListFormat(undefined, { type: "conjunction" }).format(person.roles.map((role) => ROLES[role]));
	return <li>
		<p><b><PersonName person={person} /></b>{roles && ` ${roles}`}.{person.areas.length > 0 && <> Knows <Parts paths={person.areas} />.</>}</p>
		{person.since && <small>{coverage.complete ? "Here since" : "In the record since"} {sentence.month(person.since)}{person.latest && <>, last seen {ago(person.latest, now)}</>}</small>}
	</li>;
}

/** Who makes this, in the order they came. What each one does is said; how much is not. */
export function People() {
	const { story } = useStory();
	const everyone = people(story);
	const end = Date.parse(story.coverage.to ?? story.readAt);
	const around = everyone.filter((person) => person.latest && end - Date.parse(person.latest) < AROUND);
	const earlier = everyone.filter((person) => !around.includes(person));
	const helpers = (kind: StoryPerson["kind"]) => story.people.filter((person) => person.kind === kind).map((person) => person.id);
	const [agents, bots] = [helpers("agent"), helpers("bot")];
	return <>
		{around.length > 0 && <ul className="cs-people">{around.map((person) => <Person key={person.id} person={person} />)}</ul>}
		{earlier.length > 0 && (around.length ? <details className="cb-more"><summary>{earlier.length} who worked on it before</summary><ul className="cs-people">{earlier.map((person) => <Person key={person.id} person={person} />)}</ul></details> : <ul className="cs-people">{earlier.map((person) => <Person key={person.id} person={person} />)}</ul>)}
		{agents.length > 0 && <p className="cs-helpers">Some of it was written with AI coding agents, which commits name as authors or co-authors: <Names ids={agents} />.</p>}
		{bots.length > 0 && <p className="cs-helpers">Automated accounts keep parts of it up to date: <Names ids={bots} />.</p>}
	</>;
}
