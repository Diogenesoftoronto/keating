//! One window with what a lesson needs: our typefaces, a long column of mixed text, a field.

use keating_kit::{
    ActiveLook as _,
    gpui::{
        component::{
            StyledExt as _,
            button::{Button, ButtonVariants as _},
            input::{Input, InputState, Textarea, TextareaState},
            text::{TextView, TextViewState},
        },
        *,
    },
};

const PARAGRAPH: &str = "## Why the sky is blue

Light from the sun is a **mixture of colours**. Air *scatters* the short waves more: the strength grows with \
`1 / wavelength^4`, so blue light reaches your eyes from every side. See [the reference](https://example.com/).

1. Sunlight enters the air.
2. Small molecules bend blue light away.
   - Red light passes almost straight.
3. You look up and see the scattered light. 日本語のテキスト и русский текст, العربية, Ελληνικά 🙂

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

pub struct Trial {
    pub text: Entity<TextViewState>,
    pub name: Entity<InputState>,
    pub question: Entity<TextareaState>,
    pub scroll: ScrollHandle,
    pub sent: usize,
}

impl Trial {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            text: cx.new(|cx| TextViewState::markdown(&PARAGRAPH.repeat(12), cx).selectable(true)),
            name: cx.new(|cx| InputState::new(window, cx).placeholder("Your name")),
            question: cx.new(|cx| {
                TextareaState::new(window, cx).placeholder("Ask a question, or write the answer in your own words")
            }),
            scroll: ScrollHandle::new(),
            sent: 0,
        }
    }
}

impl Render for Trial {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let look = cx.look().clone();
        window.set_rem_size(look.rem());
        let (of, fonts) = (look.colours, look.fonts);
        div().size_full().flex().flex_col().bg(of.paper).text_color(of.ink).font_family(fonts.ui).child(
            div().id("page").flex_1().min_h_0().overflow_y_scroll().track_scroll(&self.scroll).child(
                div()
                    .v_flex()
                    .gap_3()
                    .p_4()
                    .max_w(rems(40.0))
                    .mx_auto()
                    .child(
                        div()
                            .font_family(fonts.mono.clone())
                            .font_weight(FontWeight::BOLD)
                            .text_size(rems(0.4567))
                            .text_color(of.green_deep)
                            .child("WHAT THIS IS"),
                    )
                    .child(
                        div()
                            .font_family(fonts.broadside)
                            .text_size(rems(2.0))
                            .line_height(relative(0.98))
                            .child("What would you like to understand?"),
                    )
                    .child(div().font_family(fonts.margin).text_size(rems(1.1)).child("What would you see on the Moon?"))
                    .child(
                        div()
                            .p_3()
                            .bg(of.card)
                            .border_1()
                            .border_color(of.line_strong)
                            .rounded(rems(0.1923))
                            .shadow(vec![BoxShadow {
                                color: of.shadow,
                                offset: point(px(4.0), px(4.0)),
                                blur_radius: px(0.0),
                                spread_radius: px(0.0),
                                inset: false,
                            }])
                            .v_flex()
                            .gap_2()
                            .child(Input::new(&self.name).id("name").aria_label("Your name"))
                            .child(Textarea::new(&self.question).accessibility_id("question").aria_label("Your question"))
                            .child(
                                Button::new("send").primary().label(format!("Send ({})", self.sent)).on_click(
                                    cx.listener(|this, _, _, cx| {
                                        this.sent += 1;
                                        cx.notify();
                                    }),
                                ),
                            ),
                    )
                    .child(div().text_size(px(16.0)).child(TextView::new(&self.text))),
            ),
        )
    }
}
