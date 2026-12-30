import { Suspense, useEffect, useState } from "react";
import { z } from "zod";
import {
  RouterProvider,
  useRouterState,
  useRouter,
  type ErrorComponentProps,
  createRouter,
  createRoute,
  createRootRoute,
  createBrowserHistory,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router";
// Landing is the entry page — keep it eager so first paint needs no extra
// round-trip. (Its heavy 3D hero is already lazy-loaded inside the page.)
import { Landing } from "./pages/Landing";
import { lazyChunk, Nothing } from "./lib/lazy-chunk";
// Vite aliases the eager landing entry and replaces this flag at build time.
// Marketing dependencies disappear from the packaged application graph.
const APP_ONLY = import.meta.env.KEATING_WEB_BUILD_TARGET === "app";
// Every other route is code-split into its own chunk, fetched on navigation, so
// the entry bundle no longer ships Chat, the assistant panel, markdown/KaTeX, etc.
const Chat = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Chat")),
  "Chat",
);
const RenderingSmoke = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/RenderingSmoke")),
  "RenderingSmoke",
);
const SystemsLab = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/SystemsLab")),
  "SystemsLab",
);
const Paper = APP_ONLY ? () => null : lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Paper")),
  "Paper",
);
const Live = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Live")),
  "Live",
);
const SharedSession = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/SharedSession")),
  "SharedSession",
);
const Usage = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Usage")),
  "Usage",
);
const ComingUp = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/ComingUp")),
  "ComingUp",
);
const EvolutionDetail = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/EvolutionDetail")),
  "EvolutionDetail",
);
const KeatingBench = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/KeatingBench")),
  "KeatingBench",
);
const OAuthCallback = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/OAuthCallback")),
  "OAuthCallback",
);
const Download = APP_ONLY ? () => null : lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Download")),
  "Download",
);
const Terms = APP_ONLY ? () => null : lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Terms")),
  "Terms",
);
const Privacy = APP_ONLY ? () => null : lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Privacy")),
  "Privacy",
);
const Pricing = APP_ONLY ? () => null : lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Pricing")),
  "Pricing",
);
const PurchaseWaitlist = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/PurchaseWaitlist")),
  "PurchaseWaitlist",
);
const NotOrganicCallback = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/NotOrganicCallback")),
  "NotOrganicCallback",
);
const LearningProfile = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/LearningProfile")),
  "LearningProfile",
);
const PublicProfile = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/PublicProfile")),
  "PublicProfile",
);
const SelfPacedIndex = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/SelfPaced")),
  "SelfPacedIndex",
);
const SelfPacedCourse = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/SelfPaced")),
  "SelfPacedCourse",
);
const Codebases = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Codebases")),
  "Codebases",
);
const CodebaseWorkspace = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/CodebaseWorkspace")),
  "CodebaseWorkspace",
);
const Papers = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Papers")),
  "Papers",
);
const TrajectoryReviewIndex = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/TrajectoryReviewIndex")),
  "TrajectoryReviewIndex",
);
const TrajectoryReview = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/TrajectoryReview")),
  "TrajectoryReview",
);
const Courses = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Courses")),
  "Courses",
);
const CourseWorkspace = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/CourseWorkspace")),
  "CourseWorkspace",
);
const CourseJoin = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/CourseJoin")),
  "CourseJoin",
);
const Rooms = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/Rooms")),
  "Rooms",
);
const RoomJoin = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/RoomJoin")),
  "RoomJoin",
);
const RoomWorkspace = lazyRouteComponent(
  () => loadRouteChunk(() => import("./pages/RoomWorkspace")),
  "RoomWorkspace",
);
import {
  applyKeatingUiTypography,
  loadKeatingUiSettings,
  subscribeKeatingUiSettings,
} from "./keating/ui-settings";
import { isStaleBuildError, loadRouteChunk } from "./lib/stale-build-recovery";
import { desktopMarketingUrl, isDesktopShell } from "./lib/desktop-navigation";
import { hostedNavigationHref } from "./lib/hosted-navigation";
import { codebaseSearch } from "./keating/codebase/address";
import { paperSearch } from "./keating/papers/address";
import { tutorialRedirectBeforeLoad } from "./lib/tutorial-redirect";
import { blogRedirectBeforeLoad } from "./lib/blog-redirect";
import { AppStatusScreen, RouteLoadingScreen, RouteNotFoundScreen } from "./components/AppStatusScreen";
import { BrowserModelDownloadStatus } from "./components/ModelDownloadBar";
import { KeatingCursors } from "./design-system/cursors";

const PaperGlassOverlay = lazyChunk(() => import("./design-system/shaders/PaperGlassOverlay"), Nothing);

function AppShellOverlay() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  // The lab supplies its own tiled paper behind its editor and output.
  if (path === "/labs/systems" || path === "/labs/systems/") return null;
  if (!APP_ONLY && desktopMarketingUrl(path)) return null;
  return <Suspense fallback={null}><PaperGlassOverlay /></Suspense>;
}

