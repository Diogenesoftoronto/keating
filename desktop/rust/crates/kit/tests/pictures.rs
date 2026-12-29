//! Draws the trial without a window and writes the picture to a file.

#[path = "../examples/trial/view.rs"]
mod view;

use std::{sync::Arc, time::Instant};

use keating_kit::{Choices, Scheme, gpui::{self, test::TestWindowExt as _, *}};

fn ready<T: 'static>(task: Task<T>) -> T {
    let mut task = std::pin::pin!(task);
    match task.as_mut().poll(&mut std::task::Context::from_waker(std::task::Waker::noop())) {
        std::task::Poll::Ready(output) => output,
        std::task::Poll::Pending => panic!("the window has not opened"),
    }
}

fn main() {
    let folder = std::env::var("KEATING_PICTURES").unwrap_or_else(|_| "/tmp".into());
    for (name, scheme) in [("light", Scheme::Light), ("dark", Scheme::Dark), ("midnight", Scheme::Midnight), ("phosphor", Scheme::Phosphor)] {
        let started = Instant::now();
        let mut cx = HeadlessAppContext::with_platform(
            gpui::platform::current_platform(true).text_system(),
            Arc::new(gpui::assets::Assets),
            gpui::platform::current_headless_renderer,
        );
        cx.update(|cx| keating_kit::init(Choices { scheme, ..Default::default() }, cx));
        let opening = cx.update(|cx| {
            let bounds = Bounds { origin: Default::default(), size: size(px(1000.0), px(1400.0)) };
            let options = WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                focus: false,
                show: false,
                ..Default::default()
            };
            gpui::open_window(options, cx, |window, cx| cx.new(|cx| view::Trial::new(window, cx)))
        });
        cx.run_until_parked();
        let (handle, _) = ready(opening).unwrap();
        cx.update_window(handle, |_, window, cx| window.render_frame(cx)).unwrap();
        let picture = cx.capture_screenshot(handle).expect("the offscreen renderer works");
        let path = format!("{folder}/trial-{name}.png");
        picture.save(&path).unwrap();
        println!("{path}: {:?}", started.elapsed());
    }
}
