/**
 * Studying a codebase: choosing one, reading it, and going from its overview to
 * its parts, its story, its course, practice and any change to it. Each place is
 * a function that puts a page up, waits for what the learner does with it, and
 * returns when they go back, so the way back is always the way they came.
 *
 * Its page can be put aside for the conversation and taken up again where it
 * was: what is waited for simply goes on waiting.
 */
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { stat } from "node:fs/promises";
import type { RepoCommit, StoryChange } from "../../../../shared/codebase/index.js";
import { repositoryName } from "../../../../shared/codebase/progress.js";
import type { IndexProgress } from "../../../../shared/codebase/types.js";
import { listCodebaseRecords } from "../../../core/codebase-record.js";
import type { StudiedChange } from "../../../core/codebase-study.js";
import { placeName } from "../../chrome.js";
import type { PageBlock } from "../../codebase/blocks.js";
import {
  changePage, changeStepPage, filePage, foundPage, momentPage, OPEN_ANOTHER, overviewPage, partsPage, pickPage, plural, readingPage, storyPage, troublePage, type KnownCodebase, type StudyPage,
} from "../../codebase/pages.js";
import type { QuotedPage } from "../../codebase/quoting.js";
import type { StudyAnswer, StudyPageMaker } from "../codebase-screen.js";
import type { HostContext } from "../context.js";
import { StudiedCodebase } from "./codebase-study.js";

export type CodebaseDeps = Pick<HostContext, "codebases" | "cwd" | "dialogs" | "renderer" | "state" | "surface" | "theme" | "view">;

/** What the rest of the host may ask of the codebase being studied. */
export interface Study {
  /** What the header calls the page. */
  readonly title: string;
  /** What Enter would do with something typed. */
  askHint(): string;
  /** What is on screen, for a question about it; null where there is nothing to take along. */
  quote(): QuotedPage | null;
  /** A question about the page has been sent, which is help with whatever was waiting for an answer. */
  asked(): void;
  isAbout(name: string): boolean;
  /** Ends it, for another one to begin. */
  end(): void;
}

/** Whoever was waiting for a page has been left behind: another codebase was opened. */
class Left extends Error {}

