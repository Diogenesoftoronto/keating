import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, IconButton, Meter, Segmented, TabPanel, Tabs, TextInput } from "../../design-system/kit";
import { KeatingGlyph } from "../../design-system/glyphs";
import { useMotionAllowed } from "../../design-system/motion";
import { BOT_NAME, type CurrentBotLook } from "../../keating/habits/bot-look";
import { COLLECTION, canMake, collectionPiece, howToEarn, originOf, ownsPiece, progressToward, type CollectionPiece } from "../../keating/habits/collection";
import type { HabitLoadout, HabitsCommand, HabitsMode, HabitsSnapshot } from "../../keating/habits/contracts";
import { LOADOUT_CAP } from "../../keating/habits/engine";
import { BOT_NAME_LIMIT, LOADOUT_NAME_LIMIT, RARITY_NAMES, TEMPERAMENTS, cleanBotName, cleanLabel } from "../../keating/habits/look-catalog";
import { kitPiece } from "../../keating/habits/quest-catalog";
import { KeatingBot, type KeatingBotState } from "../KeatingBot";
import { reactToLesson, seat, type Reaction, type ReactionState } from "../companion/reactions";
import { useBotLook } from "../companion/use-bot-look";
import type { PanelProps } from "./HabitPanels";
import { describeOutfit, isWearing, shelfOf, tryOn, wear, wears, wornFrom, type Shelf } from "./outfit";
import { PiecePicture } from "./PiecePicture";
import "./workshop.css";

const SHELVES: readonly { id: Shelf | "all"; label: string; bare?: string }[] = [
  { id: "paint", label: "Paint" }, { id: "trim", label: "Trim" }, { id: "screen", label: "Screen" }, { id: "face", label: "Face" },
  { id: "topper", label: "Topper", bare: "Bare head" }, { id: "antenna", label: "Antenna", bare: "Plain antenna" },
  { id: "boots", label: "Boots", bare: "Boots to match" }, { id: "pack", label: "Pack" }, { id: "blaster", label: "Blaster" },
  { id: "helper", label: "Helper" }, { id: "relic", label: "Relics" }, { id: "all", label: "Index" },
];
const HINT = "Choose a piece to see it on him. What you own stays on.";
/** These wait for Recess. At his desk he leaves them in the rack beside him. */
const FLIGHT = ["pack", "blaster", "helper"] as const;
const POSES = [
  { value: "idle", label: "Stand" }, { value: "waving", label: "Wave" }, { value: "thinking", label: "Think" }, { value: "reading", label: "Read" },
  { value: "walking", label: "Walk" }, { value: "dancing", label: "Dance" }, { value: "celebrating", label: "Cheer" }, { value: "sleeping", label: "Doze" },
] as const satisfies readonly { value: KeatingBotState; label: string }[];
const FILTERS = [{ value: "all", label: "All" }, { value: "owned", label: "Owned" }, { value: "locked", label: "To earn" }] as const;
type Filter = (typeof FILTERS)[number]["value"];

function Nameplate({ name, rename }: { name: string; rename(name: string): void }) {
  const id = useId();
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const next = cleanBotName(draft);
  return <form className="workshop-nameplate" onSubmit={event => { event.preventDefault(); setDraft(next); if (next !== name) rename(next); }}>
    <label htmlFor={id}>His name</label>
    <TextInput id={id} value={draft} maxLength={BOT_NAME_LIMIT} placeholder={BOT_NAME} autoComplete="off" spellCheck={false} onChange={event => setDraft(event.target.value)} />
    <Button type="submit" size="sm" disabled={next === name}>Rename</Button>
  </form>;
}

/** The chosen pose, and for a moment the reaction his manner gives to an answer. */
function useStage(look: CurrentBotLook) {
  const motion = useMotionAllowed();
  const [pose, setPose] = useState<(typeof POSES)[number]["value"]>("idle");
  const [take, setTake] = useState(0);
  const [machine, setMachine] = useState<ReactionState>(seat);
  const [reaction, setReaction] = useState<Reaction | null>(null);
  useEffect(() => {
    if (!reaction) return;
    const timer = window.setTimeout(() => setReaction(reaction.next ? { sprite: reaction.next, duration: 2633, animate: reaction.animate } : null), reaction.duration);
    return () => window.clearTimeout(timer);
  }, [reaction]);
  return {
    pose, take, motion, sprite: reaction?.sprite ?? pose,
    strike(next: typeof pose) { setReaction(null); setPose(next); setTake(take + 1); },
    answer(event: "right" | "wrong") {
      const next = reactToLesson(machine, event, String(take + 1), "lively", false, !motion, look.temperament);
      setMachine(next);
      setReaction(next.reaction);
      setTake(take + 1);
    },
  };
}

