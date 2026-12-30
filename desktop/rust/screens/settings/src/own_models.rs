//! Models that the learner added by hand, because no list names them.

use gpui::{
    AnyElement, Context, Entity, IntoElement, Render, SharedString, Window, component::input::InputState, div,
    prelude::*,
};
use keating_frame::{ActiveKeating as _, models, models::OwnModel};
use keating_kit::{Glyph, Status, button, checkbox, choice, confirm, select, text_field};
use keating_tutor::models as known;

use crate::{
    parts::{actions, editor, entry, labelled, part, sentence},
    rows::{outcome, rows},
};

const APIS: [(&str, &str); 4] = [
    ("openai-completions", "OpenAI Completions"),
    ("openai-responses", "OpenAI Responses"),
    ("anthropic-messages", "Anthropic Messages"),
    ("google", "Google"),
];

struct Form {
    name: Entity<InputState>,
    id: Entity<InputState>,
    address: Entity<InputState>,
    model: OwnModel,
    problem: Option<SharedString>,
}

pub(crate) struct OwnModels {
    form: Option<Form>,
    removing: Option<OwnModel>,
}

impl OwnModels {
    pub fn new() -> Self {
        Self { form: None, removing: None }
    }

    fn add(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let mut field = |placeholder: &'static str| cx.new(|cx| InputState::new(window, cx).placeholder(placeholder));
        let (name, id) = (field("e.g., Llama for lessons"), field("e.g., llama-3.3-70b"));
        let address = field("Leave empty for the usual address of the provider");
        let provider = providers(cx).into_iter().next().map(|(id, _)| id).unwrap_or_default();
        let model = OwnModel { api: usual_api(&provider, cx), provider, ..OwnModel::default() };
        name.update(cx, |name, cx| name.focus(window, cx));
        self.form = Some(Form { name, id, address, model, problem: None });
        cx.notify();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(form) = &mut self.form else { return };
        let text = |field: &Entity<InputState>| field.read(cx).value().trim().to_owned();
        let (name, id, address) = (text(&form.name), text(&form.id), text(&form.address));
        form.problem = match () {
            () if name.is_empty() || id.is_empty() => Some("Write both a name and the model's ID.".into()),
            () if !address.is_empty() && !address.starts_with("http://") && !address.starts_with("https://") => {
                Some("Write the whole address, with http:// or https:// at the beginning.".into())
            }
            () => None,
        };
        if form.problem.is_none() {
            let base_url = Some(address).filter(|address| !address.is_empty());
            models::add_own(OwnModel { name, id, base_url, ..form.model.clone() }, cx);
            self.form = None;
        }
        cx.notify();
    }

    fn change(&mut self, change: impl FnOnce(&mut OwnModel), cx: &mut Context<Self>) {
        if let Some(form) = &mut self.form {
            change(&mut form.model);
        }
        cx.notify();
    }

    fn form(&self, form: &Form, cx: &mut Context<Self>) -> AnyElement {
        let view = cx.weak_entity();
        let (of_provider, of_api) = (view.clone(), view);
        let all = providers(cx).into_iter().map(|(id, name)| choice(id, name));
        let provider =
            select("model-provider", "Provider", all, form.model.provider.clone(), move |provider, _, cx| {
                let api = usual_api(&provider, cx);
                let change = |model: &mut OwnModel| (model.provider, model.api) = (provider, api);
                of_provider.update(cx, |own, cx| own.change(change, cx)).ok();
            });
        let api = APIS.iter().find(|(api, _)| *api == form.model.api).map_or(APIS[0].0, |(api, _)| api);
        let api = select("api", "API type", APIS.map(|(api, name)| choice(api, name)), api, move |api, _, cx| {
            of_api.update(cx, |own, cx| own.change(|model| model.api = api.to_owned(), cx)).ok();
        });
        let (of_reasoning, of_vision) = (cx.weak_entity(), cx.weak_entity());
        let reasoning =
            checkbox("reasoning", "It can reason before it answers", form.model.reasoning, move |is_so, _, cx| {
                of_reasoning.update(cx, |own, cx| own.change(|model| model.reasoning = is_so, cx)).ok();
            });
        let vision = checkbox("vision", "It can see pictures", form.model.vision, move |is_so, _, cx| {
            of_vision.update(cx, |own, cx| own.change(|model| model.vision = is_so, cx)).ok();
        });
        let has_key = cx.keating().connected.as_ref().is_some_and(|connected| {
            let is_server = connected.servers.iter().any(|(name, _)| *name == form.model.provider);
            is_server || connected.keys.contains(&form.model.provider)
        });
        editor(cx)
            .child(text_field("Model name", &form.name))
            .child(text_field("Model ID", &form.id).hint("The name under which the provider knows it."))
            .child(actions([labelled("Provider", provider, cx), labelled("API type", api, cx)]))
            .child(text_field("Base URL (optional)", &form.address))
            .child(reasoning)
            .child(vision)
            .when(!has_key, |this| {
                this.child(sentence("This provider has no key yet. The model is offered as soon as it has one.", cx))
            })
            .children(form.problem.clone().map(|problem| outcome(Status::Bad, problem, cx)))
            .child(actions([button("save-model", "Save model")
                .accent()
                .on_click(cx.listener(|own, _, _, cx| own.save(cx)))
                .into_any_element()]))
            .into_any_element()
    }
}

