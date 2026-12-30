//! The drawings on a board. The tutor names one from a library, or lists a few
//! shapes. The library is `web/src/components/interactive-replies/sort-board/art.ts`,
//! as `desktop/scripts/record-art.ts` writes it down.

use std::{collections::HashMap, sync::LazyLock};

use serde::Deserialize;
use serde_json::{Map, Value};

use crate::{
    fields::{self, list, number, one_of, open},
    json, text,
};

/// Some shapes in the colours of the theme.
#[derive(Debug, Clone, PartialEq)]
pub struct Drawing {
    pub width: f64,
    pub height: f64,
    pub shapes: Vec<Shape>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Shape {
    pub form: Form,
    pub fill: Option<Tone>,
    pub stroke: Option<Tone>,
    /// Of the stroke.
    pub width: f64,
    pub is_dashed: bool,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Form {
    Circle {
        x: f64,
        y: f64,
        radius: f64,
    },
    Ellipse {
        x: f64,
        y: f64,
        /// Half of its width, and half of its height.
        radii: [f64; 2],
    },
    Rectangle {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        corner: f64,
    },
    /// The commands of an SVG path, with round ends and corners.
    Path(String),
    Text {
        x: f64,
        y: f64,
        words: String,
        size: f64,
        weight: f64,
        anchor: Anchor,
    },
}

/// Which part of the words stands at their point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Anchor {
    Start,
    Middle,
    End,
}

/// A colour by its part in the theme. The last six are those of charts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    Ink,
    Muted,
    Line,
    Soft,
    Paper,
    Accent,
    C1,
    C2,
    C3,
    C4,
    C5,
    C6,
}

/// A numbered place on a picture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spot {
    pub at: [f64; 2],
    /// Where its number stands when there is no room for it at the place itself. A short line joins the two.
    pub pin: Option<[f64; 2]>,
}

/// A picture with places that have names.
pub(super) struct Diagram {
    pub drawing: Drawing,
    pub spots: HashMap<String, Spot>,
}

struct Library {
    art: HashMap<String, Drawing>,
    diagrams: HashMap<String, Diagram>,
}

static LIBRARY: LazyLock<Library> = LazyLock::new(|| {
    let recorded = json::parse(include_str!("../../../../../../contract/art.json")).unwrap_or_default();
    let read = |name: &str| recorded[name].as_object().into_iter().flatten();
    let art = read("art").filter_map(|(name, shapes)| Some((name.clone(), item(shapes)?)));
    let diagrams = read("diagrams").filter_map(|(name, diagram)| Some((name.clone(), Diagram::read(diagram)?)));
    Library { art: art.collect(), diagrams: diagrams.collect() }
});

/// The drawing of an item, by its name in the library or as a list of shapes. An empty list draws nothing.
pub(super) fn art(value: &Value) -> Option<Option<Drawing>> {
    let drawing = match value.as_str() {
        Some(name) => LIBRARY.art.get(name).cloned()?,
        None => item(value)?,
    };
    Some(Some(drawing).filter(|drawing| !drawing.shapes.is_empty()))
}

pub(super) fn diagram(name: &str) -> Option<&'static Diagram> {
    LIBRARY.diagrams.get(name)
}

fn item(shapes: &Value) -> Option<Drawing> {
    Some(Drawing { width: 100.0, height: 80.0, shapes: list(80, Shape::read)(shapes)? })
}

pub(super) fn point(value: &Value) -> Option<[f64; 2]> {
    let [x, y, ..] = value.as_array()?.as_slice() else { return None };
    Some([number(x)?, number(y)?])
}

impl Diagram {
    fn read(value: &Value) -> Option<Self> {
        let spot =
            |spot: &Value| open(spot, |spot| Some(Spot { at: spot.get("at", point)?, pin: spot.maybe("pin", point)? }));
        let spots = |spots: &Map<String, Value>| {
            spots.iter().map(|(name, value)| Some((name.clone(), spot(value)?))).collect::<Option<_>>()
        };
        Some(Self { drawing: Drawing::read(value)?, spots: spots(value["anchors"].as_object()?)? })
    }
}

impl Drawing {
    pub(super) fn read(value: &Value) -> Option<Self> {
        open(value, |fields| {
            let side = |name| fields.get(name, number).filter(|side| *side >= 40.0);
            Some(Self {
                width: side("width")?,
                height: side("height")?,
                shapes: fields.get("shapes", list(80, Shape::read))?,
            })
        })
    }

    /// The drawing as an SVG picture, some times as large as its own measures.
    /// `colour` says what a tone looks like now, such as `#1e9b50`.
    pub fn svg(&self, scale: f64, colour: impl Fn(Tone) -> String) -> String {
        let Self { width, height, shapes } = self;
        let shapes: String = shapes.iter().map(|shape| shape.svg(&colour)).collect();
        let (across, down) = (width * scale, height * scale);
        format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="{across}" height="{down}" viewBox="0 0 {width} {height}">{shapes}</svg>"#
        )
    }
}

