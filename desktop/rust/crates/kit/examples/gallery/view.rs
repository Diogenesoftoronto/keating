//! Every control of the kit in its states, on one page.

use keating_kit::gpui::{
    base::TextViewState,
    component::input::{InputState, TextareaState},
    prelude::*,
    *,
};
use keating_kit::{
    ActiveLook as _, Choices, Entry, Glyph, Scheme, Status, TextScale, app_bar, avatar, button, card, checkbox, chip,
    choice, empty, eyebrow, facts, glyph, heading, headline, hint, icon, icon_button, item, key, loading_block, menu,
    meter, note, page, prose, prose_state, question, rem, search_field, segmented, set_look, sheet, status_dot,
    sub_bar, switch, tabs, text_area, text_field, warning, words,
};

const ANSWER: &str = "## Why the sky is blue

Light from the sun is a **mixture of colours**. Air *scatters* the short waves more: the strength grows with \
`1 / wavelength^4`, so blue light reaches your eyes from every side. See [the reference](https://example.com/).

1. Sunlight enters the air.
2. Small molecules bend blue light away.
   - Red light passes almost straight.
3. You look up. 日本語のテキスト и русский текст, العربية, Ελληνικά 🙂🌊

> Would the sky on the Moon be blue? There is no air there.

```rust
/// The share of light that is scattered, compared with red.
fn scattered(nanometres: f64) -> f64 {
    (700.0 / nanometres).powi(4) // 5.6 for blue
}
```

| Colour | Wavelength | Scattered |
| --- | ---: | ---: |
| Blue | 450 nm | 5.9 |
| Green | 530 nm | 3.0 |
| Red | 700 nm | 1.0 |
";

pub struct Gallery {
    answer: Entity<TextViewState>,
    name: Entity<InputState>,
    key: Entity<InputState>,
    search: Entity<InputState>,
    question: Entity<TextareaState>,
    guide: bool,
    tab: usize,
    sound: bool,
    agreed: bool,
    saved: bool,
    is_editing: bool,
}

impl Gallery {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            answer: cx.new(|cx| prose_state(ANSWER, cx)),
            name: cx.new(|cx| InputState::new(window, cx).placeholder("Ada")),
            key: cx.new(|cx| InputState::new(window, cx).masked(true).default_value("sk-not-a-real-key")),
            search: cx.new(|cx| InputState::new(window, cx).placeholder("Search lessons")),
            question: cx.new(|cx| {
                TextareaState::new(window, cx).auto_grow(2, 6).placeholder("Write the answer in your own words")
            }),
            guide: true,
            tab: 0,
            sound: true,
            agreed: true,
            saved: true,
            is_editing: false,
        }
    }

    fn scheme_menu(cx: &App) -> impl IntoElement + use<> {
        let now = cx.look().choices;
        let pick = |label: &'static str, scheme| {
            Entry::from(
                item(label, move |_, cx| set_look(Choices { scheme, ..cx.look().choices }, cx))
                    .chosen(now.scheme == scheme),
            )
        };
        let larger = now.text_scale == TextScale::Larger;
        menu(
            "look",
            "Look",
            icon_button("look", Glyph::Sun, "Look"),
            [
                pick("Light", Scheme::Light),
                pick("Dark", Scheme::Dark),
                pick("Midnight", Scheme::Midnight),
                pick("Phosphor", Scheme::Phosphor),
                Entry::Line,
                item("More contrast", move |_, cx| {
                    set_look(Choices { high_contrast: !now.high_contrast, ..now }, cx);
                })
                .description("Darker lines and letters")
                .chosen(now.high_contrast)
                .into(),
                item("Larger text", move |_, cx| {
                    let text_scale = if larger { TextScale::Default } else { TextScale::Larger };
                    set_look(Choices { text_scale, ..now }, cx);
                })
                .shortcut("Ctrl +")
                .chosen(larger)
                .into(),
                item("Atkinson Hyperlegible", move |_, cx| {
                    set_look(Choices { dyslexia_font: !now.dyslexia_font, ..now }, cx);
                })
                .chosen(now.dyslexia_font)
                .into(),
                item("Not here yet", |_, _| ()).disabled(true).into(),
            ],
        )
    }

    fn controls(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let row = || div().flex().flex_wrap().items_center().gap(rem(0.4));
        let of = cx.colours();
        div()
            .flex()
            .flex_col()
            .gap(rem(0.6))
            .child(
                row()
                    .child(button("save", "Save").glyph(Glyph::Save))
                    .child(button("review", "Review").primary().glyph(Glyph::Quiz))
                    .child(button("start", "Start the lesson").accent().glyph(Glyph::Send))
                    .child(button("later", "Later").ghost())
                    .child(button("line", "Another way").line().after(Glyph::Chev))
                    .child(button("small", "Small").small())
                    .child(button("off", "Not now").disabled(true)),
            )
            .child(
                row()
                    .child(icon_button("copy", Glyph::Copy, "Copy"))
                    .child(icon_button("pin", Glyph::Bookmark, "Keep").pressed(true))
                    .child(icon_button("panel", Glyph::Panel, "Show the sidebar").bordered())
                    .child(icon_button("trash", Glyph::Trash, "Delete").small())
                    .child(chip("draft", "Draft"))
                    .child(chip("due", "Due").count(3))
                    .child({
                        let view = cx.entity();
                        chip("saved", "Saved").chosen(self.saved).on_change(move |saved, _, cx| {
                            view.update(cx, |this, cx| {
                                this.saved = saved;
                                cx.notify();
                            });
                        })
                    })
                    .child(key("Esc", cx))
                    .child(status_dot(Status::Good, cx))
                    .child(status_dot(Status::Attention, cx))
                    .child(status_dot(Status::Idle, cx))
                    .child(status_dot(Status::Bad, cx))
                    .child(avatar("Ada", None, 1.0577, cx))
                    .child(avatar("Émile", None, 1.5385, cx)),
            )
            .child(row().children(glyph::ALL.into_iter().map(|glyph| icon(glyph).size(18.0))))
            .child({
                let view = cx.entity();
                segmented(
                    "mode",
                    "How the tutor answers",
                    [
                        choice(true, "Guide me").hint("Asks first, then explains"),
                        choice(false, "Just answer").hint("Explains at once"),
                    ],
                    self.guide,
                    move |guide, _, cx| {
                        view.update(cx, |this, cx| {
                            this.guide = guide;
                            cx.notify();
                        });
                    },
                )
            })
            .child({
                let view = cx.entity();
                tabs(
                    "part",
                    "Workshop",
                    [
                        choice(0, "Notes").glyph(Glyph::Note),
                        choice(1, "Cards").glyph(Glyph::Layers).count(12),
                        choice(2, "Plan"),
                    ],
                    self.tab,
                    move |tab, _, cx| {
                        view.update(cx, |this, cx| {
                            this.tab = tab;
                            cx.notify();
                        });
                    },
                )
            })
            .child({
                let (sound, agreed) = (cx.entity(), cx.entity());
                row()
                    .gap(rem(1.0))
                    .child(switch("sound", "Sound", self.sound, move |on, _, cx| {
                        sound.update(cx, |this, cx| {
                            this.sound = on;
                            cx.notify();
                        });
                    }))
                    .child(switch("offline", "Offline", false, |_, _, _| ()))
                    .child(checkbox("agree", "Remember this for next time", self.agreed, move |ticked, _, cx| {
                        agreed.update(cx, |this, cx| {
                            this.agreed = ticked;
                            cx.notify();
                        });
                    }))
                    .child(checkbox("not", "Not this", false, |_, _, _| ()))
            })
            .child(row().child(meter("Passages read", 2.0, 3.0, of.green_deep, cx)).child(meter(
                "Cards",
                1.0,
                4.0,
                of.series[1],
                cx,
            )))
    }

    fn fields(&self) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .gap(rem(0.5))
            .child(text_field("Your name", &self.name).hint("As your tutor should call you"))
            .child(
                text_field("API key", &self.key)
                    .problem(Some("This key was refused. Check that you copied all of it.")),
            )
            .child(text_area("Your answer", &self.question))
            .child(search_field("Search lessons", &self.search))
    }
}