const LATEST = 12;

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(reason: unknown): void } {
  let settle!: { resolve(value: T): void; reject(reason: unknown): void };
  const promise = new Promise<T>((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

export class StudySession implements Study {
  readonly now: () => number;
  studied: StudiedCodebase | null = null;
  private readonly over = new AbortController();
  private name = "";

  constructor(readonly deps: CodebaseDeps, now: () => number = Date.now) {
    this.now = now;
  }

  get title(): string {
    const page = this.deps.view.codebase.current?.title ?? "";
    return [this.studied?.title ?? "", page].filter(Boolean).join(" · ") || "Learn a codebase";
  }

  askHint(): string {
    if (!this.studied) return "↵ ask";
    if (this.studied.atStake) return "↵ ask, which turns the checkpoint into practice";
    return this.deps.view.codebase.current?.lines?.length ? "↵ ask about these lines" : `↵ ask about ${this.studied.title}`;
  }

  quote(): QuotedPage | null {
    const { studied } = this;
    const page = this.deps.view.codebase.current;
    if (!studied || !page) return null;
    return {
      repository: studied.copy.place.name, commit: studied.copy.index.repo.sha.slice(0, 12), where: `“${page.title || "the overview"}”`,
      lines: page.lines ?? [], ...(page.question ? { question: page.question } : {}),
    };
  }

  isAbout(name: string): boolean { return this.studied?.copy.place.name === name; }

  asked(): void { this.studied?.sees(true); }

  end(): void {
    this.over.abort(new Left());
    this.deps.view.codebase.clear();
  }

  /** Puts a page up and waits for what is done with it. */
  async show(maker: StudyPageMaker): Promise<StudyAnswer> {
    const { signal } = this.over;
    signal.throwIfAborted();
    const answer = this.deps.view.codebase.show(maker);
    this.studied?.sees(this.deps.view.codebase.current?.explains === true);
    const left = deferred<never>();
    const leave = () => left.reject(signal.reason);
    signal.addEventListener("abort", leave, { once: true });
    try { return await Promise.race([answer, left.promise]); }
    finally { signal.removeEventListener("abort", leave); }
  }

  /** A page that says one thing, until the learner has read it. */
  async tell(title: string, blocks: readonly PageBlock[]): Promise<void> {
    await this.show(() => ({ id: `tell:${title}`, title, blocks, rows: [{ id: "back", label: "Back" }] }));
  }

  /** From the first page to the last. Resolves when the learner leaves for good. */
  async run(name?: string): Promise<void> {
    let next: string | null = name ?? null;
    try {
      while (true) {
        next ??= await this.pick();
        if (next === null) return;
        const opened = await this.open(next);
        next = null;
        if (opened) await this.overview();
        this.studied = null;
      }
    } catch (error) {
      if (!(error instanceof Left)) throw error;
    }
  }

  // --- choosing and reading --------------------------------------------------------

  private async known(): Promise<KnownCodebase[]> {
    const at = this.now();
    const place = (folder: string | null) => (folder === null ? null : placeName(folder, homedir(), 40));
    return (await listCodebaseRecords(this.deps.cwd)).map(({ name, title, folder, openedAt, progress }) => ({
      name, title, folder: place(folder), openedAt: new Date(openedAt), due: Object.values(progress.questions).filter(({ srs }) => srs.dueAt <= at).length,
    }));
  }

  /** Resolves with what to open, or with null when the learner would rather do something else. */
  private async pick(): Promise<string | null> {
    const { cwd } = this.deps;
    const [known, hasCode, { GALLERY_PICKS, galleryRepo }, { repoAddress }, { targetOf }] = await Promise.all([
      this.known(), isProject(cwd), import("../../../../shared/codebase/gallery.js"), import("../../../../shared/codebase/ref.js"), import("../../../../shared/codebase/forge.js"),
    ]);
    const here = hasCode ? { name: cwd, title: known.find(({ name }) => name === cwd)?.title ?? basename(cwd), place: placeName(cwd, homedir(), 40) } : null;
    const picks = GALLERY_PICKS.flatMap((one) => { const target = targetOf(galleryRepo(one)); return target ? [{ name: repoAddress(target), title: repositoryName(one), reason: one.reason }] : []; });
    while (true) {
      const answer = await this.show(() => pickPage({ now: new Date(this.now()), here, known, picks }));
      if (answer.kind !== "row") return null;
      if (answer.id.startsWith("open:")) return answer.id.slice("open:".length);
      const typed = await this.askFor("Which codebase?", "A folder, owner/name, or a link", "A folder on this computer, or a repository on GitHub, Tangled or Radicle. A link to a folder in one of them works too.");
      if (typed) return typed;
    }
  }

  async askFor(title: string, placeholder: string, message?: string): Promise<string | null> {
    const typed = await this.deps.dialogs.presentTextInput(title, undefined, placeholder, { ...(message ? { message } : {}), signal: this.over.signal });
    this.over.signal.throwIfAborted();
    return typed?.trim() || null;
  }

  /** Reads a repository, with the page saying how far it is. False when the learner stopped it or gave up on it. */
  private async open(name: string, isNew = false): Promise<boolean> {
    const { codebases, cwd } = this.deps;
    this.name = name;
    while (true) {
      const title = titleFor(cwd, this.name);
      let progress: IndexProgress | null = null;
      const reading = new AbortController();
      const stop = () => reading.abort();
      this.over.signal.addEventListener("abort", stop, { once: true });
      const ready = deferred<StudiedCodebase>();
      const work = codebases.open(this.name, {
        signal: reading.signal, isNew,
        tell: (part) => {
          if (part.kind === "progress") progress = part.progress;
          if (part.kind === "read") ready.resolve(new StudiedCodebase(cwd, part.copy, this.now, (error) => this.warn(error)));
          else if (part.kind !== "progress") void ready.promise.then((studied) => { studied.hear(part); if (this.studied === studied) this.deps.view.codebase.refresh(); });
          if (part.kind === "progress" && !this.studied) this.deps.view.codebase.refresh();
        },
      });
      work.catch((error: unknown) => ready.reject(error));
      try {
        const page = this.show(() => readingPage(title, progress));
        const first = await Promise.race([ready.promise, page.then(() => null)]);
        if (first === null) { reading.abort(); return false; }
        await first.open();
        this.studied = first;
        // The rest arrives while the overview is read. A failure there costs the course, not the page.
        work.catch((error: unknown) => {
          if (reading.signal.aborted) return;
          first.story ??= null;
          first.trouble = messageOf(error);
          if (this.studied === first) this.deps.view.codebase.refresh();
        });
        return true;
      } catch (error) {
        if (error instanceof Left) throw error;
        const answer = await this.show(() => troublePage(title, messageOf(error)));
        if (answer.kind !== "row") return false;
        if (answer.id === "retry") continue;
        return false;
      }
    }
  }

  private warn(error: unknown): void {
    this.deps.view.status.content = messageOf(error);
  }

  // --- the overview and what hangs from it ----------------------------------------------

  private async overview(): Promise<void> {
    const { view, cwd } = this.deps;
    const cards = await codebaseCards(cwd, this.studied!).catch(() => []);
    while (true) {
      const studied = this.studied!;
      const answer = await this.show(() => overviewPage({
        now: new Date(this.now()), title: studied.title, index: studied.copy.index, atlas: studied.atlas, course: studied.course, record: studied.progress.course,
        story: studied.story === undefined ? undefined : studied.story?.story ?? null, trouble: studied.trouble, due: studied.due, cardsDue: cards.length,
        isOnForge: studied.copy.place.folder === null, rows: view.codebase.height,
      }));
      if (answer.kind !== "row") return;
      switch (answer.id) {
        case OPEN_ANOTHER: return;
        case "newer": if (!await this.open(this.name, true)) return; break;
        case "next": await this.course(true); break;
        case "course": await this.course(false); break;
        case "practice": await this.practice(); break;
        case "cards": await this.reviewCards(); break;
        case "parts": await this.parts(""); break;
        case "story": await this.story(); break;
        case "find": await this.find(); break;
        case "change": await this.changes(); break;
      }
    }
  }

  private async course(goesOn: boolean): Promise<void> {
    const { studyCourse } = await import("./codebase-course.js");
    if (this.studied!.course?.units.length) return studyCourse(this, goesOn);
    await this.waitForLessons();
    if (this.studied!.course?.units.length) return studyCourse(this, goesOn);
    if (this.studied!.course) await this.tell("Course", [{ kind: "words", text: "There is too little code here to ask fair questions about. Its parts and its story are there to read." }]);
  }

  /** The course is still being made: says so until it is there or the learner goes back. */
  private async waitForLessons(): Promise<void> {
    const { view } = this.deps;
    const studied = this.studied!;
    if (studied.course) return;
    const page = this.show((): StudyPage => ({
      id: "making", title: "Course", rows: [],
      blocks: studied.trouble ? [{ kind: "words", text: studied.trouble }] : [{ kind: "words", text: "The course is being made from the code. It takes a few seconds, more for a large repository." }],
    }));
    const made = (async () => { while (!studied.course && !studied.trouble && view.codebase.current?.id === "making") await new Promise((resolve) => { setTimeout(resolve, 60); }); if (!studied.course) await page; })();
    await Promise.race([page, made]);
  }

  private async practice(): Promise<void> {
    await this.waitForLessons();
    if (!this.studied!.lessons) return;
    const { studyPractice } = await import("./codebase-course.js");
    await studyPractice(this);
  }

  private async reviewCards(): Promise<void> {
    const { showReview } = await import("./review.js");
    await showReview(this.deps);
  }

  private async parts(id: string): Promise<void> {
    const { view } = this.deps;
    const { atlas } = this.studied!;
    while (true) {
      const answer = await this.show((marked) => partsPage(atlas, id, marked, view.codebase.height));
      if (answer.kind !== "row") return;
      const node = atlas.nodes.get(answer.id);
      if (!node) continue;
      if (node.kind === "file") await this.file(node.path);
      else if (node.children.length) await this.parts(node.id);
    }
  }

  /** A whole file, or the whole of it around some lines. */
  async file(path: string, focus?: { startLine: number; endLine: number }): Promise<void> {
    const { index, files } = this.studied!.copy;
    const text = files.get(path);
    if (text === undefined) return this.tell(path, [{ kind: "words", text: "The text of this file is not in the copy." }]);
    const lines = { path, startLine: 1, endLine: text.replace(/\n$/, "").split("\n").length, text: text.replace(/\n$/, "") };
    // Around a place there are a few lines before it and enough after it; the rest is a key away in the file itself.
    const from = focus ? Math.max(1, focus.startLine - 4) : 1;
    const to = focus ? Math.min(lines.endLine, Math.max(focus.endLine + 12, from + 60)) : lines.endLine;
    const part = focus ? { path, startLine: from, endLine: to, text: lines.text.split("\n").slice(from - 1, to).join("\n") } : lines;
    while (true) {
      const answer = await this.show(() => {
        const page = filePage(index, part, focus);
        return focus && (from > 1 || to < lines.endLine) ? { ...page, id: `${page.id}:${focus.startLine}`, rows: [{ id: "whole", group: "Here", label: "The whole file", hint: plural(lines.endLine, "line") }, ...page.rows] } : page;
      });
      if (answer.kind !== "row") return;
      if (answer.id === "whole") { await this.file(path); continue; }
      if (answer.id.startsWith("file:")) await this.file(answer.id.slice("file:".length));
    }
  }

  private async story(): Promise<void> {
    const { story } = this.studied!.story!;
    while (true) {
      const answer = await this.show(() => storyPage(story));
      if (answer.kind !== "row") return;
      const moment = story.moments.find(({ id }) => id === answer.id);
      if (!moment) continue;
      while (true) {
        const next = await this.show(() => momentPage(story, moment));
        if (next.kind !== "row") break;
        await this.change([changeName(moment.change!)]);
      }
    }
  }

  async find(): Promise<void> {
    const { copy } = this.studied!;
    while (true) {
      const query = await this.askFor("Find in this code", "A name, or a few words");
      if (!query) return;
      const { searchCodebase } = await import("../../../../shared/codebase/search.js");
      const results = searchCodebase(copy.index, query, { files: copy.files, limit: 20 });
      while (true) {
        const answer = await this.show(() => foundPage(query, results));
        if (answer.kind !== "row") return;
        if (answer.id === "again") break;
        const found = results[Number(answer.id)]!;
        await this.file(found.path, found);
      }
    }
  }

  // --- changes ----------------------------------------------------------------------------

  /** Waits for work done elsewhere, with a page that says so. Null when the learner did not wait for it. */
  private async during<T>(title: string, saying: string, work: (signal: AbortSignal, say: (line: string) => void) => Promise<T>): Promise<T | null> {
    const stopping = new AbortController();
    let line = saying;
    const page = this.show((): StudyPage => ({ id: `during:${title}`, title, rows: [], leave: "stops", blocks: [{ kind: "words", text: line }] }));
    const done = work(stopping.signal, (next) => { line = next; this.deps.view.codebase.refresh(); });
    try {
      const result = await Promise.race([done.then((value) => ({ value })), page.then(() => null)]);
      if (result) return result.value;
      done.catch(() => undefined);
      return null;
    } finally { stopping.abort(); }
  }

  private async changes(): Promise<void> {
    const { codebases } = this.deps;
    const { place } = this.studied!.copy;
    let commits: RepoCommit[] = [];
    try { commits = await this.during("Review a change", "Looking up the latest changes…", (signal) => codebases.commits(place.name, LATEST, { signal })) ?? []; }
    catch (error) { if (error instanceof Left) throw error; /* One can still be named. */ }
    while (true) {
      const answer = await this.show((): StudyPage => ({
        id: "changes", title: "Review a change",
        blocks: [{ kind: "words", text: "Keating goes through a change step by step: what it did, why that matters, and what it touches. Then it asks you about it." }],
        rows: [
          ...(place.folder ? [{ id: "work", group: "Here", label: "What is not committed yet" }] : []),
          { id: "named", group: place.folder ? "Here" : "Any", label: "One you name…", detail: place.folder ? "a commit, or two names with a space between" : "a commit, a pull request, a link, or two names" },
          ...commits.map(({ sha, subject, date }) => ({ id: `commit:${sha}`, group: "Latest", label: subject, hint: date ? new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : sha.slice(0, 7) })),
        ],
      }));
      if (answer.kind !== "row") return;
      if (answer.id === "work") await this.change([]);
      else if (answer.id.startsWith("commit:")) await this.change([answer.id.slice("commit:".length)]);
      else {
        const typed = await this.askFor("Which change?", place.folder ? "HEAD~1, a commit, or main feature" : "#142, a commit, or v1.0 v1.1", "One name shows what that commit or pull request changed. Two show what is different from the first to the second.");
        const words = typed?.split(/\s+|(?<=[\w)])\.\.(?=[\w(])/).filter(Boolean).slice(0, 2);
        if (words?.length) await this.change(words);
      }
    }
  }

  async change(words: readonly string[]): Promise<void> {
    const { codebases } = this.deps;
    const { place, index } = this.studied!.copy;
    let change: StudiedChange | null;
    try { change = await this.during("A change", "Reading both sides of the change…", (signal, progress) => codebases.change(place.name, words, { signal, progress })); }
    catch (error) {
      if (error instanceof Left) throw error;
      return this.tell("A change", messageOf(error).split("\n").map((text): PageBlock => ({ kind: "words", text })));
    }
    if (!change) return;
    const { walkthrough, questions } = change;
    while (true) {
      const answer = await this.show(() => changePage(change));
      if (answer.kind !== "row" || answer.id === "other") return;
      if (answer.id === "questions") {
        const { studyQuestions } = await import("./codebase-course.js");
        await studyQuestions(this, questions.questions, "About this change");
        continue;
      }
      let at = Number(answer.id);
      while (at >= 0 && at < walkthrough.steps.length) {
        const { path } = walkthrough.steps[at]!;
        const language = index.files.find((file) => file.path === path)?.language ?? null;
        const next = await this.show(() => changeStepPage(walkthrough, at, language));
        if (next.kind === "back") break;
        at += next.kind === "side" ? next.by : 1;
      }
    }
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const changeName = (change: StoryChange) => ("pull" in change ? String(change.pull) : change.commit);
const titleFor = (cwd: string, name: string) => (/^(?:[\\/~.]|[A-Za-z]:)/.test(name) ? basename(resolve(cwd, name)) || name : name.replace(/^https?:\/\//, ""));

/** Whether there is a project where Keating was started, and not only a home folder full of other things. */
export async function isProject(cwd: string): Promise<boolean> {
  if (cwd === homedir()) return false;
  const marks = [".git", "package.json", "pyproject.toml", "Cargo.toml", "go.mod", "pom.xml", "build.gradle", "Gemfile", "composer.json", "Makefile"];
  return (await Promise.all(marks.map((name) => stat(`${cwd}/${name}`).then(() => true, () => false)))).includes(true);
}

async function codebaseCards(cwd: string, studied: StudiedCodebase): Promise<string[]> {
  const { dueCardsOf } = await import("../../codebase/cards.js");
  return dueCardsOf(cwd, studied.copy.index.repo);
}

/** Begins to study a codebase, or goes back to the one that is open. */
export async function showCodebase(deps: CodebaseDeps, name?: string, now?: () => number): Promise<void> {
  const { state, view } = deps;
  if (state.study && (!name || state.study.isAbout(name))) return view.setStudying(true);
  state.study?.end();
  const study = new StudySession(deps, now);
  state.study = study;
  const running = study.run(name);
  view.setStudying(true);
  // The learner may be here for an hour, and the keys belong to them the whole time.
  const over = running.finally(() => {
    if (state.study !== study) return;
    view.codebase.clear();
    state.study = null;
    if (!state.settled && !deps.renderer.isDestroyed) view.setStudying(false);
  });
  over.catch((error: unknown) => {
    if (state.settled || deps.renderer.isDestroyed) return;
    view.appendEntry({ id: `codebase-error-${Date.now()}`, kind: "error", title: "The codebase had to be closed", body: messageOf(error) });
  });
}

/** From the page to the conversation and back. */
export async function switchCodebase(deps: CodebaseDeps): Promise<void> {
  const { state, view } = deps;
  if (state.studying) view.setStudying(false);
  else await showCodebase(deps);
}
