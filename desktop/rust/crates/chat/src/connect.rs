//! Before the first lesson: who should answer. The learner signs in with their account, pastes a key, or downloads a
//! tutor for their computer.

use std::sync::Arc;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, EventEmitter, IntoElement, Render, SharedString, Subscription, Task,
    WeakEntity, Window, base::input::InputEvent, component::input::InputState, div, prelude::*, relative,
};
use keating_contracts::model::Model;
use keating_core::{failure::Result, offline::size_in_words};
use keating_frame::{
    ActiveKeating as _, browse, keys,
    offline::{self, OfflineTutors, UseTutor},
    sentence,
};
use keating_kit::{
    Dress as _, Entry, Glyph, alarm, button, card, door, doors, eyebrow, hint, icon_button, item, loading, menu, rem,
    text_field, warning, words,
};
use keating_tutor::{
    models::{self, Provider},
    notorganic,
    offline::ID as OFFLINE,
};

/// With whom the learner wants to talk.
#[derive(Clone, Copy, PartialEq)]
enum With {
    Keating,
    OwnKey,
    ThisComputer,
}

/// Asks who should answer, and connects them. The lesson shows this as a card.
pub struct Connect {
    is_card: bool,
    with: With,
    provider: Arc<Provider>,
    key: Entity<InputState>,
    /// The field for an invite, once the learner says that they have one.
    invite: Option<Entity<InputState>>,
    problem: Option<SharedString>,
    /// Saves the key, or waits for the browser.
    waiting: Option<Task<()>>,
    offline: Entity<OfflineTutors>,
    _typing: Subscription,
}

pub enum ConnectEvent {
    /// This model can answer now.
    Connected(Model),
    /// The learner stays with whom they have.
    Closed,
}

impl EventEmitter<ConnectEvent> for Connect {}

const NOT_SIGNED_IN: &str =
    "Sign-in didn’t finish, so you’re not signed in yet. Try again, or choose your own provider.";

/// Says which sign-ins of the older app are of no use here.
fn left_behind<'a>(keys: impl IntoIterator<Item = &'a String>) -> Option<String> {
    match &models::unusable_sign_ins(keys)[..] {
        [] => None,
        [name] => Some(format!("Your sign-in with {name} stays in the older app. Here you need a key.")),
        [names @ .., last] => {
            let names = names.join(", ");
            Some(format!("Your sign-ins with {names} and {last} stay in the older app. Here you need a key."))
        }
    }
}

