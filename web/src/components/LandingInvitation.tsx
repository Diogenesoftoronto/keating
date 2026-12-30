import { useEffect, useState } from "react";
import { usePostHog } from "@posthog/react";
import { continueLandingDraft } from "../lib/landing-draft";
import { CoolingPrediction } from "./CoolingPrediction";
import { KeatingBot, type KeatingBotState } from "./KeatingBot";
import { LandingAddress } from "./LandingAddress";
import { LandingFirstTurn } from "./LandingFirstTurn";
import { invitationModes, openings, type InvitationMode } from "./landing-first-lessons";
import "./landing-invitation.css";

function activityFromHash(): InvitationMode | undefined {
  const id = typeof window === "undefined" ? "" : window.location.hash.slice(1);
  if (!id) return "topic";
  return invitationModes.find(mode => openings[mode].id === id);
}

const poses: Partial<Record<InvitationMode, KeatingBotState>> = { codebase: "coding", paper: "reading", sentence: "reading" };

export function LandingInvitation() {
  const [activity, setActivity] = useState<InvitationMode>(() => activityFromHash() ?? "topic");
  const posthog = usePostHog();
  const current = openings[activity];

  useEffect(() => {
    function syncActivity() {
      const target = activityFromHash();
      if (target) setActivity(target);
    }
    window.addEventListener("hashchange", syncActivity);
    return () => window.removeEventListener("hashchange", syncActivity);
  }, []);

  function continueExercise(draft: string) {
    posthog?.capture("start_session_clicked", { source: "landing_opening", intent: activity });
    continueLandingDraft(draft);
  }

  return <section className="lp-invitation" aria-labelledby="landing-title">
    <nav className="lp-activity-picker" aria-label="Choose a first lesson">
      {invitationModes.map(mode => <a key={mode} id={openings[mode].id} href={"#" + openings[mode].id}
        aria-current={activity === mode ? "location" : undefined}><span>A&nbsp;</span>{openings[mode].tab}</a>)}
    </nav>
    <div className="lp-invitation-intro">
      <h1 id="landing-title" data-landing-section="first_lesson">
        {current.heading} <em>{current.accent}</em>
      </h1>
      <div className="lp-invitation-voice">
        <KeatingBot variant="body" state={poses[activity] ?? "listening"} size={52} label="" />
        <p className="lead">{current.lead}</p>
      </div>
    </div>
    <div className="lp-invitation-work">
      {invitationModes.map(mode => <div key={mode} hidden={activity !== mode}>
        {mode === "sketch" ? <CoolingPrediction onContinue={continueExercise} />
          : mode === "codebase" || mode === "paper" ? <div className="lp-first-turn" data-mode={mode}>
            <LandingAddress kind={mode === "paper" ? "paper" : "repository"} source="opening" label={mode === "paper" ? "Link to it, or its DOI" : "Its address"}>
              <a className="lp-first-link" href={mode === "paper" ? "#papers" : "#codebases"}>See one opened</a>
            </LandingAddress></div>
          : <LandingFirstTurn mode={mode} active={activity === mode} onContinue={continueExercise} />}
      </div>)}
    </div>
  </section>;
}
