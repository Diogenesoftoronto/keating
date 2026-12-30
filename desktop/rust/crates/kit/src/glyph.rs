//! Icons. Each is drawn in the colour of the text around it; its accent lights
//! up when the control it belongs to is pointed at or chosen.

use std::borrow::Cow;

use gpui::{
    App, ElementId, IntoElement, ParentElement as _, RenderOnce, SharedString, StatefulInteractiveElement as _,
    Styled as _, TestSupportExt as _, Window, div, prelude::*, rems, svg,
};

use crate::ActiveLook as _;

#[rustfmt::skip]
mod drawings;

pub use drawings::{ALL, Glyph};

/// The group that a control opens for its icons: pointing at it lights them.
pub const HOST: &str = "glyph-host";

impl Glyph {
    pub fn name(self) -> &'static str {
        drawings::DRAWINGS[self as usize].0
    }

    /// The icon with this name in the web app, for names that arrive as data.
    pub fn named(name: &str) -> Option<Self> {
        ALL.into_iter().find(|glyph| glyph.name() == name)
    }
}

/// An icon on the page. `icon(Glyph::Send)`.
#[derive(IntoElement)]
pub struct Icon {
    glyph: Glyph,
    size: f32,
    is_lit: bool,
    is_inverse: bool,
    label: Option<SharedString>,
}

pub fn icon(glyph: Glyph) -> Icon {
    Icon { glyph, size: 15.0, is_lit: false, is_inverse: false, label: None }
}

impl Icon {
    /// The size in pixels at the usual text size; 15 unless said otherwise.
    pub fn size(mut self, size: f32) -> Self {
        self.size = size;
        self
    }

    /// Lights the accent without waiting for the pointer.
    pub fn lit(mut self, is_lit: bool) -> Self {
        self.is_lit = is_lit;
        self
    }

    /// For an icon on a dark control, whose accent needs the brighter green.
    pub fn inverse(mut self, is_inverse: bool) -> Self {
        self.is_inverse = is_inverse;
        self
    }

    /// Names an icon that stands alone. Inside a control with a name, leave it out.
    pub fn label(mut self, label: impl Into<SharedString>) -> Self {
        self.label = Some(label.into());
        self
    }
}

impl RenderOnce for Icon {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let colours = cx.colours();
        let ink = window.text_style().color;
        let accent = if self.is_inverse { colours.phosphor } else { colours.green_deep };
        let layer = |part: &str| svg().absolute().inset_0().size_full().path(path(self.glyph, part, self.size));
        let picture =
            div().relative().flex_none().size(rems(self.size / 16.0)).child(layer("ink").text_color(ink)).child(
                layer("accent")
                    .text_color(if self.is_lit { accent } else { ink })
                    .group_hover(HOST, |style| style.text_color(accent)),
            );
        match self.label {
            Some(label) => picture
                .id(ElementId::Name(format!("icon {label}").into()))
                .test_support()
                .role(gpui::Role::Image)
                .aria_label(label)
                .into_any_element(),
            None => picture.into_any_element(),
        }
    }
}

fn path(glyph: Glyph, part: &str, size: f32) -> SharedString {
    let stroke = match size {
        ..=13.0 => "2.1",
        ..=16.0 => "1.9",
        ..32.0 => "1.8",
        _ => "1.7",
    };
    format!("glyph/{}/{part}/{stroke}", glyph.name()).into()
}

/// The picture behind a path of [`path`].
pub(crate) fn load(path: &str) -> Option<Cow<'static, [u8]>> {
    let mut parts = path.strip_prefix("glyph/")?.split('/');
    let (name, part, stroke) = (parts.next()?, parts.next()?, parts.next()?);
    let (_, ink, accent) = drawings::DRAWINGS.iter().find(|(candidate, ..)| *candidate == name)?;
    let shapes = if part == "accent" { accent } else { ink };
    let picture = format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="{stroke}">{shapes}</svg>"##
    );
    Some(Cow::Owned(picture.into_bytes()))
}
