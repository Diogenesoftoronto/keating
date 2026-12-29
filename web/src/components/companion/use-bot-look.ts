import { useSyncExternalStore } from "react";
import { STANDARD_BOT_LOOK, currentBotLook, subscribeBotLook, type CurrentBotLook } from "../../keating/habits/bot-look";

/** The learner's bot as he looks now. A server render shows him in standard issue. */
export function useBotLook(): CurrentBotLook {
	return useSyncExternalStore(subscribeBotLook, currentBotLook, () => STANDARD_BOT_LOOK);
}
