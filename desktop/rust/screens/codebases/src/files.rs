//! The files: a tree, the file that is open, and what is known about it.

use std::{collections::HashMap, rc::Rc, time::Duration};

use gpui::{
    AnyElement, App, Context, Entity, IntoElement, Pixels, Point, Render, Role, SharedString, Task, Window, div,
    prelude::*, px, relative,
};
use keating_frame::{browse, sentence};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, dress, empty, eyebrow, icon_button, loading_block, named, rem, warning,
    words,
};
use serde_json::{Value, json};

use crate::{
    Address, Study, StudyEvent,
    blocks::{self, LineOf, Page},
    code::{CodeEvent, CodePane, Lines},
    data::{FileText, Note, RowKind, Spot, Tree, TreeRow},
    dress::{Reading as _, scrolls, title, way},
    inline::spans,
    panes::{page, panes},
    study::Go,
    tree::{FileTree, TreeEvent},
};

/// The note about lines waits until the learner has stopped choosing them.
const SETTLE: Duration = Duration::from_millis(250);

/// What is on the page.
enum Shown {
    /// The learner has not chosen a file.
    Nothing,
    Loading(String),
    File(Entity<CodePane>),
    Folder(String, Rc<Tree>),
    Missing {
        path: String,
        commit: String,
    },
    /// The file is known, but its text could not be read. Ready repositories bring none with them.
    Unread(Rc<FileText>, Spot),
    Failed {
        spot: Spot,
        words: SharedString,
    },
}

/// What stands in the head of a file in place of its path.
pub type Lead = Rc<dyn Fn(&mut Window, &mut App) -> AnyElement>;

/// The files, or on the map only the one that is open, with its note.
pub struct FilesPage {
    study: Entity<Study>,
    go: Go,
    tree: Option<Entity<FileTree>>,
    lead: Option<Lead>,
    shown: Shown,
    /// Where the study was when this page last followed it.
    here: Option<Address>,
    /// Where the learner was in the files they have read, for when they come back.
    places: HashMap<String, Point<Pixels>>,
    note: Option<Rc<Note>>,
    note_trouble: Option<SharedString>,
    is_looking_up: bool,
    is_side_open: bool,
    _opening: Option<Task<()>>,
    _noting: Option<Task<()>>,
}

/// The links of a page on the map. What leads to code opens it there.
pub fn goes_on_map(study: &Entity<Study>) -> Go {
    let (study, go) = (study.downgrade(), Study::goes(study));
    std::sync::Arc::new(move |address, window, cx| match Address::read(address) {
        Some(Address::Code(spot)) => {
            study.update(cx, |study, cx| study.go(Address::Map(spot), cx)).ok();
        }
        _ => go(address, window, cx),
    })
}

impl FilesPage {
    /// Files as the deepest level of the map: it follows `map:` addresses, and so do the links in it.
    pub fn on_map(study: &Entity<Study>, lead: Lead, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::with(study, None, Some(lead), window, cx)
    }

