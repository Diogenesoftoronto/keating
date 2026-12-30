//! A codebase that is open: the bar with its name, the row of views, and the one that is chosen.

use std::collections::HashMap;

use gpui::{
    AnyView, AnyWindowHandle, App, Context, Entity, FocusHandle, Focusable, Global, IntoElement, KeyDownEvent, Render,
    Role, SharedString, Window, base, div, prelude::*, px, relative,
};
use keating_frame::{Back, Place, everywhere, go};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, choice, dress, icon_button, loading, named, rem, tabs, words,
};

use crate::{
    Address, Study, VIEWS, View,
    finder::{Finder, FinderEvent},
};

pub struct Workspace {
    study: Entity<Study>,
    /// The views that the learner has been to, by their paths. They stay as they were left.
    views: HashMap<&'static str, AnyView>,
    finder: Option<Entity<Finder>>,
    is_finding: bool,
    keyboard: FocusHandle,
}

impl Focusable for Workspace {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.keyboard.clone()
    }
}

/// The codebase that is open stays open while the learner looks at another screen.
struct Held {
    window: AnyWindowHandle,
    link: String,
    workspace: Entity<Workspace>,
}

struct Open(Option<Held>);

impl Global for Open {}

/// The open codebase, when the link leads to it.
pub(crate) fn open_one(link: &str, window: &Window, cx: &App) -> Option<Entity<Workspace>> {
    let held = cx.try_global::<Open>()?.0.as_ref()?;
    let is_it = held.link == link || held.workspace.read(cx).study.read(cx).about().link == link;
    (is_it && held.window == window.window_handle()).then(|| held.workspace.clone())
}

/// Opens a codebase in the place of the one before.
pub(crate) fn keep(link: &str, study: Entity<Study>, window: &mut Window, cx: &mut App) -> Entity<Workspace> {
    let workspace = cx.new(|cx| Workspace::new(study, cx));
    let held = Held { window: window.window_handle(), link: link.to_owned(), workspace: workspace.clone() };
    cx.set_global(Open(Some(held)));
    workspace
}

/// Closes a codebase whose copy is about to go.
pub(crate) fn forget(key: &str, cx: &mut App) {
    let is_it = |held: &Held| held.workspace.read(cx).study.read(cx).about().key == key;
    if cx.try_global::<Open>().and_then(|open| open.0.as_ref()).is_some_and(is_it) {
        cx.set_global(Open(None));
    }
}

/// The view that shows an address.
fn view_of(address: &Address) -> &'static View {
    let is_it = |view: &&View| match address {
        Address::View(path) => view.path == path,
        address => view.shows.contains(&address.scheme()),
    };
    VIEWS.iter().find(is_it).unwrap_or(&VIEWS[0])
}

impl Workspace {
    fn new(study: Entity<Study>, cx: &mut Context<Self>) -> Self {
        cx.observe(&study, |_, _, cx| cx.notify()).detach();
        Self { study, views: HashMap::new(), finder: None, is_finding: false, keyboard: cx.focus_handle() }
    }

