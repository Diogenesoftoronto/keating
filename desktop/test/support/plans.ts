/**
 * Changes that the tutor makes in a study plan, done by the web app: its tool
 * `revise_study_plan`, and the learner's answer to a proposed change. The Rust
 * version must say the same and keep the same.
 */
import { createTeachingTools } from "../../../web/src/keating/browser-tools/teaching";
import { unpackSharedUiActionState } from "../../../web/src/keating/openui/shared-actions";
import { resolvePlanRevisionProposal } from "../../../web/src/keating/plan-revisions";
import { read } from "./lesson-tools";

/** A use of the tool, or whether the learner agrees to the proposal with this number. */
type Step = Record<string, unknown> | { proposal: number; agrees: boolean };

/** `kept` is what lies in the browser: the plan as the learner has it, and the settings. The plan comes back written out. */
export async function change(kept: Record<string, unknown>, steps: Step[]) {
  const [plan] = Object.values(kept) as Array<{ document: { id: string } }>;
  const texts = new Map(Object.entries(kept).map(([name, value]) => [name, JSON.stringify(value)]));
  const source = { getOpenUiPresentations: async () => [{ documentId: plan!.document.id, component: "study-plan", createdAt: 1, sessionId: "lesson", document: plan!.document }] };
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (name: string) => texts.get(name) ?? null, setItem: (name: string, text: string) => void texts.set(name, text),
  } });
  try {
    const tool = createTeachingTools(source as never).find(({ name }) => name === "revise_study_plan")!;
    const proposals: string[] = [];
    const answers: unknown[] = [];
    for (const step of steps) {
      if ("proposal" in step) {
        const { proposal, agrees } = step as { proposal: number; agrees: boolean };
        answers.push(await resolvePlanRevisionProposal(source as never, proposals[proposal] ?? "unknown", agrees ? "accept" : "decline"));
        continue;
      }
      try {
        const { content } = await tool.execute("call", step);
        const answer = read((content[0] as { text: string }).text);
        const id = (answer as Record<string, { id?: string }>)["keating-plan-revision"]?.id;
        if (id) proposals.push(id);
        answers.push(answer);
      } catch (error) {
        answers.push({ error: (error as Error).message });
      }
    }
    const saved = Object.fromEntries([...texts].map(([name, text]) => [name, unpackSharedUiActionState(text)]));
    return JSON.parse(JSON.stringify({ answers, saved }).replace(/\bplan-rev-[a-z0-9]+-[a-z0-9]+\b/g, "plan-rev-new"));
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}
