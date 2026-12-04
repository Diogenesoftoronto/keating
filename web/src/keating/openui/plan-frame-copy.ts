import type { UiDocument } from "@keating/learner-contracts";

function normalizedFrameCopy(value: string | undefined): string {
	return value?.normalize("NFC").replace(/\s+/g, " ").trim() ?? "";
}

function normalizedPlanTitle(value: string | undefined): string {
	return normalizedFrameCopy(value).toLowerCase()
		.replace(/^(?:study|lesson) plan(?: for)?(?:\s*(?:[:—]|–(?!\d))\s*| - | )/, "")
		.replace(/(?:\s*[:–—]\s*| - | )(?:study|lesson) plan$/, "");
}

/** The plan frame carries repeated copy. A surface can also provide distinct context. */
export function planFrameRepeats(document: Pick<UiDocument, "title" | "description" | "nodes">): { title: boolean; description: boolean } {
	const plans = document.nodes.filter(node => node.type === "study-plan" && node.items);
	const plan = plans.length === 1 ? plans[0] : undefined;
	if (plan?.type !== "study-plan") return { title: false, description: false };
	const title = normalizedPlanTitle(document.title);
	const description = normalizedFrameCopy(document.description);
	return {
		title: Boolean(title) && title === normalizedPlanTitle(plan.title ?? "Study plan"),
		description: Boolean(description) && description === normalizedFrameCopy(plan.overview),
	};
}
