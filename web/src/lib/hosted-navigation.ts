export const WEBSITE_ORIGIN = "https://keating.help";
export const APP_ORIGIN = "https://chat.keating.help";
export const TEACHING_REPORTS_PATH = "/reports/teaching-interfaces";
export const SHARED_TEACHING_REPORTS_PATH = `/s${TEACHING_REPORTS_PATH}`;
export const TEACHING_INTERFACES_REPORT_PATH = `${TEACHING_REPORTS_PATH}/index.html`;

const PUBLIC_PATHS = new Set(["/", "/download", "/pricing", "/paper", "/terms", "/privacy"]);
const APP_PATHS = new Set(["/chat", "/usage", "/bench", "/courses", "/coming-up", "/live", "/training-data", "/review", "/s", "/u", "/l", "/learn", "/join", "/labs/systems"]);
// Only room invitations: sign-in must return to them. /rooms and room workspaces keep their host.
const ROOM_INVITE_PATH = /^\/rooms\/join\/[A-Za-z0-9_-]+$/;

function isTeachingReport(pathname: string): boolean {
  return pathname === TEACHING_REPORTS_PATH || pathname.startsWith(TEACHING_REPORTS_PATH + "/");
}

export function isApplicationPath(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0];
  if (pathname.startsWith("/s/") && isTeachingReport(pathname.slice(2))) return false;
  if (ROOM_INVITE_PATH.test(pathname)) return true;
  return APP_PATHS.has(pathname) || [...APP_PATHS].some(base => pathname.startsWith(`${base}/`));
}

/** Resolve only first-party relative destinations; local development stays local. */
export function hostedNavigationHref(path: string, hostname: string, appOnly: boolean): string {
  if (!path.startsWith("/") || path.startsWith("//")) return path;
  const pathname = path.split(/[?#]/, 1)[0];
  const suffix = path.slice(pathname.length);
  const reportPath = pathname.startsWith("/s/") ? pathname.slice(2) : pathname;
  if (isTeachingReport(reportPath) && (appOnly || hostname === "keating.help" || hostname === "chat.keating.help")) {
    // Even older service workers send /s/ document requests to the server.
    return `${WEBSITE_ORIGIN}/s${reportPath}${suffix}`;
  }
  if (hostname === "keating.help" && isApplicationPath(path)) {
    return `${APP_ORIGIN}${pathname === "/chat" ? "/" : pathname}${suffix}`;
  }
  if (appOnly || hostname === "chat.keating.help") {
    if (pathname === "/chat") return `/${suffix}`;
    if (pathname !== "/" && PUBLIC_PATHS.has(pathname)) return `${WEBSITE_ORIGIN}${path}`;
  }
  return path;
}

export function applicationRootHref(hostname: string, appOnly: boolean): string {
  return hostname === "keating.help" ? `${APP_ORIGIN}/` : appOnly || hostname === "chat.keating.help" ? "/" : "/chat";
}
