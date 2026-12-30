//! Every single setting by name, and the row that shows it.

use gpui::{
    AnyElement, App, Div, FocusHandle, Global, IntoElement, ParentElement, RenderOnce, Role, ScrollHandle,
    SharedString, Window, canvas, div, point, prelude::*, px, relative,
};
use keating_kit::{ActiveLook as _, AloudExt as _, Dress as _, Status, dress, hint, rem, status_dot, switch, words};

/// What the search and the row know about a setting.
pub struct Setting {
    pub id: &'static str,
    pub section: &'static str,
    pub label: &'static str,
    pub help: &'static str,
    pub keywords: &'static str,
    pub scope: &'static str,
}

const fn setting(
    section: &'static str,
    id: &'static str,
    label: &'static str,
    help: &'static str,
    keywords: &'static str,
    scope: &'static str,
) -> Setting {
    Setting { id, section, label, help, keywords, scope }
}

const DEVICE: &str = "this device";
const PROFILE: &str = "your profile";
const NEW_CHATS: &str = "new chats";
const ACCOUNT: &str = "your account";

/// The words are those of the web app, in `web/src/components/settings/search`.
pub static ROWS: &[Setting] = &[
    setting(
        "display",
        "theme",
        "Theme",
        "Paper is light, Terminal is dark. System follows your computer.",
        "Appearance colour color mode scheme night midnight phosphor",
        DEVICE,
    ),
    setting(
        "display",
        "reply-typeface",
        "Reply typeface",
        "Choose the typeface for Keating’s chat replies.",
        "reading serif sans mono font",
        DEVICE,
    ),
    setting(
        "display",
        "text-size",
        "Text size",
        "Change the size of text across Keating.",
        "large larger accessibility zoom bigger",
        PROFILE,
    ),
    setting("display", "contrast", "Higher contrast", "Strengthen text and border contrast.", "accessibility", PROFILE),
    setting(
        "display",
        "reading-typeface",
        "Dyslexia-friendly reading",
        "Uses Atkinson Hyperlegible everywhere.",
        "accessibility font reading typeface",
        PROFILE,
    ),
    setting(
        "motion",
        "motion-mode",
        "Motion",
        "Your system setting always wins when it asks for less motion.",
        "reduce motion accessibility animation",
        PROFILE,
    ),
    setting(
        "sound",
        "sound",
        "Sound",
        "Clicks, notes and game sounds. Voices and videos keep their own controls.",
        "mute silence quiet noise audio flashcard sounds",
        DEVICE,
    ),
    setting(
        "sound",
        "sound-essential",
        "What plays",
        "Essential only keeps how an answer went, a finished reply and errors.",
        "fewer sounds clicks",
        DEVICE,
    ),
    setting(
        "sound",
        "sound-volume",
        "Volume",
        "How loud Keating’s sounds are together.",
        "louder quieter level",
        DEVICE,
    ),
    setting(
        "sound",
        "sound-interface",
        "Interface sounds",
        "Sending and receiving messages, turning cards, saving passages.",
        "volume click typewriter flashcard",
        DEVICE,
    ),
    setting(
        "sound",
        "sound-learning",
        "Answer sounds",
        "How an answer went, a graded card, a finished quiz or lesson.",
        "volume correct wrong progress feedback flashcard",
        DEVICE,
    ),
    setting(
        "sound",
        "sound-companion",
        "Companion sounds",
        "Keating being picked up, set down and fitted with parts.",
        "volume robot beep",
        DEVICE,
    ),
    setting("sound", "sound-games", "Game sounds", "What you hear in the study games.", "volume arcade", DEVICE),
    setting("sound", "sound-music", "Music", "Short tunes when a course or game ends.", "volume", DEVICE),
    setting(
        "profile",
        "pf-find-name",
        "What should Keating call you?",
        "",
        "identity preferred name identity",
        PROFILE,
    ),
    setting("profile", "pf-find-pronouns", "Pronouns", "", "identity about you", PROFILE),
    setting("profile", "pf-find-age", "Age range", "", "identity age band", PROFILE),
    setting("profile", "pf-find-explain-language", "Explain things in", "", "language instruction language", PROFILE),
    setting(
        "profile",
        "pf-find-fluency",
        "Your fluency in that language",
        "",
        "language beginner intermediate native",
        PROFILE,
    ),
    setting("profile", "pf-find-other-language-0", "Other languages you speak", "", "language fluency", PROFILE),
    setting("profile", "pf-find-stage", "Education stage", "", "context school background", PROFILE),
    setting(
        "profile",
        "pf-find-prior",
        "What do you already know about the subject?",
        "",
        "context prior knowledge",
        PROFILE,
    ),
    setting("profile", "pf-find-interests", "Things you are into", "", "context interests analogies", PROFILE),
    setting("profile", "pf-find-goal", "Goals", "", "goals your pursuits current pursuit starting point", PROFILE),
    setting("profile", "pf-find-motivation", "Why now?", "", "goals motivation", PROFILE),
    setting("profile", "pf-find-deadline", "Any date you are working towards?", "", "goals deadline", PROFILE),
    setting("profile", "pf-find-weekly", "Hours per week", "", "goals weekly time budget", PROFILE),
    setting("profile", "pf-find-session", "Comfortable session length", "", "goals minutes", PROFILE),
    setting(
        "profile",
        "pf-find-socratic",
        "How much should Keating ask before it tells?",
        "",
        "pedagogy Socratic intensity",
        PROFILE,
    ),
    setting("profile", "pf-find-hints", "When you are stuck", "", "pedagogy hint level", PROFILE),
    setting("profile", "pf-find-tone", "Tone", "", "pedagogy warm neutral direct playful", PROFILE),
    setting("profile", "pf-find-depth", "Depth", "", "pedagogy the shape standard rigorous", PROFILE),
    setting("profile", "pf-find-sequencing", "Start with", "", "pedagogy sequencing example rule", PROFILE),
    setting("profile", "pf-find-analogies", "Draw analogies from", "", "pedagogy analogy domains", PROFILE),
    setting(
        "profile",
        "pf-find-plain-language",
        "Plain language",
        "Short sentences, no jargon unless it is the thing being taught.",
        "accessibility short sentences jargon",
        PROFILE,
    ),
    setting(
        "profile",
        "pf-find-screen-reader",
        "I use a screen reader",
        "Keating describes diagrams and visuals in text rather than relying on them.",
        "accessibility describe visuals",
        PROFILE,
    ),
    setting("profile", "pf-find-notes", "Anything else", "", "notes notes in your own words", PROFILE),
    setting(
        "teaching",
        "settings-section-persona",
        "Teacher persona",
        "The editable identity and voice of your tutor.",
        "Keating Bot custom tutor identity",
        DEVICE,
    ),
    setting(
        "recall",
        "remembered-notes",
        "Notes about you",
        "What Keating noted in your lessons.",
        "learner memories forget recall belief",
        PROFILE,
    ),
    setting(
        "recall",
        "remembered-topics",
        "Topics you worked on",
        "What your answers, reviews and remarks say.",
        "forget history evidence remember mastery",
        PROFILE,
    ),
    setting(
        "jobs",
        "teaching",
        "Teaching",
        "A chat keeps the model it started with. You can switch it in the chat.",
        "your models model roles default chat model most recently used",
        NEW_CHATS,
    ),
    setting(
        "jobs",
        "ui-reasoning",
        "Reasoning level",
        "Set how much the model thinks before responding. Higher levels produce more thorough answers but take longer.",
        "thinking effort",
        NEW_CHATS,
    ),
    setting(
        "providers",
        "cloud-providers",
        "Search providers and models",
        "Manage keys and who is offered where you choose a model.",
        "cloud providers verify check API key visibility",
        DEVICE,
    ),
    setting(
        "providers",
        "custom-providers",
        "Custom providers",
        "Add or edit your own endpoint.",
        "gateway Ollama llama.cpp LM Studio vLLM Inkling API key base URL server local",
        DEVICE,
    ),
    setting(
        "providers",
        "my-models",
        "My models",
        "Manually add models.",
        "model name model id provider API type reasoning vision",
        DEVICE,
    ),
    setting(
        "account",
        "model-account",
        "Not Organic account",
        "Sign in, credits, sign out.",
        "hosted balanced routing sign in sign out",
        ACCOUNT,
    ),
    setting(
        "web-search",
        "settings-section-web-search",
        "Automatic web search",
        "Lets the tutor look something up while it answers. It searches with your Not Organic account, or with a key for \
         OpenAI, Google or Anthropic.",
        "internet online grounding sources",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-lessons",
        "Your lessons",
        "Your messages, your profile and what Keating remembers go to your teaching model, so that the tutor can answer.",
        "hosted teaching model provider prompts",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-search",
        "Web searches",
        "When the tutor looks something up, the words it searches for go to the provider that searches.",
        "",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-account",
        "Your Not Organic account",
        "Only when you signed in: your lessons with its models, and questions about your credits.",
        "sign in hosted",
        ACCOUNT,
    ),
    setting(
        "privacy",
        "sd-new-models",
        "The list of new models",
        "With a key of your own, Keating asks at most once an hour which models there are. The question says nothing about you.",
        "models.dev catalogue",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-fetched",
        "What you ask Keating to fetch",
        "When you open a link or download an offline tutor, the site receives your request.",
        "web page link address download",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-picture-sites",
        "Pictures from the web",
        "Sites you allow can see when Keating loads their pictures. Choose Ask again to stop loading pictures automatically from a site.",
        "images photos remote sites permissions always load allow forget revoke",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-analytics",
        "Anonymous usage analytics",
        "This app counts nothing, records no sessions and publishes no links.",
        "PostHog product analytics session replay tracking share public links Arize",
        DEVICE,
    ),
    setting(
        "privacy",
        "sd-crash",
        "Crash and error reports",
        "What went wrong is kept until Keating closes. You find it under Health and decide who gets it.",
        "diagnostics support",
        DEVICE,
    ),
    setting(
        "your-data",
        "sd-everything-on-this-device",
        "Everything on this device",
        "Conversations, materials, goals, flashcards, results and what Keating remembers, in one JSON file. Keys, sign-ins and settings are not in it.",
        "export portable Keating JSON backup save",
        DEVICE,
    ),
    setting(
        "your-data",
        "sd-bring-data-in",
        "Bring data in",
        "Import a portable Keating file, also by dropping it here. It is joined with what you have, and nothing of yours is lost.",
        "import restore",
        DEVICE,
    ),
    setting("health", "sd-health-provider", "Model access", "Connected providers", "", DEVICE),
    setting("health", "sd-health-storage", "Saved data", "Whether your work is on the disk", "storage", DEVICE),
    setting(
        "health",
        "sd-health-keys",
        "Saved keys",
        "Whether this computer has a keyring",
        "encrypted keyring",
        DEVICE,
    ),
    setting("health", "sd-health-errors", "Recent errors", "Problems since the start", "log", DEVICE),
    setting(
        "health",
        "sd-report",
        "Copy report or write to Keating",
        "A report without secrets",
        "support help log email diagnostics",
        DEVICE,
    ),
    setting("health", "sd-version", "Versions", "Which Keating this is", "about update release", DEVICE),
    setting(
        "developer",
        "showToolUi",
        "Show tool details",
        "Show tool arguments and results. Compact status stays visible when this is off.",
        "developer chat details",
        DEVICE,
    ),
    setting(
        "developer",
        "showReasoning",
        "Show reasoning",
        "Keep a Reasoning control available inside chat messages.",
        "developer thinking",
        DEVICE,
    ),
    setting(
        "developer",
        "autoExpandReasoning",
        "Auto-open reasoning",
        "Start each Reasoning disclosure expanded.",
        "developer thinking",
        DEVICE,
    ),
    setting(
        "getting-around",
        "display-link",
        "Tune the interface",
        "Choose your display preferences.",
        "get started",
        "",
    ),
    setting("getting-around", "docs-link", "Documentation", "Open the Keating guides.", "help", ""),
    setting("getting-around", "keys", "Keys", "What each key does in Keating.", "keyboard shortcuts", ""),
];

