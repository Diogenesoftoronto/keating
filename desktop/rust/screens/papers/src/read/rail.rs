//! The sections with what was done about them, beside the text.

use gpui::{Context, IntoElement, Role, Window, base, div, prelude::*, px, relative};
use keating_contracts::paper::Mark;
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, dress::SEMIBOLD, icon_button, item, menu, named, rem, tip::Tip as _,
};

use super::Read;

impl Read {
    /// With their names, or as a row of signs when there is little room.
    pub(super) fn rail(&self, is_wide: bool, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let desk = self.desk.read(cx);
        let progress = desk.progress();
        let now = self.at.1;
        let count = self.paper.sections.len();
        let marks: Vec<_> = self
            .paper
            .sections
            .iter()
            .map(|section| {
                let mark = if section.back { Mark::Unstarted } else { progress.mark(&section.id) };
                let state = match mark {
                    _ if section.back => "references",
                    Mark::Unstarted if progress.has_read(&section.id) => "read to the end",
                    mark => mark.words().1,
                };
                (mark, state)
            })
            .collect();
        let rows: Vec<_> = self
            .paper
            .sections
            .clone()
            .into_iter()
            .zip(marks)
            .enumerate()
            .map(|(at, (section, (mark, state)))| {
                let is_here = at == now;
                let label = format!("{}, page {}, {state}", section.name, section.page);
                let sign = div()
                    .flex_none()
                    .size(px(16.0))
                    .mt(px(1.0))
                    .flex()
                    .items_center()
                    .justify_center()
                    .font_family(cx.look().fonts.mono.clone())
                    .text_size(px(15.0))
                    .line_height(relative(1.0))
                    .when(mark == Mark::Told, |this| {
                        this.border_1().border_dashed().border_color(of.ink).rounded(px(2.0))
                    })
                    .when(mark == Mark::Checked, |this| this.text_color(of.green_deep))
                    .child(if section.back { "§" } else { mark.words().0 });
                let title = is_wide.then(|| {
                    div().flex_1().min_w_0().child(section.name.clone()).child(
                        div()
                            .font_weight(gpui::FontWeight::NORMAL)
                            .mono(0.5048, cx)
                            .text_color(of.ink_faint)
                            .child(format!("{state} · p. {}", section.page)),
                    )
                });
                let open = cx.listener(move |read, _, window, cx| read.go_to_section(at, window, cx));
                let row = base::Button::new(("section", at))
                    .accessibility_label(label.clone())
                    .role(Role::Link)
                    .flex_1()
                    .min_w_0()
                    .items_start()
                    .map(|this| if is_wide { this.justify_start() } else { this.justify_center() })
                    .gap(rem(0.35))
                    .p(rem(0.24))
                    .rounded(rem(0.1923))
                    .text_left()
                    .line_height(relative(1.3))
                    .when(is_here, |this| this.bg(of.wash).font_weight(SEMIBOLD))
                    .hover(|style| style.bg(of.wash.opacity(0.6)))
                    .focus_visible(|style| style.inner_focus_line(of.green_deep))
                    .on_click(open)
                    .child(sign)
                    .children(title);
                let row = if is_wide { row } else { row.tip(label) };
                // The last section has nothing after it that could be read instead.
                let can_skip = is_wide && !section.back && at + 1 < count && mark != Mark::Skipped;
                let more = can_skip.then(|| {
                    let view = cx.weak_entity();
                    let id = section.id.clone();
                    let skip = item("Not for me", move |_: &mut Window, cx: &mut gpui::App| {
                        view.update(cx, |read, cx| {
                            read.desk
                                .update(cx, |desk, cx| desk.change(|known| known.set_mark(&id, Mark::Skipped), cx));
                        })
                        .ok();
                    });
                    let label = format!("Actions for {}", section.name);
                    let trigger = icon_button(("section-more", at), Glyph::More, label.clone()).small();
                    // Never quite hidden, for those who come to it with the keyboard.
                    div().flex_none().opacity(0.4).group_hover("section", |style| style.opacity(1.0)).child(menu(
                        format!("section-menu-{at}"),
                        label,
                        trigger,
                        [skip.into()],
                    ))
                });
                div().group("section").flex().items_start().min_h(px(28.0)).child(row).children(more)
            })
            .collect();
        named("contents", Role::Navigation, "Paper sections")
            .id("contents")
            .flex_none()
            .h_full()
            .w(if is_wide { rem(11.5) } else { rem(1.95) })
            .overflow_y_scroll()
            .border_r_1()
            .border_color(of.line)
            .bg(of.paper)
            .ui(0.5769, cx)
            .px(rem(0.2))
            .pt(rem(0.4))
            .pb(rem(2.0))
            .flex()
            .flex_col()
            .gap(rem(0.1))
            .children(rows)
    }
}
