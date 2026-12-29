/**
 * Whether this run may move at all. Motion is decoration: with it off, every
 * surface shows the frame its animation would have ended on.
 */
import type { TerminalEnvironment } from "../terminal-profile.js";

function switchedOn(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

/**
 * Off for learners who ask for less motion (`KEATING_NO_MOTION` or the shared
 * `REDUCE_MOTION`), and wherever nobody is watching: a pipe, a dumb terminal
 * or a CI job.
 */
export function motionAllowed(
  env: TerminalEnvironment = process.env,
  interactive = process.stdout.isTTY === true,
): boolean {
  return interactive
    && !switchedOn(env.KEATING_NO_MOTION)
    && !switchedOn(env.REDUCE_MOTION)
    && !switchedOn(env.CI)
    && env.TERM?.toLowerCase() !== "dumb";
}
