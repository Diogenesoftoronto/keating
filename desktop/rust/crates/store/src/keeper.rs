//! Keeps the host running: the Node program behind the learner's store and the
//! parts of Keating that are still JavaScript.
//!
//! Whoever asks the host for something does not notice when it ended in the
//! meantime: the keeper starts it again, opens what was open, and asks once
//! more. When it ends again and again, the keeper stops trying for a while and
//! says so.

use std::{
    collections::VecDeque,
    path::PathBuf,
    pin::Pin,
    sync::{Arc, Weak},
    time::Duration,
};

use keating_core::{
    environment::{self, Environment},
    failure::{Failure, Result, told},
    folders::{DataFolder, Resources, choose_port},
    host::{Answer, Host, Refusal, Settings},
    json::whole_letters,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{json, value::RawValue};
use tokio::{
    sync::{Mutex, mpsc, watch},
    time::{Instant, sleep, timeout},
};

use crate::codebases::Reader;

/// What the host answers when it cannot have the port it was told to use.
const PORT_IN_USE: &str = "The server's port is already in use.";
const PORT_TRIES: usize = 5;
/// The host itself gives the server this long.
const SERVER_LIMIT: Duration = Duration::from_secs(15);

const CLOSED: Failure = Failure::Told(std::borrow::Cow::Borrowed("Keating is closing."));
const UNREADABLE: &str = "Keating cannot open your saved lessons. It has changed nothing in its data folder. Restart the \
                          computer and try again. If that does not help, put back the folder \"p2p\" from a backup.";

/// How to start the host, and what to open in it.
pub struct Plan {
    pub host: Settings,
    pub data: DataFolder,
    /// The app's own environment. The server gets the part that is meant for it.
    pub environment: Environment,
    /// The program of the local web server.
    pub server: PathBuf,
    pub bundled_julia: PathBuf,
    /// The program that reads codebases. It is a process of its own, apart from the host.
    pub reader: Reader,
    /// False keeps the store on this computer: no other device is looked for.
    pub is_shared: bool,
    pub patience: Patience,
    /// Answers in the place of the host.
    #[cfg(feature = "fake")]
    pub fake: Option<Arc<crate::fake::Memory>>,
}

/// What the keeper puts up with.
#[derive(Debug, Clone, Copy)]
pub struct Patience {
    /// A host that ends by itself is started this often, within this time.
    pub starts: usize,
    pub within: Duration,
    /// Before the second start. Every further pause is twice as long.
    pub pause: Duration,
    /// The store only works with the learner's own disk. When it takes longer than this, it has got stuck.
    pub store_answer: Duration,
}

impl Default for Patience {
    fn default() -> Self {
        Self {
            starts: 6,
            within: Duration::from_secs(120),
            pause: Duration::from_millis(200),
            store_answer: Duration::from_secs(60),
        }
    }
}

impl Plan {
    pub fn new(resources: &Resources, data: DataFolder, environment: Environment) -> Self {
        Self {
            host: Settings {
                node: resources.node(),
                script: resources.host(),
                environment: environment::host(&environment),
            },
            reader: Reader::new(resources, &data, &environment),
            data,
            environment,
            server: resources.server(),
            bundled_julia: resources.bundled_julia(),
            is_shared: true,
            patience: Patience::default(),
            #[cfg(feature = "fake")]
            fake: None,
        }
    }
}

/// What the host opens before it can be asked. The server is apart: it needs a port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Service {
    Store,
    /// Finds texts by their meaning.
    Needle,
    /// Judges answers.
    Julia,
}

/// How the learner's store stands with their other devices.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Stats {
    /// How many devices are connected now.
    pub peers: u64,
    /// How often something was written on this device. It only grows.
    pub writable_length: u64,
    /// The address under which the learner's devices find each other.
    pub topic_hex: String,
}

/// A handle that can be cloned. The host ends with `close`, or with the last handle.
#[derive(Clone)]
pub struct Keeper(Arc<Inner>);

struct Inner {
    plan: Plan,
    /// Held while the host starts, so that everyone waits for the same one.
    state: Mutex<State>,
    stats: watch::Sender<Stats>,
    is_closing: watch::Sender<bool>,
}

