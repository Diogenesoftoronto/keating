import { Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import "./landing-example.css";

/** Holds the place of a live piece of the app, and fetches it once the visitor comes near. */
export function LandingExample({ className, children }: { className: string; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") { setNear(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setNear(true);
      observer.disconnect();
    }, { rootMargin: "100% 0px" });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={host} className={"lp-example " + className}>{near && <Suspense fallback={null}>{children}</Suspense>}</div>;
}

/** What an example shows, cut from the real thing by a script and published with the site. */
export function useExample<T>(address: string): { example?: T; failed: boolean } {
  const [example, setExample] = useState<T>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const leaving = new AbortController();
    fetch(address, { signal: leaving.signal }).then(answer => answer.ok ? answer.json() : Promise.reject(answer.status))
      .then(setExample, () => { if (!leaving.signal.aborted) setFailed(true); });
    return () => leaving.abort();
  }, [address]);
  return { example, failed };
}

/** Keating's question about the example, in the margin beside it. */
export function MarginQuestion({ question, choices, tried, hint, choose, show }: {
  question: string; choices: ReadonlyArray<{ id: string; label: string }>;
  /** A choice that was wrong. */
  tried?: string;
  hint: ReactNode; choose(id: string): void; show(): void;
}) {
  const asked = useId();
  return <div className="lp-margin-ask">
    <p className="lp-tutor-question" id={asked}>{question}</p>
    <div role="group" aria-labelledby={asked}>{choices.map(({ id, label }) =>
      <button key={id} type="button" className="k-button k-line" data-tried={tried === id || undefined} onClick={() => choose(id)}>{label}</button>)}</div>
    <p className="lp-margin-hint" role="status">{hint}</p>
    <button type="button" className="lp-first-link" onClick={show}>Show me</button>
  </div>;
}

/** What settles it. The button that was pressed is gone, so this takes its place for the keyboard and a screen reader. */
export function MarginAnswer({ children }: { children: ReactNode }) {
  const told = useRef<HTMLDivElement>(null);
  useEffect(() => told.current!.focus({ preventScroll: true }), []);
  return <div className="lp-margin-told" ref={told} tabIndex={-1}>{children}</div>;
}
