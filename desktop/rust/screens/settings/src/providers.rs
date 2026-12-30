//! Who can answer: the providers with their keys, the learner's own servers, and models they added by hand.

use std::{collections::HashMap, sync::Arc};

use gpui::{
    AnyElement, AnyView, App, Context, Entity, IntoElement, Render, SharedString, Task, WeakEntity, Window,
    base::input::InputEvent, component::input::InputState, div, prelude::*,
};
use keating_contracts::model::Model;
use keating_core::credentials::Persistence;
use keating_frame::{ActiveKeating as _, Place, browse, go, keys, models, sentence as in_words, work};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, Status, button, confirm, loading, named, rem, search_field, switch, text_field,
    words,
};
use keating_tutor::{
    models::{KeyCheck, Provider},
    notorganic,
};

use crate::{
    own_models::OwnModels,
    parts::{actions, editor, entry, landing, sentence},
    rows::{outcome, rows, status},
    servers::Servers,
};

/// More than anybody reads. The search finds the rest.
const MOST_SHOWN: usize = 60;
const FIRST: [&str; 3] = ["anthropic", "openai", "google"];

/// What is known about a saved key.
enum Trial {
    Running(#[expect(dead_code, reason = "dropping it stops the check")] Task<()>),
    Done(KeyCheck),
}

pub(crate) struct Providers {
    find: Entity<InputState>,
    /// The provider whose key can be changed now.
    open: Option<Arc<Provider>>,
    are_models_open: bool,
    key: Entity<InputState>,
    saving: Option<Task<()>>,
    problem: Option<SharedString>,
    trials: HashMap<String, Trial>,
    is_removing: bool,
    /// Whether keys are still there after a restart. Nothing until it is known.
    are_keys_kept: Option<bool>,
    servers: Entity<Servers>,
    own: Entity<OwnModels>,
    _asking: Task<()>,
}

pub(crate) fn open(window: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|cx| Providers::new(window, cx)).into()
}