impl Shape {
    fn read(value: &Value) -> Option<Self> {
        open(value, |fields| {
            let of = |name| fields.get(name, number);
            let or = |name, usual| Some(fields.maybe(name, number)?.unwrap_or(usual));
            let tone = |name, usual| match fields.raw(name) {
                None => Some(usual),
                Some(tone) if tone == "none" => Some(None),
                Some(tone) => one_of(tone).map(Some),
            };
            let form = match fields.raw("kind")?.as_str()? {
                "circle" => Form::Circle { x: of("cx")?, y: of("cy")?, radius: of("r")? },
                "ellipse" => Form::Ellipse { x: of("cx")?, y: of("cy")?, radii: [of("rx")?, of("ry")?] },
                "rect" => {
                    let [x, y, width, height] = [of("x")?, of("y")?, of("w")?, of("h")?];
                    Form::Rectangle { x, y, width, height, corner: or("rx", 0.0)? }
                }
                "path" => Form::Path(fields.raw("d")?.as_str().filter(|commands| is_path(commands))?.to_owned()),
                "text" => Form::Text {
                    x: of("x")?,
                    y: of("y")?,
                    words: fields.get("text", fields::text(60))?,
                    size: or("size", 10.0)?,
                    // The web app takes anything here and draws what it understands.
                    weight: fields.raw("weight").and_then(number).unwrap_or(500.0),
                    anchor: fields.raw("anchor").and_then(one_of).unwrap_or(Anchor::Middle),
                },
                _ => return None,
            };
            Some(Self {
                fill: tone("fill", matches!(form, Form::Text { .. }).then_some(Tone::Ink))?,
                stroke: tone("stroke", None)?,
                width: or("width", 1.6)?,
                is_dashed: fields.raw("dash") == Some(&Value::Bool(true)),
                opacity: or("opacity", 1.0)?,
                form,
            })
        })
    }

    fn svg(&self, colour: impl Fn(Tone) -> String) -> String {
        let (name, form, words) = match &self.form {
            Form::Circle { x, y, radius } => ("circle", format!(r#"cx="{x}" cy="{y}" r="{radius}""#), ""),
            Form::Ellipse { x, y, radii: [across, down] } => {
                ("ellipse", format!(r#"cx="{x}" cy="{y}" rx="{across}" ry="{down}""#), "")
            }
            Form::Rectangle { x, y, width, height, corner } => {
                ("rect", format!(r#"x="{x}" y="{y}" width="{width}" height="{height}" rx="{corner}""#), "")
            }
            Form::Path(commands) => {
                ("path", format!(r#"d="{commands}" stroke-linecap="round" stroke-linejoin="round""#), "")
            }
            Form::Text { x, y, words, size, weight, anchor } => {
                let anchor = match anchor {
                    Anchor::Start => "start",
                    Anchor::Middle => "middle",
                    Anchor::End => "end",
                };
                let place = format!(r#"x="{x}" y="{y}" text-anchor="{anchor}""#);
                ("text", format!(r#"{place} font-size="{size}" font-weight="{weight}""#), words.as_str())
            }
        };
        let words = words.replace('&', "&amp;").replace('<', "&lt;").replace(char::is_control, " ");
        let [fill, stroke] = [self.fill, self.stroke].map(|tone| tone.map_or_else(|| "none".to_owned(), &colour));
        let dashes = if self.is_dashed { r#" stroke-dasharray="3.5 3""# } else { "" };
        let (width, opacity) = (self.width, self.opacity);
        format!(
            r#"<{name} {form} fill="{fill}" stroke="{stroke}" stroke-width="{width}" opacity="{opacity}"{dashes}>{words}</{name}>"#
        )
    }
}

fn is_path(commands: &str) -> bool {
    let is_known = |letter: char| "MmLlHhVvCcSsQqTtAaZz.,+-".contains(letter) || letter.is_ascii_digit();
    (1..=600).contains(&text::length(commands))
        && commands.chars().all(|letter| is_known(letter) || text::is_space(letter))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_recorded_drawing_can_be_drawn() {
        let recorded = json::parse(include_str!("../../../../../../contract/art.json")).unwrap();
        let count = |name: &str| recorded[name].as_object().unwrap().len();
        assert_eq!((LIBRARY.art.len(), LIBRARY.diagrams.len()), (count("art"), count("diagrams")));
        assert!(LIBRARY.art.values().all(|drawing| !drawing.shapes.is_empty()));
    }

    #[test]
    fn a_drawing_becomes_a_picture() {
        let shapes = serde_json::json!([
            {"kind": "circle", "cx": 50, "cy": 40.5, "r": 10, "fill": "c1", "dash": true},
            {"kind": "text", "x": 1, "y": 2, "text": "A & <B>", "stroke": "none", "anchor": "end"},
        ]);
        let picture = art(&shapes).unwrap().unwrap().svg(2.0, |tone| format!("{tone:?}"));
        assert_eq!(
            picture,
            concat!(
                r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="160" viewBox="0 0 100 80">"#,
                r#"<circle cx="50" cy="40.5" r="10" fill="C1" stroke="none" stroke-width="1.6" opacity="1" stroke-dasharray="3.5 3"></circle>"#,
                r#"<text x="1" y="2" text-anchor="end" font-size="10" font-weight="500" fill="Ink" stroke="none" stroke-width="1.6" opacity="1">A &amp; &lt;B></text>"#,
                "</svg>"
            )
        );
        assert_eq!(art(&serde_json::json!([])), Some(None));
        assert_eq!(art(&"no.such".into()), None);
    }
}
