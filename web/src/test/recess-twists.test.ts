import { expect, test } from "bun:test";
import { chainOrder, datedEvent, introducesOrder, narratedOrder, timeline, workingOrder } from "../keating/habits/recess-orders";
import { recessNegation, recessTwists, recessVocabulary } from "../keating/habits/recess-twists";

const twists = (text: string, lesson = text) => recessTwists(text, recessVocabulary([lesson])).map(twist => twist.text);

test("a word turns to its opposite and the sentence stays grammatical", () => {
  expect(twists("Meiosis halves the chromosome number.")).toEqual(["Meiosis doubles the chromosome number."]);
  expect(twists("Entropy increases in an isolated system.")).toEqual(["Entropy decreases in an isolated system."]);
  expect(twists("**Anaphase** pulls the sister chromatids apart.")).toEqual(["**Anaphase** pulls the sister chromatids together."]);
  // The article follows its new word, and an opening capital is kept.
  expect(twists("A tax on an inelastic good hurts.", "elastic")).toContain("A tax on an elastic good hurts.");
  expect(twists("An advantage of copper is its price.")).toEqual(["A disadvantage of copper is its price."]);
  expect(twists("Rising prices cut demand.")).toEqual(["Falling prices cut demand."]);
});

test("a pair of ideas on two sides of a sentence changes places instead of repeating itself", () => {
  expect(twists("When demand is inelastic, revenue holds; when it is elastic, revenue drops.")[0])
    .toBe("When demand is elastic, revenue holds; when it is inelastic, revenue drops.");
  expect(twists("Use *ser* for permanent traits and *estar* for temporary states.")).toEqual(["Use *ser* for temporary traits and *estar* for permanent states."]);
  expect(twists("Every acid donates a proton to a base.")).toEqual(["Every base donates a proton to an acid."]);
  expect(twists("It uses parentheses instead of brackets.")).toEqual(["It uses brackets instead of parentheses."]);
  expect(twists("Heat flows from hot to cold.")).toEqual(["Heat flows from cold to hot."]);
  expect(twists("Resistors in series add up, but in parallel they share.")[0]).toBe("Resistors in parallel add up, but in series they share.");
});

test("a change that would leave the sentence true is not offered", () => {
  // Turning cause and effect together states the same law, so directions turn one at a time.
  const falling = twists("When supply rises, the price falls.");
  expect(falling).toEqual(["When supply falls, the price falls.", "When supply rises, the price rises."]);
  expect(twists("The derivative is zero at a maximum or minimum.")).toEqual([]);
});

test("words with another sense in their place are left alone", () => {
  for (const text of [
    "Bond energy measures how strongly the atoms hold together.",
    "The First World War began with an ultimatum it could not accept.",
    "Look after your own notes at first.",
    "The tax falls mostly on whoever cannot leave.",
    "It is no longer a mystery.",
    "Read it as three parts: the head, the body and the tail.",
    "A recursive function needs a base case.",
  ]) expect(twists(text, `${text} acid`).filter(twist => !/ended/.test(twist))).toEqual([]);
});

test("numbers move to a near one, years by a few years, and labels stay put", () => {
  expect(twists("Meiosis makes four cells.")).toEqual(["Meiosis makes two cells.", "Meiosis makes five cells."]);
  expect(twists("The treaty was signed in 1919.")).toEqual(["The treaty was signed in 1923.", "The treaty was signed in 1914."]);
  expect(twists("See step 3 of the proof.")).toEqual([]);
});

test("maths and code are never touched", () => {
  expect(twists("The value `max(high, 4)` and $x > 4$ stay as they are.")).toEqual([]);
  expect(twists("A higher value of $n = 4$ helps.")).toEqual(["A lower value of $n = 4$ helps."]);
});

test("a negated form is an opposite only when the lesson used both words", () => {
  const words = recessVocabulary(["Demand is **elastic** or inelastic. Information and formation differ."]);
  expect(recessNegation("elastic", words)).toBe("inelastic");
  expect(recessNegation("inelastic", words)).toBe("elastic");
  expect(recessNegation("mutable", words)).toBeNull();
  expect(recessNegation("information", words)).toBeNull();
});

test("a sentence that says 'then' is an order; one that only has commas is not", () => {
  expect(narratedOrder("Think of it as: differentiate the outside, leave the inside alone, then multiply by its derivative."))
    .toEqual({ steps: ["differentiate the outside", "leave the inside alone", "multiply by its derivative"], lead: "Think of it as" });
  expect(narratedOrder("First find the voltage, then divide by the resistance, and finally add the currents.")?.steps)
    .toEqual(["find the voltage", "divide by the resistance", "add the currents"]);
  expect(narratedOrder("When demand is inelastic, raising the price increases revenue, because buyers stay.")).toBeNull();
  expect(narratedOrder("It runs, but nobody can read it, which matters.")).toBeNull();
  expect(narratedOrder("If a guest arrives, then open the door, then smile.")).toBeNull();
});

test("a chain of arrows is an order, without the words that lead into it", () => {
  expect(chainOrder("Energy goes battery → wires → lamp → light and heat.")?.steps).toEqual(["battery", "wires", "lamp", "light and heat"]);
  expect(chainOrder("The path: request -> router -> handler")).toEqual({ steps: ["request", "router", "handler"], lead: "The path" });
  expect(chainOrder("const add = (a, b) => a + b")).toBeNull();
});

test("a line of working is an order of its equalities", () => {
  const sides = (tex: string) => tex.split("=").map(side => side.trim());
  expect(workingOrder("a = b = c", sides)).toEqual(["a", "= b", "= c"]);
  expect(workingOrder("\\begin{aligned} x &= 1 \\\\ y &= 2 \\\\ z &= 3 \\end{aligned}", sides)).toEqual(["x = 1", "y = 2", "z = 3"]);
  expect(workingOrder("a = b", sides)).toBeNull();
});

test("dated events are put in order, and two that cannot be told apart are not both used", () => {
  expect(datedEvent("In June 1914, a Serb nationalist shot the Archduke.")).toEqual({ year: 1914, month: 6, event: "a Serb nationalist shot the Archduke" });
  expect(datedEvent("The Terror ended in 1794 with the execution of Robespierre.")).toEqual({ year: 1794, event: "The Terror ended with the execution of Robespierre" });
  // The words left behind must not say where the event belongs, or lean on the sentence before.
  expect(datedEvent("Two years later, in 1796, the Directory fell.")).toBeNull();
  expect(datedEvent("It spread to Vienna in 1848.")).toBeNull();
  expect(datedEvent("From 1914 to 1918 the war went on.")).toBeNull();
  expect(timeline([
    { year: 1791, event: "The king flees" }, { year: 1789, month: 7, event: "The Bastille falls" }, { year: 1789, month: 5, event: "The Estates meet" },
    { year: 1789, event: "Bread runs short" },
  ])).toEqual(["The Estates meet", "The Bastille falls", "The king flees"]);
  expect(timeline([{ year: 1, event: "a" }, { year: 2, event: "b" }])).toBeNull();
});

test("a numbered list of reasons is a list, not an order", () => {
  expect(introducesOrder("Mitosis happens in four stages:", false)).toBe(true);
  expect(introducesOrder("Here is how one shooting became a world war:", true)).toBe(true);
  expect(introducesOrder(undefined, true)).toBe(true);
  expect(introducesOrder("There are three reasons for this:", true)).toBe(false);
  expect(introducesOrder("Here are the essentials:", false)).toBe(false);
});
