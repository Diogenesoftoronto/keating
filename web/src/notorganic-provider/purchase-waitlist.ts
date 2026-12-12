import { SERVICE_ENDPOINTS } from "@keating/runtime-config";
import { APP_ORIGIN, WEBSITE_ORIGIN } from "../lib/hosted-navigation";
import { getNotOrganicPack } from "./packs";
import { KEATING_PERSONAL_PLAN } from "./plans";
import type { NotOrganicPublicClient } from "./public-client";

export function purchaseWaitlistUrl(intent: "setup" | "subscription" | "credits", offerId = "", otherAddress = false) {
  const query = new URLSearchParams({ product: "keating", intent });
  if (offerId) query.set("offerId", offerId);
  if (otherAddress) query.set("address", "other");
  return `${SERVICE_ENDPOINTS.notorganic.waitlist}?${query}`;
}

export function purchaseWaitlistEntryUrl(
  intent: "subscription" | "credits",
  offerId: string,
  connected: boolean,
  origin = globalThis.location?.origin,
): string {
  const path = `/waitlist/join?${new URLSearchParams({ intent, offerId })}`;
  // Pricing lives on the website. Most learners signed in on the chat origin,
  // which is the only origin that can use their existing device-bound grant.
  return !connected && origin === WEBSITE_ORIGIN ? APP_ORIGIN + path : path;
}

export function waitlistOffer(search: URLSearchParams) {
  const intent = search.get("intent");
  const offerId = search.get("offerId") ?? "";
  if (intent === "subscription" && offerId === KEATING_PERSONAL_PLAN.id) {
    return { intent, offerId, label: "Keating Personal" } as const;
  }
  const pack = getNotOrganicPack(offerId);
  if (intent === "credits" && pack) return { intent, offerId, label: `$${pack.priceUsd} of Keating credit` } as const;
  return null;
}

export async function joinAccountWaitlist(
  client: Pick<NotOrganicPublicClient, "request">,
  offer: NonNullable<ReturnType<typeof waitlistOffer>>,
): Promise<"joined" | "hosted"> {
  const response = await client.request("/v1/waitlist", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ intent: offer.intent, offerId: offer.offerId }),
  });
  if ([401, 403, 404, 409].includes(response.status)) return "hosted";
  if (response.status === 202 && (await response.json()).saved === true) return "joined";
  throw new Error(response.status === 429
    ? "You’ve made several requests. Try again in 15 minutes."
    : "We couldn’t save your request. Try again or use the hosted form.");
}
