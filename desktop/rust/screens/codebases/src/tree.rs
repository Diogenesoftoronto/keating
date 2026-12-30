//! Every file that was read, as folders, with a filter for names.

use std::rc::Rc;

use gpui::{
    AnyElement, Context, Entity, EventEmitter, FocusHandle, Focusable, IntoElement, KeyDownEvent, Render, Role,
    ScrollStrategy, SharedString, Task, UniformListScrollHandle, Window, base::input::InputEvent,
    component::input::InputState, div, prelude::*, px, relative, uniform_list,
};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, dress, icon, loading, named, rem, search_field, tip::Tip as _, warning, words,
};
use serde_json::json;

use crate::{
    Study, StudyEvent,
    data::{RowKind, Tree, TreeRow},
    dress::{scrolls, way},
};

pub(crate) enum TreeEvent {
    /// The learner chose a file.
    Open(String),
}

pub(crate) struct FileTree {
    study: Entity<Study>,
    tree: Option<Rc<Tree>>,
    trouble: Option<SharedString>,
    /// The file that is open.
    current: Option<String>,
    /// The row that the arrow keys have come to.
    at: Option<String>,
    filter: Entity<InputState>,
    keyboard: FocusHandle,
    scroll: UniformListScrollHandle,
    shows_left: bool,
    _asking: Option<Task<()>>,
}

impl EventEmitter<TreeEvent> for FileTree {}

impl Focusable for FileTree {
    fn focus_handle(&self, _: &gpui::App) -> FocusHandle {
        self.keyboard.clone()
    }
}