/// The setting that somebody was led to. Its row is marked and scrolled to.
pub(crate) struct Sought {
    pub id: SharedString,
    pub focus: FocusHandle,
    pub page: ScrollHandle,
    pub is_reached: bool,
}

impl Global for Sought {}

/// One setting: its name, what it does, and the control beside it.
#[derive(IntoElement)]
pub(crate) struct Row {
    id: &'static str,
    label: SharedString,
    help: SharedString,
    scope: &'static str,
    why: Option<SharedString>,
    control: Option<AnyElement>,
    toggle: Option<(bool, Toggle)>,
    below: Vec<AnyElement>,
}

type Toggle = std::rc::Rc<dyn Fn(bool, &mut Window, &mut App)>;

/// The row of a setting in [`ROWS`].
#[track_caller]
pub(crate) fn row(id: &'static str) -> Row {
    let setting = ROWS.iter().find(|setting| setting.id == id).unwrap_or_else(|| panic!("{id} is no setting"));
    Row {
        id,
        label: setting.label.into(),
        help: setting.help.into(),
        scope: setting.scope,
        why: None,
        control: None,
        toggle: None,
        below: Vec::new(),
    }
}

impl Row {
    pub fn control(mut self, control: impl IntoElement) -> Self {
        self.control = Some(control.into_any_element());
        self
    }

