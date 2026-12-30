//! Print dots and the drawing grid: the few textures of Keating's paper.

use std::{borrow::Cow, fmt::Write as _};

use gpui::{App, Bounds, Hsla, IntoElement, Pixels, Styled as _, Svg, Window, canvas, fill, point, px, size, svg};

use crate::ActiveLook as _;

/// A disc of print dots that opens behind a quiet button. It fills its parent and stands out a little.
pub(crate) fn bloom(colour: Hsla) -> Svg {
    svg().absolute().inset(px(-4.0)).path("pattern/bloom").text_color(colour)
}

/// The lines of the paper that the icons were drawn on, 10 pixels apart. It fills its parent; lay it
/// behind a preview or a drop zone.
pub fn grid(cx: &App) -> impl IntoElement {
    let colour = cx.colours().line_soft;
    let paint = move |bounds: Bounds<Pixels>, (), window: &mut Window, _: &mut App| {
        let step = px(10.0);
        let mut offset = px(0.0);
        while offset < bounds.size.width.max(bounds.size.height) {
            if offset < bounds.size.width {
                let line = Bounds::new(bounds.origin + point(offset, px(0.0)), size(px(1.0), bounds.size.height));
                window.paint_quad(fill(line, colour));
            }
            if offset < bounds.size.height {
                let line = Bounds::new(bounds.origin + point(px(0.0), offset), size(bounds.size.width, px(1.0)));
                window.paint_quad(fill(line, colour));
            }
            offset += step;
        }
    };
    canvas(|_, _, _| (), paint).absolute().inset_0().size_full()
}

pub(crate) fn load(path: &str) -> Option<Cow<'static, [u8]>> {
    (path == "pattern/bloom").then(|| {
        let (dots, middle) = (9_i32, 16.0_f32);
        let mut picture = String::from(r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="#000">"##);
        for (row, column) in (-dots..=dots).flat_map(|row| (-dots..=dots).map(move |column| (row, column))) {
            let (x, y) = (column as f32 * 3.5, row as f32 * 3.5);
            // Full in the middle third, gone at the edge.
            let strength = ((1.0 - x.hypot(y) / middle) / 0.7).clamp(0.0, 1.0);
            if strength > 0.0 {
                let _ = write!(
                    picture,
                    r#"<circle cx="{}" cy="{}" r="0.75" opacity="{:.2}"/>"#,
                    middle + x,
                    middle + y,
                    strength
                );
            }
        }
        picture.push_str("</svg>");
        Cow::Owned(picture.into_bytes())
    })
}
