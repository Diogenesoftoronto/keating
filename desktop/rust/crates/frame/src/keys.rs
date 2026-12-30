//! Which model providers the learner has connected, and the way to their keys.

use std::{collections::BTreeSet, sync::Arc};

use gpui::{App, AsyncApp, BorrowAppContext as _, Task};
use keating_contracts::model::Model;
use keating_core::failure::{Failure, Result, told};
use keating_store::{Store, providers::Provider};
use keating_tutor::{
    answers::{Answers, Boxed},
    models::{self, KeyCheck},
    network::{Direct, Key, Keys, Patience},
    notorganic::{self, Account, Safe},
};
use tokio::sync::oneshot;

use crate::{ActiveKeating as _, Keating, work};

/// What a learner can ask: providers with a key, servers they added themselves, and their account.
#[derive(Default, Clone)]
pub struct Connected {
    pub keys: BTreeSet<String>,
    /// The name of each server, and its models.
    pub servers: Vec<(String, Vec<Model>)>,
    /// Nothing while the learner is not signed in to Not Organic.
    pub account: Option<SignedIn>,
}

/// An account at Not Organic.
#[derive(Clone)]
pub struct SignedIn {
    /// What the learner is called there. Nothing until Not Organic has said it.
    pub name: Option<String>,
    pub models: Vec<Model>,
}

/// The tutor that asks the providers themselves, with the learner's keys and their account.
pub fn answers(store: &Store) -> Result<Arc<dyn Answers>> {
    let account = Account::new(Arc::new(StoreSafe(store.clone())))?;
    let direct = Direct::new(Arc::new(StoredKeys(store.clone())), Patience::default())?;
    Ok(Arc::new(direct.with_account(account)))
}

/// The session at Not Organic lies where the keys are.
struct StoreSafe(Store);

impl Safe for StoreSafe {
    fn read<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<Option<String>>> {
        Box::pin(self.0.keys().get(name))
    }

    fn write<'a>(&'a self, name: &'a str, secret: String) -> Boxed<'a, Result<()>> {
        Box::pin(async move { self.0.keys().set(name, &secret).await })
    }

    fn remove<'a>(&'a self, name: &'a str) -> Boxed<'a, Result<()>> {
        Box::pin(self.0.keys().remove(name))
    }
}

/// What a server on the learner's own computer is told when they saved no key for it. Most of them need none and do not
/// look at it, but the protocol wants one.
const NEEDS_NONE: &str = "none";

struct StoredKeys(Store);

impl Keys for StoredKeys {
    fn key<'a>(&'a self, provider: &'a str) -> Boxed<'a, Result<Option<Key>>> {
        Box::pin(async move {
            let servers = self.0.providers().all().await?;
            match servers.iter().find(|server| server.name == provider) {
                Some(server) => Ok(Some(key_of_server(&self.0, server).await?.unwrap_or_else(|| Key::new(NEEDS_NONE)))),
                None => Ok(self.0.keys().get(provider).await?.map(Key::new)),
            }
        })
    }
}