    /// Why the setting changes nothing now, while there is a reason.
    pub fn why(mut self, why: Option<&'static str>) -> Self {
        self.why = why.map(Into::into);
        self
    }

    /// A setting that is on or off. A press on its words changes it as well.
    pub fn switch(mut self, is_on: bool, act: impl Fn(bool, &mut Window, &mut App) + 'static) -> Self {
        self.toggle = Some((is_on, std::rc::Rc::new(act)));
        self
    }
}

/// What stands below the words and the control.
impl ParentElement for Row {
    fn extend(&mut self, children: impl IntoIterator<Item = AnyElement>) {
        self.below.extend(children);
    }
}

impl RenderOnce for Row {
    fn render(self, _: &mut Window, cx: &mut App) -> impl IntoElement {
        let of = cx.colours();
        let sought = cx.try_global::<Sought>().filter(|sought| sought.id == self.id);
        let (focus, is_sought) = (sought.map(|sought| sought.focus.clone()), sought.is_some());
        let (control, press) = match self.toggle {
            Some((is_on, act)) => {
                let press = act.clone();
                let control =
                    switch(self.id, self.label.clone(), is_on, move |is_on, window, cx| act(is_on, window, cx));
                (Some(control.bare().into_any_element()), Some((is_on, press)))
            }
            None => (self.control, None),
        };
        // A row with several actions below it has no single control to announce its name.
        let title = if control.is_none() {
            words(self.label).role(Role::Heading).aria_level(3).into_any_element()
        } else {
            self.label.into_any_element()
        };
        let about = div()
            .id("about")
            .flex_1()
            .min_w(rem(10.5))
            .when_some(press, |this, (is_on, act)| {
                this.cursor_pointer().on_click(move |_, window, cx| act(!is_on, window, cx))
            })
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_x(rem(0.35))
                    .child(div().ui(0.625, cx).font_weight(dress::SEMIBOLD).child(title))
                    .child(div().mono(0.49, cx).text_color(of.ink_soft).child(self.scope)),
            )
            .child(words(self.help).ui(0.56, cx).line_height(relative(1.45)).text_color(of.ink_soft));
        div()
            .id(self.id)
            .relative()
            .when_some(focus, |this, focus| this.track_focus(&focus))
            .p(rem(0.55))
            .flex()
            .flex_col()
            .gap(rem(0.4))
            .when(is_sought, |this| this.bg(of.wash).child(arrival()))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_x(rem(0.6))
                    .gap_y(rem(0.35))
                    .child(about)
                    .children(control.map(|control| div().flex_none().max_w_full().child(control))),
            )
            .children(self.why.map(|why| hint(why, cx)))
            .children(self.below)
    }
}

