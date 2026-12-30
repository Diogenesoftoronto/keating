//! The window's content: the screen the learner looks at, and above it what they
//! should know wherever they are.

use gpui::{
    self, Action, AnyView, App, Context, Entity, FocusHandle, IntoElement, KeyBinding, ParentElement as _, Render,
    SharedString, Styled as _, Subscription, Task, WeakEntity, Window, actions, div, prelude::*,
};
use keating_kit::{
    ActiveLook as _, AloudExt as _, Dress as _, Entry, Glyph, dress, icon_button, item, menu, named, page, rem,
};
use keating_sound::Hush;

use crate::{ActiveKeating as _, Keating, Place, look};

actions!(keating, [Quit, Back, CloseWindow, Larger, Smaller, UsualSize]);

/// Opens a screen from the keyboard or from the system's menu.
#[derive(Clone, PartialEq, Debug, Action)]
#[action(namespace = keating, no_json)]
pub struct Open(pub SharedString);

pub struct Shell {
    place: Place,
    screen: AnyView,
    /// Where the learner was before, the last one at the end.
    before: Vec<Place>,
    /// Why something is not saved.
    trouble: Option<SharedString>,
    focus: FocusHandle,
    _appearance: Subscription,
    /// Nothing sounds while the learner is in another program.
    hush: Option<Hush>,
    _activation: Subscription,
    _trouble: Task<()>,
}

/// So many steps the learner can go back.
const MOST_BEFORE: usize = 32;

impl Shell {
    pub fn new(place: Place, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let this = cx.weak_entity();
        cx.update_global(|keating: &mut Keating, _| keating.shell = this);
        let appearance = cx.observe_window_appearance(window, |_, _, cx| look::refresh(cx));
        let activation = cx.observe_window_activation(window, |shell, window, _| {
            shell.hush = (!window.is_window_active()).then(keating_sound::hush);
        });
        let mut trouble = cx.keating().store.trouble();
        let watching = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            while trouble.changed().await.is_ok() {
                let now = trouble.borrow_and_update().clone().map(|sentence| sentence.into_owned().into());
                if this
                    .update(cx, |shell, cx| {
                        shell.trouble = now;
                        cx.notify()
                    })
                    .is_err()
                {
                    return;
                }
            }
        });
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        Self {
            screen: open(&place, window, cx),
            place,
            before: Vec::new(),
            trouble: None,
            focus,
            hush: None,
            _activation: activation,
            _appearance: appearance,
            _trouble: watching,
        }
    }

    pub fn place(&self) -> &Place {
        &self.place
    }

    pub(crate) fn go(&mut self, place: Place, window: &mut Window, cx: &mut Context<Self>) {
        if place == self.place {
            return;
        }
        let before = std::mem::replace(&mut self.place, place);
        self.before.push(before);
        if self.before.len() > MOST_BEFORE {
            self.before.remove(0);
        }
        self.show(window, cx);
    }

    pub(crate) fn stay(&mut self, detail: SharedString) {
        self.place.detail = detail;
    }

    pub(crate) fn go_back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // A window that opened with this screen has nothing before it, but the app has a first page.
        let first = || Place::at(cx.keating().screens[0].path);
        let place = self.before.pop().unwrap_or_else(first);
        if place != self.place {
            self.place = place;
            self.show(window, cx);
        }
    }

    pub(crate) fn leave(&mut self, otherwise: Place, window: &mut Window, cx: &mut Context<Self>) {
        self.place = self.before.pop().unwrap_or(otherwise);
        self.show(window, cx);
    }

    fn show(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // The outgoing view can still own focus until the next draw. Give shortcuts
        // a live target first, then let the incoming view focus its own field.
        window.focus(&self.focus, cx);
        self.screen = open(&self.place, window, cx);
        cx.notify();
    }
}

fn open(place: &Place, window: &mut Window, cx: &mut App) -> AnyView {
    let screens = cx.keating().screens;
    let screen = screens.iter().find(|screen| place.screen == screen.path).unwrap_or(&screens[0]);
    window.set_window_title(&format!("{} · Keating", screen.name));
    (screen.open)(&place.detail, window, cx)
}

impl Render for Shell {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        page(cx)
            .track_focus(&self.focus)
            .key_context("Keating")
            .capture_any_mouse_down(|_, _, _| keating_sound::touched())
            .capture_key_down(|_, _, _| keating_sound::touched())
            .on_action(cx.listener(|shell, open: &Open, window, cx| shell.go(Place::at(open.0.clone()), window, cx)))
            .on_action(|_: &Larger, _, cx| look::resize(Some(1), cx))
            .on_action(|_: &Smaller, _, cx| look::resize(Some(-1), cx))
            .on_action(|_: &UsualSize, _, cx| look::resize(None, cx))
            .on_action(cx.listener(|shell, _: &Back, window, cx| shell.go_back(window, cx)))
            .children(self.trouble.clone().map(|trouble| {
                named("trouble", gpui::Role::Alert, trouble.clone())
                    .flex_none()
                    .px(rem(0.5769))
                    .py(rem(0.3))
                    .bg(of.wash)
                    .border_b_1()
                    .border_color(of.line)
                    .ui(0.5769, cx)
                    .font_weight(dress::SEMIBOLD)
                    .child(trouble)
                    .aloud_at_once()
            }))
            .child(div().flex_1().min_h_0().child(self.screen.clone()))
    }
}

/// The button with three dots that leads everywhere. It belongs at the end of every screen's bar.
pub fn everywhere(cx: &App) -> impl IntoElement + use<> {
    let here = cx.keating().shell.upgrade().map(|shell| shell.read(cx).place.screen.clone());
    let ways = cx.keating().screens.iter().map(|screen| {
        let is_here = here.as_deref() == Some(screen.path);
        let way = item(screen.name, |window, cx| crate::go(Place::at(screen.path), window, cx));
        Entry::from(way.glyph(screen.glyph).chosen(is_here))
    });
    menu("everywhere", "More", icon_button("everywhere-button", Glyph::More, "More"), ways.collect::<Vec<_>>())
}

/// The app's own keys. `secondary` is Ctrl, or Command on a Mac.
pub(crate) fn bind_keys(cx: &mut App) {
    let bind = |keys: &str, action: Box<dyn Action>, cx: &App| {
        KeyBinding::load(keys, action, None, false, None, cx).unwrap_or_else(|error| panic!("{keys}: {error}"))
    };
    let mut keys = vec![
        bind("secondary-q", Box::new(Quit), cx),
        bind("secondary-w", Box::new(CloseWindow), cx),
        bind("alt-left", Box::new(Back), cx),
        bind("secondary-=", Box::new(Larger), cx),
        bind("secondary-+", Box::new(Larger), cx),
        bind("secondary--", Box::new(Smaller), cx),
        bind("secondary-0", Box::new(UsualSize), cx),
    ];
    let screens = cx.keating().screens;
    keys.extend(screens.iter().filter_map(|screen| Some(bind(screen.keys?, Box::new(Open(screen.path.into())), cx))));
    cx.bind_keys(keys);
}

/// The window's title, content and first screen. The caller opens the window.
pub fn shell(place: Place, window: &mut Window, cx: &mut App) -> Entity<Shell> {
    cx.new(|cx| Shell::new(place, window, cx))
}
