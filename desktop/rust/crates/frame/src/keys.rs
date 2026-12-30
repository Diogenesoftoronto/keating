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
    models::{self, KeyCheck, News},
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
    /// What the learner is called there. Nothing until Not Organic has said it.
    pub account_name: Option<String>,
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

/// Tries the saved key of a provider. Nobody but the provider gets it.
pub fn check(provider: &str, cx: &mut App) -> Task<Result<KeyCheck>> {
    let (store, answers, provider) = (cx.keating().store.clone(), cx.keating().answers.clone(), provider.to_owned());
    work(
        async move {
            let key = store.keys().get(&provider).await?.map(Key::new);
            let key = key.ok_or_else(|| told("There is no key to check. Paste one and save it first."))?;
            let models = models::of(&provider);
            let model = models.first().ok_or_else(|| told("Keating does not know this provider."))?;
            Ok(answers.check_key(model, &key).await)
        },
        cx,
    )
}

/// The one kind of server that has no list of its models.
const NAMES_NONE: &str = "anthropic-messages";

/// Saves a server of the learner's own, with the models that it says it has. A new key takes the place of the old one;
/// `None` keeps what is there. `before` is what it was until now. The sentence says why there are no models.
pub fn save_server(
    mut server: Provider,
    key: Option<String>,
    before: Option<Provider>,
    cx: &mut App,
) -> Task<Result<Option<String>>> {
    let store = cx.keating().store.clone();
    let saving = work(
        async move {
            let (old, new) = (before.as_ref().unwrap_or(&server).key_name(), server.key_name());
            // The web app may have left one where everybody can read it.
            let beside = server.key_beside_it().map(str::to_owned);
            let kept = store.keys().get(&old).await?.or(beside);
            let key = match key {
                Some(new) => Some(new).filter(|key| !key.is_empty()),
                None => kept,
            };
            let secret = key.clone().map(Key::new);
            let found = models::on_server(&server.name, &server.kind, &server.base_url, secret.as_ref());
            let problem = match (server.kind != NAMES_NONE).then_some(found) {
                None => None,
                Some(found) => match found.await {
                    Ok(models) => {
                        let is_empty = models.is_empty();
                        server.models = Some(models);
                        is_empty.then(|| "This server named no models. Add them by hand under My models.".to_owned())
                    }
                    Err(failure) => {
                        server.models.get_or_insert_default();
                        let why = failure.for_learner("The server did not say which models it has.");
                        Some(format!("{why} It is saved, and you can add its models by hand under My models."))
                    }
                },
            };
            match &key {
                Some(key) => store.keys().set(&new, key).await?,
                None => store.keys().remove(&new).await?,
            }
            server.forget_key_beside_it();
            store.providers().save(&server).await?;
            if old != new {
                store.keys().remove(&old).await?;
            }
            Ok(problem)
        },
        cx,
    );
    then_refresh(saving, cx)
}

/// Forgets a server of the learner's own, and its key.
pub fn remove_server(server: &Provider, cx: &mut App) -> Task<Result<()>> {
    let (store, id, name) = (cx.keating().store.clone(), server.id.clone(), server.key_name());
    let removing = work(
        async move {
            store.providers().remove(&id).await?;
            store.keys().remove(&name).await
        },
        cx,
    );
    then_refresh(removing, cx)
}

fn then_refresh<T: 'static>(change: Task<Result<T>>, cx: &mut App) -> Task<Result<T>> {
    cx.spawn(async move |cx: &mut AsyncApp| {
        let done = change.await?;
        cx.update(refresh).await?;
        Ok(done)
    })
}

/// The key of a learner's own server. The web app keeps one beside its address, this app only where it is encrypted.
async fn key_of_server(store: &Store, server: &Provider) -> Result<Option<Key>> {
    let saved = store.keys().get(&server.key_name()).await?;
    Ok(saved.or_else(|| server.key_beside_it().map(str::to_owned)).map(Key::new))
}

/// Signs the learner in to Not Organic with their browser. Dropping the task gives the sign-in up.
pub fn sign_in(invite: Option<String>, cx: &mut App) -> Task<Result<()>> {
    sign_in_and_tell(invite, |_, _| {}, cx)
}

/// The same. `on_page` gets the address of the page, for a learner whose browser stays shut.
pub fn sign_in_and_tell(
    invite: Option<String>,
    on_page: impl FnOnce(String, &mut App) + 'static,
    cx: &mut App,
) -> Task<Result<()>> {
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
            cx.update(|cx| {
                browse::visit(&page, cx);
                on_page(page, cx);
            });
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
pub fn refresh(cx: &mut App) -> Task<Result<()>> {
    let number = cx.update_global(|keating: &mut Keating, _| {
        keating.readings += 1;
        keating.readings
    });
    let is_last = move |cx: &App| cx.keating().readings == number;
    let keating = cx.keating();
    let (store, account, news) = (keating.store.clone(), keating.account.clone(), keating.news.clone());
    let asking = store.clone();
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
        let listed = servers.iter().map(|server| {
            let models = server.models.iter().flatten().cloned().collect::<Vec<_>>();
            (server.name.clone(), models::by_hand(&server.name, &server.kind, &server.base_url, &models))
        });
        let connected = Connected {
            keys,
            servers: listed.collect(),
            account: account.is_some().then(Vec::new),
            account_name: None,
            is_asking: account.is_some() || servers.iter().any(|server| server.models.is_none()),
            keeps_keys,
        };
        cx.update(|cx| {
            // Somebody asked again since then, and may know already what changed after this was read.
            if !is_last(cx) {
                return;
            }
            let before = cx.keating().connected.as_ref().filter(|_| account.is_some());
            // Until Not Organic answers again, what it said the last time holds.
            let (of_account, account_name) =
                before.map(|before| (before.account.clone(), before.account_name.clone())).unwrap_or_default();
            let connected =
                Connected { account: of_account.or_else(|| connected.account.clone()), account_name, ..connected };
            let asking = connected.is_asking.then(|| ask(asking, connected.clone(), servers, account, cx));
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
fn ask(
    store: Store,
    mut connected: Connected,
    servers: Vec<Provider>,
    account: Option<Account>,
    cx: &mut App,
) -> Task<()> {
    let asking = async move {
        let mut asked = JoinSet::new();
        for (place, server) in servers.into_iter().enumerate().filter(|(_, server)| server.models.is_none()) {
            let store = store.clone();
            asked.spawn(async move {
                let key = key_of_server(&store, &server).await.unwrap_or_default();
                let found = models::on_server(&server.name, &server.kind, &server.base_url, key.as_ref()).await;
                (place, found.unwrap_or_default())
            });
        }
        let of_account = async {
            match &account {
                Some(account) => tokio::join!(account.models(), account.name()),
                None => Default::default(),
            }
        };
        tokio::join!(of_account, asked.join_all())
    };
    let asking = work(asking, cx);
    cx.spawn(async move |cx: &mut AsyncApp| {
        let ((of_account, name), of_servers) = asking.await;
        for (place, models) in of_servers {
            connected.servers[place].1 = models;
        }
        connected.account = connected.account.map(|_| of_account);
        connected.account_name = name;
        connected.is_asking = false;
        cx.update(|cx| set(connected, cx));
    })
}

fn set(connected: Connected, cx: &mut App) {
    cx.update_global(|keating: &mut Keating, _| keating.connected = Some(connected));
    Lessons::find_models(cx);
    cx.refresh_windows();
}
