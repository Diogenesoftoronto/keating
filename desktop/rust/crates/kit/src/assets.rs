//! Pictures that are drawn from text: Keating's icons and patterns, and the
//! toolkit's own icons for widgets that are used as they come.

use std::borrow::Cow;

use gpui::{AssetSource, Result, SharedString};

pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        match crate::glyph::load(path).or_else(|| crate::pattern::load(path)) {
            Some(picture) => Ok(Some(picture)),
            None => gpui::assets::Assets.load(path),
        }
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        gpui::assets::Assets.list(path)
    }
}
