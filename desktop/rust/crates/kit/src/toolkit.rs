//! Gives the widgets of the toolkit Keating's look, so that one that is used as
//! it comes still belongs to the app.

use std::sync::Arc;

use gpui::{
    App,
    base::{ReduceMotionPreference, set_reduce_motion_preference},
    component::{Theme, ThemeMode, highlighter::HighlightTheme},
    px,
};
use serde_json::json;

use crate::look::{Choices, Look, rem};

/// Program text, in the colours of the web app's code reader.
fn code_colours(look: &Look) -> HighlightTheme {
    let [comment, string, number, keyword, function, kind, property, tag] = if look.is_dark() {
        ["#86a593", "#e8b877", "#f0a07c", "#4be388", "#8fbcff", "#cfa8ff", "#c9dccf", "#ff9db0"]
    } else {
        ["#5a6855", "#85450a", "#9c3812", "#14743c", "#1f4fb8", "#6b3fa0", "#37506b", "#a1264d"]
    };
    let quiet = if look.is_dark() { "#9dbfa8" } else { "#4a5247" };
    let colour = |colour| json!({ "color": colour });
    let remark = json!({ "color": comment, "font_style": "italic" });
    serde_json::from_value(json!({
        "name": "Keating",
        "appearance": if look.is_dark() { "dark" } else { "light" },
        "style": { "syntax": {
            "comment": remark, "comment_doc": remark,
            "string": colour(string), "string.escape": colour(number), "string.regex": colour(string),
            "number": colour(number), "boolean": colour(number), "constant": colour(number),
            "keyword": { "color": keyword, "font_weight": 600 }, "preproc": colour(keyword),
            "function": colour(function), "constructor": colour(kind), "type": colour(kind), "enum": colour(kind),
            "property": colour(property), "attribute": colour(property), "tag": colour(tag),
            "operator": colour(quiet), "punctuation": colour(quiet), "punctuation.bracket": colour(quiet),
            "punctuation.delimiter": colour(quiet), "punctuation.special": colour(quiet),
        } },
    }))
    .expect("the toolkit knows these names")
}

/// Changes the look of every window at once.
pub fn set_look(choices: Choices, cx: &mut App) {
    let look = Look::new(choices);
    let code = Arc::new(code_colours(&look));
    let motion = if choices.reduce_motion { ReduceMotionPreference::Reduce } else { ReduceMotionPreference::System };
    set_reduce_motion_preference(motion, cx);
    Theme::change(if look.is_dark() { ThemeMode::Dark } else { ThemeMode::Light }, None, cx);
    Theme::update(cx, |theme| {
        let of = look.colours;
        theme.highlight_theme = code;
        theme.font_family = look.fonts.ui.clone();
        theme.mono_font_family = look.fonts.code.clone();
        theme.font_size = look.text_size();
        theme.mono_font_size = px(14.0 * look.scale());
        theme.radius = rem(0.1923).to_pixels(look.text_size());
        theme.radius_lg = rem(0.2404).to_pixels(look.text_size());
        let colours = &mut theme.colors;
        (colours.background, colours.foreground) = (of.paper, of.ink);
        (colours.muted, colours.muted_foreground) = (of.paper_deep, of.ink_soft);
        (colours.accent, colours.accent_foreground) = (of.wash, of.ink);
        (colours.popover, colours.popover_foreground) = (of.card, of.ink);
        (colours.primary, colours.primary_hover, colours.primary_active) = (of.ink, of.ink, of.ink);
        colours.primary_foreground = of.paper;
        (colours.button_primary, colours.button_primary_hover, colours.button_primary_active) =
            (of.ink, of.ink, of.ink);
        colours.button_primary_foreground = of.paper;
        (colours.secondary, colours.secondary_hover, colours.secondary_active) = (of.card, of.wash, of.wash);
        colours.secondary_foreground = of.ink;
        (colours.border, colours.input) = (of.line, of.line_strong);
        (colours.ring, colours.caret) = (of.green_deep, of.ink);
        colours.selection = of.green.opacity(0.28);
        (colours.link, colours.link_hover, colours.link_active) = (of.green_deep, of.green_deep, of.green_deep);
        (colours.success, colours.success_foreground) = (of.accent, of.on_accent);
        colours.warning = of.amber;
        (colours.danger, colours.danger_foreground) = (of.red, of.paper);
        (colours.chart_1, colours.chart_2, colours.chart_3) = (of.series[0], of.series[1], of.series[2]);
        (colours.list, colours.list_even, colours.list_hover) = (of.paper, of.paper, of.wash);
        (colours.list_active, colours.list_active_border) = (of.wash, of.green_deep);
        (colours.table, colours.table_even, colours.table_head) = (of.card, of.card, of.paper_deep);
        (colours.table_head_foreground, colours.table_row_border) = (of.ink_soft, of.line_soft);
        (colours.progress_bar, colours.slider_bar) = (of.green_deep, of.green_deep);
        colours.slider_thumb = of.green_deep;
        colours.scrollbar = of.paper.opacity(0.0);
        (colours.scrollbar_thumb, colours.scrollbar_thumb_hover) = (of.ink_faint.opacity(0.45), of.ink_faint);
        colours.skeleton = of.paper_deep;
        colours.overlay = gpui::black().opacity(0.46);
    });
    cx.set_global(look);
    cx.refresh_windows();
}
