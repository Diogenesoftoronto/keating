//! The tutors that run on this computer: what is here of them, and the view in which a learner gets one.

use std::{sync::Arc, time::Duration};

use gpui::{
    AnyElement, App, AsyncApp, BorrowAppContext as _, Context, EventEmitter, IntoElement, Render, SharedString, Task,
    WeakEntity, Window, div, prelude::*, relative,
};
use keating_contracts::model::Model;
use keating_core::{
    failure::Result,
    offline::{Offline, OfflineStatus, size_in_words},
};
use keating_kit::{
    ActiveLook as _, Dress as _, Glyph, button, choice, confirm, hint, loading, meter, rem, select, warning, words,
};
use keating_tutor::offline::{self, NAME, WithOffline};
use tokio::time::{sleep, timeout};

use crate::{ActiveKeating as _, Keating, Lessons, Services, sentence, work};

/// So often the app looks how far a download is.
const LOOK_AGAIN: Duration = Duration::from_millis(500);
/// Long enough for a download to begin, or to say why it cannot.
const BEGINNING: Duration = Duration::from_millis(100);

#[derive(Default)]
pub(crate) struct OnThisComputer {
    /// Runs the tutors. Nothing where there are none, as in most tests.
    runs: Option<Offline>,
    /// Those that can run here, with what is here of each. Nothing until somebody has looked.
    tutors: Option<Vec<(Model, OfflineStatus)>>,
    /// Looks, and looks again while something is being downloaded.
    _looking: Option<Task<()>>,
}

impl From<Option<Offline>> for OnThisComputer {
    fn from(runs: Option<Offline>) -> Self {
        Self { runs, ..Self::default() }
    }
}

impl Services {
    /// The same with the tutors that run on this computer.
    pub fn with_offline(self, offline: Offline) -> Self {
        let answers = Arc::new(WithOffline::new(offline.clone(), self.answers));
        Self { answers, offline: Some(offline), ..self }
    }
}

/// The tutors that can run on this computer, with what is here of each.
pub fn tutors(cx: &App) -> &[(Model, OfflineStatus)] {
    cx.keating().offline.tutors.as_deref().unwrap_or_default()
}

/// Whether somebody has looked which there are.
pub fn is_known(cx: &App) -> bool {
    let here = &cx.keating().offline;
    here.runs.is_none() || here.tutors.is_some()
}

/// The models of those that can answer now.
pub(crate) fn models_here(cx: &App) -> Vec<Model> {
    tutors(cx).iter().filter(|(_, status)| status.installed).map(|(model, _)| model.clone()).collect()
}

/// Whether this is a tutor that has to be downloaded before it can answer.
pub fn is_missing(model: &Model, cx: &App) -> bool {
    tutors(cx).iter().any(|(tutor, status)| tutor == model && !status.installed)
}

/// Where a tutor is, for the list of all models.
pub(crate) fn place(status: &OfflineStatus) -> String {
    if status.installed {
        NAME.to_owned()
    } else if status.downloading {
        format!("{NAME} · Downloading")
    } else {
        let missing = status.total_bytes.saturating_sub(status.downloaded_bytes);
        format!("{NAME} · {} to download", size_in_words(missing))
    }
}

/// Looks what is here, and again and again while something is being downloaded.
pub(crate) fn refresh(cx: &mut App) {
    let Some(runs) = cx.keating().offline.runs.clone() else { return };
    let looking = cx.spawn(async move |cx: &mut AsyncApp| {
        let mut pause = Duration::ZERO;
        loop {
            let runs = runs.clone();
            let look = async move {
                sleep(pause).await;
                offline::on_this_computer(&runs).await
            };
            let tutors = cx.update(|cx| work(look, cx)).await;
            let is_downloading = tutors.iter().any(|(_, status)| status.downloading);
            cx.update(|cx| set(tutors, cx));
            if !is_downloading {
                return;
            }
            pause = LOOK_AGAIN;
        }
    });
    cx.update_global(|keating: &mut Keating, _| keating.offline._looking = Some(looking));
}

fn set(tutors: Vec<(Model, OfflineStatus)>, cx: &mut App) {
    if cx.keating().offline.tutors.as_ref() == Some(&tutors) {
        return;
    }
    cx.update_global(|keating: &mut Keating, _| keating.offline.tutors = Some(tutors));
    Lessons::find_models(cx);
    cx.refresh_windows();
}

/// Downloads a tutor, or goes on with it. That goes on when nobody looks, until the tutor is here, it is paused or
/// the app closes. What goes wrong is in the status.
pub fn download(id: &str, cx: &mut App) {
    change(id, |runs, id| async move { timeout(BEGINNING, runs.download(&id)).await.unwrap_or(Ok(())) }, cx).detach();
}

