//! The course of a repository, and practice with it.
//!
//! The course says what a learner will be able to do, takes them there in lessons, and lets a checkpoint decide. What
//! a page holds, what an answer is worth, and what comes back when is worked out by the web app's own rules in the
//! reader (`desktop/contract/reader/course.ts`, `learn.ts` and `practice.ts`). This crate draws the pages, takes the
//! answers, and says what helped with them.
//!
//! [`COURSE`] and [`PRACTICE`] are two views of the open codebase, which the app hands to
//! [`keating_screen_codebases::bring`].

mod arrange;
mod beside;
mod board;
mod cards;
mod check;
mod course;
pub mod data;
mod excerpt;
mod explain;
mod impact;
mod learn;
mod lesson;
mod pages;
mod parts;
mod practice;
mod quiz;
mod rail;
mod step;
mod trace;
mod verdict;
mod wire;
mod wire_layout;

use gpui::AppContext as _;
use keating_kit::Glyph;
use keating_screen_codebases::View;

/// The course: its units, their lessons, and the checkpoints that decide.
pub const COURSE: View = View {
    path: "course",
    name: "Course",
    glyph: Glyph::Route,
    shows: &["course", "stop"],
    count: |study| {
        let standing = study.standing();
        (standing.shown > 0).then(|| format!("{}/{}", standing.shown, standing.units).into())
    },
    open: |study, window, cx| cx.new(|cx| course::CourseView::new(study, window, cx)).into(),
};

/// Questions about the whole repository or a part of it, which return on their day.
pub const PRACTICE: View = View {
    path: "practice",
    name: "Practice",
    glyph: Glyph::Quiz,
    shows: &["practise"],
    count: |study| Some(study.standing().due).filter(|due| *due > 0).map(|due| format!("{due} due").into()),
    open: |study, window, cx| cx.new(|cx| practice::PracticeView::new(study, window, cx)).into(),
};

/// Both of them, in the order of the row.
pub static VIEWS: &[View] = &[COURSE, PRACTICE];