impl Render for Gallery {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let column = || div().flex_1().min_w_0().flex().flex_col().gap(rem(0.7));
        let edit = cx.listener(|this, _: &ClickEvent, _, cx| {
            this.is_editing = true;
            cx.notify();
        });
        page(cx)
            .child(
                app_bar("Keating's kit")
                    .subtitle("Every control in its states")
                    .start(button("back", "Lessons").ghost().glyph(Glyph::Left))
                    .child(button("edit", "Edit note").on_click(edit))
                    .child(Self::scheme_menu(cx)),
            )
            .child(sub_bar(cx).child(div().flex_1().child(words("Week one"))).child(chip("week", "Draft")))
            .child(
                div().id("page").flex_1().min_h_0().overflow_y_scroll().child(
                    div()
                        .flex()
                        .gap(rem(1.0))
                        .p(rem(0.8))
                        .child(
                            column()
                                .child(headline("What would you like to understand?", cx))
                                .child(question("What would you see on the Moon?", cx))
                                .child(self.controls(cx))
                                .child(self.fields()),
                        )
                        .child(
                            column()
                                .child(
                                    card()
                                        .hard()
                                        .child(eyebrow("Assigned reading", cx))
                                        .child(heading(2, "The colour of air", cx))
                                        .child(words("Twelve pages. You read two of three parts."))
                                        .child(note("Open it again to go on where you stopped.", cx)),
                                )
                                .child(
                                    div()
                                        .flex()
                                        .gap(rem(0.5))
                                        .child(card().flex_1().child(words("Plain")).child(hint("A hint", cx)))
                                        .child(card().flex_1().dashed().child(words("Drop a file here")))
                                        .child(card().flex_1().wash().child(words("Chosen"))),
                                )
                                .child(warning("This reading is due tomorrow.", cx))
                                .child(facts([("Author", "Ada"), ("Pages", "12"), ("Kept in", "Your lessons")], cx))
                                .child(prose(&self.answer, cx))
                                .child(loading_block("Loading lessons", cx))
                                .child(
                                    empty("No rooms yet")
                                        .glyph(Glyph::People)
                                        .sentence("Rooms are where you study with other people.")
                                        .child(button("room", "Create a room").primary()),
                                ),
                        ),
                ),
            )
            .when(self.is_editing, |this| {
                let (close, view) = (cx.entity(), cx.entity());
                this.child(
                    sheet("edit", "Edit note", move |_, cx| {
                        close.update(cx, |this, cx| {
                            this.is_editing = false;
                            cx.notify();
                        });
                    })
                    .description("Your notes stay on this computer.")
                    .child(text_field("Title", &self.name))
                    .footer(button("save-note", "Save").primary().on_click(move |_, _, cx| {
                        view.update(cx, |this, cx| {
                            this.is_editing = false;
                            cx.notify();
                        });
                    })),
                )
            })
    }
}
