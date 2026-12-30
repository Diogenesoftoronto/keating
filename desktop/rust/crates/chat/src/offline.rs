//! The tutors that run on this computer, each with its download.

use gpui::{
    AnyElement, Context, IntoElement, Render, SharedString, Task, WeakEntity, Window, div, prelude::*, relative,
};
use keating_contracts::model::Model;
use keating_core::{
    failure::Result,
    offline::{OfflineStatus, size_in_words},
};
use keating_frame::{models, offline, sentence};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, confirm, dress, hint, loading, meter, rem, warning, words,
};

/// What each is good for, by its name in the catalogue.
const ABOUT: [(&str, &str); 3] = [
    ("mlboydaisuke/MiniCPM5-2B-LiteRT", "The smallest, for ordinary computers. Its explanations are short."),
    ("litert-community/gemma-4-E4B-it-litert-lm", "Larger than MiniCPM, and slower on a small computer."),
    ("prism-ml/Ternary-Bonsai-2-27B-gguf", "The largest and slowest, for computers with at least 12 GB of memory."),
];

/// Lets a learner bring a tutor to this computer, and send it away.
#[derive(Default)]
pub struct OfflineTutors {
    /// The one that is to be removed, once the learner is sure.
    asked: Option<Model>,
    problem: Option<SharedString>,
    removing: Option<Task<()>>,
}

/// "MiniCPM5 2B (Offline)" is among others in a list of models. Here everybody is offline.
fn name(model: &Model) -> &str {
    model.name().trim_end_matches(" (Offline)")
}

impl OfflineTutors {
    fn remove(&mut self, model: &Model, cx: &mut Context<Self>) {
        let removing = offline::remove(model.id(), cx);
        self.removing = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result: Result<()> = removing.await;
            this.update(cx, |page, cx| {
                page.removing = None;
                let or_else = "The download could not be removed. Try again.";
                page.problem = result.err().map(|failure| sentence(failure, or_else));
                cx.notify();
            })
            .ok();
        }));
    }

    fn tutor(&self, model: &Model, status: &OfflineStatus, cx: &mut Context<Self>) -> AnyElement {
        let of = cx.colours();
        let (name, id) = (name(model).to_owned(), model.id().to_owned());
        let about = ABOUT.iter().find(|(known, _)| *known == id).map_or("", |(_, about)| about);
        let (here, all) = (status.downloaded_bytes, status.total_bytes);
        let size = size_in_words(all);
        let teaches = models::chosen(cx).is_some_and(|(chosen, _)| chosen.id() == id);
        let state = if status.downloading {
            format!("Downloading: {} of {size}", size_in_words(here))
        } else if status.installed && teaches {
            "Ready, and your teaching model.".to_owned()
        } else if status.installed {
            "Ready. It answers without a connection.".to_owned()
        } else if here > 0 {
            format!("Download paused at {} of {size}.", size_in_words(here))
        } else {
            format!("{size} to download.")
        };
        let mut buttons = Vec::new();
        if status.downloading {
            let pause = button("pause", "Pause download").named(format!("Pause download of {name}"));
            let id = id.clone();
            // A pause that fails leaves the download as it is, and that can be seen.
            buttons.push(pause.on_click(move |_, _, cx| offline::pause(&id, cx).detach()));
        } else if status.installed {
            if !teaches {
                let teach = button("teach", "Use as teaching model").named(format!("Use {name} as teaching model"));
                let model = model.clone();
                buttons.push(teach.on_click(move |_, _, cx| models::set_standard(Some(&model), cx)));
            }
        } else {
            let verb = if here > 0 { "Resume download" } else { "Download" };
            let download = button("download", verb).glyph(Glyph::Down).named(format!("{verb} of {name}, {size}"));
            let id = id.clone();
            // It goes on without this page. What goes wrong is in its status.
            buttons.push(download.on_click(cx.listener(move |page, _, _, cx| {
                page.problem = None;
                offline::download(&id, cx).detach();
            })));
        }
        if !status.downloading && here > 0 && !status.bundled {
            let remove = button("remove", "Remove download").named(format!("Remove download of {name}"));
            let model = model.clone();
            buttons.push(remove.disabled(status.generating || self.removing.is_some()).on_click(cx.listener(
                move |page, _, _, cx| {
                    page.asked = Some(model.clone());
                    cx.notify();
                },
            )));
        }
        div()
            .id(SharedString::from(id))
            .flex()
            .flex_col()
            .gap(rem(0.35))
            .py(rem(0.5))
            .border_t_1()
            .border_color(of.line_soft)
            .child(
                div()
                    .child(words(name.clone()).ui(0.6, cx).font_weight(dress::SEMIBOLD).line_height(relative(1.35)))
                    .child(words(about).ui(0.53, cx).line_height(relative(1.4)).text_color(of.ink_soft)),
            )
            .child(hint(state, cx))
            .when(status.downloading, |this| {
                let done = meter(format!("Download of {name}"), here as f32, all as f32, of.accent, cx);
                this.child(div().flex().max_w(rem(18.0)).child(done))
            })
            .when(status.bundled, |this| this.child(hint("It came with Keating, and goes when Keating goes.", cx)))
            .children(status.error.clone().map(|error| warning(error, cx)))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap(rem(0.35))
                    .children(buttons.into_iter().map(|button| button.small())),
            )
            .into_any_element()
    }
}

impl Render for OfflineTutors {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = div().w_full().flex().flex_col().gap(rem(0.5));
        let Some(tutors) = offline::tutors(cx).map(<[_]>::to_vec) else {
            return page.child(loading("Checking this computer", cx));
        };
        if tutors.is_empty() {
            let why = "No offline tutor can run on this computer. Choose a provider or your account instead.";
            return page.child(hint(why, cx));
        }
        let asked = self.asked.clone().map(|model| {
            let view = cx.weak_entity();
            let title = format!("Remove {}?", name(&model));
            let about = "This removes the downloaded files from this computer. To use the tutor again, you download it \
                         again.";
            confirm("remove-tutor", title, about, "Remove download", move |is_sure, _, cx| {
                view.update(cx, |page, cx| {
                    page.asked = None;
                    if is_sure {
                        page.remove(&model, cx);
                    }
                    cx.notify();
                })
                .ok();
            })
        });
        page.child(
            words(
                "Download a tutor once, then learn without an account or a connection. It is smaller than the models of \
                 the providers, so it makes more mistakes, and in a long lesson it sees only the last part.",
            )
            .ui(0.5769, cx)
            .line_height(relative(1.5))
            .text_color(cx.colours().ink_soft),
        )
        .children(tutors.iter().map(|(model, status)| self.tutor(model, status, cx)))
        .children(self.problem.clone().map(|problem| warning(problem, cx)))
        .children(asked)
    }
}

#[cfg(test)]
mod tests {
    use super::{ABOUT, name};

    #[test]
    fn every_tutor_is_explained() {
        let models = keating_tutor::offline::models();
        assert_eq!(models.iter().map(|model| model.id()).collect::<Vec<_>>(), ABOUT.map(|(id, _)| id));
        assert_eq!(name(&models[0]), "MiniCPM5 2B");
    }
}