/// Stops a download. What is here already stays here.
pub fn pause(id: &str, cx: &mut App) {
    change(id, |runs, id| async move { runs.pause(&id).await }, cx).detach();
}

pub fn remove(id: &str, cx: &mut App) -> Task<Result<()>> {
    change(id, |runs, id| async move { runs.remove(&id).await }, cx)
}

/// Does something with a tutor, and looks what came of it.
fn change<F>(id: &str, act: impl FnOnce(Offline, String) -> F, cx: &mut App) -> Task<Result<()>>
where
    F: Future<Output = Result<()>> + Send + 'static,
{
    let Some(runs) = cx.keating().offline.runs.clone() else { return Task::ready(Ok(())) };
    let acting = work(act(runs, id.to_owned()), cx);
    cx.spawn(async move |cx: &mut AsyncApp| {
        let done = acting.await;
        cx.update(refresh);
        done
    })
}

/// What a learner should know before they choose one.
fn about(id: &str) -> &'static str {
    match id {
        "mlboydaisuke/MiniCPM5-2B-LiteRT" => "A small tutor for text. It cannot see pictures or hear recordings.",
        "litert-community/gemma-4-E4B-it-litert-lm" => {
            "It also sees pictures and hears WAV recordings. It is larger, and slower on a small computer."
        }
        "prism-ml/Ternary-Bonsai-2-27B-gguf" => {
            "The largest one, for a computer with much memory. It also sees pictures."
        }
        _ => "",
    }
}

fn says(text: &'static str, cx: &App) -> impl IntoElement + use<> {
    words(text).ui(0.5769, cx).line_height(relative(1.5)).text_color(cx.colours().ink_soft)
}

fn name(model: &Model) -> &str {
    model.name().trim_end_matches(" (Offline)")
}

/// Where a learner chooses a tutor for this computer, downloads it and removes it again. It stands in the settings and
/// in the card that asks who should answer.
pub struct OfflineTutors {
    chosen: Option<String>,
    /// The learner waits for this one.
    wanted: Option<Model>,
    use_it: UseIt,
    asks_before_removing: bool,
    removing: Option<Task<()>>,
    problem: Option<SharedString>,
}

/// What stands on the button for a tutor that is here. Without a text there is no button.
type UseIt = fn(&Model, &App) -> Option<&'static str>;

/// The learner wants to learn with this tutor, and it is here.
pub struct UseTutor(pub Model);

impl EventEmitter<UseTutor> for OfflineTutors {}

impl OfflineTutors {
    /// `wanted` is the tutor that somebody waits for. As soon as it is here, it is used.
    pub fn new(wanted: Option<Model>, use_it: UseIt, cx: &mut Context<Self>) -> Self {
        refresh(cx);
        cx.observe_global::<Keating>(|view, cx| {
            if let Some(model) = view.wanted.take_if(|wanted| models_here(cx).contains(wanted)) {
                cx.emit(UseTutor(model));
            }
            cx.notify();
        })
        .detach();
        let chosen = wanted.as_ref().map(|model| model.id().to_owned());
        Self { chosen, wanted, use_it, asks_before_removing: false, removing: None, problem: None }
    }

    /// The one that the view is about: the one that the learner chose here, else one that they began with, else the
    /// first.
    pub fn tutor(&self, cx: &App) -> Option<(Model, OfflineStatus)> {
        let tutors = tutors(cx);
        let chosen = self.chosen.as_ref().and_then(|id| tutors.iter().find(|(model, _)| model.id() == id));
        let begun = || tutors.iter().find(|(_, status)| status.downloading || status.downloaded_bytes > 0);
        chosen.or_else(begun).or(tutors.first()).cloned()
    }

    fn choose(&mut self, id: String, cx: &mut Context<Self>) {
        (self.chosen, self.problem) = (Some(id), None);
        cx.notify();
    }

