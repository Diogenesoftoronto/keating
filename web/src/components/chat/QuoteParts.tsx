import "../workspace/materials.css";
import "./quotes.css";
/**
 * Passage quotes in the tutor chat: the floating "Quote · Comment" control
 * for a selection, the per-message Quote action, the composer rows where each
 * quote can carry the learner's comment, and the quotations shown in a sent
 * learner turn (tap one to see it in the reply it came from).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { useAui, useAuiState } from "@assistant-ui/react";
import type { AppendMessage } from "@assistant-ui/react";
import { KeatingGlyph } from "../../design-system/glyphs";
import { css, cx } from "../../../styled-system/css";
import {
	MAX_QUOTE_COMMENT,
	MAX_QUOTE_LENGTH,
	MAX_QUOTES_PER_TURN,
	parseQuotedTurn,
	passageQuoteDisplayText,
	quoteSourceLabel,
	truncateQuoteForPreview,
	type PassageQuote,
	type QuotedLearnerTurn,
} from "../../keating/passage-quote";
import {
	addDraftQuote,
	getDraftQuotes,
	removeDraftQuote,
	setDraftQuoteComment,
	setEditingDraftQuote,
	useDraftQuotes,
	useEditingDraftQuote,
	type AddDraftQuoteResult,
} from "../../keating/passage-quote-draft";
import { appendMessageWithQuotes } from "./user-message";
import { captureSelectionQuote, captureWholeSource, quoteSourceStatus, revealQuoteSource, QUOTE_SOURCE_SELECTOR, type CapturedQuote } from "./quote-dom";
import { forgetRecentSelection, recentSelectionIn, usePassageSelection } from "./usePassageSelection";

const srOnly = css({
	position: "absolute",
	width: "1px",
	height: "1px",
	padding: 0,
	margin: "-1px",
	overflow: "hidden",
	clip: "rect(0, 0, 0, 0)",
	whiteSpace: "nowrap",
	borderWidth: 0,
});

const focusRing = {
	outline: "2px solid var(--ring, var(--primary))",
	outlineOffset: "2px",
};

const smallButton = css({
	display: "inline-flex",
	alignItems: "center",
	gap: "0.25rem",
	minHeight: "2.75rem",
	borderRadius: "{radii.keating}",
	border: "1.5px solid var(--line)",
	backgroundColor: "var(--background)",
	paddingInline: "0.5rem",
	fontSize: "0.75rem",
	color: "var(--foreground)",
	cursor: "pointer",
	_hover: { backgroundColor: "var(--accent)" },
	_focusVisible: focusRing,
});

const quoteSourceButton = css({
	display: "inline-flex",
	alignItems: "center",
	gap: "0.25em",
	color: "var(--foreground)",
	background: "transparent",
	border: 0,
	textDecoration: "underline",
	textUnderlineOffset: "0.15em",
	cursor: "pointer",
	"[data-quoted-passage] &": {
		font: "inherit",
		padding: 0,
		minHeight: "24px",
		"@media (pointer: coarse)": { minHeight: "44px" },
		"& svg": { width: "1em", height: "1em", flexShrink: 0 },
	},
	_focusVisible: focusRing,
});

const quietIconButton = css({
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	flexShrink: 0,
	width: "2.75rem",
	height: "2.75rem",
	borderRadius: "{radii.keating}",
	color: "var(--muted-foreground)",
	cursor: "pointer",
	_hover: { backgroundColor: "var(--accent)", color: "var(--foreground)" },
	_focusVisible: focusRing,
});

function addResultMessage(result: AddDraftQuoteResult, truncated: boolean): string {
	if (result === "full") return `You can attach up to ${MAX_QUOTES_PER_TURN} quotes to one message. Remove one to add another.`;
	if (result === "duplicate") return "That passage is already quoted in your message.";
	return truncated
		? `Quote added to your message. It was shortened to the first ${MAX_QUOTE_LENGTH.toLocaleString("en")} characters.`
		: "Quote added to your message.";
}

function focusComposer() {
	const input = document.querySelector<HTMLTextAreaElement>(".composer-root textarea");
	input?.focus({ preventScroll: true });
}

function draftIdFor(sessionId: string | undefined, quote: PassageQuote): string | undefined {
	return getDraftQuotes(sessionId).find((item) => item.source.kind === quote.source.kind && item.source.id === quote.source.id && item.exact === quote.exact)?.draftId;
}

function attach(sessionId: string | undefined, captured: CapturedQuote): { message: string; draftId?: string } {
	const result = addDraftQuote(sessionId, captured.quote, captured.truncated);
	if (result === "added") {
		window.getSelection()?.removeAllRanges();
		forgetRecentSelection();
	}
	return { message: addResultMessage(result, captured.truncated), draftId: result === "full" ? undefined : draftIdFor(sessionId, captured.quote) };
}

const keepSelection = (event: ReactMouseEvent | React.PointerEvent) => event.preventDefault();
/**
 * Composer row buttons must not take focus on press: on a phone, the input
 * losing focus reflows the chat (keyboard and tab bar), the button moves
 * under the finger, and the tap never becomes a click. Keyboard focus still
 * works; touch and mouse leave focus where it was until the click runs.
 */
