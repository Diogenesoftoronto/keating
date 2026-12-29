/**
 * What the home screen knows and what its rows do. The facts come from several
 * places on disk; each is allowed to be missing or broken without costing the
 * learner the others, and the screen fills in as they arrive.
 */
import { loadLearnerState } from "../../../core/learner-state.js";
import { learnerStatePath } from "../../../core/paths.js";
import { listLocalTuiCourses } from "../../courses.js";
import { dayKey, type HomeAction } from "../../home.js";
import { loadTuiReviewDashboard, topicsWithoutCards } from "../../review.js";
import { tuiSessionItems, type TuiSessionInfo } from "../../session-browser.js";
import { TUI_COMMANDS } from "../../view-model.js";
import type { HostContext } from "../context.js";
import { runCommandAndRefocus, type CommandDeps } from "./commands.js";

export type HomeDeps = CommandDeps & Pick<HostContext, "sidebar">;
type HomeFactsDeps = Pick<HomeDeps, "controller" | "cwd" | "listSessions" | "state" | "view">;

/** Days with something to show for them: a saved conversation or an answered quiz. */
export function studiedDays(sessions: readonly TuiSessionInfo[], quizzes: readonly { timestamp: string }[]): Set<string> {
  const dates = [
    ...sessions.filter((session) => session.messageCount > 0).flatMap((session) => [session.created, session.modified]),
    ...quizzes.map((quiz) => new Date(quiz.timestamp)),
  ];
  return new Set(dates.filter((date) => Number.isFinite(date.getTime())).map(dayKey));
}

/** Read the facts and pass each on as it lands; the screen keeps what it knew about the rest. */
export async function refreshHome(deps: HomeFactsDeps, now = new Date()): Promise<void> {
  const { controller, cwd, listSessions, state, view } = deps;
  const sessions = listSessions(cwd);
  const learner = loadLearnerState(learnerStatePath(cwd));
  await Promise.allSettled([
    sessions.then((saved) => view.learnHome({
      now,
      sessions: tuiSessionItems(saved, controller.getCurrentSessionPath())
        .filter((session) => !session.active && session.messageCount > 0)
        .map(({ path, title, modified }) => ({ path, title, modified })),
    })),
    loadTuiReviewDashboard(cwd, now.toISOString()).then((dashboard) => view.learnHome({
      dueCards: dashboard.dueCards.length,
      dueTopics: dashboard.dueCards.length > 0
        ? [...new Set(dashboard.dueCards.map((card) => card.topic))]
        : topicsWithoutCards(dashboard).map((topic) => topic.title),
    })),
    listLocalTuiCourses(cwd).then((courses) => view.learnHome({ courses: courses.map((course) => course.title) })),
    Promise.allSettled([sessions, learner]).then(([saved, known]) => {
      state.studied = studiedDays(
        saved.status === "fulfilled" ? saved.value : [],
        known.status === "fulfilled" ? known.value.quizResults ?? [] : [],
      );
      view.learnHome({ studied: state.studied });
    }),
  ]);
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
    case "connect": return run("model");
  }
}
