//! Putting a new course together by hand: from nothing, or from plans, decks and other work that is there already.

use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

use gpui::{
    AnyElement, App, AppContext as _, Context, Div, Entity, IntoElement, Render, SharedString, Task, WeakEntity,
    Window,
    component::input::{InputEvent, InputState, TextareaState},
    div,
    prelude::*,
};
use keating_contracts::{
    course::assemble::{Choice, ChosenPlan, assemble, with_deck_tags},
    learning::{anki::Import, cards::Deck},
};
use keating_core::failure::Result;
use keating_frame::{ActiveKeating as _, files, local, profile, sentence, work};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Glyph, alarm, button, card, checkbox, dress, empty, eyebrow, heading,
    icon, icon_button, loading, loading_block, named, rem, text_area, text_field, warning, words,
};
use keating_store::sources::Sources;

use crate::{
    desk::Desk,
    parts::{count, sentences},
    screen::show,
};

const NOT_READ: &str = "That Anki file could not be read. Export it from Anki again, then try the new file.";

/// Decks that were just read from a file.
struct Imported {
    decks: Vec<Deck>,
    name: SharedString,
    says: SharedString,
    /// Whether they also come back in the learner's rounds of cards.
    keeps: bool,
}

pub struct Assembler {
    desk: Entity<Desk>,
    title: Entity<InputState>,
    about: Entity<TextareaState>,
    sources: Option<Sources>,
    /// Why the learner's work could not be read.
    unread: Option<SharedString>,
    imported: Option<Imported>,
    is_importing: bool,
    /// The chosen plans with the sections that the learner wants of them.
    plans: HashMap<String, HashSet<String>>,
    decks: HashSet<String>,
    artifacts: HashSet<String>,
    problem: Option<SharedString>,
    is_creating: bool,
    has_keyboard: bool,
    _reading: Option<Task<()>>,
}

impl Assembler {
    pub fn new(desk: Entity<Desk>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let title = cx.new(|cx| InputState::new(window, cx).default_value("Untitled course"));
        cx.subscribe_in(&title, window, |assembler: &mut Self, _, event: &InputEvent, window, cx| match event {
            InputEvent::PressEnter { .. } => assembler.create(window, cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        let about = cx.new(|cx| {
            TextareaState::new(window, cx).auto_grow(3, 8).placeholder("Optional. You can change this later.")
        });
        let mut assembler = Self {
            desk,
            title,
            about,
            sources: None,
            unread: None,
            imported: None,
            is_importing: false,
            plans: HashMap::new(),
            decks: HashSet::new(),
            artifacts: HashSet::new(),
            problem: None,
            is_creating: false,
            has_keyboard: false,
            _reading: None,
        };
        assembler.look(cx);
        assembler
    }

    fn look(&mut self, cx: &mut Context<Self>) {
        self.unread = None;
        let store = cx.keating().store.clone();
        let reading = work(async move { store.sources(local).await }, cx);
        self._reading = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let read = reading.await;
            this.update(cx, |assembler, cx| {
                match read {
                    Ok(sources) => assembler.sources = Some(sources),
                    Err(failure) => assembler.unread = Some(sentence(failure, "Saved work could not be loaded.")),
                }
                cx.notify();
            })
            .ok();
        }));
    }

    /// The learner's decks, and what a file brought. What was just read counts more than what is there.
    fn all_decks(&self) -> Vec<Deck> {
        let mut decks = self.sources.as_ref().map(|sources| sources.decks.clone()).unwrap_or_default();
        for deck in with_deck_tags(self.imported.as_ref().map(|file| file.decks.clone()).unwrap_or_default()) {
            match decks.iter_mut().find(|known| known.id == deck.id) {
                Some(known) => *known = deck,
                None => decks.push(deck),
            }
        }
        decks
    }

