//! Whether everything works, what went wrong since the start, and a report for whoever helps.

use gpui::{
    AnyElement, AnyView, App, ClipboardItem, Context, IntoElement, Render, SharedString, Task, WeakEntity, Window, div,
    prelude::*, relative,
};
use keating_contracts::time;
use keating_core::{about, log};
use keating_frame::{ActiveKeating as _, Place, browse, day_or_time, files, go, now, sentence as in_words, work};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Status, button, dress, facts, heading, rem, words};
use serde_json::json;
use url::form_urlencoded;

use crate::{
    parts::{actions, landing, sentence},
    rows::{outcome, rows, status},
};

const SUPPORT: &str = "support@keating.help";
/// Letters whose address is longer are cut or refused by many mail programs.
const LONGEST_LETTER: usize = 1_800;
const REPORT: &str = "keating-diagnostics.json";
const NOTICE: &str = "Local, sanitized Keating diagnostics. Prompts, replies, tool payloads, credentials, and URL \
                      parameters are intentionally excluded.";

struct Health {
    is_report_open: bool,
    notice: Option<(Status, SharedString)>,
    _saving: Option<Task<()>>,
}

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|_| Health { is_report_open: false, notice: None, _saving: None }).into()
}

/// The same report as in the web app, for the same readers.
fn report() -> String {
    let moment = |at: i64| time::format(at).unwrap_or_default();
    let entries = log::entries().into_iter().enumerate().map(|(index, entry)| {
        json!({
            "id": index + 1,
            "timestamp": moment(entry.at),
            "level": "error",
            "source": "desktop",
            "message": entry.sentence,
        })
    });
    let report = json!({
        "schemaVersion": 1,
        "generatedAt": moment(now()),
        "notice": NOTICE,
        "runtime": { "appVersion": about::version(), "app": "desktop-native", "platform": about::system() },
        "entries": entries.collect::<Vec<_>>(),
    });
    serde_json::to_string_pretty(&report).unwrap_or_default() + "\n"
}

/// A letter to Keating with the report in it, as far as it fits.
fn letter(report: &str) -> String {
    let intro = "What I was doing when it happened:\n\n\n";
    let mut body = String::from(intro);
    let encoded = |text: &str| form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>().replace('+', "%20");
    let mut size = encoded(intro).len();
    for letter in report.chars() {
        size += encoded(letter.encode_utf8(&mut [0; 4])).len();
        if size > LONGEST_LETTER {
            body.push('…');
            break;
        }
        body.push(letter);
    }
    format!("mailto:{SUPPORT}?subject={}&body={}", encoded("Keating error report"), encoded(&body))
}

struct Check {
    id: &'static str,
    label: &'static str,
    status: Status,
    detail: SharedString,
    /// Where it can be mended.
    fix: Option<(&'static str, &'static str)>,
}

fn checks(errors: usize, cx: &App) -> Vec<Check> {
    let connected = cx.keating().connected.as_ref();
    let count = connected.map(|connected| connected.keys.len() + connected.servers.len());
    let model = match count {
        None => (Status::Idle, "Checking model access…".into(), None),
        Some(0) => (
            Status::Bad,
            "No provider is connected, so Keating can’t answer yet.".into(),
            Some(("Connect a provider", "models.providers")),
        ),
        Some(1) => (Status::Good, "1 provider connected.".into(), None),
        Some(count) => (Status::Good, format!("{count} providers connected.").into(), None),
    };
    let saved = match cx.keating().store.trouble().borrow().clone() {
        Some(trouble) => (Status::Bad, SharedString::from(trouble.into_owned())),
        None => (Status::Good, "Your work is saved on this computer.".into()),
    };
    let keeps_keys = connected.is_none_or(|connected| connected.keeps_keys);
    let keys = if keeps_keys {
        (Status::Good, "Keys are encrypted with the keyring of your system.")
    } else {
        (Status::Attention, "This computer has no keyring that Keating can use. Keys are forgotten when it closes.")
    };
    let errors = match errors {
        0 => (Status::Good, "No problem since Keating was started.".into()),
        1 => (Status::Attention, "1 problem since Keating was started.".into()),
        errors => (Status::Attention, format!("{errors} problems since Keating was started.").into()),
    };
    let check = |id, label, (status, detail): (Status, SharedString)| Check { id, label, status, detail, fix: None };
    vec![
        Check { fix: model.2, ..check("sd-health-provider", "Model access", (model.0, model.1)) },
        check("sd-health-storage", "Saved data", saved),
        check("sd-health-keys", "Saved keys", (keys.0, keys.1.into())),
        check("sd-health-errors", "Recent errors", errors),
    ]
}