#[derive(Default)]
struct State {
    host: Option<Arc<Host>>,
    open: Vec<Service>,
    /// Where the server listens, while it does.
    server: Option<Server>,
    starts: VecDeque<Instant>,
    server_starts: VecDeque<Instant>,
}

struct Server {
    port: u16,
    origin: String,
}

impl Keeper {
    /// Nothing is started before it is needed.
    pub fn new(plan: Plan) -> Self {
        Self(Arc::new(Inner {
            plan,
            state: Mutex::default(),
            stats: watch::Sender::default(),
            is_closing: watch::Sender::default(),
        }))
    }

    /// Asks a service for something that may be done twice, and waits for the answer.
    pub async fn ask<T: DeserializeOwned>(
        &self,
        service: Service,
        operation: &str,
        params: &(impl Serialize + Sync),
    ) -> Result<T> {
        let params = serde_json::to_string(params).map_err(Failure::hidden)?;
        self.ask_in_json(service, operation, &params).await
    }

    /// `ask` with parameters that are JSON already.
    pub(crate) async fn ask_in_json<T: DeserializeOwned>(
        &self,
        service: Service,
        operation: &str,
        params: &str,
    ) -> Result<T> {
        #[cfg(feature = "fake")]
        if let Some(memory) = &self.0.plan.fake {
            if *self.0.is_closing.borrow() {
                return Err(CLOSED);
            }
            return memory.answer(service, operation, params).await.and_then(|answer| read(answer.as_deref()));
        }
        let method = format!("{}.{operation}", service.name());
        let mut has_ended = false;
        loop {
            let host = self.0.host(Some(service)).await?;
            match self.0.call(&host, service, &method, params).await {
                Ok(answer) => return read(answer.as_deref()),
                // Once more with the next host. What ends two of them in a row may be the question.
                Err(Refusal::Ended) if !has_ended && !*self.0.is_closing.borrow() => has_ended = true,
                Err(refusal) => return Err(explain(&refusal)),
            }
        }
    }

    /// Opens a service now, so that the first question finds it ready.
    pub async fn open(&self, service: Service) -> Result<()> {
        #[cfg(feature = "fake")]
        if self.0.plan.fake.is_some() {
            let stats = self.ask::<Stats>(service, "stats", &json!({})).await?;
            self.0.stats.send_replace(stats);
            return Ok(());
        }
        self.0.host(Some(service)).await.map(drop)
    }

    /// The address of the local web server, which is started when it does not run.
    pub async fn server(&self) -> Result<String> {
        self.0
            .change(|keeper, state| {
                Box::pin(async move {
                    let host = keeper.prepare(state, None).await?;
                    if let Some(server) = &state.server {
                        return Ok(server.origin.clone());
                    }
                    keeper.start_server(&host, state, keeper.plan.data.recall().port).await
                })
            })
            .await
    }

    /// Starts the host and everything in it again. A store that could not
    /// write does not recover by itself, for example after the disk was full.
    pub async fn restart(&self) -> Result<()> {
        #[cfg(feature = "fake")]
        if self.0.plan.fake.is_some() {
            return Ok(());
        }
        let host = self.0.state.lock().await.host.clone();
        if let Some(host) = host {
            host.close().await;
        }
        self.0.host(None).await.map(drop)
    }

    pub fn stats(&self) -> watch::Receiver<Stats> {
        self.0.stats.subscribe()
    }

    /// Closes the store and ends the host. Nothing can be asked afterwards.
    pub async fn close(&self) {
        self.0.is_closing.send_replace(true);
        let host = self.0.state.lock().await.host.take();
        if let Some(host) = host {
            host.close().await;
        }
    }
}

impl Service {
    fn name(self) -> &'static str {
        match self {
            Self::Store => "store",
            Self::Needle => "needle",
            Self::Julia => "julia",
        }
    }
}

/// What is done with the state, for as long as it takes.
type Change<'a, T> = Pin<Box<dyn Future<Output = Result<T>> + Send + 'a>>;

impl Inner {
    /// The host that runs, with this service open in it.
    async fn host(self: &Arc<Self>, service: Option<Service>) -> Result<Arc<Host>> {
        self.change(move |keeper, state| keeper.prepare(state, service)).await
    }