/// Scrolls the page to the row it stands in, once.
pub(crate) fn arrival() -> impl IntoElement {
    let measure = |bounds: gpui::Bounds<gpui::Pixels>, window: &mut Window, cx: &mut App| {
        let Some(sought) = cx.try_global::<Sought>().filter(|sought| !sought.is_reached) else { return };
        let page = &sought.page;
        let (top, view) = (bounds.origin.y, page.bounds());
        let is_visible = top >= view.top() && bounds.bottom() <= view.bottom();
        if !is_visible {
            // A little of what stands above stays visible, so that nobody thinks the page begins here.
            let y = page.offset().y - (top - view.top()) + px(24.0);
            page.set_offset(point(px(0.0), y.min(px(0.0)).max(-page.max_offset().y)));
            window.refresh();
        }
        cx.global_mut::<Sought>().is_reached = true;
    };
    canvas(measure, |_, (), _, _| {}).absolute().size_full()
}

/// Rows that belong together, in one card.
pub(crate) fn rows(rows: impl IntoIterator<Item = AnyElement>, cx: &App) -> impl IntoElement {
    let of = cx.colours();
    let rows = rows.into_iter().enumerate();
    div().flex().flex_col().framed(of.line).bg(of.card).children(
        rows.map(|(index, row)| div().when(index > 0, |this| this.border_t_1().border_color(of.line_soft)).child(row)),
    )
}

/// Under every section that needs no button to save.
pub(crate) fn saved_hint(cx: &App) -> impl IntoElement {
    status(Status::Good, "Saved as you change it", cx)
}

/// What came of something that the learner did. A screen reader says it by itself.
pub(crate) fn outcome(status: Status, sentence: impl Into<SharedString>, cx: &App) -> impl IntoElement {
    let is_bad = matches!(status, Status::Bad);
    let sentence = words(sentence).role(if is_bad { Role::Alert } else { Role::Status });
    line(status, if is_bad { sentence.aloud_at_once() } else { sentence.aloud() }, cx)
}

/// How something stands.
pub(crate) fn status(status: Status, sentence: impl Into<SharedString>, cx: &App) -> impl IntoElement {
    line(status, words(sentence), cx)
}

fn line(status: Status, sentence: impl IntoElement, cx: &App) -> Div {
    let of = cx.colours();
    div()
        .flex()
        .items_center()
        .min_w_0()
        .gap(rem(0.38))
        .child(div().flex_none().child(status_dot(status, cx)))
        .child(div().min_w_0().mono(0.5048, cx).text_color(of.ink_soft).line_height(relative(1.4)).child(sentence))
}
