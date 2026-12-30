import { useEffect, useState } from "react";
import { CourseValidationError } from "../../keating/self-paced/contract";

/** The time, looked at every so often: enough for "in about 3 hours". */
export function useNow(intervalMs = 30_000): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
		return () => window.clearInterval(timer);
	}, [intervalMs]);
	return now;
}

export function when(at: number, now: number): string {
	const minutes = Math.max(1, Math.round((at - now) / 60_000));
	if (minutes < 60) return `in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `in about ${hours} ${hours === 1 ? "hour" : "hours"}`;
	return `on ${new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}`;
}

export const dated = (at: number): string => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function errorText(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Does one thing at a time, and keeps what went wrong to be told where it
 * happened: in the words of the course's own rules, else in those given here.
 * What a database or a network calls its trouble helps nobody who is learning.
 */
export function useTask(onDone: () => void) {
	const [isBusy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const run = async (task: () => Promise<unknown>, wentWrong: string | (() => string)) => {
		setBusy(true);
		setError("");
		try { await task(); }
		catch (problem) { setError(problem instanceof CourseValidationError ? problem.message : typeof wentWrong === "string" ? wentWrong : wentWrong()); }
		finally { setBusy(false); onDone(); }
	};
	return { isBusy, error, run };
}
