//! What all of these activities have in common: the frame, the way back, and sharing the work with the tutor.

use gpui::{
    AnyElement, Context, ElementId, EventEmitter, FocusHandle, IntoElement, Render, Role, SharedString,
    TestSupportExt as _, Window, component::live_region::LiveRegion, div, prelude::*, px, relative,
};
use keating_contracts::{
    activity::Deed,
    document::interactive::{Interactive, Share},
    interactive::{Note, Tone, shared},
};
use keating_kit::{ActiveLook as _, Dress as _, Glyph, button, hint, named, rem, still_prose, words};

use super::{hold::Ground, pen::Tints};
use crate::{
    Act, Known, Working, frame,
    parts::{fact, state},
};

/// What came of a move, in words for a screen reader.
pub(crate) struct Said {
    pub words: String,
    /// Whether there is something new to share.
    pub is_new: bool,
}

impl From<String> for Said {
    fn from(words: String) -> Self {
        Self { words, is_new: true }
    }
}

/// What a kind of activity brings along. A move gives the sentence for a screen reader, or nothing when it was not
/// possible.
pub(crate) trait Kind: Sized + 'static {
    const GLYPH: Glyph;

    fn title(&self) -> &str;
    fn instructions(&self) -> Option<&str> {
        None
    }
    /// How far the learner is, in a few words.
    fn count(&self) -> Option<String> {
        None
    }
    /// What to do next, or how it went.
    fn note(&self) -> Option<Note>;

    fn can_undo(&self) -> bool;
    fn undo(&mut self) -> Option<String>;
    /// Whether there is anything to start over with.
    fn has_begun(&self) -> bool;
    fn restart(&mut self) -> Option<String>;

    fn can_share(&self) -> bool {
        self.has_begun()
    }
    /// Whether sharing is what comes next.
    fn is_solved(&self) -> bool;
    fn share(&self) -> Option<Share>;

    fn draw(desk: &mut Desk<Self>, window: &mut Window, cx: &mut Context<Desk<Self>>) -> Drawn;
}

/// The parts of a kind's own that go into the frame.
#[derive(Default)]
pub(crate) struct Drawn {
    /// It reaches the edges of the frame.
    pub stage: Option<AnyElement>,
    pub below: Vec<AnyElement>,
    /// They come before the buttons that every kind has.
    pub buttons: Vec<AnyElement>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sharing {
    /// Nothing was shared since the last move.
    Not,
    /// It is handed in, and nobody has kept it yet.
    Waiting,
    Refused,
    Shared,
}

/// An activity in the hands of the learner. What they do is only here until they share it.
pub(crate) struct Desk<K> {
    activity: Interactive,
    pub kind: K,
    pub is_open: bool,
    /// Where the drawing stands on the page.
    pub ground: Ground,
    /// The button that shares, for when a button goes that had the keyboard.
    pub for_share: FocusHandle,
    /// What the last move did, for a screen reader.
    said: SharedString,
    sharing: Sharing,
    handed_in: Option<Deed>,
    /// Something was shared, maybe on another day.
    was_shared: bool,
    has_changed: bool,
}

impl<K: Kind> EventEmitter<Act> for Desk<K> {}

fn was_shared(activity: &Interactive, known: &Known) -> bool {
    known.work.done(&activity.id, |deed| matches!(deed, Deed::ShareInteractive { .. })).is_some()
}

impl<K: Kind> Desk<K> {
    pub fn new(activity: &Interactive, kind: K, known: &Known, cx: &mut Context<Self>) -> Self {
        Self {
            activity: activity.clone(),
            kind,
            is_open: known.is_open(),
            ground: Ground::default(),
            for_share: cx.focus_handle(),
            said: SharedString::default(),
            sharing: Sharing::Not,
            handed_in: None,
            was_shared: was_shared(activity, known),
            has_changed: false,
        }
    }

    /// Takes in what a move did.
    pub fn moved(&mut self, said: Option<impl Into<Said>>, cx: &mut Context<Self>) {
        let said = said.map(Into::into);
        if said.as_ref().is_some_and(|said| said.is_new) {
            (self.sharing, self.has_changed) = (Sharing::Not, true);
        }
        self.tell(said.map(|said| said.words), cx);
    }

    /// Lets a screen reader say something that changes nothing.
    pub fn tell(&mut self, words: Option<impl Into<SharedString>>, cx: &mut Context<Self>) {
        if let Some(words) = words {
            self.said = words.into();
        }
        cx.notify();
    }

    fn share(&mut self, cx: &mut Context<Self>) {
        let Some(share) = self.kind.share() else { return };
        let (deed, sentence) = shared(&self.activity, &share);
        (self.handed_in, self.sharing, self.has_changed) = (Some(deed.clone()), Sharing::Waiting, false);
        cx.emit(Act { node: self.activity.id.clone(), deed, sentence });
        cx.notify();
    }

