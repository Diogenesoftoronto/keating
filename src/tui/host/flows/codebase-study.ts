/**
 * What is known of the codebase being studied, and what the learner has done
 * with it: the copy, its course and its story as they arrive, the record on
 * disk, and what helped with a question that is waiting for its answer.
 */
import type { CodebaseCourse, CourseUnit } from "../../../../shared/codebase/course.js";
import { courseStanding, emptyCourse, evidenceNow, openSitting, withActivity, withFinish, withPlace, withSittingHelped, type CourseRecord, type CourseStanding } from "../../../../shared/codebase/course-progress.js";
import { HelpLog } from "../../../../shared/codebase/help.js";
import { practiceBank } from "../../../../shared/codebase/practice.js";
import { afterUpdate, dueQuestions, emptyProgress, repositoryName, withAnswer, type CodebaseProgress } from "../../../../shared/codebase/progress.js";
import type { CodebaseQuestion, QuestionBank } from "../../../../shared/codebase/types.js";
import type { EvidenceKind } from "../../../../shared/evidence.js";
import { changeCodebaseRecord, codebaseRecordKey, recordCodebaseQuiz, type CodebaseRecord } from "../../../core/codebase-record.js";
import type { StudiedChange, StudyCopy, StudyLessons, StudyPart, StudyStory } from "../../../core/codebase-study.js";
import { buildAtlas, type Atlas } from "../../../../shared/codebase/atlas.js";

export class StudiedCodebase {
  readonly atlas: Atlas;
  readonly title: string;
  readonly help = new HelpLog();
  /** Accounts begun and not compared yet, by the id of their step. */
  readonly drafts = new Map<string, string>();
  lessons: StudyLessons | null = null;
  /** Undefined while it is being read, null when there is none. */
  story: StudyStory | null | undefined = undefined;
  trouble: string | null = null;
  /** What is different since the learner was last here. */
  news: StudiedChange | null = null;
  progress: CodebaseProgress;
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly cwd: string, readonly copy: StudyCopy, private readonly now: () => number, private readonly onTrouble: (error: unknown) => void) {
    this.atlas = buildAtlas(copy.index);
    this.title = repositoryName(copy.index.repo);
    this.progress = emptyProgress(codebaseRecordKey(copy.index.repo, copy.place.folder), copy.index.repo.sha, now());
  }

  get course(): CodebaseCourse | null { return this.lessons?.course ?? null; }
  get record(): CourseRecord { return this.progress.course ?? emptyCourse(this.now()); }
  get standing(): CourseStanding | null { return this.course && courseStanding(this.course, this.record, this.now()); }

  /** Everything practice may ask, the reasons people gave included. */
  get bank(): QuestionBank | null {
    if (!this.lessons) return null;
    const { questions, course } = this.lessons;
    return practiceBank(this.story ? { ...questions, questions: [...questions.questions, ...this.story.questions] } : questions, course, this.progress);
  }

  get due(): { questions: number; fresh: number } {
    const { bank } = this;
    if (!bank) return { questions: 0, fresh: 0 };
    return { questions: dueQuestions(bank, this.progress, this.now()).length, fresh: bank.questions.filter(({ id }) => !this.progress.questions[id]).length };
  }

  hear(part: StudyPart): void {
    if (part.kind === "lessons") this.lessons = part.lessons;
    if (part.kind === "news") {
      const { news } = part;
      const at = this.now();
      if (news?.walkthrough.steps.length) this.news = news;
      this.change((progress) => (news ? afterUpdate(progress, news.walkthrough, at) : { ...progress, sha: this.copy.index.repo.sha }));
    }
    if (part.kind !== "story") return;
    this.lessons = part.lessons;
    this.story = part.story;
    this.trouble = part.trouble;
  }

  /** Finds what was kept, and notes that it was opened. The commit it is about stays, until it is known what changed since. */
  async open(): Promise<void> {
    const at = new Date(this.now()).toISOString();
    const kept = await this.write((record) => ({ ...record, name: this.copy.place.name, title: this.title, openedAt: at }));
    if (kept) this.progress = kept.progress;
  }

  private write(change: (record: CodebaseRecord) => CodebaseRecord): Promise<CodebaseRecord | null> {
    const { place, index } = this.copy;
    const written = this.saving.then(() => changeCodebaseRecord(this.cwd, { repo: index.repo, name: place.name, folder: place.folder }, change, this.now()));
    // What was done stays on screen; only the next visit would miss it.
    const settled = written.catch((error: unknown) => { this.onTrouble(error); return null; });
    this.saving = settled;
    return settled;
  }

  /** Changes the progress at once, and on disk as soon as it is its turn. */
  change(change: (progress: CodebaseProgress) => CodebaseProgress): void {
    this.progress = change(this.progress);
    void this.write((record) => ({ ...record, progress: change(record.progress) }));
  }

  changeCourse(change: (record: CourseRecord) => CourseRecord): void {
    const at = this.now();
    const { course } = this;
    this.change((progress) => {
      const next = change(progress.course ?? emptyCourse(at));
      return next === progress.course ? progress : { ...progress, studiedAt: at, course: course ? withFinish(next, course, at) : next };
    });
  }

  /** Waits until everything is on disk. */
  async saved(): Promise<void> { await this.saving; }

  at(lesson: string, step: string): void { this.changeCourse((record) => withPlace(record, lesson, step)); }

  /** Writes down what came of a step, and says what it counts as. */
  settle(unit: CourseUnit, id: string, { credit, kind }: { credit?: number; kind?: EvidenceKind }): EvidenceKind {
    const at = this.now();
    const evidence = kind ?? evidenceNow(unit, this.record.activities[id], this.help.since(id), at);
    this.changeCourse((record) => withActivity(record, id, evidence, credit, at));
    this.help.settle(id);
    return evidence;
  }

  answered(question: CodebaseQuestion, credit: number, helped: boolean): void {
    const at = this.now();
    this.change((progress) => withAnswer(progress, question, credit, at, helped));
  }

  /** Puts a question. The page before it is gone by then, and what was on that is no help any more. */
  asks(id: string): void {
    this.help.see(false);
    this.help.ask(id);
  }

  /** Something that explains the code is in view, or is not. A checkpoint that is open turns into practice. */
  sees(explains: boolean): void {
    this.help.see(explains);
    if (!explains || !this.course) return;
    const open = this.course.units.filter((unit) => { const sitting = openSitting(this.record, unit); return sitting && !sitting.helped; });
    if (open.length) this.changeCourse((record) => open.reduce(withSittingHelped, record));
  }

  /** The unit whose checkpoint would turn into practice if something were looked up now. */
  get atStake(): CourseUnit | null {
    return this.course?.units.find((unit) => { const sitting = openSitting(this.record, unit); return sitting !== undefined && !sitting.helped; }) ?? null;
  }

  /** Writes answers given without help into the learner's record. */
  async report(credits: readonly number[]): Promise<void> {
    await recordCodebaseQuiz(this.cwd, this.copy.index.repo, credits, `codebase-${this.now().toString(36)}-${credits.length}`).catch(this.onTrouble);
  }
}