    fn find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.is_finding = true;
        match &self.finder {
            Some(finder) => finder.update(cx, |finder, cx| finder.show(window, cx)),
            None => {
                let finder = cx.new(|cx| Finder::new(&self.study, window, cx));
                cx.subscribe_in(&finder, window, |workspace, _, event: &FinderEvent, window, cx| {
                    let FinderEvent::Close = event;
                    workspace.is_finding = false;
                    window.focus(&workspace.keyboard, cx);
                    cx.notify();
                })
                .detach();
                self.finder = Some(finder);
            }
        }
        cx.notify();
    }

    /// `/` finds something, unless it is a letter that the learner writes.
    fn press(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let is_writing = window.context_stack().iter().any(|context| context.contains("Input"));
        if event.keystroke.key == "/" && !event.keystroke.modifiers.modified() && !is_writing && !self.is_finding {
            self.find(window, cx);
            cx.stop_propagation();
        }
    }

    fn bar(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let study = self.study.read(cx);
        let about = study.about().clone();
        let count = match about.files {
            1 => "1 file".to_owned(),
            files => format!("{} files", crate::timeline::number(files as f32)),
        };
        let commit = if about.is_changed { format!("{} and changes", about.commit) } else { about.commit.clone() };
        let place = match &about.folder {
            Some(folder) => Some(folder.clone()),
            None => (!about.place.is_empty()).then(|| format!("only {}", about.place)),
        };
        let facts =
            [Some(about.forge.name.clone()), about.languages.first().cloned(), Some(count), Some(commit), place];
        let facts: Vec<_> = facts.into_iter().flatten().filter(|fact| !fact.is_empty()).collect();
        let back = button("back", "Codebases")
            .ghost()
            .glyph(Glyph::Left)
            .on_click(|_, window, cx| go(Place::at(crate::SCREEN.path), window, cx));
        let is_updating = study.updating().is_some();
        let update = about.can_update.then(|| {
            icon_button("update", Glyph::Refresh, "Look whether the code has moved on")
                .disabled(is_updating)
                .on_click(cx.listener(|workspace, _, _, cx| workspace.study.update(cx, |study, cx| study.update(cx))))
        });
        let origin = about.forge.url.clone().map(|url| {
            icon_button("origin", Glyph::Ext, format!("Open it on {}", about.forge.name))
                .on_click(move |_, _, cx| cx.open_url(&url))
        });
        let of = cx.colours();
        let is_narrow = window.viewport_size().width < px(900.0);
        let name = "Find a file, a name or text, or ask a question";
        let find_small = icon_button("find", Glyph::Search, name)
            .on_click(cx.listener(|workspace, _, window, cx| workspace.find(window, cx)));
        let find = base::Button::new("find")
            .accessibility_label(name)
            .flex()
            .items_center()
            .gap(rem(1.2))
            .h(rem(1.3462))
            .pl(rem(0.48))
            .pr(rem(0.24))
            .framed(of.line)
            .bg(of.card)
            .ui(0.5529, cx)
            .text_color(of.ink_soft)
            .cursor_pointer()
            .hover(|style| style.border_color(of.ink).text_color(of.ink))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(cx.listener(|workspace, _, window, cx| workspace.find(window, cx)))
            .child("Find in this code")
            .child(
                div()
                    .px(rem(0.24))
                    .py(rem(0.1))
                    .border_1()
                    .border_color(of.line)
                    .rounded(px(2.0))
                    .bg(of.paper)
                    .mono(0.5048, cx)
                    .child("/"),
            );
        app_bar(about.name.clone())
            .subtitle(facts.join(" · "))
            .start(back)
            .child(if is_narrow { find_small.into_any_element() } else { find.into_any_element() })
            .children(update)
            .children(origin)
            .child(everywhere(cx))
    }

    fn row(&self, current: &'static View, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let study = self.study.read(cx);
        let choices = VIEWS.iter().map(|view| {
            let choice = choice(view.path, view.name).glyph(view.glyph);
            match (view.count)(study) {
                Some(count) => choice.count(count),
                None => choice,
            }
        });
        let choices: Vec<_> = choices.collect();
        let study = self.study.clone();
        tabs("views", "Ways to learn this code", choices, current.path, move |path, _, cx| {
            study.update(cx, |study, cx| study.go(Address::View(path.to_owned()), cx));
        })
    }

    /// What is happening to the codebase as a whole, or has just happened.
    fn remark(&self, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let of = cx.colours();
        let study = self.study.read(cx);
        let row = |role, name: SharedString| {
            named("remark", role, name)
                .flex()
                .flex_none()
                .items_center()
                .gap(rem(0.5))
                .px(rem(0.82))
                .py(rem(0.3))
                .border_b_1()
                .border_color(of.line)
                .bg(of.paper_deep)
                .ui(0.601, cx)
                .line_height(relative(1.45))
        };
        if let Some(stage) = study.updating() {
            let now = stage.steps.iter().find(|step| step.state == crate::data::StepState::Now);
            let doing = now.map_or("Looking for changes".to_owned(), |step| match &step.note {
                Some(note) => format!("{}, {note}", step.doing),
                None => step.doing.clone(),
            });
            let stop = button("stop-update", "Stop").small().on_click(cx.listener(|workspace, _, _, cx| {
                workspace.study.update(cx, |study, cx| study.stop_updating(cx));
            }));
            return Some(
                row(Role::Status, "Looking for changes".into())
                    .child(div().flex_1().flex().child(loading(doing, cx)))
                    .child(stop),
            );
        }
        let remark = study.remark()?.clone();
        let away =
            icon_button("put-away", Glyph::X, "Put this away").small().on_click(cx.listener(|workspace, _, _, cx| {
                workspace.study.update(cx, |study, cx| study.put_away_remark(cx));
            }));
        Some(
            row(if remark.is_trouble { Role::Alert } else { Role::Status }, remark.words.clone())
                .when(remark.is_trouble, |this| this.text_color(of.red).font_weight(dress::SEMIBOLD))
                .child(words(remark.words).flex_1().min_w_0())
                .child(away),
        )
    }
}

impl Render for Workspace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let view = view_of(self.study.read(cx).here());
        let study = self.study.clone();
        let shown = self.views.entry(view.path).or_insert_with(|| (view.open)(&study, window, cx)).clone();
        div()
            .size_full()
            .flex()
            .flex_col()
            .track_focus(&self.keyboard)
            .on_key_down(cx.listener(Self::press))
            .on_action(cx.listener(|workspace, _: &Back, _, cx| {
                // The first place in the codebase is left through the window's own way back.
                if !workspace.study.update(cx, |study, cx| study.go_back(cx)) {
                    cx.propagate();
                }
            }))
            .child(self.bar(window, cx))
            .child(self.row(view, cx))
            .children(self.remark(cx))
            .child(div().flex_1().min_h_0().child(shown))
            .children(self.finder.clone().filter(|_| self.is_finding))
    }
}
