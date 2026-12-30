//! The learner's account at Not Organic, where Keating's own models can be asked without a key.

use gpui::{
    AnyView, App, ClipboardItem, Context, IntoElement, Render, SharedString, Task, WeakEntity, Window, div, prelude::*,
};
use keating_frame::{ActiveKeating as _, Connected, browse, keys, sentence as in_words};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, Status, avatar, button, confirm, dress, loading, rem, words};
use keating_tutor::notorganic::account_page;

use crate::{
    parts::{actions, landing, sentence},
    rows::outcome,
};

pub(crate) struct Account {
    /// The sign-in that waits for the browser, or the sign-out.
    busy: Option<Task<()>>,
    /// The page that was opened in the browser.
    page: Option<String>,
    is_leaving: bool,
    problem: Option<SharedString>,
}

pub(crate) fn open(_: &mut Window, cx: &mut App) -> AnyView {
    cx.new(|_| Account { busy: None, page: None, is_leaving: false, problem: None }).into()
}

impl Account {
    fn sign_in(&mut self, cx: &mut Context<Self>) {
        let view = cx.weak_entity();
        let on_page = move |page: String, cx: &mut App| {
            view.update(cx, |account, cx| {
                account.page = Some(page);
                cx.notify();
            })
            .ok();
        };
        let signing = keys::sign_in_and_tell(None, on_page, cx);
        self.wait(signing, "Keating could not sign you in. Try again.", cx);
    }

    fn sign_out(&mut self, cx: &mut Context<Self>) {
        let leaving = keys::sign_out(cx);
        self.wait(leaving, "Keating could not sign you out. Try again.", cx);
    }

    fn wait(&mut self, work: Task<keating_frame::Saved>, trouble: &'static str, cx: &mut Context<Self>) {
        (self.problem, self.page) = (None, None);
        self.busy = Some(cx.spawn(async move |this: WeakEntity<Self>, cx| {
            let result = work.await;
            this.update(cx, |account, cx| {
                (account.busy, account.page) = (None, None);
                account.problem = result.err().map(|failure| in_words(failure, trouble));
                cx.notify();
            })
            .ok();
        }));
        cx.notify();
    }

    fn signed_out(&self, cx: &mut Context<Self>) -> gpui::Div {
        let is_waiting = self.busy.is_some();
        let page = self.page.clone();
        let buttons = if is_waiting {
            vec![
                button("cancel", "Cancel")
                    .line()
                    .on_click(cx.listener(|account, _, _, cx| {
                        (account.busy, account.page) = (None, None);
                        cx.notify();
                    }))
                    .into_any_element(),
            ]
        } else {
            let sign_in = button("connect", "Sign in with your browser").accent().glyph(Glyph::Signin);
            vec![sign_in.on_click(cx.listener(|account, _, _, cx| account.sign_in(cx))).into_any_element()]
        };
        div()
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .child(sentence("Sign in to use hosted models with your Not Organic credit, without a key of your own.", cx))
            .when(is_waiting, |this| this.child(div().flex().child(loading("Waiting for your browser", cx))))
            .child(actions(buttons))
            .children(page.map(|page| {
                div()
                    .flex()
                    .flex_col()
                    .items_start()
                    .gap(rem(0.3))
                    .child(sentence(
                        "Approve the sign-in on the page that opened. Keating goes on by itself. If no page opened, copy \
                         its address into your browser.",
                        cx,
                    ))
                    .child(button("copy-page", "Copy the address").ghost().small().glyph(Glyph::Copy).on_click(
                        move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(page.clone())),
                    ))
            }))
    }

    fn signed_in(&self, connected: &Connected, cx: &mut Context<Self>) -> gpui::Div {
        let of = cx.colours();
        let name = connected.account_name.clone().unwrap_or_else(|| "Not Organic account".to_owned());
        let models = match connected.account.as_ref().map_or(0, Vec::len) {
            0 if connected.is_asking => "Asking which hosted models there are".to_owned(),
            0 => "No hosted models were named. Check your connection and open Keating again.".to_owned(),
            1 => "1 hosted model to choose from".to_owned(),
            count => format!("{count} hosted models to choose from"),
        };
        let leave = button("sign-out", "Sign out")
            .named("Sign out of Not Organic")
            .line()
            .glyph(Glyph::Signout)
            .disabled(self.busy.is_some());
        div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(
                div().flex().items_center().gap(rem(0.55)).child(avatar(name.clone(), None, 1.9, cx)).child(
                    div()
                        .min_w_0()
                        .child(words(name).ui(0.65, cx).font_weight(dress::SEMIBOLD))
                        .child(words(models).ui(0.53, cx).text_color(of.ink_soft)),
                ),
            )
            .child(actions([
                button("details", "Credits and account details")
                    .line()
                    .after(Glyph::Ext)
                    .on_click(|_, _, cx| browse(account_page(), cx))
                    .into_any_element(),
                leave
                    .on_click(cx.listener(|account, _, _, cx| {
                        account.is_leaving = true;
                        cx.notify();
                    }))
                    .into_any_element(),
            ]))
    }
}

impl Render for Account {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let connected = cx.keating().connected.clone();
        let body = match connected {
            None => div().flex().child(loading("Checking account", cx)),
            Some(connected) if connected.account.is_some() => self.signed_in(&connected, cx),
            Some(_) => self.signed_out(cx),
        };
        let view = cx.weak_entity();
        let leaving = self.is_leaving.then(|| {
            confirm(
                "leave",
                "Sign out of Not Organic?",
                "Hosted models can't be asked until you sign in again. Your lessons stay on this computer.",
                "Sign out",
                move |is_sure, _, cx| {
                    view.update(cx, |account, cx| {
                        account.is_leaving = false;
                        if is_sure {
                            account.sign_out(cx);
                        }
                        cx.notify();
                    })
                    .ok();
                },
            )
        });
        landing("model-account", cx)
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(body)
            .children(self.problem.clone().map(|problem| outcome(Status::Bad, problem, cx)))
            .children(leaving)
    }
}
