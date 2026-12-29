/** Questions the open index of papers is grouped by. `web/src/test/landing-papers.test.ts` holds them to the published index. */
export const paperQuestions: readonly { id: string; question: string }[] = [
  { id: "learning", question: "How do people learn, and how do we know?" },
  { id: "help", question: "Does help from a machine also teach you?" },
  { id: "trust", question: "How do we know a published result will hold up?" },
  { id: "count", question: "How do we count what nobody can count?" },
  { id: "animals", question: "How do we know what an animal knows?" },
  { id: "unseen", question: "How do we know what happened when nobody was there?" },
];
