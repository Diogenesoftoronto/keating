import { useEffect, useRef, useState, type FormEvent } from "react";
import { usePostHog } from "@posthog/react";
import { KeatingGlyph } from "../design-system/glyphs";
import { openAddress, whatOpens, type Opens } from "../lib/landing-address";
import type { LandingTutor } from "../lib/landing-tutor";
import { unreadAddress } from "./LandingAddress";
import {
  firstLessonDraft, firstLessons, isLessonExample, maxAnswerLength, maxEntryLength, maxFollowUps,
  type FirstLessonMode, type PracticeTurn,
} from "./landing-first-lessons";

type Source = "example" | "guided" | "connected" | "device";
type Exchange = {
  input: string;
  turns: PracticeTurn[];
  question: string;
  source: Source;
  choices?: readonly { answer: string; next: string }[];
};
const speaker: Record<Source, string> = {
  example: "Keating · Example", guided: "Guided practice", connected: "Keating · Live tutor", device: "Keating · On this device",
};
const recognized: Record<Opens, { note: string; button: string }> = {
  repository: { note: "That is a repository. Keating will draw a map of it and ask you about it.", button: "Open this repository" },
  paper: { note: "That is a paper. Keating will open it and ask what you think they found.", button: "Open this paper" },
};
const providerFailure = "The tutor couldn’t finish this turn. Try again or use guided practice.";

