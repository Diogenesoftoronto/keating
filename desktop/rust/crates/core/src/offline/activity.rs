//! What a model on this computer is doing: at most one download and one piece
//! of work at a time, and neither while its files are removed.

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
    pub installed: bool,
    /// Why the model cannot be used, for the learner.
    pub error: Option<Failure>,
    download: Option<Download>,
    work: Option<Work>,
    removing: bool,
    closed: bool,
}

impl State {
    pub fn is_downloading(&self) -> bool {
        self.download.is_some()
    }

    pub fn is_answering(&self) -> bool {
        self.work.as_ref().is_some_and(|work| work.question.is_none())
    }
}

/// Goes on when the one who asked for it is gone, and any number can wait for its end.
#[derive(Clone)]
struct Download {
    cancel: CancellationToken,
    end: Shared<BoxFuture<'static, Result<()>>>,
}

struct Work {
    /// The id of a question to the judge. Answers for the learner have none.
    question: Option<String>,
    cancel: CancellationToken,
}

/// Holds the model for one piece of work. Dropping it makes the model free again.
pub struct Busy<'a> {
    activity: &'a Activity,
    pub cancel: CancellationToken,
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.activity.state().work = None;
        self.activity.idle.notify_waiters();
    }
}

/// Holds the model while its files are removed.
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

    /// Nothing when the model is at work, being removed, or closed.
    pub fn begin(&self, question: Option<&str>) -> Option<Busy<'_>> {
        let mut state = self.state();
        if state.work.is_some() || state.removing || state.closed {
            return None;
        }
        let cancel = CancellationToken::new();
        state.work = Some(Work { question: question.map(str::to_owned), cancel: cancel.clone() });
        Some(Busy { activity: self, cancel })
    }

    /// Stops the answer, or the question with this id, and waits until the model is free.
    pub async fn cancel(&self, question: Option<&str>) {
        match &self.state().work {
            Some(work) if work.question.as_deref() == question => work.cancel.cancel(),
            _ => return,
        }
        self.wait().await;
    }

    async fn wait(&self) {
        loop {
            let idle = self.idle.notified();
            if self.state().work.is_none() {
                return;
            }
            idle.await;
        }
    }

    /// Starts a download, or waits for the one that runs.
    pub async fn download<F>(self: &Arc<Self>, install: impl FnOnce(CancellationToken) -> F) -> Result<()>
    where
        F: Future<Output = Result<()>> + Send + 'static,
    {
        let end = {
            let mut state = self.state();
            if state.closed || state.removing {
                return Err(told("Offline tutor is stopping."));
            }
            let start = || {
                let cancel = CancellationToken::new();
                let work = tokio::spawn(self.clone().finish(cancel.clone(), install(cancel.clone())));
                let end = async move { work.await.unwrap_or_else(|error| Err(Failure::hidden(error))) };
                Download { cancel, end: end.boxed().shared() }
            };
            state.download.get_or_insert_with(start).end.clone()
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

    pub async fn cancel_download(&self) {
        let download = self.state().download.clone();
        if let Some(download) = download {
            download.cancel.cancel();
            let _ = download.end.await;
        }
    }

    pub fn begin_removal(&self) -> Result<Removal<'_>> {
        let mut state = self.state();
        if state.removing {
            return Err(told("Model removal is already in progress."));
        }
        if state.work.is_some() || state.closed {
            return Err(told("Stop offline inference before removing its model."));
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
                work.cancel.cancel();
            }
        }
        self.cancel_download().await;
        self.wait().await;
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn does_one_thing_at_a_time() {
        let activity = Arc::new(Activity::default());
        let busy = activity.begin(None).unwrap();
        assert!(activity.state().is_answering());
        assert!(activity.begin(Some("a")).is_none());
        assert!(activity.begin_removal().is_err());
        drop(busy);
        let scoring = activity.begin(Some("a")).unwrap();
        assert!(!activity.state().is_answering());
        activity.cancel(Some("b")).await;
        activity.cancel(None).await;
        assert!(!scoring.cancel.is_cancelled(), "only the question with this id is cancelled");
        drop(scoring);
        let removal = activity.begin_removal().unwrap();
        assert!(activity.begin(None).is_none() && activity.begin_removal().is_err());
        assert!(activity.download(|_| async { Ok(()) }).await.is_err());
        drop(removal);
        assert!(activity.begin(None).is_some());
    }

    #[tokio::test]
    async fn cancelling_waits_for_the_end() {
        let activity = Arc::new(Activity::default());
        let worker = activity.clone();
        let work = tokio::spawn(async move {
            let busy = worker.begin(None).unwrap();
            busy.cancel.cancelled().await;
            tokio::time::sleep(Duration::from_millis(30)).await;
        });
        while !activity.state().is_answering() {
            tokio::task::yield_now().await;
        }
        activity.cancel(None).await;
        assert!(activity.begin(None).is_some());
        work.await.unwrap();
        activity.close().await;
        assert!(activity.begin(None).is_none());
    }

    #[tokio::test]
    async fn all_who_ask_share_one_download() {
        let activity = Arc::new(Activity::default());
        let begun = std::sync::atomic::AtomicUsize::new(0);
        let download = || {
            activity.download(|_| {
                begun.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                async {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    Err(told("No space."))
                }
            })
        };
        assert_eq!(tokio::join!(download(), download()), (Err(told("No space.")), Err(told("No space."))));
        assert_eq!(begun.load(std::sync::atomic::Ordering::SeqCst), 1);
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
