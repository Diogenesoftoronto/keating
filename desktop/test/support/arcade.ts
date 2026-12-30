/**
 * The games of the arcade as the Rust app is held to them: whole sessions, played by the same clumsy player in both
 * languages, and what the arcade says and records around them. `desktop/contract/arcade-demos.json` is what the web app
 * itself lets a learner play before anything was taught, and `arcade-lessons.json` has lessons of every other kind.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bookmothHud, bookmothSummary, createBookmoth, mothCards, mothPlay, mothSure, mothTool, type BookmothState, type MothTool,
} from "../../../web/src/keating/arcade/bookmoth";
import { ARCADE_ACTIVITIES, ARCADE_GAMES, FEED_DRAFTS, SKILL_LABELS, gameFit } from "../../../web/src/keating/arcade/catalog";
import { gameSourceLabel, statementKey, textKey, type GameContent, type GameSource } from "../../../web/src/keating/arcade/content";
import { ARCADE_DEMOS } from "../../../web/src/keating/arcade/demo-content";
import { gameContentFromDeck, gameContentFromLesson } from "../../../web/src/keating/arcade/lesson-content";
import { lineGap, proofMarks } from "../../../web/src/keating/arcade/marks";
import {
  createMisprint, misprintAdvance, misprintFeed, misprintHud, misprintMark, misprintNext, misprintStrike, misprintSummary, printTexts, type MisprintState,
} from "../../../web/src/keating/arcade/misprint";
import { recommendGame, type ArcadeSituation } from "../../../web/src/keating/arcade/recommend";
import { cardRatings, checkRows, missCards, missDeckSlug, missDraft, missesDraft, runReward } from "../../../web/src/keating/arcade/record";
import { createRng, randomInt, roundRng, scrambled, shuffled } from "../../../web/src/keating/arcade/rng";
import { runRank, type ArcadeGameId, type GameSummary } from "../../../web/src/keating/arcade/session";
import {
  createTrace, traceAdvance, traceFollows, traceHud, traceNext, tracePick, traceSummary, type TraceState,
} from "../../../web/src/keating/arcade/trace";
import type { FlashcardDeck } from "../../../web/src/keating/flashcard-types";
import type { HabitLesson } from "../../../web/src/keating/habits/lesson";
import { contractDirectory } from "./contract.js";

export const demosPath = join(contractDirectory, "arcade-demos.json");
export const lessonsPath = join(contractDirectory, "arcade-lessons.json");
/** One item to a line, so that a change can be read. */
export const written = (contents: readonly GameContent[]) => `[\n${contents.map(({ items, ...head }) =>
  `  {${Object.entries(head).map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}, `).join("")}"items": [\n${items.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]}`).join(",\n")}\n]\n`;
export const writeDemos = () => written(ARCADE_DEMOS);

let read: GameContent[] | undefined;
const lessons = () => read ??= [demosPath, lessonsPath].flatMap((path) => JSON.parse(readFileSync(path, "utf8")) as GameContent[]);
const lesson = (id: string) => {
  const found = lessons().find((content) => content.id === id);
  if (!found) throw new Error(`There is no lesson ${id}.`);
  return found;
};

/** A session: what is played, and how well. `quits` leaves it after so many moves. */
export interface Play { on: string; seed: number; level?: number; timed?: boolean; skill: number; player: number; quits?: number }

const MOST_MOVES = 500;
/** Thousandths, so that both languages write a time in the same way. */
const at = (value: number) => Math.round(value * 1000);

/** Plays to the end, and writes a line for every move: what could be seen after it. */
function session<State>(first: State, { skill, player, quits = MOST_MOVES }: Play, rules: {
  isDone(state: State): boolean; move(state: State, dice: () => number, knows: () => boolean): State; seen(state: State): unknown;
}) {
  const dice = createRng(player), moves = [JSON.stringify(rules.seen(first))];
  let state = first;
  while (!rules.isDone(state) && moves.length <= quits) {
    state = rules.move(state, dice, () => dice() < skill);
    moves.push(JSON.stringify(rules.seen(state)));
  }
  return { state, moves, quits: !rules.isDone(state) };
}

export function trace(play: Play) {
  const first = createTrace(lesson(play.on), { seed: play.seed, level: play.level, timed: play.timed });
  const { state, moves, quits } = session<TraceState>(first, play, {
    isDone: ({ phase }) => phase === "done",
    move(state, dice, knows) {
      if (state.phase !== "play") return traceNext(state);
      if (dice() < 0.35) return traceAdvance(state, Math.floor(dice() * 1500) + 100);
      const right = state.circuit.nodes.find(({ step }) => step === state.wired.length)!.id;
      return tracePick(state, knows() ? right : randomInt(dice, state.circuit.nodes.length));
    },
    seen: (state) => [
      state.phase, state.lamp, state.wired, state.tried, state.hint, at(state.waitMs), at(state.pulse), state.fuses, state.score, state.combo, state.difficulty.level, traceFollows(state),
      state.events.map(({ type, ...rest }) => [type, ...Object.values(rest)]),
      state.events.some(({ type }) => type === "deal" || type === "start") ? [state.circuit.item.prompt, ...state.circuit.nodes.map(({ text, step }) => [text, step]), at(state.circuit.leadMs), at(state.circuit.hopMs)] : 0,
    ],
  });
  return { moves, hud: traceHud(state), summary: traceSummary(state, quits) };
}

export function misprint(play: Play) {
  const first = createMisprint(lesson(play.on), { seed: play.seed, level: play.level, timed: play.timed });
  const { state, moves, quits } = session<MisprintState>(first, play, {
    isDone: ({ phase }) => phase === "done",
    move(state, dice, knows) {
      if (state.phase === "rest" || state.phase === "proved") return misprintNext(state);
      if (dice() < 0.3) return misprintAdvance(state, Math.floor(dice() * 2500) + 100);
      if (state.phase === "proof") return misprintMark(state, knows() ? state.proof!.wrong : randomInt(dice, state.proof!.lines.length));
      const wrong = state.paper.find(({ misprint, mark }) => misprint && mark === "open");
      if (!knows() && state.paper.length) return misprintStrike(state, state.paper[randomInt(dice, state.paper.length)]!.key);
      return wrong ? misprintStrike(state, wrong.key) : misprintFeed(state);
    },
    seen: (state) => [
      state.phase, state.index, state.left, state.paper.map(({ key, age, mark, misprint }) => [key, age, mark, misprint]), at(state.feedMs), at(state.waitMs), state.tried, at(state.proofMs), state.ink,
      state.caught, state.missed, state.score, state.combo, state.difficulty.level, state.events.map((event) =>
        event.type === "sheet" ? [event.type, event.sheet.type, ...(event.sheet.type === "edition" ? [event.sheet.lines, event.sheet.late] : [])]
          : event.type === "slip" ? [event.type, event.line.key, event.ink] : event.type === "pass" ? [event.type, event.line.key]
          : event.type === "print" ? [event.type, event.key, state.paper.find(({ key }) => key === event.key)?.text ?? null] : Object.values(event)),
      state.proof && !state.tried.length && state.proofMs === 0 ? [state.proof.prompt, state.proof.lines.map(({ lead, text }) => [lead ?? null, text]), state.proof.wrong, state.proof.fix, at(state.proof.budgetMs)] : 0,
    ],
  });
  return { moves, hud: misprintHud(state), summary: misprintSummary(state, quits) };
}

const TOOLS: readonly MothTool[] = ["lamp", "smoke", "tape"];

export function bookmoth(play: Play) {
  const first = createBookmoth(lesson(play.on), { seed: play.seed, level: play.level });
  const { state, moves, quits } = session<BookmothState>(first, play, {
    isDone: ({ phase }) => phase === "done",
    move(state, dice, knows) {
      const what = dice();
      if (what < 0.12) return mothSure(state);
      if (what < 0.25) return mothTool(state, TOOLS[randomInt(dice, 3)]!);
      if (!knows()) return mothPlay(state, state.hand[randomInt(dice, state.hand.length)]!.key, state.bites[randomInt(dice, state.bites.length)]!.key);
      const [bite] = [...state.bites].sort((a, b) => a.lands - b.lands), slip = state.hand.find(({ text }) => textKey(text) === textKey(bite!.card.answer));
      return slip ? mothPlay(state, slip.key, bite!.key) : mothSure(state);
    },
    seen: (state) => [
      state.phase, state.bites.map(({ key, card, size, lands, tried, again }) => [key, card.itemId, size, lands, tried, again]), state.hand.map(({ key, text }) => [key, text]), state.pages, state.dust, state.mood,
      state.sparks, state.sure, state.eaten.length, state.turn, state.score, state.combo, state.difficulty.level, state.events.map((event) =>
        event.type === "mend" ? [event.type, event.bite.key, event.slip.key, event.dust, event.combo, event.points, event.sure]
          : event.type === "chew" ? [event.type, event.bite, event.slip.key, event.sure] : event.type === "land" ? [event.type, event.bite.key, event.pages] : Object.values(event)),
    ],
  });
  return { moves, hud: bookmothHud(state), summary: bookmothSummary(state, 1234.5, quits) };
}

/* What the games make of a lesson, and what the arcade says about it */

export const prints = (on: string) => printTexts(lesson(on));
export const cards = (on: string) => mothCards(lesson(on));
export const fits = (on: string | null) => (["trace", "misprint", "bookmoth"] as const).map((game) => gameFit(game, on === null ? null : lesson(on)));
export const catalog = () => [
  ARCADE_GAMES.filter(({ id }) => id !== "recess").map((game) => ({ ...game, feed: FEED_DRAFTS[game.id as ArcadeGameId] })),
  ARCADE_ACTIVITIES.map(({ name, play, minutes, ask }) => ({ name, play, minutes, ask })), SKILL_LABELS,
];
export const fromDeck = (deck: FlashcardDeck, now: number) => gameContentFromDeck(deck, now);
export const deals = (seed: number, round: number, count: number) => {
  const items = Array.from({ length: count }, (_, at) => at), rng = roundRng(seed, round);
  return [shuffled(items, rng), scrambled(items, rng), randomInt(rng, count)];
};
export const keys = (texts: string[]) => texts.map((text) => [textKey(text), statementKey(text)]);
export const marks = (printed: string, right: string) => [proofMarks(printed, right), lineGap(printed, right)];
export const labels = (sources: GameSource[]) => sources.map((source) => gameSourceLabel(source));

export function recommends({ lesson: on, due, ...situation }: { lesson: string | null; due: [string, number] | null } & Pick<ArcadeSituation, "mastery" | "memory" | "now">) {
  const pick = recommendGame({ ...situation, recess: false, lesson: on === null ? null : lesson(on), due: due && lesson(due[0]), dueCount: due?.[1] ?? 0 });
  return pick;
}

/** Everything that leaves the arcade after a session: rows, ratings, cards, drafts and the words of the results. */
export function leaves(summary: GameSummary, on: string, sessionId: string | null, dueCards: string[]) {
  const content = lesson(on);
  return {
    rows: checkRows(summary, content, { sessionId: sessionId ?? undefined, day: "2027-01-15" }),
    ratings: cardRatings(summary, content, (deck, card) => dueCards.includes(`${deck}:${card}`)),
    cards: missCards(summary, content), slug: missDeckSlug(summary.topic),
    drafts: summary.checks.map((check) => missDraft(check, "Trace")), together: missesDraft(summary, "Misprint"), rank: runRank(summary), reward: runReward(summary),
  };
}

/** Lessons of every other kind, from what the web app itself makes of a chat and of a deck. */
export const fromChat = (lesson: HabitLesson) => gameContentFromLesson(lesson);
