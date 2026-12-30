//! Keating, and what the learner wrote, beside the paper.

use gpui::{
    Context, Div, Entity, Focusable as _, IntoElement, KeyDownEvent, Render, Role, Window, base,
    base::input::InputEvent, component::input::TextareaState, div, prelude::*, px, relative, rgb,
};
use keating_contracts::paper::{SavedAs, SavedPassage, page_of_source};
use keating_frame::now;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, choice, dress::SEMIBOLD, icon_button, named, question, rem, tabs, words,
};

use crate::{
    about::row,
    desk::{Desk, Target, Wish},
    parts::{Reading as _, cited, told, writing},
    read::Picked,
    set::readable,
    tutor::Tutor,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Tab {
    Chat,
    Notes,
    Words,
}

pub(crate) struct Aside {
    desk: Entity<Desk>,
    tutor: Entity<Tutor>,
    pub tab: Tab,
    /// It lies over the page, in a sheet that has a title and a button to close it.
    pub is_over: bool,
    notes: Entity<TextareaState>,
    /// A passage they want to put in their own words.
    attempt: Option<(Picked, Entity<TextareaState>)>,
}

impl Aside {
    pub(crate) fn new(desk: Entity<Desk>, tutor: Entity<Tutor>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        cx.observe(&tutor, |_, _, cx| cx.notify()).detach();
        cx.observe(&desk, |_, _, cx| cx.notify()).detach();
        let written = desk.read(cx).progress().notes().to_owned();
        let notes = cx.new(|cx| TextareaState::new(window, cx).auto_grow(6, 30).default_value(written));
        cx.subscribe(&notes, |aside, notes, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                let written = notes.read(cx).value().to_string();
                aside.desk.update(cx, |desk, cx| desk.change_later(|progress| progress.set_notes(&written), cx));
            }
        })
        .detach();
        Self { desk, tutor, tab: Tab::Chat, is_over: false, notes, attempt: None }
    }

    /// Asks for a passage in the learner's own words.
    pub(crate) fn explain(&mut self, picked: Picked, window: &mut Window, cx: &mut Context<Self>) {
        let text = cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 12));
        cx.observe(&text, |_, _, cx| cx.notify()).detach();
        let keyboard = text.focus_handle(cx);
        // The form is on the page only with the next frame.
        window.defer(cx, move |window, cx| window.focus(&keyboard, cx));
        self.attempt = Some((picked, text));
        self.tab = Tab::Notes;
        cx.notify();
    }

    fn keep(&mut self, cx: &mut Context<Self>) {
        let Some((picked, text)) = &self.attempt else { return };
        let answer = text.read(cx).value().trim().to_owned();
        if answer.is_empty() {
            return;
        }
        let quote = picked.quote.clone();
        let section = picked.section;
        self.desk.update(cx, |desk, cx| {
            let section = desk.paper.sections.get(section).map(|section| section.id.clone()).unwrap_or_default();
            let passage = SavedPassage { quote, section, kind: SavedAs::Explained, answer: Some(answer) };
            keating_sound::play("reader.passage.save");
            desk.change(|progress| progress.add_passage(&passage, now()), cx);
        });
        self.attempt = None;
        cx.notify();
    }

    fn form(&self, window: &Window, cx: &mut Context<Self>) -> Option<Div> {
        let (picked, text) = self.attempt.as_ref()?;
        let is_empty = text.read(cx).value().trim().is_empty();
        let keep = cx.listener(|aside, _, _, cx| aside.keep(cx));
        let leave = cx.listener(|aside, _, _, cx| {
            aside.attempt = None;
            cx.notify();
        });
        Some(
            div()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .pb(rem(0.7))
                .border_b_1()
                .border_color(cx.colours().line)
                .child(cited(picked.quote.exact.clone(), cx))
                .child(question("Say it in my words", cx).text_size(rem(0.8173)))
                .child(writing("The passage in my words", text, window, cx))
                .child(
                    row()
                        .child(
                            button("keep-explanation", "Save explanation")
                                .primary()
                                .small()
                                .disabled(is_empty)
                                .on_click(keep),
                        )
                        .child(button("leave-explanation", "Not now").ghost().small().on_click(leave)),
                ),
        )
    }

    /// A passage with what was said about it. `can_go` offers to remove it.
    fn passage(&self, at: usize, passage: SavedPassage, can_go: bool, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let label = passage.quote.source.label.clone().unwrap_or_default();
        let place = if passage.kind == SavedAs::Lost { format!("{label} · lost here") } else { label };
        let key = self.desk.read(cx).paper.key.clone();
        let target = Target {
            page: page_of_source(&key, &passage.quote.source.id).unwrap_or(1),
            block: None,
            quote: Some(passage.quote.exact.clone()),
        };
        let show = cx.listener(move |aside, _, _, cx| {
            let wish = Wish::GoTo { target: target.clone(), returns: true };
            aside.desk.update(cx, |_, cx| cx.emit(wish));
        });
        let exact = readable(&passage.quote.exact.clone().into());
        let open = base::Button::new(("passage", at))
            .accessibility_label(format!("{place}: {exact}"))
            .role(Role::Link)
            .flex_col()
            .items_start()
            .justify_start()
            .text_left()
            .w_full()
            .rounded(px(2.0))
            .cursor_pointer()
            .hover(|style| style.text_color(of.green_deep))
            .focus_visible(|style| style.focus_line(cx))
            .on_click(show)
            .child(div().mono(0.5048, cx).text_color(of.ink_faint).child(place))
            .child(div().w_full().reading(0.673, 1.5, cx).line_clamp(8).text_ellipsis().child(exact));
        let remove = can_go.then(|| {
            let remove = cx.listener(move |aside, _, _, cx| {
                aside.desk.update(cx, |desk, cx| desk.change(|progress| progress.remove_passage(at), cx));
            });
            icon_button(("remove", at), Glyph::Trash, "Remove this passage").small().on_click(remove)
        });
        let line = div().flex().items_start().gap(rem(0.3)).pl(rem(0.55)).py(rem(0.1)).border_l(px(3.0));
        let line = match passage.kind {
            SavedAs::Highlight => line.border_color(rgb(0xeab308)),
            SavedAs::Explained => line.border_color(of.green_deep),
            SavedAs::Lost => line.border_dashed().border_color(of.ink_soft),
        };
        line.child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(rem(0.2))
                .child(open)
                .children(passage.answer.map(|answer| words(answer).font_weight(gpui::FontWeight::MEDIUM))),
        )
        .children(remove)
    }
}

