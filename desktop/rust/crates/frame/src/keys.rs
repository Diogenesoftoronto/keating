//! Which model providers the learner has connected, and the way to their keys.

use std::{collections::BTreeSet, sync::Arc};

use gpui::{App, AsyncApp, BorrowAppContext as _, Task};
use keating_contracts::model::Model;
use keating_core::failure::{Failure, Result};
use keating_store::Store;
use keating_tutor::{
    answers::{Answers, Boxed},
    models,
    network::{Direct, Key, Keys, Patience},
};

use crate::{ActiveKeating as _, Keating, work};

/// What a learner can ask: providers with a key, and servers they added themselves.
#[derive(Default, Clone)]
pub struct Connected {
    pub keys: BTreeSet<String>,
    /// The name of each server, and its models.
    pub servers: Vec<(String, Vec<Model>)>,
}

/// The tutor that asks the providers themselves, with the learner's keys.
pub fn answers(store: &Store) -> Result<Arc<dyn Answers>> {
    Ok(Arc::new(Direct::new(Arc::new(StoredKeys(store.clone())), Patience::default())?))
}

/// What a server on the learner's own computer is told when they saved no key for it. Most of them need none and do not
/// look at it, but the protocol wants one.
const NEEDS_NONE: &str = "none";

struct StoredKeys(Store);

impl Keys for StoredKeys {
    fn key<'a>(&'a self, provider: &'a str) -> Boxed<'a, Result<Option<Key>>> {
        Box::pin(async move {
            // The web app keeps the key of a learner's own server beside its address.
            let servers = self.0.providers().all().await?;
            if let Some(server) = servers.iter().find(|server| server.name == provider) {
                return Ok(Some(Key::new(server.key_beside_it().unwrap_or(NEEDS_NONE))));
            }
            Ok(self.0.keys().get(provider).await?.map(Key::new))
        })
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

/// Reads again who is connected, and draws what depends on it.
pub(crate) fn refresh(cx: &mut App) -> Task<Result<()>> {
    let store = cx.keating().store.clone();
    let reading = work(
        async move {
            store.ready().await?;
            let (keys, saved) = tokio::try_join!(store.keys().ids(), store.providers().all())?;
            let mut servers = Vec::new();
            for server in saved {
                let models = match server.models {
                    Some(models) => models,
                    // A server that says itself what it has. While it is off there is nothing to choose.
                    None => {
                        models::on_server(&server.name, &server.kind, &server.base_url, None).await.unwrap_or_default()
                    }
                };
                servers.push((server.name, models));
            }
            Ok::<_, Failure>(Connected { keys: keys.into_iter().collect(), servers })
        },
        cx,
    );
    cx.spawn(async move |cx: &mut AsyncApp| {
        let connected = reading.await?;
        cx.update(|cx| {
            cx.update_global(|keating: &mut Keating, _| keating.connected = Some(connected));
            cx.refresh_windows();
        });
        Ok(())
    })
}
