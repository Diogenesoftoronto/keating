import { afterEach, describe, expect, it } from "bun:test";
import { AppLink } from "../components/AppLink";
import { applicationRootHref, hostedNavigationHref, isApplicationPath } from "../lib/hosted-navigation";

const originalWindow = globalThis.window;
afterEach(() => { globalThis.window = originalWindow; });

describe("hosted site and application navigation", () => {
  it.each(["/reports/teaching-interfaces/index.html", "/reports/teaching-interfaces/jev-pairs/index.html?source=demo#production-comparison"])("opens the public report %s through the shared document route", path => {
    const share = "/s" + path;
    for (const [host, appOnly] of [["chat.keating.help", false], ["keating.help", false], ["localhost", true]] as const) {
      expect(hostedNavigationHref(path, host, appOnly)).toBe("https://keating.help" + share);
      expect(hostedNavigationHref(share, host, appOnly)).toBe("https://keating.help" + share);
    }
    expect(isApplicationPath(share)).toBe(false);
    expect(hostedNavigationHref(path, "localhost", false)).toBe(path);
  });
  it("keeps ordinary shares and similarly named paths on their original routes", () => {
    expect(hostedNavigationHref("/s/abcd1234", "keating.help", false)).toBe("https://chat.keating.help/s/abcd1234");
    expect(hostedNavigationHref("/reports/teaching-interfaces-old/index.html", "chat.keating.help", false)).toBe("/reports/teaching-interfaces-old/index.html");
  });
  it("keeps the website root on the website", () => {
    expect(hostedNavigationHref("/", "keating.help", false)).toBe("/");
    expect(applicationRootHref("keating.help", false)).toBe("https://chat.keating.help/");
  });
  it.each(["/chat", "/usage", "/bench", "/courses/example", "/coming-up", "/live", "/review/sessions/id", "/papers/doi/10.1371/journal.pone.0120644?view=read", "/join/code"])("opens site application link %s on the app origin", path => {
    expect(isApplicationPath(path)).toBe(true);
    expect(hostedNavigationHref(path, "keating.help", false)).toBe(`https://chat.keating.help${path === "/chat" ? "/" : path}`);
  });
  it("treats a room invitation as an application link", () => {
    const path = "/rooms/join/AbC_123-token";
    const link = `${path}?from=email#top`;
    expect(isApplicationPath(link)).toBe(true);
    expect(hostedNavigationHref(link, "keating.help", false)).toBe(`https://chat.keating.help${link}`);
    expect(hostedNavigationHref(link, "chat.keating.help", true)).toBe(link);
    expect(hostedNavigationHref(link, "localhost", true)).toBe(link);
    expect(hostedNavigationHref(link, "localhost", false)).toBe(link);
  });
  it.each(["/rooms", "/rooms/room_0123456789abcdef0123456789abcdef"])("accepts %s as an application path and leaves a link to it on its host", path => {
    const link = `${path}?from=email#top`;
    expect(isApplicationPath(link)).toBe(true);
    for (const [host, appOnly] of [["keating.help", false], ["chat.keating.help", true], ["chat.keating.help", false], ["localhost", true], ["localhost", false]] as const) {
      expect(hostedNavigationHref(link, host, appOnly)).toBe(link);
    }
  });
  it.each(["/rooms/", "/roomsx", "/rooms/room_", "/rooms/room_0123456789abcdef", "/rooms/room_0123456789abcdef0123456789abcdeF", "/rooms/room_0123456789abcdef0123456789abcdef/extra", "/rooms/room_0123456789abcdef0123456789abcdef/", "//other.test/rooms", "/rooms/room-id", "/rooms/join", "/rooms/join/", "/rooms/join/token/extra", "/rooms/join/token/", "/rooms/join/%2F%2Fother.test", "/rooms/join/token%5C..", "/rooms/join/to.ken", "/rooms/joined/token", "//other.test/rooms/join/token"])("leaves %s on its current host", path => {
    expect(isApplicationPath(path)).toBe(false);
    expect(hostedNavigationHref(path, "keating.help", false)).toBe(path);
  });
  it("keeps direct chat root and compatible query links on the application", () => {
    expect(applicationRootHref("chat.keating.help", true)).toBe("/");
    expect(hostedNavigationHref("/chat?session=abc#turn", "chat.keating.help", true)).toBe("/?session=abc#turn");
    expect(hostedNavigationHref("/courses/example", "chat.keating.help", true)).toBe("/courses/example");
  });
  it.each(["/pricing", "/download", "/paper", "/paper/read?page=4", "/terms", "/privacy"])("opens app public link %s on the apex", path => {
    expect(hostedNavigationHref(path, "chat.keating.help", true)).toBe(`https://keating.help${path}`);
  });
  it("keeps development routes local and external URLs untouched", () => {
    expect(hostedNavigationHref("/chat", "localhost", false)).toBe("/chat");
    expect(hostedNavigationHref("/courses", "localhost", false)).toBe("/courses");
    expect(hostedNavigationHref("//other.test/chat", "keating.help", false)).toBe("//other.test/chat");
  });
  it("preserves course handoff params and search when crossing origins", () => {
    globalThis.window = { location: { hostname: "keating.help" } } as unknown as Window & typeof globalThis;
    const link = AppLink({ to: "/chat", search: { ask: "Build a course?", courseMode: "create" } } as unknown as Parameters<typeof AppLink>[0]);
    const url = new URL(link.props.to);
    expect(url.origin).toBe("https://chat.keating.help");
    expect(url.pathname).toBe("/");
    expect(url.searchParams.get("ask")).toBe("Build a course?");
    expect(url.searchParams.get("courseMode")).toBe("create");
    const course = AppLink({ to: "/courses/$courseId", params: { courseId: "biology" } } as unknown as Parameters<typeof AppLink>[0]);
    expect(course.props.to).toBe("https://chat.keating.help/courses/biology");
  });
});