const keepComposerFocus = keepSelection;

/**
 * Floating "Quote · Comment" control near a selection inside a quote source.
 * It sits below the selection (phones show their own selection menu above
 * it), is clamped inside a 16px gutter, never takes focus by itself, and
 * responds to Alt+Q for learners who select with the keyboard. "Comment"
 * quotes the passage and opens its comment field in the composer.
 */
export function QuoteSelectionControl({ sessionId }: { sessionId?: string }) {
	const barRef = useRef<HTMLDivElement>(null);
	const [announcement, setAnnouncement] = useState("");
	const { selection, clear } = usePassageSelection(() => !!barRef.current && barRef.current.contains(document.activeElement));
	// The bar's width depends on the root font size; measure it so it centres and clamps correctly.
	const [barWidth, setBarWidth] = useState(200);
	useLayoutEffect(() => {
		const measured = barRef.current?.getBoundingClientRect?.().width;
		if (measured && Math.abs(measured - barWidth) > 1) setBarWidth(measured);
	});

	const quoteSelection = useCallback((withComment: boolean) => {
		const captured = captureSelectionQuote(window.getSelection()) ?? selection;
		if (!captured) return;
		const { message, draftId } = attach(sessionId, captured);
		setAnnouncement(message);
		clear();
		if (withComment && draftId) setEditingDraftQuote(sessionId, draftId);
		else focusComposer();
	}, [clear, selection, sessionId]);

	useEffect(() => {
		if (!selection) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== "KeyQ") return;
			const target = event.target as HTMLElement | null;
			if (target?.closest("input,textarea,[contenteditable='true']")) return;
			event.preventDefault();
			quoteSelection(event.shiftKey);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [quoteSelection, selection]);

	const status = <span role="status" aria-live="polite" className={srOnly}>{announcement}</span>;
	if (!selection || typeof document === "undefined") return status;

	const viewportWidth = window.innerWidth || 360;
	const viewportHeight = window.innerHeight || 640;
	const width = barWidth;
	const height = 44;
	const gutter = 16;
	const below = selection.rect.bottom + 8;
	const top = below + height <= viewportHeight - gutter ? below : Math.max(gutter, selection.rect.top - height - 8);
	const centre = selection.rect.left + selection.rect.width / 2;
	const left = Math.min(Math.max(gutter, centre - width / 2), Math.max(gutter, viewportWidth - gutter - width));
	const shortened = selection.truncated ? ` Only the first ${MAX_QUOTE_LENGTH.toLocaleString("en")} characters will be quoted.` : "";

	return (
		<>
			{status}
			{createPortal(
				<div ref={barRef} role="toolbar" aria-label="Selected text" data-quote-selection-control="" className="q-selection-bar" style={{ top, left }}>
					<button
						type="button"
						aria-keyshortcuts="Alt+Q"
						title={`Quote this passage in your message (Alt+Q).${shortened}`}
						onPointerDown={keepSelection}
						onMouseDown={keepSelection}
						onClick={() => quoteSelection(false)}
					>
						<KeatingGlyph name="quote" size={14} />
						Quote
					</button>
					<button
						type="button"
						aria-keyshortcuts="Alt+Shift+Q"
						title={`Quote this passage and write a comment on it (Alt+Shift+Q).${shortened}`}
						onPointerDown={keepSelection}
						onMouseDown={keepSelection}
						onClick={() => quoteSelection(true)}
					>
						<KeatingGlyph name="edit" size={14} />
						Comment
					</button>
				</div>,
				document.body,
			)}
		</>
	);
}

