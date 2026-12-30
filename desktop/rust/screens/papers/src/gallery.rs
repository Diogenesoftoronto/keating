//! Where reading a paper starts: any paper by its link, or one of an open
//! index, grouped by what it helps to answer.

use gpui::{
    Context, Div, Entity, ExternalPaths, Focusable as _, Render, ScrollHandle, SharedString, Task, Window, div,
    prelude::*, px, relative,
};
use keating_contracts::paper::{Progress, Summary, WriterKind};
use keating_frame::{ActiveKeating as _, Place, browse, everywhere, go, now, sentence, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, app_bar, button, card, chip, confirm, dress::SEMIBOLD, heading, headline,
    icon_button, loading, meter, named, question, rem, warning, words,
};
use keating_store::learning::PAPERS;
use serde_json::json;

use crate::{
    PATH,
    open::{DROP, NO_READER, OpenField, dropped, home},
    paper::{Entry, Group, Index, Shelved},
    parts::{Reading as _, link, plural, said, told, web_link},
    reader,
};

const HOW_TO_ADD: &str = "https://github.com/Diogenesoftoronto/keating/blob/main/docs/open-papers.md";
/// So many papers to carry on with are shown at first.
const SHOWN: usize = 6;
/// Before the groups in the page: the field, the shelf, and the head of the list.
const PARTS_BEFORE: usize = 3;

pub(crate) struct Gallery {
    field: Entity<OpenField>,
    index: Option<Index>,
    /// The list could not be had.
    is_missing: bool,
    shelf: Vec<Shelved>,
    records: Vec<Progress>,
    /// The learner looks only at papers of this field.
    only: Option<SharedString>,
    shows_all: bool,
    forgetting: Option<Shelved>,
    /// Why something is still there.
    trouble: Option<SharedString>,
    /// What came of taking the index.
    taken: Option<Result<SharedString, SharedString>>,
    scroll: ScrollHandle,
    _loading: [Task<()>; 2],
    _changing: Task<()>,
}

