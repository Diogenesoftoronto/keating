//! The tutors that run on this computer: which of them are here, and how to bring one or send it away.

use std::time::Duration;

use gpui::{App, AsyncApp, BorrowAppContext as _, Task};
use keating_contracts::model::Model;
use keating_core::{
    failure::Result,
    offline::{Offline, OfflineStatus},
};
use keating_tutor::offline;

use crate::{ActiveKeating as _, Keating, Lessons, work};

pub use keating_tutor::offline::{ID, NAME};

/// So often a download is looked at.
const STEP: Duration = Duration::from_secs(1);

/// Those that can run on this computer, with what is here of each. `None` until somebody has looked.
pub fn tutors(cx: &App) -> Option<&[(Model, OfflineStatus)]> {
    cx.keating().tutors.as_deref()
}

/// Those that can answer now.
pub(crate) fn ready(cx: &App) -> Vec<Model> {
    tutors(cx).into_iter().flatten().filter(|(_, status)| status.installed).map(|(model, _)| model.clone()).collect()
}

/// Looks at what is here, and again and again while something is downloaded.
pub fn look(cx: &mut App) {
    follow(Duration::ZERO, cx);
}

fn follow(pause: Duration, cx: &mut App) {
    let Some(offline) = cx.keating().offline.clone() else { return };
    let following = cx.spawn(async move |cx: &mut AsyncApp| {
        if !pause.is_zero() {
            cx.background_executor().timer(pause).await;
        }
        loop {
            let offline = offline.clone();
            let looking = cx.update(|cx| work(async move { offline::on_this_computer(&offline).await }, cx));
            let found = looking.await;
            let is_busy = found.iter().any(|(_, status)| status.downloading);
            cx.update(|cx| {
                let had = ready(cx);
                let is_news = tutors(cx) != Some(&found);
                if is_news {
                    cx.update_global(|keating: &mut Keating, _| keating.tutors = Some(found));
                    cx.refresh_windows();
                }
                if ready(cx) != had {
                    Lessons::find_models(cx);
                }
            });
            if !is_busy {
                return;
            }
            cx.background_executor().timer(STEP).await;
        }
    });
    cx.update_global(|keating: &mut Keating, _| keating.looking = Some(following));
}

/// Downloads a tutor, from where it stopped the last time. It goes on when nobody waits for it.
pub fn download(id: &str, cx: &mut App) -> Task<Result<()>> {
    let wish = id.to_owned();
    let downloading = act(cx, async move |offline| offline.download(&wish).await);
    // It has begun by then.
    follow(Duration::from_millis(100), cx);
    downloading
}

/// Stops a download. What is here stays.
pub fn pause(id: &str, cx: &mut App) -> Task<Result<()>> {
    let id = id.to_owned();
    act(cx, async move |offline| offline.pause(&id).await)
}

pub fn remove(id: &str, cx: &mut App) -> Task<Result<()>> {
    let id = id.to_owned();
    act(cx, async move |offline| offline.remove(&id).await)
}

fn act<F>(cx: &mut App, deed: impl FnOnce(Offline) -> F + Send + 'static) -> Task<Result<()>>
where
    F: Future<Output = Result<()>> + Send + 'static,
{
    let Some(offline) = cx.keating().offline.clone() else { return Task::ready(Ok(())) };
    let doing = work(deed(offline), cx);
    cx.spawn(async move |cx: &mut AsyncApp| {
        let result = doing.await;
        cx.update(look);
        result
    })
}
