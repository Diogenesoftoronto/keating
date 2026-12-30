//! The program that reads codebases, as a process of its own (`desktop/contract/reader`). It starts when a learner
//! first looks at a codebase, and one is enough for the whole app. It ends with the app, because its input does.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicU64, Ordering},
    },
};

use gpui::{App, AsyncApp, Global, Task};
use keating_core::{
    failure::{Failure, Result},
    host::{Host, Refusal},
};
use keating_frame::{ActiveKeating as _, work};
use keating_store::codebases;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json, value::RawValue};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::data::{Outcome, Stage, Trouble};

/// A handle that can be cloned.
#[derive(Clone)]
pub struct Reader(Arc<Inner>);

struct Inner {
    plan: codebases::Reader,
    /// The views that this app has. What leads to another one is left out of the pages.
    views: Vec<&'static str>,
    /// The one that runs. It is started by whoever asks first, while the others wait.
    host: tokio::sync::Mutex<Option<Arc<Host>>>,
    /// The same one, for a job that is given up.
    running: Mutex<Option<Arc<Host>>>,
    /// Who hears how far a job is.
    jobs: Mutex<HashMap<String, UnboundedSender<Stage>>>,
    next: AtomicU64,
}

struct Running(Reader);

impl Global for Running {}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Reader {
    /// The reader of this app. Nothing is started before it is asked.
    pub fn of(cx: &mut App) -> Self {
        if let Some(Running(reader)) = cx.try_global::<Running>() {
            return reader.clone();
        }
        let plan = cx.keating().store.codebases().reader().clone();
        let views = crate::views().into_iter().map(|view| view.path).collect();
        let reader = Self(Arc::new(Inner {
            plan,
            views,
            host: tokio::sync::Mutex::default(),
            running: Mutex::default(),
            jobs: Mutex::default(),
            next: AtomicU64::new(1),
        }));
        cx.set_global(Running(reader.clone()));
        reader
    }

    async fn host(&self) -> Result<Arc<Host>> {
        let mut host = self.0.host.lock().await;
        if let Some(host) = &*host
            && !host.has_ended()
        {
            return Ok(host.clone());
        }
        let hearing = Arc::downgrade(&self.0);
        let started = Host::start(&self.0.plan.settings(), move |event, payload| {
            if event == "code.progress"
                && let Some(reader) = hearing.upgrade()
            {
                reader.hear(payload);
            }
        })
        .await?;
        let plan = &self.0.plan;
        let begin = json!({ "directory": plan.copies, "ready": plan.ready, "views": self.0.views });
        started.call("code.begin", &begin.to_string()).await?;
        let started = Arc::new(started);
        *lock(&self.0.running) = Some(started.clone());
        Ok(host.insert(started).clone())
    }

    async fn answer(self, method: &'static str, params: Value) -> Result<Box<RawValue>> {
        let params = params.to_string();
        let nothing = || RawValue::from_string("null".to_owned()).expect("this is JSON");
        // A reader that ended in the middle is started once more. All it knows is on the disk.
        for is_last in [false, true] {
            match self.host().await?.call(method, &params).await {
                Err(Refusal::Ended) if !is_last => {}
                answer => return Ok(answer?.unwrap_or_else(nothing)),
            }
        }
        unreachable!("the second try returns")
    }

    /// Asks from a task that runs already.
    pub(crate) async fn now<T: DeserializeOwned>(self, method: &'static str, params: Value) -> Result<T> {
        read(&self.answer(method, params).await?)
    }

    /// Asks for something that is there at once, or nearly so.
    pub fn ask<T: DeserializeOwned + Send + 'static>(
        &self,
        method: &'static str,
        params: Value,
        cx: &App,
    ) -> Task<Result<T>> {
        let answer = self.clone().answer(method, params);
        work(async move { read(&answer.await?) }, cx)
    }

    /// Asks on a thread that is not the window's. What is asked for ends when nobody waits for the answer any more.
    pub(crate) async fn find<T: DeserializeOwned>(&self, method: &'static str, mut params: Value) -> Result<T> {
        let _job = self.new_job(&mut params);
        read(&self.clone().answer(method, params).await?)
    }

    fn new_job(&self, params: &mut Value) -> Job {
        let id = format!("job {}", self.0.next.fetch_add(1, Ordering::Relaxed));
        params["job"] = id.as_str().into();
        Job { reader: self.clone(), id }
    }

    /// Asks for something that takes a while, may fail in the reader's words, and ends when the task is dropped.
    /// `on_stage` hears how far it is.
    pub fn job<T: DeserializeOwned + Send + 'static>(
        &self,
        method: &'static str,
        mut params: Value,
        mut on_stage: impl FnMut(Stage, &mut AsyncApp) + 'static,
        cx: &App,
    ) -> Task<Result<Outcome<T>>> {
        let job = self.new_job(&mut params);
        let (sender, mut stages): (_, UnboundedReceiver<Stage>) = unbounded_channel();
        lock(&self.0.jobs).insert(job.id.clone(), sender);
        let answer = self.clone().answer(method, params);
        let answer = work(
            async move {
                let answer = answer.await?;
                #[derive(Default, Deserialize)]
                #[serde(default)]
                struct Instead {
                    failure: Option<Trouble>,
                    stopped: bool,
                }
                match read::<Option<Instead>>(&answer)?.unwrap_or_default() {
                    Instead { failure: Some(trouble), .. } => Ok(Outcome::Failed(trouble)),
                    Instead { stopped: true, .. } => Ok(Outcome::Stopped),
                    _ => read(&answer).map(Outcome::Done),
                }
            },
            cx,
        );
        cx.spawn(async move |cx| {
            let _telling = cx.spawn(async move |cx| {
                while let Some(stage) = stages.recv().await {
                    on_stage(stage, cx);
                }
            });
            let _job = job;
            answer.await
        })
    }
}

fn read<T: DeserializeOwned>(answer: &RawValue) -> Result<T> {
    serde_json::from_str(answer.get()).map_err(Failure::hidden)
}

impl Inner {
    fn hear(&self, payload: &RawValue) {
        #[derive(Deserialize)]
        struct Progress {
            job: String,
            stage: Stage,
        }
        if let Ok(Progress { job, stage }) = serde_json::from_str(payload.get())
            && let Some(sender) = lock(&self.jobs).get(&job)
        {
            // Nobody hears it only while the job is given up.
            sender.send(stage).ok();
        }
    }
}

/// While it exists, somebody waits for the job.
struct Job {
    reader: Reader,
    id: String,
}

impl Drop for Job {
    fn drop(&mut self) {
        lock(&self.reader.0.jobs).remove(&self.id);
        // For a job that is done this does nothing.
        if let Some(host) = &*lock(&self.reader.0.running) {
            drop(host.send("stop", &json!({ "job": self.id }).to_string()));
        }
    }
}
