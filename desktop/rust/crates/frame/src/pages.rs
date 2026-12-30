//! Pages that the tutor wrote in HTML. The app draws no HTML: the learner's own browser shows them.

use std::path::PathBuf;

use gpui::{App, Task};
use keating_contracts::page::{Looks, Page};
use keating_core::{
    failure::{Failure, Result},
    pages::Document,
};
use keating_kit::ActiveLook as _;

use crate::{ActiveKeating as _, browse::visit, files::choose_new_file, work};

/// Shows it in the learner's browser, at an address that is for this browser alone.
pub fn open(page: &Page, cx: &mut App) -> Task<Result<()>> {
    let ((html, policy), pages) = (page.document(looks(cx)), cx.keating().pages.clone());
    let opening = work(async move { pages.show(Document { html, policy }).await }, cx);
    cx.spawn(async move |cx| {
        let address = opening.await?;
        cx.update(|cx| visit(&address, cx));
        Ok(())
    })
}

/// Keeps it as a file, which the learner can open without Keating. Nothing comes back when they thought better of it.
pub fn save(page: &Page, cx: &mut App) -> Task<Result<Option<PathBuf>>> {
    let ((html, _), choosing) = (page.document(looks(cx)), choose_new_file(&page.file_name(), cx));
    cx.spawn(async move |cx| {
        let Some(place) = choosing.await? else { return Ok(None) };
        let to = place.clone();
        let writing = cx.update(|cx| work(async move { tokio::fs::write(to, html).await }, cx));
        writing.await.map_err(|error| Failure::file(&error))?;
        Ok(Some(place))
    })
}

fn looks(cx: &App) -> Looks {
    Looks { is_dark: cx.look().is_dark(), is_still: cx.reduce_motion() }
}