    fn choice(&self, cx: &App) -> Choice {
        let sources = self.sources.clone().unwrap_or_default();
        let plan = |source: keating_contracts::course::assemble::PlanSource| {
            let wanted = self.plans.get(&source.id)?;
            let ids = source.items.iter().map(|item| item.id.clone()).filter(|id| wanted.contains(id)).collect();
            Some(ChosenPlan { source, module_ids: Some(ids) })
        };
        Choice {
            title: Some(self.title.read(cx).value().to_string()),
            description: Some(self.about.read(cx).value().to_string()),
            plans: sources.plans.into_iter().filter_map(plan).collect(),
            decks: self.all_decks().into_iter().filter(|deck| self.decks.contains(&deck.id)).collect(),
            artifacts: sources.artifacts.into_iter().filter(|work| self.artifacts.contains(&work.id)).collect(),
        }
    }

    fn import(&mut self, cx: &mut Context<Self>) {
        let asking = files::choose_file("Read", cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let chosen = asking.await;
            this.update(cx, |assembler, cx| match chosen {
                Ok(Some(path)) => assembler.read(path, cx),
                Ok(None) => {}
                Err(failure) => assembler.complain(sentence(failure, NOT_READ), cx),
            })
            .ok();
        })
        .detach();
    }

    fn read(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        (self.is_importing, self.problem) = (true, None);
        let now = cx.keating().store.learning().now();
        let name: SharedString = path.file_name().unwrap_or_default().to_string_lossy().into_owned().into();
        let reading = cx.background_executor().spawn(async move { keating_screen_review::read_decks(&path, now) });
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let read = reading.await;
            this.update(cx, |assembler, cx| {
                assembler.is_importing = false;
                match read {
                    Ok(import) => assembler.take(import, name),
                    Err(failure) => assembler.problem = Some(sentence(failure, NOT_READ)),
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn take(&mut self, import: Import, name: SharedString) {
        self.decks.extend(import.decks.iter().map(|deck| deck.id.clone()));
        let ready = format!("{} ready from {name}.", count(import.card_count, "card"));
        let says = std::iter::once(ready).chain(import.warnings).collect::<Vec<_>>().join(" ").into();
        let keeps = self.imported.as_ref().is_none_or(|file| file.keeps);
        self.imported = Some(Imported { decks: import.decks, name, says, keeps });
    }

    fn complain(&mut self, problem: SharedString, cx: &mut Context<Self>) {
        self.problem = Some(problem);
        cx.notify();
    }

    fn create(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.is_creating || self.title.read(cx).value().trim().is_empty() {
            return;
        }
        let choice = self.choice(cx);
        let new = match assemble(&choice) {
            Ok(new) => new,
            Err(problem) => return self.complain(problem.into(), cx),
        };
        let kept = self.imported.as_ref().filter(|file| file.keeps).map(|file| {
            with_deck_tags(file.decks.iter().filter(|deck| self.decks.contains(&deck.id)).cloned().collect())
        });
        let (store, learner) = (cx.keating().store.clone(), profile(cx).text("preferredName").to_owned());
        let creating = work(
            async move {
                // First the copy for the rounds of cards. When that fails, there is no course yet, and trying again
                // makes no second one.
                if let Some(decks) = kept.filter(|decks| !decks.is_empty()) {
                    let card_count = decks.iter().map(|deck| deck.cards.len()).sum();
                    let format = String::new();
                    let import =
                        Import { decks, card_count, media_count: 0, warnings: Vec::new(), collection_format: format };
                    keating_screen_review::keep_decks(&store.learning().at_once(), import).await?;
                }
                let view = store.courses().create(new, &learner).await?;
                let result: Result<String> = Ok(view.course.id);
                result
            },
            cx,
        );
        (self.is_creating, self.problem) = (true, None);
        cx.spawn_in(window, async move |this: WeakEntity<Self>, cx| {
            let created = creating.await;
            this.update_in(cx, |assembler, window, cx| {
                assembler.is_creating = false;
                match created {
                    Ok(id) => {
                        assembler.desk.update(cx, |desk, _| desk.assembler = None);
                        show(id, window, cx);
                    }
                    Err(failure) => {
                        assembler.problem =
                            Some(sentence(failure, "The course could not be created. What you chose is still here."));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// One part of what is there already, with how many there are.
    fn shelf(glyph: Glyph, title: &'static str, amount: usize, more: Option<AnyElement>, cx: &App) -> Div {
        let of = cx.colours();
        div().flex().flex_col().gap(rem(0.4)).child(
            div()
                .flex()
                .items_center()
                .gap(rem(0.35))
                .pb(rem(0.3))
                .border_b_1()
                .border_color(of.line)
                .child(icon(glyph))
                .child(heading(3, title, cx))
                .child(div().mono(0.5288, cx).text_color(of.ink_soft).child(amount.to_string()))
                .child(div().flex_1())
                .children(more),
        )
    }

    fn plans(&self, sources: &Sources, cx: &Context<Self>) -> Div {
        let part = Self::shelf(Glyph::Book, "Plans from your chats", sources.plans.len(), None, cx);
        if sources.plans.is_empty() {
            return part.child(empty(
                "No saved study plans yet. Ask Keating for a lesson plan in chat, then it will appear here.",
            ));
        }
        let of = cx.colours();
        part.children(sources.plans.iter().enumerate().map(|(index, plan)| {
            let (id, wanted) = (plan.id.clone(), self.plans.get(&plan.id));
            let all: HashSet<String> = plan.items.iter().map(|item| item.id.clone()).collect();
            let act = cx.listener(move |assembler, is_ticked: &bool, _, cx| {
                match is_ticked {
                    true => drop(assembler.plans.insert(id.clone(), all.clone())),
                    false => drop(assembler.plans.remove(&id)),
                }
                cx.notify();
            });
            let sections = wanted.map(|wanted| {
                let section = |(place, item): (usize, &keating_contracts::course::assemble::PlanItem)| {
                    let (plan, id) = (plan.id.clone(), item.id.clone());
                    let act = cx.listener(move |assembler, is_ticked: &bool, _, cx| {
                        let wanted = assembler.plans.entry(plan.clone()).or_default();
                        if *is_ticked {
                            wanted.insert(id.clone())
                        } else {
                            wanted.remove(&id)
                        };
                        assembler.plans.retain(|_, wanted| !wanted.is_empty());
                        cx.notify();
                    });
                    checkbox(("section", index * 1_000 + place), item.title.clone(), wanted.contains(&item.id), {
                        move |is_ticked, window, cx| act(&is_ticked, window, cx)
                    })
                };
                div()
                    .flex()
                    .flex_col()
                    .gap(rem(0.24))
                    .pl(rem(1.0))
                    .pt(rem(0.24))
                    .children(plan.items.iter().enumerate().map(section))
            });
            choice(wanted.is_some(), cx)
                .child(checkbox(("plan", index), plan.title.clone(), wanted.is_some(), {
                    move |is_ticked, window, cx| act(&is_ticked, window, cx)
                }))
                .child(remark(format!("From “{}”", plan.session_title), of.ink_soft, cx))
                .children(sections)
        }))
    }

    fn cards(&self, cx: &Context<Self>) -> Div {
        let (of, decks) = (cx.colours(), self.all_decks());
        let label = if self.is_importing { "Reading…" } else { "Import Anki file" };
        let import = button("import-anki", label)
            .line()
            .small()
            .glyph(Glyph::Import)
            .disabled(self.is_importing)
            .on_click(cx.listener(|assembler, _, _, cx| assembler.import(cx)));
        let part = Self::shelf(Glyph::Layers, "Flashcard decks", decks.len(), Some(import.into_any_element()), cx);
        let file = self.imported.as_ref().map(|file| {
            let keep = cx.listener(|assembler, is_ticked: &bool, _, cx| {
                if let Some(file) = &mut assembler.imported {
                    file.keeps = *is_ticked;
                }
                cx.notify();
            });
            div()
                .flex()
                .flex_col()
                .gap(rem(0.24))
                .child(
                    named("anki-notice", gpui::Role::Status, file.says.clone())
                        .text_color(of.ink_soft)
                        .child(file.says.clone())
                        .aloud(),
                )
                .child(checkbox("keep-decks", "Keep them in my review decks too", file.keeps, {
                    move |is_ticked, window, cx| keep(&is_ticked, window, cx)
                }))
        });
        let part = part.children(file);
        if decks.is_empty() {
            return part.child(empty("No saved decks yet. You can add cards after opening the course."));
        }
        let from_file =
            |deck: &Deck| self.imported.as_ref().filter(|file| file.decks.iter().any(|known| known.id == deck.id));
        part.children(decks.iter().enumerate().map(|(index, deck)| {
            let (id, is_chosen) = (deck.id.clone(), self.decks.contains(&deck.id));
            let from = from_file(deck).map(|file| format!(" · from {}", file.name)).unwrap_or_default();
            let act = cx.listener(move |assembler, is_ticked: &bool, _, cx| {
                if *is_ticked {
                    assembler.decks.insert(id.clone())
                } else {
                    assembler.decks.remove(&id)
                };
                cx.notify();
            });
            choice(is_chosen, cx)
                .child(checkbox(("deck", index), deck.title.clone(), is_chosen, {
                    move |is_ticked, window, cx| act(&is_ticked, window, cx)
                }))
                .child(remark(format!("{}{from}", count(deck.cards.len(), "card")), of.ink_soft, cx))
        }))
    }

    fn tray(&self, sources: &Sources, cx: &Context<Self>) -> Div {
        let of = cx.colours();
        let part = Self::shelf(Glyph::Shapes, "Artifact tray", sources.artifacts.len(), None, cx).child(
            words("Quizzes, activities, images, maps, animations, verifications, and other saved work.")
                .text_color(of.ink_soft),
        );
        if sources.artifacts.is_empty() {
            return part.child(empty("Saved quizzes and generated learning artifacts will appear here."));
        }
        part.children(sources.artifacts.iter().enumerate().map(|(index, work)| {
            let (id, is_chosen) = (work.id.clone(), self.artifacts.contains(&work.id));
            let act = cx.listener(move |assembler, is_ticked: &bool, _, cx| {
                if *is_ticked {
                    assembler.artifacts.insert(id.clone())
                } else {
                    assembler.artifacts.remove(&id)
                };
                cx.notify();
            });
            let too_large = work.is_too_large();
            let about = if too_large { "Too large for a course".to_owned() } else { about_work(work) };
            choice(is_chosen, cx)
                .child(
                    checkbox(("work", index), work.title.clone(), is_chosen, {
                        move |is_ticked, window, cx| act(&is_ticked, window, cx)
                    })
                    .disabled(too_large),
                )
                .child(remark(about, of.ink_soft, cx))
        }))
    }

    fn sources(&self, cx: &Context<Self>) -> Div {
        let part = div().flex().flex_col().gap(rem(1.1)).min_w_0();
        let nothing = Sources::default();
        match (&self.sources, &self.unread) {
            (None, None) => part.child(loading_block("Looking through your saved work…", cx)),
            (None, Some(failure)) => {
                let failure = failure.trim_end_matches('.');
                let says =
                    format!("Your saved sources could not be loaded: {failure}. You can still create a blank course.");
                let again = button("look-again", "Look again").small().glyph(Glyph::Refresh);
                part.child(warning(says, cx))
                    .child(div().flex().child(again.on_click(cx.listener(|this, _, _, cx| {
                        this.look(cx);
                        cx.notify();
                    }))))
                    .child(self.cards(cx))
            }
            (sources, _) => {
                let sources = sources.as_ref().unwrap_or(&nothing);
                part.child(self.plans(sources, cx)).child(self.cards(cx)).child(self.tray(sources, cx))
            }
        }
    }

    fn summary(&self, cx: &App) -> (bool, AnyElement) {
        let of = cx.colours();
        let sections: usize = self.plans.values().map(HashSet::len).sum();
        let decks = self.all_decks();
        let cards: usize = decks.iter().filter(|deck| self.decks.contains(&deck.id)).map(|deck| deck.cards.len()).sum();
        let works = self.artifacts.len();
        let has_sources = sections + cards + works > 0;
        let (title, says) = if has_sources {
            let says = format!(
                "{}, {}, and {} selected.",
                count(sections, "plan section"),
                count(works, "artifact"),
                count(cards, "card")
            );
            ("Assembled start", says)
        } else {
            let says = "No template content. Open the course and add your first module, lesson, assignment, source, \
                        quiz, or card.";
            ("Blank start", says.to_owned())
        };
        let glyph = if has_sources { Glyph::Check } else { Glyph::Menu };
        let part = named("selection", gpui::Role::Status, sentences([title, &says]))
            .p(rem(0.6))
            .border_l_2()
            .border_color(if has_sources { of.green } else { of.line_strong })
            .bg(of.paper)
            .child(
                div().flex().items_center().gap(rem(0.3)).font_weight(dress::SEMIBOLD).child(icon(glyph)).child(title),
            )
            .child(div().text_color(of.ink_soft).child(says))
            .aloud();
        (has_sources, part.into_any_element())
    }
}

fn about_work(work: &keating_contracts::course::assemble::ArtifactSource) -> String {
    format!("{} · {}", work.kind.replace('-', " "), work.source_label)
}

fn choice(is_chosen: bool, cx: &App) -> Div {
    let of = cx.colours();
    div()
        .flex()
        .flex_col()
        .gap(rem(0.1))
        .px(rem(0.5))
        .py(rem(0.4))
        .framed(if is_chosen { of.line_strong } else { of.line })
        .bg(if is_chosen { of.wash } else { of.card })
}

/// What stands under the name of a choice, in line with it.
fn remark(says: String, colour: gpui::Hsla, cx: &App) -> impl IntoElement + use<> {
    div().pl(rem(1.0)).mono(0.5, cx).text_color(colour).truncate().child(words(says))
}

impl Render for Assembler {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.has_keyboard {
            self.has_keyboard = true;
            let title = self.title.clone();
            window.defer(cx, move |window, cx| {
                title.update(cx, |title, cx| {
                    title.focus(window, cx);
                    title.select_all(window, cx);
                });
            });
        }
        let (of, is_wide) = (cx.colours(), window.viewport_size().width > window.rem_size() * 44.0);
        let (has_sources, summary) = self.summary(cx);
        let verb = match () {
            () if self.is_creating => "Creating…",
            () if has_sources => "Create assembled course",
            () => "Create blank course",
        };
        let has_title = !self.title.read(cx).value().trim().is_empty();
        let desk = self.desk.clone();
        let close = icon_button("close", Glyph::X, "Close course assembler").on_click(move |_, _, cx| {
            desk.update(cx, |desk, cx| {
                desk.assembler = None;
                cx.notify();
            });
        });
        let head = div()
            .flex()
            .items_start()
            .gap(rem(0.6))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .child(eyebrow("New course", cx))
                    .child(heading(2, "Assemble the course you want.", cx).text_size(rem(1.0)))
                    .child(
                        words(
                            "Start empty, or bring in plans, quizzes, activities, visuals, maps, animations, and \
                             cards you already made with Keating. Everything stays editable.",
                        )
                        .max_w(rem(36.0))
                        .text_color(of.ink_soft),
                    ),
            )
            .child(close);
        let details = div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .min_w_0()
            .child(text_field("Course title", &self.title))
            .child(text_area("What this course is for", &self.about))
            .child(summary)
            .children(self.problem.clone().map(|problem| alarm(problem, cx)))
            .child(
                button("create", verb)
                    .primary()
                    .wide()
                    .disabled(self.is_creating || !has_title)
                    .on_click(cx.listener(|assembler, _, window, cx| assembler.create(window, cx))),
            )
            .children(self.is_creating.then(|| loading("Creating…", cx)));
        let sources = self.sources(cx);
        let body = div().flex().gap(rem(1.2));
        let body = if is_wide {
            body.items_start().child(details.w(rem(17.0)).flex_none()).child(sources.flex_1())
        } else {
            body.flex_col().child(details).child(sources)
        };
        card().p(rem(0.9)).gap(rem(0.9)).child(head).child(body)
    }
}