impl Connect {
    /// `wanted` is the model that cannot answer yet, when there is one: it needs a key, or it has to be downloaded.
    pub fn new(wanted: Option<Model>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let key = cx.new(|cx| InputState::new(window, cx).masked(true).placeholder("Paste your key"));
        let typing = cx.subscribe(&key, |connect, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                connect.save(cx);
            }
        });
        let provider = wanted.as_ref().and_then(|model| models::provider(model.provider()));
        let tutor = wanted.filter(|model| model.provider() == OFFLINE);
        let keating = cx.keating();
        let is_signed_in = keating.connected.as_ref().is_some_and(|connected| connected.account.is_some());
        let may_sign_in = keating.account.is_some() && !is_signed_in;
        // A learner who began with a download comes back to it.
        let is_downloading = offline::tutors(cx).iter().any(|(_, status)| status.downloading);
        let with = if tutor.is_some() || (is_downloading && provider.is_none()) {
            With::ThisComputer
        } else if may_sign_in && provider.is_none() {
            With::Keating
        } else {
            With::OwnKey
        };
        let offline = cx.new(|cx| OfflineTutors::new(tutor, |_, _| Some("Use this tutor"), cx));
        cx.subscribe(&offline, |_, _, UseTutor(model), cx| cx.emit(ConnectEvent::Connected(model.clone()))).detach();
        let mut connect = Self {
            is_card: true,
            with,
            provider: provider.unwrap_or_else(|| models::providers()[0].clone()),
            key,
            invite: None,
            problem: None,
            waiting: None,
            offline,
            _typing: typing,
        };
        connect.turn_to(with, cx);
        connect
    }

    /// Only the ways to connect, for a page that has a heading of its own.
    pub fn without_card(mut self) -> Self {
        self.is_card = false;
        self
    }

    fn turn_to(&mut self, with: With, cx: &mut Context<Self>) {
        self.with = with;
        self.problem = None;
        if with == With::OwnKey {
            // Until the key is there, the newest models are too.
            keating_frame::models::refresh(false, cx).detach();
        }
        self.cancel(cx);
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let key = self.key.read(cx).value().trim().to_owned();
        if key.is_empty() {
            self.problem = Some("Paste the key first. You find it on the provider's own page.".into());
            return cx.notify();
        }
        let saving = keys::connect(&self.provider.id, key, cx);
        self.wait_for(saving, self.provider.id.clone(), "The key could not be saved. Try again.", cx);
    }

    /// Opens the page for it in the learner's browser, and waits until they are back.
    pub(crate) fn sign_in(&mut self, cx: &mut Context<Self>) {
        self.with = With::Keating;
        let invite = self.invite.as_ref().map(|invite| invite.read(cx).value().trim().to_owned());
        let signing = keys::sign_in(invite.filter(|invite| !invite.is_empty()), cx);
        self.wait_for(signing, notorganic::ID.to_owned(), NOT_SIGNED_IN, cx);
    }

    /// Then the first model of this provider can answer.
    fn wait_for(&mut self, task: Task<Result<()>>, provider: String, or_else: &'static str, cx: &mut Context<Self>) {
        self.problem = None;
        self.waiting = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = task.await;
            this.update(cx, |connect, cx| {
                connect.waiting = None;
                match (result, models::of(&provider).first()) {
                    (Ok(()), Some(model)) => cx.emit(ConnectEvent::Connected(model.clone())),
                    (Ok(()), None) => cx.emit(ConnectEvent::Closed),
                    (Err(failure), _) => connect.problem = Some(sentence(failure, or_else)),
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// Whether it saves a key, or waits until the learner is back from their browser.
    pub fn is_waiting(&self) -> bool {
        self.waiting.is_some()
    }

    /// Gives up what it waits for.
    fn cancel(&mut self, cx: &mut Context<Self>) {
        self.waiting = None;
        cx.notify();
    }

    fn account(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.waiting.is_some() {
            return div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.35))
                .child(loading("Waiting for your browser", cx))
                .child(hint("Sign in on the page that opened there. Then come back here.", cx))
                .child(
                    button("cancel-sign-in", "Cancel")
                        .small()
                        .on_click(cx.listener(|connect, _, _, cx| connect.cancel(cx))),
                )
                .into_any_element();
        }
        let connected = cx.keating().connected.as_ref();
        if connected.is_some_and(|connected| connected.account.is_some()) {
            return hint("You are signed in.", cx).into_any_element();
        }
        let ask_for_invite = button("have-invite", "I have an invite code").ghost().small().on_click(cx.listener(
            |connect, _, window, cx| {
                let invite = cx.new(|cx| InputState::new(window, cx));
                invite.update(cx, |invite, cx| invite.focus(window, cx));
                connect.invite = Some(invite);
                cx.notify();
            },
        ));
        div()
            .flex()
            .flex_col()
            .items_start()
            .gap(rem(0.35))
            .children(self.invite.as_ref().map(|invite| text_field("Invite code", invite)))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.4))
                    .child(
                        button("sign-in", "Sign in or create an account")
                            .accent()
                            .glyph(Glyph::Signin)
                            .on_click(cx.listener(|connect, _, _, cx| connect.sign_in(cx))),
                    )
                    .when(self.invite.is_none(), |this| this.child(ask_for_invite)),
            )
            .child(hint("This opens a page of Not Organic in your browser.", cx))
            .into_any_element()
    }

    fn own_key(&self, cx: &mut Context<Self>) -> AnyElement {
        let view = cx.weak_entity();
        let choices = models::providers().into_iter().map(|provider| {
            let view = view.clone();
            let (name, is_chosen) = (provider.name.clone(), provider.id == self.provider.id);
            let choose = item(name, move |_, cx| {
                view.update(cx, |connect, cx| {
                    connect.provider = provider.clone();
                    connect.problem = None;
                    cx.notify();
                })
                .ok();
            });
            Entry::from(choose.chosen(is_chosen))
        });
        let page = self.provider.key_page.clone();
        let connected = cx.keating().connected.as_ref();
        let keeps_keys = connected.is_none_or(|connected| connected.keeps_keys);
        let left_behind = connected.and_then(|connected| left_behind(&connected.keys));
        let is_saving = self.waiting.is_some();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .children(left_behind.map(|remark| hint(remark, cx)))
            .child(
                menu(
                    "provider",
                    "Provider",
                    button("provider-button", self.provider.name.clone()).after(Glyph::Chev),
                    choices.collect::<Vec<_>>(),
                )
                .to_the_right(),
            )
            .child(text_field("API key", &self.key))
            .child(if keeps_keys {
                hint("The key stays on this computer, encrypted by your system's keyring.", cx).into_any_element()
            } else {
                let forgets = "Your system's keyring is not open, so Keating forgets the key when you close the app.";
                warning(forgets, cx).into_any_element()
            })
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.4))
                    .child(
                        button("connect", if is_saving { "Connecting" } else { "Connect" })
                            .accent()
                            .disabled(is_saving)
                            .on_click(cx.listener(|connect, _, _, cx| connect.save(cx))),
                    )
                    .child(
                        button("key-page", "Where do I get a key?")
                            .ghost()
                            .after(Glyph::Ext)
                            .on_click(move |_, _, cx| browse(&page, cx)),
                    ),
            )
            .into_any_element()
    }
}

