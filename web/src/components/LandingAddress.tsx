import { useId, useState, type FormEvent, type ReactNode } from "react";
import { usePostHog } from "@posthog/react";
import { KeatingGlyph } from "../design-system/glyphs";
import { loadAddressReader, openAddress, whatOpens, type Opens } from "../lib/landing-address";

export const unreadAddress = "That did not load. Check your connection and try again.";

const taken: Record<Opens, { example: string; help: string }> = {
  repository: {
    example: "github.com/owner/repository",
    help: "Any public repository on GitHub, Tangled or Radicle. A link to one file, commit or pull request works too.",
  },
  paper: {
    example: "arxiv.org/abs/1602.03837",
    help: "A link to arXiv, bioRxiv or PubMed, a DOI, or any PDF on the web. If the paper is not free to read, you can open your own copy.",
  },
};

/** Paste the address of a repository or a paper, and Keating opens it. `source` tells apart the places on the page this is offered. */
export function LandingAddress({ kind, source, label, children }: { kind: Opens; source: "opening" | "codebases" | "papers"; label: string; children?: ReactNode }) {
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
      // A paper pasted where a repository was asked for is still a paper.
      const found = whatOpens(address) ?? kind;
      const wrong = await openAddress(found, address);
      if (wrong) setProblem(wrong);
      else posthog?.capture("landing_address_opened", { kind: found, source });
    } catch {
      setProblem(unreadAddress);
    } finally {
      setBusy(false);
    }
  }

  return <form className="lp-address ph-no-capture" onSubmit={open} noValidate>
    <label className="lp-first-label" htmlFor={field}>{label}</label>
    <input id={field} type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false}
      placeholder={taken[kind].example} value={address} aria-invalid={problem ? true : undefined} aria-describedby={field + "-help"}
      onFocus={() => void loadAddressReader().catch(() => { /* Opening tries again. */ })}
      onChange={event => { setAddress(event.target.value); setProblem(""); }} />
    <p id={field + "-help"} className={problem ? "lp-first-error" : "lp-first-note"} role={problem ? "alert" : undefined}>
      {problem || taken[kind].help}</p>
    <div className="lp-first-actions">
      <button type="submit" className="k-button k-accent" aria-disabled={busy || undefined}>{busy ? "Opening…" : "Open it"}<KeatingGlyph name="right" size={15} /></button>
      {children}
    </div>
  </form>;
}
