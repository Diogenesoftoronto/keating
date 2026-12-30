//! The frame around the settings: the search, the outline, and the page.

use gpui::{
    AnyView, App, ClickEvent, Context, Entity, FocusHandle, Focusable as _, IntoElement, KeyDownEvent, Render, Role,
    ScrollHandle, SharedString, Window, base, base::input::InputEvent, component::input::InputState, div, prelude::*,
    px, relative,
};
use keating_frame::{browse, everywhere, go_back, stay};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Entry, Glyph, app_bar, button, dress, heading, icon, icon_button, item,
    key, menu, named, rem, search_field, sub_bar, words,
};

use crate::{
    getting_around::DOCUMENTATION,
    groups::{Destination, Found, GROUPS, Group, Section, resolve, search},
    rows::Sought,
    zoom::zoom,
};

/// The measures are those of the web app's dialog, which it shows this much larger.
pub(crate) const ZOOM: f32 = 1.25;
/// Below so many of the web app's rem the outline gives way to a menu.
const OUTLINE_NEEDS: f32 = 27.0;

pub struct SettingsScreen {
    here: Destination,
    page: AnyView,
    scroll: ScrollHandle,
    heading: FocusHandle,
    find: Entity<InputState>,
    found: Vec<Found>,
    /// The one that Enter opens.
    pointed: usize,
    results: ScrollHandle,
}

