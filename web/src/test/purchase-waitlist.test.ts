import { expect, test } from "bun:test";
import { APP_ORIGIN, WEBSITE_ORIGIN } from "../lib/hosted-navigation";
import {
  joinAccountWaitlist, purchaseWaitlistEntryUrl, purchaseWaitlistUrl, waitlistOffer,
} from "../notorganic-provider/purchase-waitlist";

test("pricing opens the waitlist on the origin that can use the existing account", () => {
  const path = "/waitlist/join?intent=credits&offerId=keating_pack_25";
  expect(purchaseWaitlistEntryUrl("credits", "keating_pack_25", true, WEBSITE_ORIGIN)).toBe(path);
  expect(purchaseWaitlistEntryUrl("credits", "keating_pack_25", false, WEBSITE_ORIGIN)).toBe(APP_ORIGIN + path);
  expect(purchaseWaitlistEntryUrl("credits", "keating_pack_25", true, APP_ORIGIN)).toBe(path);
  expect(purchaseWaitlistEntryUrl("credits", "keating_pack_25", false, "http://localhost:5173")).toBe(path);
});

test("a waitlist link must select an actual Keating offer of the requested kind", () => {
  expect(waitlistOffer(new URLSearchParams("intent=credits&offerId=keating_pack_25"))?.label).toBe("$25 of Keating credit");
  expect(waitlistOffer(new URLSearchParams("intent=subscription&offerId=keating_personal_v2"))?.label).toBe("Keating Personal");
  for (const query of ["", "intent=credits", "intent=setup&offerId=keating_personal_v2", "intent=subscription&offerId=keating_pack_10"]) {
    expect(waitlistOffer(new URLSearchParams(query))).toBeNull();
  }
});

test("joining submits only the selected offer and requires a saved acknowledgement", async () => {
  const selection = waitlistOffer(new URLSearchParams("intent=credits&offerId=keating_pack_25"))!;
  const request = async (path: string, init: RequestInit = {}) => {
    expect(path).toBe("/v1/waitlist");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ intent: "credits", offerId: "keating_pack_25" });
    return Response.json({ saved: true }, { status: 202 });
  };
  expect(await joinAccountWaitlist({ request }, selection)).toBe("joined");
  for (const status of [401, 403, 404, 409]) {
    expect(await joinAccountWaitlist({ request: async () => new Response(null, { status }) }, selection)).toBe("hosted");
  }
  expect(purchaseWaitlistUrl(selection.intent, selection.offerId))
    .toBe("https://id.notorganic.info/waitlist?product=keating&intent=credits&offerId=keating_pack_25");
  expect(new URL(purchaseWaitlistUrl(selection.intent, selection.offerId, true)).searchParams.get("address")).toBe("other");
  for (const status of [200, 202, 429, 503]) {
    await expect(joinAccountWaitlist({ request: async () => Response.json({ saved: false }, { status }) }, selection)).rejects.toThrow();
  }
});
