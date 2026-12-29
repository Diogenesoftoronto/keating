import { useId } from "react";
import { Link } from "@tanstack/react-router";
import { KeatingGlyph } from "../../design-system/glyphs";
import { ARCADE_ACTIVITIES, ARCADE_GAMES, FEED_DRAFTS, SKILL_LABELS, gameFit, gameInfo, type GameInfo, type PlayableId } from "../../keating/arcade/catalog";
import type { GameContent, GameSkill } from "../../keating/arcade/content";
import type { ArcadeMemory } from "../../keating/arcade/memory";
import type { ArcadePick } from "../../keating/arcade/recommend";
import type { ArcadeGameId } from "../../keating/arcade/session";
import { GameText } from "./ArcadeText";
import { Vignette } from "./vignettes";

/** Something the games can be played on, as the arcade offers it. */
export interface Feed {
  id: string;
  /** Markdown. */
  label: string;
  note: string;
  content: GameContent | null;
  kind: "chat" | "deck" | "demo";
}

interface Props {
  /** Recess and Keating's own activities need a chat to happen in. */
  inChat: boolean;
  feeds: readonly Feed[];
  feed: Feed;
  onFeed(id: string): void;
  pick: ArcadePick | null;
  memory: ArcadeMemory;
  dueCount: number;
  onPlay(game: PlayableId, feed?: ArcadePick["feed"]): void;
  onDraft(draft: string): void;
  onClose(): void;
}

function Skills({ trains }: { trains: readonly GameSkill[] }) {
  return <span className="arc-skills"><span className="arc-sr">Trains: </span>{trains.map(skill => <span key={skill}>{SKILL_LABELS[skill]}</span>)}</span>;
}

export function ArcadeHub({ inChat, feeds, feed, onFeed, pick, memory, dueCount, onPlay, onDraft, onClose }: Props) {
  const name = useId();
  const chat = feeds.find(item => item.kind === "chat");
  const picked = pick && gameInfo(pick.game);
  return <div className="arc-hub">
    <header className="arc-hub-head">
      <h2>The arcade</h2>
      <p>Every game here is made from what you are learning.</p>
      <button type="button" className="arc-icon" aria-label={inChat ? "Close the arcade and return to the chat" : "Close the arcade"} onClick={onClose} data-glyph-host><KeatingGlyph name="x" size={16} /></button>
    </header>

    {picked && pick ? <section className="arc-pick" aria-labelledby={`${name}-pick`}>
      <Vignette game={pick.game} />
      <div>
        <p className="arc-kicker">Play this next</p>
        <h3 id={`${name}-pick`}>{picked.name}</h3>
        <p>{picked.play}</p>
        <p className="arc-why">{pick.reason}</p>
        <div className="arc-row"><button type="button" className="arc-key" data-primary onClick={() => onPlay(pick.game, pick.feed)}>Play {picked.name}</button><Skills trains={picked.trains} /></div>
      </div>
    </section> : <section className="arc-pick arc-pick--none">
      <div>
        <h3>{chat?.content ? `${chat.label} needs a little more to play on` : "Nothing to play on here yet"}</h3>
        <p>Learn something here first, or pick a demo lesson below to see how the games work.</p>
        {inChat && <div className="arc-row"><button type="button" className="arc-key" onClick={() => onDraft(FEED_DRAFTS.misprint)}>Ask Keating for a summary to play on</button></div>}
      </div>
    </section>}

    <fieldset className="arc-feeds">
      <legend>Play on</legend>
      {feeds.map(item => <label key={item.id} data-on={item.id === feed.id || undefined}>
        <input type="radio" name={name} checked={item.id === feed.id} onChange={() => onFeed(item.id)} />
        <span><GameText text={item.label} /><small>{item.note}</small></span>
      </label>)}
    </fieldset>

    <ul className="arc-list" aria-label="Games">
      {ARCADE_GAMES.filter(game => inChat || game.id !== "recess").map(game => <GameRow key={game.id} game={game} feed={feed} best={game.id === "recess" ? 0 : memory[game.id]?.best ?? 0} onPlay={onPlay} onDraft={inChat ? onDraft : undefined} />)}
    </ul>

    {inChat && <><h3 className="arc-section">With Keating, in the chat</h3>
    <ul className="arc-list arc-list--plain">
      {ARCADE_ACTIVITIES.map(activity => <li key={activity.id}>
        <div className="arc-about">
          <h4>{activity.name}</h4>
          <p>{activity.play}</p>
          <p className="arc-meta"><Skills trains={activity.trains} /><span>{activity.minutes}</span></p>
        </div>
        <div className="arc-actions">
          {activity.id === "flashcards" && dueCount > 0 && <Link className="arc-key" to="/coming-up">Review {dueCount} due</Link>}
          <button type="button" className="arc-key" onClick={() => onDraft(activity.ask)}>Ask for one</button>
        </div>
      </li>)}
    </ul></>}
  </div>;
}

function GameRow({ game, feed, best, onPlay, onDraft }: { game: GameInfo; feed: Feed; best: number; onPlay: Props["onPlay"]; onDraft?: Props["onDraft"] }) {
  // Recess reads the chat, and judges its own readiness, when it opens.
  const id = game.id === "recess" ? null : game.id as ArcadeGameId;
  const fit = id && gameFit(id, feed.content);
  return <li>
    <Vignette game={game.id} />
    <div className="arc-about">
      <h4>{game.name}</h4>
      <p>{game.play}</p>
      <p className="arc-meta">
        <Skills trains={game.trains} /><span>{game.minutes}</span>
        {fit ? fit.ready && <span>{fit.has}</span> : <span>flies over this chat</span>}
        {best > 0 && <span>best {best.toLocaleString()}</span>}
      </p>
      {fit && !fit.ready && <p className="arc-needs">{fit.needs}{id && onDraft && feed.kind === "chat" && <> <button type="button" className="arc-link" onClick={() => onDraft(FEED_DRAFTS[id])}>Ask Keating for some</button></>}</p>}
    </div>
    <div className="arc-actions">
      <button type="button" className="arc-key" disabled={fit ? !fit.ready : false} onClick={() => onPlay(game.id)}>Play<span className="arc-sr"> {game.name}</span></button>
    </div>
  </li>;
}
