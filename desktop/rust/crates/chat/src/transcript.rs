//! How the words of a lesson are drawn: the learner's on a card at the right, the tutor's across the page.

use std::rc::Rc;

use gpui::{
    AnyElement, App, ClickEvent, ClipboardItem, Context, ElementId, Entity, IntoElement, Role, SharedString, Window,
    base::{self, TextView},
    div,
    prelude::*,
    px, relative,
};
use keating_activities::page_card;
use keating_contracts::{openui, page::Page, passage_quote::Quote, review_notice::Notice, text::cut};
use keating_frame::{Deed, Exercise, Lesson, Mood, Reply, Said, Shown, ToolUse, browse, plans, ui_settings};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, button, card, dress, eyebrow, hint, icon, icon_button, loading,
    named, prose, rem, warning, words,
};
use keating_tutor::{
    notorganic,
    trouble::{Kind, Trouble},
};

use crate::Chat;

/// The card at the right, on which the learner's words and deeds stand.
fn own_card(name: impl Into<ElementId>, label: String, cx: &App) -> keating_kit::Named {
    let of = cx.colours();
    named(name, Role::Article, label)
        .max_w(relative(0.78))
        .py(rem(0.4))
        .px(rem(0.6))
        .border_1()
        .border_color(of.line_strong)
        .rounded(rem(0.1923))
        .bg(of.card)
        .raised(cx)
        .ui(0.7212, cx)
        .line_height(relative(1.5))
}

/// What the learner wrote.
pub(crate) fn learner(said: &Said, index: usize, cx: &mut Context<Chat>) -> AnyElement {
    let of = cx.colours();
    let quotes: Vec<_> =
        said.quotes.iter().enumerate().map(|(place, quote)| quoted(quote, (index, place), cx)).collect();
    let is_only_quoted = said.words.is_empty() && said.quotes.iter().all(|quote| quote.comment.is_none());
    let count = said.quotes.len();
    let about = if count == 1 { "Asked about this passage." } else { "Asked about these passages." };
    let pictures = match said.pictures {
        0 => None,
        1 => Some("1 picture".to_owned()),
        count => Some(format!("{count} pictures")),
    };
    div()
        .flex()
        .justify_end()
        .child(
            own_card(("learner", index), format!("You: {}", said.words), cx)
                .flex()
                .flex_col()
                .gap(rem(0.5))
                .children(quotes)
                .when(!said.words.is_empty(), |this| this.child(div().child(said.words.clone())))
                .when(is_only_quoted && count > 0, |this| this.child(div().text_color(of.ink_soft).child(about)))
                .children(pictures.map(|pictures| hint(pictures, cx))),
        )
        .into_any_element()
}

/// A passage in a message of the learner. It leads to where it comes from.
fn quoted(quote: &Quote, (index, place): (usize, usize), cx: &mut Context<Chat>) -> AnyElement {
    let of = cx.colours();
    let label = quote.source.label().to_owned();
    let go = {
        let quote = quote.clone();
        cx.listener(move |chat, _: &ClickEvent, _, cx| chat.reveal(&quote, cx))
    };
    div()
        .flex()
        .flex_col()
        .gap(rem(0.2))
        .child(
            words(quote.exact.clone())
                .pl(rem(0.5))
                .border_l_2()
                .border_color(of.line_strong)
                .font_family(cx.look().fonts.reading.clone())
                .italic(),
        )
        .children(quote.comment.clone().map(|comment| words(comment).pl(rem(0.6))))
        .child(
            div()
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.4))
                .pl(rem(0.6))
                .child(hint(format!("From {label}"), cx))
                .child(
                    button(SharedString::from(format!("source of {index} {place}")), "Go to source")
                        .ghost()
                        .small()
                        .glyph(Glyph::Ext)
                        .on_click(go),
                ),
        )
        .into_any_element()
}

