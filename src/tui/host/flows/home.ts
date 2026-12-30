/**
 * What the home screen knows and what its rows do. The facts come from several
 * places on disk; each is allowed to be missing or broken without costing the
 * learner the others. They are shown together, so that the list is laid out
 * once and does not move under the reader's eyes.
 */
import { basename } from "node:path";
import { loadLearnerState } from "../../../core/learner-state.js";
import { learnerStatePath } from "../../../core/paths.js";
import { listLocalTuiCourses } from "../../courses.js";
import { dayKey, type HomeAction, type HomeFacts } from "../../home.js";
import { loadTuiReviewDashboard, topicsWithoutCards, type TuiReviewCard } from "../../review.js";
import { tuiSessionItems, type TuiSessionInfo } from "../../session-browser.js";
import { listCodebaseRecords } from "../../../core/codebase-record.js";
import { TUI_COMMANDS } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { isProject, showCodebase } from "./codebase.js";
import { runCommandAndRefocus, type CommandDeps } from "./commands.js";

export type HomeDeps = CommandDeps & Pick<HostContext, "sidebar">;

/** Days with something to show for them: a saved conversation, an answered quiz or a reviewed card. */
export function studiedDays(sessions: readonly TuiSessionInfo[], quizzes: readonly { timestamp: string }[], cards: readonly Pick<TuiReviewCard, "srs">[]): Set<string> {
  const dates = [
    ...sessions.filter((session) => session.messageCount > 0).flatMap((session) => [session.created, session.modified]),
    ...quizzes.map((quiz) => new Date(quiz.timestamp)),
    ...cards.flatMap(({ srs }) => (srs.lastReviewedAt ? [new Date(srs.lastReviewedAt)] : [])),
  ];
  return new Set(dates.filter((date) => Number.isFinite(date.getTime())).map(dayKey));
}

/** What was on disk at one moment. A source that could not be read is left out. */
export interface HomeReading {
  readonly now: Date;
  readonly sessions?: readonly TuiSessionInfo[];
  readonly review?: Pick<HomeFacts, "dueCards" | "dueTopics">;
  readonly courses?: readonly string[];
  readonly codebases?: HomeFacts["codebases"];
  readonly studied: Set<string>;
}

const got = <Value>(result: PromiseSettledResult<Value>): Value | undefined => (result.status === "fulfilled" ? result.value : undefined);

export async function readHome({ cwd, listSessions }: Pick<HomeDeps, "cwd" | "listSessions">, now = new Date()): Promise<HomeReading> {
  const [saved, learner, dashboard, found, studied, isHere] = await Promise.allSettled([
    listSessions(cwd),
    loadLearnerState(learnerStatePath(cwd)),
    loadTuiReviewDashboard(cwd, now.toISOString()),
    listLocalTuiCourses(cwd),
    listCodebaseRecords(cwd),
    isProject(cwd),
  ]);
  const sessions = got(saved);
  const review = got(dashboard);
  const courses = got(found);
  const codebases = got(studied)?.map(({ name, title, progress }) => ({
    name, title, due: Object.values(progress.questions).filter(({ srs }) => srs.dueAt <= now.getTime()).length,
  }));
  return {
    now,
    ...(sessions ? { sessions } : {}),
    ...(review ? { review: {
      dueCards: review.dueCards.length,
      dueTopics: review.dueCards.length > 0
        ? [...new Set(review.dueCards.map((card) => card.topic))]
        : topicsWithoutCards(review).map((topic) => topic.title),
    } } : {}),
    ...(courses ? { courses: courses.map((course) => course.title) } : {}),
    ...(codebases ? { codebases: { here: got(isHere) && !codebases.some(({ name }) => name === cwd) ? basename(cwd) : null, studied: codebases } } : {}),
    studied: studiedDays(sessions ?? [], got(learner)?.quizResults ?? [], review?.cards ?? []),
  };
}

/** Put a reading on the screen, which keeps what it knew about anything left out of it. */
export function showHome({ controller, state, view }: Pick<HomeDeps, "controller" | "state" | "view">, reading: HomeReading): void {
  const { now, sessions, review, courses, codebases, studied } = reading;
  state.studied = studied;
  view.learnHome({
    now,
    studied,
    ...review,
    ...(courses ? { courses } : {}),
    ...(codebases ? { codebases } : {}),
    ...(sessions ? {
      sessions: tuiSessionItems(sessions, controller.getCurrentSessionPath())
        .filter((session) => !session.active && session.messageCount > 0)
        .map(({ path, title, modified }) => ({ path, title, modified })),
    } : {}),
  });
}

export async function refreshHome(deps: Pick<HomeDeps, "controller" | "cwd" | "listSessions" | "state" | "view">, now = new Date()): Promise<void> {
  showHome(deps, await readHome(deps, now));
}

export async function runHomeAction(deps: HomeDeps, action: HomeAction): Promise<void> {
  const { controller, sidebar, state, view } = deps;
  const run = async (id: "review" | "courses" | "model") => {
    await runCommandAndRefocus(deps, TUI_COMMANDS.find((command) => command.id === id)!);
  };
  switch (action.kind) {
    case "ask":
      view.composer.value = action.question;
      view.setFocusArea("composer");
      view.status.content = "↵ asks it · edit it first if you like";
      return;
    case "resume":
      view.status.content = state.starting ? "Opening that session once the tutor is up…" : "Opening that session…";
      if (await controller.resumeSession(action.path)) await sidebar.refreshSessions();
      return;
    case "review": return run("review");
    case "courses": return run("courses");
    case "codebase": return showCodebase(deps, action.name === "." ? deps.cwd : action.name);
    case "connect": return run("model");
  }
}