impl Render for Aside {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let passages = self.desk.read(cx).passages();
        let said: Vec<_> = passages
            .iter()
            .filter(|(_, passage)| passage.kind == SavedAs::Explained && passage.answer.is_some())
            .cloned()
            .collect();
        if said.is_empty() && self.tab == Tab::Words {
            self.tab = Tab::Notes;
        }
        let mut choices = vec![choice(Tab::Chat, "Chat"), choice(Tab::Notes, "Notes")];
        if !said.is_empty() {
            choices.push(choice(Tab::Words, "In your words"));
        }
        let choose = cx.listener(|aside, tab: &Tab, _, cx| {
            aside.tab = *tab;
            cx.notify();
        });
        let desk = self.desk.clone();
        let close = move |cx: &mut gpui::App| desk.update(cx, |_, cx| cx.emit(Wish::CloseAside));
        let escape = close.clone();
        let list = |rows: Vec<Div>| div().flex().flex_col().gap(rem(0.5)).children(rows);
        let is_chat = self.tab == Tab::Chat;
        if is_chat && self.tutor.read(cx).is_still() {
            let tutor = self.tutor.clone();
            window.defer(cx, move |window, cx| tutor.update(cx, |tutor, cx| tutor.begin(window, cx)));
        }
        let page = div().flex().flex_col().gap(rem(0.6)).px(rem(0.7)).pt(rem(0.7)).pb(rem(2.0));
        let page = match self.tab {
            Tab::Chat => div().size_full().child(self.tutor.clone()),
            Tab::Notes => {
                let rows =
                    passages.into_iter().map(|(at, passage)| self.passage(at, passage, true, cx)).collect::<Vec<_>>();
                let label =
                    words("Notes on this computer").mono(0.5288, cx).font_weight(SEMIBOLD).text_color(of.ink_soft);
                page.children(self.form(window, cx))
                    .child(label)
                    .child(writing("My notes", &self.notes, window, cx))
                    .children((!rows.is_empty()).then(|| list(rows)))
            }
            Tab::Words => {
                page.child(list(said.into_iter().map(|(at, passage)| self.passage(at, passage, false, cx)).collect()))
            }
        };
        let chat = self.tutor.read(cx).chat().filter(|_| is_chat).cloned();
        let menus = chat.map(|chat| div().children(chat.update(cx, |chat, cx| chat.others("this paper", cx))));
        let is_over = self.is_over;
        let head = (!is_over || menus.is_some()).then(|| {
            div()
                .flex_none()
                .flex()
                .items_center()
                .gap(rem(0.3))
                .pl(rem(0.7))
                .pr(rem(0.3))
                .pt(rem(0.3))
                .children((!is_over).then(|| words("Keating").font_weight(SEMIBOLD)))
                .child(div().flex_1())
                .children(menus)
                .children((!is_over).then(|| {
                    icon_button("close-aside", Glyph::X, "Close Keating").small().on_click(move |_, _, cx| close(cx))
                }))
        });
        let tab = tabs("aside-tabs", "Beside the paper", choices, self.tab, told(choose));
        let shown = div().id("aside-page").flex_1().min_h_0();
        let shown = if is_chat { shown } else { shown.overflow_y_scroll() };
        named("aside", Role::Complementary, "Keating")
            .size_full()
            .flex()
            .flex_col()
            .when(!is_over, |this| this.border_l_1().border_color(of.line).bg(of.paper))
            .ui(0.673, cx)
            .line_height(relative(1.5))
            .on_key_down(move |event: &KeyDownEvent, _, cx| {
                if event.keystroke.key == "escape" {
                    cx.stop_propagation();
                    escape(cx);
                }
            })
            .children(head)
            .child(div().flex_none().child(tab))
            .child(shown.child(page))
    }
}
