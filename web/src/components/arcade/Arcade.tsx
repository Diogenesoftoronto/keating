import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useMotionAllowed } from "../../design-system/motion";
import { keatingStorage } from "../../hooks/keating-storage";
import { useMediaQuery } from "../../hooks/use-media-query";
import { useKeatingUiSettings } from "../../hooks/use-ui-settings";
import { bookmothReady } from "../../keating/arcade/bookmoth";
import { gameFit, type PlayableId } from "../../keating/arcade/catalog";
import { gameSourceLabel, mergeGameContent, registeredGameContent, type GameContent, type GameSource } from "../../keating/arcade/content";
import { ARCADE_DEMOS } from "../../keating/arcade/demo-content";
import { dueCardCount, gameContentFromDeck, gameContentFromLesson } from "../../keating/arcade/lesson-content";
import { keepClock, openingLevel, readArcadeMemory, readClock, rememberGame } from "../../keating/arcade/memory";
import { lessonName, recommendGame, type ArcadePick } from "../../keating/arcade/recommend";
import { missCards, runReward, saveGame, saveMissCards } from "../../keating/arcade/record";
import { freshSeed } from "../../keating/arcade/rng";
import type { ArcadeGameId, GameSummary } from "../../keating/arcade/session";
import type { FlashcardDeck } from "../../keating/flashcard-types";
import type { HabitsMode } from "../../keating/habits/contracts";
import { lessonForPrompt, type HabitLesson } from "../../keating/habits/lesson";
import { readRecessMastery, recordRecessKinds } from "../../keating/habits/recess-mastery";
import { recessReadinessRules } from "../../keating/habits/recess-readiness";
import { currentHabitsScope, dispatchHabits, readHabits, subscribeHabits } from "../../keating/habits/store";
import { citeInChat } from "../recess/cite";
import { ArcadeHub, type Feed } from "./ArcadeHub";
import { ArcadeResults, type Recorded } from "./ArcadeResults";
import { ArcadeStage } from "./ArcadeStage";
import "./arcade.css";

/** Everything a session depends on, fixed when it starts: a reply that lands during play reaches only the next one. */
interface Run { id: string; game: ArcadeGameId; content: GameContent; seed: number; level: number; again: boolean; scope: string }
type Screen =
  | { at: "hub" }
  | { at: "game"; run: Run }
  | { at: "results"; run: Run; summary: GameSummary; best: { best: number; beaten: boolean } };

interface Props {
  /** The chat it is opened from. */
  lesson?: HabitLesson;
  /** The lesson of a page that has one of its own. */
  content?: GameContent | null;
  sessionId?: string;
  mode: HabitsMode;
  /** What the arcade opens over: the chat thread, or an element marked `data-arcade-host`. */
  host: HTMLElement | null;
  /** Names the view it covers, on a page with several. */
  page?: string;
  /** Puts words to the tutor. A miss from a repository brings the lines that settle it. */
  onDraft(draft: string, source?: GameSource): void;
  /** Recess has its own way into the chat. A page with no chat leaves it out, and what Keating does in a chat with it. */
  onRecess?(): void;
  /** Shows the lines of a file, on a page that can. */
  onOpen?(source: GameSource): void;
  onClose(): void;
}

const NOT_SAVED: Recorded = { written: null, failed: false, reward: null };
/** Decks with cards due that the arcade offers to play on. */
const DUE_DECKS = 3;
const NO_CHAT: HabitLesson = [];

/** A lesson whose items name places on the page it was opened over. */
const placed = ({ origin }: GameContent) => origin === "repository" || origin === "paper";