function Tile({ piece, owned, ready, look, worn, picked, fresh, onPick }: {
  piece: CollectionPiece; owned: boolean; ready: boolean; look: CurrentBotLook; worn: boolean; picked: boolean; fresh: boolean; onPick(): void;
}) {
  const on = worn && owned;
  return <li><button type="button" className="workshop-tile" data-owned={owned} data-picked={picked} aria-pressed={worn || picked} onClick={onPick}>
    <PiecePicture piece={piece} look={look} />
    <span className="workshop-tile__name">{piece.name}</span>
    <span className="workshop-tile__state" data-call={!on && (fresh || ready)}>
      {on ? <><KeatingGlyph name="check" size={11} />On him</>
        : fresh ? "New"
        : ready ? "Ready to make"
        : !owned ? <><KeatingGlyph name="lock" size={11} /><span>{RARITY_NAMES[piece.rarity]}<span className="k-sr">, not yours yet</span></span></>
        : RARITY_NAMES[piece.rarity]}
    </span>
  </button></li>;
}

/** Counts what a locked piece still needs. */
function Tally({ state, piece }: { state: HabitsSnapshot; piece: CollectionPiece }) {
  const toward = progressToward(piece.source, state);
  const counts = "part" in piece || !piece.parts ? [] : [
    ...(piece.blueprints ? [{ label: "Blueprint pieces", have: state.blueprints[piece.id] ?? 0, need: piece.blueprints }] : []),
    { label: "Parts", have: state.inventory.parts, need: piece.parts },
  ];
  if (toward) counts.push({ label: piece.source.kind === "shards" ? "Shards" : "So far", ...toward });
  if (!counts.length) return null;
  return <dl className="workshop-tally">{counts.map(({ label, have, need }) => <div key={label}>
    <dt>{label}</dt><dd>{Math.min(have, need)} of {need}</dd>
    <Meter value={Math.min(have, need)} max={need} label={label} />
  </div>)}</dl>;
}

