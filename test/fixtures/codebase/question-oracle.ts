/** Works every answer out again from the text alone, the slow and simple way, and says what is wrong with a question. */
import { analyseText, readCode } from "../../../shared/codebase/analyse/index.js";
import { checkCitation } from "../../../shared/codebase/cite.js";
import { fullName } from "../../../shared/codebase/project.js";
import type { CodebaseIndex, CodebaseQuestion, FileTexts, IndexedSymbol } from "../../../shared/codebase/types.js";

interface Named { path: string; symbol: IndexedSymbol }

export const spans = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
/** The last part of a full name. `Client.#run` is private and called `#run`, and Ruby's `Client#run` is called `run`. */
const bare = (label: string) => /\.(#[\w$]+)`?$/.exec(label)?.[1] ?? label.replace(/`/g, "").split(/\.|::|#/).pop()!;
/** Every place where a name stands as a whole word. */
const places = (text: string, name: string) => [...text.matchAll(new RegExp(`(?<![\\w$#])${name.replace(/[$!?.*+()[\]{}|\\^]/g, "\\$&")}(?![\\w$])`, "g"))].map((match) => match.index);
export const says = (text: string, name: string) => places(text, name).length > 0;

/** What is wrong with the words of a question, whatever it asks. */
export function writingFaults({ id, question }: CodebaseQuestion): string[] {
  const { prompt, explanation = "", hint = "-", choices = [] } = question;
  const faults = ([["prompt", prompt], ["explanation", explanation], ["hint", hint], ...choices.map(({ label }) => ["choice", label] as const)] as const).flatMap(([what, text]) => {
    const prose = text.replace(/`[^`]*`/g, "x").replace(/“[^”]*”/g, "y");
    return text.trim() !== "" && text.split("`").length % 2 === 1 && !/ {2}|\n| ,|(?<!\.)\.\.(?!\.)/.test(prose) && (what === "choice" || !/undefined|null|\[object|NaN/.test(prose)) ? [] : [`${id}: ${what} is badly written: ${text} | ${prompt}`];
  });
  return new Set(choices.map(({ label }) => label)).size === choices.length ? faults : [...faults, `${id}: two choices are the same | ${prompt}`];
}

function* permutations<T>(items: readonly T[]): Generator<T[]> {
  if (items.length < 2) { yield [...items]; return; }
  for (let at = 0; at < items.length; at += 1) for (const rest of permutations(items.filter((_, other) => other !== at))) yield [items[at]!, ...rest];
}

export function createOracle(index: CodebaseIndex, files: FileTexts): (question: CodebaseQuestion) => string[] {
  const analyses = new Map<string, ReturnType<typeof analyseText>>();
  const read = (path: string) => { const known = analyses.get(path) ?? analyseText(path, files.get(path) ?? ""); analyses.set(path, known); return known; };
  const lines = (path: string) => (files.get(path) ?? "").replace(/\r\n?/g, "\n").split("\n");
  const masked = (path: string) => read(path).masked;
  const body = ({ path, symbol }: Named) => masked(path).split("\n").slice(symbol.line - 1, symbol.endLine).join("\n");
  const byFullName = new Map<string, Named[]>();
  const byName = new Map<string, Named[]>();
  for (const { path, language, category } of index.files) if (category === "source" && files.has(path)) for (const symbol of read(path).facts.symbols) {
    for (const [map, name] of [[byFullName, fullName(symbol, language)], [byName, symbol.name]] as const) map.set(name, [...(map.get(name) ?? []), { path, symbol }]);
  }
  /** Every declaration a choice could stand for: by its full name, and only then by its last part. */
  const named = (label: string): Named[] => byFullName.get(label.replace(/`/g, "")) ?? byName.get(label.replace(/`/g, "")) ?? [];
  /** The declaration that "`store` in `test/store.ts`" means, which need not be one of the project's own code. */
  const namedIn = (label: string, path: string | undefined): Named[] => {
    const of = index.files.find((one) => one.path === path);
    const [name, short] = [label.replace(/`/g, ""), bare(label)];
    return of ? read(of.path).facts.symbols.filter((symbol) => fullName(symbol, of.language) === name || (symbol.name === short && short === name) || `${symbol.parent}.${symbol.name}` === name).map((symbol) => ({ path: of.path, symbol })) : named(label);
  };
  const file = (label: string) => index.files.find(({ path }) => path === label.replace(/`/g, ""))!;
  const uses = (from: string, to: string) => file(from).imports.some((edge) => index.files[edge.to] === file(to));
  /** A type's code is its body and the methods written outside it. */
  const whole = (label: string) => named(label).flatMap((one) => [one, ...read(one.path).facts.symbols.filter(({ parent }) => parent === one.symbol.name).map((symbol) => ({ path: one.path, symbol }))]).map(body).join("\n");

  return (entry) => {
    const { question, citations, code, mutation, kind, id } = entry;
    const { prompt, choices = [], correctAnswer, correctAnswers = [] } = question;
    const form = id.replace(`${kind}-`, "").replace(/-[0-9a-f]+$/, "");
    const right = choices.filter((choice) => question.kind === "multi_select" ? correctAnswers.includes(choice.id) : choice.id === correctAnswer).map(({ label }) => label);
    const wrong = choices.map(({ label }) => label).filter((label) => !right.includes(label));
    const found = writingFaults(entry);
    const must = (isSo: boolean, what: string) => { if (!isSo) found.push(`${id}: ${what} | ${prompt}`); };
    for (const cited of citations) { const check = checkCitation(index, cited, files.get(cited.path)); must(check.ok && check.excerptChecked, `the citation of ${cited.path} does not hold`); }
    const [first, second] = spans(prompt);

    if (mutation && code) {
      const now = code.text.split("\n");
      const before = lines(code.path).slice(code.startLine - 1, code.startLine - 1 + now.length);
      const changed = now.flatMap((text, row) => text === before[row] ? [] : [code.startLine + row]);
      must(changed.length === 1 && changed[0] === mutation.line && before[mutation.line - code.startLine] === mutation.original && now[mutation.line - code.startLine] === mutation.mutated, "not exactly one line differs");
      must(correctAnswer === `L${mutation.line}` && choices.length > 3 && choices.every(({ id: line, label }) => /^L\d+$/.test(line) && label.startsWith(`Line ${line.slice(1)}: `) && Number(line.slice(1)) >= code.startLine && Number(line.slice(1)) < code.startLine + now.length), "a choice is not a line that is shown");
      const text = lines(code.path).map((line, row) => row + 1 === mutation.line ? mutation.mutated : line).join("\n");
      const outline = (one: string) => JSON.stringify(analyseText(code.path, one).facts.symbols.map(({ name, kind: what, line, endLine, parent }) => [name, what, line, endLine, parent]));
      must(outline(text) === outline(lines(code.path).join("\n")), "the change breaks the code apart");
      const loose = (one: string) => { const source = readCode(code.path, one, code.language ?? ""); return [...source.code].filter((char, at) => "()[]{}".includes(char) && source.partner[at] === -1).length; };
      must(loose(text) === loose(lines(code.path).join("\n")), "the change leaves a bracket open");
      return found;
    }
    switch (form) {
      case "who": {
        const target = bare(first!);
        must(named(right[0]!).some((one) => says(body(one), target)), `${right[0]} does not mention ${target}`);
        for (const label of wrong) must(!named(label).some((one) => says(body(one), target)), `${label} mentions ${target} too`);
        break;
      }
      case "between": {
        const target = bare(prompt.split(" never calls ")[1]!.split(" itself")[0]!);
        must(named(first!).some((one) => !says(body(one), target) && says(body(one), bare(right[0]!))) && named(right[0]!).some((one) => says(body(one), target)), "the way does not go through the answer");
        for (const label of wrong) must(!named(label).some((one) => says(body(one), target)), `${label} mentions ${target} too`);
        break;
      }
      case "calls": must(named(first!).some((one) => right.every((label) => says(body(one), bare(label))) && wrong.every((label) => !says(body(one), bare(label)))), "a choice is on the wrong side"); break;
      case "first": must(named(first!).some((one) => { const at = (label: string) => places(body(one), bare(label))[0] ?? Infinity; return Number.isFinite(at(right[0]!)) && wrong.every((label) => at(label) > at(right[0]!)); }), "another choice comes before the answer"); break;
      case "order": must(named(first!).some((one) => { const calls = correctAnswers.map((label) => places(body(one), bare(label))); return calls.every((all, at) => all.length === 1 && (at === 0 || calls[at - 1]![0]! < all[0]!)); }), "the calls come in another order"); break;
      case "chain": case "made": {
        const leads = (from: string, to: string) => says(form === "made" ? whole(from) : named(from).map(body).join("\n"), bare(to));
        const orders = [...permutations(correctAnswers.slice(1))].map((rest) => [correctAnswers[0]!, ...rest]).filter((order) => order.every((item, at) => at === 0 || leads(order[at - 1]!, item)));
        must(orders.length === 1 && orders[0]!.join() === correctAnswers.join(), `${orders.length} orders fit`);
        break;
      }
      case "path": { const orders = [...permutations(correctAnswers.slice(1))].map((rest) => [correctAnswers[0]!, ...rest]).filter((order) => order.every((item, at) => at === 0 || uses(order[at - 1]!, item))); must(orders.length === 1 && orders[0]!.join() === correctAnswers.join(), `${orders.length} orders fit`); break; }
      case "imports": must(uses(first!, right[0]!) && wrong.every((label) => !uses(first!, label)), "another choice is imported too"); break;
      case "takes": must(says(files.get(first!)!, bare(right[0]!)) && wrong.every((label) => !says(files.get(first!)!, bare(label))) && read(second!).facts.symbols.some(({ name }) => name === bare(right[0]!)), "another choice is taken too"); break;
      case "follows": must(right.every((label) => says(masked(bare(label) && label.replace(/`/g, "")), bare(first!))) && wrong.every((label) => !says(files.get(label.replace(/`/g, ""))!, bare(first!))), "a choice is on the wrong side"); break;
      case "checks": { const [, from, to = from] = /ines? (\d+)(?: to (\d+))? of/.exec(prompt)!; must(says(masked(first!).split("\n").slice(Number(from) - 1, Number(to)).join("\n"), bare(right[0]!)) && !wrong.some((label) => says(files.get(first!)!, bare(label))), "the test uses another one"); break; }
      case "covers": must(right.every((label) => says(masked(first!), bare(label))) && !wrong.some((label) => says(files.get(first!)!, bare(label))), "a choice is on the wrong side"); break;
      case "tested": must(says(files.get(right[0]!.replace(/`/g, ""))!, bare(first!)) && wrong.every((label) => !says(files.get(label.replace(/`/g, ""))!, bare(first!))), "another test mentions it too"); break;
      case "defined": case "opened": {
        const target = bare(form === "defined" ? first! : second!);
        const declares = (label: string) => read(label.replace(/`/g, "")).facts.symbols.some(({ name }) => name === target);
        must(declares(right[0]!) && !wrong.some(declares), `${target} is declared elsewhere too`);
        break;
      }
      case "match": must(question.items!.every((item, at) => { const label = choices.find((choice) => choice.id === question.correctMatches![at])!.label; return question.items!.every((other) => read(other.replace(/`/g, "")).facts.symbols.some(({ name }) => name === bare(label)) === (other === item)); }), "a name is declared in two of the files"); break;
      case "members": must(named(first!).some((one) => { const own = new Set(read(one.path).facts.symbols.filter(({ parent }) => parent === one.symbol.name).map(({ name }) => name)); return right.every((label) => own.has(bare(label))) && !wrong.some((label) => own.has(bare(label))); }), "a method is on the wrong side"); break;
      case "inherits": { const method = /has no `([^`]+)` of its own/.exec(prompt)![1]!; const has = (label: string) => named(label).some((one) => read(one.path).facts.symbols.some(({ parent, name }) => parent === one.symbol.name && name === method)); must(has(right[0]!) && !wrong.some(has) && named(first!).some((one) => says(lines(one.path).slice(one.symbol.line - 1, one.symbol.line + 3).join(" "), bare(right[0]!))), "another type has the method too"); break; }
      case "builds": must(named(right[0]!).some((one) => says(lines(one.path).slice(one.symbol.line - 1, one.symbol.line + 3).join(" "), bare(first!))) && wrong.every((label) => !named(label).some((one) => says(body(one), bare(first!)))), "another choice is built on it too"); break;
      case "needs": case "needed": {
        const module = (label: string) => index.modules.findIndex(({ path }) => path === (label === "the top level" ? "." : label.replace(/`/g, "")));
        const joins = (label: string) => index.modules[form === "needs" ? module(first!) : module(label)]!.dependsOn.some(({ to }) => to === (form === "needs" ? module(label) : module(first!)));
        must(joins(right[0]!) && !wrong.some(joins), "another directory fits too");
        break;
      }
      case "package": { const imports = (label: string) => file(label).external?.includes(first!) === true; must(imports(right[0]!) && !wrong.some(imports), "another file imports it too"); break; }
      case "starts": must(index.entryPoints.some((point) => index.files[point.file]!.path === right[0]!.replace(/`/g, "")) && !wrong.some((label) => index.entryPoints.some((point) => index.files[point.file]!.path === label.replace(/`/g, ""))), "another file is a way in too"); break;
      case "outcome": {
        const [, condition, number] = /checks `([^`]+)` on line (\d+) of/.exec(prompt)!;
        const path = spans(prompt)[2]!;
        const near = lines(path).slice(Number(number) - 1, Number(number) + 3).join("\n").replace(/`/g, "'");
        const said = spans(right[0]!)[0];
        must(near.includes(condition!) && (said === undefined || near.includes(said)), "the lines do not say so");
        if (code) {
          // Word for word the lines of the file, but for the gap, which holds no other than the right answer.
          const [shown, real] = [code.text.split("\n"), lines(code.path).slice(code.startLine - 1)];
          must(shown.at(-1)!.includes("______") && shown.slice(0, -1).every((line, row) => line === real[row]) && shown.at(-1)!.split("______").every((part) => real[shown.length - 1]!.includes(part)), "the lines shown are not those of the file");
        }
        break;
      }
      case "receives": case "arguments": case "returns": { const target = form === "receives" ? prompt.split(" called inside ")[1]!.replace(/[`?]/g, "") : first!; const place = form !== "receives" ? /` in `([^`]+)`/.exec(prompt)?.[1] : undefined; must([target, `${target}.constructor`, `${target}.__init__`, `${target}#initialize`, `${target}::__construct`].flatMap((label) => namedIn(label, place)).some(({ path, symbol }) => spans(right[0]!).every((part) => lines(path).slice(symbol.line - 1, symbol.line + 24).join(" ").replace(/\s+/g, " ").includes(part.replace(/\s+/g, " ")))), "the declaration does not say so"); break; }
      case "does": case "which-does": case "directory": break;
      default: must(false, `no check for the form ${form}`);
    }
    return found;
  };
}