/** One place for every game: pick one, play it over the lesson, and take what was missed back to it. */
export default function Arcade({ lesson = NO_CHAT, content = null, sessionId, mode, host, page, onDraft, onRecess, onOpen, onClose }: Props) {
  const [ui] = useKeatingUiSettings();
  const motionAllowed = useMotionAllowed();
  const calm = !ui.visualEffects || !motionAllowed;
  const roomy = useMediaQuery("(min-width: 900px)");
  const scope = useSyncExternalStore(subscribeHabits, currentHabitsScope, () => "device");
  const [screen, setScreen] = useState<Screen>({ at: "hub" });
  const [chosen, setChosen] = useState<string | null>(null);
  const [timed, setTimed] = useState(readClock);
  const [filled, setFilled] = useState(false);
  const [decks, setDecks] = useState<readonly FlashcardDeck[]>([]);
  const [recorded, setRecorded] = useState<Recorded>(NOT_SAVED);
  /** The arcade has stepped aside to show what is behind it; null when it has not, otherwise what to say there. */
  const [aside, setAside] = useState<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);

  // ── its own element, so it can move between the thread and the whole window without losing the game ──
  const [root] = useState(() => { const element = document.createElement("div"); element.className = "arcade"; return element; });
  useLayoutEffect(() => {
    const parent = filled ? document.body : host;
    if (!parent) return;
    parent.append(root);
    return () => root.remove();
  }, [root, host, filled]);
  useLayoutEffect(() => {
    root.dataset.filled = String(filled);
    root.dataset.aside = String(aside !== null);
    root.dataset.calm = String(calm);
  }, [root, filled, aside, calm]);
  useLayoutEffect(() => {
    const visibility = () => { root.dataset.hidden = String(document.hidden); };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [root]);
  // What it covers is inert, so Tab and screen readers stay with what can be seen.
  const covered = useRef<HTMLElement[]>([]);
  const uncover = () => { for (const child of covered.current) child.inert = false; covered.current = []; };
  useLayoutEffect(() => {
    const parent = root.parentElement;
    if (!parent || aside !== null) return;
    covered.current = [...parent.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child !== root && !child.inert);
    for (const child of covered.current) child.inert = true;
    return uncover;
  }, [root, host, filled, aside]);
  // Closing hands the focus back to what opened the arcade, which can only take it once it is no longer inert.
  // When that has gone (a menu item, a finished flight) the caller's own choice stands.
  const [opener] = useState(() => document.activeElement);
  function close() {
    uncover();
    onClose();
    if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected) opener.focus({ preventScroll: true });
  }
  // Coming back returns the focus to the link that was followed.
  const followed = useRef<Element | null>(null);
  useEffect(() => {
    if (aside !== null) { back.current?.focus({ preventScroll: true }); return; }
    if (followed.current instanceof HTMLElement) followed.current.focus();
    followed.current = null;
  }, [aside]);
  // The browser's own Back changes the page underneath, so the arcade makes way, unless it already stands aside.
  const under = useRef(page);
  useEffect(() => {
    if (page !== under.current && aside === null) close();
    under.current = page;
  }, [page, aside]);

  // ── what there is to play on ──
  const lessonKey = useMemo(() => JSON.stringify(lessonForPrompt(lesson)), [lesson]);
  const stable = useMemo(() => lesson, [lessonKey]);
  const chat = useMemo(() => {
    const [first, ...rest] = [content, gameContentFromLesson(stable), ...registeredGameContent({ sessionId, lesson: stable })].filter(found => found !== null);
    return first ? mergeGameContent(first, ...rest) : null;
  }, [content, stable, sessionId]);
  const recess = useMemo(() => recessReadinessRules(stable).level === "ready", [stable]);
  useEffect(() => {
    let active = true;
    keatingStorage.getDecks().then(found => { if (active) setDecks(found); }, () => { /* the arcade still has the chat and the demos */ });
    return () => { active = false; };
  }, [recorded, scope]);
  const now = useMemo(() => Date.now(), [decks, screen.at]);
  const due = useMemo(() => decks.flatMap(deck => {
    const content = gameContentFromDeck(deck, now), count = dueCardCount([deck], now);
    return content && count > 0 && bookmothReady(content) ? [{ content, count }] : [];
  }).sort((a, b) => b.count - a.count).slice(0, DUE_DECKS), [decks, now]);
  const feeds = useMemo<Feed[]>(() => [
    { id: "chat", kind: "chat", label: lessonName(chat), note: chat?.title ?? "nothing taught yet", content: chat },
    ...due.map(({ content, count }): Feed => ({ id: content.id, kind: "deck", label: content.title, note: `${count} ${count === 1 ? "card" : "cards"} due`, content })),
    ...ARCADE_DEMOS.map((content): Feed => ({ id: content.id, kind: "demo", label: content.title, note: "demo lesson", content })),
  ], [chat, due]);
  const playable = (content: GameContent | null) => (["trace", "misprint", "bookmoth"] as const).some(id => gameFit(id, content).ready);
  const feed = feeds.find(item => item.id === chosen) ?? feeds.find(item => playable(item.content)) ?? feeds[0];
  const memory = useMemo(() => readArcadeMemory(scope), [scope, screen.at]);
  const pick = useMemo(() => recommendGame({
    lesson: chat, recess, due: due[0]?.content ?? null, dueCount: due[0]?.count ?? 0, mastery: readRecessMastery(scope), memory, now,
  }), [chat, recess, due, scope, memory, now]);

  // ── playing ──
  function launch(game: PlayableId, content: GameContent | null, again = false) {
    if (game === "recess") { uncover(); onRecess?.(); return; }
    if (!content || !gameFit(game, content).ready) return;
    setRecorded(NOT_SAVED);
    setScreen({ at: "game", run: { id: crypto.randomUUID(), game, content, seed: freshSeed(), level: openingLevel(readArcadeMemory(scope), game), again, scope } });
  }
  const contentOf = (from: ArcadePick["feed"]) => from === "due" ? due[0]?.content ?? null : chat;

  /** A session is over, or was left with something answered: it goes to the learner's record once. */
  async function settle(run: Run, summary: GameSummary) {
    const at = Date.now();
    setScreen({ at: "results", run, summary, best: rememberGame(run.scope, summary, at) });
    if (run.content.origin === "demo") return;
    // Another account signed in during play: this session is not its evidence.
    if (currentHabitsScope() !== run.scope) { setRecorded({ ...NOT_SAVED, failed: true }); return; }
    recordRecessKinds(run.scope, summary.checks, at);
    const written = await saveGame(keatingStorage, summary, run.content, { sessionId, now: at }).catch(() => null);
    const reward = await rewardRun(mode, run, summary).catch(() => null);
    setRecorded({ written, failed: written === null, reward });
  }
  function leave(run: Run, summary: GameSummary | null) {
    if (summary?.checks.length) void settle(run, summary);
    else setScreen({ at: "hub" });
  }

  function draft(text: string, source?: GameSource) { setFilled(false); uncover(); onDraft(text, source); }
  function standAside(say: string) { followed.current = document.activeElement; setFilled(false); setAside(say); }
  function showSource(source: GameSource) {
    if (!host || !source.quote) return;
    standAside("Looking for that part of the chat…");
    // Once the arcade is out of the way, so the scroll lands where the learner can see it.
    requestAnimationFrame(() => setAside(citeInChat(host, source.quote!, calm) ? "This is where Keating taught it." : "That part of the chat isn’t loaded any more."));
  }
  function showLines(source: GameSource) {
    standAside(`${gameSourceLabel(source)} settles it.`);
    onOpen?.(source);
  }
  async function saveCards(run: Run, summary: GameSummary): Promise<string> {
    const deck = await saveMissCards(keatingStorage, missCards(summary, run.content), summary.topic, { now: Date.now(), sessionId });
    setDecks(await keatingStorage.getDecks());
    return deck.title;
  }

  useEffect(() => {
    if (screen.at === "game") return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as Element;
      if (event.key !== "Escape" || event.defaultPrevented || (target !== document.body && !root.contains(target))) return;
      event.preventDefault();
      event.stopPropagation();
      if (aside !== null) setAside(null);
      else if (screen.at === "results") setScreen({ at: "hub" });
      else close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  // The list takes the focus when it opens, so Escape and Tab start from the arcade.
  const front = useRef<HTMLDivElement>(null);
  useEffect(() => { if (screen.at === "hub") front.current?.focus({ preventScroll: true }); }, [screen.at]);

  if (!host) return null;
  return createPortal(<>
    {aside !== null && <div className="arc-aside" role="region" aria-label="Arcade">
      <p role="status">{aside}</p>
      <button ref={back} type="button" className="arc-key" data-primary onClick={() => setAside(null)}>Back to the results</button>
    </div>}
    <div ref={front} className="arc-page" role={filled ? "dialog" : "region"} aria-modal={filled || undefined} aria-label="Arcade" tabIndex={-1} hidden={aside !== null}>
      {screen.at === "hub" ? <ArcadeHub inChat={Boolean(onRecess)} feeds={feeds} feed={feed} onFeed={setChosen} pick={pick} memory={memory} dueCount={dueCardCount(decks, now)}
        onPlay={(game, from) => launch(game, from ? contentOf(from) : feed.content)} onDraft={draft} onClose={close} />
        : screen.at === "game" ? <ArcadeStage key={screen.run.id} {...screen.run} timed={timed} onTimed={on => { setTimed(on); keepClock(on); }} calm={calm}
          filled={filled} onFill={roomy || filled ? () => setFilled(on => !on) : undefined} onEnd={summary => void settle(screen.run, summary)} onLeave={summary => leave(screen.run, summary)} />
        : <ArcadeResults key={screen.run.id} summary={screen.summary} content={screen.run.content} best={screen.best} recorded={recorded} next={pick}
          onAgain={() => launch(screen.run.game, screen.run.content, true)} onNext={() => { if (pick) launch(pick.game, contentOf(pick.feed)); }}
          onArcade={() => setScreen({ at: "hub" })} onDraft={(text, source) => draft(text, placed(screen.run.content) ? source : undefined)} onSource={screen.run.content.origin === "chat" ? showSource : undefined} onLines={onOpen && placed(screen.run.content) ? showLines : undefined} onCards={() => saveCards(screen.run, screen.summary)} />}
    </div>
  </>, root);
}

async function rewardRun(mode: HabitsMode, run: Run, summary: GameSummary): Promise<Recorded["reward"]> {
  const care = runReward(summary);
  if (mode === "off" || summary.quit || (!care.cogs && !care.sparks)) return null;
  const before = (await readHabits(mode)).inventory;
  const after = await dispatchHabits(mode, { type: "runEnd", runId: run.id, scope: run.scope, game: run.game, result: { quit: false, score: summary.score, care } });
  // The day's rewards are capped, so only what was really added is mentioned.
  const reward = { cogs: after.inventory.cogs - before.cogs, sparks: after.inventory.sparks - before.sparks };
  return after.accepted && (reward.cogs > 0 || reward.sparks > 0) ? reward : null;
}