impl Render for Connect {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let keating = cx.keating().account.is_some().then(|| {
            let usual = models::of(notorganic::ID).first().map(|model| model.name().to_owned()).unwrap_or_default();
            let door = door(With::Keating, "Use Keating", format!("{usual} · Hosted · Needs an account"));
            door.room(self.account(cx))
        });
        let own = door(With::OwnKey, "Bring your own key", "Your provider, your choice of model");
        let offline = self.offline.read(cx).tutor(cx).map(|(_, status)| {
            let what = if status.installed {
                "On this computer".to_owned()
            } else {
                format!("Optional {} download", size_in_words(status.total_bytes))
            };
            let door = door(With::ThisComputer, "Use an offline tutor", format!("{what} · No account needed"));
            door.room(self.offline.clone())
        });
        let own_key = self.own_key(cx);
        let ways = if keating.is_some() || offline.is_some() {
            let view = cx.weak_entity();
            let all = keating.into_iter().chain([own.room(own_key)]).chain(offline);
            doors("with", "Who should answer?", all, self.with, move |with, _, cx| {
                view.update(cx, |connect, cx| connect.turn_to(with, cx)).ok();
            })
            .into_any_element()
        } else {
            own_key
        };
        let problem = self.problem.clone().map(|problem| alarm(problem, cx));
        if !self.is_card {
            return div().flex().flex_col().gap(rem(0.5)).child(ways).children(problem).into_any_element();
        }
        let has_somebody = keating_frame::models::chosen(cx).is_some();
        let close = has_somebody.then(|| {
            let close = icon_button("close-connect", Glyph::X, "Not now").small();
            close.on_click(cx.listener(|_, _, _, cx| cx.emit(ConnectEvent::Closed)))
        });
        card()
            .hard()
            .w_full()
            .gap(rem(0.5))
            .child(
                div().flex().items_center().justify_between().child(eyebrow("Who should answer?", cx)).children(close),
            )
            .child(
                words("Keating asks a language model for you. You can choose another one later.")
                    .ui(0.625, cx)
                    .line_height(relative(1.5)),
            )
            .child(ways)
            .children(problem)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::left_behind;

    #[test]
    fn old_sign_ins_are_named_in_one_sentence() {
        let says = |keys: &[&str]| left_behind(&keys.iter().map(|key| (*key).to_owned()).collect::<Vec<_>>());
        assert_eq!(says(&["openai", "oauth:somebody-else"]), None);
        let one = "Your sign-in with ChatGPT stays in the older app. Here you need a key.";
        assert_eq!(says(&["oauth:openai-codex", "openai"]).unwrap(), one);
        let all = "Your sign-ins with Claude, GitHub Copilot and ChatGPT stay in the older app. Here you need a key.";
        assert_eq!(says(&["oauth:anthropic", "oauth:github-copilot", "oauth:openai-codex"]).unwrap(), all);
    }
}
