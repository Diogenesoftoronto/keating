import { z } from "zod";
import { OWN_PAPER, paperKey, paperPath, type PaperRef } from "../../../../shared/papers/index.js";

/** What is on screen lives in the search parameters, so that a page of a paper can be linked and Back works. `chat` opens a saved chat beside it. */
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
export const paperSearch = z.object({ view: optional(z.enum(["about", "read", "check"])), page: optional(z.coerce.number().int().min(1).max(999)), chat: optional(z.string().min(1).max(200)) });
export type PaperSearch = z.infer<typeof paperSearch>;

export const isOwn = (ref: PaperRef) => paperKey(ref) === paperKey(OWN_PAPER);
/** What follows `/papers/` in the address of a paper, as the router wants it. */
export const paperSplat = (ref: PaperRef) => decodeURIComponent(paperPath(ref).replace(/^\/papers\//, ""));
