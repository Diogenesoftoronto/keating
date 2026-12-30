//! At the right of a lesson: how far the learner is, what is due, what they can ask Keating, and what happened last.

use gpui::{AnyElement, App, Context, IntoElement, div, prelude::*, relative};
use keating_contracts::{
    course::{Handing, View},
    time,
};
use keating_frame::{ActiveKeating as _, browse, day_or_time, due};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, avatar, button, eyebrow, hint, meter, rem, words};

use crate::{
    asks::asks,
    card::role_name,
    paper::work_for,
    workspace::{Page, Talk, Workspace},
};

/// The web app's own courses, where people work on one at the same time.
const TOGETHER: &str = "https://chat.keating.help/courses";

const MOST_NEWS: usize = 6;

pub fn rail(workspace: &Workspace, view: &View, cx: &mut Context<Workspace>) -> AnyElement {
    let of = cx.colours();
    let part = || div().flex().flex_col().gap(rem(0.25));
    let title = |title: &'static str, cx: &App| eyebrow(title, cx).text_color(cx.colours().ink_soft);
    let (done, all) = view.progress();
    let progress = part().child(title("Progress", cx)).child(
        div()
            .flex()
            .items_center()
            .gap(rem(0.4))
            .child(meter("Progress", done as f32, all as f32, of.green, cx))
            .child(words(format!("{done} of {all}")).mono(0.53, cx).text_color(of.ink_soft)),
    );
    let people = (view.course.members.len() > 1).then(|| {
        part().child(title("Everyone in this course", cx)).children(view.course.members.iter().map(|member| {
            let is_me = member.account_id == view.viewer.account_id;
            let name = if is_me { "You".to_owned() } else { member.display_name.clone() };
            div()
                .flex()
                .items_center()
                .gap(rem(0.4))
                .child(avatar(member.display_name.clone(), None, 1.1, cx))
                .child(div().min_w_0().child(words(name)).child(hint(role_name(member.role), cx)))
        }))
    });
    let due = due_work(workspace, view, cx);
    let lesson = workspace.lesson.as_deref().and_then(|id| view.course.lesson(id));
    let talk = Talk(cx.weak_entity());
    let actions = asks(&view.course.title, lesson, workspace.page == Page::Review).into_iter().map(|ask| {
        let (talk, prompt) = (talk.clone(), ask.prompt);
        button(ask.id, ask.label)
            .ghost()
            .small()
            .named(format!("{}: {}", ask.label, ask.description))
            .on_click(move |_, window, cx| talk.propose(&prompt, window, cx))
    });
    let actions =
        part().items_start().gap(rem(0.1)).child(title("Work with Keating", cx).pb(rem(0.15))).children(actions);
    let news = view.course.activity.iter().take(MOST_NEWS).enumerate().map(|(index, entry)| {
        div()
            .id(("news", index))
            .flex()
            .items_baseline()
            .gap(rem(0.4))
            .child(words(entry.message.clone()).flex_1().min_w_0())
            .child(div().flex_none().mono(0.48, cx).text_color(of.ink_faint).child(day_or_time(&entry.created_at)))
    });
    let news: Vec<_> = news.collect();
    let has_news = !news.is_empty();
    let news = part()
        .gap(rem(0.35))
        .child(title("Recent activity", cx))
        .children(news)
        .when(!has_news, |this| this.child(hint("Nothing has happened here yet.", cx)));
    let together = part()
        .items_start()
        .child(title("With other people", cx))
        .child(
            words(
                "Discussion, live rooms and invitations are in the web app. A course on this computer is not sent \
                 there.",
            )
            .text_color(of.ink_soft),
        )
        .child(
            button("together", "Open the web app")
                .ghost()
                .small()
                .after(Glyph::Ext)
                .on_click(|_, _, cx| browse(TOGETHER, cx)),
        );
    div()
        .flex()
        .flex_col()
        .gap(rem(1.1))
        .ui(0.58, cx)
        .line_height(relative(1.4))
        .child(progress)
        .children(due)
        .children(people)
        .child(actions)
        .child(news)
        .child(together)
        .into_any_element()
}

/// The assignments that are not handed in, the one that is wanted first at the top.
fn due_work(workspace: &Workspace, view: &View, cx: &mut Context<Workspace>) -> Option<AnyElement> {
    let of = cx.colours();
    let now = cx.keating().store.learning().now();
    let is_open = |id: &str| work_for(view, id).is_none_or(|work| work.status != Handing::Submitted);
    let mut open: Vec<_> = view.course.assignments.iter().filter(|one| is_open(&one.id)).collect();
    if open.is_empty() {
        return None;
    }
    let at = |due_at: &Option<String>| due_at.as_deref().and_then(time::parse);
    open.sort_by_key(|one| at(&one.due_at).unwrap_or(i64::MAX));
    let rows = open.into_iter().take(5).map(|one| {
        let when = at(&one.due_at);
        let is_late = when.is_some_and(|when| when < now);
        let says = when.map_or("No fixed due date".to_owned(), |when| due(when, now));
        let lesson = one.lesson_id.clone();
        let go = cx.listener(move |workspace: &mut Workspace, _, window, cx| {
            workspace.open_work(lesson.as_deref(), window, cx);
        });
        div()
            .flex()
            .flex_col()
            .items_start()
            .child(
                button(gpui::SharedString::from(format!("due {}", one.id)), one.title.clone())
                    .ghost()
                    .small()
                    .glyph(Glyph::Checklist)
                    .on_click(go),
            )
            .child(hint(says, cx).pl(rem(0.4)).text_color(if is_late { of.red } else { of.ink_soft }))
    });
    let rows: Vec<_> = rows.collect();
    let _ = workspace;
    Some(
        div()
            .flex()
            .flex_col()
            .gap(rem(0.3))
            .child(eyebrow("To hand in", cx).text_color(of.ink_soft))
            .children(rows)
            .into_any_element(),
    )
}

impl Workspace {
    /// Opens the lesson of an assignment, or the shelf with those of the whole course.
    fn open_work(&mut self, lesson: Option<&str>, window: &mut gpui::Window, cx: &mut Context<Self>) {
        self.page = Page::Read;
        match lesson.map(str::to_owned).or_else(|| self.lesson.clone()) {
            Some(id) => {
                if lesson.is_none() {
                    self.open.insert(crate::reading::ASSIGNMENTS.into(), true);
                }
                self.show_lesson(&id, window, cx);
            }
            None => self.turn_to(Page::Read, window, cx),
        }
    }
}
