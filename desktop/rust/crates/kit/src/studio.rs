//! Draws views without a window, presses their buttons and takes their picture.
//! For tests only: it exists with the feature `driver`.
//!
//! ```ignore
//! #[test]
//! fn a_learner_can_open_the_menu() {
//!     let mut studio = Studio::new();
//!     let page = studio.open(size(px(900.0), px(700.0)), |window, cx| cx.new(|cx| Page::new(window, cx)));
//!     studio.click(&page, "More");
//!     studio.photograph(&page, "page-menu");
//! }
//! ```

use std::{
    path::PathBuf,
    sync::Arc,
    task::{Context, Poll, Waker},
    time::Duration,
};

use gpui::{
    AnyWindowHandle, App, Bounds, Entity, HeadlessAppContext, InputEvent as _, MouseButton, Pixels, Render,
    ScrollDelta, ScrollEvent, Size, Task, Window, WindowBounds, WindowOptions, point, px,
    test::{ElementSnapshot, TestEventExt as _, TestQueryExt as _, TestWindowExt as _},
};

use crate::{Assets, Choices, Scheme, set_look};

pub struct Studio {
    pub cx: HeadlessAppContext,
}

/// A view on the stage. Clone it freely; it is only a handle.
pub struct Stage<V> {
    window: AnyWindowHandle,
    pub view: Entity<V>,
}

impl Default for Studio {
    fn default() -> Self {
        Self::new()
    }
}

impl Studio {
    pub fn new() -> Self {
        let mut cx = HeadlessAppContext::with_platform(
            gpui::platform::current_platform(true).text_system(),
            Arc::new(Assets),
            gpui::platform::current_headless_renderer,
        );
        cx.update(|cx| {
            // A picture must not depend on the moment it is taken.
            crate::init(Choices { reduce_motion: true, ..Choices::default() }, cx);
        });
        Self { cx }
    }

    pub fn open<V: Render>(
        &mut self,
        size: Size<Pixels>,
        build: impl FnOnce(&mut Window, &mut App) -> Entity<V> + 'static,
    ) -> Stage<V> {
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds { origin: Default::default(), size })),
            focus: false,
            show: false,
            ..Default::default()
        };
        let opening = self.cx.update(|cx| gpui::open_window(options, cx, build));
        self.cx.run_until_parked();
        let (window, view) = finished(opening).expect("the window opens");
        let stage = Stage { window, view };
        self.act(&stage, |_, _| ());
        stage
    }

    /// Does something in the window, as the learner would, and draws what came of it. The things to do are in
    /// `gpui::test::{TestWindowExt, TestQueryExt, TestEventExt}`: `click`, `press`, `input`, `find_by_label` …
    pub fn act<V, R>(&mut self, stage: &Stage<V>, act: impl FnOnce(&mut Window, &mut App) -> R) -> R {
        let result = self.cx.update_window(stage.window, |_, window, cx| act(window, cx)).expect("the window is open");
        self.settle(stage);
        result
    }

    /// Closes the window, with everything that is only shown there.
    pub fn close<V>(&mut self, stage: Stage<V>) {
        let Stage { window, view } = stage;
        // The window is the last to have the view, as in the app. Else the view stays until something else happens.
        drop(view);
        self.cx.update_window(window, |_, window, _| window.remove_window()).expect("the window is open");
        self.cx.run_until_parked();
    }

    /// Whether something with this name is on the page, as a screen reader would find it.
    pub fn has<V>(&mut self, stage: &Stage<V>, name: &str) -> bool {
        self.act(stage, |window, _| !window.find_all_by_label(name).is_empty())
    }

    /// Everything on the page that has a name, from top to bottom, with its role.
    pub fn names<V>(&mut self, stage: &Stage<V>) -> Vec<String> {
        let name = |element: ElementSnapshot| {
            let role = element.role().map(|role| format!("{role:?}")).unwrap_or_default();
            Some(format!("{role} “{}”", element.label()?))
        };
        self.act(stage, |window, _| window.elements().into_iter().filter_map(name).collect())
    }

    /// Presses the button, the choice or the field with this name.
    #[track_caller]
    pub fn click<V>(&mut self, stage: &Stage<V>, name: &str) {
        self.act(stage, |window, cx| {
            let place = window.find_by_label(name).bounds().center();
            window.pointer_move(place, None, cx);
            window.pointer_down(place, MouseButton::Left, cx);
            window.pointer_up(place, MouseButton::Left, cx);
        });
    }

    /// Turns the wheel over the last thing with this name: down by so much, or up when it is less than nothing.
    #[track_caller]
    pub fn scroll<V>(&mut self, stage: &Stage<V>, name: &str, down: Pixels) {
        self.act(stage, |window, cx| {
            let position = window.find_all_by_label(name).last().expect("it is on the page").bounds().center();
            let delta = ScrollDelta::Pixels(point(px(0.0), -down));
            window.dispatch_event(ScrollEvent { position, delta, ..Default::default() }.to_platform_input(), cx);
        });
    }

    /// Types into whatever has the keyboard.
    pub fn write<V>(&mut self, stage: &Stage<V>, text: &str) {
        self.act(stage, |window, cx| window.input(text, cx));
    }

    pub fn press<V>(&mut self, stage: &Stage<V>, key: &str) {
        self.act(stage, |window, cx| window.press(key, cx));
    }

    /// Lets tasks and timers go on for this long.
    pub fn wait<V>(&mut self, stage: &Stage<V>, time: Duration) {
        self.cx.background_executor().advance_clock(time);
        self.settle(stage);
    }

    fn settle<V>(&mut self, stage: &Stage<V>) {
        // What was set in motion may ask for another frame, and that frame may set something in motion.
        for _ in 0..3 {
            self.cx.run_until_parked();
            self.cx.update_window(stage.window, |_, window, cx| window.render_frame(cx)).expect("the window is open");
        }
    }

    /// Changes what the learner asked for: colours, contrast, text size. Motion stays off.
    pub fn choose<V>(&mut self, stage: &Stage<V>, choices: Choices) {
        self.act(stage, |_, cx| set_look(Choices { reduce_motion: true, ..choices }, cx));
    }

    /// Writes `<name>.png` to `$KEATING_PICTURES`, or to the system's temporary folder, and says where.
    pub fn photograph<V>(&mut self, stage: &Stage<V>, name: &str) -> PathBuf {
        let folder = std::env::var_os("KEATING_PICTURES").map_or_else(std::env::temp_dir, PathBuf::from);
        let path = folder.join(format!("{name}.png"));
        let picture = self.cx.capture_screenshot(stage.window).expect("the offscreen renderer works");
        picture.save(&path).expect("the picture can be written");
        println!("{}", path.display());
        path
    }

    /// The same in light and in dark colours: `<name>-light.png` and `<name>-dark.png`.
    pub fn photograph_both<V>(&mut self, stage: &Stage<V>, name: &str) {
        for (word, scheme) in [("light", Scheme::Light), ("dark", Scheme::Dark)] {
            self.choose(stage, Choices { scheme, ..Choices::default() });
            self.photograph(stage, &format!("{name}-{word}"));
        }
    }
}

fn finished<T: 'static>(task: Task<T>) -> T {
    let mut task = std::pin::pin!(task);
    match task.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
        Poll::Ready(output) => output,
        Poll::Pending => panic!("the task has not finished"),
    }
}