export function LandingFirstTurn({ mode, active, onContinue }: {
  mode: FirstLessonMode; active: boolean; onContinue: (draft: string) => void;
}) {
  const config = firstLessons[mode];
  const [entry, setEntry] = useState("");
  const [exchange, setExchange] = useState<Exchange>();
  const [answer, setAnswer] = useState("");
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [access, setAccess] = useState<LandingTutor["kind"]>();
  const controller = useRef<AbortController | null>(null);
  const checking = useRef<Promise<LandingTutor> | null>(null);
  const prompt = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const fieldId = "landing-first-" + mode;
  const posthog = usePostHog();
  /** Somebody who has an address looks for the first field they see. */
  const address = mode === "topic" && !exchange ? whatOpens(entry) : undefined;

  useEffect(() => {
    if (!active) setBusy(false);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [active]);

  function availableTutor() {
    if (!checking.current) {
      checking.current = import("../lib/landing-tutor").then(module => module.getLandingTutor()).then(tutor => {
        setAccess(tutor.kind);
        return tutor;
      }).finally(() => { checking.current = null; });
    }
    return checking.current;
  }

  function checkAccess() {
    if (!access) void availableTutor().catch(() => { /* A submission can retry discovery. */ });
  }

  function focusField() {
    requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")?.focus());
  }

  function show(next: Exchange) {
    setExchange(next);
    setAnswer("");
    setError("");
    setWriting(false);
    requestAnimationFrame(() => prompt.current?.focus({ preventScroll: true }));
  }

  function tryExample() {
    setEntry(current => current.trim() ? current : config.sample);
    show({ input: config.sample, turns: [], question: config.first, source: "example", choices: config.choices });
  }

  function submission(): { input: string; turns: PracticeTurn[] } | undefined {
    const input = (exchange?.input ?? entry).trim();
    if (!input || (exchange && !answer.trim())) {
      setError(exchange ? "Write a reply first." : "Write a few words or try an example.");
      focusField();
      return;
    }
    return {
      input,
      turns: exchange ? [...exchange.turns, { question: exchange.question, answer: answer.trim() }] : [],
    };
  }

  function guide(input: string, turns: PracticeTurn[]) {
    if (!turns.length && isLessonExample(mode, input)) {
      show({ input, turns, question: config.first, source: "example", choices: config.choices });
    } else {
      show({ input, turns, question: config.practice[turns.length], source: "guided" });
    }
  }

  async function openEntry(kind: Opens) {
    setBusy(true);
    const wrong = await openAddress(kind, entry).catch(() => unreadAddress);
    if (!wrong) posthog?.capture("landing_address_opened", { kind, source: "topic" });
    setError(wrong ?? "");
    setBusy(false);
  }

  async function ask(event: FormEvent) {
    event.preventDefault();
    if (controller.current || busy) return;
    if (address) return openEntry(address);
    const request = submission();
    if (!request || request.turns.length > maxFollowUps) return;
    const pending = new AbortController();
    controller.current = pending;
    setError("");
    setBusy(true);
    try {
      const tutor = await availableTutor();
      if (pending.signal.aborted) return;
      if (tutor.kind === "unavailable") {
        guide(request.input, request.turns);
      } else {
        const question = await tutor.reply({ mode, ...request }, pending.signal);
        if (!pending.signal.aborted) show({ ...request, question, source: tutor.kind });
      }
    } catch (cause) {
      if (pending.signal.aborted) return;
      if (cause instanceof Error && "kind" in cause && cause.kind === "unavailable") {
        setAccess("unavailable");
        guide(request.input, request.turns);
      } else {
        setError(providerFailure);
      }
    } finally {
      if (controller.current === pending) {
        controller.current = null;
        setBusy(false);
      }
    }
  }

  function cancel() {
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
    focusField();
  }

  function editEntry() {
    setExchange(undefined);
    setAnswer("");
    setError("");
    focusField();
  }

  function continueInChat() {
    if (!exchange) return;
    const turns = [...exchange.turns, { question: exchange.question, answer: answer.trim() }];
    onContinue(firstLessonDraft(mode, exchange.input, turns));
  }

  const choices = writing ? undefined : exchange?.choices;
  const canRetry = error === providerFailure;
  const canReply = !exchange || exchange.turns.length < maxFollowUps;
  const showConnection = !busy && canReply && !choices && (exchange ? answer.trim() : entry.trim());
  const connectionText = address ? recognized[address].note
    : access === "connected" ? "Uses your connected model."
    : access === "device" ? "Uses a model on this device."
    : access === "unavailable" ? "Guided practice is available in this browser."
    : "Uses your connected model when available.";
  const inputProps = {
    id: fieldId, value: entry, maxLength: maxEntryLength, placeholder: config.placeholder,
    onFocus: checkAccess, readOnly: busy, required: true, autoComplete: "off",
  };

  return <div className="lp-first-turn ph-no-capture" data-mode={mode} data-source={exchange?.source}>
    <form ref={form} onSubmit={ask} aria-busy={busy}>
      {!exchange ? <>
        <label className="lp-first-label" htmlFor={fieldId}>{config.label}</label>
        {mode === "sentence"
          ? <textarea {...inputProps} rows={3} onChange={event => { setEntry(event.target.value); setError(""); }} />
          : <input {...inputProps} type="text" onChange={event => { setEntry(event.target.value); setError(""); }} />}
      </> : <>
        <div className="lp-first-byline"><span className="lp-first-label">{config.label}</span>
          <button className="lp-first-link" type="button" disabled={busy} onClick={editEntry}>Edit {mode}</button></div>
        <p className="lp-first-quote">{exchange.input}</p>
        {exchange.turns.length > 0 && <details className="lp-first-history">
          <summary>{exchange.turns.length === 1 ? "Your first reply" : "Your earlier replies"}</summary>
          {exchange.turns.map((turn, i) => <div key={i}><p>{turn.question}</p><blockquote>{turn.answer}</blockquote></div>)}
        </details>}
        <div className="lp-first-question">
          <span className="lp-first-source">{speaker[exchange.source]}</span>
          <p className="lp-tutor-question" ref={prompt} tabIndex={-1}>{exchange.question}</p>
        </div>
        {choices && <div className="lp-first-choices" role="group" aria-label="Try a reply">
          {choices.map(choice => <button type="button" className="k-button k-line" key={choice.answer}
            onClick={() => show({ input: exchange.input, source: "example", question: choice.next,
              turns: [...exchange.turns, { question: exchange.question, answer: choice.answer }] })}>{choice.answer}</button>)}
          <button type="button" className="lp-first-link" onClick={() => { setWriting(true); focusField(); }}>Use my own words</button>
        </div>}
        {!choices && canReply && <div className="lp-first-reply">
          <label className="lp-first-label" htmlFor={fieldId + "-reply"}>Your reply</label>
          <textarea id={fieldId + "-reply"} rows={2} value={answer} maxLength={maxAnswerLength} readOnly={busy}
            required placeholder="I think…" onFocus={checkAccess}
            onChange={event => { setAnswer(event.target.value); setError(""); }} />
        </div>}
      </>}
      {error && <p className="lp-first-error" role="alert">{error}</p>}
      {showConnection && <p className="lp-first-note">{connectionText}</p>}
      {busy ? <div className="lp-first-actions">
        <span role="status">{address ? "Opening…" : "Keating is thinking…"}</span>
        {!address && <button className="lp-first-link" type="button" onClick={cancel}>Cancel</button>}
      </div> : <div className="lp-first-actions">
        {!choices && canReply && <button type="submit" className="k-button k-accent">
          {canRetry ? "Try again" : exchange ? "Reply" : address ? recognized[address].button : config.button}<KeatingGlyph name="right" size={15} />
        </button>}
        {!exchange && <button className="lp-first-link" type="button" onClick={tryExample}>Try an example</button>}
        {canRetry && <button type="button" className="lp-first-link" onClick={() => {
          const request = submission();
          if (request) guide(request.input, request.turns);
        }}>Use guided practice</button>}
        {exchange && <button type="button" className={canReply ? "lp-first-link" : "k-button k-accent"} onClick={continueInChat}>
          Continue in chat <KeatingGlyph name="right" size={14} /></button>}
      </div>}
    </form>
  </div>;
}