impl Gallery {
    pub(crate) fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let field = cx.new(|cx| OpenField::new(window, cx));
        window.focus(&field.focus_handle(cx), cx);
        let mut gallery = Self {
            field,
            index: None,
            is_missing: false,
            shelf: Vec::new(),
            records: Vec::new(),
            only: None,
            shows_all: false,
            forgetting: None,
            trouble: None,
            taken: None,
            scroll: ScrollHandle::new(),
            _loading: [Task::ready(()), Task::ready(())],
            _changing: Task::ready(()),
        };
        gallery.load(cx);
        gallery
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        self.is_missing = false;
        let reader = reader(cx);
        let index = work(async move { reader.ask::<Index>("paper.index", json!({})).await }, cx);
        let index = cx.spawn(async move |this, cx| {
            let index = index.await;
            this.update(cx, |gallery, cx| {
                gallery.is_missing = index.is_err();
                match index {
                    Ok(index) => gallery.index = Some(index),
                    Err(cause) => eprintln!("keating: the index of papers was not read: {cause}"),
                }
                cx.notify();
            })
            .ok();
        });
        self._loading = [index, self.load_shelf(cx)];
    }

    /// Reads what the learner has begun.
    fn load_shelf(&self, cx: &mut Context<Self>) -> Task<()> {
        let (reader, store) = (reader(cx), cx.keating().store.clone());
        let shelf = work(
            async move {
                let records = store.learning().all(PAPERS).await.unwrap_or_default();
                let shelf = reader.ask::<Vec<Shelved>>("paper.shelf", json!({ "records": records, "now": now() }));
                (shelf.await, records)
            },
            cx,
        );
        cx.spawn(async move |this, cx| {
            let (shelf, records) = shelf.await;
            this.update(cx, |gallery, cx| {
                gallery.records = records.into_iter().filter_map(Progress::read).collect();
                gallery.shelf = shelf.unwrap_or_default();
                cx.notify();
            })
            .ok();
        })
    }

    /// Removes the file, and with `record` what the learner did with the paper as well.
    fn forget(&mut self, record: bool, cx: &mut Context<Self>) {
        let Some(paper) = self.forgetting.take() else { return };
        crate::screen::close(&paper.keys, record, cx);
        let (reader, store) = (reader(cx), cx.keating().store.clone());
        let forgetting = work(
            async move {
                if paper.kept {
                    let gone = reader.ask::<serde_json::Value>("paper.forget", json!({ "key": paper.key })).await;
                    gone.map_err(|cause| {
                        let says = "The file could not be removed. It is still on this computer. Try it again.";
                        sentence(cause.into(), says)
                    })?;
                }
                if record {
                    let says = "What you did with this paper could not be removed. Try it again.";
                    let learning = store.learning();
                    let records = learning.all(PAPERS).await.map_err(|cause| sentence(cause, says))?;
                    let of_paper = records.into_iter().filter_map(Progress::read);
                    for record in of_paper.filter(|record| record.is_of(&paper.keys)) {
                        learning.remove(PAPERS, record.key()).await.map_err(|cause| sentence(cause, says))?;
                    }
                }
                Ok::<_, SharedString>(())
            },
            cx,
        );
        self._changing = cx.spawn(async move |this, cx| {
            let trouble = forgetting.await.err();
            this.update(cx, |gallery, cx| {
                gallery.trouble = trouble;
                gallery._loading[1] = gallery.load_shelf(cx);
                cx.notify();
            })
            .ok();
        });
        cx.notify();
    }

    /// The index is data that anyone may take, so the page gives it whole.
    fn take_index(&mut self, cx: &mut Context<Self>) {
        let folder = home();
        let chosen = cx.prompt_for_new_path(&folder, Some("keating-open-papers.json"));
        let reader = reader(cx);
        self._changing = cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(file))) = chosen.await else { return };
            let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let Ok(saving) = this.update(cx, |_, cx| {
                work(
                    async move { reader.ask::<serde_json::Value>("paper.save_index", json!({ "to": file })).await },
                    cx,
                )
            }) else {
                return;
            };
            let saved = saving.await;
            this.update(cx, |gallery, cx| {
                gallery.taken = Some(match saved {
                    Ok(_) => Ok(format!("The index is in {name}.").into()),
                    Err(cause) => Err(sentence(
                        cause.into(),
                        "The index could not be saved there. Choose another place and try again.",
                    )),
                });
                cx.notify();
            })
            .ok();
        });
    }

    fn shelf(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let shown = if self.shows_all { self.shelf.len() } else { SHOWN };
        let cards = self.shelf.iter().take(shown).enumerate().map(|(at, paper)| {
            let (path, forget) = (paper.paper.clone(), paper.clone());
            let Summary { read, sections, .. } = paper.summary;
            let facts = said(&paper.summary);
            let facts = if facts.is_empty() { "Not read yet".to_owned() } else { facts };
            let body = gpui::base::Button::new(("shelved", at))
                .accessibility_label(format!("{}. {facts}", paper.title))
                .role(gpui::Role::Link)
                .flex_col()
                .items_start()
                .justify_start()
                .size_full()
                .gap(rem(0.24))
                .px(rem(0.62))
                .py(rem(0.53))
                .framed(of.line)
                .bg(of.card)
                .text_color(of.ink)
                .cursor_pointer()
                .hover(|style| style.border_color(of.ink))
                .focus_visible(|style| style.focus_line(cx))
                .on_click(move |_, window, cx| go(Place::new(PATH, path.clone()), window, cx))
                .child(div().w_full().pr(rem(1.2)).reading_title(0.673, cx).line_clamp(3).child(paper.title.clone()))
                .children(
                    (!paper.authors.is_empty())
                        .then(|| div().ui(0.5529, cx).text_color(of.ink_soft).child(paper.authors.clone())),
                )
                .child(div().flex_1())
                .child(div().w_full().child(meter(
                    format!("Read of {}", paper.title),
                    read as f32,
                    sections.max(1) as f32,
                    of.green_deep,
                    cx,
                )))
                .child(div().ui(0.5529, cx).text_color(of.ink_soft).child(facts));
            let bin = if paper.kept {
                format!("Remove {} from this computer", paper.title)
            } else {
                format!("Forget what you did with {}", paper.title)
            };
            let bin = icon_button(("forget", at), Glyph::Trash, bin);
            let bin = bin.small().on_click(cx.listener(move |gallery, _, _, cx| {
                gallery.forgetting = Some(forget.clone());
                cx.notify();
            }));
            div()
                .relative()
                .flex_1()
                .min_w(rem(14.0))
                .max_w(rem(17.0))
                .child(body)
                // It lies on the card, and a click on it is none on the card.
                .child(div().occlude().absolute().top(rem(0.3)).right(rem(0.3)).child(bin))
        });
        let more = (self.shelf.len() > shown).then(|| {
            button("all-shelved", format!("Show all {}", self.shelf.len())).small().ghost().on_click(cx.listener(
                |gallery, _, _, cx| {
                    gallery.shows_all = true;
                    cx.notify();
                },
            ))
        });
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.6))
            .pb(rem(2.2))
            .child(heading(2, "Carry on", cx).text_size(rem(0.9135)))
            .children(self.trouble.clone().map(|trouble| warning(trouble, cx)))
            .child(div().flex().flex_wrap().w_full().gap(rem(0.6)).children(cards))
            .children(more)
    }

    /// The groups with the papers that are shown, without those that have none.
    fn groups<'a>(&'a self, index: &'a Index) -> Vec<(&'a Group, Vec<&'a Entry>)> {
        let is_shown = |entry: &&Entry| self.only.as_ref().is_none_or(|only| entry.field == *only);
        let papers = |group: &'a Group| {
            let named = |slug: &SharedString| index.papers.iter().find(|entry| entry.slug == *slug);
            group.papers.iter().filter_map(named).filter(is_shown).collect::<Vec<_>>()
        };
        index.groups.iter().map(|group| (group, papers(group))).filter(|(_, papers)| !papers.is_empty()).collect()
    }

    fn head(&self, index: &Index, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let ways = self.groups(index).into_iter().enumerate().map(|(at, (group, _))| {
            let scroll = self.scroll.clone();
            link(("way", at), group.question.clone(), move |window, _| {
                scroll.scroll_to_top_of_item(PARTS_BEFORE + at);
                window.refresh();
            })
            .name(format!("{} Go to its papers", group.question))
        });
        let mut counts: Vec<(SharedString, usize)> = Vec::new();
        for entry in &index.papers {
            match counts.iter_mut().find(|(field, _)| *field == entry.field) {
                Some((_, count)) => *count += 1,
                None => counts.push((entry.field.clone(), 1)),
            }
        }
        counts.sort_by(|one, two| two.1.cmp(&one.1).then_with(|| one.0.cmp(&two.0)));
        let fields = counts.into_iter().enumerate().map(|(at, (field, count))| {
            let is_chosen = self.only.as_ref() == Some(&field);
            chip(("field", at), field.clone()).count(count).chosen(is_chosen).on_change(told(cx.listener(
                move |gallery, is_on: &bool, _, cx| {
                    gallery.only = is_on.then(|| field.clone());
                    cx.notify();
                },
            )))
        });
        let about = format!(
            "{}, all free to read and share, grouped by the question they help to answer. Inside a group, the first is the best one to begin with.",
            plural(index.papers.len(), "paper")
        );
        div()
            .flex()
            .flex_col()
            .gap(rem(0.45))
            .pb(rem(0.4))
            .child(heading(2, "Papers worth learning from", cx).text_size(rem(0.9135)))
            .child(words(about).max_w(rem(27.0)).text_color(of.ink_soft))
            .child(
                named("questions", gpui::Role::Navigation, "Questions")
                    .flex()
                    .flex_wrap()
                    .gap_x(rem(1.1))
                    .gap_y(rem(0.25))
                    .children(ways),
            )
            .child(
                named("fields", gpui::Role::Group, "Field")
                    .flex()
                    .flex_wrap()
                    .gap(rem(0.24))
                    .mt(rem(0.2))
                    .children(fields.collect::<Vec<_>>()),
            )
    }

    fn entry(&self, entry: &Entry, position: usize, is_narrow: bool, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let keys = entry.keys();
        let progress = self.records.iter().find(|record| record.is_of(&keys));
        let summary = progress.map(|progress| progress.summary(now(), None)).unwrap_or_default();
        let has_started = summary.read > 0 || summary.answered > 0 || summary.predicted;
        let (slug, path) = (entry.slug.clone(), entry.path.clone());
        let id = |part: &str| SharedString::from(format!("{part} {slug}"));
        let name = div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.2))
            .child(
                div().max_w_full().reading_title(0.7692, cx).child(
                    link(id("paper"), entry.title.clone(), move |window, cx| {
                        go(Place::new(PATH, path.clone()), window, cx)
                    })
                    .quiet(),
                ),
            )
            .child(
                words(format!("{} · {} · {}", entry.byline, entry.year, entry.venue))
                    .mono(0.5048, cx)
                    .line_height(relative(1.5))
                    .text_color(of.ink_faint),
            );
        let afterwards = entry.after.first().map(|after| {
            let mut letters = after.trim_end_matches('.').chars();
            let first = letters.next().into_iter().flat_map(char::to_lowercase).collect::<String>();
            words(format!("Afterwards you can explain {first}{}.", letters.as_str()))
                .ui(0.5769, cx)
                .text_color(of.ink_faint)
        });
        let why = div()
            .flex()
            .flex_col()
            .gap(rem(0.25))
            .child(words(entry.summary.clone()).reading(0.7, 1.55, cx))
            .children(afterwards);
        let size =
            format!("{}, {} min · {}", plural(entry.pages, "page"), entry.minutes, plural(entry.questions, "question"));
        let readers = match entry.card.readers.len() {
            0 => None,
            1 => Some("Compared with the paper by a person".to_owned()),
            count => Some(format!("Compared with the paper by {count} people")),
        };
        let facts =
            div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.1))
                .mono(0.5288, cx)
                .line_height(relative(1.55))
                .text_color(of.ink_soft)
                .child(words(entry.level()))
                .child(words(size))
                .children(readers.map(words))
                .child(
                    web_link(id("licence"), entry.licence.name.clone(), entry.licence.url.clone())
                        .name(format!("{}, the licence of {}", entry.licence.name, entry.title)),
                )
                .children(entry.code_at.clone().map(|code| {
                    web_link(id("code"), "Its code", code.url).name(format!("The code of {}", entry.title))
                }))
                .children(has_started.then(|| {
                    let far = said(&summary);
                    let far = if far.is_empty() { "You made a guess".to_owned() } else { far };
                    words(far).text_color(of.ink).font_weight(SEMIBOLD)
                }));
        let columns = if is_narrow {
            div().flex().flex_col().gap(rem(0.4)).child(name).child(why).child(facts)
        } else {
            let column = |share: f32, part: Div| div().flex_basis(relative(share)).min_w_0().child(part);
            div()
                .flex()
                .gap(rem(1.4))
                .child(column(0.31, name))
                .child(column(0.46, why))
                .child(column(0.23, facts).flex_1())
        };
        div()
            .flex()
            .py(rem(0.9))
            .border_b_1()
            .border_color(of.line_soft)
            .child(
                named(id("order"), gpui::Role::Label, format!("Number {position} in the suggested order"))
                    .flex_none()
                    .w(rem(1.4))
                    .pt(rem(0.12))
                    .mono(0.5769, cx)
                    .text_color(of.ink_faint)
                    .child(position.to_string()),
            )
            .child(columns.flex_1().min_w_0())
    }

    fn group(&self, group: &Group, papers: &[&Entry], is_narrow: bool, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let place = |entry: &Entry| group.papers.iter().position(|slug| *slug == entry.slug).unwrap_or(0) + 1;
        let entries: Vec<_> = papers.iter().map(|entry| self.entry(entry, place(entry), is_narrow, cx)).collect();
        div()
            .flex()
            .flex_col()
            .pt(rem(1.8))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.2))
                    .pb(rem(0.5))
                    .border_b(px(1.5))
                    .border_color(of.line_strong)
                    .child(
                        question(group.question.clone(), cx)
                            .role(gpui::Role::Heading)
                            .aria_level(2)
                            .text_size(rem(1.1538))
                            .line_height(relative(1.25)),
                    )
                    .child(words(group.about.clone()).max_w(rem(28.0)).text_color(of.ink_soft)),
            )
            .children(entries)
    }

    fn take_it(&self, index: &Index, cx: &mut Context<Self>) -> Div {
        let of = cx.colours();
        let url: SharedString = HOW_TO_ADD.into();
        let count = |is_it: fn(&&Entry) -> bool| index.papers.iter().filter(is_it).count();
        let by_model = count(|entry| entry.card.writer.is == WriterKind::Model);
        let compared = count(|entry| !entry.card.readers.is_empty());
        let all = plural(index.papers.len(), "paper");
        let wrote = match by_model {
            0 => String::new(),
            some => {
                let part = if some == index.papers.len() { String::new() } else { format!("{some} of ") };
                format!("An AI model wrote what it says about {part}these {all}, and the questions on them. ")
            }
        };
        let read = match compared {
            0 => "No person has compared any of that with the papers yet.".to_owned(),
            some => format!("A person has compared that with the paper for {some} of them."),
        };
        let who = format!("{wrote}{read} If you know one of these papers, the guide says how you can.");
        let came = self.taken.clone().map(|came| match came {
            Ok(done) => words(done).role(gpui::Role::Status),
            Err(problem) => words(problem).role(gpui::Role::Alert).text_color(of.red),
        });
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.5))
            .mt(rem(3.0))
            .pt(rem(1.0))
            .pb(rem(5.0))
            .border_t(px(1.5))
            .border_color(of.line_strong)
            .child(heading(2, "The index is yours too", cx).text_size(rem(0.9135)))
            .child(words(index.about.clone()).max_w(rem(28.0)).text_color(of.ink_soft))
            .child(words(who).max_w(rem(28.0)).text_color(of.ink_soft))
            .child(
                named("index-licence", gpui::Role::Group, "The licence of the index")
                    .flex()
                    .flex_wrap()
                    .max_w(rem(28.0))
                    .gap_x(rem(0.18))
                    .text_color(of.ink_soft)
                    .child("Its text is under")
                    .child(web_link("index-licence-link", index.licence.name.clone(), index.licence.url.clone()))
                    .child("The papers keep their own licences,")
                    .child("each checked at its source."),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(rem(0.3846))
                    .child(
                        button("take-index", "Save the whole index")
                            .glyph(Glyph::Down)
                            .on_click(cx.listener(|gallery, _, _, cx| gallery.take_index(cx))),
                    )
                    .child(
                        button("add-paper", "How to add a paper")
                            .ghost()
                            .glyph(Glyph::Plus)
                            .on_click(move |_, _, cx| browse(&url, cx)),
                    ),
            )
            .children(came)
    }
}