/// The key of a learner's own server. The web app keeps one beside its address, this app only where it is encrypted.
async fn key_of_server(store: &Store, server: &Provider) -> Result<Option<Key>> {
    let saved = store.keys().get(&server.key_name()).await?;
    Ok(saved.or_else(|| server.key_beside_it().map(str::to_owned)).map(Key::new))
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
            let model = models::of(&provider).first();
            let model = model.ok_or_else(|| told("Keating does not know this provider."))?;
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

/// Signs the learner in to Not Organic with their browser. `on_page` gets the address that was opened there, for
/// those whose browser stays shut. Dropping the task gives the sign-in up.
pub fn sign_in(on_page: impl FnOnce(String, &mut App) + 'static, cx: &mut App) -> Task<Result<()>> {
    let Some(account) = cx.keating().answers.account().cloned() else {
        return Task::ready(Err(told("There is no account to sign in to here.")));
    };
    let (tell, page) = oneshot::channel::<String>();
    let signing = work(async move { account.sign_in(None, |page| drop(tell.send(page.to_owned()))).await }, cx);
    let opening = cx.spawn(async move |cx: &mut AsyncApp| {
        if let Ok(page) = page.await {
            cx.update(|cx| {
                cx.open_url(&page);
                on_page(page, cx);
            });
        }
    });
    let signing = cx.spawn(async move |_: &mut AsyncApp| {
        let result = signing.await;
        drop(opening);
        result
    });
    then_refresh(signing, cx)
}

pub fn sign_out(cx: &mut App) -> Task<Result<()>> {
    let account = cx.keating().answers.account().cloned();
    let leaving = async move {
        match account {
            Some(account) => account.sign_out().await,
            None => Ok(()),
        }
    };
    let leaving = work(leaving, cx);
    then_refresh(leaving, cx)
}

fn then_refresh<T: 'static>(change: Task<Result<T>>, cx: &mut App) -> Task<Result<T>> {
    cx.spawn(async move |cx: &mut AsyncApp| {
        let done = change.await?;
        cx.update(refresh).await?;
        Ok(done)
    })
}

/// Reads again who is connected, and draws what depends on it.
pub fn refresh(cx: &mut App) -> Task<Result<()>> {
    let (store, answers) = (cx.keating().store.clone(), cx.keating().answers.clone());
    let asking = answers.clone();
    let reading = work(
        async move {
            store.ready().await?;
            let (keys, saved) = tokio::try_join!(store.keys().ids(), store.providers().all())?;
            let mut servers = Vec::new();
            for server in saved {
                let models = match &server.models {
                    Some(models) => models::by_hand(&server.name, &server.kind, &server.base_url, models),
                    // A server that says itself what it has. While it is off there is nothing to choose.
                    None => {
                        let key = key_of_server(&store, &server).await?;
                        let asked = models::on_server(&server.name, &server.kind, &server.base_url, key.as_ref());
                        asked.await.unwrap_or_default()
                    }
                };
                servers.push((server.name, models));
            }
            let is_signed_in = match answers.account() {
                Some(account) => account.is_signed_in().await,
                None => false,
            };
            // Until Not Organic has said which models there are, the usual one can be asked.
            let account = is_signed_in.then(|| SignedIn {
                name: None,
                models: models::of(notorganic::ID).first().cloned().into_iter().collect(),
            });
            Ok::<_, Failure>(Connected { keys: keys.into_iter().collect(), servers, account })
        },
        cx,
    );
    cx.spawn(async move |cx: &mut AsyncApp| {
        let connected = reading.await?;
        let is_signed_in = connected.account.is_some();
        cx.update(|cx| {
            let before = cx.keating().connected.as_ref().and_then(|before| before.account.clone());
            let connected = Connected { account: connected.account.map(|new| before.unwrap_or(new)), ..connected };
            show(connected, cx);
            if is_signed_in {
                ask_account(asking, cx);
            }
        });
        Ok(())
    })
}

fn show(connected: Connected, cx: &mut App) {
    cx.update_global(|keating: &mut Keating, _| keating.connected = Some(connected));
    cx.refresh_windows();
}

/// Asks Not Organic who the learner is and which models they may ask. Nobody waits for it.
fn ask_account(answers: Arc<dyn Answers>, cx: &mut App) {
    let asking = work(
        async move {
            let account = answers.account()?;
            let (name, models) = tokio::join!(account.name(), account.models());
            Some(SignedIn { name, models })
        },
        cx,
    );
    cx.spawn(async move |cx: &mut AsyncApp| {
        let account = asking.await;
        cx.update(|cx| {
            // They may have signed out meanwhile.
            let connected = cx.keating().connected.clone().filter(|connected| connected.account.is_some());
            if let (Some(connected), Some(_)) = (connected, &account) {
                show(Connected { account, ..connected }, cx);
            }
        });
    })
    .detach();
}