export function WorkshopPanel({ state, pending, act, solve, mode, start, go }: PanelProps & {
  mode: HabitsMode;
  /** A piece to open on, such as one that has just come out of a crate. */
  start?: string;
  go(area: "quests" | "habits"): void;
}) {
  const worn = useBotLook(), stage = useStage(worn);
  const [shelf, setShelf] = useState<Shelf | "all">(() => { const piece = collectionPiece(start ?? ""); return piece ? shelfOf(piece) : "paint"; });
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState(() => collectionPiece(start ?? ""));
  const [note, setNote] = useState("");
  // A piece stays marked as new until the workshop closes, though it counts as seen from the moment it is on show.
  const [marked, setMarked] = useState<readonly string[]>([]);
  const isNew = (id: string) => state.fresh.includes(id) || marked.includes(id);
  const grid = useRef<HTMLUListElement>(null);
  /** A button that goes away when pressed hands the keyboard back to the piece it was about. */
  const returnToPiece = () => grid.current?.querySelector<HTMLElement>("[data-picked=true]")?.focus({ preventScroll: true });

  const trying = picked && !ownsPiece(state, picked) && wear(picked) ? picked : undefined;
  const look = trying ? tryOn(worn, trying) : worn;
  const { bare } = SHELVES.find(({ id }) => id === shelf)!;
  // The bench and the shard counter are closed while Companion is Off.
  const isReady = (piece: CollectionPiece) => mode !== "off" && canMake(state, piece);
  const pieces = COLLECTION.filter(piece => (shelf === "all" || shelfOf(piece) === shelf) && (filter === "all" || ownsPiece(state, piece) === (filter === "owned")));
  // The full list opens with what is new, then what he owns, then what could be made today.
  const rank = (piece: CollectionPiece) => (isNew(piece.id) ? 0 : ownsPiece(state, piece) ? 1 : isReady(piece) ? 2 : 3);
  const onShow = shelf === "all" ? [...pieces].sort((a, b) => rank(a) - rank(b)) : pieces;
  const focus = picked ?? (shelf === "all" ? undefined : collectionPiece(wornFrom(worn, shelf) ?? ""));
  const owned = COLLECTION.filter(piece => ownsPiece(state, piece)).length;

  const arrivals = onShow.filter(piece => state.fresh.includes(piece.id)).map(({ id }) => id).join(" ");
  useEffect(() => {
    if (!arrivals) return;
    const ids = arrivals.split(" ");
    setMarked(marked => [...new Set([...marked, ...ids])]);
    void act({ type: "seen", ids });
    // `act` is made afresh on every render. Only new arrivals call for another look.
  }, [arrivals]);

  async function change(command: HabitsCommand) {
    const result = await act(command);
    if (result) setNote(result.lastResult);
    return result?.accepted ?? false;
  }
  function pick(piece: CollectionPiece) {
    setPicked(piece);
    const command = wear(piece);
    if (!command) setNote("");
    else if (!ownsPiece(state, piece)) setNote(`Trying on: ${piece.name}. ${howToEarn(piece.source)}`);
    else if (!wears(worn, piece)) void change(command);
  }
  /** Taking a piece off leaves its card open, so it can go straight back on. */
  function undress(slot: Shelf, piece?: CollectionPiece) {
    setPicked(piece);
    if (wornFrom(worn, slot)) void change({ type: "unequip", slot });
    else setNote("");
  }
  function putBack() {
    returnToPiece();
    setPicked(undefined);
    setNote("");
  }
  async function make(piece: CollectionPiece) {
    const command = wear(piece);
    if (!await change(piece.source.kind === "shards" ? { type: "unlock", id: piece.id } : { type: "craft", kitId: piece.id })) return;
    setPicked(piece);
    returnToPiece();
    // It was on him already, to try. The sound of earning it says enough.
    if (command) void act(command, { quiet: true });
  }

  return <div className="workshop">
    <div className="workshop-side">
      <section className="workshop-stage" aria-label={`${worn.name}, as he looks now`}>
        <div className="workshop-floor k-grid" data-trying={Boolean(trying)}>
          <KeatingBot key={`${stage.sprite}:${stage.take}`} variant="body" state={stage.sprite} label={describeOutfit(look)} look={look} animated={stage.motion} />
          <div className="workshop-flight"><b>In flight</b><ul>{FLIGHT.flatMap(slot => kitPiece(look.kit[slot] ?? "") ?? []).map(piece =>
            <li key={piece.slot} title={piece.name}><PiecePicture piece={piece} look={look} /><span className="k-sr">{piece.name}</span></li>)}</ul></div>
        </div>
        <div className="workshop-note"><p role="status">{note || HINT}</p>{trying && <Button variant="line" size="sm" onClick={putBack}>Put it back</Button>}</div>
      </section>
      <PieceCard piece={focus} bare={shelf === "all" ? undefined : bare} state={state} worn={worn} look={look}
        actions={focus && <PieceActions piece={focus} state={state} pending={pending} off={mode === "off"} ready={isReady(focus)} worn={wears(worn, focus)}
          make={() => void make(focus)} putOn={() => pick(focus)} takeOff={() => undress(shelfOf(focus), focus)} solve={solve} go={go} />} />
    </div>
    <div className="workshop-main">
      <div className="workshop-bar">
        <Nameplate name={worn.name} rename={name => void change({ type: "rename", name })} />
        <div className="workshop-pose"><span aria-hidden="true">Pose</span><Segmented label="Pose" size="sm" value={stage.pose} options={POSES} onChange={stage.strike} /></div>
      </div>
      <p className="workshop-drawer">
        <span><b>{owned}</b> of {COLLECTION.length} collected</span><span><b>{state.inventory.parts}</b> parts</span>
        <span><b>{state.inventory.shards}</b> blueprint shards</span><span><b>{state.workshopLP}</b> workshop points</span>
      </p>
      <Tabs label="Shelves" className="workshop-shelves" value={`shelf-${shelf}`} onChange={id => { setShelf(id.slice(6) as Shelf | "all"); setPicked(undefined); setNote(""); }}
        items={SHELVES.map(({ id, label }) => {
          const count = COLLECTION.filter(piece => (id === "all" || shelfOf(piece) === id) && state.fresh.includes(piece.id)).length;
          return { id: `shelf-${id}`, label: <span className="workshop-shelf"><ShelfPicture shelf={id} look={look} owned={owned} />{label}{count > 0 && <em>{count}<span className="k-sr"> new</span></em>}</span> };
        })} />
      <TabPanel id={`shelf-${shelf}`} active>
        <Segmented label="Show" size="sm" value={filter} options={FILTERS} onChange={value => setFilter(value)} />
        <ul className="workshop-grid" ref={grid}>
          {bare && filter !== "locked" && shelf !== "all" && <li><button type="button" className="workshop-tile" data-owned="true" data-picked={false} aria-pressed={!wornFrom(look, shelf)} onClick={() => undress(shelf)}>
            <span className="workshop-bare" aria-hidden="true" /><span className="workshop-tile__name">{bare}</span>
            <span className="workshop-tile__state">{!wornFrom(look, shelf) ? <><KeatingGlyph name="check" size={11} />On him</> : RARITY_NAMES.standard}</span>
          </button></li>}
          {onShow.map(piece => <Tile key={piece.id} piece={piece} owned={ownsPiece(state, piece)} ready={isReady(piece)} look={look} worn={wears(look, piece)} picked={picked?.id === piece.id} fresh={isNew(piece.id)} onPick={() => pick(piece)} />)}
        </ul>
        {!onShow.length && (filter === "locked" || !bare) && <p>{filter === "locked" ? "There is nothing left to earn on this shelf." : "This shelf is empty for now."}</p>}
      </TabPanel>
      <Rack loadouts={state.loadouts} worn={worn} change={change} />
      <section className="workshop-section" aria-label="Manner">
        <h3>Manner</h3>
        <p>How he takes the news when an answer is marked. {mode === "lively" ? "" : "You will see it in chat when Companion is set to Lively."}</p>
        <Segmented label="Manner" value={worn.temperament} options={TEMPERAMENTS.map(({ id, name, summary }) => ({ value: id, label: name, hint: summary }))}
          onChange={value => void change({ type: "temperament", value })} />
        <div className="habit-actions">
          <Button variant="line" size="sm" onClick={() => stage.answer("right")}>Show a right answer</Button>
          <Button variant="line" size="sm" onClick={() => stage.answer("wrong")}>Show a wrong answer</Button>
        </div>
      </section>
    </div>
  </div>;
}

