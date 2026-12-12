import { useCallback, useEffect, useRef, useState } from "react";

import type { UiDeckCard } from "@keating/learner-contracts";

import { Button, Eyebrow, IconButton } from "../../design-system/kit";
import type { LiveBoardCard } from "../../keating/live-board";
import { MarkdownBlock } from "../MarkdownBlock";
import { KeatingOpenUIActionProvider, KeatingOpenUIRenderer, type KeatingOpenUIActionHandler } from "../../keating/openui/renderer";
import "../../pages/live.css";

export interface LiveBoardProps {
	/** Oldest first. */
	cards: LiveBoardCard[];
	/** Tell the tutor which choice was tapped. False means it could not be told. */
	onAnswer: (cardId: string, optionIds: readonly string[]) => Promise<boolean>;
	onRemove?: (cardId: string) => void;
}

/**
 * Flashcards to turn over together during the call.
 *
 * The deck component chat uses schedules each card for review, and a rating made here would be
 * recorded nowhere. So the board only flips; the same cards are kept in the conversation as a real
 * deck when the call ends, and that is where practice counts.
 */
function BoardFlashcards({ title, cards }: { title: string; cards: readonly UiDeckCard[] }) {
	const [index, setIndex] = useState(0);
	const [revealed, setRevealed] = useState(false);
	const card = cards[index];
	const turn = (to: number) => { setIndex(to); setRevealed(false); };
	return <div className="lv-flash">
		<div className="lv-row"><b>{title}</b><span>{index + 1} of {cards.length}</span></div>
		<div className="lv-flash-face" data-side={revealed ? "back" : "front"} aria-live="polite">
			<MarkdownBlock content={card.front}/>
			{revealed && <div className="lv-flash-back"><MarkdownBlock content={card.back}/></div>}
		</div>
		<div className="lv-row">
			<Button variant="line" glyph="left" disabled={index === 0} onClick={() => turn(index - 1)}>Back</Button>
			{revealed
				? <Button variant="primary" disabled={index === cards.length - 1} onClick={() => turn(index + 1)}>{index === cards.length - 1 ? "Last card" : "Next card"}</Button>
				: <Button variant="primary" onClick={() => setRevealed(true)}>Show answer</Button>}
		</div>
	</div>;
}

function BoardCard({ card }: { card: LiveBoardCard }) {
	const node = card.document.nodes[0];
	if (node?.type === "deck") return <BoardFlashcards title={node.title} cards={node.cards}/>;
	return <KeatingOpenUIRenderer document={card.document} metadata={{ id: card.id, lifecycle: "ephemeral", revision: 0 }}/>;
}

/**
 * What the tutor has put up during the call, one card at a time, on a sheet of glass beside the bot.
 * The stage only mounts it once there is a card to show.
 *
 * The newest card takes the board the moment it arrives, because that is the one being talked
 * about. Earlier cards stay a step away. A card is mounted when it is first shown and then kept, so
 * turning back to a half-finished set of flashcards finds it where it was left.
 */
export default function LiveBoard({ cards, onAnswer, onRemove }: LiveBoardProps) {
	const [currentId, setCurrentId] = useState<string | null>(cards.at(-1)?.id ?? null);
	const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set(currentId ? [currentId] : []));
	const newestRef = useRef(cards.at(-1)?.id ?? null);
	const [announcement, setAnnouncement] = useState("");

	useEffect(() => {
		const newest = cards.at(-1)?.id ?? null;
		if (newest && newest !== newestRef.current) {
			setCurrentId(newest);
			setAnnouncement(`On the board: ${cards.at(-1)!.title}`);
		} else if (!cards.some((card) => card.id === currentId)) {
			setCurrentId(newest);
		}
		newestRef.current = newest;
	}, [cards, currentId]);

	useEffect(() => {
		if (currentId) setSeen((previous) => (previous.has(currentId) ? previous : new Set([...previous, currentId])));
	}, [currentId]);

	const index = Math.max(0, cards.findIndex((card) => card.id === currentId));
	const current = cards[index];
	const step = (by: number) => setCurrentId(cards[Math.min(cards.length - 1, Math.max(0, index + by))]?.id ?? null);

	const onAction = useCallback<KeatingOpenUIActionHandler>(async (action) => {
		// Only a quick check is reported; nothing else on the board needs the tutor's attention.
		if (action.kind !== "canonical" || action.action.type !== "choose-option") return true;
		return onAnswer(action.sourceDocument.id, action.action.optionIds);
	}, [onAnswer]);

	return <section className="lv-board" aria-label="Board">
		<header className="lv-board-bar">
			<Eyebrow>Board</Eyebrow>
			{cards.length > 1 && <span className="lv-board-pager">
				<IconButton size="sm" glyph="left" label="Earlier card" disabled={index === 0} onClick={() => step(-1)}/>
				<span aria-label={`Card ${index + 1} of ${cards.length}`}>{index + 1} / {cards.length}</span>
				<IconButton size="sm" glyph="right" label="Later card" disabled={index === cards.length - 1} onClick={() => step(1)}/>
			</span>}
			{current && onRemove && <IconButton size="sm" glyph="x" label={`Take “${current.title}” off the board`} onClick={() => onRemove(current.id)}/>}
		</header>
		<p className="lv-board-live" role="status" aria-live="polite">{announcement}</p>
		<KeatingOpenUIActionProvider onAction={onAction}>
			{cards.filter((card) => card.id === currentId || seen.has(card.id)).map((card) =>
				<div key={card.id} className="lv-board-card" hidden={card.id !== currentId}>
					<BoardCard card={card}/>
				</div>)}
		</KeatingOpenUIActionProvider>
	</section>;
}
