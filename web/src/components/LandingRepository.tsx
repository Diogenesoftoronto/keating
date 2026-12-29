import { useId, useState, type FormEvent, type ReactNode } from "react";
import { usePostHog } from "@posthog/react";
import { KeatingGlyph } from "../design-system/glyphs";
import { loadAddressReader, openRepository } from "../lib/landing-repository";

export const unreadAddress = "That did not load. Check your connection and try again.";

/** Paste the address of a repository, and Keating opens it. `source` tells apart the places on the page this is offered. */
export function LandingRepository({ source, label, children }: { source: "opening" | "map"; label: string; children?: ReactNode }) {
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useId();
  const posthog = usePostHog();

  async function open(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const wrong = await openRepository(address);
      if (wrong) setProblem(wrong);
      else posthog?.capture("landing_codebase_opened", { source });
    } catch {
      setProblem(unreadAddress);
    } finally {
      setBusy(false);
    }
  }

  return <form className="lp-repository ph-no-capture" onSubmit={open} noValidate>
    <label className="lp-first-label" htmlFor={field}>{label}</label>
    <input id={field} type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false}
      placeholder="github.com/owner/repository" value={address} aria-invalid={problem ? true : undefined} aria-describedby={field + "-help"}
      onFocus={() => void loadAddressReader().catch(() => { /* Opening tries again. */ })}
      onChange={event => { setAddress(event.target.value); setProblem(""); }} />
    <p id={field + "-help"} className={problem ? "lp-first-error" : "lp-first-note"} role={problem ? "alert" : undefined}>
      {problem || "Any public repository on GitHub, Tangled or Radicle. A link to one file, commit or pull request works too."}</p>
    <div className="lp-first-actions">
      <button type="submit" className="k-button k-accent" aria-disabled={busy || undefined}>{busy ? "Opening…" : "Open it"}<KeatingGlyph name="right" size={15} /></button>
      {children}
    </div>
  </form>;
}
