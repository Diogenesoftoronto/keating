import { describe, expect, it } from "bun:test";
import { H3 } from "h3";
import { routeRules } from "h3/rules";
import { proxy } from "h3/rules/proxy";
import config, { teachingReportRouteRules } from "../../nitro.config";
import { webBuildTarget } from "../../scripts/web-build-target";
import { hostedNavigationHref } from "../lib/hosted-navigation";

const original = "/reports/teaching-interfaces/jev-pairs/index.html";
const share = "/s" + original;

function server(target: "app" | "site") {
  return new H3().use(routeRules(teachingReportRouteRules(target), { handlers: { proxy } }))
    .get(original, event => new Response("Four drafts, two pairs, one reply", {
      headers: { "content-type": "text/html", "x-report-search": event.url.search },
    }))
    .get("/reports/teaching-interfaces/jev-pairs/minimax-flash/final-evidence.json", () => ({ study: "classroom" }))
    .get("/s/**", () => "Session share");
}

describe("server delivery of shared teaching reports", () => {
  it("registers the current build target's report rules in Nitro", () => {
    expect(config.routeRules).toMatchObject(teachingReportRouteRules(webBuildTarget()));
  });

  it("loads the original document and its relative evidence under the legacy worker's /s/ navigation exclusion", async () => {
    const site = server("site");
    const link = new URL(hostedNavigationHref(original + "?a=1&a=2#production-comparison", "chat.keating.help", true));
    expect(link.pathname).toBe(share);
    expect(link.hash).toBe("#production-comparison");
    const document = await site.request(link.href);
    expect(document.status).toBe(200);
    expect(document.headers.get("x-report-search")).toBe("?a=1&a=2");
    expect(await document.text()).toBe("Four drafts, two pairs, one reply");
    const evidence = await site.request(new URL("minimax-flash/final-evidence.json", link).href);
    expect(await evidence.json()).toEqual({ study: "classroom" });
    expect((await site.request(new URL("missing.png", link).href)).status).toBe(404);
    expect(await (await site.request("/s/session123")).text()).toBe("Session share");
  });

  it.each(["GET", "HEAD"])("redirects direct and shared classroom %s URLs to the public document", async method => {
    const app = server("app");
    for (const path of [original, share]) {
      const response = await app.request("https://chat.keating.help" + path + "?a=1&a=2", { method });
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("https://keating.help" + share + "?a=1&a=2");
    }
  });

  it("keeps non-reading requests and session shares out of the report redirect", async () => {
    const app = server("app");
    expect((await app.request(original, { method: "POST" })).headers.get("location")).toBeNull();
    expect(await (await app.request("/s/session123")).text()).toBe("Session share");
  });
});