/**
 * Per-message Quote action: quotes the current selection when it lies in
 * this message, otherwise the whole message (bounded).
 */
export function QuoteMessageButton({ sessionId, className }: { sessionId?: string; className?: string }) {
	const ref = useRef<HTMLButtonElement>(null);
	const [announcement, setAnnouncement] = useState("");
	const onClick = () => {
		const root = ref.current?.closest("[data-learning-message-ids], [data-quote-message-root]") ?? ref.current?.parentElement?.parentElement;
		const source = root?.querySelector<HTMLElement>(QUOTE_SOURCE_SELECTOR);
		if (!source) return;
		const live = captureSelectionQuote(window.getSelection());
		const captured = (live && live.source === source ? live : null) ?? recentSelectionIn(source) ?? captureWholeSource(source);
		if (!captured) return;
		setAnnouncement(attach(sessionId, captured).message);
		focusComposer();
	};
	return (
		<>
			<button
				ref={ref}
				type="button"
				className={cx(quietIconButton, className)}
				aria-label="Quote in your message"
				title="Quote the selected passage, or this whole reply, in your message"
				onPointerDown={keepSelection}
				onMouseDown={keepSelection}
				onClick={onClick}
			>
				<KeatingGlyph name="quote" size={13} />
			</button>
			<span role="status" aria-live="polite" className={srOnly}>{announcement}</span>
		</>
	);
}

/** The comment field for one quote: a well, Enter saves, Ctrl/Cmd+Enter saves and sends. */
function QuoteCommentEditor({ initial, onSave, onSaveAndSend, onCancel }: {
	initial: string;
	onSave: (comment: string) => void;
	onSaveAndSend: (comment: string) => void;
	onCancel: () => void;
}) {
	const [comment, setComment] = useState(initial);
	const ref = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		const input = ref.current;
		if (!input) return;
		input.focus({ preventScroll: true });
		input.setSelectionRange?.(input.value.length, input.value.length);
	}, []);
	const tooLong = comment.length > MAX_QUOTE_COMMENT;
	return (
		<div className="q-editor" data-quote-comment-editor="">
			<textarea
				ref={ref}
				rows={2}
				value={comment}
				aria-label="Your comment on this quote"
				aria-description="Enter saves. Ctrl or Command with Enter saves and sends. Shift with Enter starts a new line."
				aria-invalid={tooLong || undefined}
				placeholder="What do you want to ask or say about this?"
				onChange={(event) => setComment(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						onCancel();
					} else if (event.key === "Enter" && !event.shiftKey && !tooLong) {
						event.preventDefault();
						event.stopPropagation();
						if (event.metaKey || event.ctrlKey) onSaveAndSend(comment);
						else onSave(comment);
					}
				}}
			/>
			{tooLong ? <p role="status" className="q-editor-error">Comments can be up to {MAX_QUOTE_COMMENT.toLocaleString("en")} characters.</p> : null}
			<div className="q-editor-actions">
				<button type="button" onPointerDown={keepSelection} onClick={onCancel}>Cancel</button>
				<button type="button" data-primary="" disabled={tooLong} onPointerDown={keepSelection} onClick={() => onSave(comment)}>Save</button>
			</div>
		</div>
	);
}

/**
 * Pending quotes above the composer input, one flat row each: the passage
 * (tap to see it in the reply), the learner's comment, and actions to write
 * a comment or remove the quote.
 */