/// What the learner did in an activity, to read it again.
pub(crate) fn deed(deed: &Deed, index: usize, cx: &App) -> AnyElement {
    let of = cx.colours();
    let items = deed.items.iter().enumerate().map(|(place, (label, value))| {
        if deed.is_answer {
            return div()
                .flex()
                .flex_col()
                .gap(rem(0.25))
                .when(place > 0, |this| this.pt(rem(0.45)).border_t_1().border_color(of.line))
                .child(div().ui(0.625, cx).font_weight(dress::SEMIBOLD).child(format!("{}. {label}", place + 1)))
                .child(div().pl(rem(0.45)).border_l_2().border_color(of.green).child(value.clone()));
        }
        // The words of a note need no name.
        let label = (label != "Value").then(|| hint(label.clone(), cx).font_weight(dress::MEDIUM));
        div().flex().flex_col().children(label).child(words(value.clone()))
    });
    let items: Vec<_> = items.collect();
    div()
        .flex()
        .justify_end()
        .child(
            own_card(("learner", index), format!("You: {}", deed.title), cx)
                .flex()
                .flex_col()
                .gap(rem(0.45))
                .child(
                    div()
                        .flex()
                        .items_start()
                        .gap(rem(0.35))
                        .child(div().pt(rem(0.12)).text_color(of.green_deep).child(icon(Glyph::Check).size(17.0)))
                        .child(
                            div()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .child(div().font_weight(dress::SEMIBOLD).child(deed.title.clone()))
                                .when(!deed.summary.is_empty(), |this| {
                                    this.child(div().ui(0.625, cx).text_color(of.ink_soft).child(deed.summary.clone()))
                                }),
                        ),
                )
                .children(items),
        )
        .into_any_element()
}

/// Where an answer stands in the lesson.
pub(crate) struct Place {
    pub index: usize,
    /// It goes on with the answer above it.
    pub goes_on: bool,
    pub is_last: bool,
    /// Its broken activities are being written again.
    pub is_mended: bool,
}

/// An answer of the tutor.
pub(crate) fn reply(
    chat: &mut Chat,
    reply: &Entity<Reply>,
    Place { index, goes_on, is_last, is_mended }: Place,
    window: &mut Window,
    cx: &mut Context<Chat>,
) -> AnyElement {
    let shown: Vec<AnyElement> = {
        // The exercises are taken out first, because drawing one may make its view.
        let may_think = ui_settings(cx).show_reasoning;
        let pieces = reply.read(cx).shown().map(|shown| Piece::of(shown, is_mended));
        let pieces: Vec<_> = pieces.filter(|piece| may_think || !matches!(piece, Piece::Thoughts(_))).collect();
        pieces
            .into_iter()
            .enumerate()
            .map(|(place, piece)| piece.draw(chat, reply, (index, place), window, cx))
            .collect()
    };
    let (is_arriving, was_stopped, notice, has_text) = {
        let reply = reply.read(cx);
        (reply.is_arriving(), reply.was_stopped(), reply.notice().copied(), !reply.text().is_empty())
    };
    let sources: Vec<_> = reply.read(cx).sources().map(|source| (source.title.clone(), source.url.clone())).collect();
    let is_waiting = is_arriving && shown.is_empty();
    let notice = notice.map(|notice| match notice {
        Notice::Unverified => warning("Not everything in this answer could be checked.", cx),
        Notice::Withheld => warning("Keating held this answer back.", cx),
    });
    let links = sources.into_iter().enumerate().map(|(place, (title, url))| {
        button(SharedString::from(format!("source {index} {place}")), title)
            .ghost()
            .small()
            .after(Glyph::Ext)
            .on_click(move |_, _, cx| browse(&url, cx))
    });
    let links: Vec<_> = links.collect();
    let copy = {
        let reply = reply.clone();
        icon_button(("copy", index), Glyph::Copy, "Copy the answer")
            .small()
            .on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(reply.read(cx).text())))
    };
    let quote = {
        let reply = reply.clone();
        icon_button(("quote", index), Glyph::Quote, "Quote the selected passage, or this whole answer")
            .small()
            .on_click(cx.listener(move |chat, _, window, cx| chat.quote_reply(&reply, window, cx)))
    };
    named(("reply", index), Role::Article, "Keating")
        .flex()
        .flex_col()
        .gap(rem(0.6))
        .when(!goes_on, |this| this.child(eyebrow("Keating", cx)))
        .children(shown)
        .when(is_waiting, |this| this.child(div().flex().child(loading("Thinking", cx))))
        .children(notice)
        .when(!links.is_empty(), |this| this.child(div().flex().flex_wrap().gap(rem(0.2)).children(links)))
        .when(was_stopped, |this| this.child(hint("You stopped this answer.", cx)))
        .when(!is_arriving && has_text, |this| {
            this.child(
                div()
                    .flex()
                    .gap(rem(0.2))
                    .child(copy)
                    .child(quote)
                    .when(is_last && was_stopped, |this| this.child(again(cx))),
            )
        })
        .into_any_element()
}

fn again(cx: &mut Context<Chat>) -> impl IntoElement + use<> {
    button("again", "Try again").small().glyph(Glyph::Refresh).on_click(cx.listener(|chat, _, _, cx| chat.retry(cx)))
}