impl FileTree {
    pub(crate) fn new(study: &Entity<Study>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let filter = cx.new(|cx| InputState::new(window, cx).placeholder("Filter files"));
        cx.subscribe(&filter, |tree, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                tree.look(None, cx);
            }
        })
        .detach();
        cx.subscribe(study, |tree, _, event: &StudyEvent, cx| {
            if matches!(event, StudyEvent::Moved) {
                tree.look(tree.current.clone(), cx);
            }
        })
        .detach();
        let mut tree = Self {
            study: study.clone(),
            tree: None,
            trouble: None,
            current: None,
            at: None,
            filter,
            keyboard: cx.focus_handle().tab_stop(true),
            scroll: UniformListScrollHandle::new(),
            shows_left: false,
            _asking: None,
        };
        tree.look(None, cx);
        tree
    }

    /// Marks the file that is open, and brings it into view.
    pub(crate) fn show(&mut self, path: Option<&str>, cx: &mut Context<Self>) {
        if self.current.as_deref() != path {
            self.current = path.map(str::to_owned);
            self.look(self.current.clone(), cx);
        }
    }

    /// Asks for what is in the open folders. The folders above `reveal` open as well.
    fn look(&mut self, reveal: Option<String>, cx: &mut Context<Self>) {
        let open = self.tree.as_ref().filter(|tree| tree.matches.is_none()).map(|tree| tree.open.clone());
        self.ask(open, reveal, cx);
    }

    fn ask(&mut self, open: Option<Vec<String>>, reveal: Option<String>, cx: &mut Context<Self>) {
        let filter = self.filter.read(cx).value().trim().to_owned();
        // The filter shows a list of its own. The folders stay as they were behind it.
        let folders = open.or_else(|| self.tree.as_ref().map(|tree| tree.open.clone())).filter(|open| !open.is_empty());
        let params = json!({ "open": folders, "path": reveal, "filter": filter });
        let asking = self.study.read(cx).ask::<Tree>("code.tree", params, cx);
        self._asking = Some(cx.spawn(async move |this, cx| {
            let answer = asking.await;
            this.update(cx, |this, cx| {
                match answer {
                    Ok(mut tree) => {
                        if tree.matches.is_some() {
                            tree.open = folders.unwrap_or_default();
                        }
                        let found = reveal.and_then(|path| tree.rows.iter().position(|row| row.path == path));
                        if let Some(row) = found {
                            this.at = tree.rows.get(row).map(|row| row.path.clone());
                            this.scroll.scroll_to_item(row, ScrollStrategy::Nearest);
                        }
                        (this.tree, this.trouble) = (Some(Rc::new(tree)), None);
                    }
                    Err(failure) => {
                        this.trouble = Some(keating_frame::sentence(failure, "The files could not be listed."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
    }

    fn turn(&mut self, folder: &str, cx: &mut Context<Self>) {
        let Some(tree) = &self.tree else { return };
        let mut open = tree.open.clone();
        match open.iter().position(|one| one == folder) {
            Some(place) => drop(open.remove(place)),
            None => open.push(folder.to_owned()),
        }
        // An empty list would mean the choice of the reader.
        if open.is_empty() {
            open.push(String::new());
        }
        self.at = Some(folder.to_owned());
        self.ask(Some(open), None, cx);
    }

    fn choose(&mut self, row: &TreeRow, cx: &mut Context<Self>) {
        match row.kind {
            RowKind::Folder => self.turn(&row.path, cx),
            RowKind::File => {
                self.at = Some(row.path.clone());
                cx.emit(TreeEvent::Open(row.path.clone()));
            }
        }
        cx.notify();
    }

    /// The row on which the keyboard is.
    fn row_at(&self, rows: &[TreeRow]) -> usize {
        let place =
            |path: &Option<String>| path.as_ref().and_then(|path| rows.iter().position(|row| row.path == *path));
        place(&self.at).or_else(|| place(&self.current)).unwrap_or(0)
    }

    fn press(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some(tree) = self.tree.clone().filter(|tree| !tree.rows.is_empty()) else { return };
        if event.keystroke.modifiers.modified() {
            return;
        }
        let (rows, at) = (&tree.rows, self.row_at(&tree.rows));
        let row = &rows[at];
        let next = match event.keystroke.key.as_str() {
            "down" => at + 1,
            "up" => at.saturating_sub(1),
            "home" => 0,
            "end" => rows.len() - 1,
            "pagedown" => at + 12,
            "pageup" => at.saturating_sub(12),
            "right" => match row.open {
                Some(true) => at + 1,
                Some(false) => return self.turn(&row.path.clone(), cx),
                None => return,
            },
            "left" => match row.open {
                Some(true) => return self.turn(&row.path.clone(), cx),
                _ => rows[..at].iter().rposition(|above| above.depth < row.depth).unwrap_or(at),
            },
            "enter" | "space" => return self.choose(&row.clone(), cx),
            _ => return,
        };
        let next = next.min(rows.len() - 1);
        self.at = Some(rows[next].path.clone());
        self.scroll.scroll_to_item(next, ScrollStrategy::Nearest);
        cx.stop_propagation();
        cx.notify();
    }

    fn row(&self, tree: &Tree, index: usize, has_keyboard: bool, cx: &mut Context<Self>) -> AnyElement {
        let Some(row) = tree.rows.get(index).cloned() else { return div().into_any_element() };
        let of = cx.colours();
        let is_current = self.current.as_deref() == Some(row.path.as_str());
        let is_at = has_keyboard && self.row_at(&tree.rows) == index;
        let mark = match row.open {
            Some(true) => Glyph::Down,
            Some(false) => Glyph::Right,
            None => Glyph::Doc,
        };
        let tip = row.tip.clone().unwrap_or_else(|| row.path.clone());
        let name = if row.is_taught { format!("{}, in the course", row.name) } else { row.name.clone() };
        let badge = row
            .is_taught
            .then(|| div().flex_none().ml_auto().text_color(of.green_deep).child(icon(Glyph::Route).size(11.0)));
        named(SharedString::from(row.path.clone()), Role::TreeItem, name)
            .aria_level(row.depth + 1)
            .aria_position_in_set(row.position)
            .aria_size_of_set(row.siblings)
            .aria_selected(is_current)
            .when_some(row.open, |this, open| this.aria_expanded(open))
            .when(is_at, |this| this.aria_active_descendant())
            .relative()
            .flex()
            .items_center()
            .gap(rem(0.24))
            .w_full()
            .h(rem(1.106))
            .pr(rem(0.48))
            .pl(rem(0.48 + row.depth as f32 * 0.58))
            .ui(0.577, cx)
            .line_height(relative(1.3))
            .cursor_pointer()
            .when(row.kind == RowKind::Folder, |this| this.text_color(of.ink_soft).font_weight(dress::SEMIBOLD))
            .hover(|style| style.bg(of.wash.opacity(0.55)))
            .when(is_current, |this| {
                let bar = div().absolute().left_0().top_0().h_full().w(px(3.0)).bg(of.green);
                this.bg(of.wash).font_weight(dress::BOLD).child(bar)
            })
            .when(is_at, |this| this.inner_focus_line(of.green_deep))
            .tip(tip)
            .child(div().flex_none().text_color(of.ink_faint).child(icon(mark).size(12.0)))
            .child(div().min_w_0().truncate().child(row.name.clone()))
            .children(badge)
            .on_click(cx.listener(move |this, _, window, cx| {
                window.focus(&this.keyboard, cx);
                this.choose(&row, cx);
            }))
            .into_any_element()
    }

    fn matches(&self, tree: &Tree, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let matches = tree.matches.as_deref().unwrap_or_default();
        if matches.is_empty() {
            let filter = self.filter.read(cx).value().trim().to_owned();
            return words(format!("No file here has “{filter}” in its name."))
                .px(rem(0.58))
                .py(rem(0.3))
                .ui(0.5529, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_faint)
                .into_any_element();
        }
        let row = |(index, one): (usize, &crate::data::Match)| {
            let path = one.path.clone();
            way(("match", index), format!("{}, {}", one.name, one.within), cx)
                .flex()
                .flex_col()
                .items_start()
                .w_full()
                .px(rem(0.58))
                .py(rem(0.29))
                .when(self.current.as_deref() == Some(one.path.as_str()), |this| this.bg(of.wash))
                .on_click(cx.listener(move |_, _, _, cx| cx.emit(TreeEvent::Open(path.clone()))))
                .child(
                    div().ui(0.577, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.4)).child(one.name.clone()),
                )
                .child(
                    div().ui(0.5048, cx).line_height(relative(1.4)).text_color(of.ink_faint).child(one.within.clone()),
                )
        };
        scrolls("matches")
            .role(Role::List)
            .aria_label("Matching files")
            .children(matches.iter().enumerate().map(row))
            .into_any_element()
    }

    /// What was not read, so that nobody has to wonder about a missing file.
    fn left_out(&self, tree: &Tree, cx: &mut Context<Self>) -> Option<AnyElement> {
        let of = cx.colours();
        let count = tree.left.count;
        if count == 0 {
            return None;
        }
        let title =
            format!("{} {} left out", crate::timeline::number(count as f32), if count == 1 { "file" } else { "files" });
        let head = way("left-out", title.clone(), cx)
            .aria_expanded(self.shows_left)
            .flex()
            .items_center()
            .gap(rem(0.24))
            .w_full()
            .on_click(cx.listener(|this, _, _, cx| {
                this.shows_left = !this.shows_left;
                cx.notify();
            }))
            .child(icon(if self.shows_left { Glyph::Down } else { Glyph::Right }).size(11.0))
            .child(title);
        let rows = tree.left.rows.iter().enumerate().map(|(index, one)| {
            let count = crate::timeline::number(one.count as f32);
            named(("left", index), Role::ListItem, format!("{}: {count}", one.name))
                .flex()
                .justify_between()
                .gap(rem(0.5))
                .py(rem(0.1))
                .tip(one.paths.join("\n"))
                .child(one.name.clone())
                .child(count)
        });
        Some(
            div()
                .flex_none()
                .p(rem(0.58))
                .border_t_1()
                .border_color(of.line_soft)
                .ui(0.5288, cx)
                .line_height(relative(1.5))
                .text_color(of.ink_faint)
                .child(head)
                .when(self.shows_left, |this| this.children(rows))
                .into_any_element(),
        )
    }
}

impl Render for FileTree {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let has_keyboard = self.keyboard.is_focused(window) && window.last_input_was_keyboard();
        let page = div()
            .size_full()
            .flex()
            .flex_col()
            .child(div().flex_none().p(rem(0.48)).child(search_field("Filter files by name", &self.filter).bare()));
        if let Some(trouble) = &self.trouble {
            return page.child(div().px(rem(0.48)).child(warning(trouble.clone(), cx)));
        }
        let Some(tree) = self.tree.clone() else {
            return page.child(div().flex().px(rem(0.48)).child(loading("Listing the files", cx)));
        };
        let body = if tree.matches.is_some() {
            self.matches(&tree, cx)
        } else {
            let rows = cx.processor(move |this: &mut Self, range: std::ops::Range<usize>, _, cx| {
                let Some(tree) = this.tree.clone() else { return Vec::new() };
                range.map(|index| this.row(&tree, index, has_keyboard, cx)).collect::<Vec<_>>()
            });
            named("tree", Role::Tree, "Files")
                .size_full()
                .track_focus(&self.keyboard)
                .on_key_down(cx.listener(Self::press))
                .child(uniform_list("files", tree.rows.len(), rows).track_scroll(&self.scroll).size_full())
                .into_any_element()
        };
        page.child(div().flex_1().min_h_0().child(body)).children(self.left_out(&tree, cx))
    }
}
