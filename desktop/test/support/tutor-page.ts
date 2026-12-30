/** Which pages and animations of a tutor the web app shows: as the tutor hands them in, and as a lesson holds them. */
import { parseAnimationPayload } from "../../../web/src/components/AnimatedScene";
import { parseInteractiveSegments } from "../../../web/src/components/interactive-segments";
import { createTutorPage, parseTutorPagePayload } from "../../../web/src/keating/interactive-page/tutor-page";

/** The page as it is saved, or what the tutor is told. */
export function written(given: Record<string, unknown>) {
  const page = createTutorPage(given);
  return page.ok ? page.payload : page.message;
}

/** What the tags in a text hold. An animation without a scene has a card in the web app, but there is nothing in it. */
export function inTags(text: string) {
  return parseInteractiveSegments(text).flatMap((segment) => {
    try {
      if (segment.type === "interactive") return parseTutorPagePayload(JSON.parse(segment.json)) ?? [];
      if (segment.type !== "animation") return [];
      const animation = parseAnimationPayload(JSON.parse(segment.json));
      return animation?.body && animation.body.trim().length >= 20 ? animation : [];
    } catch {
      return [];
    }
  });
}