/// The text of an answer. Its links go through the chat, and what the learner marks can be quoted.
fn answer(text: &Entity<base::TextViewState>, reply: &Entity<Reply>, cx: &mut Context<Chat>) -> TextView {
    let (chat, there, text_view) = (cx.weak_entity(), reply.clone(), text.downgrade());
    let follow = {
        let chat = chat.clone();
        move |link: &SharedString, _: &ClickEvent, window: &mut Window, cx: &mut App| {
            chat.update(cx, |chat, cx| chat.follow_link(link, window, cx)).ok();
        }
    };
    prose(text, cx).on_link_click(follow).on_selection_change(move |selection, window, cx| {
        let passage = selection.map(|selection| (selection.text.clone(), selection.position));
        let (there, text) = (there.clone(), text_view.clone());
        // The text view is being changed while it says this.
        let chat = chat.clone();
        window.defer(cx, move |_, cx| {
            chat.update(cx, |chat, cx| chat.mark(passage, &there, text, cx)).ok();
        });
    })
}

/// A part of an answer, taken out of it.
enum Piece {
    Prose(Entity<base::TextViewState>),
    Activity(Entity<Exercise>),
    Remark(&'static str),
    Thoughts(Entity<base::TextViewState>),
    Page(Rc<Page>),
    Tool(ToolUse),
}

/// So much of what a tool was asked and gave back is shown to those who want to see it.
const MOST_DETAIL: usize = 6_000;
const MENDED: &str = "This activity could not be displayed. Keating writes it again.";

impl Piece {
    fn of(shown: &Shown, is_mended: bool) -> Self {
        match shown {
            Shown::Prose(text) => Self::Prose(text.clone()),
            Shown::Activity(exercise) => Self::Activity(exercise.clone()),
            Shown::Arriving => Self::Remark(openui::ARRIVING),
            Shown::Failed => Self::Remark(if is_mended { MENDED } else { openui::NOT_SHOWN }),
            Shown::Thoughts(text) => Self::Thoughts(text.clone()),
            Shown::Page(page) | Shown::Tool(ToolUse { page: Some(page), .. }) => Self::Page(page.clone()),
            Shown::Tool(tool) => Self::Tool(tool.clone()),
        }
    }

    fn draw(
        self,
        chat: &mut Chat,
        reply: &Entity<Reply>,
        place: (usize, usize),
        window: &mut Window,
        cx: &mut Context<Chat>,
    ) -> AnyElement {
        let of = cx.colours();
        match self {
            Self::Prose(text) => answer(&text, reply, cx).into_any_element(),
            Self::Activity(exercise) => chat.activity(&exercise, window, cx),
            Self::Remark(remark) => div()
                .py(rem(0.36))
                .px(rem(0.5))
                .border_l_2()
                .border_color(of.line)
                .child(words(remark).ui(0.625, cx).text_color(of.ink_soft))
                .into_any_element(),
            Self::Thoughts(text) => thoughts(chat, text, place, cx),
            Self::Page(page) => page_card(format!("page {} {}", reply.entity_id(), place.1), page).into_any_element(),
            Self::Tool(tool) => match plans::proposed(&tool) {
                Some(proposal) => chat.plan_change(proposal, cx).into_any_element(),
                None => tool_line(&tool, cx),
            },
        }
    }
}

/// What the model thought, closed until the learner wants to see it.
fn thoughts(
    chat: &Chat,
    text: Entity<base::TextViewState>,
    (index, place): (usize, usize),
    cx: &mut Context<Chat>,
) -> AnyElement {
    let key = (index, place);
    let of = cx.colours();
    // The set has those that are not as the learner's settings have them.
    let is_open = chat.open_thoughts.contains(&key) != ui_settings(cx).auto_expand_reasoning;
    let id = SharedString::from(format!("thoughts {index} {place}"));
    div()
        .flex()
        .flex_col()
        .items_start()
        .child(
            button(id, "What Keating considered")
                .ghost()
                .small()
                .glyph(Glyph::Bulb)
                .after(if is_open { Glyph::Chevu } else { Glyph::Chev })
                .expanded(is_open)
                .on_click(cx.listener(move |chat, _, _, cx| {
                    if !chat.open_thoughts.remove(&key) {
                        chat.open_thoughts.insert(key);
                    }
                    cx.notify();
                })),
        )
        .children(is_open.then(|| {
            div()
                .w_full()
                .pl(rem(0.5))
                .border_l_2()
                .border_color(of.line)
                .child(prose(&text, cx).text_size(rem(0.6)).text_color(of.ink_soft))
        }))
        .into_any_element()
}

fn tool_line(tool: &ToolUse, cx: &App) -> AnyElement {
    let of = cx.colours();
    let name = tool.name.replace(['_', '-'], " ");
    let (glyph, word, colour) = match &tool.result {
        None => (Glyph::Tool, "at work", of.ink_soft),
        Some(result) if result.is_tool_error() => (Glyph::Alert, "did not work", of.amber),
        Some(_) => (Glyph::Check, "done", of.green_deep),
    };
    let line = named(ElementId::Name(format!("tool {}", tool.id).into()), Role::Status, format!("{name}: {word}"))
        .flex()
        .items_center()
        .gap(rem(0.24))
        .mono(0.5048, cx)
        .text_color(of.ink_soft)
        .child(div().text_color(colour).child(icon(glyph).size(13.0)))
        .child(div().font_weight(dress::MEDIUM).child(name))
        .child(div().text_color(of.ink_faint).child(word));
    if !ui_settings(cx).show_tool_ui {
        return line.into_any_element();
    }
    // What a tool gives back can come from strangers. It is shown as text.
    let asked = serde_json::to_string_pretty(&tool.arguments).unwrap_or_default();
    let came = tool.result.as_ref().map(|result| result.texts().collect::<Vec<_>>().join("\n"));
    let detail = |title: &'static str, text: &str| {
        let shown = cut(text, MOST_DETAIL);
        let more = if shown.len() < text.len() { "\n…" } else { "" };
        div()
            .child(div().mono(0.49, cx).text_color(of.ink_soft).child(title))
            .child(words(format!("{shown}{more}")).mono(0.5, cx).line_height(relative(1.45)))
    };
    let details = div()
        .id(ElementId::Name(format!("details {}", tool.id).into()))
        .flex()
        .flex_col()
        .gap(rem(0.3))
        .max_h(rem(12.0))
        .overflow_y_scroll()
        .pl(rem(0.5))
        .border_l_2()
        .border_color(of.line)
        .child(detail("Asked", &asked))
        .children(came.map(|came| detail("Came back", &came)));
    div().flex().flex_col().gap(rem(0.3)).child(line).child(details).into_any_element()
}