/// The middle of the page, as wide as is good to read.
fn column() -> Div {
    div().w_full().max_w(rem(52.0)).mx_auto().px(rem(1.0))
}

impl Render for Gallery {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let is_narrow = window.viewport_size().width < px(860.0) * cx.look().scale();
        let hero = div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.82))
            .pt(rem(if is_narrow { 1.5 } else { 2.5 }))
            .pb(rem(2.2))
            .child(headline("Read any paper", cx).text_size(rem(if is_narrow { 2.3 } else { 3.1 })))
            .child(
                words("Paste a link. Keating opens the paper with its sections, sources and figures at hand. You guess what it found, read, and answer questions that its own words settle.")
                    .max_w(rem(27.0))
                    .reading(0.7692, 1.6, cx)
                    .text_color(of.ink_soft),
            )
            .child(self.field.clone());
        let shelf = (!self.shelf.is_empty()).then(|| self.shelf(cx));
        let mut parts = vec![column().child(hero), column().children(shelf)];
        match &self.index {
            Some(index) => {
                // Taken out for a moment, so that the parts can use the page.
                let index = index.clone();
                parts.push(column().child(self.head(&index, cx)));
                let groups = self.groups(&index);
                parts.extend(
                    groups.iter().map(|(group, papers)| column().child(self.group(group, papers, is_narrow, cx))),
                );
                parts.push(column().child(self.take_it(&index, cx)));
            }
            None if self.is_missing => parts.push(
                column().child(
                    card()
                        .flex()
                        .flex_col()
                        .items_start()
                        .gap(rem(0.5))
                        .child(words(NO_READER).role(gpui::Role::Alert))
                        .child(
                            button("again", "Try again")
                                .glyph(Glyph::Refresh)
                                .on_click(cx.listener(|gallery, _, _, cx| gallery.load(cx))),
                        ),
                ),
            ),
            None => parts.push(column().child(div().flex().child(loading("Reading the list", cx)))),
        }
        let asking = self.forgetting.as_ref().map(|paper| {
            let kept = paper.kept;
            let (title, about, verb) = if kept {
                (
                    "Remove this paper from this computer?",
                    "Removing the file leaves what you read, wrote and answered, and it comes back when you open the paper again. What you did can go as well, for good. Conversations about the paper stay in your chats.",
                    "Remove the file",
                )
            } else {
                (
                    "Forget what you did with this paper?",
                    "What you read, wrote and answered goes for good. Conversations about the paper stay in your chats.",
                    "Forget it",
                )
            };
            let answer = told(cx.listener(move |gallery, is_sure: &bool, _, cx| {
                if *is_sure {
                    gallery.forget(!kept, cx);
                }
                gallery.forgetting = None;
                cx.notify();
            }));
            let both = kept.then(|| {
                button("forget-both", "Remove both")
                    .on_click(cx.listener(|gallery, _, _, cx| gallery.forget(true, cx)))
            });
            confirm("forget-paper", title, about, verb, answer).children(both.map(|both| div().flex().child(both)))
        });
        let chat = button("chat", "Chat").glyph(Glyph::Message);
        div()
            .size_full()
            .flex()
            .flex_col()
            .group(DROP)
            .on_drop(cx.listener(|gallery, paths: &ExternalPaths, window, cx| {
                if let Some(file) = dropped(paths) {
                    gallery.field.update(cx, |field, cx| field.take(file, window, cx));
                }
            }))
            .child(
                app_bar("Papers")
                    .subtitle("Read research, and check what you took from it")
                    .child(chat.on_click(|_, window, cx| go(Place::at("lesson"), window, cx)))
                    .child(everywhere(cx)),
            )
            .child(
                div()
                    .id("papers-page")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .track_scroll(&self.scroll)
                    .ui(0.673, cx)
                    .line_height(relative(1.5))
                    .children(parts),
            )
            .children(asking)
    }
}