const rootRoute = createRootRoute({
  component: () => <><Outlet /><AppShellOverlay /></>,
  beforeLoad: ({ location, preload }) => {
    if (!APP_ONLY && typeof window !== "undefined" && window.location.hostname === "keating.help") {
      const destination = hostedNavigationHref(location.href, window.location.hostname, false);
      if (destination !== location.href) throw redirect({ href: destination, replace: true });
    }
    if (APP_ONLY && location.pathname === "/") return;
    if (!APP_ONLY && !isDesktopShell()) return;
    const websiteUrl = APP_ONLY && location.pathname === "/coming-up"
      ? null : desktopMarketingUrl(location.href);
    if (!websiteUrl) return;
    if (!preload && location.pathname !== "/") {
      if (isDesktopShell()) window.open(websiteUrl, "_blank", "noopener,noreferrer");
      else window.location.replace(websiteUrl);
    }
    throw redirect({ to: APP_ONLY ? "/" : "/chat", replace: true });
  },
});

const chatSearchSchema = z
  .object({
    settings: z.string().max(128).optional(),
    session: z.string().min(1).max(256).optional(),
    course: z
      .string()
      .min(2)
      .max(96)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
      .optional(),
    courseMode: z.enum(["create", "edit"]).optional(),
    /** A request handed over from a course workspace; lands in the composer. */
    ask: z.string().max(2_000).optional(),
  })
  .passthrough();

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: APP_ONLY ? Chat : Landing,
  validateSearch: APP_ONLY ? chatSearchSchema.parse : undefined,
});

const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat",
  validateSearch: chatSearchSchema.parse,
  component: Chat,
});

const renderingSmokeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rendering-smoke",
  component: RenderingSmoke,
});

const systemsLabRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/labs/systems",
  validateSearch: z.object({ lesson: z.string().optional() }).parse,
  component: SystemsLab,
});

const liveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/live",
  component: Live,
});

const trainingDataRoute = createRoute({ getParentRoute: () => rootRoute, path: "/training-data", component: lazyRouteComponent(() => loadRouteChunk(() => import("./pages/TrainingData")), "TrainingData") });

const usageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/usage",
  component: Usage,
});

const comingUpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/coming-up",
  component: ComingUp,
});

const evolutionDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/usage/evolution/$evolutionId",
  component: EvolutionDetail,
});

const benchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bench",
  component: KeatingBench,
});

const sharedSessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/s/$shareId",
  component: SharedSession,
});

const tutorialRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tutorial",
  beforeLoad: tutorialRedirectBeforeLoad,
});

const blogRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/blog",
  beforeLoad: blogRedirectBeforeLoad,
});

const blogPostRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/blog/$slug",
  beforeLoad: blogRedirectBeforeLoad,
});

const paperReaderRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/paper/read",
  validateSearch: paperSearch.parse,
  component: lazyRouteComponent(() => loadRouteChunk(() => import("./pages/PaperReader")), "PaperReader"),
});

const paperRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/paper",
  component: Paper,
});

const oauthCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/oauth/callback",
  component: OAuthCallback,
});

const downloadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/download",
  component: Download,
});

const termsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/terms",
  component: Terms,
});

const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/privacy",
  component: Privacy,
});

const purchaseWaitlistRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/waitlist/join",
  component: PurchaseWaitlist,
});

const pricingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pricing",
  component: Pricing,
});

const notOrganicCallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/notorganic/callback",
  component: NotOrganicCallback,
});

const learningProfileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/review/learning-profile",
  component: LearningProfile,
});

const publicProfileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/u/$did",
  component: PublicProfile,
});

const selfPacedIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/learn",
  component: SelfPacedIndex,
});

const selfPacedCourseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/learn/$courseId",
  component: SelfPacedCourse,
});

// The closing slash matters: without it the router hands /code itself to the page below.
const codebasesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/code/",
  component: Codebases,
});

// Everything after /code/ is a repository's address on its own forge, so any link there opens here.
const codebaseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/code/$",
  validateSearch: codebaseSearch.parse,
  component: CodebaseWorkspace,
});

const papersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/papers/",
  component: Papers,
});

// Everything after /papers/ is a source and an id, or a link to a paper.
const paperPageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/papers/$",
  validateSearch: paperSearch.parse,
  // Keating's own paper has its own address, and its file is only on the website.
  beforeLoad: ({ params }) => { if (params._splat === "keating/metaharness") throw redirect({ href: hostedNavigationHref("/paper/read", window.location.hostname, APP_ONLY), replace: true }); },
  component: lazyRouteComponent(() => loadRouteChunk(() => import("./pages/PaperReader")), "PaperPage"),
});

/** Keating's own commits used to have one page written by hand. Every commit has a walkthrough now. */
const latestCommitReviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/review/latest-commit",
  beforeLoad: () => { throw redirect({ to: "/code/$", params: { _splat: "Diogenesoftoronto/keating" }, search: { view: "changes" }, replace: true }); },
});

const trajectoryReviewIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/review",
  component: TrajectoryReviewIndex,
});

const trajectoryReviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/review/sessions/$sessionId",
  component: TrajectoryReview,
});

const coursesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/courses",
  component: Courses,
});

const courseJoinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/courses/join/$token",
  component: CourseJoin,
});

const courseWorkspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/courses/$courseId",
  validateSearch: z.object({
    lesson: z.string().min(2).max(96).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/).optional(),
  }).passthrough().parse,
  component: CourseWorkspace,
});

const roomsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rooms",
  component: Rooms,
});

const roomJoinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rooms/join/$token",
  component: RoomJoin,
});

const roomWorkspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rooms/$roomId",
  component: RoomWorkspace,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  chatRoute,
  systemsLabRoute,
  ...(import.meta.env.DEV ? [renderingSmokeRoute] : []),
  liveRoute,
  usageRoute,
  benchRoute,
  trainingDataRoute,
  evolutionDetailRoute,
  sharedSessionRoute,
  oauthCallbackRoute,
  notOrganicCallbackRoute,
  purchaseWaitlistRoute,
  learningProfileRoute,
  publicProfileRoute,
  selfPacedIndexRoute,
  selfPacedCourseRoute,
  coursesRoute,
  courseJoinRoute,
  courseWorkspaceRoute,
  roomsRoute,
  roomJoinRoute,
  roomWorkspaceRoute,
  comingUpRoute,
  trajectoryReviewIndexRoute,
  trajectoryReviewRoute,
  codebasesRoute,
  codebaseRoute,
  papersRoute,
  paperPageRoute,
  latestCommitReviewRoute,
  ...(!APP_ONLY ? [tutorialRoute, blogRoute, blogPostRoute, paperRoute, paperReaderRoute, downloadRoute, termsRoute, privacyRoute, pricingRoute] : []),
]);

// Shown while a lazily-loaded route chunk is in flight (after defaultPendingMs)
// so navigation doesn't flash a blank screen.
function RouteFailure({ error, reset }: ErrorComponentProps) {
  const currentRouter = useRouter();
  const statusCode = Number((error as { status?: number; statusCode?: number }).status
    ?? (error as { statusCode?: number }).statusCode);
  const status = (typeof navigator !== "undefined" && !navigator.onLine) || isStaleBuildError(error) ? "offline"
    : statusCode === 403 ? "403" : statusCode === 404 ? "404" : "500";
  return <AppStatusScreen status={status} onRetry={() => {
    reset();
    void currentRouter.invalidate();
  }} />;
}

const browserHistory = createBrowserHistory();
const router = createRouter({
  routeTree,
  history: browserHistory,
  // A repository on Radicle goes by its id, `rad:z…`, and its address should read like one.
  pathParamsAllowedCharacters: [":"],
  defaultPendingComponent: RouteLoadingScreen,
  defaultNotFoundComponent: () => <RouteNotFoundScreen />,
  defaultErrorComponent: RouteFailure,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function KeatingUiPreferencesSync() {
  const [settings, setSettings] = useState(() => loadKeatingUiSettings());

  useEffect(() => {
    applyKeatingUiTypography(settings.fontFamily);
  }, [settings.fontFamily]);

  useEffect(() => subscribeKeatingUiSettings(setSettings), []);

  return null;
}

export function App() {
	useEffect(() => {
		let disposed = false;
		let stop: (() => void) | undefined;
		void import("./courses/account-session").then(({ startBrowserCourseAccountSession }) => {
			if (!disposed) stop = startBrowserCourseAccountSession();
		});
		return () => { disposed = true; stop?.(); };
	}, []);
	useEffect(() => {
		let disposed = false;
		let stop: (() => void) | undefined;
		void import("./keating/sync/chat-sync-runtime").then(({ startBrowserChatSync }) => {
			if (!disposed) stop = startBrowserChatSync();
		}).catch(() => { /* Local chats remain available if account sync cannot start. */ });
		return () => { disposed = true; stop?.(); };
	}, []);
	useEffect(() => {
		let disposed = false;
		let stop: (() => void) | undefined;
		void import("./keating/storage-upkeep").then(({ startStorageUpkeep }) => {
			if (!disposed) stop = startStorageUpkeep();
		}).catch(() => { /* The next visit does it. */ });
		return () => { disposed = true; stop?.(); };
	}, []);
  useEffect(() => {
    if (!window.keatingDesktop) return;
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void import("./keating/oauth").then(({ subscribeDesktopOAuthCallback, OAUTH_MESSAGE_CHANNEL }) => {
      if (disposed) return;
      // Keep receiving browser approvals when settings is closed or routes change.
      unsubscribe = subscribeDesktopOAuthCallback(result => {
        window.dispatchEvent(new MessageEvent("message", {
          origin: window.location.origin,
          data: { type: OAUTH_MESSAGE_CHANNEL, ...result },
        }));
      });
    });
    return () => { disposed = true; unsubscribe?.(); };
  }, []);
  return (
    <>
      <KeatingUiPreferencesSync />
      <KeatingCursors />
      <RouterProvider router={router} />
      <BrowserModelDownloadStatus />
    </>
  );
}
