import { useEffect, useState } from "react";
import type { CardsActivity } from "../../../../../shared/codebase/index.js";
import { KeatingGlyph } from "../../../design-system/glyphs";
import { Button } from "../../../design-system/kit";
import { keepCards, keptCards } from "../../../keating/codebase/course-records";
import { CodeSpans } from "../../lesson/CodeSpans";
import { CodeProse } from "../CodeProse";
import { useDesk } from "../desk";
import { WrittenWords } from "../WrittenWords";
import type { StepProps } from "./Step";
import { useWork } from "./study";

/** The names of a lesson, said aloud first and then turned over, and kept for later when the learner wants them. */
export function CardsStep({ unit, activity, next }: StepProps<CardsActivity>) {
	const desk = useDesk();
	const { before, settle } = useWork(unit, activity);
	const [turned, setTurned] = useState<ReadonlySet<string>>(new Set(before ? activity.cards.map((card) => card.id) : []));
	const [kept, setKept] = useState<ReadonlySet<string>>();
	const [state, setState] = useState<"idle" | "keeping" | "failed">("idle");
	useEffect(() => {
		let here = true;
		keptCards(desk.repo).then((ids) => { if (here) setKept(ids); }, () => { if (here) setKept(new Set()); });
		return () => { here = false; };
	}, [desk.repo]);
	const all = turned.size === activity.cards.length;
	const held = kept !== undefined && activity.cards.every((card) => kept.has(card.id));
	const done = () => { if (!before) settle({ kind: "exposure" }); next.run(); };
	const keep = async () => {
		setState("keeping");
		try {
			await keepCards(desk.repo, activity.cards, Date.now());
			done();
		} catch { setState("failed"); }
	};
	return <div className="cb-question cc-cards">
		<p className="cb-prompt"><CodeSpans text={activity.title} /></p>
		<p className="cb-faint">Say what each one is for, then turn it over.</p>
		<ul>{activity.cards.map((card) => {
			const open = turned.has(card.id);
			return <li key={card.id} data-turned={open || undefined}>
				<button type="button" aria-expanded={open} onClick={() => setTurned((known) => new Set([...known, card.id]))} disabled={open}><b><CodeSpans text={card.front} /></b>{!open && <span><KeatingGlyph name="refresh" size={12} />Turn over</span>}</button>
				{open && <div><p><CodeProse text={card.back} from={card.citation ? { path: card.citation.path, line: card.citation.startLine } : undefined} /></p>{card.quote && <WrittenWords {...card.quote} now={desk.now} />}</div>}
			</li>;
		})}</ul>
		<div className="cb-actions">
			{held ? <><Button variant="primary" glyph="right" onClick={done}>{next.label}</Button><span className="cb-faint">These are kept with your cards and come back when they are due.</span></>
				: <><Button variant="primary" glyph="bookmark" busy={state === "keeping"} disabled={!all || kept === undefined} onClick={() => void keep()}>Keep them for review</Button><Button variant="ghost" onClick={done} disabled={!all}>Go on without them</Button></>}
			{!all && <span className="cb-faint">{turned.size} of {activity.cards.length} turned over</span>}
		</div>
		{state === "failed" && <p role="alert" className="cb-faint">The cards could not be saved on this device. You can go on without them.</p>}
	</div>;
}
