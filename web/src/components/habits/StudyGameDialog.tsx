import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { Button, Sheet } from "../../design-system/kit";
import { currentHabitsScope, dispatchHabits, readHabits, subscribeHabits } from "../../keating/habits/store";
import { crateFinds } from "../../keating/habits/collection";
import type { HabitsCommand, HabitsDispatchResult, HabitsMode, HabitsSnapshot } from "../../keating/habits/contracts";
import { isLookCommand } from "../../keating/habits/engine";
import type { HabitLesson } from "../../keating/habits/lesson";
import { playCue } from "../../keating/sound/cue";
import { HabitChallengeForm, type ChallengeGoal } from "./HabitChallengeForm";
import { CarePanel, HabitsPanel, QuestsPanel } from "./HabitPanels";
import type { OpenedCrate } from "./CrateReveal";
import { kitCue, openedCrate } from "./kit-cues";
import "./study-game.css";
import { lazyChunk } from "../../lib/lazy-chunk";
import { WorkshopPanel } from "./Workshop";

const HabitRankings = lazyChunk(() => import("./HabitRankings").then(module => ({ default: module.HabitRankings })));
const areas = [
  { id: "care", label: "Care" }, { id: "workshop", label: "Workshop" }, { id: "quests", label: "Quests and kit" },
  { id: "habits", label: "Habits" }, { id: "rankings", label: "Rankings" },
] as const;
export type StudyGameArea = (typeof areas)[number]["id"];
export interface StudyGameContext {
  sessionId?: string;
  lesson: HabitLesson;
  model?: Model<Api>;
}

export default function StudyGameDialog({ initialArea, context, mode, onClose, onDraft }: {
  initialArea: StudyGameArea;
  context: StudyGameContext;
  mode: HabitsMode;
  onClose(): void;
  onDraft(prompt: string): void;
}) {
  const [selected, setSelected] = useState(initialArea);
  const [state, setState] = useState<HabitsSnapshot | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [goal, setGoal] = useState<ChallengeGoal | null>(null);
  const [opened, setOpened] = useState<OpenedCrate | null>(null);
  const [piece, setPiece] = useState<string>();
  const writing = useRef(false);
  const nav = useRef<HTMLElement>(null), activity = useRef<HTMLDivElement>(null);
  const scope = useSyncExternalStore(subscribeHabits, currentHabitsScope, () => "device");
  // Off pauses the stakes. Dressing him has none, so the workshop stays open.
  const area = mode === "off" ? "workshop" : selected;

  useEffect(() => {
    let active = true;
    let revision = 0;
    const update = () => {
      const version = ++revision;
      void readHabits(mode).then(next => {
        if (active && version === revision && currentHabitsScope() === next.scope) setState(next);
      }).catch(() => { if (active && version === revision) setError("Study progress couldn’t be loaded on this device."); });
    };
    const unsubscribe = subscribeHabits(update);
    update();
    return () => { active = false; unsubscribe(); };
  }, [mode, scope]);

  /** What opens in place of a pressed button starts at its top and takes the keyboard, since the button has gone. */
  function arrive() {
    nav.current?.scrollIntoView();
    activity.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (goal) arrive();
  }, [goal]);

  async function act(command: HabitsCommand, { quiet = false } = {}): Promise<HabitsDispatchResult | null> {
    const dressing = isLookCommand(command);
    // Dressing him risks nothing, so quick picks may overlap. Storage applies them in order.
    if (!dressing && (writing.current || mode === "off")) return null;
    if (!dressing) { writing.current = true; setPending(true); }
    setError("");
    try {
      const next = await dispatchHabits(mode, command);
      if (currentHabitsScope() !== next.scope) return null;
      setState(next);
      if (next.accepted && state) {
        const cue = kitCue(command, state, next), crate = openedCrate(command, state);
        if (cue && !quiet) playCue(cue);
        if (crate) setOpened({ rarity: crate.rarity, finds: crateFinds(state, next) });
      }
      return next;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That change couldn’t be saved.");
      return null;
    } finally {
      if (!dressing) { writing.current = false; setPending(false); }
    }
  }
  function go(next: StudyGameArea, start?: string) {
    setSelected(next);
    setPiece(start);
    setGoal(null);
    setError("");
  }
  /** For the buttons inside a panel. Those in the row above it stay, and keep the keyboard. */
  function jump(next: StudyGameArea, start?: string) {
    go(next, start);
    arrive();
  }

  const snapshot = state?.scope === scope ? state : null;
  const panelProps = snapshot && { state: snapshot, pending, act, solve: setGoal };
  return <Sheet open onClose={onClose} title="Study with Keating" className="study-game-dialog">
    <nav ref={nav} className="habit-nav" aria-label="Keating activities">
      {areas.filter(({ id }) => mode !== "off" || id === "workshop").map(item => <Button
        key={item.id} variant="ghost" aria-pressed={area === item.id} onClick={() => go(item.id)}>
        {item.label}{item.id === "workshop" && !!snapshot?.fresh.length && <span className="habit-fresh">{snapshot.fresh.length} new</span>}
      </Button>)}
    </nav>
    {error && <p className="habit-error" role="alert">{error}</p>}
    {area !== "workshop" && snapshot?.lastResult && <p className="habit-result" role="status">{snapshot.lastResult}</p>}
    <div ref={activity} className="habit-content" tabIndex={-1}>
      {goal && mode !== "off" ? <HabitChallengeForm
        key={`${scope}:${goal.title}`}
        goal={goal} lesson={context.lesson} model={context.model} hasRescueShield={!!snapshot?.inventory.shields}
        onSolve={async command => (await act(command.kind === "lesson" && context.sessionId
          ? { ...command, lesson: { sessionId: context.sessionId, title: context.lesson.find(turn => turn.role === "learner")?.text.slice(0, 72) || "Lesson review" } }
          : command))?.accepted ?? false} onDraft={onDraft} onCancel={() => { setGoal(null); arrive(); }} />
        : area === "rankings" ? <Suspense fallback={<p role="status">Opening rankings…</p>}><HabitRankings enabled
          onVerifiedStudy={receipt => { void act({ type: "rankedStudy", scope, receipt }); }} /></Suspense>
        : !panelProps ? (!error && <p role="status">Opening study progress…</p>)
        : area === "workshop" ? <WorkshopPanel key={piece} {...panelProps} mode={mode} start={piece} go={jump} />
        : area === "care" ? <CarePanel {...panelProps} onClose={onClose} go={jump} />
        : area === "quests" ? <QuestsPanel {...panelProps} go={jump} />
        : <HabitsPanel {...panelProps} model={context.model} hasLesson={context.lesson.length > 0 && !!context.sessionId}
          opened={opened} closeCrate={() => setOpened(null)} go={jump} />}
    </div>
  </Sheet>;
}
