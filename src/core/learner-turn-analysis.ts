import { learnerWords } from "../../shared/learner-words.js";
import { classifyLearnerTurnSignal } from "../../shared/pedagogy/learner-turn-signal.js";
import { topicSlug } from "../../shared/pedagogy/topic-slug.js";
import type { OutcomeSignal } from "./benchmark-real.js";
import { benchmarkTopics, resolveTopic } from "./topics.js";

/** One message of a saved chat, with the entry ID a Pi transcript gives it. */
export interface ChatMessage {
  id?: string;
  message: { role?: unknown; content?: unknown };
}

export interface LearnerReaction {
  topic: string;
  signal: OutcomeSignal;
  messageId?: string;
}

/** A built-in topic the learner named, such as "bayes" in "I'm lost on Bayes' rule". */
function namedTopic(words: string): string | undefined {
  const said = `-${topicSlug(words)}-`;
  return benchmarkTopics().find(({ slug }) => said.includes(`-${slug}-`))?.slug;
}

/**
 * How the learner reacted in one saved chat, in order. A reaction counts for the topic it names,
 * or else for the last topic a tool had worked on by then; with neither it is left out. So is one
 * the tutor then recorded with the feedback tool, because it is already explicit feedback.
 */
export function learnerReactions(chat: readonly ChatMessage[]): LearnerReaction[] {
  const reactions: LearnerReaction[] = [];
  let reached: string | undefined;
  let unanswered = false;
  for (const { id, message } of chat) {
    if (message.role === "user" || message.role === "user-with-attachments") {
      const words = learnerWords(message);
      const signal = classifyLearnerTurnSignal(words);
      const topic = namedTopic(words) ?? reached;
      unanswered = signal !== null && topic !== undefined;
      if (signal && topic) reactions.push({ topic, signal, ...(id === undefined ? {} : { messageId: id }) });
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content as Array<{ type?: unknown; name?: unknown; arguments?: { topic?: unknown } } | null>) {
        if (part?.type !== "toolCall") continue;
        if (part.name === "feedback" && unanswered) {
          reactions.pop();
          unanswered = false;
        }
        const topic = typeof part.arguments?.topic === "string" ? resolveTopic(part.arguments.topic).slug : "general";
        if (topic !== "general") reached = topic;
      }
    }
  }
  return reactions;
}