impl Health {
    fn save(&mut self, cx: &mut Context<Self>) {
        let choosing = files::choose_new_file(REPORT, cx);
        self._saving = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = async {
                let Some(file) = choosing.await? else { return Ok(false) };
                let writing = cx.update(|cx| {
                    let write = async move { std::fs::write(file, report()) };
                    work(write, cx)
                });
                writing.await.map_err(|error| keating_core::failure::Failure::file(&error))?;
                Ok(true)
            };
            let result = result.await;
            this.update(cx, |page, cx| {
                page.notice = match result {
                    Ok(true) => Some((Status::Good, "The report is saved. Nothing was sent.".into())),
                    Ok(false) => None,
                    Err(failure) => Some((Status::Bad, in_words(failure, "The report could not be saved. Try again."))),
                };
                cx.notify();
            })
            .ok();
        }));
    }

    fn support(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let of = cx.colours();
        let copy =
            button("copy-report", "Copy report").line().glyph(Glyph::Copy).on_click(cx.listener(|page, _, _, cx| {
                cx.write_to_clipboard(ClipboardItem::new_string(report()));
                page.notice = Some((Status::Good, "The report is copied. Nothing was sent.".into()));
                cx.notify();
            }));
        let save = button("save-report", "Save report").line().on_click(cx.listener(|page, _, _, cx| page.save(cx)));
        let write = button("write", "Write to Keating")
            .line()
            .after(Glyph::Ext)
            .on_click(|_, _, cx| browse(&letter(&report()), cx));
        let read = button("read-report", "Read the report").ghost().small().expanded(self.is_report_open).on_click(
            cx.listener(|page, _, _, cx| {
                page.is_report_open = !page.is_report_open;
                cx.notify();
            }),
        );
        landing("sd-report", cx)
            .flex()
            .flex_col()
            .gap(rem(0.45))
            .child(heading(3, "Ask for help", cx))
            .child(sentence(
                "The report says which Keating this is and what went wrong. It never includes your prompts, replies or \
                 keys. “Write to Keating” opens your mail program with it, and you send the letter yourself.",
                cx,
            ))
            .child(actions([copy.into_any_element(), save.into_any_element(), write.into_any_element()]))
            .child(div().flex().child(read))
            .when(self.is_report_open, |this| {
                let report = words(report()).mono(0.5, cx).line_height(relative(1.45));
                this.child(div().p(rem(0.5)).framed(of.line_soft).bg(of.paper_deep).child(report))
            })
            .children(self.notice.clone().map(|(state, told)| outcome(state, told, cx)))
    }
}

impl Render for Health {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        let entries = log::entries();
        let checks = checks(entries.len(), cx);
        let is_bad = checks.iter().any(|check| check.status == Status::Bad);
        let is_well = checks.iter().all(|check| check.status == Status::Good);
        let title = match () {
            () if is_bad => "Something needs your attention",
            () if is_well => "Everything looks healthy",
            () => "Working, with a few things worth a look",
        };
        let list = checks.into_iter().map(|check| {
            let fix = check.fix.map(|(label, address)| {
                button(check.id, label)
                    .line()
                    .small()
                    .on_click(move |_, window, cx| go(Place::new(crate::SCREEN.path, address), window, cx))
            });
            landing(check.id, cx)
                .flex()
                .flex_wrap()
                .items_center()
                .gap(rem(0.5))
                .p(rem(0.5))
                .child(
                    div()
                        .flex_1()
                        .min_w(rem(9.0))
                        .child(div().ui(0.6, cx).font_weight(dress::SEMIBOLD).child(check.label))
                        .child(status(check.status, check.detail, cx)),
                )
                .children(fix)
                .into_any_element()
        });
        let list: Vec<AnyElement> = list.collect();
        let problems = entries.iter().rev().take(20).map(|entry| {
            let at = time::format(entry.at).map(|moment| day_or_time(&moment)).unwrap_or_default();
            words(format!("{at} · {}", entry.sentence)).mono(0.5, cx).line_height(relative(1.5)).text_color(of.ink_soft)
        });
        let problems: Vec<_> = problems.collect();
        let version = facts(
            [("Keating", about::version().to_owned()), ("System", about::system())]
                .map(|(name, value)| (name, words(value))),
            cx,
        );
        div()
            .flex()
            .flex_col()
            .gap(rem(0.8))
            .child(div().flex().flex_col().gap(rem(0.45)).child(heading(3, title, cx)).child(rows(list, cx)).when(
                !problems.is_empty(),
                |this| {
                    this.child(heading(4, "What happened", cx).mt(rem(0.35)))
                        .child(div().flex().flex_col().gap(rem(0.2)).children(problems))
                },
            ))
            .child(self.support(cx))
            .child(
                landing("sd-version", cx)
                    .flex()
                    .flex_col()
                    .gap(rem(0.3))
                    .child(heading(3, "Versions", cx))
                    .child(version),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_letter_fits_into_an_address() {
        let long = letter(&"Ä problem & more\n".repeat(400));
        assert!(long.starts_with("mailto:support@keating.help?subject=Keating%20error%20report&body=What%20I"));
        assert!(long.len() < LONGEST_LETTER + 100, "{}", long.len());
        assert!(long.ends_with("%E2%80%A6"));
        assert_eq!(keating_core::links::for_browser(&long).as_deref(), Some(&*long));
    }
}
