import { useEffect, useState } from "react";
import { currentBotLook, isStockPaint, type CurrentBotLook } from "../../keating/habits/bot-look";
import { KIT_SHEETS, type KitSheet } from "./kit-art";

/** For canvases, such as a game: one sheet of his kit, moulded in the learner's colours. If it cannot be painted it comes as it ships. */
export async function kitPicture(sheet: KitSheet, look: CurrentBotLook = currentBotLook()): Promise<HTMLImageElement> {
	if (!isStockPaint(look)) {
		try {
			return await (await import("../companion/wardrobe")).paintKit(sheet, look);
		} catch { /* The kit as it ships will do. */ }
	}
	const image = new Image();
	image.src = KIT_SHEETS[sheet];
	await image.decode();
	return image;
}

/** The address of that sheet. The last one stays up until the new paint is dry. */
export function useKitSheet(sheet: KitSheet, look: CurrentBotLook): string {
	const [url, setUrl] = useState<string>(KIT_SHEETS[sheet]);
	useEffect(() => {
		let mounted = true;
		void kitPicture(sheet, look).then(({ src }) => { if (mounted) setUrl(src); }, () => { /* The stock art is up already. */ });
		return () => { mounted = false; };
	}, [sheet, look]);
	return url;
}
