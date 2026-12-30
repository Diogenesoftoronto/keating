//! Servers of the learner's own, on this computer or elsewhere.

use gpui::{
    AnyElement, App, Context, Entity, IntoElement, Render, SharedString, Task, WeakEntity, Window,
    base::input::InputEvent, component::input::InputState, div, prelude::*,
};
use keating_frame::{ActiveKeating as _, keys, sentence as in_words, work};
use keating_kit::{
    Entry, Glyph, Status, button, checkbox, choice, confirm, icon_button, item, menu, rem, select, sheet, text_field,
};
use keating_store::providers::Provider;
use keating_tutor::models as known;

use crate::{
    parts::{actions, editor, entry, labelled, part, sentence},
    providers::{models_list, shown_switch},
    rows::{outcome, rows, status},
};

/// The kinds, in the words of the web app, and where such a server usually is.
pub(crate) const KINDS: [(&str, &str, &str); 9] = [
    ("ollama", "Ollama", "http://localhost:11434"),
    ("llama.cpp", "llama.cpp", "http://localhost:8080"),
    ("vllm", "vLLM", "http://localhost:8000"),
    ("lmstudio", "LM Studio", "http://localhost:1234"),
    ("gateway", "AI Gateway", "http://localhost:8080"),
    ("openai-completions", "OpenAI Completions Compatible", ""),
    ("openai-responses", "OpenAI Responses Compatible", ""),
    ("anthropic-messages", "Anthropic Messages Compatible (including Inkling)", ""),
    ("synthetic", "Synthetic (OpenAI Compatible)", "https://api.synthetic.new/openai/v1"),
];
const GATEWAYS: [(&str, &str, &str); 4] = [
    ("bifrost", "Bifrost", "http://localhost:8080"),
    ("plexus", "Plexus", ""),
    ("litellm", "LiteLLM", "http://localhost:4000"),
    ("generic", "Other OpenAI-compatible gateway", ""),
];
const INKLING: (&str, &str) =
    ("Thinking Machines", "https://tinker.thinkingmachines.dev/services/tinker-prod/anthropic/api");

/// What is written about a server while it is added or changed.
struct Form {
    server: Provider,
    /// What it was before the change.
    before: Option<Provider>,
    name: Entity<InputState>,
    address: Entity<InputState>,
    key: Entity<InputState>,
    has_key: bool,
    forgets_key: bool,
    problem: Option<SharedString>,
}

pub(crate) struct Servers {
    /// Nothing until they are read.
    saved: Option<Vec<Provider>>,
    form: Option<Form>,
    /// Which one lies open, by id.
    open: Option<String>,
    are_models_open: bool,
    removing: Option<Provider>,
    busy: Option<Task<()>>,
    remark: Option<(Status, SharedString)>,
    _reading: Task<()>,
}

