import type { Temperament } from "../../keating/habits/bot-look";
import type { KeatingBotState } from "../KeatingBot";
import type { CompanionMode } from "./CompanionSetting";
export type LessonEvent =
	| "sent"
	| "thinking"
	| "typing"
	| "reply"
	| "right"
	| "partial"
	| "wrong"
	| "failure"
	| "material"
	| "idle"
	| "return"
	| "offline"
	| "break";
export interface Reaction {
	sprite: KeatingBotState;
	duration: number;
	next?: KeatingBotState;
	animate: boolean;
}
type Pose = readonly [sprite: KeatingBotState, duration: number, next?: KeatingBotState];
type Grade = "right" | "partial" | "wrong";
const poses: Record<Exclude<LessonEvent, Grade>, Pose> = {
	sent: ["paper-plane", 728],
	thinking: ["blank-sitting", 0],
	typing: ["typing", 0],
	reply: ["catching", 728],
	failure: ["oops", 1050],
	material: ["carrying", 1500],
	idle: ["yawning", 1600, "sleeping"],
	return: ["startled", 800],
	offline: ["umbrella", 0],
	break: ["tea-break", 2300],
};
/** His manner decides how he takes a grade. Right answers work through the list in turn. `TEMPERAMENTS` tells the learner what to expect. */
const manners: Record<Temperament, { right: readonly Pose[]; partial: Pose; wrong: Pose }> = {
	spirited: {
		right: [["celebrating", 890], ["clapping", 890], ["thumbs-up", 890], ["nodding", 890]],
		partial: ["shrug", 1150],
		wrong: ["head-shake", 1000, "hint"],
	},
	gentle: { right: [["nodding", 1000]], partial: ["hint", 2633], wrong: ["hint", 2633] },
	theatrical: { right: [["trophy", 1150], ["dancing", 1600]], partial: ["shrug", 1150], wrong: ["dizzy", 1150, "hint"] },
};
/** What he announces when he reacts. The other events have surfaces of their own to speak for them. */
export const reactionCues: Partial<Record<LessonEvent, string>> = {
	right: "companion.happy",
	partial: "companion.curious",
	wrong: "companion.curious",
	idle: "companion.sleepy",
};
export interface ReactionState {
	reaction: Reaction | null;
	cheers: number;
	eventId: string | null;
}
export const seat: ReactionState = { reaction: null, cheers: 0, eventId: null };
export function reactToLesson(
	previous: ReactionState,
	event: LessonEvent,
	id: string,
	mode: CompanionMode,
	typing: boolean,
	reduced: boolean,
	temperament: Temperament = "spirited",
): ReactionState {
	if (previous.eventId === id) return previous;
	if (typing || mode === "off" || (mode === "calm" && event !== "typing" && event !== "thinking"))
		return { ...previous, reaction: null, eventId: id };
	const manner = manners[temperament];
	const [sprite, duration, next] =
		event === "right"
			? manner.right[previous.cheers % manner.right.length]!
			: event === "partial" || event === "wrong"
				? manner[event]
				: poses[event];
	return {
		reaction: {
			sprite,
			duration,
			next,
			animate: !reduced,
		},
		cheers: previous.cheers + Number(event === "right"),
		eventId: id,
	};
}