    fn remove(&mut self, model: &Model, cx: &mut Context<Self>) {
        let removing = remove(model.id(), cx);
        self.problem = None;
        self.removing = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = removing.await;
            this.update(cx, |view, cx| {
                view.removing = None;
                let failure = result.err();
                view.problem = failure.map(|failure| sentence(failure, "The tutor could not be removed. Try again."));
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    /// How things stand with the tutor, and what can be done.
    fn state(&self, model: &Model, status: &OfflineStatus, cx: &mut Context<Self>) -> AnyElement {
        let (here, all) = (status.downloaded_bytes, status.total_bytes);
        let progress = format!("{} of {}", size_in_words(here), size_in_words(all));
        let row = || div().flex().flex_wrap().items_center().gap(rem(0.4));
        let begin = |id: &'static str, label: String| {
            let tutor = model.id().to_owned();
            let begin = button(id, label).accent().glyph(Glyph::Down).disabled(self.removing.is_some());
            begin.on_click(cx.listener(move |view, _, _, cx| {
                // The learner may look at another one meanwhile, and comes back to this one.
                view.choose(tutor.clone(), cx);
                download(&tutor, cx);
            }))
        };
        let remove = || {
            let remove = button("remove-tutor", "Remove download").ghost().disabled(self.removing.is_some());
            remove.on_click(cx.listener(|view, _, _, cx| {
                view.asks_before_removing = true;
                cx.notify();
            }))
        };
        if status.downloading && here < all {
            let tutor = model.id().to_owned();
            let pause = button("pause-tutor", "Pause download").glyph(Glyph::Pause);
            let share = meter("Download", here as f32, all as f32, cx.colours().green, cx);
            return div()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .child(row().child(share).child(words(progress).flex_none().mono(0.53, cx)))
                .child(row().child(pause.on_click(move |_, _, cx| self::pause(&tutor, cx))))
                .into_any_element();
        }
        if status.downloading {
            return div().flex().child(loading("Checking the download", cx)).into_any_element();
        }
        if status.installed {
            let use_it = (self.use_it)(model, cx).map(|text| {
                let model = model.clone();
                let use_it = button("use-tutor", text).accent().disabled(self.removing.is_some());
                use_it.on_click(cx.listener(move |_, _, _, cx| cx.emit(UseTutor(model.clone()))))
            });
            return row().children(use_it).when(!status.bundled, |this| this.child(remove())).into_any_element();
        }
        if here > 0 {
            return div()
                .flex()
                .flex_col()
                .gap(rem(0.4))
                .child(hint(format!("The download is paused. {progress} are here."), cx))
                .child(row().child(begin("resume-tutor", "Resume download".to_owned())).child(remove()))
                .into_any_element();
        }
        row().child(begin("download-tutor", format!("Download · {}", size_in_words(all)))).into_any_element()
    }
}

impl Render for OfflineTutors {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let page = div().flex().flex_col().gap(rem(0.5));
        let Some((model, status)) = self.tutor(cx) else {
            return page.child(if is_known(cx) {
                says("No offline tutor can run on this computer.", cx).into_any_element()
            } else {
                div().flex().child(loading("Looking for offline tutors", cx)).into_any_element()
            });
        };
        let view = cx.weak_entity();
        let choices = tutors(cx).iter().map(|(model, status)| {
            let size = if status.installed { "On this computer".into() } else { size_in_words(status.total_bytes) };
            choice(model.id().to_owned(), name(model).to_owned()).hint(size)
        });
        let choices: Vec<_> = choices.collect();
        let choose = select("offline-tutor", "Offline tutor", choices, model.id().to_owned(), {
            let view = view.clone();
            move |id, _, cx| {
                view.update(cx, |view, cx| view.choose(id, cx)).ok();
            }
        });
        let removal = self.asks_before_removing.then(|| {
            let (model, title) = (model.clone(), format!("Remove {}?", name(&model)));
            let description = "This frees the space on your disk. To learn with it again, you download it again.";
            confirm("remove-offline-tutor", title, description, "Remove", move |is_sure, _, cx| {
                view.update(cx, |view, cx| {
                    view.asks_before_removing = false;
                    if is_sure {
                        view.remove(&model, cx);
                    }
                    cx.notify();
                })
                .ok();
            })
        });
        let state = self.state(&model, &status, cx);
        page.child(says("Download it once, then learn without an account or a connection.", cx))
            .child(div().flex().child(choose))
            .child(says(about(model.id()), cx))
            .child(says("It answers in words. It cannot make quizzes or pictures, or search the web.", cx))
            .children(self.problem.clone().or(status.error.map(Into::into)).map(|problem| warning(problem, cx)))
            .child(state)
            .children(removal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tutor_is_described() {
        for model in offline::models().iter() {
            assert!(!about(model.id()).is_empty(), "{}", model.id());
        }
    }

    #[test]
    fn the_list_says_what_is_missing() {
        let status = |downloaded_bytes, downloading, installed| OfflineStatus {
            downloaded_bytes,
            total_bytes: 1_553_670_144,
            downloading,
            installed,
            ..OfflineStatus::default()
        };
        assert_eq!(place(&status(0, false, false)), "On this device · 1.55 GB to download");
        assert_eq!(place(&status(1_000_000_000, false, false)), "On this device · 554 MB to download");
        assert_eq!(place(&status(1_000_000_000, true, false)), "On this device · Downloading");
        assert_eq!(place(&status(1_553_670_144, false, true)), "On this device");
    }
}