impl SettingsScreen {
    pub(crate) fn new(address: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let find = cx.new(|cx| InputState::new(window, cx).placeholder("Find a setting"));
        cx.subscribe(&find, |screen, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                (screen.found, screen.pointed) = (search(&screen.find.read(cx).value()), 0);
                cx.notify();
            }
        })
        .detach();
        let here = resolve(address);
        let mut screen = Self {
            page: (here.section.open)(window, cx),
            here: here.clone(),
            scroll: ScrollHandle::new(),
            heading: cx.focus_handle(),
            find,
            found: Vec::new(),
            pointed: 0,
            results: ScrollHandle::new(),
        };
        screen.arrive(here, window, cx);
        screen
    }

    /// Opens a section, and leads to the part of it that was asked for.
    fn go(&mut self, to: Destination, window: &mut Window, cx: &mut Context<Self>) {
        if !to.is(&self.here) {
            self.page = (to.section.open)(window, cx);
        }
        self.find.update(cx, |find, cx| find.set_value("", window, cx));
        self.found.clear();
        self.arrive(to, window, cx);
    }

    fn arrive(&mut self, to: Destination, window: &mut Window, cx: &mut Context<Self>) {
        self.scroll = ScrollHandle::new();
        let focus = cx.focus_handle();
        let part = to.part.clone().unwrap_or_default();
        // The keyboard goes on from the setting that was found, else from the beginning of the page.
        window.focus(if part.is_empty() { &self.heading } else { &focus }, cx);
        cx.set_global(Sought { id: part.into(), focus, page: self.scroll.clone(), is_reached: false });
        stay(to.address(), cx);
        self.here = to;
        cx.notify();
    }

    fn open_found(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(to) = self.found.get(index).map(|found| found.to.clone()) {
            self.go(to, window, cx);
        }
    }

    fn is_searching(&self, cx: &App) -> bool {
        !self.find.read(cx).value().trim().is_empty()
    }

    fn hear_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        // What lies over the page hears its own keys.
        if window.context_stack().iter().any(|context| context.contains("Dialog") || context.contains("Popover")) {
            return;
        }
        let is_writing = window.context_stack().iter().any(|context| context.contains("Input"));
        let is_finding = self.is_searching(cx) && self.find.focus_handle(cx).is_focused(window);
        match key.key.as_str() {
            "/" if !is_writing && !key.modifiers.modified() => {
                self.find.update(cx, |find, cx| find.focus(window, cx));
            }
            "f" if key.modifiers.secondary(cx) => self.find.update(cx, |find, cx| find.focus(window, cx)),
            "escape" if self.is_searching(cx) => {
                self.find.update(cx, |find, cx| find.set_value("", window, cx));
                self.found.clear();
            }
            "escape" => go_back(window, cx),
            "enter" if is_finding => self.open_found(self.pointed, window, cx),
            direction @ ("down" | "up") if is_finding && !self.found.is_empty() => {
                let count = self.found.len();
                self.pointed = (self.pointed + if direction == "down" { 1 } else { count - 1 }) % count;
                self.results.scroll_to_item(self.pointed);
            }
            _ => return,
        }
        // The key must not be written into the field that has just got the keyboard.
        window.prevent_default();
        cx.stop_propagation();
        cx.notify();
    }

    fn outline(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let groups = GROUPS.iter().map(|group| {
            let is_open = std::ptr::eq(group, self.here.group);
            div()
                .flex()
                .flex_col()
                .when(is_open, |this| this.mb(rem(0.25)))
                .child(self.group(group, is_open, cx).mb(rem(0.15)))
                .when(is_open, |this| {
                    this.children(group.sections.iter().map(|section| self.section(group, section, cx)))
                })
        });
        named("outline", Role::Navigation, "Settings")
            .flex()
            .flex_col()
            .flex_none()
            .w(rem(10.5))
            .h_full()
            .gap(rem(0.1))
            .px(rem(0.38))
            .py(rem(0.55))
            .overflow_y_scroll()
            .bg(of.paper_deep)
            .border_r_1()
            .border_color(of.line)
            .children(groups.collect::<Vec<_>>())
    }

    fn group(&self, group: &'static Group, is_open: bool, cx: &mut Context<Self>) -> impl IntoElement + Styled + use<> {
        let of = cx.colours();
        base::Button::new(group.id)
            .accessibility_label(group.title)
            .w_full()
            .justify_start()
            .gap(rem(0.38))
            .px(rem(0.38))
            .py(rem(0.34))
            .border(px(1.5))
            .border_color(if is_open { of.line_strong } else { gpui::transparent_black() })
            .rounded(rem(0.1923))
            .when(is_open, |this| this.bg(of.card).raised(cx))
            .when(!is_open, |this| this.hover(|style| style.bg(of.wash)))
            .focus_visible(|style| style.focus_line(cx))
            .cursor_pointer()
            .ui(0.6, cx)
            .font_weight(dress::SEMIBOLD)
            .line_height(relative(1.35))
            .on_click(cx.listener(move |screen, _: &ClickEvent, window, cx| {
                if !std::ptr::eq(group, screen.here.group) {
                    screen.go(Destination { group, section: &group.sections[0], part: None }, window, cx);
                }
            }))
            .child(icon(group.glyph).lit(is_open))
            .child(div().flex_1().min_w_0().child(group.title))
    }

    fn section(
        &self,
        group: &'static Group,
        section: &'static Section,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let of = cx.colours();
        let is_here = std::ptr::eq(section, self.here.section);
        let status = section.status.and_then(|status| status(cx));
        let name = status.as_ref().map_or(section.title.to_owned(), |status| format!("{}, {status}", section.title));
        div().ml(rem(0.7)).border_l_1().border_color(of.line).child(
            base::Button::new(section.id)
                .accessibility_label(name)
                .w_full()
                .justify_start()
                .items_baseline()
                .gap(rem(0.3))
                .px(rem(0.5))
                .py(rem(0.2))
                .border_l(px(3.0))
                .border_color(if is_here { of.green } else { gpui::transparent_black() })
                .when(is_here, |this| this.bg(of.wash).font_weight(dress::SEMIBOLD))
                .when(!is_here, |this| this.hover(|style| style.bg(of.wash)))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .cursor_pointer()
                .ui(0.56, cx)
                .line_height(relative(1.4))
                .on_click(cx.listener(move |screen, _: &ClickEvent, window, cx| {
                    screen.go(Destination { group, section, part: None }, window, cx);
                }))
                .child(div().flex_1().min_w_0().child(section.title))
                .children(status.map(|status| div().flex_none().mono(0.49, cx).text_color(of.ink_soft).child(status))),
        )
    }

    /// The outline as a menu, where there is no room beside the page.
    fn outline_menu(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let mut entries = Vec::new();
        for group in GROUPS {
            if !entries.is_empty() {
                entries.push(Entry::Line);
            }
            entries.extend(group.sections.iter().map(|section| {
                let view = cx.weak_entity();
                let go = item(section.title, move |window, cx| {
                    let to = Destination { group, section, part: None };
                    view.update(cx, |screen, cx| screen.go(to, window, cx)).ok();
                });
                Entry::from(go.glyph(group.glyph).chosen(std::ptr::eq(section, self.here.section)))
            }));
        }
        let trigger = button("section", self.here.section.title)
            .ghost()
            .glyph(self.here.group.glyph)
            .after(Glyph::Chev)
            .named(format!("Section: {}", self.here.section.title));
        sub_bar(cx).child(menu("sections", "Settings", trigger, entries).to_the_right())
    }

    fn results(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let rows = self.found.iter().enumerate().map(|(index, found)| {
            let is_pointed = index == self.pointed;
            base::Button::new(("result", index))
                .role(Role::ListBoxOption)
                .accessibility_label(format!("{}, {}", found.label, found.path))
                .w_full()
                .flex_col()
                .items_start()
                .p(rem(0.45))
                .border_b_1()
                .border_color(of.line)
                .when(is_pointed, |this| this.bg(of.wash))
                .hover(|style| style.bg(of.wash))
                .focus_visible(|style| style.inner_focus_line(of.green_deep))
                .cursor_pointer()
                .line_height(relative(1.45))
                .on_click(cx.listener(move |screen, _: &ClickEvent, window, cx| screen.open_found(index, window, cx)))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(rem(0.35))
                        .child(div().ui(0.625, cx).font_weight(dress::SEMIBOLD).child(found.label))
                        .child(div().mono(0.49, cx).text_color(of.ink_soft).child(found.scope)),
                )
                .child(div().ui(0.53, cx).text_color(of.ink_soft).child(SharedString::from(found.path.clone())))
        });
        let rows: Vec<_> = rows.collect();
        named("results", Role::ListBox, "Matching settings")
            .size_full()
            .overflow_y_scroll()
            .track_scroll(&self.results)
            .px(rem(1.0))
            .py(rem(0.6))
            .when(rows.is_empty(), |this| {
                let nothing = words("No settings found. Try another word for it.").ui(0.625, cx).role(Role::Status);
                this.child(nothing.aloud())
            })
            .children(rows)
    }

    fn page(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let title = heading(2, self.here.section.title, cx)
            .track_focus(&self.heading)
            .font_family(cx.look().fonts.display.clone())
            .font_weight(dress::BOLD)
            .mb(rem(0.58));
        div()
            .id("settings-page")
            .flex_1()
            .min_w_0()
            .h_full()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .px(rem(1.0))
            .py(rem(0.8))
            .child(div().max_w(rem(46.0)).child(title).child(self.page.clone()))
    }
}

