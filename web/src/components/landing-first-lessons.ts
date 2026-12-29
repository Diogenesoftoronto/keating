import { MAX_LANDING_DRAFT_LENGTH } from "../lib/landing-draft";

export type FirstLessonMode = "topic" | "sentence" | "hunch";
export type InvitationMode = FirstLessonMode | "codebase" | "paper" | "sketch";
export type PracticeTurn = { question: string; answer: string };

export const openings = {
  topic: {
    id: "try-a-topic", tab: "topic", heading: "What do you keep", accent: "looking up?",
    lead: "Give me a topic, or a link to code or to a paper. I’ll ask you one question about it.",
  },
  codebase: {
    id: "open-a-codebase", tab: "codebase", heading: "Whose code do you", accent: "have to read?",
    lead: "Paste its address. I’ll draw you a map of it, then ask what you make of it.",
  },
  paper: {
    id: "open-a-paper", tab: "paper", heading: "Which paper do you", accent: "have to read?",
    lead: "Paste a link to it. I’ll open it, and ask what you think they found before you read.",
  },
  sentence: {
    id: "unpack-a-sentence", tab: "sentence", heading: "Which sentence", accent: "lost you?",
    lead: "Paste the line where a recipe, article, or textbook stopped making sense.",
  },
  hunch: {
    id: "test-a-hunch", tab: "hunch", heading: "What’s a hunch you’d like", accent: "to test?",
    lead: "Tell me something you think is true. Let’s figure out how you’d know.",
  },
  sketch: {
    id: "draw-a-prediction", tab: "sketch", heading: "When does your coffee", accent: "cool fastest?",
    lead: "Sketch how you think the temperature changes. Then compare your guess with a cooling model.",
  },
} satisfies Record<InvitationMode, { id: string; tab: string; heading: string; accent: string; lead: string }>;

export const invitationModes = Object.keys(openings) as InvitationMode[];
export const maxEntryLength = 520;
export const maxAnswerLength = 280;
export const maxFollowUps = 2;

export const firstLessons = {
  topic: {
    label: "Your topic", button: "Ask me one question", placeholder: "Moon phases, or a GitHub link",
    sample: "Why the Moon changes shape.", aliases: ["moon phases", "phases of the moon"],
    first: "When you see a crescent moon, what do you think makes the rest look dark?",
    choices: [
      { answer: "Earth’s shadow", next: "Picture a lamp shining on a ball. If you walk around the ball while the lamp stays put, when would you see just a sliver of the lit half?" },
      { answer: "We see part of the sunlit half", next: "Keep the lamp and the ball in place. Where would you stand to see the whole lit face of the ball?" },
    ],
    practice: [
      "If a friend asked you about this, what’s the first thing you’d tell them?",
      "What’s an example you could use to show your friend what you mean?",
      "Which part of your explanation would you most like to check?",
    ],
    draftPrompt: "Help me understand this topic. Work from my reasoning and ask one question at a time.",
  },
  sentence: {
    label: "Your sentence", button: "Work through this line", placeholder: "Fold the whipped egg whites into the batter.",
    sample: "Fold the whipped egg whites into the batter.", aliases: [],
    first: "You’ve just beaten air into those whites. What do you think would happen to the bubbles if you stirred hard?",
    choices: [
      { answer: "I’d knock the air out", next: "That’s the reason for folding. How could you use a spatula to bring batter up from the bottom while keeping those bubbles intact?" },
      { answer: "I thought mixing added more air", next: "Whisking helped build the foam before the batter went in. Once the heavier batter is there, what might a vigorous stir do to the bubbles you already made?" },
    ],
    practice: [
      "Which words in that sentence would you ask the author to explain?",
      "What do you think those words mean in the context of this line?",
      "How would you put the whole sentence in your own words now?",
    ],
    draftPrompt: "Help me work through the quoted sentence. Ask about the point where I got stuck.",
  },
  hunch: {
    label: "Your hunch", button: "Test my hunch", placeholder: "I work better with music on.",
    sample: "I work better with music on.", aliases: [],
    first: "Think about the last time that felt true. Did you finish sooner, make fewer mistakes, or enjoy the work more?",
    choices: [
      { answer: "I made fewer mistakes", next: "What two similar tasks could you compare this week, one with music and one in silence? How would you count the mistakes?" },
      { answer: "I enjoyed the work more", next: "Suppose a task felt easier with music but took just as long. Would that count as working better for you?" },
    ],
    practice: [
      "What have you noticed that makes you lean that way?",
      "What else could explain the same observation?",
      "What could you try that would help you tell those explanations apart?",
    ],
    draftPrompt: "Help me test this hunch. Ask me a question about what would count as evidence.",
  },
};

export function isLessonExample(mode: FirstLessonMode, input: string): boolean {
  const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/[.?!]+$/u, "").replace(/\s+/gu, " ");
  const lesson = firstLessons[mode];
  return [lesson.sample, ...lesson.aliases].some(value => normalize(value) === normalize(input));
}

/** Keep the learner’s words intact even when a connected model returned a long question. */
export function firstLessonDraft(mode: FirstLessonMode, input: string, turns: readonly PracticeTurn[]): string {
  const lesson = firstLessons[mode];
  const intro = lesson.draftPrompt + "\n\n" + lesson.label.replace("Your ", "My ") + "\n" + input.trim();
  function compose(questionLimit: number) {
    const sections = [intro];
    for (const { question, answer } of turns) {
      const excerpt = question.length > questionLimit
        ? question.slice(0, questionLimit - 1).replace(/[\uD800-\uDBFF]$/u, "").trimEnd() + "…" : question;
      if (excerpt) sections.push("Keating asked\n" + excerpt);
      if (answer.trim()) sections.push("My reply\n" + answer.trim());
    }
    return sections.join("\n\n");
  }
  const full = compose(Infinity);
  if (full.length <= MAX_LANDING_DRAFT_LENGTH) return full;
  const excess = full.length - MAX_LANDING_DRAFT_LENGTH;
  const totalQuestions = turns.reduce((sum, turn) => sum + turn.question.length, 0);
  return compose(Math.floor((totalQuestions - excess) / turns.length));
}
