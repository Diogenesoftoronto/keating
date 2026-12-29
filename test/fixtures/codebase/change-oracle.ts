/** Works the answers to questions about a change out again from the text of both commits, the slow and simple way, and says what is wrong with a question. */
import { analyseText } from "../../../shared/codebase/analyse/index.js";
import type { ChangeSide } from "../../../shared/codebase/changes.js";
import { checkCitation } from "../../../shared/codebase/cite.js";
import { isExamplePath } from "../../../shared/codebase/classify.js";
import { diffIndexes } from "../../../shared/codebase/diff.js";
import { fullName, parametersOf, parameterTexts } from "../../../shared/codebase/project.js";
import type { CodebaseQuestion, IndexedSymbol } from "../../../shared/codebase/types.js";
import { createOracle, spans, says, writingFaults } from "./question-oracle.js";

interface Named { path: string; symbol: IndexedSymbol; language: string | null }
const bare = (label: string) => label.replace(/`/g, "");
const plain = (text: string) => text.trim().replace(/\s+/g, " ");
/** A head without anything that only lays it out. */
const tight = (text: string) => text.replace(/\s+/g, "").replace(/,(?=[)\]}>])/g, "");

/** One commit, read from its text. */
function sideOf({ index, files }: ChangeSide) {
  const analyses = new Map<string, ReturnType<typeof analyseText>>();
  const read = (path: string) => { const known = analyses.get(path) ?? analyseText(path, files.get(path) ?? ""); analyses.set(path, known); return known; };
  const lines = (path: string) => (files.get(path) ?? "").replace(/\r\n?/g, "\n").split("\n");
  const known = index.files.filter(({ path }) => files.has(path));
  const all = known.flatMap(({ path, language }) => read(path).facts.symbols.map((symbol): Named => ({ path, symbol, language })));
  return {
    index, lines, has: (path: string) => index.files.some((file) => file.path === path),
    all, imports: (path: string) => index.files.find((file) => file.path === path)?.imports.map(({ to }) => index.files[to]!.path) ?? [],
    packages: new Set(index.files.flatMap(({ external = [], category }) => category === "source" ? external : [])),
    /** What a label stands for, in one file when that is given. */
    named: (label: string, path?: string) => { const own = all.filter((one) => path === undefined || one.path === path); const full = own.filter(({ symbol, language }) => fullName(symbol, language) === bare(label)); return full.length ? full : own.filter(({ symbol }) => symbol.name === bare(label)); },
    code: ({ path, symbol }: Named) => read(path).masked.split("\n").slice(symbol.line - 1, symbol.endLine).join("\n"),
    text: ({ path, symbol }: Named) => lines(path).slice(symbol.line - 1, symbol.endLine),
    masked: (path: string) => read(path).masked,
    /** All that a file needs, directly or through others. */
    reach(start: string, isAll: boolean): Set<string> {
      const found = new Set([start]);
      for (const at of found) for (const edge of index.files.find((file) => file.path === at)?.imports ?? []) if (isAll || !edge.loose) found.add(index.files[edge.to]!.path);
      return found;
    },
  };
}

/** Every call an old head allowed, by how many arguments it passes, and whether the new one takes it with each value under its old name. */
function tryCalls(old: Named, fresh: Named): Array<{ passes: string[]; fits: boolean }> | null {
  const [names, after, texts, now] = [parametersOf(old.symbol, old.language), parametersOf(fresh.symbol, fresh.language), parameterTexts(old.symbol), parameterTexts(fresh.symbol)];
  if (!names || !after || !texts || !now) return null;
  const isFree = (text: string) => /=(?!>)|\?\s*:|\.\.\.|^\*|\bparams\b|\bvararg\b/.test(text);
  const least = texts.reduce((most, text, at) => isFree(text) ? most : at + 1, 0);
  return Array.from({ length: names.length - least + 1 }, (_, more) => {
    const passes = names.slice(0, least + more);
    // PHP drops what a call passes too much.
    const isDropped = (at: number) => fresh.language === "php" && at >= after.length;
    return { passes, fits: passes.every((name, at) => after[at] === name || isDropped(at)) && now.every((text, at) => at < passes.length || isFree(text)) };
  });
}

export function createChangeOracle(older: ChangeSide | undefined, newer: ChangeSide): (question: CodebaseQuestion) => string[] {
  const about = createOracle(newer.index, newer.files);
  const now = sideOf(newer);
  const was = older && sideOf(older);
  const diff = older && diffIndexes(older.index, newer.index);
  const cameFrom = new Map(diff?.files.moved.map(({ from, to }) => [to, from]));
  const wentTo = new Map(diff?.files.moved.map(({ from, to }) => [from, to]));
  const own = new Set(newer.index.files.filter(({ path, category }) => category === "source" && !isExamplePath(path)).map(({ path }) => path));

  return (entry) => {
    const { question, citations, kind, id } = entry;
    const { prompt, choices = [], correctAnswer, correctAnswers = [] } = question;
    const form = id.replace(`${kind}-`, "").replace(/-[0-9a-f]+$/, "");
    const right = choices.filter((choice) => question.kind === "multi_select" ? correctAnswers.includes(choice.id) : choice.id === correctAnswer).map(({ label }) => label);
    const wrong = choices.map(({ label }) => label).filter((label) => !right.includes(label));
    const found: string[] = [];
    const must = (isSo: boolean, what: string) => { if (!isSo) found.push(`${id}: ${what} | ${prompt}`); };
    const [first, second] = spans(prompt);
    const sha = newer.index.repo.sha;
    const isChange = /^(?:declared|old-calls|value|look|look-files|calls-now|calls-no-more|line-came|line-went|came|went|file-came|file-went|moved|went-to|followed|renamed|reaches|package-came|package-went|happened)$/.test(form);
    // The others ask about the code as it is now.
    if (!isChange) return about(entry);

    found.push(...writingFaults(entry));
    for (const cited of citations) {
      const side = cited.sha === sha ? newer : older;
      const result = side && checkCitation(side.index, cited, side.files.get(cited.path));
      must(result?.ok === true && result.excerptChecked, `the citation of ${cited.path} does not hold`);
    }
    must(citations[0]!.sha === sha || form === "file-went" || form === "package-went", "it does not start with a line that is still there");
    if (!was || !diff) { must(false, "nothing came before, so nothing can have changed"); return found; }

    // "`X` in `path`" says which of several is meant. Without a path it is the one in the project's own code, whatever tests and examples call the same.
    const place = new RegExp("`[^`]+` in `([^`]+)`").exec(prompt)?.[1];
    const mine = now.named(first ?? "", place).sort((a, b) => Number(own.has(b.path)) - Number(own.has(a.path)))[0];
    const old = first === undefined ? undefined : was.named(first, place === undefined ? undefined : cameFrom.get(place) ?? place).find((one) => !mine || one.path === (cameFrom.get(mine.path) ?? mine.path)) ?? was.named(first)[0];
    const stretch = (side: typeof now, one: Named | undefined, path: string | undefined) => new Set((one ? side.text(one) : side.lines(path!)).map(plain));
    const file = first !== undefined && now.has(first) ? first : undefined;
    const [has, had] = [() => stretch(now, file ? undefined : mine, file), () => stretch(was, file ? undefined : old, file && (cameFrom.get(file) ?? file))];
    const declares = (side: typeof now, path: string, label: string) => side.named(label, path).length > 0;

    switch (form) {
      case "declared": {
        const head = tight(now.lines(citations[0]!.path).slice(citations[0]!.startLine - 1, citations[0]!.startLine + 24).join(" "));
        must(head.includes(tight(bare(right[0]!))), "the line does not say so");
        // `class A` is not all of `class A extends B`, nor `function f()` of `async function f()`.
        const isPart = (label: string) => tight(bare(right[0]!)).startsWith(tight(bare(label))) || tight(bare(right[0]!)).replace("async", "") === tight(bare(label));
        for (const label of wrong) must(isPart(label) || !head.includes(tight(bare(label))), `${label} is there too`);
        break;
      }
      case "old-calls": {
        const calls = old && mine && tryCalls(old, mine);
        if (!calls) { must(false, "its parameters cannot be read"); break; }
        const order = parametersOf(mine!.symbol, mine!.language)!;
        const isSo = (said: string) => {
          const changes = (test: (passes: readonly string[]) => boolean) => calls.every(({ passes, fits }) => fits !== test(passes));
          const [, name = "", , before] = /^Only a call that passes `([^`]+)`( by its place)? has to change(?:, because `([^`]+)` comes before it)?\.$/.exec(said) ?? [];
          if (name) return changes((passes) => passes.includes(name)) && (before === undefined || order.indexOf(before) < order.indexOf(name));
          const [, left] = /^Only a call that leaves `([^`]+)` out has to change\.$/.exec(said) ?? [];
          if (left) return changes((passes) => !passes.includes(left));
          const [, fewer] = /^Only a call that passes (no value|fewer than \d+ values) has to change\.$/.exec(said) ?? [];
          if (fewer) return changes((passes) => passes.length < Number(/\d+/.exec(fewer)?.[0] ?? 1));
          if (!/^(?:No|Every) call has to change\b/.test(said)) throw new Error(`Not a claim about calls: ${said}`);
          return changes(() => said.startsWith("Every"));
        };
        const tried = calls.map(({ passes, fits }) => `(${passes.join(", ")}) ${fits ? "fits" : "fails"}`).join("; ");
        must(isSo(right[0]!), `it does not go for ${tried}`);
        for (const label of wrong) must(!isSo(label), `“${label}” is so too for ${tried}`);
        break;
      }
      case "value": { const text = (side: typeof now, at: number) => tight(side.lines(citations[at]!.path)[citations[at]!.startLine - 1]!); must(text(now, 0).includes(`=${tight(bare(right[0]!))}`) && wrong.some((label) => text(was, 1).includes(`=${tight(bare(label))}`)), "the line does not say so"); break; }
      case "look": must(now.named(right[0]!).some((one) => says(now.code(one), first!.split(/\.|::|#/).pop()!)) && wrong.every((label) => now.named(label).every((one) => !says(now.code(one), first!.split(/\.|::|#/).pop()!))), "a choice is on the wrong side"); break;
      case "look-files": must(right.every((label) => says(now.masked(bare(label)), first!)) && wrong.every((label) => !says(now.lines(bare(label)).join("\n"), first!)), "a choice is on the wrong side"); break;
      case "calls-now": case "calls-no-more": {
        if (!mine || !old) { must(false, "it is not in both commits"); break; }
        const [before, after] = [was.code(old), now.code(mine)];
        const [there, gone] = form === "calls-now" ? [after, before] : [before, after];
        const name = (label: string) => bare(label).split(/\.|::|#/).pop()!;
        must(says(there, name(right[0]!)) && !says(gone, name(right[0]!)), "the answer is not what changed");
        for (const label of wrong) must(says(gone, name(label)) || !says(there, name(label)), `${label} changed too`);
        break;
      }
      case "line-came": must(has().has(bare(right[0]!)) && !had().has(bare(right[0]!)) && wrong.every((label) => had().has(bare(label))), "a line is on the wrong side"); break;
      case "line-went": must(had().has(bare(right[0]!)) && !has().has(bare(right[0]!)) && wrong.every((label) => has().has(bare(label))), "a line is on the wrong side"); break;
      case "came": { const from = cameFrom.get(first!) ?? first!; must(declares(now, first!, right[0]!) && !declares(was, from, right[0]!) && wrong.every((label) => declares(was, from, label)), "a name is on the wrong side"); break; }
      case "went": { const from = cameFrom.get(first!) ?? first!; must(declares(was, from, right[0]!) && !declares(now, first!, right[0]!) && wrong.every((label) => declares(now, first!, label)), "a name is on the wrong side"); break; }
      case "file-came": must(now.has(bare(right[0]!)) && !was.has(bare(right[0]!)) && wrong.every((label) => was.has(bare(label))), "a file is on the wrong side"); break;
      case "file-went": must(was.has(bare(right[0]!)) && !now.has(bare(right[0]!)) && wrong.every((label) => now.has(bare(label))), "a file is on the wrong side"); break;
      case "moved": must(declares(now, bare(right[0]!), first!) && wrong.every((label) => !declares(now, bare(label), first!)), "another file declares it too"); break;
      case "went-to": must(wentTo.get(first!) === bare(right[0]!) && !now.has(first!) && wrong.every((label) => !now.has(bare(label)) || now.lines(bare(label)).join("\n") !== now.lines(bare(right[0]!)).join("\n")), "another file is as good an answer"); break;
      case "followed": must(wentTo.get(first!) === second && right.every((label) => now.imports(bare(label)).includes(second!) && was.imports(bare(label)).includes(first!)) && wrong.every((label) => !now.imports(bare(label)).includes(second!)), "a file is on the wrong side"); break;
      case "renamed": must(mine === undefined && old !== undefined && declares(now, cameFrom.get(old.path) ?? old.path, right[0]!) && !declares(was, old.path, right[0]!), "it has no new name"); break;
      case "reaches": {
        const [start, target] = [first!, bare(right[0]!)];
        const from = cameFrom.get(start) ?? start;
        must(now.reach(start, false).has(target) && !was.reach(from, true).has(cameFrom.get(target) ?? target), "it is not newly needed");
        for (const label of wrong) must(was.reach(from, true).has(bare(label)) || !now.reach(start, true).has(bare(label)), `${label} is newly needed too`);
        break;
      }
      case "package-came": must(now.packages.has(bare(right[0]!)) && !was.packages.has(bare(right[0]!)) && wrong.every((label) => was.packages.has(bare(label))), "a package is on the wrong side"); break;
      case "package-went": must(was.packages.has(bare(right[0]!)) && !now.packages.has(bare(right[0]!)) && wrong.every((label) => now.packages.has(bare(label))), "a package is on the wrong side"); break;
      case "happened": question.items!.forEach((item, at) => {
        const label = choices.find((choice) => choice.id === question.correctMatches![at])!.label;
        const [a, b] = [was.named(item), now.named(item)];
        const inner = ({ symbol, language }: Named) => parametersOf(symbol, language)?.join();
        const [same, body] = [a[0]?.path === b[0]?.path, a[0] && b[0] ? was.text(a[0]).join("\n") === now.text(b[0]).join("\n") : false];
        // Exactly one of these holds of each name, so a learner cannot be right with another answer.
        const facts: Record<string, boolean> = {
          "It is new.": !a.length && b.length > 0, "It is gone.": a.length > 0 && !b.length, "It takes other arguments.": a.length > 0 && b.length > 0 && same && inner(a[0]!) !== inner(b[0]!),
          "It is in another file.": a.length > 0 && b.length > 0 && !same && body, "Nothing in it changed.": a.length > 0 && same && body,
          "It is called the same way, but works differently inside.": a.length > 0 && b.length > 0 && same && !body && inner(a[0]!) === inner(b[0]!),
        };
        must(facts[label] === true && Object.values(facts).filter(Boolean).length === 1, `${item} is not told right`);
      }); break;
      default: must(false, `no check for the form ${form}`);
    }
    return found;
  };
}
