import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { KeatingGlyph } from "../../design-system/glyphs";
import { SKILL_LABELS, gameInfo } from "../../keating/arcade/catalog";
import { gameSourceLabel, type GameContent, type GameSource } from "../../keating/arcade/content";
import { GAP } from "../../keating/arcade/marks";
import type { ArcadePick } from "../../keating/arcade/recommend";
import { missCards, missDraft, missesDraft } from "../../keating/arcade/record";
import { runRank, summaryAnswers, summaryMisses, type GameCheck, type GameSummary } from "../../keating/arcade/session";
import { breakable } from "../lesson/InlineCode";
import { GameText, GapText } from "./ArcadeText";
import { Vignette } from "./vignettes";

/** What became of the session once it was over. */
export interface Recorded {
  /** Entries added to the learner record; null while saving. */
  written: number | null;
  failed: boolean;
  /** What the companion was given, when it took it. */
  reward: { cogs: number; sparks: number } | null;
}

interface Props {
  summary: GameSummary;
  content: GameContent;
  best: { best: number; beaten: boolean };
  recorded: Recorded;
  next: ArcadePick | null;
  onAgain(): void;
  onNext(): void;
  onArcade(): void;
  /** Hands words to the tutor, with the place they are about when it is a single one. */
  onDraft(draft: string, source?: GameSource): void;
  /** Shows the words in the chat behind the arcade. Absent when there is no chat to show. */
  onSource?: (source: GameSource) => void;
  /** Shows the lines of a file, or the page of a paper, behind the arcade. Absent on a page that cannot. */
  onLines?: (source: GameSource) => void;
  /** Saves the misses as flashcards and returns the deck's title. */
  onCards(): Promise<string>;
}

