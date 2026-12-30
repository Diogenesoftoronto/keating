//! Whom the learner can ask: with their account at Not Organic, with a key of a provider, or on a server of their own.

use std::{collections::BTreeSet, sync::Arc};

use gpui::{App, AsyncApp, BorrowAppContext as _, Task};
use keating_contracts::model::Model;
use keating_core::{
    credentials::Persistence,
    failure::{Failure, Result, told},
    folders::DataFolder,
};
use keating_store::{Store, providers::Provider};
use keating_tutor::{
    models::{self, News},
    network::{Direct, Key, Patience},
    notorganic::{self, Account, Place},
};
use tokio::{sync::oneshot, task::JoinSet};

use crate::{ActiveKeating as _, Keating, Lessons, Services, browse, work};

/// What a learner can ask.
#[derive(Default, Clone)]
pub struct Connected {
    /// The providers with a key, and Not Organic while the learner is signed in there.
    pub keys: BTreeSet<String>,
    /// The name of each server, and its models.
    pub servers: Vec<(String, Vec<Model>)>,
    /// What the learner may ask with their account. Nothing while they are not signed in.
    pub account: Option<Vec<Model>>,
    /// Somebody was not reached yet, so there may be more.
    pub is_asking: bool,
    /// Whether keys are still there after a restart. Without a keyring they are forgotten when the app closes.
    pub keeps_keys: bool,
}

impl Services {
    /// The tutor asks the providers themselves, with the learner's keys and account.
    pub fn new(store: &Store, data: &DataFolder) -> Result<Self> {
        Ok(Self { news: Some(Arc::new(News::new(data.path()))), ..Self::at(Place::default(), store)? })
    }

    /// The same with Not Organic at another place, for tests. Nobody asks for new models there.
    pub fn at(place: Place, store: &Store) -> Result<Self> {
        let account = Account::at(place, Arc::new(store.clone()))?;
        let direct = Direct::new(Arc::new(store.clone()), Patience::default())?;
        let direct = Arc::new(direct.with_account(account.clone()));
        Ok(Self { search: Some(direct.clone()), account: Some(account), ..Self::only(direct) })
    }
}

/// Saves the key of a provider. From then on its models can be chosen.
pub fn connect(provider: &str, key: String, cx: &mut App) -> Task<Result<()>> {
    let (store, provider) = (cx.keating().store.clone(), provider.to_owned());
    let saving = work(async move { store.keys().set(&provider, &key).await }, cx);
    then_refresh(saving, cx)
}

pub fn disconnect(provider: &str, cx: &mut App) -> Task<Result<()>> {
    let (store, provider) = (cx.keating().store.clone(), provider.to_owned());
    let removing = work(async move { store.keys().remove(&provider).await }, cx);
    then_refresh(removing, cx)
}

fn then_refresh(change: Task<Result<()>>, cx: &mut App) -> Task<Result<()>> {
    cx.spawn(async move |cx: &mut AsyncApp| {
        change.await?;
        cx.update(refresh).await
    })
}

/// Signs the learner in to Not Organic with their browser. Dropping the task gives the sign-in up.
pub fn sign_in(invite: Option<String>, cx: &mut App) -> Task<Result<()>> {
    let Some(account) = cx.keating().account.clone() else {
        return Task::ready(Err(told("There is no account to sign in to here.")));
    };
    let (tell, page) = oneshot::channel();
    let open = move |address: &str| {
        // Nobody waits for the page only when the sign-in was given up.
        tell.send(address.to_owned()).ok();
    };
    let signing = work(async move { account.sign_in(invite.as_deref(), open).await }, cx);
    cx.spawn(async move |cx: &mut AsyncApp| {
        if let Ok(page) = page.await {
            cx.update(|cx| browse::visit(&page, cx));
        }
        signing.await?;
        cx.update(refresh).await
    })
}

