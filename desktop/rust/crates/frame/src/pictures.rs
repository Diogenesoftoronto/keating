//! Pictures from the web, which are loaded when the learner asks for them, and the sites from which they always are.

use gpui::{App, AppContext as _, SharedString, Task, TaskExt as _};
use keating_core::picture;
use keating_kit::picture::{Pictures, set_pictures};

use crate::{ActiveKeating as _, Saved, work};

const SITES: &str = "keating:picture-sites";

struct Web;

impl Pictures for Web {
    fn site(&self, address: &str) -> Option<String> {
        picture::site(address)
    }

    fn fetch(&self, address: &str, cx: &mut App) -> Task<Result<Vec<u8>, SharedString>> {
        let address = address.to_owned();
        let fetching = work(async move { picture::fetch(&address).await }, cx);
        let general = "The site did not send it.";
        cx.background_spawn(async move { fetching.await.map_err(|failure| failure.for_learner(general).into()) })
    }

    fn is_welcome(&self, site: &str, cx: &App) -> bool {
        sites(cx).iter().any(|known| known == site)
    }

    fn welcome(&self, site: &str, cx: &mut App) {
        let mut all = sites(cx);
        all.push(site.to_owned());
        keep(&all, cx).detach_and_log_err(cx);
    }
}

pub(crate) fn init(cx: &mut App) {
    set_pictures(Web, cx);
}

/// The sites whose pictures the learner always wants to see.
pub fn sites(cx: &App) -> Vec<String> {
    cx.keating().store.settings().get(SITES).unwrap_or_default()
}

/// Asks again before a picture of this site is loaded.
pub fn forget(site: &str, cx: &App) -> Task<Saved> {
    keep(&sites(cx).into_iter().filter(|known| known != site).collect::<Vec<_>>(), cx)
}

fn keep(sites: &[String], cx: &App) -> Task<Saved> {
    work(cx.keating().store.settings().set(SITES, &sites), cx)
}