export function QuoteComposerPreview({ sessionId }: { sessionId?: string }) {
	const quotes = useDraftQuotes(sessionId);
	const aui = useAui();
	const composerEmpty = useAuiState(({ composer }) => !composer.text.trim());
	const editing = useEditingDraftQuote(sessionId);
	const setEditing = (draftId: string | null) => setEditingDraftQuote(sessionId, draftId);
	if (!quotes.length) return null;
	const send = () => {
		if (aui.composer().getState().text.trim()) aui.composer().send();
		else aui.thread().append({ role: "user", content: [{ type: "text", text: "" }] });
	};
	const anyComment = quotes.some((quote) => quote.comment);
	return (
		<div data-quote-composer-preview="" className="q-draft" aria-label="Quoted passages for your message" role="group">
			<ul className="q-rows">
				{quotes.map((quote, index) => {
					const label = quoteSourceLabel(quote.source);
					const short = truncateQuoteForPreview(quote.exact, 40);
					const close = () => {
						setEditing(null);
						focusComposer();
					};
					return (
						<li key={quote.draftId} className="q-row" data-quote-draft-row="">
							<span className="q-number" aria-hidden="true">{index + 1}</span>
							<div className="q-body">
								<button
									type="button"
									className="q-passage"
									title={`Show this passage in ${label}`}
									aria-label={`Quoting ${label}: ${short}. Show it in the reply.`}
									onPointerDown={keepComposerFocus}
									onMouseDown={keepComposerFocus}
									onClick={() => revealQuoteSource(quote)}
								>
									“{truncateQuoteForPreview(quote.exact)}”
								</button>
								<span className={srOnly}>Quoting {label}</span>
								{quote.truncated ? <span className="q-meta">Shortened to the first {MAX_QUOTE_LENGTH.toLocaleString("en")} characters.</span> : null}
								{editing === quote.draftId ? (
									<QuoteCommentEditor
										initial={quote.comment ?? ""}
										onCancel={close}
										onSave={(comment) => {
											setDraftQuoteComment(sessionId, quote.draftId, comment);
											close();
										}}
										onSaveAndSend={(comment) => {
											setDraftQuoteComment(sessionId, quote.draftId, comment);
											setEditing(null);
											send();
										}}
									/>
								) : quote.comment ? (
									<p className="q-comment" data-quote-comment="">{quote.comment}</p>
								) : null}
							</div>
							<div className="q-actions">
								{editing === quote.draftId ? null : (
									<button
										type="button"
										className={quietIconButton}
										aria-label={`${quote.comment ? "Edit your comment on" : "Add a comment to"} quote ${index + 1}: ${short}`}
										title={quote.comment ? "Edit your comment" : "Add a comment"}
										onPointerDown={keepComposerFocus}
										onMouseDown={keepComposerFocus}
										onClick={() => setEditing(quote.draftId)}
									>
										<KeatingGlyph name="edit" size={13} />
									</button>
								)}
								<button
									type="button"
									className={quietIconButton}
									aria-label={`Remove quote from ${label}: ${short}`}
									title="Remove this quote"
									onPointerDown={keepComposerFocus}
									onMouseDown={keepComposerFocus}
									onClick={() => {
										removeDraftQuote(sessionId, quote.draftId);
										if (editing === quote.draftId) setEditing(null);
										focusComposer();
									}}
								>
									<KeatingGlyph name="x" size={13} />
								</button>
							</div>
						</li>
					);
				})}
			</ul>
			{quotes.length >= MAX_QUOTES_PER_TURN || (composerEmpty && editing === null) ? (
				<div className="q-draft-foot">
					{quotes.length >= MAX_QUOTES_PER_TURN ? <span>Up to {MAX_QUOTES_PER_TURN} quotes per message.</span> : null}
					{composerEmpty && editing === null ? (
						<button type="button" className={smallButton} onClick={send}>
							{anyComment ? "Send" : `Ask about ${quotes.length === 1 ? "this passage" : "these passages"}`}
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/**
 * Sends a composer message with the pending quotes of `sessionId` folded in.
 * The quotes leave the composer once the turn is admitted to the transcript;
 * a refused send keeps them.
 */
export async function sendWithDraftQuotes(
	sessionId: string | undefined,
	message: AppendMessage,
	send: (message: AppendMessage, onAdmitted?: () => void) => Promise<boolean>,
): Promise<boolean> {
	const quotes = getDraftQuotes(sessionId);
	if (!quotes.length) return send(message);
	const ids = quotes.map((quote) => quote.draftId);
	const release = () => {
		for (const id of ids) removeDraftQuote(sessionId, id);
	};
	const sent = await send(appendMessageWithQuotes(message, quotes), release);
	if (sent) release();
	return sent;
}

type SourceState = "unknown" | "found" | "changed";

function QuotedPassage({ quote }: { quote: PassageQuote }) {
	const [state, setState] = useState<SourceState>("unknown");
	const [notice, setNotice] = useState("");
	useEffect(() => {
		if (quote.source.kind !== "message") return;
		// Wait one frame so sibling messages are in the DOM after a reload.
		const check = () => {
			const status = quoteSourceStatus(quote);
			setState(status.status === "found" ? "found" : status.status === "changed" ? "changed" : "unknown");
		};
		const handle = typeof requestAnimationFrame === "function" ? requestAnimationFrame(check) : setTimeout(check, 0);
		return () => {
			if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle as number);
			else clearTimeout(handle as ReturnType<typeof setTimeout>);
		};
	}, [quote]);
	const label = quoteSourceLabel(quote.source);
	const goToSource = () => {
		const outcome = revealQuoteSource(quote);
		if (outcome === "changed") {
			setState("changed");
			setNotice("");
		} else {
			setNotice(outcome === "revealed" ? "Showing the quoted passage." : `Opening ${label}.`);
		}
	};
	const changed = state === "changed";
	return (
		<figure data-quoted-passage="" className="q-sent">
			<blockquote>
				{changed ? (
					quote.exact
				) : (
					<button type="button" className="q-sent-passage" onClick={goToSource} title={`Show this passage in ${label}`}>
						{quote.exact}
					</button>
				)}
			</blockquote>
			{quote.comment ? <p className="q-sent-comment" data-quote-comment="">{quote.comment}</p> : null}
			<figcaption>
				<span>From {label}</span>
				{changed ? (
					<span role="note" data-quote-outdated="" className="q-outdated">
						<KeatingGlyph name="alert" size={13} /> This passage has changed since you quoted it
					</span>
				) : (
					<button type="button" className={quoteSourceButton} onClick={goToSource} aria-label={`Go to source: ${label}`}>
						<KeatingGlyph name="ext" size={12} /> Go to source
					</button>
				)}
				<span role="status" aria-live="polite" className={srOnly}>{notice}</span>
			</figcaption>
		</figure>
	);
}

export function QuotedTurnView({ turn }: { turn: QuotedLearnerTurn }) {
	return (
		<div data-quoted-turn="" className="q-turn">
			{turn.quotes.map((quote, index) => <QuotedPassage key={`${quote.source.kind}:${quote.source.id}:${index}`} quote={quote} />)}
			{turn.question ? (
				<div className={css({ whiteSpace: "pre-wrap" })}>{turn.question}</div>
			) : turn.quotes.some((quote) => quote.comment) ? null : (
				<div className={css({ color: "var(--muted-foreground)" })}>Asked about {turn.quotes.length === 1 ? "this passage" : "these passages"}.</div>
			)}
		</div>
	);
}

/**
 * Learner text that carries (or once carried) quote anchors. Returns null for
 * ordinary text so callers keep their usual rendering.
 */
export function learnerQuotePresentation(text: string): { turn: QuotedLearnerTurn } | { text: string } | null {
	if (!text.includes("<!-- keating-quotes")) return null;
	const turn = parseQuotedTurn(text);
	return turn ? { turn } : { text: passageQuoteDisplayText(text) };
}

export function LearnerQuotedText({ text }: { text: string }) {
	const presentation = learnerQuotePresentation(text);
	if (!presentation) return null;
	if ("turn" in presentation) return <QuotedTurnView turn={presentation.turn} />;
	return <div className={css({ whiteSpace: "pre-wrap" })}>{presentation.text}</div>;
}
