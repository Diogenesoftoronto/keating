import { useEffect, useRef, useState } from "react";
import { useRouterState } from "@tanstack/react-router";
import { Nav } from "../components/Nav";
import { WEBSITE_ORIGIN } from "../lib/hosted-navigation";
import { NotOrganicPublicClient, publicClientConfig } from "../notorganic-provider/public-client";
import { joinAccountWaitlist, purchaseWaitlistUrl, waitlistOffer } from "../notorganic-provider/purchase-waitlist";
import "./notorganic-callback.css";

export function PurchaseWaitlist() {
  const search = useRouterState({ select: state => state.location.searchStr });
  return <WaitlistForm key={search} search={search} />;
}

function WaitlistForm({ search }: { search: string }) {
  const offer = waitlistOffer(new URLSearchParams(search));
  const hostedUrl = offer && purchaseWaitlistUrl(offer.intent, offer.offerId);
  const manualUrl = offer && purchaseWaitlistUrl(offer.intent, offer.offerId, true);
  const [client] = useState(() => {
    try {
      const config = publicClientConfig();
      const connection = config && new NotOrganicPublicClient(config);
      return connection?.getSession() ? connection : null;
    } catch { return null; }
  });
  const [state, setState] = useState<"ready" | "saving" | "joined">("ready");
  const [error, setError] = useState("");
  const pending = useRef(false);
  useEffect(() => {
    if (!client && hostedUrl) window.location.replace(hostedUrl);
  }, [client, hostedUrl]);

  async function join() {
    if (!client || !offer || !manualUrl || pending.current) return;
    pending.current = true;
    setState("saving");
    setError("");
    try {
      if (await joinAccountWaitlist(client, offer) === "hosted") window.location.replace(manualUrl);
      else setState("joined");
    } catch (cause) {
      if (!client.getSession()) { window.location.replace(manualUrl); return; }
      setState("ready");
      setError(cause instanceof Error ? cause.message : "We couldn’t save your request. Try again.");
    } finally {
      pending.current = false;
    }
  }

  return <div className="retro-layout retro-page">
    <Nav />
    <main className="notorganic-callback">
      <section aria-labelledby="waitlist-title">
        <h1 id="waitlist-title" className="notorganic-callback-title">{!offer ? "Choose a waitlist" : state === "joined" ? "You’re on the list" : offer.label}</h1>
        {!offer ? <p className="connection-message">Choose a plan or credit pack on the pricing page.</p>
          : state === "joined" ? <p className="connection-message" role="status">We’ll email you when {offer.label} is available.</p>
          : !client ? <p className="connection-message" role="status">Opening the waitlist form…</p>
          : <p className="connection-message">Join the waitlist to hear when {offer.label} is available. We’ll use your verified Not Organic account email.</p>}
        {error && <p className="connection-message" role="alert">{error}</p>}
        <div className="connection-actions">
          {offer && client && state !== "joined" && <button type="button" className="connection-primary" disabled={state === "saving"} onClick={() => void join()}>{state === "saving" ? "Joining…" : "Join the waitlist"}</button>}
          {manualUrl && client && state !== "joined" && <a href={manualUrl}>Use another email address</a>}
          {hostedUrl && !client && <a href={hostedUrl}>Open the hosted form</a>}
          <a href={`${WEBSITE_ORIGIN}/pricing`}>Back to pricing</a>
        </div>
      </section>
    </main>
  </div>;
}