/** What he has on from a shelf now, so the row of tabs reads as his outfit. */
function ShelfPicture({ shelf, look, owned }: { shelf: Shelf | "all"; look: CurrentBotLook; owned: number }) {
  if (shelf === "all") return <span className="workshop-count" aria-hidden="true">{owned}</span>;
  const piece = collectionPiece(shelf === "relic" ? "relic:paperweight" : wornFrom(look, shelf) ?? "");
  return piece ? <PiecePicture piece={piece} look={look} /> : <span className="workshop-bare" aria-hidden="true" />;
}

function PieceCard({ piece, bare, state, worn, look, actions }: {
  piece?: CollectionPiece; bare?: string; state: HabitsSnapshot; worn: CurrentBotLook; look: CurrentBotLook; actions: ReactNode;
}) {
  const card = useRef<HTMLElement>(null);
  // On a narrow screen the card scrolls. Every piece starts at its own name.
  useEffect(() => { if (card.current) card.current.scrollTop = 0; }, [piece]);
  if (!piece) return <section className="workshop-card" aria-label="About this piece">
    <h3>{bare ?? "The whole collection"}</h3>
    <p>{bare ? "He has nothing on from this shelf. Choose a piece to try it." : `Choose any piece to see it on ${worn.name}. One you haven’t earned can be tried on, and tells you how to keep it.`}</p>
  </section>;
  const owned = ownsPiece(state, piece);
  return <section ref={card} className="workshop-card" aria-label="About this piece" data-rarity={piece.rarity}>
    <header><PiecePicture piece={piece} look={look} /><div>
      <h3>{piece.name}</h3>
      <p className="workshop-rarity">{RARITY_NAMES[piece.rarity]} · No. {String(COLLECTION.indexOf(piece) + 1).padStart(2, "0")}</p>
    </div></header>
    <div className="habit-actions">{actions}</div>
    <p className="workshop-lore">{piece.lore}</p>
    {!("part" in piece) && piece.recessEffect && <p>In Recess: {piece.recessEffect}</p>}
    <p>{owned ? originOf(piece.source) : howToEarn(piece.source)}</p>
    {!owned && <Tally state={state} piece={piece} />}
  </section>;
}