    /// Changes the state in a task of its own: whoever asked may go away in the
    /// middle, and nothing may stay half open then.
    async fn change<T: Send + 'static>(
        self: &Arc<Self>,
        work: impl for<'a> FnOnce(&'a Arc<Self>, &'a mut State) -> Change<'a, T> + Send + 'static,
    ) -> Result<T> {
        // Closing the host wakes its watcher. The runtime may already be
        // shutting down by then, so don't spawn a recovery task.
        if *self.is_closing.borrow() {
            return Err(CLOSED);
        }
        let keeper = self.clone();
        let task = tokio::spawn(async move {
            let mut is_closing = keeper.is_closing.subscribe();
            let mut state = keeper.state.lock().await;
            tokio::select! {
                biased;
                _ = is_closing.wait_for(|is_closing| *is_closing) => Err(CLOSED),
                done = work(&keeper, &mut state) => done,
            }
        });
        task.await.map_err(Failure::hidden)?
    }

    fn prepare<'a>(self: &'a Arc<Self>, state: &'a mut State, service: Option<Service>) -> Change<'a, Arc<Host>> {
        Box::pin(async move {
            let host = match state.host.take().filter(|host| !host.has_ended()) {
                Some(host) => host,
                None => self.start(state).await?,
            };
            state.host = Some(host.clone());
            if let Some(service) = service.filter(|service| !state.open.contains(service)) {
                self.open(&host, service).await?;
                state.open.push(service);
            }
            Ok(host)
        })
    }

    /// Starts a host and opens in it what was open in the last one.
    async fn start(self: &Arc<Self>, state: &mut State) -> Result<Arc<Host>> {
        self.wait_for_turn(&mut state.starts).await?;
        let (exits, has_exited) = mpsc::unbounded_channel();
        let stats = self.stats.clone();
        let on_event = move |name: &str, payload: &RawValue| match name {
            "store.stats" => {
                if let Ok(now) = serde_json::from_str(payload.get()) {
                    stats.send_replace(now);
                }
            }
            "server.exit" => drop(exits.send(())),
            _ => {}
        };
        let host = Arc::new(Host::start(&self.plan.host, on_event).await?);
        for service in std::mem::take(&mut state.open) {
            match self.open(&host, service).await {
                Ok(()) => state.open.push(service),
                // Without the store there is nothing to go on with. The others are opened when they are needed.
                Err(failure) if service == Service::Store => {
                    state.open.push(service);
                    return Err(failure);
                }
                Err(failure) => keating_core::note!("{} could not be opened again: {failure}", service.name()),
            }
        }
        if let Some(server) = state.server.take()
            && let Err(failure) = self.start_server(&host, state, Some(server.port)).await
        {
            keating_core::note!("the server could not be started again: {failure}");
        }
        tokio::spawn(stay(Arc::downgrade(self), host.ended(), has_exited));
        Ok(host)
    }

    async fn call(&self, host: &Host, service: Service, method: &str, params: &str) -> Answer {
        let call = host.call(method, params);
        // The others can be busy for long, with a download for example.
        if service != Service::Store {
            return call.await;
        }
        if let Ok(answer) = timeout(self.plan.patience.store_answer, call).await {
            return answer;
        }
        keating_core::note!("{method} got no answer");
        host.kill();
        host.ended().await;
        Err(Refusal::Ended)
    }

    async fn open(&self, host: &Host, service: Service) -> Result<()> {
        let data = &self.plan.data;
        let params = match service {
            Service::Store => json!({
                "directory": data.store(),
                "secret": data.secret(&self.plan.environment)?,
                "label": format!("desktop:{}", system()),
                "network": self.plan.is_shared,
            }),
            Service::Needle => json!({ "workspace": data.workspace() }),
            Service::Julia => {
                json!({ "directory": data.offline().join("julia-1"), "bundledDirectory": self.plan.bundled_julia })
            }
        };
        let answer = self.call(host, service, &format!("{}.open", service.name()), &params.to_string()).await;
        if service != Service::Store {
            return Ok(answer.map(drop)?);
        }
        let answer = answer.map_err(|refusal| match explain(&refusal) {
            Failure::Hidden(cause) => {
                keating_core::note!("the store did not open: {cause}");
                told(UNREADABLE)
            }
            known => known,
        })?;
        self.stats.send_replace(read(answer.as_deref())?);
        Ok(())
    }

    /// Starts the server on the port it had, or on another one when that is taken.
    async fn start_server(&self, host: &Host, state: &mut State, port: Option<u16>) -> Result<String> {
        self.wait_for_turn(&mut state.server_starts).await?;
        let mut port = choose_port(port)?;
        for _ in 0..PORT_TRIES {
            let params = json!({
                "entry": self.plan.server,
                "environment": environment::server(&self.plan.environment, self.plan.data.path(), port),
                "timeoutMs": SERVER_LIMIT.as_millis() as u64,
            });
            #[derive(Deserialize)]
            struct Started {
                origin: String,
            }
            match host.call("server.start", &params.to_string()).await {
                Ok(answer) => {
                    let Started { origin } = read(answer.as_deref())?;
                    state.server = Some(Server { port, origin: origin.clone() });
                    return Ok(origin);
                }
                // Another program was faster.
                Err(Refusal::Said(words)) if words == PORT_IN_USE => port = choose_port(None)?,
                Err(refusal) => return Err(refusal.into()),
            }
        }
        Err(told("Keating found no free port on this computer."))
    }

    /// Starts only the server again, on its old port.
    async fn recover_server(&self, state: &mut State) -> Result<()> {
        match (state.host.clone(), state.server.take()) {
            (Some(host), Some(server)) => self.start_server(&host, state, Some(server.port)).await.map(drop),
            _ => Ok(()),
        }
    }

    /// Lets some time pass between starts, and gives up when there were too many.
    async fn wait_for_turn(&self, starts: &mut VecDeque<Instant>) -> Result<()> {
        let patience = self.plan.patience;
        starts.retain(|start| start.elapsed() < patience.within);
        if starts.len() >= patience.starts {
            return Err(told(
                "A part of Keating stops again and again, so your lessons cannot be opened or saved now. Close \
                 Keating and open it again.",
            ));
        }
        if let Some(earlier) = starts.len().checked_sub(1) {
            sleep(patience.pause * 2_u32.pow(earlier as u32)).await;
        }
        starts.push_back(Instant::now());
        Ok(())
    }
}

