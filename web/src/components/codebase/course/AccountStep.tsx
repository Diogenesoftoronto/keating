import { useNavigate } from "@tanstack/react-router";
import type { AccountActivity, StoryChange, StoryPerson, StoryRole } from "../../../../../shared/codebase/index.js";
import { Button, Chip } from "../../../design-system/kit";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { ago } from "../labels";
import { WrittenWords } from "../WrittenWords";
import type { StepProps } from "./Step";
import { useWork } from "./study";

const ROLES: Record<StoryRole, string> = { started: "started it", maintains: "looks after it", reviews: "reviews changes", writes: "writes code", documents: "writes the documentation", reports: "reports problems" };
const KINDS: Record<StoryPerson["kind"], string | undefined> = { person: undefined, agent: "A coding agent", bot: "A bot" };
const changePath = (change: StoryChange) => "pull" in change ? `pull/${change.pull}` : `commit/${change.commit}`;

function Person({ person }: { person: StoryPerson }) {
	const { now } = useDesk();
	const facts = [KINDS[person.kind], person.roles.map((role) => ROLES[role]).join(", "), person.latest && `last seen here ${ago(person.latest, now)}`].filter(Boolean).join(" · ");
	return <li><b>{person.name}</b><small>{facts}</small>{person.areas.length > 0 && <small>Knows {person.areas.map((path, at) => <span key={path}>{at > 0 && ", "}<code>{path === "." ? "the top folder" : path}</code></span>)}</small>}</li>;
}

/** Something that happened here, told with the words people wrote about it. A guess is called one. */
export function AccountStep({ unit, activity, next }: StepProps<AccountActivity>) {
	const desk = useDesk();
	const navigate = useNavigate();
	const { before, settle } = useWork(unit, activity);
	const { title, text, basis, quotes, people, citation, change } = activity;
	const { owner, name } = desk.repo;
	return <article className="cc-account">
		<h3><CodeSpans text={title} /></h3>
		{basis === "inferred" && <p><Chip>Keating's guess</Chip> <span className="cb-faint">Nobody wrote this down. It is read from the changes themselves.</span></p>}
		<p className="cb-lede"><CodeProse text={text} from={citation ? { path: citation.path, line: citation.startLine } : undefined} /></p>
		{quotes.map((quote) => <WrittenWords key={quote.text} {...quote} now={desk.now} />)}
		{people && people.length > 0 && <ul className="cc-people">{people.map((person) => <Person key={person.id} person={person} />)}</ul>}
		<div className="cb-actions">
			<Button variant="primary" glyph="right" onClick={() => { if (!before) settle({ kind: "exposure" }); next.run(); }}>{next.label}</Button>
			{citation && <Button glyph="code" onClick={() => desk.open({ path: citation.path, startLine: citation.startLine, endLine: citation.endLine })}>The code it led to</Button>}
			{change && owner && <Button glyph="compare" onClick={() => void navigate({ to: "/code/$", params: { _splat: `${owner}/${name}/${changePath(change)}` } })}>Walk through the change</Button>}
		</div>
	</article>;
}
