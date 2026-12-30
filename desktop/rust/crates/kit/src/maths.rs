//! Formulas. They are written in LaTeX, laid out as KaTeX does it, and drawn
//! with its typefaces.

use std::borrow::Cow;

use gpui::{
    App, Bounds, Font, FontStyle, FontWeight, Hsla, IntoElement, PathBuilder, Pixels, Point, SharedString, Styled as _,
    TextAlign, TextRun, Window,
    base::{
        InlineElement, InlineRenderContext, MarkdownNode, MarkdownParseContext, MarkdownPlugin, markdown_ast::Node,
    },
    canvas, div, fill, font, point,
    prelude::*,
    px, size,
};
use ratex_layout::{LayoutOptions, layout, to_display_list};
use ratex_types::{DisplayItem, DisplayList, MathStyle, PathCommand};

/// A formula, laid out and ready to be drawn in any size.
#[derive(Clone)]
pub struct Formula(std::sync::Arc<DisplayList>);

impl Formula {
    /// Nothing for a text that is no formula. `is_display` gives it the large form that stands on a line of its own.
    pub fn read(source: &str, is_display: bool) -> Option<Self> {
        let nodes = ratex_parser::parse(source).ok()?;
        let style = if is_display { MathStyle::Display } else { MathStyle::Text };
        let list = to_display_list(&layout(&nodes, &LayoutOptions::default().with_style(style)));
        (list.width > 0.0).then(|| Self(list.into()))
    }

    /// From its top to the line that letters stand on.
    pub fn baseline(&self, text_size: Pixels) -> Pixels {
        text_size * self.0.height as f32
    }

    /// Draws it for a text of this size, in this colour.
    pub fn draw(&self, text_size: Pixels, colour: Hsla) -> impl IntoElement + use<> {
        let (width, height) = (self.0.width as f32, self.0.total_height() as f32);
        let list = self.0.clone();
        canvas(
            |_, _, _| (),
            move |bounds, (), window, cx| {
                for item in &list.items {
                    paint(item, bounds, text_size, colour, window, cx);
                }
            },
        )
        // Whole pixels, or a layout that rounds them down leaves the line of the letters below the box, and the text
        // shows the source of the formula instead.
        .w((text_size * width).ceil())
        .h((text_size * height).ceil())
        .flex_none()
    }
}

/// The colour in the formula, or the one of the text around it when it has none of its own.
fn tint(own: ratex_types::Color, text: Hsla) -> Hsla {
    if own == ratex_types::Color::BLACK {
        return text;
    }
    gpui::Rgba { r: own.r, g: own.g, b: own.b, a: own.a }.into()
}

fn paint(item: &DisplayItem, bounds: Bounds<Pixels>, em: Pixels, colour: Hsla, window: &mut Window, cx: &mut App) {
    let at = |x: f64, y: f64| bounds.origin + point(em * x as f32, em * y as f32);
    match item {
        DisplayItem::GlyphPath { x, y, scale, font, char_code, color } => {
            let Some(letter) = char::from_u32(*char_code) else { return };
            let text = SharedString::from(letter.to_string());
            let run = TextRun {
                len: text.len(),
                font: typeface(font),
                color: tint(*color, colour),
                background_color: None,
                underline: None,
                strikethrough: None,
            };
            let line = window.text_system().shape_line(text, em * *scale as f32, &[run], None);
            let height = line.ascent + line.descent;
            let origin = at(*x, *y) - point(px(0.0), line.ascent);
            let _ = line.paint(origin, height, TextAlign::Left, None, window, cx);
        }
        DisplayItem::Line { x, y, width, thickness, color, dashed } => {
            let (width, thickness) = (em * *width as f32, (em * *thickness as f32).max(px(1.0)));
            let start = at(*x, *y) - point(px(0.0), thickness / 2.0);
            let colour = tint(*color, colour);
            let dash = if *dashed { em * 0.2 } else { width };
            let mut done = px(0.0);
            while done < width {
                let piece = Bounds::new(start + point(done, px(0.0)), size(dash.min(width - done), thickness));
                window.paint_quad(fill(piece, colour));
                done += dash * 2.0;
            }
        }
        DisplayItem::Rect { x, y, width, height, color } => {
            let area = Bounds::new(at(*x, *y), size(em * *width as f32, em * *height as f32));
            window.paint_quad(fill(area, tint(*color, colour)));
        }
        DisplayItem::Path { x, y, commands, fill, color } => {
            let mut path = if *fill { PathBuilder::fill() } else { PathBuilder::stroke((em * 0.04).max(px(1.0))) };
            let to = |dx: &f64, dy: &f64| -> Point<Pixels> { at(x + dx, y + dy) };
            for command in commands {
                match command {
                    PathCommand::MoveTo { x, y } => path.move_to(to(x, y)),
                    PathCommand::LineTo { x, y } => path.line_to(to(x, y)),
                    PathCommand::QuadTo { x1, y1, x, y } => path.curve_to(to(x, y), to(x1, y1)),
                    PathCommand::CubicTo { x1, y1, x2, y2, x, y } => {
                        path.cubic_bezier_to(to(x, y), to(x1, y1), to(x2, y2))
                    }
                    PathCommand::Close => path.close(),
                }
            }
            if let Ok(path) = path.build() {
                window.paint_path(path, tint(*color, colour));
            }
        }
    }
}