    pub(crate) fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let tree = cx.new(|cx| FileTree::new(study, window, cx));
        cx.subscribe(&tree, |page, _, event: &TreeEvent, cx| {
            let TreeEvent::Open(path) = event;
            let spot = Spot { path: path.clone(), ..Spot::default() };
            page.is_side_open = false;
            page.study.update(cx, |study, cx| study.go(Address::Code(spot), cx));
        })
        .detach();
        Self::with(study, Some(tree), None, window, cx)
    }

    fn with(
        study: &Entity<Study>,
        tree: Option<Entity<FileTree>>,
        lead: Option<Lead>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.observe_in(study, window, |page, _, window, cx| page.follow(window, cx)).detach();
        cx.subscribe_in(study, window, |page, _, event: &StudyEvent, window, cx| match event {
            StudyEvent::Moved => {
                page.here = None;
                page.places.clear();
                page.follow(window, cx);
            }
            StudyEvent::Told => page.look_up_note(None, cx),
            _ => {}
        })
        .detach();
        let mut page = Self {
            study: study.clone(),
            go: if lead.is_some() { goes_on_map(study) } else { Study::goes(study) },
            tree,
            lead,
            shown: Shown::Nothing,
            here: None,
            places: HashMap::new(),
            note: None,
            note_trouble: None,
            is_looking_up: false,
            is_side_open: false,
            _opening: None,
            _noting: None,
        };
        page.follow(window, cx);
        page
    }

    /// Goes where the study is.
    fn follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let here = self.study.read(cx).here().clone();
        if self.here.as_ref() == Some(&here) {
            // Somebody may have asked for the same lines again, or something else about the study has changed.
            return;
        }
        match &here {
            Address::Map(spot) if self.lead.is_some() => self.open(spot.clone(), window, cx),
            _ if self.lead.is_some() => return,
            Address::Code(spot) => self.open(spot.clone(), window, cx),
            Address::Part(path) if crate::workspace::view_of(&here).path == "files" => {
                self.open_folder(path.clone(), window, cx);
            }
            Address::View(_) if matches!(self.shown, Shown::Nothing) => {}
            // Back on this page: what was open is still there.
            Address::View(_) => {}
            // Another view shows it.
            _ => return,
        }
        self.here = Some(here);
        self.tell(cx);
        cx.notify();
    }

    fn show_in_tree(&self, path: &str, cx: &mut Context<Self>) {
        if let Some(tree) = &self.tree {
            tree.update(cx, |tree, cx| tree.show(Some(path), cx));
        }
    }

    fn pane(&self) -> Option<&Entity<CodePane>> {
        match &self.shown {
            Shown::File(pane) => Some(pane),
            _ => None,
        }
    }

    /// The file on the page, with its text or without.
    fn file(&self, cx: &gpui::App) -> Option<Rc<FileText>> {
        match &self.shown {
            Shown::File(pane) => Some(pane.read(cx).file().clone()),
            Shown::Unread(file, _) => Some(file.clone()),
            _ => None,
        }
    }

    /// Remembers where the learner was in the file that is about to go.
    fn leave(&mut self, cx: &mut Context<Self>) {
        if let Shown::File(pane) = &self.shown {
            let pane = pane.read(cx);
            self.places.insert(pane.file().path.clone(), pane.place());
        }
        (self.note, self.note_trouble, self.is_looking_up) = (None, None, false);
    }

    fn open(&mut self, spot: Spot, window: &mut Window, cx: &mut Context<Self>) {
        let lines = spot.start_line.map(|from| Lines::new(from, spot.end_line.unwrap_or(from)));
        if let Some(pane) = self.pane().filter(|pane| pane.read(cx).file().path == spot.path).cloned() {
            if let Some(lines) = lines {
                pane.update(cx, |pane, cx| {
                    pane.pick(None, cx);
                    pane.reveal(lines, window, cx);
                });
                self.look_up_note(None, cx);
            }
            return;
        }
        self.leave(cx);
        self.shown = Shown::Loading(spot.path.clone());
        self.show_in_tree(&spot.path, cx);
        let asking = self.study.read(cx).ask::<FileText>("code.file", json!({ "path": spot.path }), cx);
        self._opening = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            this.update_in(cx, |page, window, cx| {
                match answer {
                    Ok(file) if file.is_missing => {
                        page.shown = Shown::Missing { path: file.path, commit: file.commit };
                    }
                    Ok(file) if file.problem.is_some() => {
                        page.shown = Shown::Unread(Rc::new(file), spot);
                        page.look_up_note(None, cx);
                    }
                    Ok(file) => page.show(Rc::new(file), lines, window, cx),
                    Err(failure) => {
                        let words = sentence(failure, "This file could not be read. Try again.");
                        page.shown = Shown::Failed { spot, words };
                    }
                }
                page.tell(cx);
                cx.notify();
            })
            .ok();
        }));
    }

    fn show(&mut self, file: Rc<FileText>, lines: Option<Lines>, window: &mut Window, cx: &mut Context<Self>) {
        let place = self.places.get(&file.path).copied();
        let pane = cx.new(|cx| {
            let mut pane = CodePane::new(&self.study, file, cx).following(self.go.clone());
            match (lines, place) {
                (Some(lines), _) => pane.reveal(lines, window, cx),
                (None, Some(place)) => pane.return_to(place),
                (None, None) => {}
            }
            pane
        });
        cx.subscribe(&pane, |page, _, event: &CodeEvent, cx| {
            let CodeEvent::Picked = event;
            page.look_up_note(Some(SETTLE), cx);
            page.tell(cx);
            cx.notify();
        })
        .detach();
        self.shown = Shown::File(pane);
        self.look_up_note(None, cx);
    }

    fn open_folder(&mut self, path: String, window: &mut Window, cx: &mut Context<Self>) {
        self.leave(cx);
        self.shown = Shown::Loading(path.clone());
        self.show_in_tree(&path, cx);
        let open = [path.clone()];
        let asking = self.study.read(cx).ask::<Tree>("code.tree", json!({ "open": open, "path": path }), cx);
        self._opening = Some(cx.spawn_in(window, async move |this, cx| {
            let answer = asking.await;
            this.update_in(cx, |page, window, cx| {
                match answer {
                    Ok(tree)
                        if path == "."
                            || tree.rows.iter().any(|row| row.path == path && row.kind == RowKind::Folder) =>
                    {
                        page.shown = Shown::Folder(path, Rc::new(tree));
                    }
                    // A part can be a single file.
                    _ => {
                        page.shown = Shown::Nothing;
                        page.open(Spot { path, ..Spot::default() }, window, cx);
                    }
                }
                page.tell(cx);
                cx.notify();
            })
            .ok();
        }));
    }

    /// The lines that the learner looks at: those they selected, or those that a link led to.
    fn looking(&self, cx: &Context<Self>) -> Option<Lines> {
        let picked = self.pane().and_then(|pane| pane.read(cx).picked());
        picked.or(match &self.here {
            Some(Address::Code(spot) | Address::Map(spot)) => {
                spot.start_line.map(|from| Lines::new(from, spot.end_line.unwrap_or(from)))
            }
            _ => None,
        })
    }

    fn note_params(&self, cx: &Context<Self>) -> Option<Value> {
        let looking = self.looking(cx);
        let lines = looking.map(|lines| json!({ "startLine": lines.from, "endLine": lines.to }));
        let path = self.file(cx)?.path.clone();
        Some(json!({ "path": path, "line": looking.map(|lines| lines.from), "looking": lines }))
    }

    fn look_up_note(&mut self, wait: Option<Duration>, cx: &mut Context<Self>) {
        self.fetch_note("code.note", None, wait, cx);
    }

    fn fetch_note(
        &mut self,
        method: &'static str,
        what: Option<String>,
        wait: Option<Duration>,
        cx: &mut Context<Self>,
    ) {
        let Some(mut params) = self.note_params(cx) else { return };
        if let Some(what) = &what {
            params["what"] = what.as_str().into();
        }
        self.is_looking_up = what.is_some();
        self._noting = Some(cx.spawn(async move |this, cx| {
            if let Some(wait) = wait {
                cx.background_executor().timer(wait).await;
            }
            let Ok(asking) = this.update(cx, |page, cx| page.study.read(cx).ask::<Note>(method, params, cx)) else {
                return;
            };
            let answer = asking.await;
            this.update(cx, |page, cx| {
                page.is_looking_up = false;
                match answer {
                    Ok(Note { failure: Some(trouble), .. }) => page.note_trouble = Some(trouble.message.into()),
                    Ok(note) => (page.note, page.note_trouble) = (Some(Rc::new(note)), None),
                    Err(failure) => {
                        page.note_trouble = Some(sentence(failure, "What is known about this file could not be read."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// Tells the tutor what is in front of the learner.
    fn tell(&self, cx: &mut Context<Self>) {
        if !matches!(self.study.read(cx).here(), Address::Code(_) | Address::Part(_) | Address::Map(_))
            && self.here.is_none()
        {
            return;
        }
        let view = if self.lead.is_some() { "map" } else { "files" };
        let place = |path: &str, lines: Option<Lines>| match lines {
            Some(lines) => json!({ "path": path, "startLine": lines.from, "endLine": lines.to }),
            None => json!({ "path": path }),
        };
        let sight = match &self.shown {
            Shown::File(pane) => {
                let pane = pane.read(cx);
                let path = &pane.file().path;
                let picked = pane.picked().map(|lines| place(path, Some(lines)));
                json!({ "view": view, "shown": place(path, self.looking(cx)), "picked": picked })
            }
            Shown::Unread(file, _) => json!({ "view": view, "shown": place(&file.path, self.looking(cx)) }),
            Shown::Folder(path, _) => {
                let name = path.rsplit('/').next().unwrap_or(path);
                let part = json!({ "kind": "folder", "name": name, "path": path, "purpose": "" });
                json!({ "view": view, "part": part })
            }
            _ => json!({ "view": view }),
        };
        self.study.update(cx, |study, _| study.see(sight));
    }

    fn head(&self, file: &Rc<FileText>, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let count = file.count;
        let size = format!("{} {}", crate::timeline::number(count as f32), if count == 1 { "line" } else { "lines" });
        let origin = file.forge.as_ref().map(|forge| {
            let file = file.clone();
            icon_button("on-forge", Glyph::Ext, format!("Open it on {}", forge.name))
                .small()
                .on_click(cx.listener(move |page, _, _, cx| page.open_on_forge(&file, cx)))
        });
        named("file", Role::Heading, file.path.clone())
            .aria_level(2)
            .flex()
            .flex_none()
            .items_center()
            .gap(rem(0.48))
            .min_h(rem(1.8269))
            .px(rem(0.58))
            .py(rem(0.24))
            .border_b_1()
            .border_color(of.line_soft)
            .bg(of.paper)
            .child(match &self.lead {
                Some(lead) => div().flex_1().min_w_0().child(lead(window, cx)),
                None => div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .code(0.601, cx)
                    .line_height(relative(1.4))
                    .whitespace_nowrap()
                    .child(
                        div()
                            .min_w_0()
                            .overflow_hidden()
                            .text_ellipsis_start()
                            .text_color(of.ink_faint)
                            .child(file.within.clone()),
                    )
                    .child(div().flex_none().font_weight(dress::SEMIBOLD).child(file.name.clone())),
            })
            .child(words(size).flex_none().mono(0.5048, cx).text_color(of.ink_faint))
            .children(origin)
    }

    /// Opens the page of the file, at the lines that the learner looks at and at this commit.
    fn open_on_forge(&mut self, file: &FileText, cx: &mut Context<Self>) {
        let Some(whole) = file.forge.as_ref().and_then(|forge| forge.url.clone()) else { return };
        let Some(lines) = self.looking(cx) else { return browse(&whole, cx) };
        let params = json!({ "path": file.path, "startLine": lines.from, "endLine": lines.to });
        let asking = self.study.read(cx).ask::<Value>("code.lines", params, cx);
        cx.spawn(async move |_, cx| {
            let answer = asking.await.ok();
            let url = answer.as_ref().and_then(|answer| answer["url"].as_str()).map_or(whole, str::to_owned);
            cx.update(|cx| browse(&url, cx));
        })
        .detach();
    }

    /// What can be done with the lines that are selected.
    fn picked(&self, pane: &Entity<CodePane>, cx: &mut Context<Self>) -> Option<impl IntoElement + use<>> {
        let of = cx.colours();
        let lines = pane.read(cx).picked()?;
        let path = pane.read(cx).file().path.clone();
        let names = pane.read(cx).names().into_iter().map(|name| {
            let pane = pane.clone();
            button(SharedString::from(format!("name {name}")), name.clone())
                .small()
                .ghost()
                .on_click(move |_, window, cx| pane.update(cx, |pane, cx| pane.explain_picked(&name, window, cx)))
        });
        let names: Vec<_> = names.collect();
        let (copied, cleared) = (pane.clone(), pane.clone());
        let ask = if lines.from == lines.to { "Ask about it" } else { "Ask about these" };
        let spot = Spot { path, start_line: Some(lines.from), end_line: Some(lines.to), is_missing: false };
        Some(
            named("picked", Role::Toolbar, "Selected lines")
                .flex()
                .flex_none()
                .flex_wrap()
                .items_center()
                .gap(rem(0.34))
                .px(rem(0.58))
                .py(rem(0.34))
                .border_t_1()
                .border_color(of.line)
                .bg(of.paper)
                .mono(0.5529, cx)
                .line_height(relative(1.4))
                .child(words(lines.says()).mr_auto())
                .child(button("ask-lines", ask).small().primary().glyph(Glyph::Message).on_click(cx.listener(
                    move |page, _, _, cx| {
                        page.study.update(cx, |study, cx| study.go(Address::Lines(spot.clone()), cx));
                    },
                )))
                .child(button("copy", "Copy").small().glyph(Glyph::Copy).on_click(move |_, _, cx| {
                    let copied = copied.clone();
                    copied.update(cx, |pane, cx| pane.copy(cx));
                }))
                .children(names)
                .child(
                    icon_button("clear", Glyph::X, "Clear the selection")
                        .small()
                        .on_click(move |_, _, cx| cleared.update(cx, |pane, cx| pane.pick(None, cx))),
                ),
        )
    }

    fn folder(&self, path: &str, tree: &Tree, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let place = tree.rows.iter().position(|row| row.path == path);
        let (name, says, depth, rows) = match place {
            Some(place) => {
                let row = &tree.rows[place];
                (row.name.clone(), row.tip.clone(), row.depth + 1, &tree.rows[place + 1..])
            }
            None => ("The top folder".to_owned(), None, 0, &tree.rows[..]),
        };
        let inside = rows.iter().take_while(|row| row.depth >= depth).filter(|row| row.depth == depth);
        let row = |(index, row): (usize, &TreeRow)| {
            let address = match row.kind {
                RowKind::Folder => Address::Part(row.path.clone()),
                RowKind::File => Address::Code(Spot { path: row.path.clone(), ..Spot::default() }),
            };
            let glyph = if row.kind == RowKind::Folder { Glyph::Folder } else { Glyph::Doc };
            way(("inside", index), row.name.clone(), cx)
                .flex()
                .items_baseline()
                .gap(rem(0.4))
                .w_full()
                .px(rem(0.24))
                .py(rem(0.24))
                .on_click(
                    cx.listener(move |page, _, _, cx| page.study.update(cx, |study, cx| study.go(address.clone(), cx))),
                )
                .child(div().flex_none().text_color(of.ink_faint).child(keating_kit::icon(glyph).size(13.0)))
                .child(div().flex_none().code(0.601, cx).child(row.name.clone()))
                .children(
                    row.tip
                        .clone()
                        .map(|tip| div().min_w_0().truncate().ui(0.5529, cx).text_color(of.ink_soft).child(tip)),
                )
        };
        scrolls("folder")
            .bg(of.card)
            .p(rem(1.35))
            .child(eyebrow("Folder", cx))
            .child(title(2, name, 1.202, cx))
            .children(says.map(|says| {
                div().py(rem(0.4)).reading(0.7212, cx).line_height(relative(1.6)).child(LineOf(spans(&says)))
            }))
            .child(div().mt(rem(0.6)).max_w(rem(40.0)).children(inside.enumerate().map(row)))
            .into_any_element()
    }

    fn margin(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let path = self.file(cx)?.path.clone();
        let trouble = self.note_trouble.clone().map(|trouble| warning(trouble, cx).into_any_element());
        let body = self.note.clone().map(|note| {
            let page = cx.weak_entity();
            let follow = self.go.clone();
            // A question about why is answered in the note itself.
            let go: Go = std::sync::Arc::new(move |address, window, cx| match Address::read(address) {
                Some(Address::Why(what)) => {
                    page.update(cx, |page, cx| page.fetch_note("code.why", Some(what), None, cx)).ok();
                }
                _ => follow(address, window, cx),
            });
            let room = 15.0;
            let page = Page::new(format!("note {path}"), go, room).note();
            div()
                .flex()
                .flex_col()
                .gap(rem(0.5))
                .child(eyebrow(note.eyebrow.clone(), cx))
                .child(title(3, note.title.clone(), 0.9135, cx))
                .child(blocks::blocks(&note.blocks, &page, window, cx))
                .into_any_element()
        });
        let is_first = self.note.is_none() && self.note_trouble.is_none();
        Some(
            scrolls(SharedString::from(format!("note of {path}")))
                .role(Role::Article)
                .aria_label(format!("About {path}"))
                .bg(of.paper)
                .px(rem(0.82))
                .pt(rem(0.77))
                .pb(rem(2.0))
                .children(trouble)
                .when(is_first, |this| this.child(loading_block("Looking at the file", cx)))
                .when(self.is_looking_up, |this| {
                    this.child(div().flex().pb(rem(0.5)).child(keating_kit::loading("Looking up why", cx)))
                })
                .children(body)
                .into_any_element(),
        )
    }

    fn unread(&self, spot: &Spot, says: SharedString, cx: &mut Context<Self>) -> AnyElement {
        let spot = spot.clone();
        let again =
            button("again", "Try again").glyph(Glyph::Refresh).on_click(cx.listener(move |page, _, window, cx| {
                page.shown = Shown::Nothing;
                page.open(spot.clone(), window, cx);
                cx.notify();
            }));
        named("unread", Role::Alert, says.clone())
            .p(rem(1.0))
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.5))
            .ui(0.673, cx)
            .text_color(cx.colours().ink_soft)
            .child(says)
            .child(again)
            .into_any_element()
    }

    fn main(&self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        match &self.shown {
            Shown::Nothing => empty("Pick a file").glyph(Glyph::Folder).into_any_element(),
            Shown::Loading(path) => {
                let name = path.rsplit('/').next().unwrap_or(path);
                loading_block(format!("Opening {name}"), cx).into_any_element()
            }
            Shown::Missing { path, commit } => {
                let says = format!(
                    "{path} is not among the files Keating read at commit {commit}. It may have been moved or \
                     deleted, or be of a kind that Keating does not read."
                );
                empty("That file is not here").glyph(Glyph::Folder).sentence(says).into_any_element()
            }
            Shown::Failed { spot, words } => self.unread(spot, words.clone(), cx),
            Shown::Unread(file, spot) => {
                let words = file.problem.clone().unwrap_or_default().into();
                div()
                    .size_full()
                    .bg(of.card)
                    .child(self.head(file, window, cx))
                    .child(self.unread(spot, words, cx))
                    .into_any_element()
            }
            Shown::Folder(path, tree) => self.folder(path, tree, cx),
            Shown::File(pane) => {
                let file = pane.read(cx).file().clone();
                div()
                    .size_full()
                    .flex()
                    .flex_col()
                    .bg(of.card)
                    .child(self.head(&file, window, cx))
                    .child(div().flex_1().min_h(px(0.0)).child(pane.clone()))
                    .children(self.picked(pane, cx))
                    .into_any_element()
            }
        }
    }
}

impl Render for FilesPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let main = self.main(window, cx);
        // In a wide window the conversation takes its place.
        let has_room = !(self.study.read(cx).is_asking() && crate::panes::is_wide(window));
        let margin = if has_room { self.margin(window, cx) } else { None };
        let Some(tree) = self.tree.clone() else {
            // On the map the way back out stands in the head of the file, so it must be there before there is one.
            let is_open = matches!(self.shown, Shown::File(_) | Shown::Unread(..));
            let lead = self.lead.clone().filter(|_| !is_open).map(|lead| {
                let row = div().flex_none().px(rem(0.48)).py(rem(0.34)).border_b_1();
                row.border_color(cx.colours().line_soft).child(lead(window, cx))
            });
            let main = div().size_full().flex().flex_col().children(lead).child(div().flex_1().min_h_0().child(main));
            return page("Map", main).margin(margin);
        };
        let on_side = cx.listener(|page: &mut Self, is_open: &bool, _, cx| {
            page.is_side_open = *is_open;
            cx.notify();
        });
        let open_side = move |is_open, window: &mut Window, cx: &mut gpui::App| on_side(&is_open, window, cx);
        panes("Files", tree, main, self.is_side_open, open_side).margin(margin)
    }
}
