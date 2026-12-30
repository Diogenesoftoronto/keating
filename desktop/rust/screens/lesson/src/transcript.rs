//! How the words of a lesson are drawn: the learner's on a card at the right, the tutor's across the page.

use gpui::{
    AnyElement, App, ClipboardItem, Context, ElementId, Entity, IntoElement, Role, SharedString, Window, base, div,
    prelude::*, px, relative,
};
use keating_contracts::{
    message::{Message, Part},
    openui,
    review_notice::Notice,
};
use keating_frame::{Lesson, Mood, Reply, Shown, ToolUse};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, card, dress, eyebrow, hint, icon, icon_button, loading, prose, rem,
    warning, words,
};
use keating_tutor::trouble::{Kind, Trouble};

use crate::LessonScreen;

/// What the learner wrote.
pub(crate) fn learner(message: &Message, index: usize, cx: &App) -> AnyElement {
    let of = cx.colours();
    let text = message.texts().collect::<Vec<_>>().join("\n");
    let pictures = message.parts().filter(|part| matches!(part, Part::Image(_))).count();
    div()
        .flex()
        .justify_end()
        .child(
            div()
                .id(("learner", index))
                .role(Role::Article)
                .aria_label(SharedString::from(format!("You: {text}")))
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
                .child(text)
                .when(pictures > 0, |this| this.child(hint(format!("{pictures} pictures"), cx))),
        )
        .into_any_element()
}

/// An answer of the tutor.
pub(crate) fn reply(
    screen: &mut LessonScreen,
    reply: &Entity<Reply>,
    index: usize,
    is_last: bool,
    window: &mut Window,
    cx: &mut Context<LessonScreen>,
) -> AnyElement {
    let shown: Vec<AnyElement> = {
        // The documents are taken out first, because drawing an activity may make its view.
        let pieces: Vec<_> = reply.read(cx).shown().map(Piece::of).collect();
        pieces.into_iter().enumerate().map(|(place, piece)| piece.draw(screen, (index, place), window, cx)).collect()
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
            .on_click(move |_, _, cx| cx.open_url(&url))
    });
    let copy = {
        let reply = reply.clone();
        icon_button(("copy", index), Glyph::Copy, "Copy the answer")
            .small()
            .on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(reply.read(cx).text())))
    };
    div()
        .id(("reply", index))
        .role(Role::Article)
        .aria_label("Keating")
        .flex()
        .flex_col()
        .gap(rem(0.4))
        .child(eyebrow("Keating", cx))
        .children(shown)
        .when(is_waiting, |this| this.child(div().flex().child(loading("Thinking", cx))))
        .children(notice)
        .child(div().flex().flex_wrap().gap(rem(0.2)).children(links))
        .when(was_stopped, |this| this.child(hint("You stopped this answer.", cx)))
        .when(!is_arriving && has_text, |this| {
            this.child(
                div().flex().gap(rem(0.2)).child(copy).when(is_last && was_stopped, |this| this.child(again(cx))),
            )
        })
        .into_any_element()
}

fn again(cx: &mut Context<LessonScreen>) -> impl IntoElement + use<> {
    button("again", "Try again")
        .small()
        .glyph(Glyph::Refresh)
        .on_click(cx.listener(|screen, _, _, cx| screen.retry(cx)))
}

/// A part of an answer, taken out of it.
enum Piece {
    Prose(Entity<base::TextViewState>),
    Activity(std::sync::Arc<keating_contracts::document::Document>),
    Remark(&'static str),
    Thoughts(Entity<base::TextViewState>),
    Tool(ToolUse),
}

impl Piece {
    fn of(shown: &Shown) -> Self {
        match shown {
            Shown::Prose(text) => Self::Prose(text.clone()),
            Shown::Activity(document) => Self::Activity(document.clone()),
            Shown::Arriving => Self::Remark(openui::ARRIVING),
            Shown::Failed => Self::Remark(openui::NOT_SHOWN),
            Shown::Thoughts(text) => Self::Thoughts(text.clone()),
            Shown::Tool(tool) => Self::Tool(tool.clone()),
        }
    }

    fn draw(
        self,
        screen: &mut LessonScreen,
        place: (usize, usize),
        window: &mut Window,
        cx: &mut Context<LessonScreen>,
    ) -> AnyElement {
        let of = cx.colours();
        match self {
            Self::Prose(text) => prose(&text, cx).into_any_element(),
            Self::Activity(document) => screen.activity(&document, window, cx).into_any_element(),
            Self::Remark(remark) => div()
                .py(rem(0.36))
                .px(rem(0.5))
                .border_l_2()
                .border_color(of.line)
                .child(words(remark).ui(0.625, cx).text_color(of.ink_soft))
                .into_any_element(),
            Self::Thoughts(text) => thoughts(screen, text, place, cx),
            Self::Tool(tool) => tool_line(&tool, cx),
        }
    }
}

/// What the model thought, closed until the learner wants to see it.
fn thoughts(
    screen: &LessonScreen,
    text: Entity<base::TextViewState>,
    (index, place): (usize, usize),
    cx: &mut Context<LessonScreen>,
) -> AnyElement {
    let key = (index, place);
    let of = cx.colours();
    let is_open = screen.open_thoughts.contains(&key);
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
                .on_click(cx.listener(move |screen, _, _, cx| {
                    if !screen.open_thoughts.remove(&key) {
                        screen.open_thoughts.insert(key);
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
    div()
        .id(ElementId::Name(format!("tool {}", tool.id).into()))
        .role(Role::Status)
        .aria_label(SharedString::from(format!("{name}: {word}")))
        .flex()
        .items_center()
        .gap(rem(0.24))
        .mono(0.5048, cx)
        .text_color(of.ink_soft)
        .child(div().text_color(colour).child(icon(glyph).size(13.0)))
        .child(div().font_weight(dress::MEDIUM).child(name))
        .child(div().text_color(of.ink_faint).child(word))
        .into_any_element()
}

/// Why there is no whole answer, and what the learner can do.
pub(crate) fn trouble(trouble: &Trouble, cx: &mut Context<LessonScreen>) -> AnyElement {
    let of = cx.colours();
    let is_key = trouble.kind == Kind::Auth;
    card()
        .border_color(of.red)
        .child(words(trouble.title).font_weight(dress::SEMIBOLD).ui(0.673, cx))
        .child(words(trouble.description.to_string()).ui(0.625, cx).line_height(relative(1.5)))
        .when(!trouble.recovery.is_empty(), |this| {
            this.child(
                words(trouble.recovery.to_string()).ui(0.625, cx).line_height(relative(1.5)).text_color(of.ink_soft),
            )
        })
        .child(div().flex().gap(rem(0.3)).pt(rem(0.2)).child(again(cx)).when(is_key, |this| {
            this.child(
                button("another-key", "Use another key")
                    .small()
                    .glyph(Glyph::Key)
                    .on_click(cx.listener(|screen, _, window, cx| screen.connect(window, cx))),
            )
        }))
        .into_any_element()
}

/// Says that the provider is asked again soon.
pub(crate) fn mood(lesson: &Lesson, cx: &App) -> Option<AnyElement> {
    match lesson.mood() {
        Mood::Waiting(trouble, pause) => {
            let seconds = pause.as_secs().max(1);
            Some(
                hint(format!("{} Keating asks again in {seconds} s.", trouble.title), cx)
                    .py(px(4.0))
                    .into_any_element(),
            )
        }
        _ => None,
    }
}