impl Providers {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let find = cx.new(|cx| InputState::new(window, cx).placeholder("Search providers or models"));
        cx.subscribe(&find, |_, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        let store = cx.keating().store.clone();
        let asking = work(async move { store.keys().status().await }, cx);
        let asking = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let status = asking.await;
            this.update(cx, |page, cx| {
                page.are_keys_kept = status.ok().map(|status| status == Persistence::Encrypted);
                cx.notify();
            })
            .ok();
        });
        Self {
            find,
            open: None,
            are_models_open: false,
            key: cx.new(|cx| InputState::new(window, cx).masked(true)),
            saving: None,
            problem: None,
            trials: HashMap::new(),
            is_removing: false,
            are_keys_kept: None,
            servers: cx.new(Servers::new),
            own: cx.new(|_| OwnModels::new()),
            _asking: asking,
        }
    }

    fn manage(&mut self, provider: Arc<Provider>, window: &mut Window, cx: &mut Context<Self>) {
        let is_open = self.open.as_ref().is_some_and(|open| open.id == provider.id);
        self.open = (!is_open).then(|| provider.clone());
        (self.problem, self.are_models_open) = (None, false);
        let is_saved = has_key(&provider, cx);
        let placeholder = if is_saved {
            "A key is saved. Paste another to replace it.".to_owned()
        } else {
            format!("Paste your {} key", provider.name)
        };
        self.key = cx.new(|cx| InputState::new(window, cx).masked(true).placeholder(placeholder));
        cx.subscribe_in(&self.key, window, |page, _, event: &InputEvent, window, cx| match event {
            InputEvent::PressEnter { .. } => page.save(window, cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        if !is_open && !is_saved {
            self.key.update(cx, |key, cx| key.focus(window, cx));
        }
        cx.notify();
    }

    fn save(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(provider) = self.open.clone() else { return };
        let key = self.key.read(cx).value().trim().to_owned();
        if key.is_empty() || self.saving.is_some() {
            return;
        }
        self.problem = None;
        let saving = keys::connect(&provider.id, key, cx);
        self.saving = Some(cx.spawn_in(window, async move |this, cx| {
            let result = saving.await;
            this.update_in(cx, |page, window, cx| {
                page.saving = None;
                match result {
                    Ok(()) => {
                        // The key is never shown again.
                        page.key.update(cx, |key, cx| {
                            key.set_value("", window, cx);
                            key.set_placeholder("A key is saved. Paste another to replace it.", window, cx);
                        });
                        page.check(provider, cx);
                    }
                    Err(failure) => {
                        page.problem =
                            Some(in_words(failure, "The key could not be saved. It is still in the field. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn check(&mut self, provider: Arc<Provider>, cx: &mut Context<Self>) {
        let id = provider.id.clone();
        let checking = keys::check(&provider.id, cx);
        let checking = cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = checking.await;
            this.update(cx, |page, cx| {
                match result {
                    Ok(check) => drop(page.trials.insert(provider.id.clone(), Trial::Done(check))),
                    Err(failure) => {
                        page.trials.remove(provider.id.as_str());
                        page.problem = Some(in_words(failure, "The key could not be checked. Try again."));
                    }
                }
                cx.notify();
            })
            .ok();
        });
        self.trials.insert(id, Trial::Running(checking));
        cx.notify();
    }

    fn remove(&mut self, provider: Arc<Provider>, cx: &mut Context<Self>) {
        self.trials.remove(provider.id.as_str());
        let removing = keys::disconnect(&provider.id, cx);
        self.saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = removing.await;
            this.update(cx, |page, cx| {
                page.saving = None;
                page.problem =
                    result.err().map(|failure| in_words(failure, "The key could not be removed. Try again."));
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// What stands beside a provider.
    fn status(&self, provider: &Provider, cx: &App) -> (Status, &'static str) {
        if !has_key(provider, cx) {
            return (Status::Idle, "Needs a key");
        }
        match self.trials.get(provider.id.as_str()) {
            Some(Trial::Running(_)) => (Status::Attention, "Checking"),
            Some(Trial::Done(KeyCheck { is_accepted: Some(true), .. })) => (Status::Good, "Key works"),
            Some(Trial::Done(KeyCheck { is_accepted: Some(false), .. })) => (Status::Bad, "Key rejected"),
            Some(Trial::Done(_)) => (Status::Attention, "Couldn't verify"),
            None => (Status::Good, "Key saved"),
        }
    }

    fn provider(&self, provider: Arc<Provider>, matches: Vec<&Model>, cx: &mut Context<Self>) -> AnyElement {
        let is_open = self.open.as_ref().is_some_and(|open| open.id == provider.id);
        let count = provider.models().len();
        let (dot, state) = self.status(&provider, cx);
        let manage = button("manage", "Manage")
            .ghost()
            .expanded(is_open)
            .named(format!("Manage {}, {state}", provider.name))
            .on_click(cx.listener({
                let provider = provider.clone();
                move |page, _, window, cx| page.manage(provider.clone(), window, cx)
            }));
        let about = format!("{count} model{}", if count == 1 { "" } else { "s" });
        let line = entry(
            Glyph::Server,
            provider.name.clone(),
            about,
            [status(dot, state, cx).into_any_element(), manage.into_any_element()],
            cx,
        );
        div()
            .id(SharedString::from(provider.id.clone()))
            .child(line)
            .when(is_open, |this| this.child(self.editor(provider, matches, cx)))
            .into_any_element()
    }

    fn editor(&self, provider: Arc<Provider>, matches: Vec<&Model>, cx: &mut Context<Self>) -> impl IntoElement {
        let has_key = has_key(&provider, cx);
        let is_busy = self.saving.is_some();
        let is_checking = matches!(self.trials.get(provider.id.as_str()), Some(Trial::Running(_)));
        let nothing_written = self.key.read(cx).value().trim().is_empty();
        let result = match self.trials.get(provider.id.as_str()) {
            Some(Trial::Done(check)) if has_key => Some((
                match check.is_accepted {
                    Some(true) => Status::Good,
                    Some(false) => Status::Bad,
                    None => Status::Attention,
                },
                SharedString::from(check.sentence),
            )),
            _ => None,
        };
        let problem = self.problem.clone().map(|problem| (Status::Bad, problem));
        let mut buttons = vec![
            button("save-key", if is_busy { "Saving" } else { "Save key" })
                .accent()
                .disabled(is_busy || nothing_written)
                .on_click(cx.listener(|page, _, window, cx| page.save(window, cx)))
                .into_any_element(),
        ];
        if has_key {
            buttons.push(
                button("check-key", if is_checking { "Checking" } else { "Check key" })
                    .line()
                    .disabled(is_checking || is_busy)
                    .on_click(cx.listener({
                        let provider = provider.clone();
                        move |page, _, _, cx| page.check(provider.clone(), cx)
                    }))
                    .into_any_element(),
            );
            buttons.push(
                button("remove-key", "Remove key")
                    .ghost()
                    .named(format!("Remove the {} key", provider.name))
                    .disabled(is_busy)
                    .on_click(cx.listener(|page, _, _, cx| {
                        page.is_removing = true;
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        buttons.push(
            button("key-page", "Get a key")
                .ghost()
                .after(Glyph::Ext)
                .on_click({
                    let page = provider.key_page.clone();
                    move |_, _, cx| browse(&page, cx)
                })
                .into_any_element(),
        );
        let catalogue = models_list(
            &provider.name,
            &matches,
            self.are_models_open,
            cx.listener(|page, _, _, cx| {
                page.are_models_open = !page.are_models_open;
                cx.notify();
            }),
            cx,
        );
        editor(cx)
            .child(text_field(format!("{} API key", provider.name), &self.key).disabled(is_busy))
            .child(actions(buttons))
            .children(result.into_iter().chain(problem).map(|(dot, sentence)| outcome(dot, sentence, cx)))
            .when(has_key, |this| this.child(shown_switch(&provider.id, cx)))
            .child(catalogue)
    }
}

/// Whether a provider's models are offered in a lesson.
pub(crate) fn shown_switch(provider: &str, cx: &App) -> impl IntoElement + use<> {
    let id = provider.to_owned();
    switch("shown", "Show in model picker", models::is_shown(provider, cx), move |is_shown, _, cx| {
        models::set_shown(&id, is_shown, cx);
    })
}

/// The names of models, behind a button that says how many there are.
pub(crate) fn models_list(
    owner: &str,
    models: &[&Model],
    is_open: bool,
    toggle: impl Fn(&gpui::ClickEvent, &mut Window, &mut App) + 'static,
    cx: &App,
) -> gpui::Div {
    let of = cx.colours();
    let count = models.len();
    let label = format!("{count} model{}", if count == 1 { "" } else { "s" });
    let more = count.saturating_sub(MOST_SHOWN);
    let line = |model: &&Model| {
        div()
            .flex()
            .flex_wrap()
            .gap_x(rem(0.4))
            .child(words(model.name().to_owned()).ui(0.5769, cx))
            .when(model.id() != model.name(), |this| {
                this.child(div().mono(0.49, cx).text_color(of.ink_faint).child(model.id().to_owned()))
            })
    };
    div()
        .flex()
        .flex_col()
        .items_start()
        .gap(rem(0.3))
        .child(
            button("models", label.clone())
                .named(format!("{label} of {owner}"))
                .ghost()
                .small()
                .expanded(is_open)
                .on_click(toggle),
        )
        .when(is_open, |this| {
            this.child(
                div()
                    .id("model-names")
                    .w_full()
                    .max_h(rem(10.0))
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .gap(rem(0.2))
                    .children(models.iter().take(MOST_SHOWN).map(line)),
            )
            .when(more > 0, |this| {
                this.child(sentence(format!("{more} more. The search above finds them by name."), cx))
            })
        })
}

fn has_key(provider: &Provider, cx: &App) -> bool {
    cx.keating().connected.as_ref().is_some_and(|connected| connected.keys.contains(&provider.id))
}

/// The providers in the order of the web app: those that can answer first, then the best known, then by name.
fn in_order(cx: &App) -> Vec<Arc<Provider>> {
    let mut all = keating_tutor::models::providers();
    let rank = |provider: &Provider| FIRST.iter().position(|id| *id == provider.id).unwrap_or(FIRST.len());
    all.sort_by_key(|provider| (!has_key(provider, cx), rank(provider), provider.name.to_lowercase()));
    all
}

impl Render for Providers {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let query = self.find.read(cx).value().trim().to_lowercase();
        let is_named = |name: &str| query.is_empty() || name.to_lowercase().contains(&query);
        let is_reading = cx.keating().connected.is_none();
        let account = is_named("Not Organic hosted account").then(|| {
            let connected = cx.keating().connected.as_ref();
            let signed_in = connected.filter(|connected| connected.account.is_some());
            let about = match signed_in.map(|connected| connected.account_name.as_deref()) {
                Some(Some(name)) => format!("Hosted · signed in as {name}"),
                Some(None) => "Hosted · signed in".to_owned(),
                None => "Hosted · Not Organic account".to_owned(),
            };
            let state =
                if signed_in.is_some() { (Status::Good, "Connected") } else { (Status::Idle, "Not connected yet") };
            let to = |_: &gpui::ClickEvent, window: &mut Window, cx: &mut App| {
                go(Place::new(crate::SCREEN.path, "models.account"), window, cx);
            };
            let open = button("your-account", "Your account").ghost().after(Glyph::Right).on_click(to);
            entry(
                Glyph::Person,
                format!("Keating ({})", notorganic::NAME),
                about,
                [status(state.0, state.1, cx).into_any_element(), open.into_any_element()],
                cx,
            )
            .into_any_element()
        });
        let all = in_order(cx);
        let found = all.iter().filter_map(|provider| {
            let is_whole = is_named(&provider.name) || is_named(&provider.id);
            let models = provider.models().iter();
            let matches: Vec<_> =
                models.filter(|model| is_whole || is_named(&format!("{} {}", model.name(), model.id()))).collect();
            (is_whole || !matches.is_empty()).then(|| (provider.clone(), matches))
        });
        let found: Vec<_> = found.collect();
        let found = found.into_iter().map(|(provider, matches)| self.provider(provider, matches, cx));
        let list: Vec<_> = account.into_iter().chain(found).collect();
        let kept = match self.are_keys_kept {
            Some(true) => {
                "API keys and sign-ins are encrypted using your system keyring. Keating never shows a key again."
            }
            Some(false) => {
                "Your system keyring is unavailable. Keys and sign-ins stay in memory until you quit Keating; paste \
                 them again after restarting."
            }
            None => "Keys and sign-ins stay on this computer.",
        };
        let view = cx.weak_entity();
        let removing = self.open.clone().filter(|_| self.is_removing).map(|provider| {
            confirm(
                "remove-key",
                format!("Remove the {} key?", provider.name),
                "Models using this provider key will need another credential.",
                "Remove key",
                move |is_sure, _, cx| {
                    view.update(cx, |page, cx| {
                        page.is_removing = false;
                        if is_sure {
                            page.remove(provider.clone(), cx);
                        }
                        cx.notify();
                    })
                    .ok();
                },
            )
        });
        div()
            .flex()
            .flex_col()
            .gap(rem(0.55))
            .child(
                landing("cloud-providers", cx)
                    .flex()
                    .flex_col()
                    .gap(rem(0.45))
                    .child(sentence(kept, cx))
                    .child(search_field("Search providers and models", &self.find)),
            )
            .when(is_reading, |this| this.child(div().flex().child(loading("Checking provider connections", cx))))
            .when(list.is_empty(), |this| this.child(sentence(format!("No provider or model matches “{query}”."), cx)))
            .when(!list.is_empty(), |this| {
                this.child(
                    named("providers", gpui::Role::Region, "Providers")
                        .max_h(rem(20.0))
                        .overflow_y_scroll()
                        .child(rows(list, cx)),
                )
            })
            .child(self.servers.clone())
            .child(self.own.clone())
            .children(removing)
    }
}