impl Servers {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self {
            saved: None,
            form: None,
            open: None,
            are_models_open: false,
            removing: None,
            busy: None,
            remark: None,
            _reading: Self::read(cx),
        }
    }

    fn read(cx: &mut Context<Self>) -> Task<()> {
        let store = cx.keating().store.clone();
        let reading = work(async move { store.providers().all().await }, cx);
        cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = reading.await;
            this.update(cx, |servers, cx| {
                match result {
                    Ok(saved) => servers.saved = Some(saved),
                    Err(failure) => {
                        let why = in_words(failure, "Your servers could not be read. Open this page again to retry.");
                        servers.remark = Some((Status::Bad, why));
                    }
                }
                cx.notify();
            })
            .ok();
        })
    }

    fn add(&mut self, kind: &str, window: &mut Window, cx: &mut Context<Self>) {
        let mut server = Provider::new("", kind, usual_address(kind));
        server.set_gateway((kind == "gateway").then_some("bifrost"));
        self.fill(server, None, window, cx);
    }

    fn edit(&mut self, server: Provider, window: &mut Window, cx: &mut Context<Self>) {
        self.fill(server.clone(), Some(server), window, cx);
    }

    fn fill(&mut self, server: Provider, before: Option<Provider>, window: &mut Window, cx: &mut Context<Self>) {
        let mut field = |text: &str, placeholder: &'static str| {
            let text = text.to_owned();
            cx.new(|cx| {
                let mut state = InputState::new(window, cx).placeholder(placeholder);
                state.set_value(text, window, cx);
                state
            })
        };
        let name = field(&server.name, "e.g., My Ollama Server");
        let address = field(&server.base_url, "e.g., http://localhost:11434");
        let has_key = before.is_some() && has_key(&server, cx);
        let placeholder =
            if has_key { "A key is saved. Paste another to replace it." } else { "Leave empty if not required" };
        let key = cx.new(|cx| InputState::new(window, cx).masked(true).placeholder(placeholder));
        for field in [&name, &address, &key] {
            cx.subscribe_in(field, window, |servers, _, event: &InputEvent, window, cx| {
                match (event, &mut servers.form) {
                    (InputEvent::PressEnter { .. }, _) => servers.save_form(window, cx),
                    (InputEvent::Change, Some(form)) => {
                        form.problem = None;
                        cx.notify();
                    }
                    _ => {}
                }
            })
            .detach();
        }
        self.form = Some(Form { server, before, name, address, key, has_key, forgets_key: false, problem: None });
        self.remark = None;
        cx.notify();
    }

    /// Another kind of server brings its usual address, unless the learner wrote one.
    fn choose_kind(&mut self, kind: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(form) = &mut self.form else { return };
        form.server.kind = kind.to_owned();
        form.server.set_gateway((kind == "gateway").then_some("bifrost"));
        form.suggest(usual_address(kind), window, cx);
        cx.notify();
    }

    fn choose_gateway(&mut self, gateway: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(form) = &mut self.form else { return };
        form.server.set_gateway(Some(gateway));
        let address = GATEWAYS.iter().find(|(id, ..)| *id == gateway).map_or("", |(.., address)| address);
        form.suggest(address, window, cx);
        cx.notify();
    }

    fn save_form(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let saved = self.saved.clone().unwrap_or_default();
        let Some(form) = &mut self.form else { return };
        if self.busy.is_some() {
            return;
        }
        form.server.name = form.name.read(cx).value().trim().to_owned();
        form.server.base_url = form.address.read(cx).value().trim().to_owned();
        form.problem = problem(&form.server, &saved).map(Into::into);
        cx.notify();
        if form.problem.is_some() {
            return;
        }
        let key = form.key.read(cx).value().trim().to_owned();
        let key = if form.forgets_key { Some(String::new()) } else { Some(key).filter(|key| !key.is_empty()) };
        let (server, before) = (form.server.clone(), form.before.clone());
        self.save(server, key, before, window, cx);
    }

    fn save(
        &mut self,
        server: Provider,
        key: Option<String>,
        before: Option<Provider>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let name = server.name.clone();
        let saving = keys::save_server(server, key, before, cx);
        self.remark = None;
        self.busy = Some(cx.spawn_in(window, async move |this, cx| {
            let result = saving.await;
            this.update_in(cx, |servers, _, cx| {
                servers.busy = None;
                match result {
                    Ok(problem) => {
                        servers.form = None;
                        servers.remark = Some(match problem {
                            Some(problem) => (Status::Attention, format!("{name}: {problem}").into()),
                            None => (Status::Good, format!("{name} is saved.").into()),
                        });
                        servers._reading = Self::read(cx);
                    }
                    Err(failure) => {
                        let why = in_words(failure, "The server could not be saved. Try again.");
                        match &mut servers.form {
                            Some(form) => form.problem = Some(why),
                            None => servers.remark = Some((Status::Bad, why)),
                        }
                    }
                }
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn remove(&mut self, server: &Provider, cx: &mut Context<Self>) {
        let removing = keys::remove_server(server, cx);
        self.busy = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = removing.await;
            this.update(cx, |servers, cx| {
                servers.busy = None;
                servers.remark = result
                    .err()
                    .map(|failure| (Status::Bad, in_words(failure, "The server could not be removed. Try again.")));
                servers._reading = Self::read(cx);
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn server(&self, server: &Provider, cx: &mut Context<Self>) -> AnyElement {
        let is_open = self.open.as_deref() == Some(server.id.as_str());
        let kind = match server.gateway() {
            Some(gateway) if server.kind == "gateway" => {
                format!(
                    "{} gateway",
                    GATEWAYS.iter().find(|(id, ..)| *id == gateway).map_or(gateway, |(_, name, _)| name)
                )
            }
            _ => KINDS.iter().find(|(id, ..)| *id == server.kind).map_or(&*server.kind, |(_, name, _)| name).to_owned(),
        };
        let models = server.models.as_deref().unwrap_or_default();
        let key = if has_key(server, cx) { " · Key saved" } else { "" };
        let count = models.len();
        let state = format!("{count} model{}{key}", if count == 1 { "" } else { "s" });
        let dot = if count == 0 { Status::Attention } else { Status::Good };
        let id = server.id.clone();
        let manage = button("manage", "Manage")
            .ghost()
            .expanded(is_open)
            .named(format!("Manage {}, {state}", server.name))
            .on_click(cx.listener(move |servers, _, _, cx| {
                servers.open = (!is_open).then(|| id.clone());
                servers.are_models_open = false;
                cx.notify();
            }));
        let line = entry(
            Glyph::Server,
            server.name.clone(),
            format!("{kind} · {}", server.base_url),
            [status(dot, state, cx).into_any_element(), manage.into_any_element()],
            cx,
        );
        div()
            .id(SharedString::from(server.id.clone()))
            .child(line)
            .when(is_open, |this| this.child(self.more(server, cx)))
            .into_any_element()
    }

    fn more(&self, server: &Provider, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let models: Vec<_> = server.models.iter().flatten().collect();
        let is_busy = self.busy.is_some();
        let (again, changed, gone) = (server.clone(), server.clone(), server.clone());
        let buttons = [
            button("ask-again", if is_busy { "Asking" } else { "Check connection" })
                .line()
                .disabled(is_busy)
                .on_click(
                    cx.listener(move |servers, _, window, cx| servers.save(again.clone(), None, None, window, cx)),
                )
                .into_any_element(),
            icon_button("edit", Glyph::Edit, "Edit provider")
                .on_click(cx.listener(move |servers, _, window, cx| servers.edit(changed.clone(), window, cx)))
                .into_any_element(),
            icon_button("delete", Glyph::Trash, "Delete provider")
                .disabled(is_busy)
                .on_click(cx.listener(move |servers, _, _, cx| {
                    servers.removing = Some(gone.clone());
                    cx.notify();
                }))
                .into_any_element(),
        ];
        let list = models_list(
            &server.name,
            &models,
            self.are_models_open,
            cx.listener(|servers, _, _, cx| {
                servers.are_models_open = !servers.are_models_open;
                cx.notify();
            }),
            cx,
        );
        editor(cx).child(actions(buttons)).child(shown_switch(&server.name, cx)).child(list)
    }

    fn form(&self, form: &Form, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let is_busy = self.busy.is_some();
        let view = cx.weak_entity();
        let (of_kind, of_gateway) = (view.clone(), view.clone());
        let kinds = KINDS.map(|(id, name, _)| choice(id, name));
        let kind = KINDS.iter().find(|(id, ..)| *id == form.server.kind).map_or("openai-completions", |(id, ..)| id);
        let kinds = select("kind", "Provider type", kinds, kind, move |kind, window, cx| {
            of_kind.update(cx, |servers, cx| servers.choose_kind(kind, window, cx)).ok();
        });
        let gateway = (kind == "gateway").then(|| {
            let now = form.server.gateway().unwrap_or("generic");
            let now = GATEWAYS.iter().find(|(id, ..)| *id == now).map_or("generic", |(id, ..)| id);
            let kinds = GATEWAYS.map(|(id, name, _)| choice(id, name));
            select("gateway", "Gateway kind", kinds, now, move |gateway, window, cx| {
                of_gateway.update(cx, |servers, cx| servers.choose_gateway(gateway, window, cx)).ok();
            })
        });
        let inkling = (kind == "anthropic-messages").then(|| {
            div()
                .flex()
                .flex_col()
                .items_start()
                .gap(rem(0.3))
                .child(sentence(
                    "Thinking Machines Inkling uses this protocol. Its model ID is thinkingmachines/Inkling; add it \
                     under My models after saving the provider.",
                    cx,
                ))
                .child(button("inkling", "Use Inkling defaults").ghost().small().on_click(cx.listener(
                    |servers, _, window, cx| {
                        if let Some(form) = &servers.form {
                            form.name.update(cx, |name, cx| name.set_value(INKLING.0, window, cx));
                            form.address.update(cx, |address, cx| address.set_value(INKLING.1, window, cx));
                        }
                    },
                )))
        });
        let of_forget = view.clone();
        let forget = form.has_key.then(|| {
            checkbox("forget", "Remove the saved key", form.forgets_key, move |forgets, _, cx| {
                of_forget
                    .update(cx, |servers, cx| {
                        if let Some(form) = &mut servers.form {
                            form.forgets_key = forgets;
                        }
                        cx.notify();
                    })
                    .ok();
            })
        });
        let title = if form.before.is_some() { "Edit provider" } else { "Add provider" };
        sheet("server", title, move |_, cx| {
            view.update(cx, |servers, cx| {
                servers.form = None;
                cx.notify();
            })
            .ok();
        })
        .child(
            div()
                .flex()
                .flex_col()
                .gap(rem(0.55))
                .child(text_field("Provider name", &form.name))
                .children(inkling)
                .child(labelled("Provider type", kinds, cx))
                .children(gateway.map(|gateway| labelled("Gateway kind", gateway, cx)))
                .child(text_field("Base URL", &form.address))
                .child(
                    text_field("API key (optional)", &form.key)
                        .disabled(form.forgets_key)
                        .hint("Stored for this provider and reused by every model assigned to it."),
                )
                .children(forget)
                .children(form.problem.clone().map(|problem| outcome(Status::Bad, problem, cx))),
        )
        .footer(
            button("save-server", if is_busy { "Saving" } else { "Save provider" })
                .primary()
                .disabled(is_busy)
                .on_click(cx.listener(|servers, _, window, cx| servers.save_form(window, cx))),
        )
    }
}

impl Form {
    fn suggest(&self, address: &str, window: &mut Window, cx: &mut App) {
        let now = self.address.read(cx).value();
        let usual = KINDS.iter().chain(&GATEWAYS).map(|(.., address)| *address);
        if now.trim().is_empty() || usual.into_iter().any(|usual| usual == now.trim()) {
            let address = address.to_owned();
            self.address.update(cx, |field, cx| field.set_value(address, window, cx));
        }
    }
}

fn usual_address(kind: &str) -> &'static str {
    KINDS.iter().find(|(id, ..)| *id == kind).map_or("", |(.., address)| address)
}

fn has_key(server: &Provider, cx: &App) -> bool {
    let connected = cx.keating().connected.as_ref();
    server.key_beside_it().is_some() || connected.is_some_and(|connected| connected.keys.contains(&server.key_name()))
}

/// What must be put right before a server can be saved.
fn problem(server: &Provider, saved: &[Provider]) -> Option<&'static str> {
    let is_known = known::providers().iter().any(|provider| provider.id == server.name);
    let is_taken = saved.iter().any(|other| other.id != server.id && other.name == server.name);
    let address =
        server.base_url.split_once("://").filter(|(way, rest)| ["http", "https"].contains(way) && !rest.is_empty());
    match () {
        () if server.name.is_empty() => Some("Give the provider a name."),
        // The settings name a model by its provider, with these between them.
        () if server.name.contains("::") => Some("Choose a name without two colons in a row."),
        () if is_known || server.name == keating_tutor::notorganic::ID => {
            Some("Keating has a provider with this name already. Choose another one.")
        }
        () if is_taken => Some("You have a provider with this name already. Choose another one."),
        () if address.is_none() => Some("Write the whole address, with http:// or https:// at the beginning."),
        () => None,
    }
}

impl Render for Servers {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let kinds = KINDS.map(|(kind, name, _)| {
            let view = cx.weak_entity();
            Entry::from(item(name, move |window, cx| {
                view.update(cx, |servers, cx| servers.add(kind, window, cx)).ok();
            }))
        });
        let add = menu("kinds", "Provider type", button("add", "Add provider").line().glyph(Glyph::Plus), kinds);
        let about = "Servers of your own, on this computer or elsewhere. Keating asks them which models they have.";
        let saved = self.saved.clone().unwrap_or_default();
        let list: Vec<_> = saved.iter().map(|server| self.server(server, cx)).collect();
        let is_empty = self.saved.is_some() && list.is_empty();
        let form = self.form.as_ref().map(|form| self.form(form, cx).into_any_element());
        let view = cx.weak_entity();
        let removing = self.removing.clone().map(|server| {
            confirm(
                "remove-server",
                format!("Remove {}?", server.name),
                "Removes this endpoint, its discovered model list, and its saved provider key.",
                "Remove provider",
                move |is_sure, _, cx| {
                    view.update(cx, |servers, cx| {
                        servers.removing = None;
                        if is_sure {
                            servers.remove(&server, cx);
                        }
                        cx.notify();
                    })
                    .ok();
                },
            )
        });
        part("custom-providers", "Custom providers", about, Some(add.into_any_element()), cx)
            .children(self.remark.clone().map(|(dot, remark)| outcome(dot, remark, cx)))
            .when(is_empty, |this| this.child(sentence("No custom providers yet.", cx)))
            .when(!list.is_empty(), |this| this.child(rows(list, cx)))
            .children(form)
            .children(removing)
    }
}