/// Why there is no whole answer, and what the learner can do.
pub(crate) fn trouble(trouble: &Trouble, cx: &mut Context<Chat>) -> AnyElement {
    let of = cx.colours();
    let way_out = match trouble.kind {
        Kind::Auth => Some(
            button("another-key", "Use another key")
                .glyph(Glyph::Key)
                .on_click(cx.listener(|chat, _, window, cx| chat.connect_wanted(window, cx))),
        ),
        Kind::Download => Some(
            button("get-tutor", "Download it")
                .glyph(Glyph::Down)
                .on_click(cx.listener(|chat, _, window, cx| chat.connect_wanted(window, cx))),
        ),
        Kind::SignIn => Some(
            button("sign-in-again", "Sign in / Sign up")
                .glyph(Glyph::Signin)
                .on_click(cx.listener(|chat, _, window, cx| chat.sign_in(window, cx))),
        ),
        Kind::Wallet => Some(
            button("open-account", "Open your account")
                .after(Glyph::Ext)
                .on_click(|_, _, cx| browse(notorganic::account_page(), cx)),
        ),
        _ => None,
    };
    card()
        .border_color(of.red)
        .child(words(trouble.title).role(Role::Alert).font_weight(dress::SEMIBOLD).ui(0.673, cx).aloud_at_once())
        .child(words(trouble.description.to_string()).ui(0.625, cx).line_height(relative(1.5)).aloud())
        .when(!trouble.recovery.is_empty(), |this| {
            this.child(
                words(trouble.recovery.to_string()).ui(0.625, cx).line_height(relative(1.5)).text_color(of.ink_soft),
            )
        })
        .child(
            div()
                .flex()
                .gap(rem(0.3))
                .pt(rem(0.2))
                .children(way_out.map(|button| button.small().accent()))
                .child(again(cx)),
        )
        .into_any_element()
}

/// Says that the provider is asked again soon.
pub(crate) fn mood(lesson: &Lesson, cx: &App) -> Option<AnyElement> {
    match lesson.mood() {
        Mood::Waiting(trouble, pause) => {
            let seconds = pause.as_secs().max(1);
            Some(
                hint(format!("{}. Keating asks again in {seconds} s.", trouble.title.trim_end_matches('.')), cx)
                    .py(px(4.0))
                    .into_any_element(),
            )
        }
        _ => None,
    }
}
