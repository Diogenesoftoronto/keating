//! The first page: open a repository or a folder, carry on with one, or take one of those that come with the app.

use std::rc::Rc;

use gpui::{
    AnyElement, App, Context, Entity, Focusable as _, FontWeight, HighlightStyle, IntoElement, PathPromptOptions,
    Render, Role, SharedString, StyledText, Task, Window,
    base::{self, input::InputEvent},
    component::{
        Sizable as _,
        input::{Input, InputState},
    },
    div,
    prelude::*,
    px, relative,
};
use keating_frame::{ActiveKeating as _, Place, everywhere, go, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, chip, confirm, dress, heading, headline, hint, icon,
    icon_button, loading, meter, named, rem, warning, words,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    data::{Begun, Ready, Record, Shelf},
    dress::{Reading as _, forge, scrolls},
    reader::Reader,
};

/// Under this width the columns of an entry stand below each other.
const NARROW: f32 = 760.0;
const GONE: &str = "The code is not on this device.";
const NO_DIALOG: &str =
    "Keating could not open a dialog for folders here. Write the path of the folder into the field.";

pub(crate) struct ShelfPage {
    reader: Reader,
    shelf: Option<Rc<Shelf>>,
    trouble: Option<SharedString>,
    link: Entity<InputState>,
    /// What is wrong with the link.
    problem: Option<SharedString>,
    /// The main language that the learner wants to read.
    language: Option<String>,
    removing: Option<Removing>,
    _asking: Option<Task<()>>,
    _checking: Option<Task<()>>,
}

/// What is about to be removed.
struct Removing {
    key: String,
    name: String,
    /// Its code is on this computer.
    is_here: bool,
}