pub fn sign_out(cx: &mut App) -> Task<Result<()>> {
    let account = cx.keating().account.clone();
    let leaving = work(async move { if let Some(account) = account { account.sign_out().await } else { Ok(()) } }, cx);
    then_refresh(leaving, cx)
}

/// Reads again who is connected, and draws what depends on it. The task is done when that is said which is known on
/// this computer. Who has to be asked for their models comes later: a server that is off can take its time.
pub(crate) fn refresh(cx: &mut App) -> Task<Result<()>> {
    let number = cx.update_global(|keating: &mut Keating, _| {
        keating.readings += 1;
        keating.readings
    });
    let is_last = move |cx: &App| cx.keating().readings == number;
    let keating = cx.keating();
    let (store, account, news) = (keating.store.clone(), keating.account.clone(), keating.news.clone());
    let reading = work(
        async move {
            // The learner's own model can be one that is newer than the app.
            if let Some(news) = news {
                news.restore().await;
            }
            store.ready().await?;
            let (keys, servers) = tokio::try_join!(store.keys().ids(), store.providers().all())?;
            let account = match account {
                Some(account) if account.is_signed_in().await => Some(account),
                _ => None,
            };
            let keeps_keys = store.keys().status().await? == Persistence::Encrypted;
            Ok::<_, Failure>((keys, servers, account, keeps_keys))
        },
        cx,
    );
    cx.spawn(async move |cx: &mut AsyncApp| {
        let (keys, servers, account, keeps_keys) = reading.await?;
        let mut keys: BTreeSet<_> = keys.into_iter().filter(|name| name != notorganic::SAFE_NAME).collect();
        if account.is_some() {
            keys.insert(notorganic::ID.to_owned());
        }
        let listed = servers.iter().map(|server| (server.name.clone(), server.models.clone().unwrap_or_default()));
        let connected = Connected {
            keys,
            servers: listed.collect(),
            account: account.is_some().then(Vec::new),
            is_asking: account.is_some() || servers.iter().any(|server| server.models.is_none()),
            keeps_keys,
        };
        cx.update(|cx| {
            if !is_last(cx) {
                return;
            }
            let asking = connected.is_asking.then(|| ask(connected.clone(), servers, account, cx));
            // What was still being asked before this is out of date.
            cx.update_global(|keating: &mut Keating, _| keating.asking = asking);
            // An account and a learner's own server say themselves which models they have.
            let has_own_key = connected.keys.iter().any(|name| models::provider(name).is_some());
            set(connected, cx);
            if has_own_key {
                crate::models::refresh(false, cx).detach();
            }
        });
        Ok(())
    })
}

/// Asks the account and the learner's own servers for their models.
fn ask(mut connected: Connected, servers: Vec<Provider>, account: Option<Account>, cx: &mut App) -> Task<()> {
    let asking = async move {
        let mut asked = JoinSet::new();
        for (place, server) in servers.into_iter().enumerate().filter(|(_, server)| server.models.is_none()) {
            asked.spawn(async move {
                let key = server.key_beside_it().map(Key::new);
                let found = models::on_server(&server.name, &server.kind, &server.base_url, key.as_ref()).await;
                (place, found.unwrap_or_default())
            });
        }
        let of_account = async { if let Some(account) = &account { account.models().await } else { Vec::new() } };
        tokio::join!(of_account, asked.join_all())
    };
    let asking = work(asking, cx);
    cx.spawn(async move |cx: &mut AsyncApp| {
        let (of_account, of_servers) = asking.await;
        for (place, models) in of_servers {
            connected.servers[place].1 = models;
        }
        connected.account = connected.account.map(|_| of_account);
        connected.is_asking = false;
        cx.update(|cx| set(connected, cx));
    })
}

fn set(connected: Connected, cx: &mut App) {
    cx.update_global(|keating: &mut Keating, _| keating.connected = Some(connected));
    Lessons::find_models(cx);
    cx.refresh_windows();
}
