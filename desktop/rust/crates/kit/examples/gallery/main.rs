//! Opens the kit's gallery: `cargo run -p keating-kit --features driver --example gallery`.

mod view;

use keating_kit::{
    Assets, Choices,
    gpui::{self, *},
};

fn main() {
    gpui::application().with_assets(Assets).run(|cx| {
        keating_kit::init(Choices::default(), cx);
        cx.on_window_closed(|cx, _| cx.quit()).detach();
        gpui::open_window(WindowOptions::default(), cx, |window, cx| cx.new(|cx| view::Gallery::new(window, cx)))
            .detach_and_log_err(cx);
    });
}