/// Stays with a host to its end, and starts again what ended by itself.
async fn stay(keeper: Weak<Inner>, ended: impl Future<Output = ()>, mut has_exited: mpsc::UnboundedReceiver<()>) {
    tokio::pin!(ended);
    let report = |what: &str, result: Result<()>| match result {
        Err(failure) if failure != CLOSED => keating_core::note!("the {what} could not be started again: {failure}"),
        _ => {}
    };
    loop {
        tokio::select! {
            () = &mut ended => break,
            Some(()) = has_exited.recv() => {
                let Some(keeper) = keeper.upgrade() else { return };
                report("server", keeper.change(|keeper, state| Box::pin(keeper.recover_server(state))).await);
            }
        }
    }
    if let Some(keeper) = keeper.upgrade() {
        report("host", keeper.host(None).await.map(drop));
    }
}

/// The name of this system in the store, as the Electron app writes it.
fn system() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        system => system,
    }
}

fn read<T: DeserializeOwned>(answer: Option<&RawValue>) -> Result<T> {
    let json = answer.map_or("null", RawValue::get);
    serde_json::from_str(&whole_letters(json)).map_err(Failure::hidden)
}

/// The host's words for what a learner can do something about, in the learner's.
fn explain(refusal: &Refusal) -> Failure {
    let Refusal::Said(words) = refusal else { return Failure::hidden(refusal) };
    let says = |part: &str| words.to_ascii_lowercase().contains(part);
    if says("could not be locked") || says("lock file") || says("lock hold") {
        told("Keating is already open. Close its other window, then try again.")
    } else if says("no space left") || says("enospc") || says("not enough space") {
        told("The disk is full, so Keating cannot save. Make some space on it, then try again.")
    } else {
        Failure::hidden(refusal)
    }
}