    /// What became of the work that was shared.
    fn standing(&self) -> Option<(&'static str, Tone)> {
        match self.sharing {
            Sharing::Refused => Some(("Not sent yet. Your work is kept here; share it again.", Tone::Warning)),
            Sharing::Shared => Some(("Shared. Your tutor will look at it.", Tone::Good)),
            Sharing::Not if self.was_shared && self.has_changed => {
                Some(("Changed since you last shared.", Tone::Plain))
            }
            Sharing::Not if self.was_shared => Some(("Shared. Your tutor has your result.", Tone::Good)),
            Sharing::Not | Sharing::Waiting => None,
        }
    }
}

impl<K: Kind> Working for Desk<K> {
    fn show(&mut self, known: &Known, cx: &mut Context<Self>) {
        self.is_open = known.is_open();
        self.was_shared = was_shared(&self.activity, known);
        if self.sharing == Sharing::Waiting {
            let is_kept = known.work.done(&self.activity.id, |deed| Some(deed) == self.handed_in.as_ref()).is_some();
            self.sharing = if is_kept { Sharing::Shared } else { Sharing::Refused };
        }
        cx.notify();
    }
}

impl<K: Kind> Render for Desk<K> {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let drawn = K::draw(self, window, cx);
        let (of, tints) = (cx.colours(), Tints::new(cx));
        let instructions = self.kind.instructions().map(|text| {
            words(text.to_owned()).ui(0.6, cx).line_height(relative(1.5)).text_color(of.ink_soft).px(rem(0.58))
        });
        let stage = div().flex().flex_col().gap(rem(0.34)).py(rem(0.4)).children(instructions).children(drawn.stage);
        let note = self.kind.note().map(|note| {
            let colour = match note.tone {
                Tone::Plain => of.ink_soft,
                Tone::Good => of.green_deep,
                Tone::Warning => tints.warn_words,
            };
            words(note.words).ui(0.6, cx).line_height(relative(1.45)).text_color(colour)
        });

        let is_waiting = matches!(self.sharing, Sharing::Waiting | Sharing::Shared);
        let share = button("share", "Share with Keating")
            .small()
            .glyph(Glyph::Share)
            .track_focus(&self.for_share)
            .disabled(!self.is_open || !self.kind.can_share() || is_waiting)
            .on_click(cx.listener(|desk, _, _, cx| desk.share(cx)));
        let share = if self.kind.is_solved() { share.primary() } else { share };
        let undo = button("undo", "Undo")
            .small()
            .ghost()
            .glyph(Glyph::Undo)
            .disabled(!self.is_open || !self.kind.can_undo())
            .on_click(cx.listener(|desk, _, _, cx| {
                let said = desk.kind.undo();
                desk.moved(said, cx);
            }));
        let restart = button("start over", "Start over")
            .small()
            .ghost()
            .glyph(Glyph::Refresh)
            .disabled(!self.is_open || !self.kind.has_begun())
            .on_click(cx.listener(|desk, _, _, cx| {
                let said = desk.kind.restart();
                desk.moved(said, cx);
            }));

        let standing = self.standing().map(|(words, tone)| {
            let colour = match tone {
                Tone::Plain => of.ink_soft,
                Tone::Good => of.green_deep,
                Tone::Warning => tints.warn_words,
            };
            state(words, colour, cx)
        });
        // Without a role, the box is only there for tests. A screen reader reads out what is in it.
        let said = div()
            .id("said")
            .test_support()
            .aria_label(self.said.clone())
            .absolute()
            .size(px(1.0))
            .overflow_hidden()
            .child(LiveRegion::new("aloud", self.said.clone()));
        let brief = self.activity.brief.clone().map(|brief| {
            let id = SharedString::from(format!("brief {}", self.activity.id));
            still_prose(id, brief, cx).text_size(rem(0.625)).line_height(relative(1.55))
        });
        let frame = frame(K::GLYPH, self.activity.kind.title())
            .title(self.kind.title().to_owned())
            .when_some(self.kind.count(), |frame, count| frame.tool(fact(count, cx)))
            .stage(stage)
            .children(note)
            .children(drawn.below);
        let frame = drawn.buttons.into_iter().fold(frame, |frame, button| frame.footer(button));
        let id = ElementId::Name(format!("activity {}", self.activity.id).into());
        named(id, Role::Group, self.activity.title.clone())
            .relative()
            .flex()
            .flex_col()
            .gap(rem(0.34))
            .children(brief)
            .child(frame.footer(share).footer(undo).footer(restart))
            .children(standing)
            .child(said)
    }
}

/// What stands in the place of an activity that cannot be read.
pub(crate) struct Misfit(pub String);

impl Render for Misfit {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let of = cx.colours();
        div().framed(of.line_soft).px(rem(0.58)).py(rem(0.34)).bg(of.paper).child(hint(self.0.clone(), cx))
    }
}