impl Render for SettingsScreen {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_searching = self.is_searching(cx);
        let room = window.viewport_size().width / (window.rem_size() * 1.3 * ZOOM);
        let bar = app_bar("Settings")
            .start(icon_button("back", Glyph::Left, "Back").on_click(|_, window, cx| go_back(window, cx)))
            .child(
                div()
                    .w(rem(13.0))
                    .relative()
                    .child(search_field("Find a setting", &self.find))
                    .child(div().absolute().right(rem(0.38)).top(rem(0.4)).child(key("/", cx))),
            )
            .child(
                button("documentation", "Documentation")
                    .ghost()
                    .glyph(Glyph::Book)
                    .on_click(|_, _, cx| browse(DOCUMENTATION, cx)),
            )
            .child(everywhere(cx));
        let body = if is_searching {
            div().size_full().child(self.results(cx))
        } else if room < OUTLINE_NEEDS {
            div()
                .size_full()
                .flex()
                .flex_col()
                .child(self.outline_menu(cx))
                .child(div().flex_1().min_h_0().flex().child(self.page(cx)))
        } else {
            div().size_full().flex().child(self.outline(cx)).child(self.page(cx))
        };
        div()
            .size_full()
            .flex()
            .flex_col()
            .on_key_down(cx.listener(Self::hear_key))
            .child(bar)
            .child(div().flex_1().min_h_0().child(zoom(ZOOM, body)))
    }
}