function PieceActions({ piece, state, pending, off, ready, worn, make, putOn, takeOff, solve, go }: Pick<PanelProps, "state" | "pending" | "solve"> & {
  piece: CollectionPiece; off: boolean; ready: boolean; worn: boolean; make(): void; putOn(): void; takeOff(): void; go(area: "quests" | "habits"): void;
}) {
  const { source } = piece;
  if (ownsPiece(state, piece)) {
    if (!wear(piece)) return <span className="workshop-worn" data-glyph-host><KeatingGlyph name="check" size={13} />On his shelf</span>;
    if (!worn) return <Button variant="primary" onClick={putOn}>Put it on</Button>;
    return "slot" in piece && piece.rarity !== "standard" ? <Button onClick={takeOff}>Take it off</Button>
      : <span className="workshop-worn" data-glyph-host><KeatingGlyph name="check" size={13} />He has it on</span>;
  }
  const made = !("part" in piece) && piece.parts > 0, short = made ? piece.parts - state.inventory.parts : 0;
  const drawn = made && (state.blueprints[piece.id] ?? 0) >= piece.blueprints;
  const onQuests = source.kind === "quest" || source.kind === "expedition" || source.kind === "milestone" && (source.metric === "quests" || source.metric === "expeditions");
  return <>
    {(made || source.kind === "shards") && <Button variant="primary" disabled={pending || !ready} onClick={make}>
      {source.kind === "shards" ? `Trade ${source.cost} ${source.cost === 1 ? "shard" : "shards"}` : `Build for ${(piece as { parts?: number }).parts} parts`}
    </Button>}
    {drawn && !off && short > 0 && short <= 2 && <Button variant="outline" onClick={() => solve({ kind: "teach", target: { kind: "workshop", id: piece.id }, title: "Study for workshop parts", objective: `explain the idea behind the ${piece.name}` })}>Earn the last parts</Button>}
    {onQuests && !drawn && !off && <Button variant="outline" onClick={() => go("quests")}>Go to quests</Button>}
    {source.kind === "crate" && state.crates.length > 0 && !off && <Button variant="outline" onClick={() => go("habits")}>Go to your crates</Button>}
    {off && (made || source.kind === "shards") && <p className="habit-muted">Building and trading are closed while Companion is Off.</p>}
  </>;
}

function Rack({ loadouts, worn, change }: { loadouts: readonly HabitLoadout[]; worn: CurrentBotLook; change(command: HabitsCommand): Promise<boolean> }) {
  const id = useId();
  const [name, setName] = useState("");
  const [leaving, setLeaving] = useState(""), [kept, setKept] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const label = cleanLabel(name, LOADOUT_NAME_LIMIT);
  const replaces = loadouts.some(item => item.name.toLowerCase() === label.toLowerCase()), full = loadouts.length >= LOADOUT_CAP;
  return <section className="workshop-section" aria-label="Loadouts">
    <h3 ref={heading} tabIndex={-1}>Loadouts</h3>
    <p>Save what he has on under a name, and put it all back on in one go.</p>
    {loadouts.length > 0 && <ul className="workshop-rack">{loadouts.map(item => <li key={item.id}>
      <KeatingBot variant="body" size={72} frame={0} label="" look={{ ...worn, ...item.look, kit: item.kit }} />
      <strong>{item.name}</strong>
      {leaving === item.id ? <div>
        <Button size="sm" onClick={() => { heading.current?.focus({ preventScroll: true }); setLeaving(""); setKept(""); void change({ type: "deleteLoadout", id: item.id }); }}>Remove it</Button>
        <Button size="sm" variant="ghost" autoFocus onClick={() => { setLeaving(""); setKept(item.id); }}>Keep it</Button>
      </div> : <div>
        <Button size="sm" disabled={isWearing(worn, item)} onClick={() => void change({ type: "applyLoadout", id: item.id })}>{isWearing(worn, item) ? "On him now" : "Put it on"}</Button>
        <IconButton size="sm" glyph="trash" label={`Remove ${item.name}`} autoFocus={kept === item.id} onClick={() => setLeaving(item.id)} />
      </div>}
    </li>)}</ul>}
    <form onSubmit={event => { event.preventDefault(); void change({ type: "saveLoadout", name: label }).then(saved => { if (saved) setName(""); }); }}>
      <label htmlFor={id}>Name this outfit</label>
      <TextInput id={id} value={name} maxLength={LOADOUT_NAME_LIMIT} placeholder="Exam week" autoComplete="off" onChange={event => setName(event.target.value)} />
      <Button type="submit" disabled={!label || full && !replaces}>{label && replaces ? "Save over it" : "Save outfit"}</Button>
    </form>
    {full && <p>The rack is full. Remove an outfit, or use its name again to save over it.</p>}
  </section>;
}