/// `Main-Bold` is the bold face of the family `KaTeX_Main`.
fn typeface(name: &str) -> Font {
    let (family, face) = name.split_once('-').unwrap_or((name, "Regular"));
    Font {
        weight: if face.starts_with("Bold") { FontWeight::BOLD } else { FontWeight::NORMAL },
        style: if face.ends_with("Italic") { FontStyle::Italic } else { FontStyle::Normal },
        ..font(SharedString::from(format!("KaTeX_{family}")))
    }
}

/// The typefaces of KaTeX.
pub(crate) fn faces() -> impl Iterator<Item = Cow<'static, [u8]>> {
    const NAMES: [&str; 20] = [
        "AMS-Regular",
        "Caligraphic-Bold",
        "Caligraphic-Regular",
        "Fraktur-Bold",
        "Fraktur-Regular",
        "Main-Bold",
        "Main-BoldItalic",
        "Main-Italic",
        "Main-Regular",
        "Math-BoldItalic",
        "Math-Italic",
        "SansSerif-Bold",
        "SansSerif-Italic",
        "SansSerif-Regular",
        "Script-Regular",
        "Size1-Regular",
        "Size2-Regular",
        "Size3-Regular",
        "Size4-Regular",
        "Typewriter-Regular",
    ];
    NAMES.into_iter().filter_map(|name| ratex_katex_fonts::ttf_bytes(&format!("KaTeX_{name}.ttf")))
}

/// Formulas inside a line of text.
pub(crate) struct Inline;

impl MarkdownPlugin for Inline {
    fn name(&self) -> &str {
        "formula"
    }

    fn parse(&self, node: &Node, cx: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        let Node::InlineMath(math) = node else { return None };
        // Two dollar signs ask for the large form, also in the middle of a line.
        let is_display = cx.node_source(node).is_some_and(|source| source.starts_with("$$"));
        let formula = Formula::read(&math.value, is_display)?;
        Some(MarkdownNode::new("formula", formula).accessibility_label(math.value.clone()))
    }

    fn render_inline(
        &self,
        node: &MarkdownNode,
        context: &InlineRenderContext,
        _: &mut Window,
        _: &mut App,
    ) -> Option<InlineElement> {
        let formula = node.data::<Formula>()?;
        // KaTeX sets its letters a fifth larger than the text, because they look smaller.
        let text_size = context.font_size() * 1.21;
        let drawn = formula.draw(text_size, context.text_style().color);
        Some(InlineElement::new(drawn).with_baseline(formula.baseline(text_size)))
    }
}

/// Formulas on lines of their own.
pub(crate) struct Block;

impl MarkdownPlugin for Block {
    fn is_block(&self) -> bool {
        true
    }

    fn name(&self) -> &str {
        "formula block"
    }