const minutes = (ms: number) => { const seconds = Math.round(ms / 1000); return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`; };

export function ArcadeResults({ summary, content, best, recorded, next, onAgain, onNext, onArcade, onDraft, onSource, onLines, onCards }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const reasons = useMemo(() => new Map(content.items.map(item => [item.id, item.why])), [content]);
  const [cards, setCards] = useState<{ state: "offer" | "saving" | "failed" } | { state: "saved"; title: string }>({ state: "offer" });
  // With the board gone in the same moment, so the focus is never on nothing.
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const info = gameInfo(summary.game), rank = runRank(summary);
  const misses = summaryMisses(summary), answers = summaryAnswers(summary), right = summary.checks.filter(check => check.credit >= 1);
  const review = missesDraft(summary, info.name), newCards = missCards(summary, content).length;
  const cardsHeld = cards.state === "saving" || cards.state === "saved";

  async function save() {
    setCards({ state: "saving" });
    try { setCards({ state: "saved", title: await onCards() }); } catch { setCards({ state: "failed" }); }
  }

  return <div className="arc-results" data-won={summary.won || undefined} data-quit={summary.quit || undefined}>
    <header>
      <div className="arc-title">
        <Vignette game={summary.game} />
        <div>
          <p className="arc-kicker">{info.name} on <GameText text={content.title} /></p>
          <h2 ref={heading} tabIndex={-1}>{rank.label}</h2>
          <p>{rank.detail}</p>
        </div>
      </div>
      <dl className="arc-stats">
        <div><dt>Score</dt><dd>{summary.score.toLocaleString()}{best.beaten && <small>your best yet</small>}{!best.beaten && best.best > summary.score && <small>best {best.best.toLocaleString()}</small>}</dd></div>
        <div><dt>Right first time</dt><dd>{answers.right} of {answers.of}</dd></div>
        <div><dt>Longest combo</dt><dd>{summary.bestCombo}</dd></div>
        <div><dt>Time</dt><dd>{minutes(summary.durationMs)}</dd></div>
      </dl>
      <p className="arc-record" role="status">
        {summary.notes.join(", ")}.{" "}
        {content.origin === "demo" ? "A demo lesson is not kept in your learner record."
          : recorded.failed ? "This session could not be saved to your learner record."
          : recorded.written === null ? "Saving to your learner record…"
          : recorded.written === 0 ? "Your learner record already has today’s answers to these."
          : content.origin !== "deck" && recorded.written < summary.checks.length ? `${recorded.written} new ${recorded.written === 1 ? "answer" : "answers"} added to your learner record. It already had today’s answers to the rest.`
          : `${recorded.written} ${recorded.written === 1 ? "answer" : "answers"} added to your learner record.`}
        {recorded.reward && ` Keating gets ${rewardWords(recorded.reward)}.`}
      </p>
    </header>

    <div className="arc-row">
      {review && <button type="button" className="arc-key" data-primary onClick={() => onDraft(review, misses.length === 1 ? misses[0].source : undefined)}>{misses.length === 1 ? "Ask Keating about the miss" : "Go over the misses with Keating"}</button>}
      <button type="button" className="arc-key" data-primary={!review || undefined} onClick={onAgain}>Play again</button>
      {/* It stays, with the focus on it, once the cards are saved. */}
      {newCards > 0 && <button type="button" className="arc-key" aria-disabled={cardsHeld || undefined} onClick={() => { if (!cardsHeld) void save(); }}>
        {cards.state === "saving" ? "Saving…" : cards.state === "saved" ? `${newCards === 1 ? "Flashcard" : "Flashcards"} saved` : `Make ${newCards === 1 ? "a flashcard" : `${newCards} flashcards`}`}
      </button>}
      <button type="button" className="arc-key" onClick={onArcade}>Back to the arcade</button>
    </div>
    <p className="arc-note" role="status">
      {cards.state === "saved" ? <>{newCards === 1 ? "Flashcard" : "Flashcards"} saved to “{cards.title}”, due now in <Link to="/coming-up">Coming up</Link>.</>
        : cards.state === "failed" ? "The cards could not be saved. Try again."
        : content.origin === "deck" && misses.length > 0 ? "The cards you missed will come back sooner." : ""}
    </p>

    {misses.length > 0 && <section aria-label="What you missed">
      <h3 className="arc-section">What you missed</h3>
      <ol className="arc-checks">{misses.map(check => <Miss key={check.itemId} check={check} why={reasons.get(check.itemId.replace(/@\d+$/, ""))} onDraft={() => onDraft(missDraft(check, info.name), check.source)} onSource={onSource} onLines={onLines} />)}</ol>
    </section>}
    {right.length > 0 && <details className="arc-held" open={misses.length === 0}>
      <summary>Right first time <span>{right.length}</span></summary>
      <ul className="arc-checks arc-checks--held">{right.map(check => <li key={check.itemId}><p className="arc-asked"><Asked check={check} /></p><p className="arc-right"><GameText text={check.right} format={check.format} /></p></li>)}</ul>
    </details>}

    {next && next.game !== summary.game && <section className="arc-next">
      <p><b>Next: {gameInfo(next.game).name}.</b> {next.reason}</p>
      <button type="button" className="arc-key" onClick={onNext}>Play {gameInfo(next.game).name}</button>
    </section>}
  </div>;
}

const rewardWords = ({ cogs, sparks }: { cogs: number; sparks: number }) =>
  [cogs && `${cogs} ${cogs === 1 ? "cog" : "cogs"}`, sparks && `${sparks} ${sparks === 1 ? "spark" : "sparks"}`].filter(Boolean).join(" and ");

const Asked = ({ check }: { check: GameCheck }) => check.prompt.includes(GAP)
  ? <GapText text={check.prompt} hole={<span className="arc-blank"><span className="arc-sr">blank</span></span>} /> : <GameText text={check.prompt} />;

function Miss({ check, why, onDraft, onSource, onLines }: { check: GameCheck; why?: string; onDraft(): void } & Pick<Props, "onSource" | "onLines">) {
  const { source } = check, place = source?.path || source?.page ? gameSourceLabel(source) : null;
  return <li>
    <p className="arc-asked"><span className="arc-skill">{SKILL_LABELS[check.skill]}</span><Asked check={check} /></p>
    <p className="arc-picked">{check.picked === null ? "No answer in time" : <><b>You:</b> <GameText text={check.picked} format={check.format} /></>}</p>
    <p className="arc-right"><b>Answer:</b> <GameText text={check.right} format={check.format} /></p>
    {why && <p className="arc-why"><GameText text={why} /></p>}
    <div className="arc-row">
      {place && (onLines ? <button type="button" className="arc-link" onClick={() => onLines(source!)} data-glyph-host><KeatingGlyph name={source!.page ? "book" : "code"} size={13} /><span>{breakable(place)}</span></button> : <code className="arc-place">{breakable(place)}</code>)}
      {source?.quote && onSource && <button type="button" className="arc-link" onClick={() => onSource(source)} data-glyph-host><KeatingGlyph name="quote" size={13} />Show it in the chat</button>}
      <button type="button" className="arc-link" onClick={onDraft} data-glyph-host><KeatingGlyph name="message" size={13} />Ask Keating why</button>
    </div>
  </li>;
}
