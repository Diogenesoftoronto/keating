//! What a tutor on this computer is doing: at most one download and one piece of work at a time, and neither while
//! its files are removed.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use futures_util::future::{BoxFuture, FutureExt, Shared};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use super::download::CANCELLED;
use crate::failure::{Failure, Result, told};

#[derive(Default)]
pub struct Activity {
    state: Mutex<State>,
    idle: Notify,
}

#[derive(Default)]
pub struct State {
    /// Why the tutor cannot be used, for the learner.
    pub error: Option<Failure>,
    download: Option<Download>,
    /// Ends the work that is being done.
    work: Option<CancellationToken>,
    removing: bool,
    closed: bool,
}

impl State {
    pub fn is_downloading(&self) -> bool {
        self.download.is_some()
    }

    pub fn is_working(&self) -> bool {
        self.work.is_some()
    }

    fn check_open(&self) -> Result<()> {
        if self.removing || self.closed { Err(told("This offline tutor is just being removed.")) } else { Ok(()) }
    }
}

/// Goes on when the one who asked for it is gone, and any number can wait for its end.
#[derive(Clone)]
struct Download {
    cancel: CancellationToken,
    end: Shared<BoxFuture<'static, Result<()>>>,
}

/// Holds the tutor for one piece of work. Dropping it makes the tutor free again.
pub struct Busy<'a> {
    activity: &'a Activity,
    pub cancel: CancellationToken,
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.activity.state().work = None;
        self.activity.idle.notify_waiters();
    }
}

/// Holds the tutor while its files are removed.
pub struct Removal<'a>(&'a Activity);

impl Drop for Removal<'_> {
    fn drop(&mut self) {
        self.0.state().removing = false;
    }
}

impl Activity {
    pub fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn begin(&self) -> Result<Busy<'_>> {
        let mut state = self.state();
        state.check_open()?;
        if state.work.is_some() {
            return Err(told("Offline tutor is busy."));
        }
        let cancel = CancellationToken::new();
        state.work = Some(cancel.clone());
        Ok(Busy { activity: self, cancel })
    }

    /// Starts a download, or waits for the one that runs.
    pub async fn download<F>(self: &Arc<Self>, install: impl FnOnce(CancellationToken) -> F) -> Result<()>
    where
        F: Future<Output = Result<()>> + Send + 'static,
    {
        let end = {
            let mut state = self.state();
            state.check_open()?;
            let start = || {
                let cancel = CancellationToken::new();
                let work = tokio::spawn(self.clone().finish(cancel.clone(), install(cancel.clone())));
                let end = async move { work.await.unwrap_or_else(|error| Err(Failure::hidden(error))) };
                Download { cancel, end: end.boxed().shared() }
            };
            let end = state.download.get_or_insert_with(start).end.clone();
            state.error = None;
            end
        };
        end.await
    }

    async fn finish(
        self: Arc<Self>,
        cancel: CancellationToken,
        install: impl Future<Output = Result<()>>,
    ) -> Result<()> {
        let mut outcome = install.await;
        if outcome.is_err() && cancel.is_cancelled() {
            outcome = Err(told(CANCELLED));
        }
        let mut state = self.state();
        state.download = None;
        // Stopping a download is no problem to be shown later.
        state.error = outcome.clone().err().filter(|_| !cancel.is_cancelled());
        outcome
    }

    /// What is here already stays here.
    pub async fn cancel_download(&self) {
        let download = self.state().download.clone();
        if let Some(download) = download {
            download.cancel.cancel();
            let _ = download.end.await;
        }
    }

    pub fn begin_removal(&self) -> Result<Removal<'_>> {
        let mut state = self.state();
        state.check_open()?;
        if state.work.is_some() {
            return Err(told("This tutor is just answering. Stop the answer before you remove its download."));
        }
        state.removing = true;
        Ok(Removal(self))
    }

    /// Ends everything for good.
    pub async fn close(&self) {
        {
            let mut state = self.state();
            state.closed = true;
            if let Some(work) = &state.work {
                work.cancel();
            }
        }
        self.cancel_download().await;
        loop {
            let idle = self.idle.notified();
            if !self.state().is_working() {
                return;
            }
            idle.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        time::Duration,
    };

    use super::*;

    #[tokio::test]
    async fn does_one_thing_at_a_time() {
        let activity = Arc::new(Activity::default());
        let busy = activity.begin().unwrap();
        assert!(activity.state().is_working());
        assert!(activity.begin().is_err() && activity.begin_removal().is_err());
        drop(busy);
        let removal = activity.begin_removal().unwrap();
        assert!(activity.begin().is_err() && activity.begin_removal().is_err());
        assert!(activity.download(|_| async { Ok(()) }).await.is_err());
        drop(removal);
        assert!(activity.begin().is_ok());
    }

    #[tokio::test]
    async fn closing_waits_for_the_end() {
        let activity = Arc::new(Activity::default());
        let worker = activity.clone();
        let work = tokio::spawn(async move {
            let busy = worker.begin().unwrap();
            busy.cancel.cancelled().await;
            tokio::time::sleep(Duration::from_millis(30)).await;
        });
        while !activity.state().is_working() {
            tokio::task::yield_now().await;
        }
        activity.close().await;
        assert!(!activity.state().is_working() && activity.begin().is_err());
        work.await.unwrap();
    }

    #[tokio::test]
    async fn all_who_ask_share_one_download() {
        let activity = Arc::new(Activity::default());
        let begun = AtomicUsize::new(0);
        let download = || {
            activity.download(|_| {
                begun.fetch_add(1, Ordering::SeqCst);
                async {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    Err(told("No space."))
                }
            })
        };
        assert_eq!(tokio::join!(download(), download()), (Err(told("No space.")), Err(told("No space."))));
        assert_eq!(begun.load(Ordering::SeqCst), 1);
        assert_eq!(activity.state().error, Some(told("No space.")));

        let stopped = activity.download(|cancel| async move {
            cancel.cancelled().await;
            Err(told("whatever happened then"))
        });
        let stop = async {
            while !activity.state().is_downloading() {
                tokio::task::yield_now().await;
            }
            activity.cancel_download().await;
        };
        assert_eq!(tokio::join!(stopped, stop).0, Err(told(CANCELLED)));
        assert_eq!(activity.state().error, None);
    }
}