    fn parse(&self, node: &Node, _: &MarkdownParseContext<'_>) -> Option<MarkdownNode> {
        let Node::Math(math) = node else { return None };
        let formula = Formula::read(&math.value, true)?;
        Some(MarkdownNode::new("formula block", formula).accessibility_label(math.value.clone()))
    }

    fn render(&self, node: &MarkdownNode, window: &mut Window, _: &mut App) -> impl IntoElement {
        let style = window.text_style();
        let text_size = style.font_size.to_pixels(window.rem_size()) * 1.21;
        let formula = node.data::<Formula>().map(|formula| formula.draw(text_size, style.color));
        // A long formula can be moved sideways, because it cannot be broken into lines.
        div()
            .id("formula")
            .w_full()
            .overflow_x_scroll()
            .py(px(4.0))
            .child(div().flex().justify_center().min_w_full().children(formula))
    }
}

/// Models write formulas with dollar signs, or as LaTeX does it: `\(…\)` and
/// `\[…\]`. The second form becomes the first, except in code. No letter moves,
/// because places in the text are counted. The Rust version of
/// `normalizeLatexDelimiters` in `web/src/components/MarkdownBlock.tsx`.
pub fn with_dollars(markdown: &str) -> Cow<'_, str> {
    if !markdown.contains('\\') {
        return markdown.into();
    }
    let mut fence: Option<(char, usize)> = None;
    let mut open_ticks = 0;
    let mut result = String::with_capacity(markdown.len());
    for (number, line) in markdown.split('\n').enumerate() {
        if number > 0 {
            result.push('\n');
        }
        let mark = fence_mark(line);
        if let Some((character, length)) = fence {
            let ends = mark
                .is_some_and(|(other, count, rest)| other == character && count >= length && rest.trim().is_empty());
            if ends {
                fence = None;
            }
            result.push_str(line);
        } else if let Some((character, length, _)) = mark.filter(|_| open_ticks == 0) {
            fence = Some((character, length));
            result.push_str(line);
        } else {
            replace_in_line(line, &mut open_ticks, &mut result);
        }
    }
    result.into()
}

/// The backticks or tildes that begin or end a block of code, with what follows them.
fn fence_mark(line: &str) -> Option<(char, usize, &str)> {
    let inside = line.trim_start_matches(' ');
    let character = inside.chars().next().filter(|character| matches!(character, '`' | '~'))?;
    let rest = inside.trim_start_matches(character);
    let length = inside.len() - rest.len();
    (line.len() - inside.len() <= 3 && length >= 3).then_some((character, length, rest))
}

fn replace_in_line(line: &str, open_ticks: &mut usize, result: &mut String) {
    let mut letters = line.chars().peekable();
    let mut before = None;
    while let Some(letter) = letters.next() {
        if letter == '`' {
            let mut run = 1;
            while letters.next_if_eq(&'`').is_some() {
                run += 1;
            }
            result.extend(std::iter::repeat_n('`', run));
            if *open_ticks == 0 {
                *open_ticks = run;
            } else if *open_ticks == run {
                *open_ticks = 0;
            }
        } else if letter == '\\'
            && *open_ticks == 0
            && before != Some('\\')
            && letters.next_if(|next| "()[]".contains(*next)).is_some()
        {
            result.push_str("$$");
            before = None;
            continue;
        } else {
            result.push(letter);
        }
        before = Some(letter);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_a_lesson_writes() {
        for source in [
            r"x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}",
            r"\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}",
            r"\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}",
            r"\begin{aligned} a &= b + c \\ &= d \end{aligned}",
            r"\ce{2H2 + O2 -> 2H2O}",
            r"P(A \mid B) = \frac{P(B \mid A)\,P(A)}{P(B)}",
            r"\text{speed} = 3\,\text{m/s}",
        ] {
            let formula = Formula::read(source, true).unwrap_or_else(|| panic!("{source}"));
            assert!(formula.0.width > 1.0 && formula.0.height > 0.3, "{source}");
        }
        assert!(Formula::read(r"\frac{1", true).is_none());
        assert!(Formula::read("", false).is_none());
    }
}