impl ShelfPage {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let link = cx.new(|cx| InputState::new(window, cx).placeholder("github.com/owner/repository"));
        cx.subscribe_in(&link, window, |page, _, event: &InputEvent, window, cx| match event {
            InputEvent::PressEnter { .. } => page.open(window, cx),
            InputEvent::Change => {
                page.problem = None;
                cx.notify();
            }
            _ => {}
        })
        .detach();
        let place = link.focus_handle(cx);
        window.focus(&place, cx);
        let mut page = Self {
            reader: Reader::of(cx),
            shelf: None,
            trouble: None,
            link,
            problem: None,
            language: None,
            removing: None,
            _asking: None,
            _checking: None,
        };
        page.look(cx);
        page
    }

    /// Asks what there is. What the learner has done comes from their store.
    fn look(&mut self, cx: &mut Context<Self>) {
        let (store, reader) = (cx.keating().store.clone(), self.reader.clone());
        let records = work(async move { store.codebases().all_progress().await }, cx);
        self._asking = Some(cx.spawn(async move |this, cx| {
            // Without the records the list still opens everything.
            let records = records.await.unwrap_or_default();
            let asked = cx.update(|cx| reader.ask::<Shelf>("code.shelf", json!({ "progress": records }), cx));
            let shelf = asked.await;
            this.update(cx, |page, cx| {
                match shelf {
                    Ok(shelf) => (page.shelf, page.trouble) = (Some(Rc::new(shelf)), None),
                    Err(failure) => {
                        let general = "The part of Keating that reads code did not start. Try again.";
                        page.trouble = Some(sentence(failure, general));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let link = self.link.read(cx).value().trim().to_owned();
        if link.is_empty() {
            return;
        }
        #[derive(Default, Deserialize)]
        #[serde(default)]
        struct Checked {
            link: String,
            problem: Option<SharedString>,
        }
        let checking = self.reader.ask::<Checked>("code.link", json!({ "link": link }), cx);
        self._checking = Some(cx.spawn_in(window, async move |this, cx| {
            let checked = checking.await;
            this.update_in(cx, |page, window, cx| {
                match checked {
                    Ok(Checked { problem: Some(problem), .. }) => page.problem = Some(problem),
                    Ok(Checked { link, .. }) => go(Place::new(crate::SCREEN.path, link), window, cx),
                    Err(failure) => {
                        page.problem = Some(sentence(failure, "This link could not be checked. Try again."))
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn choose_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let prompt = Some("Open".into());
        let chosen =
            cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt });
        self._checking = Some(cx.spawn_in(window, async move |this, cx| {
            let chosen = chosen.await;
            this.update_in(cx, |page, window, cx| {
                match chosen {
                    Ok(Ok(Some(folders))) => {
                        if let Some(folder) = folders.first() {
                            go(Place::new(crate::SCREEN.path, format!("folder:{}", folder.display())), window, cx);
                        }
                    }
                    // The learner closed the dialog.
                    Ok(Ok(None)) => {}
                    Ok(Err(_)) | Err(_) => page.problem = Some(NO_DIALOG.into()),
                }
                cx.notify();
            })
            .ok();
        }));
    }

    /// Removes the code, and with `all` what the learner did with it as well.
    fn remove(&mut self, all: bool, cx: &mut Context<Self>) {
        let Some(Removing { key, .. }) = self.removing.take() else { return };
        crate::workspace::forget(&key, cx);
        let removing = self.reader.ask::<Value>("code.forget", json!({ "key": key, "all": all }), cx);
        let store = cx.keating().store.clone();
        self._asking = Some(cx.spawn(async move |this, cx| {
            // The page shows what is there afterwards, which is the repository itself when it could not be removed.
            if let Err(cause) = removing.await {
                keating_core::note!("a copy of a codebase was not removed: {cause}");
            } else if all {
                // When it cannot be saved the window says so, on every screen.
                drop(store.codebases().remove(&key).await);
            }
            this.update(cx, |page, cx| page.look(cx)).ok();
        }));
        cx.notify();
    }

    fn field(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let label = "A public repository on GitHub, Tangled or Radicle";
        let has_keyboard = self.link.focus_handle(cx).is_focused(window);
        let is_empty = self.link.read(cx).value().trim().is_empty();
        let help = "Paste github.com/owner/name, tangled.org/handle/name or rad:z…, or a link there to a folder, a file, \
                    a commit, a pull request or a patch. The path of a folder on this computer works as well.";
        div()
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .w(rem(36.0))
            .max_w_full()
            .mt(rem(0.4))
            .child(div().mono(0.5288, cx).font_weight(dress::SEMIBOLD).text_color(of.ink_soft).child(label))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(rem(0.5))
                    .p(rem(0.3))
                    .pl(rem(0.62))
                    .border(px(1.5))
                    .border_color(if self.problem.is_some() { of.red } else { of.line_strong })
                    .rounded(rem(0.24))
                    .bg(of.card)
                    .map(|this| if has_keyboard { this.focus_line(cx) } else { this.raised(cx) })
                    .child(div().text_color(of.green_deep).child(icon(Glyph::Link).size(18.0)))
                    .child(div().flex_1().min_w_0().code(0.721, cx).child(
                        Input::new(&self.link).aria_label(label).appearance(false).xsmall().px_0().code(0.721, cx),
                    ))
                    .child(
                        button("open", "Open")
                            .primary()
                            .disabled(is_empty)
                            .on_click(cx.listener(|page, _, window, cx| page.open(window, cx))),
                    ),
            )
            .child(match &self.problem {
                Some(problem) => hint(problem.clone(), cx)
                    .role(Role::Alert)
                    .ui(0.5769, cx)
                    .font_weight(dress::SEMIBOLD)
                    .text_color(of.red),
                None => hint(help, cx).ui(0.5769, cx),
            })
            .child(
                div().flex().mt(rem(0.3)).child(
                    button("folder", "Open a folder on this computer")
                        .glyph(Glyph::Folder)
                        .on_click(cx.listener(|page, _, window, cx| page.choose_folder(window, cx))),
                ),
            )
    }

    /// The bin in the corner of a card. It asks before anything goes.
    fn bin(
        id: (&'static str, usize),
        says: String,
        (key, name, is_here): (&str, &str, bool),
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let (key, name) = (key.to_owned(), name.to_owned());
        div().absolute().top(rem(0.3)).right(rem(0.3)).occlude().child(
            icon_button(id, Glyph::Trash, says).small().on_click(cx.listener(move |page, _, _, cx| {
                page.removing = Some(Removing { key: key.clone(), name: name.clone(), is_here });
                cx.notify();
            })),
        )
    }

    /// What was done with a repository whose code is not here. Opening it brings the code back, where that is certain.
    fn record(index: usize, one: &Record, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let name = || div().w_full().pr(rem(1.2)).code(0.625, cx).font_weight(dress::SEMIBOLD).text_left();
        let fact = |colour| div().ui(0.5529, cx).text_color(colour);
        // A button puts what it holds in its middle, one below the other without a gap.
        let inside = div().flex().flex_col().size_full().gap(rem(0.24)).children([
            name().child(one.name.clone()),
            fact(of.ink_soft).child(one.says.clone()),
            fact(of.ink_faint).child(GONE),
        ]);
        let says = format!("{}. {}. {GONE}", one.name, one.says);
        let id = ("record", index);
        let place = (!one.link.is_empty()).then(|| Place::new(crate::SCREEN.path, one.link.clone()));
        let what = match place {
            Some(place) => carded(base::Button::new(id), cx)
                .accessibility_label(says)
                .cursor_pointer()
                .hover(|style| style.border_color(of.ink))
                .focus_visible(|style| style.focus_line(cx))
                .on_click(move |_, window, cx| go(place.clone(), window, cx))
                .child(inside)
                .into_any_element(),
            None => carded(named(id, Role::Group, says), cx).child(inside).into_any_element(),
        };
        let bin = format!("Forget what you did with {}", one.name);
        div().relative().child(what).child(Self::bin(("forget", index), bin, (&one.key, &one.name, false), cx))
    }

    fn begun(&self, shelf: &Shelf, window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let mut row = |(index, one): (usize, &Begun)| {
            let place = Place::new(crate::SCREEN.path, one.link.clone());
            div()
                .relative()
                .child(
                    carded(base::Button::new(("begun", index)), cx)
                        .accessibility_label(format!("{}. {}. {}", one.name, one.says, one.opened))
                        .cursor_pointer()
                        .hover(|style| style.border_color(of.ink))
                        .focus_visible(|style| style.focus_line(cx))
                        .on_click(move |_, window, cx| go(place.clone(), window, cx))
                        .child(
                            div()
                                .w_full()
                                .pr(rem(1.2))
                                .code(0.625, cx)
                                .font_weight(dress::SEMIBOLD)
                                .text_left()
                                .child(one.name.clone()),
                        )
                        .children((!one.within.is_empty()).then(|| {
                            div().w_full().truncate().ui(0.5529, cx).text_color(of.ink_soft).child(one.within.clone())
                        }))
                        .child(div().flex().w_full().py(rem(0.1)).child(meter(
                            format!("Tour of {}", one.name),
                            one.read,
                            one.stops,
                            of.green_deep,
                            cx,
                        )))
                        .child(div().ui(0.5529, cx).text_color(of.ink_soft).child(one.says.clone()))
                        .child(forge(&one.forge, &format!(" · {}", one.opened), cx)),
                )
                .child(Self::bin(
                    ("remove", index),
                    format!("Remove {} from this device", one.name),
                    (&one.key, &one.short, true),
                    cx,
                ))
        };
        let mut cards: Vec<_> = shelf.begun.iter().enumerate().map(|one| row(one).into_any_element()).collect();
        cards.extend(shelf.records.iter().enumerate().map(|(at, one)| Self::record(at, one, cx).into_any_element()));
        let columns = columns(window, 14.5);
        div()
            .pb(rem(2.0))
            .child(section("Carry on", cx))
            .child(div().grid().grid_cols(columns).gap(rem(0.6)).mt(rem(0.6)).children(cards))
    }

    fn list(&self, ready: &[Ready], window: &Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let mut languages: Vec<(String, usize)> = Vec::new();
        for Ready { language, .. } in ready.iter().filter(|ready| !ready.language.is_empty()) {
            match languages.iter_mut().find(|(name, _)| name == language) {
                Some((_, count)) => *count += 1,
                None => languages.push((language.clone(), 1)),
            }
        }
        languages.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
        let page = cx.weak_entity();
        let chips = languages.iter().map(|(language, count)| {
            let name = language.clone();
            let page = page.clone();
            chip(SharedString::from(format!("language {language}")), language.clone())
                .count(count)
                .chosen(self.language.as_deref() == Some(language))
                .on_change(move |is_chosen, _, cx| {
                    let language = is_chosen.then(|| name.clone());
                    let _ = page.update(cx, |page, cx| {
                        page.language = language;
                        cx.notify();
                    });
                })
        });
        let chips = (languages.len() > 1).then(|| {
            named("languages", Role::Group, "Main language")
                .flex()
                .flex_wrap()
                .gap(rem(0.24))
                .mt(rem(0.3))
                .children(chips)
        });
        let is_narrow = f32::from(window.viewport_size().width) < NARROW;
        let shown = ready.iter().filter(|ready| self.language.as_ref().is_none_or(|name| *name == ready.language));
        div()
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.3))
                    .pb(rem(0.6))
                    .border_b(px(1.5))
                    .border_color(of.line_strong)
                    .child(section("Worth reading", cx))
                    .child(
                        words("Public repositories Keating has already read. They open at once.")
                            .text_color(of.ink_soft),
                    )
                    .children(chips),
            )
            .children(shown.enumerate().map(|(index, ready)| entry(ready, index, is_narrow, cx)))
    }
}

/// The box of a card on the shelf.
fn carded<T: Styled>(this: T, cx: &App) -> T {
    let of = cx.colours();
    this.flex()
        .flex_col()
        .items_start()
        .size_full()
        .gap(rem(0.24))
        .px(rem(0.62))
        .py(rem(0.53))
        .framed(of.line)
        .bg(of.card)
}

/// So many columns of this width fit beside each other.
fn columns(window: &Window, web: f32) -> u16 {
    let room = (f32::from(window.viewport_size().width) - 32.0).min(rem(52.0).0 * f32::from(window.rem_size()));
    ((room / (rem(web).0 * f32::from(window.rem_size()))).floor() as u16).max(1)
}

fn section(name: &'static str, cx: &App) -> impl IntoElement + use<> {
    heading(2, name, cx).ui(0.9135, cx)
}

/// One line of the reading list: what it is, why it is worth reading, and how big a sitting it is.
fn entry(ready: &Ready, index: usize, is_narrow: bool, cx: &App) -> AnyElement {
    let of = cx.colours();
    let place = Place::new(crate::SCREEN.path, ready.link.clone());
    let name = if ready.owner.is_empty() { ready.name.clone() } else { format!("{}/{}", ready.owner, ready.name) };
    let quiet =
        HighlightStyle { color: Some(of.ink_faint), font_weight: Some(FontWeight::NORMAL), ..Default::default() };
    let owner = (0..name.len() - ready.name.len(), quiet);
    let title = base::Button::new(("ready", index))
        .accessibility_label(name.clone())
        .justify_start()
        .text_left()
        .max_w_full()
        .reading(0.8173, cx)
        .line_height(relative(1.3))
        .border_b_1()
        .border_color(of.line)
        .cursor_pointer()
        .hover(|style| style.text_color(of.green_deep).border_color(of.green_deep))
        .focus_visible(|style| style.focus_line(cx))
        .on_click(move |_, window, cx| go(place.clone(), window, cx))
        .child(div().min_w_0().font_weight(dress::SEMIBOLD).child(StyledText::new(name).with_highlights([owner])));
    let what = div().flex().flex_col().items_start().gap(rem(0.2)).child(title).child(forge(
        &ready.forge,
        &format!(" · {}", ready.licence),
        cx,
    ));
    let why =
        div().child(words(ready.reason.clone()).max_w(rem(26.0)).reading(0.721, cx).line_height(relative(1.6))).child(
            words(ready.teaches.join(", "))
                .mt(rem(0.3))
                .ui(0.5529, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_soft),
        );
    let shares = (ready.shares.len() > 1).then(|| {
        let says = ready.shares.iter().map(|share| match (share.share * 100.0).round() {
            0.0 => format!("{} under 1%", share.name),
            much => format!("{} {much}%", share.name),
        });
        let says: Vec<_> = says.collect();
        named(("shares", index), Role::Image, says.join(", "))
            .flex()
            .gap(px(2.0))
            .h(rem(0.24))
            .mt(rem(0.2))
            .mb(rem(0.1))
            .children(ready.shares.iter().enumerate().map(|(index, share)| {
                let colour = match index {
                    0 => of.ink_soft,
                    1 => of.green_deep,
                    2 => of.ink_faint,
                    _ => of.line,
                };
                div().h_full().min_w(px(3.0)).w(relative(share.share)).bg(colour)
            }))
    });
    let size = div()
        .flex()
        .flex_col()
        .gap(rem(0.1))
        .pt(rem(0.19))
        .mono(0.5288, cx)
        .line_height(relative(1.5))
        .text_color(of.ink_soft)
        .children(shares)
        .child(words(ready.size.clone()))
        .child(words(ready.says.clone()));
    let row = div().py(rem(1.0)).border_b_1().border_color(of.line_soft);
    if is_narrow {
        return row.flex().flex_col().gap(rem(0.3)).child(what).child(why).child(size).into_any_element();
    }
    row.flex()
        .gap(rem(1.4))
        .child(what.w(relative(0.23)).flex_none())
        .child(why.flex_1().min_w_0())
        .child(size.w(relative(0.23)).flex_none())
        .into_any_element()
}

impl Render for ShelfPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let bar = app_bar("Codebases").subtitle("Learn how real software works").child(everywhere(cx));
        let about = "Paste a link. Keating reads the repository, then takes you through it: where it starts, what leans \
                     on what, and why each part is there. It asks you questions the code itself can settle.";
        let is_narrow = f32::from(window.viewport_size().width) < NARROW;
        let hero = div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.82))
            .pt(rem(if is_narrow { 1.5 } else { 2.5 }))
            .pb(rem(2.2))
            .child(headline("Learn any codebase", cx).text_size(rem(3.2)))
            .child(words(about).max_w(rem(27.0)).reading(0.7692, cx).line_height(relative(1.6)).text_color(of.ink_soft))
            .child(self.field(window, cx));
        let shelf = self.shelf.clone();
        let begun = shelf.as_ref().filter(|shelf| !(shelf.begun.is_empty() && shelf.records.is_empty()));
        let begun = begun.map(|shelf| self.begun(shelf, window, cx).into_any_element());
        let missing = "The reading list could not be loaded. Opening a repository by its link still works.";
        let list = match (&shelf, &self.trouble) {
            (_, Some(trouble)) => div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.5))
                .child(warning(trouble.clone(), cx))
                .child(button("again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(|page, _, _, cx| {
                    page.trouble = None;
                    page.look(cx);
                    cx.notify();
                })))
                .into_any_element(),
            (None, None) => div().flex().child(loading("Fetching the list", cx)).into_any_element(),
            (Some(shelf), None) => match &shelf.ready {
                Some(ready) => self.list(ready, window, cx).into_any_element(),
                None => words(missing).text_color(of.ink_soft).into_any_element(),
            },
        };
        let removing = self.removing.as_ref().map(|Removing { name, is_here, .. }| {
            let (view, is_here) = (cx.weak_entity(), *is_here);
            let (title, what, verb) = if is_here {
                (
                    format!("Remove {name} from this device?"),
                    "Removing the code leaves what you read and answered, and it comes back when you open the \
                     repository again. What you did can go as well, for good. Conversations about it stay in your \
                     chats.",
                    "Remove the code",
                )
            } else {
                (
                    format!("Forget what you did with {name}?"),
                    "What you read and answered goes for good. Conversations about it stay in your chats.",
                    "Forget it",
                )
            };
            let both = is_here.then(|| {
                let all = button("remove-both", "Remove both");
                div().flex().child(all.on_click(cx.listener(|page, _, _, cx| page.remove(true, cx))))
            });
            confirm("remove-codebase", title, what, verb, move |is_sure, _, cx| {
                view.update(cx, |page, cx| {
                    if is_sure {
                        page.remove(!is_here, cx);
                    } else {
                        page.removing = None;
                        cx.notify();
                    }
                })
                .ok();
            })
            .children(both)
        });
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(bar)
            .child(
                div().flex_1().min_h_0().child(
                    scrolls("codebases").child(
                        div().flex().justify_center().px(rem(1.0)).pb(rem(5.0)).child(
                            div()
                                .w_full()
                                .max_w(rem(50.0))
                                .ui(0.673, cx)
                                .line_height(relative(1.5))
                                .child(hero)
                                .children(begun)
                                .child(list),
                        ),
                    ),
                ),
            )
            .children(removing)
    }
}
