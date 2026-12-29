mod view;

use keating_kit::{Choices, Scheme, gpui::{self, *}};

fn main() {
    gpui::application().with_assets(gpui::assets::Assets).run(|cx| {
        let scheme = if std::env::args().any(|word| word == "dark") { Scheme::Dark } else { Scheme::Light };
        keating_kit::init(Choices { scheme, ..Default::default() }, cx);
        cx.on_window_closed(|cx, _| cx.quit()).detach();
        gpui::open_window(WindowOptions::default(), cx, |window, cx| cx.new(|cx| view::Trial::new(window, cx)))
            .detach_and_log_err(cx);
    });
}
