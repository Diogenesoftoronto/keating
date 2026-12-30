//! Work that waits for the disk or the network runs on Tokio. Its result comes
//! back to the window.

use std::{
    pin::Pin,
    task::{Context, Poll},
};

use gpui::{App, Task};
use tokio::task::JoinHandle;

use crate::ActiveKeating as _;

/// Runs the work on Tokio. Dropping the task stops the work.
///
/// ```ignore
/// let key = cx.keating().store.clone();
/// let saving = work(async move { store.keys().set("openai", &key).await }, cx);
/// cx.spawn(async move |this, cx| {
///     let saved = saving.await;
///     this.update(cx, |this, cx| this.saved(saved, cx))
/// })
/// .detach_and_log_err(cx);
/// ```
pub fn work<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static, cx: &App) -> Task<T> {
    let running = Running(cx.keating().runtime.spawn(work));
    cx.background_executor().spawn(running)
}

/// The same for work that ends whether or not anybody still waits for it, such as what a learner did a moment ago.
pub fn work_to_the_end<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static, cx: &App) -> Task<T> {
    let working = cx.keating().runtime.spawn(work);
    cx.background_executor().spawn(async move {
        match working.await {
            Ok(result) => result,
            Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
            Err(_) => std::future::pending().await,
        }
    })
}

struct Running<T>(JoinHandle<T>);

impl<T> Future for Running<T> {
    type Output = T;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        match Pin::new(&mut self.0).poll(cx) {
            Poll::Ready(Ok(result)) => Poll::Ready(result),
            Poll::Ready(Err(error)) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
            // The app is closing, and nobody waits any more.
            Poll::Ready(Err(_)) | Poll::Pending => Poll::Pending,
        }
    }
}

impl<T> Drop for Running<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}