/// Whoever can be asked with a model of the learner's: those with a key and their servers first.
fn providers(cx: &gpui::App) -> Vec<(String, String)> {
    let connected = cx.keating().connected.clone().unwrap_or_default();
    let servers = connected.servers.iter().map(|(name, _)| (name.clone(), name.clone()));
    let (with_key, others): (Vec<_>, Vec<_>) =
        known::providers().into_iter().partition(|provider| connected.keys.contains(&provider.id));
    let known = with_key.into_iter().chain(others).map(|provider| (provider.id.clone(), provider.name.clone()));
    servers.chain(known).collect()
}

/// The protocol that this provider's other models speak.
fn usual_api(provider: &str, cx: &gpui::App) -> String {
    let connected = cx.keating().connected.as_ref();
    let server = connected.and_then(|connected| connected.servers.iter().find(|(name, _)| name == provider));
    let models = server.map_or_else(|| known::of(provider), |(_, models)| models.clone().into());
    match models.first().map(|model| model.api()) {
        Some("google-generative-ai") => "google".to_owned(),
        Some(api) if APIS.iter().any(|(known, _)| *known == api) => api.to_owned(),
        _ => APIS[0].0.to_owned(),
    }
}

impl Render for OwnModels {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let is_open = self.form.is_some();
        let add = button("add-model", if is_open { "Cancel" } else { "Add model" })
            .line()
            .when(!is_open, |this| this.glyph(Glyph::Plus))
            .on_click(cx.listener(|own, _, window, cx| {
                if own.form.take().is_none() {
                    own.add(window, cx);
                }
                cx.notify();
            }));
        let saved = models::own(cx);
        let is_empty = saved.is_empty() && !is_open;
        let mut list: Vec<_> = self.form.as_ref().map(|form| self.form(form, cx)).into_iter().collect();
        list.extend(saved.into_iter().map(|model| {
            let about = format!("{} / {} / {}", model.provider, model.id, model.api);
            let gone = model.clone();
            let delete = button("delete-model", "Delete").ghost().named(format!("Delete {}", model.name)).on_click(
                cx.listener(move |own, _, _, cx| {
                    own.removing = Some(gone.clone());
                    cx.notify();
                }),
            );
            let id = SharedString::from(about.clone());
            let line = entry(Glyph::Chip, model.name.clone(), about, [delete.into_any_element()], cx);
            div().id(id).child(line).into_any_element()
        }));
        let view = cx.weak_entity();
        let removing = self.removing.clone().map(|model| {
            confirm(
                "remove-model",
                format!("Remove {}?", model.name),
                "Removes this model from your custom model list. The provider and its shared key stay available.",
                "Remove model",
                move |is_sure, _, cx| {
                    view.update(cx, |own, cx| {
                        own.removing = None;
                        if is_sure {
                            models::remove_own(&model, cx);
                        }
                        cx.notify();
                    })
                    .ok();
                },
            )
        });
        part(
            "my-models",
            "My models",
            "Manually add models that aren't discovered by themselves.",
            Some(add.into_any_element()),
            cx,
        )
        .when(is_empty, |this| this.child(sentence("No custom models added yet.", cx)))
        .when(!list.is_empty(), |this| this.child(rows(list, cx)))
        .children(removing)
    }
}
